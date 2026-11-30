// EXR reading for checking and layer / matte work: every channel of a part, top-down rows, as float.
// Pure (no DOM), so it runs in the EXR worker and in tests.
import { FloatType } from 'three';
// @ts-ignore vendored JS
import { EXRLoader } from './EXRDecoder.js';

export type PixType = 'uint' | 'half' | 'float';
export interface ExrChannel { name: string; type: PixType; data: Float32Array }
export interface ExrImage {
  width: number;
  height: number;
  header: Record<string, any>; // the decoded part's attributes (three's parsed form)
  parts: { name?: string; channels: string[] }[];
  part: number;
  channels: ExrChannel[];
}

const TYPES: PixType[] = ['uint', 'half', 'float'];

export function decodeExr(buf: ArrayBuffer, part = 0): ExrImage {
  const l = new EXRLoader();
  l.setDataType(FloatType);
  l.setOutputFormat('ALL');
  l.setPart(part);
  const r: any = l.parse(buf);
  const w = r.width, h = r.height;
  const chans = r.header.channels as { name: string; pixelType: number }[];
  const n = chans.length;
  const src: Float32Array = r.data;
  // fast path: the decoder already wrote top-down planes per channel
  if (r.planes) return {
    width: w, height: h, header: r.header, part,
    parts: (r.headers || [r.header]).map((hd: any) => ({ name: hd.name, channels: hd.channels.map((c: any) => c.name) })),
    channels: chans.map((c, i) => ({ name: c.name, type: TYPES[c.pixelType] || 'float', data: r.planes[i] })),
  };
  const channels: ExrChannel[] = chans.map((c, i) => {
    const d = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const so = (h - 1 - y) * w * n; // decoder writes rows bottom-up
      const dO = y * w;
      for (let x = 0; x < w; x++) d[dO + x] = src[so + x * n + i];
    }
    return { name: c.name, type: TYPES[c.pixelType] || 'float', data: d };
  });
  return {
    width: w, height: h, header: r.header, part,
    parts: (r.headers || [r.header]).map((hd: any) => ({ name: hd.name, channels: hd.channels.map((c: any) => c.name) })),
    channels,
  };
}

// ---------------------------------------------------------------- layers
export type LayerKind = 'beauty' | 'color' | 'matte' | 'depth' | 'vector' | 'crypto' | 'data';
export interface LayerInfo { name: string; channels: string[]; kind: LayerKind; crypto?: CryptoInfo }
export interface CryptoInfo { key: string; name: string; rank: number; manifest: Record<string, string> | null }

export const splitName = (n: string) => { const i = n.lastIndexOf('.'); return i < 0 ? { layer: '', suffix: n } : { layer: n.slice(0, i), suffix: n.slice(i + 1) }; };
const ORDER = ['r', 'red', 'g', 'green', 'b', 'blue', 'a', 'alpha', 'x', 'y', 'z', 'u', 'v', 'w'];
const rank = (s: string) => { const i = ORDER.indexOf(s.toLowerCase()); return i < 0 ? 99 : i; };

/** Cryptomatte layers declared in the header (cryptomatte/<key>/name, …/manifest). */
export function cryptoLayers(header: Record<string, any>): { key: string; name: string; manifest: Record<string, string> | null }[] {
  const out: { key: string; name: string; manifest: Record<string, string> | null }[] = [];
  for (const k of Object.keys(header)) {
    const m = k.match(/^cryptomatte\/([^/]+)\/name$/);
    if (!m) continue;
    let manifest: Record<string, string> | null = null;
    try { manifest = JSON.parse(String(header[`cryptomatte/${m[1]}/manifest`] || 'null')); } catch {}
    out.push({ key: m[1], name: String(header[k]), manifest });
  }
  return out;
}

/** Group channel names into layers (Nuke style: "matte.R" → layer "matte"; bare R/G/B/A → "rgba"). */
export function layersOf(channelNames: string[], header: Record<string, any> = {}): LayerInfo[] {
  const groups = new Map<string, string[]>();
  for (const n of channelNames) {
    const { layer } = splitName(n);
    const key = layer || 'rgba';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(n);
  }
  const cryptos = cryptoLayers(header);
  const out: LayerInfo[] = [];
  for (const [name, chs] of groups) {
    chs.sort((a, b) => rank(splitName(a).suffix) - rank(splitName(b).suffix) || a.localeCompare(b));
    const cm = cryptos.find((c) => name.startsWith(c.name) && /^\d\d$/.test(name.slice(c.name.length)));
    const sfx = chs.map((c) => splitName(c).suffix.toLowerCase());
    let kind: LayerKind;
    if (name === 'rgba') kind = 'beauty';
    else if (cm || /crypto/i.test(name)) kind = 'crypto';
    else if (/depth|^z$|zdepth/i.test(name) || (sfx.length === 1 && sfx[0] === 'z')) kind = 'depth';
    else if (/motion|vector|velocity|^n$|normal|^p$|position|world|^uv$|st$/i.test(name)) kind = 'vector';
    else if (/matte|mask|holdout|alpha|^id|_id|objectid|id$/i.test(name) || chs.length === 1) kind = 'matte';
    else kind = 'color';
    out.push({ name, channels: chs, kind, ...(cm ? { crypto: { key: cm.key, name: cm.name, rank: +name.slice(cm.name.length), manifest: cm.manifest } } : {}) });
  }
  const order: LayerKind[] = ['beauty', 'color', 'matte', 'crypto', 'depth', 'vector', 'data'];
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name));
}

/** Channel list from the main-process header summary ("R:half G:half matte.R:half …"). */
export const channelsFromSummary = (s: string | undefined) => (s ? s.split(' ').map((x) => x.replace(/:(uint|half|float)$/, '')).filter(Boolean) : []);

// ---------------------------------------------------------------- cryptomatte
const f2u = new DataView(new ArrayBuffer(4));
export const idBits = (f: number) => { f2u.setFloat32(0, f, true); return f2u.getUint32(0, true); };
export const hexToId = (hex: string) => parseInt(hex, 16) >>> 0;

/** Name lookup for a cryptomatte manifest: id (uint32) → object name. */
export function manifestIndex(manifest: Record<string, string> | null) {
  const m = new Map<number, string>();
  if (manifest) for (const [name, hex] of Object.entries(manifest)) m.set(hexToId(hex), name);
  return m;
}

/** Cryptomatte preview colour for an id (stable, bright). */
export function idColor(id: number): [number, number, number] {
  let h = id >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b) >>> 0;
  const r = ((h & 0xff) / 255) * 0.7 + 0.3, g = (((h >>> 8) & 0xff) / 255) * 0.7 + 0.3, b = (((h >>> 16) & 0xff) / 255) * 0.7 + 0.3;
  return [r, g, b];
}

/** The ranked (id, coverage) channels of every layer belonging to a cryptomatte. */
export function cryptoChannels(img: ExrImage, cryptoName: string) {
  const pairs: { id: Float32Array; cov: Float32Array }[] = [];
  for (let r = 0; r < 32; r++) {
    const ln = `${cryptoName}${String(r).padStart(2, '0')}`;
    const get = (s: string) => img.channels.find((c) => c.name === `${ln}.${s}` || c.name === `${ln}.${s.toLowerCase()}`)?.data;
    const R = get('R'), G = get('G'), B = get('B'), A = get('A');
    if (!R) break;
    if (R && G) pairs.push({ id: R, cov: G });
    if (B && A) pairs.push({ id: B, cov: A });
  }
  return pairs;
}

/** Matte (coverage sum) of the given ids from a cryptomatte. */
export function cryptoMatte(img: ExrImage, cryptoName: string, ids: Set<number>): Float32Array {
  const out = new Float32Array(img.width * img.height);
  for (const { id, cov } of cryptoChannels(img, cryptoName)) {
    for (let i = 0; i < out.length; i++) if (cov[i] > 0 && ids.has(idBits(id[i]))) out[i] += cov[i];
  }
  for (let i = 0; i < out.length; i++) if (out[i] > 1) out[i] = 1;
  return out;
}

// EXR worker: decodes off the UI thread. Analysis, layer previews, sequence checks and layer extraction.
import { decodeExr, layersOf, cryptoChannels, cryptoMatte, idBits, idColor, manifestIndex, splitName, type ExrImage, type LayerInfo } from './exr';
import { analyze } from './analyze';
import { sourceScan } from './source';
import { renderView } from './view';
import type { Space } from '../color/cm';

const url = (p: string) => `exr://file/${encodeURIComponent(p)}`;
const cache: { key: string; img: ExrImage }[] = [];
async function load(path: string, part = 0): Promise<ExrImage> {
  const key = `${path}#${part}`;
  const hit = cache.find((c) => c.key === key);
  if (hit) return hit.img;
  const res = await fetch(url(path));
  if (!res.ok) throw new Error(`Can't read ${path.split('/').pop()} (${res.status})`);
  const img = decodeExr(await res.arrayBuffer(), part);
  cache.unshift({ key, img });
  if (cache.length > 3) cache.pop();
  return img;
}

const chan = (img: ExrImage, name: string) => img.channels.find((c) => c.name === name);
function layerInfo(img: ExrImage, name: string): LayerInfo {
  const l = layersOf(img.channels.map((c) => c.name), img.header).find((x) => x.name === name);
  if (!l) throw new Error(`Layer “${name}” isn't in this file`);
  return l;
}

/** RGBA preview of a layer + what the numbers mean. */
function layerPreview(img: ExrImage, name: string, picked: number[]) {
  const L = layerInfo(img, name);
  const N = img.width * img.height;
  const out = new Float32Array(N * 4);
  const chs = L.channels.map((c) => chan(img, c)!.data);
  let note = '';
  let ids: Uint32Array | undefined, names: [number, string][] | undefined;
  if (L.kind === 'crypto' && L.crypto) {
    const pairs = cryptoChannels(img, L.crypto.name);
    const pick = new Set(picked);
    ids = new Uint32Array(N);
    for (let i = 0; i < N; i++) {
      let r = 0, g = 0, b = 0, best = 0;
      for (const { id, cov } of pairs) {
        const c = cov[i];
        if (!(c > 0)) continue;
        const u = idBits(id[i]);
        if (c > best) { best = c; ids[i] = u; }
        const [cr, cg, cb] = idColor(u);
        const k = pick.size && !pick.has(u) ? 0.18 : 1;
        r += cr * c * k; g += cg * c * k; b += cb * c * k;
      }
      out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = 1;
    }
    names = [...manifestIndex(L.crypto.manifest)];
    note = `Cryptomatte “${L.crypto.name}”: ${names.length} objects in the manifest. Click objects to pick them.`;
    return { data: out, width: img.width, height: img.height, kind: L.kind, raw: true, note, ids, names };
  }
  const sfx = L.channels.map((c) => splitName(c).suffix.toLowerCase());
  const ai = sfx.findIndex((s) => s === 'a' || s === 'alpha');
  const col = chs.filter((_, i) => i !== ai);
  const alpha = ai >= 0 ? chs[ai] : null;
  if (L.kind === 'depth') {
    let lo = Infinity, hi = -Infinity;
    const d = chs[0];
    for (let i = 0; i < N; i++) { const v = d[i]; if (isFinite(v) && v < 1e9) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    const span = hi > lo ? hi - lo : 1;
    for (let i = 0; i < N; i++) { const v = d[i]; const t = isFinite(v) && v < 1e9 ? (v - lo) / span : 1; out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = t; out[i * 4 + 3] = 1; }
    note = `Depth normalised for viewing: ${lo.toPrecision(5)} (black) → ${hi.toPrecision(5)} (white).`;
    return { data: out, width: img.width, height: img.height, kind: L.kind, raw: true, note };
  }
  const vec = L.kind === 'vector';
  for (let i = 0; i < N; i++) {
    for (let c = 0; c < 3; c++) {
      const src = col.length >= 3 ? col[c] : col.length === 2 ? (c < 2 ? col[c] : null) : col[0] || alpha;
      const v = src ? src[i] : 0;
      out[i * 4 + c] = vec ? v * 0.5 + 0.5 : v;
    }
    out[i * 4 + 3] = alpha ? alpha[i] : 1;
  }
  if (vec) note = 'Vectors shown as value × 0.5 + 0.5 (grey = zero).';
  else if (L.kind === 'matte') note = 'Matte shown as raw values (white = 1).';
  return { data: out, width: img.width, height: img.height, kind: L.kind, raw: L.kind !== 'beauty' && L.kind !== 'color', note };
}

function hashSample(img: ExrImage) {
  let h = 2166136261;
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  for (const c of img.channels.slice(0, 4)) for (let i = 0; i < c.data.length; i += 97) { f[0] = c.data[i]; h = Math.imul(h ^ u[0], 16777619); }
  return h >>> 0;
}

type Msg =
  | { id: number; cmd: 'analyze'; path: string; space: Space; part?: number }
  | { id: number; cmd: 'layer'; path: string; layer: string; picked?: number[]; part?: number }
  | { id: number; cmd: 'scan'; paths: string[] }
  | { id: number; cmd: 'view'; path: string; space: Space; view: string; maxW: number }
  | { id: number; cmd: 'pixel'; path: string; x: number; y: number; layer?: string | null; part?: number }
  | { id: number; cmd: 'scan1'; path: string; space?: Space }
  | { id: number; cmd: 'cancel' };

/** Stats for one frame of the full check: NaN / Inf / negatives / max / hash (for held frames). */
async function scanFrame(path: string, space?: Space) {
  try {
    const res = await fetch(url(path));
    if (!res.ok) throw new Error('unreadable');
    const img = decodeExr(await res.arrayBuffer(), 0);
    const find = (...n: string[]) => img.channels.find((c) => n.includes(c.name))?.data;
    const r = find('R', 'r', 'Y'), g = find('G', 'g', 'Y'), b = find('B', 'b', 'Y');
    let nan = 0, inf = 0, neg = 0, max = -Infinity, min = Infinity, cnt = 0;
    if (r && g && b) for (const d of r === g ? [r] : [r, g, b]) for (let k = 0; k < d.length; k++) {
      const v = d[k];
      if (v !== v) nan++; else if (v === Infinity || v === -Infinity) inf++; else { if (v < 0) neg++; if (v > max) max = v; if (v < min) min = v; cnt++; }
    }
    return { ok: true, nan, inf, neg, min: cnt ? min : 0, values: cnt, max: cnt ? max : 0, hash: hashSample(img), w: img.width, h: img.height, channels: img.channels.length, src: space && r && g && b ? sourceScan(img, space) : undefined };
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err).replace(/^THREE\.EXRLoader: /, '') };
  }
}

let cancelled = new Set<number>();
const post = (m: any, transfer: Transferable[] = []) => (self as any).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<Msg>) => {
  const m = e.data;
  if (m.cmd === 'cancel') { cancelled.add((m as any).target); return; }
  try {
    if (m.cmd === 'analyze') {
      const img = await load(m.path, m.part);
      const a = analyze(img, m.space);
      post({ id: m.id, ok: true, result: a }, [a.mask.buffer, a.gamut.xy.buffer]);
    } else if (m.cmd === 'layer') {
      const img = await load(m.path, m.part);
      const r = layerPreview(img, m.layer, m.picked || []);
      post({ id: m.id, ok: true, result: r }, [r.data.buffer, ...(r.ids ? [r.ids.buffer] : [])]);
    } else if (m.cmd === 'pixel') {
      const img = await load(m.path, m.part);
      const x = Math.max(0, Math.min(img.width - 1, m.x)), y = Math.max(0, Math.min(img.height - 1, m.y));
      const i = y * img.width + x;
      const layers = layersOf(img.channels.map((c) => c.name), img.header);
      const L = layers.find((l) => l.name === (m.layer || 'rgba')) || layers[0];
      const values = L ? L.channels.map((n) => ({ name: n, v: chan(img, n)!.data[i], type: chan(img, n)!.type })) : [];
      let objects: { name: string; cov: number }[] | undefined;
      if (L?.kind === 'crypto' && L.crypto) {
        const names = manifestIndex(L.crypto.manifest);
        objects = cryptoChannels(img, L.crypto.name)
          .map(({ id, cov }) => ({ u: idBits(id[i]), cov: cov[i] }))
          .filter((o) => o.cov > 0)
          .sort((a, b) => b.cov - a.cov)
          .slice(0, 4)
          .map((o) => ({ name: names.get(o.u) || `id ${o.u.toString(16).padStart(8, '0')}`, cov: o.cov, id: o.u }));
      }
      post({ id: m.id, ok: true, result: { x, y, values, objects } });
    } else if (m.cmd === 'scan1') {
      // one frame for the parallel full check (pool workers): stats only, nothing cached
      post({ id: m.id, ok: true, result: await scanFrame(m.path, m.space) });
    } else if (m.cmd === 'scan') {
      let prevHash = -1;
      for (let i = 0; i < m.paths.length; i++) {
        if (cancelled.has(m.id)) break;
        const p = m.paths[i];
        let row: any = { i };
        try {
          const res = await fetch(url(p));
          if (!res.ok) throw new Error('unreadable');
          const img = decodeExr(await res.arrayBuffer(), 0);
          const find = (...n: string[]) => img.channels.find((c) => n.includes(c.name))?.data;
          const r = find('R', 'r', 'Y'), g = find('G', 'g', 'Y'), b = find('B', 'b', 'Y');
          let nan = 0, inf = 0, neg = 0, max = -Infinity, min = Infinity, sum = 0, cnt = 0;
          if (r && g && b) for (let k = 0; k < r.length; k++) for (const v of [r[k], g[k], b[k]]) {
            if (v !== v) nan++; else if (!isFinite(v)) inf++; else { if (v < 0) neg++; if (v > max) max = v; if (v < min) min = v; sum += v; cnt++; }
          }
          const hash = hashSample(img);
          row = { i, ok: true, nan, inf, neg, min: cnt ? min : 0, values: cnt, max: cnt ? max : 0, mean: cnt ? sum / cnt : 0, dup: hash === prevHash, w: img.width, h: img.height, channels: img.channels.length };
          prevHash = hash;
        } catch (err: any) {
          row = { i, ok: false, error: String(err?.message || err).replace(/^THREE\.EXRLoader: /, '') };
          prevHash = -1;
        }
        post({ id: m.id, progress: row });
      }
      post({ id: m.id, ok: true, result: { done: true, cancelled: cancelled.has(m.id) } });
      cancelled.delete(m.id);
    } else if (m.cmd === 'view') {
      const img = await load(m.path);
      const r = renderView(img, m.space, m.view as any, m.maxW);
      post({ id: m.id, ok: true, result: r }, [r.data.buffer]);
    }
  } catch (err: any) {
    post({ id: m.id, ok: false, error: String(err?.message || err).replace(/^THREE\.EXRLoader: /, '') });
  }
};

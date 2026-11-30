// Minimal OpenEXR writer: single part, scanline, ZIP (16-line) or no compression, half or float channels.
// Used to write extracted layers / mattes. Pure (runs in the EXR worker and in tests).
import { zlibSync } from 'three/examples/jsm/libs/fflate.module.js';

export interface WriteChannel { name: string; data: Float32Array; type?: 'half' | 'float' }
export interface WriteOpts {
  width: number;
  height: number;
  channels: WriteChannel[];
  compression?: 'zip' | 'none';
  dataWindow?: [number, number, number, number]; // xMin yMin xMax yMax (defaults to the image)
  displayWindow?: [number, number, number, number];
  chromaticities?: number[]; // rx ry gx gy bx by wx wy
  strings?: Record<string, string>; // extra string attributes
}

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
/** float → half bits, round-to-nearest-even (what OpenEXR's half() does). */
export function toHalf(v: number): number {
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const e = (x >>> 23) & 0xff;
  let m = x & 0x7fffff;
  if (e === 0xff) return sign | 0x7c00 | (m ? 0x200 : 0);
  const E = e - 127 + 15;
  if (E >= 0x1f) return sign | 0x7c00;
  if (E <= 0) {
    if (E < -10) return sign;
    m |= 0x800000;
    const shift = 14 - E;
    let hm = m >>> shift;
    const rem = m & ((1 << shift) - 1), half = 1 << (shift - 1);
    if (rem > half || (rem === half && hm & 1)) hm++;
    return sign | hm;
  }
  let h = sign | (E << 10) | (m >>> 13);
  const rem = m & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && h & 1)) h++;
  return h;
}

class Buf {
  a = new Uint8Array(1 << 16);
  n = 0;
  private need(k: number) { if (this.n + k > this.a.length) { const b = new Uint8Array(Math.max(this.a.length * 2, this.n + k)); b.set(this.a); this.a = b; } }
  u8(v: number) { this.need(1); this.a[this.n++] = v; }
  i32(v: number) { this.need(4); new DataView(this.a.buffer).setInt32(this.n, v, true); this.n += 4; }
  f32(v: number) { this.need(4); new DataView(this.a.buffer).setFloat32(this.n, v, true); this.n += 4; }
  u64(v: number) { this.need(8); const d = new DataView(this.a.buffer); d.setUint32(this.n, v >>> 0, true); d.setUint32(this.n + 4, Math.floor(v / 2 ** 32), true); this.n += 8; }
  str(s: string) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i) & 0xff); this.u8(0); }
  bytes(b: Uint8Array) { this.need(b.length); this.a.set(b, this.n); this.n += b.length; }
  out() { return this.a.slice(0, this.n); }
}

function attr(b: Buf, name: string, type: string, body: (x: Buf) => void) {
  const t = new Buf();
  body(t);
  b.str(name);
  b.str(type);
  b.i32(t.n);
  b.bytes(t.out());
}

/** OpenEXR ZIP pre-filter: split even/odd bytes, then delta-encode. */
function zipFilter(raw: Uint8Array): Uint8Array {
  const n = raw.length;
  const t = new Uint8Array(n);
  let t1 = 0, t2 = (n + 1) >> 1;
  for (let i = 0; i < n; i++) { if (i & 1) t[t2++] = raw[i]; else t[t1++] = raw[i]; }
  let p = t[0];
  for (let i = 1; i < n; i++) { const d = (t[i] - p + 384) & 0xff; p = t[i]; t[i] = d; }
  return t;
}

export function writeExr(o: WriteOpts): Uint8Array {
  const { width: w, height: h } = o;
  const chans = [...o.channels].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); // EXR wants sorted names
  const comp = o.compression || 'zip';
  const dw = o.dataWindow || [0, 0, w - 1, h - 1];
  const dsp = o.displayWindow || dw;
  const b = new Buf();
  b.i32(20000630);
  b.u8(2); b.u8(0); b.u8(0); b.u8(0); // version 2, scanline single part
  attr(b, 'channels', 'chlist', (x) => {
    for (const c of chans) { x.str(c.name); x.i32(c.type === 'float' ? 2 : 1); x.u8(0); x.u8(0); x.u8(0); x.u8(0); x.i32(1); x.i32(1); }
    x.u8(0);
  });
  attr(b, 'compression', 'compression', (x) => x.u8(comp === 'zip' ? 3 : 0));
  attr(b, 'dataWindow', 'box2i', (x) => dw.forEach((v) => x.i32(v)));
  attr(b, 'displayWindow', 'box2i', (x) => dsp.forEach((v) => x.i32(v)));
  attr(b, 'lineOrder', 'lineOrder', (x) => x.u8(0));
  attr(b, 'pixelAspectRatio', 'float', (x) => x.f32(1));
  attr(b, 'screenWindowCenter', 'v2f', (x) => { x.f32(0); x.f32(0); });
  attr(b, 'screenWindowWidth', 'float', (x) => x.f32(1));
  if (o.chromaticities) attr(b, 'chromaticities', 'chromaticities', (x) => o.chromaticities!.forEach((v) => x.f32(v)));
  for (const [k, v] of Object.entries(o.strings || {})) attr(b, k, 'string', (x) => { for (let i = 0; i < v.length; i++) x.u8(v.charCodeAt(i) & 0xff); });
  b.u8(0); // end of header

  const lpb = comp === 'zip' ? 16 : 1;
  const blocks = Math.ceil(h / lpb);
  const tablePos = b.n;
  for (let i = 0; i < blocks; i++) b.u64(0);
  const offsets: number[] = [];
  const bpp = chans.reduce((a, c) => a + (c.type === 'float' ? 4 : 2), 0);
  for (let bi = 0; bi < blocks; bi++) {
    const y0 = bi * lpb, lines = Math.min(lpb, h - y0);
    const raw = new Uint8Array(lines * w * bpp);
    const dv = new DataView(raw.buffer);
    let o2 = 0;
    for (let y = y0; y < y0 + lines; y++) {
      for (const c of chans) {
        const row = y * w;
        if (c.type === 'float') for (let x = 0; x < w; x++) { dv.setFloat32(o2, c.data[row + x], true); o2 += 4; }
        else for (let x = 0; x < w; x++) { dv.setUint16(o2, toHalf(c.data[row + x]), true); o2 += 2; }
      }
    }
    let data = raw;
    if (comp === 'zip') {
      const z = zlibSync(zipFilter(raw), { level: 4 });
      if (z.length < raw.length) data = z;
    }
    offsets.push(b.n);
    b.i32(y0 + dw[1]);
    b.i32(data.length);
    b.bytes(data);
  }
  const outB = b.out();
  const dv = new DataView(outB.buffer);
  offsets.forEach((v, i) => { dv.setUint32(tablePos + i * 8, v >>> 0, true); dv.setUint32(tablePos + i * 8 + 4, Math.floor(v / 2 ** 32), true); });
  return outB;
}

// Turn a decoded EXR frame into 8-bit display pixels (runs in the worker).
// ACES views use a 33³ table baked from the reference ACES 1.x RRT + ODT in cm.ts, indexed in ACEScct,
// so the whole frame costs a log and a trilinear lookup per pixel.
import * as cm from '../color/cm';
import type { ExrImage } from './exr';
import type { ViewMode } from '../types';

const N = 33;
const luts = new Map<string, Float32Array>();
function acesLut(out: 'srgb' | 'rec709') {
  let t = luts.get(out);
  if (t) return t;
  t = new Float32Array(N * N * N * 3);
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const v = cm.acesOutput([cm.fromAcescct(r / (N - 1)), cm.fromAcescct(g / (N - 1)), cm.fromAcescct(b / (N - 1))], out);
    const o = ((b * N + g) * N + r) * 3;
    t[o] = v[0]; t[o + 1] = v[1]; t[o + 2] = v[2];
  }
  luts.set(out, t);
  return t;
}
function sample(t: Float32Array, r: number, g: number, b: number, out: number[]) {
  const f = (x: number) => Math.max(0, Math.min(N - 1.0001, x * (N - 1)));
  const x = f(r), y = f(g), z = f(b);
  const x0 = x | 0, y0 = y | 0, z0 = z | 0, dx = x - x0, dy = y - y0, dz = z - z0;
  for (let c = 0; c < 3; c++) {
    const at = (i: number, j: number, k: number) => t[(((z0 + k) * N + (y0 + j)) * N + (x0 + i)) * 3 + c];
    const c00 = at(0, 0, 0) + (at(1, 0, 0) - at(0, 0, 0)) * dx, c10 = at(0, 1, 0) + (at(1, 1, 0) - at(0, 1, 0)) * dx;
    const c01 = at(0, 0, 1) + (at(1, 0, 1) - at(0, 0, 1)) * dx, c11 = at(0, 1, 1) + (at(1, 1, 1) - at(0, 1, 1)) * dx;
    const c0 = c00 + (c10 - c00) * dy, c1 = c01 + (c11 - c01) * dy;
    out[c] = c0 + (c1 - c0) * dz;
  }
}
// sRGB encode through a table (display precision is all we need)
const SN = 4096, SRGB = new Float32Array(SN + 1);
for (let i = 0; i <= SN; i++) SRGB[i] = cm.srgbEncode(i / SN);
const enc = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : SRGB[Math.round(v * SN)]);

export function renderView(img: ExrImage, space: cm.Space, view: ViewMode, maxW: number) {
  const W = img.width, H = img.height;
  const step = Math.max(1, Math.ceil(W / Math.max(16, maxW)));
  const w = Math.floor(W / step), h = Math.floor(H / step);
  const data = new Uint8ClampedArray(w * h * 4);
  const find = (...n: string[]) => img.channels.find((c) => n.includes(c.name))?.data;
  const R = find('R', 'r', 'red', 'Y'), G = find('G', 'g', 'green', 'Y'), B = find('B', 'b', 'blue', 'Y');
  if (!R || !G || !B) {
    // no colour: show the first channel as grey
    const D = img.channels[0]?.data;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = D ? D[y * step * W + x * step] : 0; const o = (y * w + x) * 4; data[o] = data[o + 1] = data[o + 2] = (isFinite(v) ? Math.max(0, Math.min(1, v)) : 0) * 255; data[o + 3] = 255; }
    return { data, width: w, height: h, fullW: W, fullH: H };
  }
  const kind = cm.spaceKind(space);
  const display = kind === 'display' || view === 'raw';
  const toAP1 = cm.toAP1(space);
  const to709 = cm.mul(cm.fromAP1('lin709'), toAP1);
  const lut = view === 'aces-srgb' ? acesLut('srgb') : view === 'aces-709' ? acesLut('rec709') : null;
  const M = lut ? toAP1 : to709;
  const dec = (v: number) => (kind === 'linear' ? v : cm.decode(space, v));
  const o3 = [0, 0, 0];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * step * W + x * step, o = (y * w + x) * 4;
    let r = R[i], g = G[i], b = B[i];
    if (!(isFinite(r) && isFinite(g) && isFinite(b))) { data[o] = 255; data[o + 1] = 0; data[o + 2] = 255; data[o + 3] = 255; continue; } // NaN / Inf: magenta
    if (display) { data[o] = r * 255; data[o + 1] = g * 255; data[o + 2] = b * 255; data[o + 3] = 255; continue; }
    r = dec(r); g = dec(g); b = dec(b);
    const a = M[0] * r + M[1] * g + M[2] * b, bb = M[3] * r + M[4] * g + M[5] * b, c = M[6] * r + M[7] * g + M[8] * b;
    if (lut) {
      sample(lut, cm.toAcescct(a), cm.toAcescct(bb), cm.toAcescct(c), o3);
      data[o] = o3[0] * 255; data[o + 1] = o3[1] * 255; data[o + 2] = o3[2] * 255;
    } else {
      data[o] = enc(a) * 255; data[o + 1] = enc(bb) * 255; data[o + 2] = enc(c) * 255;
    }
    data[o + 3] = 255;
  }
  return { data, width: w, height: h, fullW: W, fullH: H };
}

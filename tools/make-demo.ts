// Write a folder of synthetic EXR sequences with known problems, to try EXRcheck on:
//   npm run demo            (writes ./demo)
// Everything is generated here (no real footage): a sky, a sun, hills, a moving ball and film grain, in ACEScg.
import fs from 'node:fs';
import path from 'node:path';
import { writeExr } from '../src/exr/write.ts';
import * as cm from '../src/color/cm.ts';

const OUT = process.argv[2] || 'demo';
const W = 1280, H = 720, FRAMES = 24, FIRST = 1001;
const AP1 = [0.713, 0.293, 0.165, 0.83, 0.128, 0.044, 0.32168, 0.33767];
const M709 = cm.convert(cm.PRIMARIES.rec709, cm.PRIMARIES.ap1);
let seed = 11;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-9, rnd()))) * Math.cos(2 * Math.PI * rnd());

/** One frame of the scene, scene-linear ACEScg (values well above 1.0 in the sun). */
function scene(f: number) {
  const R = new Float32Array(W * H), G = new Float32Array(W * H), B = new Float32Array(W * H), A = new Float32Array(W * H);
  const bx = 300 + f * 22, by = 470 - Math.abs(Math.sin(f / 4)) * 140, br = 70;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const u = x / W, v = y / H;
    // sky (bluer up top), sun, hills
    let r = 0.06 + 0.25 * v, g = 0.12 + 0.28 * v, b = 0.35 + 0.15 * v;
    const ds = Math.hypot(x - 960, y - 210);
    const sun = 12 * Math.exp(-((ds / 38) ** 2)) + 0.9 * Math.exp(-ds / 160);
    r += sun * 1.0; g += sun * 0.78; b += sun * 0.45;
    const hill = 520 + 40 * Math.sin(u * 7 + 1) + 22 * Math.sin(u * 19);
    if (y > hill) { const d = (y - hill) / (H - hill); r = 0.05 + 0.03 * d; g = 0.09 + 0.05 * d; b = 0.03 + 0.02 * d; }
    // a ball
    const db = Math.hypot(x - bx, y - by);
    if (db < br) { const sh = Math.max(0.08, 1 - (Math.hypot(x - bx + 25, y - by + 25) / (br * 1.6))); r = 0.9 * sh; g = 0.06 * sh; b = 0.05 * sh; }
    const n = () => 1 + 0.025 * gauss();
    R[i] = r * n(); G[i] = g * n(); B[i] = b * n(); A[i] = 1;
  }
  return { R, G, B, A };
}

function write(dir: string, name: string, f: number, c: ReturnType<typeof scene>, strings: Record<string, string> = {}) {
  fs.mkdirSync(path.join(OUT, dir), { recursive: true });
  const bytes = writeExr({ width: W, height: H, compression: 'zip', chromaticities: AP1, strings: { software: 'EXRcheck demo generator', ...strings },
    channels: [{ name: 'R', data: c.R, type: 'half' }, { name: 'G', data: c.G, type: 'half' }, { name: 'B', data: c.B, type: 'half' }, { name: 'A', data: c.A, type: 'half' }] });
  fs.writeFileSync(path.join(OUT, dir, `${name}.${f}.exr`), bytes);
}

/** A busy 8-bit sRGB texture (stands in for an AI-generated PNG), converted to linear ACEScg like a Nuke Read would. */
function paste8bit(c: ReturnType<typeof scene>, x0: number, y0: number, w: number, h: number) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const code = (k: number) => Math.max(0, Math.min(255, Math.round(120 + 80 * Math.sin((x + k * 31) / 11) * Math.cos((y - k * 7) / 17) + 40 * Math.sin((x * y + k * 999) / 700))));
    const lin = [code(0), code(1), code(2)].map((v) => cm.srgbDecode(v / 255)) as cm.V3;
    const a = cm.apply(M709, lin);
    const i = (y0 + y) * W + x0 + x;
    c.R[i] = a[0]; c.G[i] = a[1]; c.B[i] = a[2];
  }
}

fs.rmSync(OUT, { recursive: true, force: true });
let prev2: ReturnType<typeof scene> | null = null;
for (let k = 0; k < FRAMES; k++) {
  const f = FIRST + k;
  const base = scene(k);
  // 1. clean
  write('vendorA/DEMO_010_comp_v001', 'DEMO_010_comp_v001', f, base);
  // 2. broken delivery: NaNs, a missing frame, a held frame, a black frame
  // frame 1016 is an exact copy of 1015 (a held frame)
  const c2 = k === 15 && prev2 ? { R: new Float32Array(prev2.R), G: new Float32Array(prev2.G), B: new Float32Array(prev2.B), A: new Float32Array(prev2.A) } : scene(k);
  prev2 = c2;
  if (f === 1005 || f === 1006) for (let i = 0; i < 400; i++) c2.G[(300 + (i % 20)) * W + 600 + Math.floor(i / 20)] = NaN;
  if (f === 1020) { c2.R.fill(0); c2.G.fill(0); c2.B.fill(0); }
  if (f !== 1010) write('vendorA/DEMO_020_comp_v002', 'DEMO_020_comp_v002', f, c2);
  // 3. an 8-bit "AI" element comped in
  const c3 = scene(k);
  paste8bit(c3, 700, 380, 420, 260);
  write('vendorB/DEMO_030_comp_v001', 'DEMO_030_comp_v001', f, c3, { 'nuke/input/filename': '/jobs/demo/elements/generated_castle_v02.png' });
}
// 4. a single still with a wrong (log) encoding: ACEScct values in a file that says it's linear
const s = scene(0);
for (const D of [s.R, s.G, s.B]) for (let i = 0; i < D.length; i++) D[i] = cm.toAcescct(Math.max(0, D[i]));
fs.mkdirSync(path.join(OUT, 'vendorB/stills'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'vendorB/stills/DEMO_040_still_v001.exr'), writeExr({ width: W, height: H, compression: 'zip', chromaticities: AP1, channels: [{ name: 'R', data: s.R, type: 'half' }, { name: 'G', data: s.G, type: 'half' }, { name: 'B', data: s.B, type: 'half' }] }));
console.log(`Wrote demo EXRs to ${path.resolve(OUT)}`);

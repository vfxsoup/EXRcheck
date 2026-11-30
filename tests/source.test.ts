// 8-bit / AI source detection on synthetic frames: a grainy float "plate" with an 8-bit sRGB patch comped in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cm from '../src/color/cm.ts';
import { sourceScan, headerHits, stairs, T_STRONG, TILE } from '../src/exr/source.ts';
import type { ExrImage } from '../src/exr/exr.ts';

const dv = new DataView(new ArrayBuffer(2)) as any;
const half = (v: number) => { dv.setFloat16(0, v); return dv.getFloat16(0); };
let seed = 7;
const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
const gauss = () => { const u = Math.max(1e-9, rnd()), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const M709 = cm.convert(cm.PRIMARIES.rec709, cm.PRIMARIES.ap1);

function plate(W: number, H: number) {
  const R = new Float32Array(W * H), G = new Float32Array(W * H), B = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const base = 0.05 + 0.4 * (x / W) + 0.1 * Math.sin(y / 23) ** 2;
    const n = () => 1 + 0.04 * gauss();
    R[i] = half(base * 0.9 * n()); G[i] = half(base * n()); B[i] = half(base * 1.1 * n());
  }
  return { R, G, B };
}
const image = (W: number, H: number, c: { R: Float32Array; G: Float32Array; B: Float32Array }, header: Record<string, any> = {}): ExrImage =>
  ({ width: W, height: H, header, parts: [], part: 0, channels: [{ name: 'B', type: 'half', data: c.B }, { name: 'G', type: 'half', data: c.G }, { name: 'R', type: 'half', data: c.R }] });

/** Comp an 8-bit sRGB "AI image" into the plate: codes/255 → linear → Rec.709 to AP1 → half. */
function paste8bit(W: number, c: ReturnType<typeof plate>, x0: number, y0: number, w: number, h: number, grain = 0) {
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const code = (k: number) => Math.max(0, Math.min(255, Math.round(128 + 70 * Math.sin((x + k * 17) / 9) * Math.cos((y - k * 5) / 13) + 30 * Math.sin((x * y) / 400))));
    const lin = [code(0), code(1), code(2)].map((v) => cm.srgbDecode(v / 255)) as cm.V3;
    const ap1 = cm.apply(M709, lin);
    const i = (y0 + y) * W + x0 + x;
    const n = () => (grain ? 1 + grain * gauss() : 1);
    c.R[i] = half(ap1[0] * n()); c.G[i] = half(ap1[1] * n()); c.B[i] = half(ap1[2] * n());
  }
}

test('a clean float plate is not flagged', () => {
  const W = 640, H = 384;
  const s = sourceScan(image(W, H, plate(W, H)), 'acescg');
  assert.ok(s.tested > 40, `tested ${s.tested}`);
  assert.equal(s.strong, 0);
  assert.equal(s.verdict, null, `weak ${s.weak}`);
});

test('an 8-bit sRGB patch comped into ACEScg is found, in the right tiles', () => {
  const W = 640, H = 384;
  const c = plate(W, H);
  paste8bit(W, c, 256, 128, 256, 192);
  const s = sourceScan(image(W, H, c), 'acescg');
  assert.equal(s.verdict, 'strong');
  assert.match(String(s.enc), /sRGB/);
  assert.ok(s.why.includes('lattice'));
  // tiles fully inside the patch are strong, tiles far outside are not
  const at = (tx: number, ty: number) => s.map[ty * s.cols + tx];
  for (let ty = 2; ty < 5; ty++) for (let tx = 4; tx < 8; tx++) assert.equal(at(tx, ty), T_STRONG, `inside ${tx},${ty}`);
  for (const [tx, ty] of [[0, 0], [9, 0], [0, 5], [1, 1]]) assert.notEqual(at(tx, ty), T_STRONG, `outside ${tx},${ty}`);
});

test('banding in an 8-bit sky survives grain added on top (steps test)', () => {
  const W = 512, H = 256;
  const c = plate(W, H);
  // a gentle vertical sky gradient in 8-bit sRGB (about 0.4 code per row-pair → visible bands), then 2% grain
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const code = Math.round(90 + (y / H) * 22);
    const lin = cm.srgbDecode(code / 255);
    const ap1 = cm.apply(M709, [lin * 0.8, lin * 0.9, lin] as cm.V3);
    const i = y * W + x;
    const n = () => 1 + 0.02 * gauss();
    c.R[i] = half(ap1[0] * n()); c.G[i] = half(ap1[1] * n()); c.B[i] = half(ap1[2] * n());
  }
  const s = sourceScan(image(W, H, c), 'acescg');
  assert.ok(s.why.includes('steps'), JSON.stringify({ why: s.why, weak: s.weak, strong: s.strong }));
  assert.ok(s.verdict, 'flagged');
});

test('a smooth float gradient with grain is not mistaken for banding', () => {
  const W = 512, H = 256;
  const c = plate(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const lin = cm.srgbDecode((90 + (y / H) * 22) / 255);
    const i = y * W + x;
    const n = () => 1 + 0.02 * gauss();
    c.R[i] = half(lin * 0.8 * n()); c.G[i] = half(lin * 0.9 * n()); c.B[i] = half(lin * n());
  }
  const s = sourceScan(image(W, H, c), 'acescg');
  assert.ok(!s.why.includes('steps'), JSON.stringify({ why: s.why }));
  assert.equal(s.verdict, null);
});

test('stair detector: even steps yes, ramps and noise no', () => {
  const st = Array.from({ length: TILE }, (_, i) => 100 + Math.floor(i / 8));
  assert.ok(stairs(st));
  assert.ok(!stairs(Array.from({ length: TILE }, (_, i) => 100 + i * 0.2)));
  assert.ok(!stairs(Array.from({ length: TILE }, (_, i) => 100 + i * 0.8)));
  assert.ok(!stairs(Array.from({ length: TILE }, () => 100 + rnd() * 5)));
});

test('header hits: 8-bit file names and AI tools passed through by Nuke', () => {
  const h = headerHits({ 'nuke/input/filename': '/mnt/vendor/ai/castle_v03.png', software: 'Nuke 15.1v3', owner: 'jo', 'exr/comments': 'Firefly generative fill', compression: 'zip' });
  assert.equal(h.length, 2);
  assert.match(h[0], /castle_v03\.png/);
  assert.deepEqual(headerHits({ software: 'Nuke 15.1v3', 'nuke/input/filename': '/plates/A001_C003.%04d.exr' }), []);
});

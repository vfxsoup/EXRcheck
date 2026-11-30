// EXR decoding (every compression, written by the real OpenEXR 3.3 library), layers, cryptomatte, analysis, writer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { decodeExr, layersOf, cryptoMatte, hexToId, type ExrImage } from '../src/exr/exr.ts';
import { analyze, identifyPrimaries } from '../src/exr/analyze.ts';
import { writeExr, toHalf } from '../src/exr/write.ts';

const F = path.join(import.meta.dirname, 'fixtures', 'exr');
const load = (n: string) => { const b = fs.readFileSync(path.join(F, n)); return decodeExr(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const W = 40, H = 70;
const f16 = (v: number) => { const dv = new DataView(new ArrayBuffer(2)) as any; dv.setFloat16(0, v); return dv.getFloat16(0); };
// the generator's values (tests/fixtures/exr was written with OpenEXR from the same formulas)
function val(c: number, x: number, y: number) {
  if (c === 0 && x === 3 && y === 5) return NaN;
  if (c === 1 && x === 7 && y === 9) return Infinity;
  const u = (x + 0.5) / W, v = (y + 0.5) / H;
  return [Math.fround(0.18 * Math.pow(2, (u - 0.5) * 12)), Math.fround(v * 2 - 0.25), Math.fround(0.05 + 0.5 * u * v), x < 20 ? 1 : 0.5, x > 10 && x < 30 && y > 20 && y < 50 ? 1 : 0, Math.fround(1.5 + x * 10 + y * 100)][c];
}
const ch = (img: ExrImage, n: string) => img.channels.find((c) => c.name === n)!.data;

const LOSSLESS = ['none', 'rle', 'zips', 'zip', 'piz', 'tiled_zip'];
const LOSSY = ['pxr24', 'b44', 'b44a', 'dwaa', 'dwab'];

test('lossless compressions decode every channel exactly (half, float, uint, NaN, Inf)', () => {
  for (const c of LOSSLESS) {
    const img = load(`layers_${c}.exr`);
    assert.equal(img.width, W);
    assert.equal(img.channels.length, 11, c);
    const names = ['R', 'G', 'B', 'A', 'matte.R'];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      names.forEach((n, k) => { const e = f16(val(k, x, y)), a = ch(img, n)[i]; assert.ok(Object.is(a, e) || a === e, `${c} ${n} @${x},${y}: ${a} vs ${e}`); });
      assert.equal(ch(img, 'depth.Z')[i], val(5, x, y), `${c} depth`);
      assert.equal(ch(img, 'id.R')[i], x * 1000 + y, `${c} uint`);
    }
  }
});

test('lossy compressions stay close (PXR24, B44, DWAA/DWAB incl. mixed half/float/uint channels)', () => {
  for (const c of LOSSY) {
    const img = load(`layers_${c}.exr`);
    let worst = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if ((x === 3 && y === 5) || (x === 7 && y === 9)) continue;
      for (const [k, n] of [[0, 'R'], [2, 'B'], [3, 'A'], [4, 'matte.R']] as const) worst = Math.max(worst, Math.abs(ch(img, n)[i] - val(k, x, y)) / Math.max(0.05, Math.abs(val(k, x, y))));
      assert.equal(ch(img, 'id.R')[i], x * 1000 + y, `${c} uint must stay exact`);
    }
    assert.ok(worst < 0.06, `${c} worst relative error ${worst}`);
  }
});

test('layers, kinds and cryptomatte matte', () => {
  const img = load('layers_zip.exr');
  const L = layersOf(img.channels.map((c) => c.name), img.header);
  const kinds = Object.fromEntries(L.map((l) => [l.name, l.kind]));
  assert.deepEqual(kinds, { rgba: 'beauty', matte: 'matte', CryptoObject00: 'crypto', depth: 'depth', id: 'matte' });
  const cl = L.find((l) => l.kind === 'crypto')!;
  assert.equal(cl.crypto!.name, 'CryptoObject');
  assert.equal(cl.crypto!.manifest!['/scene/car'], '40a0c3d1');
  // "car" owns the middle third; on x % 13 === 0 columns it has 60% coverage (rank 0), elsewhere it's the rank-1 neighbour of hero with 0 coverage
  const m = cryptoMatte(img, 'CryptoObject', new Set([hexToId('40a0c3d1')]));
  assert.ok(Math.abs(m[0 * W + 20] - 1) < 1e-6, 'car fully covers x=20');
  assert.ok(Math.abs(m[0 * W + 26] - 0.6) < 1e-6, 'x=26 (26%13==0) is 60% car');
  assert.ok(Math.abs(m[0 * W + 13] - 0.4) < 1e-6, 'x=13: hero 60% + car 40% as rank 1');
  assert.equal(m[0 * W + 2], 0);
});

test('analysis finds the NaN, the Inf, negatives, AP1 primaries and that it is scene-linear', () => {
  const a = analyze(load('layers_piz.exr'), 'acescg');
  assert.equal(a.problems.nan, 1);
  assert.equal(a.problems.inf, 1);
  assert.ok(a.problems.neg > 0);
  assert.equal(a.stats.find((s) => s.name === 'R')!.nan, 1);
  assert.equal(a.header.primaries!.space, 'acescg');
  assert.equal(a.header.compression, 'piz');
  assert.ok(a.header.hints.some((h) => h.key === 'oiio:ColorSpace' && h.value === 'ACEScg'));
  assert.equal(a.guess.kind, 'linear');
  assert.equal(a.mask.length, W * H);
  assert.ok(a.alpha && a.alpha.overRgb > 0, 'RGB > alpha where alpha = 0.5');
  assert.equal(identifyPrimaries([0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.3127, 0.329]).space, 'lin709');
});

test('writer: ZIP and uncompressed round-trip through the decoder; half rounding is round-to-nearest-even', () => {
  const w = 33, h = 37;
  const a = Float32Array.from({ length: w * h }, (_, i) => Math.sin(i) * 3);
  const z = Float32Array.from({ length: w * h }, (_, i) => i * 1.25 + 0.001);
  for (const compression of ['zip', 'none'] as const) {
    const out = writeExr({ width: w, height: h, compression, channels: [{ name: 'R', data: a }, { name: 'depth.Z', data: z, type: 'float' }], chromaticities: [0.713, 0.293, 0.165, 0.83, 0.128, 0.044, 0.32168, 0.33767] });
    const back = decodeExr(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
    assert.deepEqual(back.channels.map((c) => c.name), ['R', 'depth.Z']);
    ch(back, 'R').forEach((v, i) => assert.equal(v, f16(Math.fround(a[i]))));
    ch(back, 'depth.Z').forEach((v, i) => assert.equal(v, Math.fround(z[i])));
    assert.ok(Math.abs(back.header.chromaticities.redX - 0.713) < 1e-6);
  }
  const dv = new DataView(new ArrayBuffer(2)) as any;
  for (let i = 0; i < 20000; i++) { const v = Math.fround((Math.random() - 0.5) * 2 ** (Math.random() * 40 - 25)); dv.setFloat16(0, v); assert.equal(toHalf(v), dv.getUint16(0)); }
});

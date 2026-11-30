// The viewer's display transform (worker side).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderView } from '../src/exr/view.ts';
import type { ExrImage } from '../src/exr/exr.ts';

const img = (vals: number[]): ExrImage => {
  const d = new Float32Array(vals);
  return { width: vals.length, height: 1, header: {}, parts: [], part: 0, channels: [{ name: 'R', type: 'half', data: d }, { name: 'G', type: 'half', data: d }, { name: 'B', type: 'half', data: d }] };
};

test('ACES sRGB view: 18% grey lands mid-screen, brighter stays brighter, NaN shows magenta', () => {
  const r = renderView(img([0.18, 1, 8, NaN]), 'acescg', 'aces-srgb', 100);
  assert.equal(r.width, 4);
  const g = r.data[1] / 255;
  assert.ok(g > 0.33 && g < 0.45, `18% grey → ${g}`);
  assert.ok(r.data[4] > r.data[0] && r.data[8] > r.data[4]);
  assert.deepEqual([...r.data.slice(12, 15)], [255, 0, 255]);
});

test('plain sRGB view and raw view', () => {
  const s = renderView(img([0.18]), 'lin709', 'srgb', 100);
  assert.ok(Math.abs(s.data[0] - 118) <= 1, `sRGB 0.18 → ${s.data[0]}`);
  const raw = renderView(img([0.5]), 'acescg', 'raw', 100);
  assert.ok(Math.abs(raw.data[0] - 128) <= 1);
});

test('downscales to fit the requested width', () => {
  const r = renderView(img(new Array(1000).fill(0.2)), 'acescg', 'aces-srgb', 250);
  assert.equal(r.width, 250);
  assert.equal(r.fullW, 1000);
});

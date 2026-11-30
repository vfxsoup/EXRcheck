// "Did part of this frame come from an 8-bit image?" — e.g. an AI-generated PNG / JPEG comped into a shot.
// Runs on the already-decoded float data, tile by tile (64×64), so it costs little next to the decode itself.
//
// Tests per tile:
//  - lattice: undo the likely input conversion (sRGB / gamma 2.4 / 2.2 / ACES sRGB or Rec.709 view / none) and
//    see whether the values land on the 1/255 grid. Very specific: real float data lands anywhere.
//  - levels: far fewer distinct values per channel than float data of that range would have (≤ 256), which
//    survives a per-channel grade.
//  - steps: row / column averages (which average grain away) form a staircase of even steps — banding that
//    survives regrain.
// Plus a header scan for 8-bit file names and AI / upscaler tool names that Nuke passes through as metadata.
// Pure (no DOM), so it runs in the EXR worker and in tests.
import * as cm from '../color/cm';
import type { ExrImage } from './exr';

export const TILE = 64;
/** Tile verdicts in `SourceScan.map`. */
/** Tile verdicts: weak = one test only (often chance), agree = two tests or a near-fit to the grid, strong. */
export const T_SKIP = 0, T_CLEAN = 1, T_WEAK = 2, T_AGREE = 3, T_STRONG = 4;

export interface SourceScan {
  tile: number;
  width: number;
  height: number;
  cols: number;
  rows: number;
  /** One byte per tile: 0 not tested (flat / clipped), 1 clean, 2 one weak sign, 3 agreeing weak signs, 4 strong. */
  map: Uint8Array;
  tested: number;
  weak: number;
  strong: number;
  /** Encoding that best explains the suspect tiles (e.g. "sRGB"), when the lattice test found one. */
  enc: string | null;
  /** Which tests fired anywhere in the frame. */
  why: ('lattice' | 'levels' | 'steps')[];
  /** Header attributes that name an 8-bit image format or an AI / upscaling tool. */
  header: string[];
  /** Frame verdict: 'strong' / 'weak' / null. */
  verdict: 'strong' | 'weak' | null;
  ms: number;
}

interface Cand { id: string; label: string; aces?: 'srgb' | 'rec709' }
const CANDS: Cand[] = [
  { id: 'srgb', label: 'sRGB' },
  { id: 'g24', label: 'Rec.709 / gamma 2.4' },
  { id: 'g22', label: 'gamma 2.2' },
  { id: 'raw', label: 'stored values' },
  { id: 'aces-srgb', label: 'ACES sRGB view (inverse output transform)', aces: 'srgb' },
  { id: 'aces-709', label: 'ACES Rec.709 view (inverse output transform)', aces: 'rec709' },
];

// fixed pseudo-random sample positions inside a tile (same pattern every tile: cheap, reproducible)
const NS = 32;
const SAMPLES: [number, number][] = (() => {
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  return Array.from({ length: NS }, () => [Math.floor(rnd() * TILE), Math.floor(rnd() * TILE)] as [number, number]);
})();

const AI_HEADER = /\.(png|jpe?g|webp|gif|heic|avif|bmp)\b|midjourney|stable.?diffusion|\bsdxl\b|comfy.?ui|automatic1111|invoke.?ai|dall.?e|firefly|\brunway(ml)?\b|\bsora\b|\bkling\b|\bflux\.?1?\b|leonardo\.ai|ideogram|\bc2pa\b|content.?credentials|\bkrea\b|magnific|topaz|gigapixel|upscayl|real.?esrgan|\bgenerative\b|\bgen.?ai\b|\bai.?generated\b/i;
const SKIP_KEYS = /^(channels|compression|dataWindow|displayWindow|lineOrder|pixelAspectRatio|screenWindow|chromaticities|type|tiles|chunkCount|version)$/;

/** Header attributes that point at an 8-bit or AI source. */
export function headerHits(header: Record<string, any>): string[] {
  const out: string[] = [];
  const visit = (k: string, v: any, depth: number) => {
    if (out.length >= 6 || depth > 3 || SKIP_KEYS.test(k)) return;
    if (typeof v === 'string') { if (AI_HEADER.test(v) || AI_HEADER.test(k)) out.push(`${k}: ${v.length > 90 ? v.slice(0, 87) + '…' : v}`); }
    else if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) for (const [kk, vv] of Object.entries(v)) visit(k ? `${k}/${kk}` : kk, vv, depth + 1);
  };
  for (const [k, v] of Object.entries(header || {})) visit(k, v, 0);
  return out;
}

// distinct-value counting without clearing: stamp[key] = id of the last (tile, channel) that saw it
let stamp: Uint32Array | null = null;
let stampId = 0;
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);

/** Staircase of even steps in a profile (code values, 0–255 scale): banding under grain. */
export function stairs(p: Float64Array | number[]): boolean {
  const n = p.length;
  const net = p[n - 1] - p[0], an = Math.abs(net);
  if (!(an >= 2.5 && an <= 40)) return false;
  const big: number[] = [];
  let sb = 0, ab = 0, sq = 0, ns = 0;
  for (let i = 0; i + 1 < n; i++) {
    const d = p[i + 1] - p[i];
    if (Math.abs(d) >= 0.45) { big.push(Math.abs(d)); sb += d; ab += Math.abs(d); } else { sq += d * d; ns++; }
  }
  if (big.length < 2 || big.length > 0.55 * (n - 1)) return false;
  if (sb * Math.sign(net) < 0.8 * ab) return false; // the steps all go the same way
  if (ab < 0.7 * an || ab > 1.4 * an) return false; // and account for the whole change
  if (ns && Math.sqrt(sq / ns) > 0.25) return false; // between steps it's flat (grain averaged out)
  const mean = ab / big.length;
  let v = 0; for (const d of big) v += (d - mean) ** 2;
  const cv = Math.sqrt(v / big.length) / mean;
  big.sort((a, b) => a - b);
  const med = big[big.length >> 1];
  return med >= 0.6 && med <= 3 && cv <= 0.4;
}

/** Look for regions that came from an 8-bit (display-referred) image. `space` = how the file is encoded. */
export function sourceScan(img: ExrImage, space: cm.Space): SourceScan {
  const t0 = Date.now();
  const W = img.width, H = img.height;
  const cols = Math.ceil(W / TILE), rows = Math.ceil(H / TILE);
  const map = new Uint8Array(cols * rows);
  const header = headerHits(img.header);
  const find = (...n: string[]) => img.channels.find((c) => n.includes(c.name))?.data;
  const R = find('R', 'r', 'red', 'Y'), G = find('G', 'g', 'green', 'Y'), B = find('B', 'b', 'blue', 'Y');
  const empty = (): SourceScan => ({ tile: TILE, width: W, height: H, cols, rows, map, tested: 0, weak: 0, strong: 0, enc: null, why: [], header, verdict: header.length ? 'weak' : null, ms: Date.now() - t0 });
  if (!R || !G || !B) return empty();

  const linear = cm.spaceKind(space) === 'linear';
  const display = cm.spaceKind(space) === 'display';
  const toAP1 = cm.toAP1(space);
  const M = cm.mul(cm.fromAP1('lin709'), toAP1); // file primaries → Rec.709 primaries
  const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = M;
  // non-linear files: decode through a table (exact outside its range)
  const LO = -0.25, HI = 2, LN = 8192, lut = linear ? null : new Float32Array(LN + 1);
  if (lut) for (let k = 0; k <= LN; k++) lut[k] = cm.decode(space, LO + ((HI - LO) * k) / LN);
  const dec = (v: number) => {
    if (!lut) return v;
    const f = ((v - LO) / (HI - LO)) * LN;
    if (!(f >= 0 && f < LN)) return cm.decode(space, v);
    const k = f | 0, t = f - k;
    return lut[k] + (lut[k + 1] - lut[k]) * t;
  };
  const NC = CANDS.length;
  const sum = new Float64Array(NC), cnt = new Int32Array(NC);
  const codes = new Uint32Array(NC * 8); // 256-bit mask of green codes per candidate (is the tile textured?)
  const encTally = new Int32Array(NC);
  const why = new Set<SourceScan['why'][number]>();
  if (!stamp) stamp = new Uint32Array(1 << 19);
  const st = stamp;
  const rowP = new Float64Array(TILE), colP = new Float64Array(TILE);
  let tested = 0, weak = 0, strong = 0, agree = 0, single = 0;

  const dr = new Float64Array(NS), dg = new Float64Array(NS), db = new Float64Array(NS);
  const track = (k: number, e0: number, e1: number, e2: number) => {
    addDist(k, e0); addDist(k, e1); addDist(k, e2);
    const gc = Math.round(e1 * 255);
    if (gc >= 0 && gc < 256) codes[k * 8 + (gc >> 5)] |= 1 << (gc & 31);
  };
  const addDist = (k: number, e: number) => {
    const c = e * 255;
    if (!(c > 0.5 && c < 254.5)) return; // clipped / black: trivially on the grid
    const d = Math.abs(c - Math.round(c));
    sum[k] += d; cnt[k]++;
  };

  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) {
    const x0 = tx * TILE, y0 = ty * TILE;
    const tw = Math.min(TILE, W - x0), th = Math.min(TILE, H - y0);
    if (tw < 24 || th < 24) continue;
    // ---- lattice test on sampled pixels, for every candidate encoding
    sum.fill(0); cnt.fill(0); codes.fill(0);
    let ns = 0, gmin = 1e9, gmax = -1e9;
    for (let s = 0; s < NS; s++) {
      const sx = SAMPLES[s][0], sy = SAMPLES[s][1];
      if (sx >= tw || sy >= th) continue;
      const i = (y0 + sy) * W + x0 + sx;
      const r = R[i], g = G[i], b = B[i];
      if (!(isFinite(r) && isFinite(g) && isFinite(b))) continue;
      const lr = dec(r), lg = dec(g), lb = dec(b);
      dr[ns] = lr; dg[ns] = lg; db[ns] = lb; ns++;
      const a = Math.max(0, m0 * lr + m1 * lg + m2 * lb), bb = Math.max(0, m3 * lr + m4 * lg + m5 * lb), c = Math.max(0, m6 * lr + m7 * lg + m8 * lb);
      const pa = Math.pow(a, 1 / 2.4), pb = Math.pow(bb, 1 / 2.4), pc = Math.pow(c, 1 / 2.4);
      // sRGB from the 2.4 power (same curve above the toe)
      const se = (x: number, p24: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * p24 - 0.055);
      const sg0 = se(bb, pb);
      if (sg0 < gmin) gmin = sg0;
      if (sg0 > gmax) gmax = sg0;
      track(0, se(a, pa), sg0, se(c, pc));
      track(1, pa, pb, pc);
      track(2, Math.pow(a, 1 / 2.2), Math.pow(bb, 1 / 2.2), Math.pow(c, 1 / 2.2));
      track(3, r, g, b);
    }
    let cheap = 1;
    for (let k = 0; k < 4; k++) if (cnt[k] >= 45) cheap = Math.min(cheap, sum[k] / cnt[k]);
    // ACES view transforms are expensive: only when no simple curve fits, 8 samples first
    if (!display && cheap >= 0.08) for (let k = 4; k < NC; k++) {
      const out = CANDS[k].aces!;
      for (let s = 0; s < ns; s++) {
        if ((s === 4 && (!cnt[k] || sum[k] / cnt[k] > 0.18)) || (s === 10 && sum[k] / cnt[k] > 0.12)) break;
        const e = cm.acesOutput(cm.apply(toAP1, [dr[s], dg[s], db[s]]), out);
        track(k, e[0], e[1], e[2]);
      }
    }
    let best = -1, bestD = 1;
    for (let k = 0; k < NC; k++) {
      if (cnt[k] < 45) continue;
      let textured = 0;
      for (let w = 0; w < 8; w++) { let v = codes[k * 8 + w]; while (v) { v &= v - 1; textured++; } }
      if (textured < 6) continue;
      const d = sum[k] / cnt[k];
      if (d < bestD) { bestD = d; best = k; }
    }

    // ---- levels test: distinct values per channel (every other row) vs what float data of that range would have
    let lvFlags = 0, lvTested = 0;
    const levelsOf = (D: Float32Array) => {
      const id = ++stampId;
      if (stampId > 0xfffffff0) { st.fill(0); stampId = 1; }
      let distinct = 0, n = 0, kmin = 1 << 30, kmax = -1, vmin = Infinity, vmax = -Infinity;
      for (let y = 0; y < th; y += 2) {
        const o = (y0 + y) * W + x0;
        for (let x = 0; x < tw; x++) {
          const v = D[o + x];
          if (!(v > 0) || v === Infinity) continue;
          f32[0] = v;
          const key = u32[0] >>> 13; // half-float precision
          n++;
          if (key < kmin) { kmin = key; vmin = v; }
          if (key > kmax) { kmax = key; vmax = v; }
          if (st[key] !== id) { st[key] = id; distinct++; }
        }
      }
      if (n < 256 || kmax < 0) return;
      lvTested++;
      const steps = kmax - kmin + 1;
      // how many 8-bit codes the tile's range spans (sRGB-ish; a grade changes this by a factor, hence the slack)
      const codes8 = (cm.srgbEncode(Math.min(1, dec(vmax))) - cm.srgbEncode(Math.max(0, dec(vmin)))) * 255;
      // 8-bit: few values AND they fill the codes in range (a noise-free gradient or AA edge has few values but leaves codes empty)
      if (distinct >= 12 && distinct <= 256 && steps >= 6 * distinct && n >= 6 * distinct && distinct >= 0.5 * codes8 && distinct <= 1.6 * codes8 + 3) lvFlags++;
    };
    levelsOf(G);
    if (lvFlags && R !== G) { levelsOf(R); levelsOf(B); }
    const levels = R === G ? lvFlags === 1 : lvFlags >= 2;

    // ---- steps test: row / column averages of luminance, in sRGB code values
    // only smooth tiles can show banding: skip textured ones (sample spread > 50 codes) and flat ones
    let steps = false;
    const spread = (gmax - gmin) * 255;
    if (th === TILE && tw === TILE && ns >= 24 && spread >= 1.5 && spread <= 50) {
      rowP.fill(0); colP.fill(0);
      for (let y = 0; y < TILE; y++) {
        const o = (y0 + y) * W + x0;
        let rs = 0;
        // checkerboard: half the pixels, every row and column still averages 32 of them
        if (lut) for (let x = y & 1; x < TILE; x += 2) { const v = dec(G[o + x]); rs += v; colP[x] += v; }
        else for (let x = y & 1; x < TILE; x += 2) { const v = G[o + x]; rs += v; colP[x] += v; }
        rowP[y] = rs * 2;
      }
      for (let k = 0; k < TILE; k++) { rowP[k] = cm.srgbEncode(Math.max(0, rowP[k] / TILE)) * 255; colP[k] = cm.srgbEncode(Math.max(0, (colP[k] * 2) / TILE)) * 255; }
      steps = (isFinite(rowP[0]) && stairs(rowP)) || (isFinite(colP[0]) && stairs(colP));
    }

    const lattice = best >= 0 && bestD < 0.08;
    const latticeWeak = best >= 0 && bestD < 0.12;
    if (best < 0 && !lvTested && !steps) { map[ty * cols + tx] = T_SKIP; continue; }
    tested++;
    let v = T_CLEAN;
    if (lattice || (levels && steps)) v = T_STRONG;
    else if (latticeWeak || levels || steps) v = T_WEAK;
    if (v === T_WEAK && (+latticeWeak + +levels + +steps >= 2 || latticeWeak)) v = T_AGREE;
    map[ty * cols + tx] = v;
    if (v === T_STRONG) strong++; else if (v >= T_WEAK) weak++;
    if (v === T_AGREE) agree++; else if (v === T_WEAK) single++;
    if (lattice) { why.add('lattice'); encTally[best]++; }
    if (levels && v >= T_WEAK) why.add('levels');
    if (steps && v >= T_WEAK) why.add('steps');
  }

  let encK = -1;
  for (let k = 0; k < NC; k++) if (encTally[k] && (encK < 0 || encTally[k] > encTally[encK])) encK = k;
  // isolated weak tiles happen by chance; a cluster of them, or strong tiles, is the signal
  // weak: several tiles where two tests agree (or the grid nearly fits), or lots of single-test tiles
  const verdict = strong >= 2 ? 'strong' : agree + strong >= 3 || single >= Math.max(12, 0.1 * tested) ? 'weak' : header.length ? 'weak' : null;
  return { tile: TILE, width: W, height: H, cols, rows, map, tested, weak, strong, enc: encK >= 0 ? CANDS[encK].label : null, why: [...why], header, verdict, ms: Date.now() - t0 };
}

/** Merge a frame's tile map into a running "worst over the sequence" map. */
export function mergeMaps(into: Uint8Array | null, map: Uint8Array): Uint8Array {
  if (!into || into.length !== map.length) return new Uint8Array(map);
  for (let i = 0; i < map.length; i++) if (map[i] > into[i]) into[i] = map[i];
  return into;
}

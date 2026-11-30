// EXR quality checks on the real float data: per-channel stats, NaN/Inf/negatives, a histogram in stops,
// chromaticity samples for a gamut plot, header colour-space interpretation and an "is this really linear?" guess.
import * as cm from '../color/cm';
import { layersOf, type ExrImage, type LayerInfo } from './exr';
import { sourceScan, type SourceScan } from './source';

export interface ChanStats { name: string; type: string; min: number; max: number; mean: number; nan: number; inf: number; neg: number; over1: number; zero: number }
export const MASK = { nan: 1, inf: 2, neg: 4, over1: 8 } as const;

export interface Analysis {
  width: number;
  height: number;
  header: HeaderSummary;
  layers: LayerInfo[];
  stats: ChanStats[]; // every channel
  beauty: { r?: string; g?: string; b?: string; a?: string };
  hist: { lo: number; hi: number; bins: number; r: number[]; g: number[]; b: number[]; y: number[]; zero: number; neg: number; bad: number };
  gamut: { xy: Float32Array; outside: { rec709: number; p3: number; ap1: number }; total: number };
  alpha: { present: boolean; min: number; max: number; overRgb: number } | null;
  guess: { kind: 'linear' | 'linear-clipped' | 'log' | 'display' | 'empty'; text: string; median: number; p99: number; frac1: number };
  mask: Uint8Array; // MASK bits per pixel for the beauty layer
  problems: { nan: number; inf: number; neg: number; over1: number };
  /** Signs that part of the frame came from an 8-bit (e.g. AI-generated) image. */
  source: SourceScan | null;
  ms: number;
}

export interface HeaderSummary {
  compression: string;
  dataWindow: string;
  displayWindow: string;
  windowsDiffer: boolean;
  pixelTypes: string; // e.g. "R,G,B half · A half · depth.Z float"
  chromaticities: number[] | null;
  primaries: { name: string; space: cm.Space | null } | null;
  hints: { key: string; value: string }[]; // colour-space-ish strings found in the header
  parts: number;
  tiled: boolean;
}

const KNOWN: { name: string; space: cm.Space | null; p: number[] }[] = [
  { name: 'ACES AP0 (ACES2065-1)', space: 'aces2065', p: [0.7347, 0.2653, 0, 1, 0.0001, -0.077, 0.32168, 0.33767] },
  { name: 'ACES AP1 (ACEScg / ACEScct)', space: 'acescg', p: [0.713, 0.293, 0.165, 0.83, 0.128, 0.044, 0.32168, 0.33767] },
  { name: 'Rec.709 / sRGB primaries, D65', space: 'lin709', p: [0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.3127, 0.329] },
  { name: 'P3-D65', space: null, p: [0.68, 0.32, 0.265, 0.69, 0.15, 0.06, 0.3127, 0.329] },
  { name: 'DCI-P3 (DCI white)', space: null, p: [0.68, 0.32, 0.265, 0.69, 0.15, 0.06, 0.314, 0.351] },
  { name: 'Rec.2020', space: null, p: [0.708, 0.292, 0.17, 0.797, 0.131, 0.046, 0.3127, 0.329] },
  { name: 'ARRI Wide Gamut 3', space: 'logc3', p: [0.684, 0.313, 0.221, 0.848, 0.0861, -0.102, 0.3127, 0.329] },
  { name: 'ARRI Wide Gamut 4', space: null, p: [0.7347, 0.2653, 0.1424, 0.8576, 0.0991, -0.0308, 0.3127, 0.329] },
  { name: 'Sony S-Gamut3.Cine', space: null, p: [0.766, 0.275, 0.225, 0.8, 0.089, -0.087, 0.3127, 0.329] },
  { name: 'RED Wide Gamut RGB', space: null, p: [0.780308, 0.304253, 0.121595, 1.493994, 0.095612, -0.084589, 0.3127, 0.329] },
];
export function identifyPrimaries(c: number[]) {
  let best: (typeof KNOWN)[number] | null = null, bd = 1e9;
  for (const k of KNOWN) { const d = Math.max(...k.p.map((v, i) => Math.abs(v - c[i]))); if (d < bd) { bd = d; best = k; } }
  return best && bd < 0.004 ? { name: best.name, space: best.space } : { name: `Custom (R ${c[0].toFixed(3)},${c[1].toFixed(3)} G ${c[2].toFixed(3)},${c[3].toFixed(3)} B ${c[4].toFixed(3)},${c[5].toFixed(3)})`, space: null };
}

const box = (b: any) => (b ? `${b.xMin},${b.yMin} – ${b.xMax},${b.yMax}` : '');
const HINT = /colou?r|space|aces|ocio|primar|transfer|gamma|lut|look|cdl|camera|software|writer|creator|nuke|owner|comments/i;

export function headerSummary(img: ExrImage): HeaderSummary {
  const h = img.header;
  const chrom = h.chromaticities ? [h.chromaticities.redX, h.chromaticities.redY, h.chromaticities.greenX, h.chromaticities.greenY, h.chromaticities.blueX, h.chromaticities.blueY, h.chromaticities.whiteX, h.chromaticities.whiteY] : null;
  const groups = new Map<string, string[]>();
  for (const c of img.channels) { if (!groups.has(c.type)) groups.set(c.type, []); groups.get(c.type)!.push(c.name); }
  const hints: { key: string; value: string }[] = [];
  for (const [k, v] of Object.entries(h)) {
    if (['channels', 'chromaticities', 'compression', 'dataWindow', 'displayWindow', 'version', 'spec'].includes(k)) continue;
    if (/^cryptomatte\//.test(k) && /manifest/.test(k)) continue;
    if (typeof v === 'string' || typeof v === 'number') { if (HINT.test(k) || /cryptomatte\/.+\/(name|hash|conversion)/.test(k)) hints.push({ key: k, value: String(v).slice(0, 200) }); }
  }
  const dw = h.dataWindow, dsp = h.displayWindow;
  return {
    compression: String(h.compression || '').replace(/_COMPRESSION$/, '').toLowerCase(),
    dataWindow: box(dw),
    displayWindow: box(dsp),
    windowsDiffer: !!dw && !!dsp && (dw.xMin !== dsp.xMin || dw.yMin !== dsp.yMin || dw.xMax !== dsp.xMax || dw.yMax !== dsp.yMax),
    pixelTypes: [...groups].map(([t, ns]) => `${ns.length > 6 ? `${ns.length} channels` : ns.join(', ')} ${t}`).join(' · '),
    chromaticities: chrom,
    primaries: chrom ? identifyPrimaries(chrom) : null,
    hints,
    parts: img.parts.length,
    tiled: !!h.spec?.singleTile,
  };
}

function quantile(sorted: Float32Array, q: number) { return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0; }

/** Full analysis of a decoded EXR. `space` is how the project interprets this file's RGB. */
export function analyze(img: ExrImage, space: cm.Space): Analysis {
  const t0 = Date.now();
  const W = img.width, H = img.height, N = W * H;
  const header = headerSummary(img);
  const layers = layersOf(img.channels.map((c) => c.name), img.header);

  // ---- per-channel stats
  const stats: ChanStats[] = img.channels.map((c) => {
    let min = Infinity, max = -Infinity, sum = 0, nan = 0, inf = 0, neg = 0, over1 = 0, zero = 0, cnt = 0;
    const d = c.data;
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      if (v !== v) { nan++; continue; }
      if (v === Infinity || v === -Infinity) { inf++; continue; }
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v; cnt++;
      if (v < 0) neg++; else if (v === 0) zero++; else if (v > 1) over1++;
    }
    return { name: c.name, type: c.type, min: cnt ? min : 0, max: cnt ? max : 0, mean: cnt ? sum / cnt : 0, nan, inf, neg, over1, zero };
  });

  // ---- beauty RGB(A)
  const find = (...names: string[]) => img.channels.find((c) => names.includes(c.name));
  const R = find('R', 'r', 'red'), G = find('G', 'g', 'green'), B = find('B', 'b', 'blue'), A = find('A', 'a', 'alpha');
  const Y = !R ? find('Y') : undefined;
  const r = R?.data || Y?.data, g = G?.data || Y?.data, b = B?.data || Y?.data;
  const beauty = { r: R?.name || Y?.name, g: G?.name || Y?.name, b: B?.name || Y?.name, a: A?.name };

  const mask = new Uint8Array(N);
  const problems = { nan: 0, inf: 0, neg: 0, over1: 0 };
  const LO = -14, HI = 10, BINS = 192; // stops relative to 18% grey
  const hr = new Array(BINS).fill(0), hg = new Array(BINS).fill(0), hb = new Array(BINS).fill(0), hy = new Array(BINS).fill(0);
  let hz = 0, hneg = 0, hbad = 0;
  const toAP1 = cm.toAP1(space);
  const kind = cm.spaceKind(space);
  const ap1ToXYZ = cm.AP1_TO_XYZ;
  const to709 = cm.convert(cm.PRIMARIES.ap1, cm.PRIMARIES.rec709);
  const toP3 = cm.convert(cm.PRIMARIES.ap1, cm.PRIMARIES.p3d65);
  const step = Math.max(1, Math.floor(N / 60000));
  const xy: number[] = [];
  const outside = { rec709: 0, p3: 0, ap1: 0 };
  let gTotal = 0;
  const lum = new Float32Array(Math.ceil(N / step));
  let nl = 0, frac1 = 0;
  const bin = (v: number) => { const s = Math.log2(v / 0.18); return Math.max(0, Math.min(BINS - 1, Math.floor(((s - LO) / (HI - LO)) * BINS))); };
  let aMin = Infinity, aMax = -Infinity, overRgb = 0;
  if (r && g && b) {
    for (let i = 0; i < N; i++) {
      const vr = r[i], vg = g[i], vb = b[i];
      let m = 0;
      if (vr !== vr || vg !== vg || vb !== vb) { m |= MASK.nan; problems.nan++; }
      else if (!isFinite(vr) || !isFinite(vg) || !isFinite(vb)) { m |= MASK.inf; problems.inf++; }
      else {
        if (vr < 0 || vg < 0 || vb < 0) { m |= MASK.neg; problems.neg++; }
        if (vr > 1 || vg > 1 || vb > 1) { m |= MASK.over1; problems.over1++; }
      }
      mask[i] = m;
      if (A) {
        const a = A.data[i];
        if (a < aMin) aMin = a;
        if (a > aMax) aMax = a;
        if (a < 0.999 && Math.max(vr, vg, vb) > a + 0.002) overRgb++;
      }
      if (m & (MASK.nan | MASK.inf)) { hbad++; continue; }
      // histogram (every pixel)
      const yl = 0.2126 * vr + 0.7152 * vg + 0.0722 * vb;
      if (vr > 0) hr[bin(vr)]++; if (vg > 0) hg[bin(vg)]++; if (vb > 0) hb[bin(vb)]++;
      if (yl > 0) hy[bin(yl)]++; else if (yl === 0) hz++; else hneg++;
      if (vr > 1 || vg > 1 || vb > 1) frac1++;
      // gamut + luminance samples
      if (i % step === 0) {
        lum[nl++] = yl;
        if (kind === 'display') continue;
        const lin: cm.V3 = [cm.decode(space, vr), cm.decode(space, vg), cm.decode(space, vb)];
        const ap1 = cm.apply(toAP1, lin);
        const X = cm.apply(ap1ToXYZ, ap1);
        const s = X[0] + X[1] + X[2];
        if (X[1] <= 1e-5 || s <= 1e-6) continue;
        gTotal++;
        xy.push(X[0] / s, X[1] / s);
        const eps = -1e-4 * Math.max(1e-3, X[1]);
        const q709 = cm.apply(to709, ap1), qp3 = cm.apply(toP3, ap1);
        if (q709[0] < eps || q709[1] < eps || q709[2] < eps) outside.rec709++;
        if (qp3[0] < eps || qp3[1] < eps || qp3[2] < eps) outside.p3++;
        if (ap1[0] < eps || ap1[1] < eps || ap1[2] < eps) outside.ap1++;
      }
    }
  }
  const ls = lum.slice(0, nl).sort();
  const median = quantile(ls, 0.5), p99 = quantile(ls, 0.99), maxL = ls.length ? ls[ls.length - 1] : 0;
  const f1 = nl ? frac1 / Math.max(1, N - hbad) : 0;
  let guess: Analysis['guess'];
  if (!r) guess = { kind: 'empty', text: 'No RGB channels in this part.', median, p99, frac1: f1 };
  else if (maxL <= 0) guess = { kind: 'empty', text: 'The image is black (all zero).', median, p99, frac1: f1 };
  else if (f1 > 0.0005) guess = { kind: 'linear', text: `Looks scene-linear: ${(f1 * 100).toFixed(2)}% of pixels have a channel above 1.0 (median luminance ${median.toFixed(3)}).`, median, p99, frac1: f1 };
  else if (maxL <= 1.0005 && median > 0.3) guess = { kind: 'log', text: `Nothing goes above 1.0 and the median is high (${median.toFixed(2)}). That usually means log-encoded (e.g. ACEScct / LogC) or display-referred pixels saved in an EXR, not scene-linear. Check what wrote it.`, median, p99, frac1: f1 };
  else if (maxL <= 1.0005 && p99 > 0.97) guess = { kind: 'display', text: `Values stop hard at 1.0 (99th percentile ${p99.toFixed(3)}). Highlights look clipped, as if it was rendered or converted through a display transform.`, median, p99, frac1: f1 };
  else guess = { kind: 'linear-clipped', text: `Plausibly scene-linear (median ${median.toFixed(3)}), but nothing is above 1.0. Fine for a low-contrast plate, suspicious for a bright one.`, median, p99, frac1: f1 };

  return {
    width: W, height: H, header, layers, stats, beauty,
    hist: { lo: LO, hi: HI, bins: BINS, r: hr, g: hg, b: hb, y: hy, zero: hz, neg: hneg, bad: hbad },
    gamut: { xy: Float32Array.from(xy), outside, total: gTotal },
    alpha: A ? { present: true, min: aMin, max: aMax, overRgb } : null,
    guess, mask, problems, source: r && g && b ? sourceScan(img, space) : null, ms: Date.now() - t0,
  };
}

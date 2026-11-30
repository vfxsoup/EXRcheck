// Colour management: colour spaces, ACES 1.0 output transforms, ASC CDL and LUT file parsing.
// Pure module (unit-tested, and checked against OpenColorIO). The GPU shader in gl/viewShader.ts mirrors viewPixel().

export type V3 = [number, number, number];
export type M3 = [number, number, number, number, number, number, number, number, number]; // row-major

// ---------------------------------------------------------------- matrices
export const mul = (a: M3, b: M3): M3 => {
  const r = new Array(9).fill(0) as M3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
  return r;
};
export const apply = (m: M3, v: V3): V3 => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
export function inv(m: M3): M3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}
const I3: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

type XY = [number, number];
interface Prim { r: XY; g: XY; b: XY; w: XY }
const D60: XY = [0.32168, 0.33767];
const D65: XY = [0.3127, 0.329];
export const PRIMARIES = {
  ap0: { r: [0.7347, 0.2653], g: [0.0, 1.0], b: [0.0001, -0.077], w: D60 } as Prim,
  ap1: { r: [0.713, 0.293], g: [0.165, 0.83], b: [0.128, 0.044], w: D60 } as Prim,
  rec709: { r: [0.64, 0.33], g: [0.3, 0.6], b: [0.15, 0.06], w: D65 } as Prim,
  awg3: { r: [0.684, 0.313], g: [0.221, 0.848], b: [0.0861, -0.102], w: D65 } as Prim,
  p3d65: { r: [0.68, 0.32], g: [0.265, 0.69], b: [0.15, 0.06], w: D65 } as Prim,
};

const xyz = ([x, y]: XY): V3 => [x / y, 1, (1 - x - y) / y];
/** RGB → XYZ for a set of primaries (standard SMPTE RP 177 derivation). */
export function rgbToXyz(p: Prim): M3 {
  const R = xyz(p.r), G = xyz(p.g), B = xyz(p.b), W = xyz(p.w);
  const P: M3 = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]];
  const S = apply(inv(P), W);
  return [P[0] * S[0], P[1] * S[1], P[2] * S[2], P[3] * S[0], P[4] * S[1], P[5] * S[2], P[6] * S[0], P[7] * S[1], P[8] * S[2]];
}
const BRADFORD: M3 = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
/** Bradford chromatic adaptation between white points. */
export function cat(from: XY, to: XY): M3 {
  if (from[0] === to[0] && from[1] === to[1]) return I3;
  const s = apply(BRADFORD, xyz(from)), d = apply(BRADFORD, xyz(to));
  const D: M3 = [d[0] / s[0], 0, 0, 0, d[1] / s[1], 0, 0, 0, d[2] / s[2]];
  return mul(inv(BRADFORD), mul(D, BRADFORD));
}
/** Linear RGB in primaries `a` → linear RGB in primaries `b` (with Bradford white adaptation). */
export function convert(a: Prim, b: Prim): M3 {
  return mul(inv(rgbToXyz(b)), mul(cat(a.w, b.w), rgbToXyz(a)));
}

// ACES reference matrices (ACES uses these exact values; the ODT uses its own published CAT)
export const AP0_TO_AP1 = convert(PRIMARIES.ap0, PRIMARIES.ap1);
export const AP1_TO_AP0 = convert(PRIMARIES.ap1, PRIMARIES.ap0);
export const AP1_TO_XYZ = rgbToXyz(PRIMARIES.ap1);
const AP1_RGB2Y: V3 = [AP1_TO_XYZ[3], AP1_TO_XYZ[4], AP1_TO_XYZ[5]];
const D60_TO_D65_ODT: M3 = [0.987224, -0.00611327, 0.0159533, -0.00759836, 1.00186, 0.0053302, 0.00307257, -0.00509595, 1.08168];
const XYZ_TO_709 = inv(rgbToXyz(PRIMARIES.rec709));

export function satMatrix(sat: number, rgb2Y: V3 = AP1_RGB2Y): M3 {
  const r = [] as unknown as M3;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 3 + j] = (1 - sat) * rgb2Y[j] + (i === j ? sat : 0);
  return r;
}
const RRT_SAT = satMatrix(0.96);
const ODT_SAT = satMatrix(0.93);

// ---------------------------------------------------------------- transfer functions
const ACESCCT_X_BRK = 0.0078125, ACESCCT_Y_BRK = 0.155251141552511, ACESCCT_A = 10.5402377416545, ACESCCT_B = 0.0729055341958355;
export const toAcescct = (x: number) => (x <= ACESCCT_X_BRK ? ACESCCT_A * x + ACESCCT_B : (Math.log2(x) + 9.72) / 17.52);
export const fromAcescct = (y: number) => (y <= ACESCCT_Y_BRK ? (y - ACESCCT_B) / ACESCCT_A : Math.pow(2, y * 17.52 - 9.72));
export const toAcescc = (x: number) => (x <= 0 ? (Math.log2(Math.pow(2, -16)) + 9.72) / 17.52 : x < Math.pow(2, -15) ? (Math.log2(Math.pow(2, -16) + x * 0.5) + 9.72) / 17.52 : (Math.log2(x) + 9.72) / 17.52);
export const fromAcescc = (y: number) => {
  if (y < (9.72 - 15) / 17.52) return (Math.pow(2, y * 17.52 - 9.72) - Math.pow(2, -16)) * 2;
  return Math.min(Math.pow(2, y * 17.52 - 9.72), 65504);
};
// ARRI LogC3, EI 800
const LC = { cut: 0.010591, a: 5.555556, b: 0.052272, c: 0.24719, d: 0.385537, e: 5.367655, f: 0.092809 };
export const toLogC = (x: number) => (x > LC.cut ? LC.c * Math.log10(LC.a * x + LC.b) + LC.d : LC.e * x + LC.f);
export const fromLogC = (y: number) => (y > LC.e * LC.cut + LC.f ? (Math.pow(10, (y - LC.d) / LC.c) - LC.b) / LC.a : (y - LC.f) / LC.e);
export const srgbEncode = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
export const srgbDecode = (y: number) => (y <= 0.04045 ? y / 12.92 : Math.pow((y + 0.055) / 1.055, 2.4));
const bt1886Encode = (x: number) => Math.pow(Math.max(0, x), 1 / 2.4);
const bt1886Decode = (y: number) => Math.pow(Math.max(0, y), 2.4);

// ---------------------------------------------------------------- ACES 1.0 RRT + ODT (from aces-dev CTL)
const M_SPLINE = [0.5, -1, 0.5, -1, 1, 0.5, 0.5, 0, 0];
function splineSeg(cf: number[], j: number, t: number) {
  const c0 = cf[j], c1 = cf[j + 1], c2 = cf[j + 2];
  const r0 = c0 * M_SPLINE[0] + c1 * M_SPLINE[3] + c2 * M_SPLINE[6];
  const r1 = c0 * M_SPLINE[1] + c1 * M_SPLINE[4] + c2 * M_SPLINE[7];
  const r2 = c0 * M_SPLINE[2] + c1 * M_SPLINE[5] + c2 * M_SPLINE[8];
  return t * t * r0 + t * r1 + r2;
}
const HALF_MIN = 6.103515625e-5;
const C5 = {
  low: [-4.0, -4.0, -3.1573765773, -0.4852499958, 1.8477324706, 1.8477324706],
  high: [-0.7185482425, 2.0810307172, 3.6681241237, 4.0, 4.0, 4.0],
  min: [0.18 * Math.pow(2, -15), 0.0001], mid: [0.18, 4.8], max: [0.18 * Math.pow(2, 18), 10000], slopeLow: 0, slopeHigh: 0,
};
export function c5(x: number) {
  const N = 4;
  const lx = Math.log10(Math.max(x, HALF_MIN));
  const [lmin, lmid, lmax] = [Math.log10(C5.min[0]), Math.log10(C5.mid[0]), Math.log10(C5.max[0])];
  let ly: number;
  if (lx <= lmin) ly = lx * C5.slopeLow + (Math.log10(C5.min[1]) - C5.slopeLow * lmin);
  else if (lx < lmid) { const k = ((N - 1) * (lx - lmin)) / (lmid - lmin); const j = Math.floor(k); ly = splineSeg(C5.low, j, k - j); }
  else if (lx < lmax) { const k = ((N - 1) * (lx - lmid)) / (lmax - lmid); const j = Math.floor(k); ly = splineSeg(C5.high, j, k - j); }
  else ly = lx * C5.slopeHigh + (Math.log10(C5.max[1]) - C5.slopeHigh * lmax);
  return Math.pow(10, ly);
}
const C9 = {
  low: [-1.69897, -1.69897, -1.4779, -1.2291, -0.8648, -0.448, 0.00518, 0.4511080334, 0.9113744414, 0.9113744414],
  high: [0.5154386965, 0.8470437783, 1.1358, 1.3802, 1.5197, 1.5985, 1.6467, 1.6746091357, 1.6878733390, 1.6878733390],
  min: [c5(0.18 * Math.pow(2, -6.5)), 0.02], mid: [c5(0.18), 4.8], max: [c5(0.18 * Math.pow(2, 6.5)), 48.0], slopeLow: 0, slopeHigh: 0.04,
};
export function c9(x: number) {
  const N = 8;
  const lx = Math.log10(Math.max(x, HALF_MIN));
  const [lmin, lmid, lmax] = [Math.log10(C9.min[0]), Math.log10(C9.mid[0]), Math.log10(C9.max[0])];
  let ly: number;
  if (lx <= lmin) ly = lx * C9.slopeLow + (Math.log10(C9.min[1]) - C9.slopeLow * lmin);
  else if (lx < lmid) { const k = ((N - 1) * (lx - lmin)) / (lmid - lmin); const j = Math.floor(k); ly = splineSeg(C9.low, j, k - j); }
  else if (lx < lmax) { const k = ((N - 1) * (lx - lmid)) / (lmax - lmid); const j = Math.floor(k); ly = splineSeg(C9.high, j, k - j); }
  else ly = lx * C9.slopeHigh + (Math.log10(C9.max[1]) - C9.slopeHigh * lmax);
  return Math.pow(10, ly);
}
const rgb2sat = ([r, g, b]: V3) => (Math.max(Math.max(r, g, b), 1e-10) - Math.max(Math.min(r, g, b), 1e-10)) / Math.max(Math.max(r, g, b), 1e-2);
const rgb2yc = ([r, g, b]: V3) => { const ch = Math.sqrt(Math.max(0, b * (b - g) + g * (g - r) + r * (r - b))); return (b + g + r + 1.75 * ch) / 3; };
function rgb2hue([r, g, b]: V3) {
  if (r === g && g === b) return 0;
  let h = (180 / Math.PI) * Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b);
  if (h < 0) h += 360;
  return h;
}
const sigmoid = (x: number) => { const t = Math.max(1 - Math.abs(x / 2), 0); const y = 1 + Math.sign(x) * (1 - t * t); return y / 2; };
function glowFwd(yc: number, gain: number, mid: number) {
  if (yc <= (2 / 3) * mid) return gain;
  if (yc >= 2 * mid) return 0;
  return gain * (mid / yc - 0.5);
}
function cubicBasis(x: number, w: number) {
  const M = [[-1 / 6, 3 / 6, -3 / 6, 1 / 6], [3 / 6, -6 / 6, 3 / 6, 0], [-3 / 6, 0, 3 / 6, 0], [1 / 6, 4 / 6, 1 / 6, 0]];
  const knots = [-w / 2, -w / 4, 0, w / 4, w / 2];
  let y = 0;
  if (x > knots[0] && x < knots[4]) {
    const kc = ((x - knots[0]) * 4) / w;
    const j = Math.floor(kc);
    const t = kc - j;
    const m = [t * t * t, t * t, t, 1];
    const col = 3 - j;
    if (col >= 0 && col <= 3) y = m[0] * M[0][col] + m[1] * M[1][col] + m[2] * M[2][col] + m[3] * M[3][col];
  }
  return y * 1.5;
}
const centerHue = (h: number, c: number) => { let x = h - c; if (x < -180) x += 360; else if (x > 180) x -= 360; return x; };
const HALF_MAX = 65504;

/** ACES2065-1 → OCES (Reference Rendering Transform). */
export function rrt(acesIn: V3): V3 {
  let aces = [...acesIn] as V3;
  const sat = rgb2sat(aces);
  const yc = rgb2yc(aces);
  const s = sigmoid((sat - 0.4) / 0.2);
  const glow = 1 + glowFwd(yc, 0.05 * s, 0.08);
  aces = aces.map((v) => v * glow) as V3;
  const hue = rgb2hue(aces);
  const hw = cubicBasis(centerHue(hue, 0), 135);
  aces[0] = aces[0] + hw * sat * (0.03 - aces[0]) * (1 - 0.82);
  aces = aces.map((v) => Math.min(Math.max(v, 0), HALF_MAX)) as V3;
  let rgbPre = apply(AP0_TO_AP1, aces).map((v) => Math.min(Math.max(v, 0), HALF_MAX)) as V3;
  rgbPre = apply(RRT_SAT, rgbPre);
  const rgbPost = rgbPre.map(c5) as V3;
  return apply(AP1_TO_AP0, rgbPost);
}

/** OCES → display code values. out: 'srgb' (ODT sRGB 100 nits dim) or 'rec709' (ODT Rec.709 100 nits dim). */
export function odt(oces: V3, out: 'srgb' | 'rec709'): V3 {
  const pre = apply(AP0_TO_AP1, oces);
  const post = pre.map(c9) as V3;
  let lin = post.map((y) => (y - 0.02) / (48 - 0.02)) as V3;
  // dark → dim surround
  const XYZ = apply(AP1_TO_XYZ, lin);
  const sum = XYZ[0] + XYZ[1] + XYZ[2];
  const x = sum ? XYZ[0] / sum : 0, y = sum ? XYZ[1] / sum : 0;
  const Y = Math.pow(Math.max(XYZ[1], 0), 0.9811);
  const X2 = y ? (x * Y) / y : 0, Z2 = y ? ((1 - x - y) * Y) / y : 0;
  lin = apply(inv(AP1_TO_XYZ), [X2, Y, Z2]);
  lin = apply(ODT_SAT, lin);
  let xyz2 = apply(AP1_TO_XYZ, lin);
  xyz2 = apply(D60_TO_D65_ODT, xyz2);
  const rgb = apply(XYZ_TO_709, xyz2).map((v) => Math.min(Math.max(v, 0), 1)) as V3;
  return rgb.map(out === 'srgb' ? srgbEncode : bt1886Encode) as V3;
}

export const acesOutput = (ap1Linear: V3, out: 'srgb' | 'rec709'): V3 => odt(rrt(apply(AP1_TO_AP0, ap1Linear)), out);

// ---------------------------------------------------------------- spaces
export type Space = 'acescg' | 'aces2065' | 'lin709' | 'acescct' | 'acescc' | 'logc3' | 'srgb' | 'rec709';
export const SPACES: { v: Space; label: string; kind: 'linear' | 'log' | 'display' }[] = [
  { v: 'acescg', label: 'ACEScg (linear AP1)', kind: 'linear' },
  { v: 'aces2065', label: 'ACES2065-1 (linear AP0)', kind: 'linear' },
  { v: 'lin709', label: 'Linear Rec.709 / sRGB', kind: 'linear' },
  { v: 'acescct', label: 'ACEScct (log)', kind: 'log' },
  { v: 'acescc', label: 'ACEScc (log)', kind: 'log' },
  { v: 'logc3', label: 'ARRI LogC3 (AWG3)', kind: 'log' },
  { v: 'srgb', label: 'sRGB display', kind: 'display' },
  { v: 'rec709', label: 'Rec.709 display (2.4)', kind: 'display' },
];
export const spaceKind = (s: Space) => SPACES.find((x) => x.v === s)?.kind || 'display';

/** Matrix from a space's primaries to AP1 (identity for display spaces, which skip the scene pipeline). */
export function toAP1(s: Space): M3 {
  switch (s) {
    case 'acescg': case 'acescct': case 'acescc': return I3;
    case 'aces2065': return AP0_TO_AP1;
    case 'lin709': return convert(PRIMARIES.rec709, PRIMARIES.ap1);
    case 'logc3': return convert(PRIMARIES.awg3, PRIMARIES.ap1);
    default: return convert(PRIMARIES.rec709, PRIMARIES.ap1);
  }
}
export const fromAP1 = (s: Space): M3 => inv(toAP1(s));

/** File values → linear (in that space's primaries). */
export function decode(s: Space, v: number) {
  switch (s) {
    case 'acescct': return fromAcescct(v);
    case 'acescc': return fromAcescc(v);
    case 'logc3': return fromLogC(v);
    case 'srgb': return srgbDecode(v);
    case 'rec709': return bt1886Decode(v);
    default: return v;
  }
}
export function encode(s: Space, v: number) {
  switch (s) {
    case 'acescct': return toAcescct(v);
    case 'acescc': return toAcescc(v);
    case 'logc3': return toLogC(v);
    case 'srgb': return srgbEncode(Math.max(0, v));
    case 'rec709': return bt1886Encode(v);
    default: return v;
  }
}

// ---------------------------------------------------------------- ASC CDL
export interface CDL { slope: V3; offset: V3; power: V3; sat: number }
export const identityCDL = (): CDL => ({ slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], sat: 1 });
export function applyCDL(v: V3, c: CDL, clamp: boolean): V3 {
  let o = v.map((x, i) => {
    let y = x * c.slope[i] + c.offset[i];
    if (clamp) y = Math.min(Math.max(y, 0), 1);
    return y > 0 ? Math.pow(y, c.power[i]) : y;
  }) as V3;
  const l = 0.2126 * o[0] + 0.7152 * o[1] + 0.0722 * o[2];
  o = o.map((x) => l + c.sat * (x - l)) as V3;
  if (clamp) o = o.map((x) => Math.min(Math.max(x, 0), 1)) as V3;
  return o;
}

export interface CDLEntry extends CDL { id: string; description?: string }
/** Parse .cc / .ccc / .cdl (ASC XML). Returns every ColorCorrection found. */
export function parseCDL(text: string): CDLEntry[] {
  const out: CDLEntry[] = [];
  const re = /<ColorCorrection\b([^>]*)>([\s\S]*?)<\/ColorCorrection>/gi;
  const nums = (tag: string, body: string, n: number) => {
    const m = new RegExp(`<${tag}>\\s*([^<]+)<\\/${tag}>`, 'i').exec(body);
    if (!m) return null;
    const v = m[1].trim().split(/[\s,]+/).map(Number);
    return v.length >= n && v.every((x) => isFinite(x)) ? v.slice(0, n) : null;
  };
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const attrs = m[1], body = m[2];
    const id = (/\bid\s*=\s*"([^"]*)"/i.exec(attrs) || /\bid\s*=\s*'([^']*)'/i.exec(attrs) || [])[1] || '';
    const slope = nums('Slope', body, 3), offset = nums('Offset', body, 3), power = nums('Power', body, 3);
    const sat = nums('Saturation', body, 1);
    const desc = (/<Description>([^<]*)<\/Description>/i.exec(body) || [])[1];
    out.push({
      id,
      slope: (slope || [1, 1, 1]) as V3,
      offset: (offset || [0, 0, 0]) as V3,
      power: (power || [1, 1, 1]) as V3,
      sat: sat ? sat[0] : 1,
      description: desc?.trim(),
    });
  }
  // a bare SOPNode/SatNode without a ColorCorrection wrapper (some .cc exports)
  if (!out.length && /<SOPNode>/i.test(text)) {
    const fake = `<ColorCorrection>${text}</ColorCorrection>`;
    return parseCDL(fake);
  }
  return out;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Pick the correction for a shot: exact id match, id contained in the name, else the only one. */
export function matchCDL(entries: CDLEntry[], name: string): CDLEntry | null {
  if (!entries.length) return null;
  const n = norm(name);
  const scored = entries
    .filter((e) => e.id && n.includes(norm(e.id)))
    .sort((a, b) => norm(b.id).length - norm(a.id).length);
  if (scored.length) return scored[0];
  if (entries.length === 1) return entries[0];
  return null;
}

// ---------------------------------------------------------------- LUTs
export interface LUT {
  kind: '1d' | '3d';
  size: number;
  data: Float32Array; // rgb triplets; 3D ordered with red fastest (cube order)
  domainMin: V3;
  domainMax: V3;
  title?: string;
  shaper?: { size: number; data: Float32Array; domainMin: number; domainMax: number } | null; // optional 1D prelut (spi/3dl)
}

export function parseCube(text: string): LUT {
  let size3 = 0, size1 = 0;
  let dmin: V3 = [0, 0, 0], dmax: V3 = [1, 1, 1];
  let title = '';
  const vals: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const up = line.toUpperCase();
    if (up.startsWith('TITLE')) { title = line.replace(/^TITLE\s*/i, '').replace(/"/g, ''); continue; }
    if (up.startsWith('LUT_3D_SIZE')) { size3 = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up.startsWith('LUT_1D_SIZE')) { size1 = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up.startsWith('DOMAIN_MIN')) { dmin = line.split(/\s+/).slice(1, 4).map(Number) as V3; continue; }
    if (up.startsWith('DOMAIN_MAX')) { dmax = line.split(/\s+/).slice(1, 4).map(Number) as V3; continue; }
    if (up.startsWith('LUT_1D_INPUT_RANGE') || up.startsWith('LUT_3D_INPUT_RANGE')) {
      const [a, b] = line.split(/\s+/).slice(1, 3).map(Number);
      dmin = [a, a, a]; dmax = [b, b, b];
      continue;
    }
    if (/^[A-Z_]/.test(up)) continue; // unknown keyword
    const p = line.split(/\s+/).map(Number);
    if (p.length >= 3 && p.every((x) => isFinite(x))) vals.push(p[0], p[1], p[2]);
  }
  const kind = size3 ? '3d' : '1d';
  const size = size3 || size1;
  const need = kind === '3d' ? size * size * size * 3 : size * 3;
  if (!size || vals.length < need) throw new Error(`Invalid .cube: expected ${need / 3} entries, found ${vals.length / 3}`);
  return { kind, size, data: new Float32Array(vals.slice(0, need)), domainMin: dmin, domainMax: dmax, title };
}

/** Autodesk/Nuke .3dl (integer, blue fastest, optional shaper line). */
export function parse3dl(text: string): LUT {
  const rows: number[][] = [];
  let shaper: number[] | null = null;
  let meshOutBits = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const mesh = /^Mesh\s+(\d+)\s+(\d+)/i.exec(line);
    if (mesh) { meshOutBits = +mesh[2]; continue; }
    if (!line || line.startsWith('#') || /^[a-z]/i.test(line)) continue;
    const p = line.split(/\s+/).map(Number);
    if (!p.every((x) => isFinite(x))) continue;
    if (p.length > 3 && !shaper && !rows.length) { shaper = p; continue; }
    if (p.length === 3) rows.push(p);
  }
  const size = Math.round(Math.cbrt(rows.length));
  if (size < 2 || size * size * size !== rows.length) throw new Error(`Invalid .3dl: ${rows.length} entries`);
  const maxOut = Math.max(...rows.flat());
  const outScale = meshOutBits ? Math.pow(2, meshOutBits) - 1 : maxOut > 4095 ? 65535 : maxOut > 1023 ? 4095 : maxOut > 1.5 ? 1023 : 1;
  const inMax = shaper ? shaper[shaper.length - 1] : 0;
  const data = new Float32Array(size * size * size * 3);
  // .3dl: r slowest, b fastest → convert to cube order (r fastest)
  let n = 0;
  for (let r = 0; r < size; r++) for (let g = 0; g < size; g++) for (let b = 0; b < size; b++) {
    const o = (b * size * size + g * size + r) * 3;
    const row = rows[n++];
    data[o] = row[0] / outScale; data[o + 1] = row[1] / outScale; data[o + 2] = row[2] / outScale;
  }
  void inMax;
  return { kind: '3d', size, data, domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
}

/** Sony Imageworks .spi3d */
export function parseSpi3d(text: string): LUT {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const dims = lines[2].split(/\s+/).map(Number);
  const size = dims[0];
  const data = new Float32Array(size * size * size * 3);
  for (const l of lines.slice(3)) {
    const p = l.split(/\s+/).map(Number);
    if (p.length < 6) continue;
    const [i, j, k, r, g, b] = p;
    const o = (k * size * size + j * size + i) * 3;
    data[o] = r; data[o + 1] = g; data[o + 2] = b;
  }
  return { kind: '3d', size, data, domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
}

/** Sony Imageworks .spi1d */
export function parseSpi1d(text: string): LUT {
  let from = [0, 1], length = 0, comps = 1;
  const vals: number[] = [];
  let inData = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^From/i.test(line)) from = line.split(/\s+/).slice(1).map(Number);
    else if (/^Length/i.test(line)) length = parseInt(line.split(/\s+/)[1], 10);
    else if (/^Components/i.test(line)) comps = parseInt(line.split(/\s+/)[1], 10);
    else if (line === '{') inData = true;
    else if (line === '}') inData = false;
    else if (inData) vals.push(...line.split(/\s+/).map(Number));
  }
  const data = new Float32Array(length * 3);
  for (let i = 0; i < length; i++) for (let c = 0; c < 3; c++) data[i * 3 + c] = comps === 1 ? vals[i] : vals[i * comps + Math.min(c, comps - 1)];
  return { kind: '1d', size: length, data, domainMin: [from[0], from[0], from[0]], domainMax: [from[1], from[1], from[1]] };
}

export function parseLUT(name: string, text: string): LUT {
  const ext = name.split('.').pop()!.toLowerCase();
  if (ext === 'cube') return parseCube(text);
  if (ext === '3dl') return parse3dl(text);
  if (ext === 'spi3d') return parseSpi3d(text);
  if (ext === 'spi1d') return parseSpi1d(text);
  throw new Error(`Unsupported LUT format .${ext}`);
}
export const LUT_EXT = ['cube', '3dl', 'spi3d', 'spi1d'];
export const CDL_EXT = ['cdl', 'cc', 'ccc'];

/** CPU LUT lookup: tetrahedral for 3D (matches the GPU shader), linear for 1D. */
export function sampleLUT(l: LUT, v: V3): V3 {
  const t = v.map((x, i) => (x - l.domainMin[i]) / (l.domainMax[i] - l.domainMin[i] || 1)).map((x) => Math.min(Math.max(x, 0), 1)) as V3;
  const n = l.size;
  if (l.kind === '1d') {
    return t.map((x, c) => {
      const f = x * (n - 1), i = Math.min(n - 2, Math.floor(f)), u = f - i;
      return l.data[i * 3 + c] * (1 - u) + l.data[(i + 1) * 3 + c] * u;
    }) as V3;
  }
  const f = t.map((x) => x * (n - 1));
  const [r, g, b] = f.map((x) => Math.min(n - 2, Math.floor(x)));
  const dr = f[0] - r, dg = f[1] - g, db = f[2] - b;
  const at = (R: number, G: number, B: number) => [0, 1, 2].map((c) => l.data[((B * n + G) * n + R) * 3 + c]);
  const c000 = at(r, g, b), c111 = at(r + 1, g + 1, b + 1);
  let A: number[], B: number[], w: number[];
  if (dr >= dg && dg >= db) { A = at(r + 1, g, b); B = at(r + 1, g + 1, b); w = [1 - dr, dr - dg, dg - db, db]; }
  else if (dr >= db && db >= dg) { A = at(r + 1, g, b); B = at(r + 1, g, b + 1); w = [1 - dr, dr - db, db - dg, dg]; }
  else if (db >= dr && dr >= dg) { A = at(r, g, b + 1); B = at(r + 1, g, b + 1); w = [1 - db, db - dr, dr - dg, dg]; }
  else if (dg >= dr && dr >= db) { A = at(r, g + 1, b); B = at(r + 1, g + 1, b); w = [1 - dg, dg - dr, dr - db, db]; }
  else if (dg >= db && db >= dr) { A = at(r, g + 1, b); B = at(r, g + 1, b + 1); w = [1 - dg, dg - db, db - dr, dr]; }
  else { A = at(r, g, b + 1); B = at(r, g + 1, b + 1); w = [1 - db, db - dg, dg - dr, dr]; }
  return [0, 1, 2].map((c) => w[0] * c000[c] + w[1] * A[c] + w[2] * B[c] + w[3] * c111[c]) as V3;
}

// ---------------------------------------------------------------- the full view transform (CPU reference)
export interface ViewCfg {
  input: Space; // what the pixel values are
  srcLinearEncoded: boolean; // true when the pipeline holds sRGB-encoded scene-linear (EXR/HDR sources)
  cdl: CDL | null;
  cdlSpace: 'acescct' | 'linear';
  cdlClamp: boolean;
  exposure: number;
  lut: LUT | null;
  lutIn: Space;
  lutOut: 'asis' | 'rec709toSrgb' | 'look';
  output: 'srgb' | 'rec709' | 'raw' | 'scene';
  aces: 1 | 2;
  aces2Table?: LUT | null; // baked from OCIO, indexed in ACEScct
  /** A look (LMT) applied in its own space before the output transform. */
  look?: LUT | null;
  lookIn?: Space;
}

/** One pipeline pixel → display-encoded (sRGB screen) pixel. */
export function viewPixel(px: V3, c: ViewCfg): V3 {
  const file = c.srcLinearEncoded ? (px.map(srgbDecodeExt) as V3) : px;
  if (spaceKind(c.input) === 'display') {
    let v = file;
    if (c.cdl) v = applyCDL(v, c.cdl, c.cdlClamp);
    return v;
  }
  let ap1 = apply(toAP1(c.input), file.map((v) => decode(c.input, v)) as V3);
  if (c.cdl) {
    if (c.cdlSpace === 'acescct') ap1 = applyCDL(ap1.map(toAcescct) as V3, c.cdl, c.cdlClamp).map(fromAcescct) as V3;
    else ap1 = applyCDL(ap1, c.cdl, c.cdlClamp);
  }
  if (c.exposure) ap1 = ap1.map((v) => v * Math.pow(2, c.exposure)) as V3;
  if (c.look) ap1 = applyLook(c.look, c.lookIn || 'acescct', ap1);
  if (c.lut && c.lutOut === 'look') return applyLook(c.lut, c.lutIn, ap1);
  if (c.output === 'scene') return ap1;
  if (c.lut) {
    const lin = apply(fromAP1(c.lutIn), ap1);
    let out = sampleLUT(c.lut, lin.map((v) => encode(c.lutIn, v)) as V3);
    if (c.lutOut === 'rec709toSrgb') out = out.map((v) => srgbEncode(bt1886Decode(v))) as V3;
    return out;
  }
  if (c.output === 'raw') return apply(fromAP1('lin709'), ap1).map((v) => srgbEncodeExt(v)) as V3;
  if (c.aces === 2 && c.aces2Table) return sampleLUT(c.aces2Table, ap1.map(toAcescct) as V3);
  return acesOutput(ap1, c.output);
}

/** Scene look (LMT): AP1 linear → look space → LUT → back to AP1 linear. */
export function applyLook(lut: LUT, space: Space, ap1: V3): V3 {
  const enc = apply(fromAP1(space), ap1).map((v) => encode(space, v)) as V3;
  const out = sampleLUT(lut, enc);
  return apply(toAP1(space), out.map((v) => decode(space, v)) as V3);
}

// the pipeline's sRGB curve is extended above 1 / mirrored below 0
const srgbDecodeExt = (v: number) => { const a = Math.abs(v); const r = a <= 0.04045 ? a / 12.92 : Math.pow((a + 0.055) / 1.055, 2.4); return v < 0 ? -r : r; };
const srgbEncodeExt = (v: number) => { const a = Math.abs(v); const r = a <= 0.0031308 ? a * 12.92 : 1.055 * Math.pow(a, 1 / 2.4) - 0.055; return v < 0 ? -r : r; };

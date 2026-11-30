// Shared by the EXR Check panel and the PDF reports (single shot and batch), so they always agree:
// chart drawing, the "what to fix" list and the verdict chips.
import { labelOf } from '../color/view';
import { negLevel, type FrameRow, type IssueKind, type Level, type SeqSource } from './client';
import { T_STRONG, T_WEAK, T_AGREE } from './source';
import type { Analysis } from './analyze';
import type { ColorSpace } from '../types';

export const fmt = (v: number) => (v !== v ? 'NaN' : !isFinite(v) ? 'Inf' : Math.abs(v) >= 10000 || (v !== 0 && Math.abs(v) < 0.0001) ? v.toExponential(2) : v.toFixed(4));
export const LV_COL: Record<string, string> = { unchecked: '#2a2d33', ok: '#2f8f4e', info: '#3b6f8f', warn: '#d9a224', bad: '#e0434e' };

export function negOf(a: Analysis) {
  const rgb = a.stats.filter((x) => [a.beauty.r, a.beauty.g, a.beauty.b].includes(x.name));
  const min = Math.min(0, ...rgb.map((x) => x.min));
  return { min, level: negLevel(a.problems.neg, a.width * a.height, min) };
}

const mismatchOf = (a: Analysis, space: ColorSpace) => {
  const prim = a.header.primaries;
  return !!(prim?.space && prim.space !== space && !(prim.space === 'acescg' && (space === 'acescct' || space === 'acescc')));
};

/** Chips for one analysed frame: [text, level, tooltip]. */
export function verdictChips(a: Analysis, space: ColorSpace): [string, 'ok' | 'warn' | 'bad', string][] {
  const bad = a.problems.nan + a.problems.inf;
  const prim = a.header.primaries;
  const mismatch = mismatchOf(a, space);
  const neg = negOf(a);
  const chips: [string, 'ok' | 'warn' | 'bad', string][] = [
    [bad ? `${bad.toLocaleString()} NaN / Inf pixels` : 'No NaN / Inf', bad ? 'bad' : 'ok', 'Not-a-number or infinite values break comps and grades'],
    [a.problems.neg ? `${a.problems.neg.toLocaleString()} negative pixels${neg.level === 'info' ? ' (minor)' : ''}` : 'No negatives', a.problems.neg && neg.level === 'warn' ? 'warn' : 'ok', `Small numbers of slightly negative pixels are normal (noise in the blacks, very saturated colours). Lowest value ${neg.min.toPrecision(3)}.`],
    [a.guess.kind === 'linear' ? 'Scene-linear' : a.guess.kind === 'log' ? 'Looks log-encoded' : a.guess.kind === 'display' ? 'Looks display-referred' : a.guess.kind === 'empty' ? 'Black / empty' : 'Linear, no highlights', a.guess.kind === 'linear' ? 'ok' : a.guess.kind === 'linear-clipped' ? 'warn' : 'bad', a.guess.text],
    [prim ? (mismatch ? `Header says ${prim.name.split(' (')[0]}` : `Header: ${prim.name.split(' (')[0]}`) : 'No colour space in header', mismatch ? 'bad' : prim ? 'ok' : 'warn', mismatch ? `The file’s chromaticities say ${prim!.name} but it is being viewed as ${labelOf(space as any)}` : 'Chromaticities attribute'],
  ];
  if (a.header.windowsDiffer) chips.push(['Overscan / crop', 'warn', `Data window ${a.header.dataWindow} differs from display window ${a.header.displayWindow}`]);
  if (a.alpha && a.alpha.overRgb > 0) chips.push([`${a.alpha.overRgb.toLocaleString()} px RGB > alpha`, 'warn', 'Colour brighter than alpha where alpha < 1: unpremultiplied, additive (glows/fire) or a premult problem']);
  if (a.header.parts > 1) chips.push([`${a.header.parts} parts (showing part 1)`, 'warn', 'Multi-part EXR']);
  return chips;
}

// ---------------------------------------------------------------- what to fix
export interface Heat { map: Uint8Array; cols: number; rows: number; tile: number; width: number; height: number }
export interface Item { key: string; level: Level; title: string; what: string; frames?: number[]; fixSpace?: ColorSpace; /** Short suggested remedy, when there is one. */ fix?: string; /** Where in the frame (8-bit source tiles). */ heat?: Heat }
export const KIND_TEXT: Record<IssueKind, { title: string; what: string; fix?: string }> = {
  missing: { title: 'Missing frames', what: 'Files are not in the folder. Ask for them to be re-sent or re-rendered.', fix: 'Ask the vendor to re-send or re-render them.' },
  empty: { title: 'Empty files (0 bytes)', what: 'The render or copy failed. Re-render or re-copy these frames.', fix: 'Re-copy; if still empty, re-render.' },
  unreadable: { title: 'Broken frames (won’t decode)', what: 'Usually a truncated copy or a crashed render. Re-copy first; if still broken, re-render.', fix: 'Re-copy from the source; if still broken, re-render.' },
  truncated: { title: 'Suspiciously small files', what: 'Much smaller than their neighbours — often a truncated copy. “Check all frames” confirms whether they decode.', fix: 'Re-copy these frames and check again.' },
  nan: { title: 'NaN pixels', what: 'Not-a-number values spread through blurs, defocus and grades. Send back to the artist / renderer (or fix with a NaN-kill in comp).', fix: 'Send back for a re-render, or NaN-kill in comp.' },
  inf: { title: 'Infinite pixels', what: 'Same as NaNs: they break filters and merges. Send back.', fix: 'Send back for a re-render, or clamp in comp.' },
  black: { title: 'Black frames', what: 'Every pixel is zero — a failed render or a missing layer.', fix: 'Re-render these frames.' },
  res: { title: 'Resolution changes mid-sequence', what: 'Frames come from different renders or settings.', fix: 'Ask for one consistent render at delivery resolution.' },
  channels: { title: 'Channels change mid-sequence', what: 'Some frames have different layers / AOVs from the first — mixed render versions?', fix: 'Confirm the right render version; re-render the odd frames.' },
  compression: { title: 'Compression changes', what: 'Mixed render settings; harmless for viewing.' },
  datawin: { title: 'Data window changes', what: 'Normal for renders with a moving bounding box.' },
  dup: { title: 'Held / duplicate frames', what: 'Identical to the frame before. Fine if intentional (a hold); in a render it usually means a frame was copied to fill a gap.', fix: 'Confirm the holds are intended; if not, re-render.' },
  src8: { title: 'Possible 8-bit / AI-generated source', what: 'Part of the frame only has 8-bit levels (256 steps per channel, banding), typical of a PNG / JPEG or AI image comped into the shot.', fix: 'Ask the vendor what the source was; request a 16-bit or float version, or have the area de-banded and regrained.' },
  srcmeta: { title: 'Header names an 8-bit or AI source', what: 'The EXR metadata (passed through from Nuke) mentions an 8-bit image file or an AI / upscaling tool.', fix: 'Ask the vendor about that source.' },
  neg: { title: 'Negative values', what: 'Lots of them, or strongly negative ones, point to a bad colour conversion.', fix: 'Check the colour conversion; ask for a corrected render.' },
};

const topKey = (o: Record<string, number>) => { let b: string | null = null; for (const k in o) if (!b || o[k] > o[b]) b = k; return b; };
const WHY: Record<string, string> = { lattice: 'values sit on the 1/255 grid', levels: 'too few distinct values', steps: 'banding steps under the grain' };
function sourceWhat(pct: number, enc: string | null, why: string[]) {
  const ev = why.map((w) => WHY[w]).filter(Boolean);
  return `Up to ${Math.max(1, pct)}% of the frame looks like it came from an 8-bit image${enc ? ` read as ${enc}` : ''}${ev.length ? ` (${ev.join(', ')})` : ''}. Typical of a PNG / JPEG or AI image comped in. Red on the map = strong signs, amber = weak.`;
}

/** Paint a frame thumbnail with the 8-bit-source tiles over it (red = strong, amber = weak). */
export function drawHeat(c: HTMLCanvasElement, im: HTMLImageElement | null, heat: Heat, cssW: number, dpr = window.devicePixelRatio || 1) {
  const fw = heat.width, fh = heat.height;
  const aspect = im && im.naturalWidth ? im.naturalHeight / im.naturalWidth : fh / fw;
  const W = (c.width = Math.round(cssW * dpr)), H = (c.height = Math.round(cssW * aspect * dpr));
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  if (im && im.naturalWidth) { ctx.globalAlpha = 0.5; ctx.drawImage(im, 0, 0, W, H); ctx.globalAlpha = 1; }
  const sx = W / Math.max(1, fw), sy = H / Math.max(1, fh); // tiles are in frame pixels
  // single-test tiles are often chance: only shown when nothing stronger was found
  let min = T_WEAK;
  for (let i = 0; i < heat.map.length; i++) if (heat.map[i] >= T_AGREE) { min = T_AGREE; break; }
  for (let ty = 0; ty < heat.rows; ty++) for (let tx = 0; tx < heat.cols; tx++) {
    const v = heat.map[ty * heat.cols + tx];
    if (v < min) continue;
    const x = tx * heat.tile * sx, y = ty * heat.tile * sy, w = heat.tile * sx, h = heat.tile * sy;
    ctx.fillStyle = v === T_STRONG ? 'rgba(255,50,70,.6)' : 'rgba(255,190,60,.45)';
    ctx.fillRect(x, y, w + 0.5, h + 0.5);
    ctx.strokeStyle = v === T_STRONG ? '#ff3b55' : '#ffc53d';
    ctx.lineWidth = Math.max(1, W / 500);
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }
}

/** Everything that needs attention: sequence-wide issues (grouped) plus checks of the analysed frame. */
export function attentionItems(a: Analysis | null, isSeq: boolean, space: ColorSpace, rows: FrameRow[], source?: SeqSource | null): Item[] {
  const items: Item[] = [];
  const by = new Map<string, { level: Level; frames: number[]; kind: IssueKind }>();
  for (const r of rows) for (const q of r.issues) {
    const k = `${q.kind}|${q.level}`;
    if (!by.has(k)) by.set(k, { level: q.level, frames: [], kind: q.kind });
    by.get(k)!.frames.push(r.n);
  }
  for (const [k, g] of by) {
    const t = KIND_TEXT[g.kind];
    const minor = g.kind === 'neg' && g.level === 'info';
    const it: Item = { key: k, level: g.level, title: minor ? 'Slightly negative pixels (normal)' : t.title, what: minor ? 'A few small negatives — noise in the blacks or very saturated colours. Nothing to do.' : t.what, fix: minor ? undefined : t.fix, frames: [...new Set(g.frames)].sort((x, y) => x - y) };
    if (g.kind === 'src8' && source) { it.what = sourceWhat(source.maxPct, topKey(source.enc), source.why); it.heat = source; if (g.level === 'info') it.title = 'Possible 8-bit source (weak signs)'; }
    if (g.kind === 'srcmeta' && source?.header.length) it.what = `${t.what} ${source.header.slice(0, 3).join(' · ')}`;
    items.push(it);
  }
  // a single image (or a frame on screen, before the full check): use that frame's own scan
  if (a?.source && !items.some((i) => i.key.startsWith('src8|'))) {
    const s = a.source;
    if (s.verdict && (s.strong || s.weak)) items.push({ key: 'src8|frame', level: s.verdict === 'strong' ? 'warn' : 'info', title: s.verdict === 'strong' ? KIND_TEXT.src8.title : 'Possible 8-bit source (weak signs)', what: sourceWhat(Math.round(((s.strong + s.weak) / Math.max(1, s.tested)) * 100), s.enc, s.why), fix: KIND_TEXT.src8.fix, heat: s });
  }
  if (a?.source?.header.length && !items.some((i) => i.key.startsWith('srcmeta|'))) items.push({ key: 'srcmeta|frame', level: 'warn', title: KIND_TEXT.srcmeta.title, what: `${KIND_TEXT.srcmeta.what} ${a.source.header.slice(0, 3).join(' · ')}`, fix: KIND_TEXT.srcmeta.fix });
  if (a) {
    const prim = a.header.primaries;
    if (mismatchOf(a, space) && prim?.space) items.push({ key: 'cs', level: 'bad', title: `Wrong colour space: file says ${prim.name}`, what: `It’s being viewed as ${labelOf(space as any)}, so colours are off.`, fixSpace: prim.space as ColorSpace, fix: `Set the shot's input space to ${prim.name}, or ask the vendor to correct the header.` });
    if (!isSeq && a.problems.nan + a.problems.inf) items.push({ key: 'nanf', level: 'bad', title: `${(a.problems.nan + a.problems.inf).toLocaleString()} NaN / Inf pixels`, what: KIND_TEXT.nan.what, fix: KIND_TEXT.nan.fix });
    if (a.guess.kind === 'log' || a.guess.kind === 'display') items.push({ key: 'enc', level: 'bad', title: a.guess.kind === 'log' ? 'Looks log-encoded, not linear' : 'Looks display-referred (clipped at 1.0)', what: a.guess.text, fix: 'Ask for scene-linear EXRs, or set the matching input space.' });
    if (/dwa|b44/.test(a.header.compression) && a.layers.some((l) => l.kind === 'crypto')) items.push({ key: 'lossycrypto', level: 'bad', title: 'Cryptomatte in a lossy EXR', what: 'DWA / B44 damage object IDs, so mattes come out wrong. Ask for ZIP or PIZ.', fix: 'Ask for ZIP or PIZ compression.' });
    if (a.alpha && (a.alpha.min < -0.001 || a.alpha.max > 1.001)) items.push({ key: 'alpha', level: 'warn', title: 'Alpha outside 0–1', what: `Alpha runs ${a.alpha.min.toFixed(3)} to ${a.alpha.max.toFixed(3)}: a comp or render error.`, fix: 'Send back; alpha should stay within 0–1.' });
    if (a.guess.kind === 'linear-clipped') items.push({ key: 'clip', level: 'info', title: 'Nothing brighter than 1.0', what: a.guess.text });
    if (!prim) items.push({ key: 'noprim', level: 'info', title: 'No colour space written in the file', what: 'Common and not an error — but you have to know the space from the vendor. The gamut plot helps.', fix: 'Confirm the colour space with the vendor.' });
    if (a.header.windowsDiffer) items.push({ key: 'ovs', level: 'info', title: 'Overscan / cropped data window', what: `Data ${a.header.dataWindow} vs frame ${a.header.displayWindow}.` });
    if (a.alpha && a.alpha.overRgb > 0) items.push({ key: 'premult', level: 'info', title: 'Colour brighter than alpha in places', what: 'Normal for fire, glows, sky outside the alpha or unpremultiplied renders; a problem only on a normal premultiplied CG element (bright fringes).' });
  }
  return items;
}

// ---------------------------------------------------------------- charts (draw into any canvas)
export function drawHistogram(c: HTMLCanvasElement, a: Analysis, cssW: number, dpr = window.devicePixelRatio || 1) {
  const W = (c.width = Math.round(cssW * dpr)), H = (c.height = Math.round(150 * dpr));
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0b0c0e'; ctx.fillRect(0, 0, W, H);
  const { lo, hi, bins } = a.hist;
  const xOf = (stop: number) => ((stop - lo) / (hi - lo)) * W;
  const pad = 14 * dpr;
  let mx = 1;
  for (const k of ['r', 'g', 'b', 'y'] as const) for (const v of a.hist[k]) mx = Math.max(mx, v);
  const yOf = (v: number) => H - pad - (Math.log1p(v) / Math.log1p(mx)) * (H - pad - 4 * dpr);
  ctx.font = `${9 * dpr}px ui-monospace, monospace`;
  for (let s = lo; s <= hi; s += 2) {
    ctx.strokeStyle = s === 0 ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.07)';
    ctx.beginPath(); ctx.moveTo(xOf(s), 0); ctx.lineTo(xOf(s), H - pad); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.4)';
    ctx.fillText(s === 0 ? '18%' : (s > 0 ? '+' : '') + s, xOf(s) + 2 * dpr, H - 3 * dpr);
  }
  const one = Math.log2(1 / 0.18);
  ctx.strokeStyle = 'rgba(255,190,80,.6)';
  ctx.setLineDash([4 * dpr, 3 * dpr]);
  ctx.beginPath(); ctx.moveTo(xOf(one), 0); ctx.lineTo(xOf(one), H - pad); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = 'rgba(255,190,80,.8)';
  ctx.fillText('1.0', xOf(one) + 2 * dpr, 10 * dpr);
  const bw = W / bins;
  ctx.fillStyle = 'rgba(255,255,255,.13)';
  ctx.beginPath(); ctx.moveTo(0, H - pad);
  a.hist.y.forEach((v, i) => ctx.lineTo(i * bw + bw / 2, yOf(v)));
  ctx.lineTo(W, H - pad); ctx.fill();
  for (const [k, col] of [['r', '#ff5a5a'], ['g', '#4cd964'], ['b', '#4aa3ff']] as const) {
    ctx.strokeStyle = col; ctx.globalAlpha = 0.85; ctx.lineWidth = 1.2 * dpr;
    ctx.beginPath();
    a.hist[k].forEach((v, i) => (i ? ctx.lineTo(i * bw + bw / 2, yOf(v)) : ctx.moveTo(bw / 2, yOf(v))));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

// CIE 1931 2° spectral locus (380–700 nm)
const LOCUS = [[0.1741, 0.005], [0.1738, 0.0049], [0.1733, 0.0048], [0.1726, 0.0048], [0.1714, 0.0051], [0.1689, 0.0069], [0.1644, 0.0109], [0.1566, 0.0177], [0.144, 0.0297], [0.1241, 0.0578], [0.1096, 0.0868], [0.0913, 0.1327], [0.0687, 0.2007], [0.0454, 0.295], [0.0235, 0.4127], [0.0082, 0.5384], [0.0039, 0.6548], [0.0139, 0.7502], [0.0389, 0.812], [0.0743, 0.8338], [0.1142, 0.8262], [0.1547, 0.8059], [0.2296, 0.7543], [0.3016, 0.6923], [0.3731, 0.6245], [0.4441, 0.5547], [0.5125, 0.4866], [0.5752, 0.4242], [0.627, 0.3725], [0.6658, 0.334], [0.6915, 0.3083], [0.7079, 0.292], [0.719, 0.2809], [0.726, 0.274], [0.73, 0.27], [0.7334, 0.2666], [0.7347, 0.2653]];
const GAMUTS: [string, number[], string, boolean?][] = [
  ['AP0', [0.7347, 0.2653, 0, 1, 0.0001, -0.077], 'rgba(255,255,255,.3)', true],
  ['AP1', [0.713, 0.293, 0.165, 0.83, 0.128, 0.044], '#ff9b3d'],
  ['P3', [0.68, 0.32, 0.265, 0.69, 0.15, 0.06], '#4fd1e0'],
  ['709', [0.64, 0.33, 0.3, 0.6, 0.15, 0.06], '#ffffff'],
];
export function drawGamut(c: HTMLCanvasElement, a: Analysis, cssSize: number, dpr = window.devicePixelRatio || 1) {
  const S = Math.round(cssSize * dpr);
  c.width = S; c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = '#0b0c0e'; ctx.fillRect(0, 0, S, S);
  const X = (x: number) => ((x + 0.05) / 0.9) * S, Y = (y: number) => S - ((y + 0.1) / 1.15) * S; // x −0.05…0.85, y −0.1…1.05
  ctx.strokeStyle = 'rgba(255,255,255,.06)';
  for (let g = 0; g <= 1.0001; g += 0.1) { ctx.beginPath(); ctx.moveTo(X(g), 0); ctx.lineTo(X(g), S); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, Y(g)); ctx.lineTo(S, Y(g)); ctx.stroke(); }
  ctx.strokeStyle = 'rgba(255,255,255,.45)'; ctx.lineWidth = 1.2 * dpr;
  ctx.beginPath(); LOCUS.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)))); ctx.closePath(); ctx.stroke();
  const N = 160, grid = new Float32Array(N * N);
  let mx = 1;
  for (let i = 0; i < a.gamut.xy.length; i += 2) {
    const gx = Math.floor(((a.gamut.xy[i] + 0.05) / 0.9) * N), gy = Math.floor(((a.gamut.xy[i + 1] + 0.1) / 1.15) * N);
    if (gx < 0 || gy < 0 || gx >= N || gy >= N) continue;
    mx = Math.max(mx, ++grid[gy * N + gx]);
  }
  const cs = S / N;
  for (let gy = 0; gy < N; gy++) for (let gx = 0; gx < N; gx++) {
    const v = grid[gy * N + gx];
    if (!v) continue;
    ctx.fillStyle = `rgba(255,230,120,${0.25 + 0.75 * Math.sqrt(v / mx)})`;
    ctx.fillRect(gx * cs, S - (gy + 1) * cs, cs + 0.5, cs + 0.5);
  }
  ctx.font = `${10 * dpr}px ui-monospace, monospace`;
  for (const [name, p, col, dash] of GAMUTS) {
    ctx.strokeStyle = col; ctx.lineWidth = 1.3 * dpr;
    ctx.setLineDash(dash ? [4 * dpr, 3 * dpr] : []);
    ctx.beginPath(); ctx.moveTo(X(p[0]), Y(p[1])); ctx.lineTo(X(p[2]), Y(p[3])); ctx.lineTo(X(p[4]), Y(p[5])); ctx.closePath(); ctx.stroke();
    ctx.fillStyle = col; ctx.fillText(name, X(p[2]) + 6 * dpr, Y(p[3]) + 4 * dpr);
  }
  ctx.setLineDash([]);
}

export function drawStrip(cv: HTMLCanvasElement, rows: FrameRow[], first: number, last: number, current: number | null, cssW: number, dpr = window.devicePixelRatio || 1) {
  const W = (cv.width = Math.round(cssW * dpr)), H = (cv.height = Math.round(34 * dpr));
  const ctx = cv.getContext('2d')!;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0b0c0e'; ctx.fillRect(0, 0, W, H);
  const n = last - first + 1;
  const cw = W / n, gap = cw > 5 * dpr ? 1 * dpr : 0;
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    const lv = r ? r.level : 'unchecked';
    ctx.fillStyle = LV_COL[lv];
    const x = i * cw;
    const h = lv === 'bad' ? H - 8 * dpr : lv === 'warn' ? H - 14 * dpr : H - 20 * dpr;
    ctx.fillRect(x, H - 4 * dpr - h, Math.max(1, cw - gap), h);
    if (r?.issues.some((q) => q.kind === 'missing')) { ctx.strokeStyle = '#e0434e'; ctx.lineWidth = dpr; ctx.strokeRect(x + 0.5, 4 * dpr, Math.max(1, cw - gap) - 1, H - 8 * dpr); ctx.fillStyle = '#121418'; ctx.fillRect(x + dpr, 5 * dpr, Math.max(0, cw - gap - 2 * dpr), H - 10 * dpr); }
  }
  if (current != null) {
    const x = ((current - first + 0.5) / n) * W;
    ctx.fillStyle = '#fff';
    ctx.fillRect(x - dpr, 0, 2 * dpr, H);
  }
}

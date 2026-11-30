// Main-thread side of the EXR worker + shared state for the viewer (analysis overlay, layer previews).
import { mw } from '../api';
import { useStore } from '../store';
import type { Analysis } from './analyze';
import type { MediaItem } from '../types';
import type { Space } from '../color/cm';
import { inputSpaceOf } from '../color/viewSpec';
import { mergeMaps, T_STRONG, T_WEAK, type SourceScan } from './source';

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; progress?: (p: any) => void }>();

function w() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    const p = pending.get(m.id);
    if (!p) return;
    if (m.progress !== undefined) { p.progress?.(m.progress); return; }
    pending.delete(m.id);
    m.ok ? p.res(m.result) : p.rej(new Error(m.error));
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.rej(new Error(e.message || 'EXR worker failed'));
    pending.clear();
    worker = null;
  };
  return worker;
}
function call<T>(msg: any, progress?: (p: any) => void): { id: number; promise: Promise<T> } {
  const id = ++seq;
  const promise = new Promise<T>((res, rej) => pending.set(id, { res, rej, progress }));
  w().postMessage({ ...msg, id });
  return { id, promise };
}
const cancel = (target: number) => w().postMessage({ cmd: 'cancel', target, id: 0 });

// ---------------------------------------------------------------- paths
export const isExr = (m: MediaItem | undefined) => !!m && /\.exr$/i.test(m.entry.seq ? m.entry.seq.firstFile : m.path);
export function framePath(m: MediaItem, frame: number | null) {
  const seq = m.entry.seq;
  if (!seq) return m.path;
  const n = frame ?? seq.first;
  return seq.pattern.replace(/%0(\d+)d|%d/, (_x, p) => (p ? String(n).padStart(parseInt(p, 10), '0') : String(n)));
}
export function allFramePaths(m: MediaItem): { n: number; path: string }[] {
  const seq = m.entry.seq;
  if (!seq) return [{ n: 0, path: m.path }];
  const out: { n: number; path: string }[] = [];
  for (let n = seq.first; n <= seq.last; n++) out.push({ n, path: framePath(m, n) });
  return out;
}

// ---------------------------------------------------------------- shared state
type Listener = () => void;
const subs = new Set<Listener>();
const emit = () => subs.forEach((f) => f());
export const onExrState = (f: Listener) => { subs.add(f); return () => { subs.delete(f); }; };

/** Latest analysis of the frame in the viewer (drives the overlay and the EXR Check panel). */
export const exrState: {
  analysis: (Analysis & { path: string; mediaId: string; frame: number | null }) | null;
  busy: boolean;
  error: string | null;
  version: number;
} = { analysis: null, busy: false, error: null, version: 0 };

let analyzeTicket = 0;
export async function analyzeFrame(m: MediaItem, frame: number | null, space: Space) {
  const path = framePath(m, frame);
  const t = ++analyzeTicket;
  exrState.busy = true; exrState.error = null; emit();
  try {
    const a = await call<Analysis>({ cmd: 'analyze', path, space }).promise;
    if (t !== analyzeTicket) return;
    exrState.analysis = { ...a, path, mediaId: m.id, frame };
    noteFrame(m, frame, a);
  } catch (e: any) {
    if (t !== analyzeTicket) return;
    exrState.error = e.message;
    exrState.analysis = null;
  } finally {
    if (t === analyzeTicket) { exrState.busy = false; exrState.version++; emit(); }
  }
}

let pixelBusy = false, pixelNext: { run: () => void; drop: () => void } | null = null;
export interface PixelInfo { x: number; y: number; values: { name: string; v: number; type: string }[]; objects?: { name: string; cov: number; id: number }[] }
/** Float values in the file at (x, y) (data-window pixels). Coalesces rapid hover requests. */
export function pixelAt(m: MediaItem, frame: number | null, x: number, y: number, layer: string | null): Promise<PixelInfo | null> {
  return new Promise((res) => {
    const run = () => {
      pixelBusy = true;
      call<PixelInfo>({ cmd: 'pixel', path: framePath(m, frame), x, y, layer }).promise
        .then(res, () => res(null))
        .finally(() => { pixelBusy = false; const n = pixelNext; pixelNext = null; n?.run(); });
    };
    if (pixelBusy) { pixelNext?.drop(); pixelNext = { run, drop: () => res(null) }; } else run();
  });
}

// ---------------------------------------------------------------- sequence check (shared: panel strip, issue list, viewer scrub bar)
export type Level = 'bad' | 'warn' | 'info';
export type IssueKind = 'missing' | 'empty' | 'unreadable' | 'truncated' | 'nan' | 'inf' | 'black' | 'res' | 'channels' | 'compression' | 'datawin' | 'dup' | 'neg' | 'src8' | 'srcmeta';
export interface Issue { kind: IssueKind; level: Level; text: string; src: 'quick' | 'full' | 'frame' }
export interface FrameRow { n: number; path: string; size?: number; issues: Issue[]; level: 'unchecked' | 'ok' | Level; checked: boolean; max?: number }
/** 8-bit / AI source signs over a whole sequence: the worst verdict per tile, which encodings fit, header hits. */
export interface SeqSource { map: Uint8Array; lvl: Uint8Array; strongN: Uint16Array; anyN: Uint16Array; scanned: number; cols: number; rows: number; tile: number; width: number; height: number; frames: number[]; maxPct: number; enc: Record<string, number>; why: string[]; header: string[] }
export interface SeqCheck { source?: SeqSource; mediaId: string; rows: FrameRow[]; mode: 'quick' | 'full' | null; done: number; total: number; running: boolean; cancel?: () => void }

const RANK: Record<string, number> = { unchecked: 0, ok: 1, info: 2, warn: 3, bad: 4 };
const seqChecks = new Map<string, SeqCheck>();
export const getSeqCheck = (id: string | undefined | null) => (id ? seqChecks.get(id) || null : null);

/** Negatives are routine in small numbers (noise in the blacks, saturated colours): only flag big / many ones. */
export const negLevel = (count: number, values: number, min: number): Level => (count / Math.max(1, values) > 0.01 || min < -0.1 ? 'warn' : 'info');

function ensureSeq(m: MediaItem): SeqCheck {
  let c = seqChecks.get(m.id);
  if (!c) {
    const missing = new Set(m.entry.seq?.missing || []);
    c = { mediaId: m.id, mode: null, done: 0, total: 0, running: false, rows: allFramePaths(m).map((f) => ({ ...f, issues: missing.has(f.n) ? [{ kind: 'missing' as const, level: 'bad' as const, text: 'Missing frame', src: 'quick' as const }] : [], level: missing.has(f.n) ? 'bad' as const : 'unchecked' as const, checked: missing.has(f.n) })) };
    seqChecks.set(m.id, c);
  }
  return c;
}
/** Replace one source's issues on a frame and recompute its level. */
function setIssues(row: FrameRow, src: Issue['src'], issues: Issue[]) {
  const merged = [...row.issues.filter((i) => i.src !== src || i.kind === 'missing'), ...issues];
  // one entry per kind (a frame analysed on screen and by the full check reports the same thing twice)
  const byKind = new Map<string, Issue>();
  for (const i of merged) { const h = byKind.get(i.kind); if (!h || RANK[i.level] > RANK[h.level] || (i.src === 'full' && RANK[i.level] === RANK[h.level])) byKind.set(i.kind, i); }
  row.issues = [...byKind.values()];
  row.checked = true;
  let lv: FrameRow['level'] = 'ok';
  for (const i of row.issues) if (RANK[i.level] > RANK[lv]) lv = i.level;
  row.level = lv;
}
const touch = (c: SeqCheck) => { c.rows = [...c.rows]; emit(); };

/** Fast check: missing frames, empty / truncated files, header changes mid-sequence. */
export async function runQuick(m: MediaItem) {
  const c = ensureSeq(m);
  const missing = new Set(m.entry.seq?.missing || []);
  const present = c.rows.filter((f) => !missing.has(f.n));
  c.running = true; emit();
  try {
    const info = await mw.exrQuick(present.map((f) => f.path));
    const sizes = info.filter((x) => x.size > 0).map((x) => x.size).sort((a, b) => a - b);
    const median = sizes[Math.floor(sizes.length / 2)] || 0;
    const ref = info.find((x) => x.ok);
    const byPath = new Map(info.map((x) => [x.path, x]));
    for (const row of present) {
      const x = byPath.get(row.path)!;
      const out: Issue[] = [];
      const add = (kind: IssueKind, level: Level, text: string) => out.push({ kind, level, text, src: 'quick' });
      row.size = x.size;
      if (x.size === 0) add('empty', 'bad', 'Empty file (0 bytes)');
      else if (!x.ok) add('unreadable', 'bad', x.error || 'Not a readable EXR');
      else {
        if (median && x.size < median * 0.4) add('truncated', 'warn', `Much smaller than its neighbours (${fmtBytes(x.size)} vs ~${fmtBytes(median)})`);
        if (ref && ref.ok) {
          if (x.displayWindow !== ref.displayWindow) add('res', 'bad', `Resolution changes: ${x.displayWindow}`);
          if (x.channels !== ref.channels) add('channels', 'bad', 'Different channels from the first frame');
          if (x.dataWindow !== ref.dataWindow && x.displayWindow === ref.displayWindow) add('datawin', 'info', `Data window changes: ${x.dataWindow}`);
          if (x.compression !== ref.compression) add('compression', 'info', `Compression changes to ${x.compression}`);
        }
      }
      setIssues(row, 'quick', out);
    }
    if (!c.mode) c.mode = 'quick';
  } finally { c.running = false; touch(c); }
}

/** Full check: decode every frame (NaN / Inf / negatives / black / held frame / undecodable). */
// ---- worker pool for the full check: several frames decode at once
const pool: { w: Worker; busy: boolean }[] = [];
const poolPending = new Map<number, (v: any) => void>();
let poolSeq = 1e6;
function poolWorker(i: number) {
  if (!pool[i]) {
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e) => { const f = poolPending.get(e.data.id); if (f && e.data.progress === undefined) { poolPending.delete(e.data.id); f(e.data.ok ? e.data.result : { ok: false, error: e.data.error }); } };
    w.onerror = () => { for (const [k, f] of poolPending) { f({ ok: false, error: 'worker crashed' }); poolPending.delete(k); } pool[i] = undefined as any; };
    pool[i] = { w, busy: false };
  }
  return pool[i];
}
const scanOn = (i: number, path: string, space?: Space) => new Promise<any>((res) => { const id = ++poolSeq; poolPending.set(id, res); poolWorker(i).w.postMessage({ cmd: 'scan1', id, path, space }); });

/** How many frames to decode at once: CPU cores, limited so decoded frames fit in ~2.5 GB. */
export function poolSize(m: MediaItem) {
  const cores = Math.max(2, (navigator.hardwareConcurrency || 4) - 2);
  const w = m.info?.width || 1920, h = m.info?.height || 1080;
  const nch = Math.max(4, String(m.info?.exr?.channels || '').split(' ').filter(Boolean).length);
  const perFrame = w * h * nch * 4 * 2.2; // planes + decompression buffers
  return Math.max(1, Math.min(8, cores, Math.floor(2.5e9 / perFrame)));
}

/** Full check: decode every frame (NaN / Inf / negatives / black / held frame / undecodable), in parallel. */
export async function runFull(m: MediaItem, onProgress?: (done: number, total: number) => void, opts: { source?: boolean } = {}) {
  const c = ensureSeq(m);
  if (c.running) return;
  await runQuick(m);
  const frames = c.rows.filter((r) => !r.issues.some((i) => i.kind === 'missing'));
  c.running = true; c.done = 0; c.total = frames.length; emit();
  let stop = false;
  c.cancel = () => { stop = true; };
  const results: any[] = new Array(frames.length);
  const t0 = performance.now();
  // the 8-bit / AI source scan needs to know how the file is encoded; off = skip it
  const space = opts.source === false ? undefined : (inputSpaceOf(m, useStore.getState().color) as Space);
  c.source = undefined;
  const apply = (i: number) => {
    const p = results[i], row = frames[i];
    const out: Issue[] = [];
    const add = (kind: IssueKind, level: Level, text: string) => out.push({ kind, level, text, src: 'full' });
    if (!p.ok) add('unreadable', 'bad', `Can't decode: ${p.error}`);
    else {
      if (p.nan) add('nan', 'bad', `${p.nan.toLocaleString()} NaN values`);
      if (p.inf) add('inf', 'bad', `${p.inf.toLocaleString()} infinite values`);
      if (p.neg) add('neg', negLevel(p.neg, p.values, p.min), `${p.neg.toLocaleString()} negative values (min ${p.min.toPrecision(3)})`);
      if (p.max <= 0) add('black', 'bad', 'Black frame');
      const prev = results[i - 1];
      if (i > 0 && prev?.ok && prev.hash === p.hash && frames[i - 1].n === row.n - 1) add('dup', 'warn', 'Identical to the previous frame (held / duplicate?)');
      row.max = p.max;
      if (p.src) out.push(...sourceIssues(c, row.n, p.src, 'full'));
    }
    // after decoding, "suspiciously small" is settled: fine, or reported as broken
    row.issues = row.issues.filter((i) => i.kind !== 'truncated');
    setIssues(row, 'full', out);
  };
  let next = 0, done = 0;
  const lanes = Math.min(poolSize(m), frames.length);
  try {
    await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
      while (!stop && next < frames.length) {
        const i = next++;
        results[i] = await scanOn(lane, frames[i].path, space);
        apply(i);
        // the frame after may already be in: re-check it for "held frame" now that this one is known
        if (results[i + 1]) apply(i + 1);
        c.done = ++done;
        onProgress?.(done, frames.length);
        if (done % 3 === 0 || done === frames.length) touch(c);
      }
    }));
    if (!stop) c.mode = 'full';
    (c as any).ms = performance.now() - t0;
    (c as any).lanes = lanes;
  } finally { c.running = false; c.cancel = undefined; touch(c); }
}
export const stopCheck = (m: MediaItem) => seqChecks.get(m.id)?.cancel?.();

/** The single-frame analysis also marks that frame on the strip. */
function noteFrame(m: MediaItem, frame: number | null, a: Analysis) {
  if (!m.entry.seq || frame == null) return;
  const c = ensureSeq(m);
  const row = c.rows.find((r) => r.n === frame);
  if (!row) return;
  const out: Issue[] = [];
  const add = (kind: IssueKind, level: Level, text: string) => out.push({ kind, level, text, src: 'frame' });
  if (a.problems.nan) add('nan', 'bad', `${a.problems.nan.toLocaleString()} NaN pixels`);
  if (a.problems.inf) add('inf', 'bad', `${a.problems.inf.toLocaleString()} infinite pixels`);
  const rgb = a.stats.filter((s) => [a.beauty.r, a.beauty.g, a.beauty.b].includes(s.name));
  const negMin = Math.min(0, ...rgb.map((s) => s.min));
  if (a.problems.neg) add('neg', negLevel(a.problems.neg, a.width * a.height, negMin), `${a.problems.neg.toLocaleString()} negative pixels (min ${negMin.toPrecision(3)})`);
  if (a.guess.kind === 'empty' && a.beauty.r) add('black', 'bad', 'Black frame');
  if (a.source) out.push(...sourceIssues(c, frame, a.source, 'frame'));
  setIssues(row, 'frame', out);
  touch(c);
}

/** Fold one frame's 8-bit-source scan into the sequence summary and return that frame's issues. */
function sourceIssues(c: SeqCheck, n: number, src: SourceScan, from: Issue['src']): Issue[] {
  const out: Issue[] = [];
  const L = src.map.length;
  let s = c.source;
  if (!s || s.map.length !== L) s = c.source = { map: new Uint8Array(L), lvl: new Uint8Array(L), strongN: new Uint16Array(L), anyN: new Uint16Array(L), scanned: 0, cols: src.cols, rows: src.rows, tile: src.tile, width: src.width, height: src.height, frames: [], maxPct: 0, enc: {}, why: [], header: [] };
  // the sequence map only keeps tiles flagged in a good share of frames (one-off tiles are chance)
  if (from === 'full') {
    s.scanned++;
    for (let i = 0; i < L; i++) { if (src.map[i] >= T_STRONG) s.strongN[i]++; if (src.map[i] >= T_WEAK) s.anyN[i]++; }
    // per tile: strong if strong in enough frames; otherwise the most common weak level seen
    const need = Math.max(2, Math.ceil(s.scanned * 0.2));
    for (let i = 0; i < L; i++) {
      const lv = (s.lvl[i] = Math.max(s.lvl[i], Math.min(src.map[i], T_STRONG - 1)));
      s.map[i] = s.strongN[i] >= need ? T_STRONG : s.anyN[i] >= need ? Math.max(T_WEAK, Math.min(lv, T_STRONG - 1)) : s.anyN[i] || s.strongN[i] ? 1 : 0;
    }
  } else if (!s.scanned) s.map = mergeMaps(s.map, src.map);
  const pct = Math.round(((src.strong + src.weak) / Math.max(1, src.tested)) * 100);
  if (src.verdict && (src.strong || src.weak)) {
    if (!s.frames.includes(n)) s.frames.push(n);
    s.maxPct = Math.max(s.maxPct, pct);
    if (src.enc) s.enc[src.enc] = (s.enc[src.enc] || 0) + 1;
    for (const w of src.why) if (!s.why.includes(w)) s.why.push(w);
    out.push({ kind: 'src8', level: src.verdict === 'strong' ? 'warn' : 'info', text: `Looks 8-bit in ${Math.max(1, pct)}% of the frame${src.enc ? ` (fits ${src.enc})` : ''}`, src: from });
  }
  if (src.header.length) {
    for (const h of src.header) if (!s.header.includes(h) && s.header.length < 8) s.header.push(h);
    out.push({ kind: 'srcmeta', level: 'warn', text: `Header: ${src.header[0]}`, src: from });
  }
  return out;
}

/** "1001–1004, 1010" */
export function frameRanges(ns: number[]) {
  const s = [...new Set(ns)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j > i ? `${s[i]}–${s[j]}` : String(s[i]));
    i = j;
  }
  return out.join(', ');
}

export const fmtBytes = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);

// ---------------------------------------------------------------- for reports / batch (no viewer state touched)
/** Analyse one frame without changing what the panel shows. */
export const analyzeOnly = (path: string, space: Space) => call<Analysis>({ cmd: 'analyze', path, space }).promise;
/** A frame through the chosen view transform, as 8-bit RGBA (for the viewer and thumbnails). */
export const renderView = (path: string, space: Space, view: string, maxW: number) => call<{ data: Uint8ClampedArray; width: number; height: number; fullW: number; fullH: number }>({ cmd: 'view', path, space, view, maxW }).promise;
/** The middle frame that's actually on disk. */
export function middleFrame(m: MediaItem): number | null {
  const seq = m.entry.seq;
  if (!seq) return null;
  const mid = Math.round((seq.first + seq.last) / 2);
  const missing = new Set(seq.missing || []);
  for (let d = 0; d <= seq.last - seq.first; d++) for (const n of [mid - d, mid + d]) if (n >= seq.first && n <= seq.last && !missing.has(n)) return n;
  return seq.first;
}
export const dropSeqCheck = (id: string) => { seqChecks.delete(id); };

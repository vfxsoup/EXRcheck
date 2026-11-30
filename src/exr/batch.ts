// Batch EXR Check: find every EXR sequence under some folders, check each one (fast parallel decode),
// and write a PDF per shot plus a summary PDF / CSV. Can keep watching the folders for new deliveries.
import { mw } from '../api';
import { useStore } from '../store';
import { runQuick, runFull, stopCheck, middleFrame, dropSeqCheck, getSeqCheck } from './client';
import { probe } from '../probe';
import { gatherReport, reportBody, reportDoc, summarize, summaryBody, type ShotSummary } from './report';
import type { MediaItem, MediaEntry } from '../types';

export interface BatchShot { key: string; name: string; path: string; status: 'queued' | 'checking' | 'writing' | 'done' | 'error' | 'skipped'; done: number; total: number; summary?: ShotSummary; report?: string; error?: string }
export interface BatchOpts { full: boolean; perShot: boolean; summary: boolean; /** Look for 8-bit / AI-generated images comped in (needs `full`). */ source?: boolean }

export const batch = {
  running: false,
  shots: [] as BatchShot[],
  roots: [] as string[],
  outDir: '',
  opts: { full: true, perShot: true, summary: true, source: true } as BatchOpts,
  watching: false,
  /** Set when the run is over cards picked on the canvas rather than folders. */
  given: null as MediaEntry[] | null,
  lastScan: 0,
  startedAt: 0,
  ms: 0,
  message: '',
  version: 0,
};
const subs = new Set<() => void>();
const emit = () => { batch.version++; subs.forEach((f) => f()); };
export const onBatch = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

let cancel = false;
let current: MediaItem | null = null;
const seen = new Map<string, ShotSummary>(); // key → result (kept across watch passes)
let timer: ReturnType<typeof setInterval> | null = null;

const safe = (s: string) => s.replace(/\s*\[.*\]$/, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'shot';
const entryKey = (e: MediaEntry) => [e.kind === 'sequence' ? e.seq!.pattern : e.path, e.seq?.count ?? 1, e.mtime ?? 0, e.size ?? 0].join('|');
export const defaultOutDir = (roots: string[]) => `${roots[0] || ''}/_EXR_Check_${new Date().toISOString().slice(0, 10)}`;

async function shrink(dataUrl: string | null, w = 320) {
  if (!dataUrl) return null;
  const im = new Image();
  im.src = dataUrl;
  await im.decode().catch(() => null);
  if (!im.naturalWidth) return null;
  const c = document.createElement('canvas');
  c.width = w; c.height = Math.round((im.naturalHeight / im.naturalWidth) * w);
  c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

/** Check every EXR sequence / image under `roots`. `onlyNew` skips what's already been checked (watch mode). */
export async function runBatch(roots: string[], outDir: string, opts: BatchOpts, onlyNew = false, given?: MediaEntry[]) {
  if (batch.running) return;
  Object.assign(batch, { running: true, roots, outDir, opts, startedAt: Date.now(), message: given ? 'Checking the selected EXRs…' : 'Looking for EXRs…', given: given || null });
  cancel = false;
  if (!onlyNew) { batch.shots = []; seen.clear(); }
  emit();
  try {
    const entries = given || ((await mw.scanPaths(roots, { depth: 12, limit: 500000 })) as MediaEntry[]);
    const exrs = entries.filter((e) => {
      const f = (e.kind === 'sequence' ? e.seq!.firstFile : e.path);
      return /\.exr$/i.test(f) && !(outDir && f.startsWith(outDir + "/")) && (!!given || !/_layers\//.test(f));
    }).sort((a, b) => (a.kind === 'sequence' ? a.seq!.pattern : a.path).localeCompare(b.kind === 'sequence' ? b.seq!.pattern : b.path));
    const todo = exrs.filter((e) => !seen.has(entryKey(e)));
    // a sequence that changed (more frames, re-delivered) replaces its earlier result
    for (const e of todo) {
      const pat = (e.kind === 'sequence' ? e.seq!.pattern : e.path) + '|';
      for (const k of [...seen.keys()]) if (k.startsWith(pat)) seen.delete(k);
      batch.shots = batch.shots.filter((s) => !(s.key.startsWith(pat) && s.key !== entryKey(e)));
    }
    for (const e of todo) if (!batch.shots.some((s) => s.key === entryKey(e))) batch.shots.push({ key: entryKey(e), name: e.name, path: e.kind === 'sequence' ? e.seq!.pattern : e.path, status: 'queued', done: 0, total: e.seq?.count || 1 });
    batch.message = todo.length ? `${todo.length} to check` : onlyNew ? 'No new deliveries' : 'No EXRs found in these folders';
    emit();
    const used = new Set<string>([...seen.values()].map((s) => s.report));
    for (const e of todo) {
      if (cancel) break;
      const shot = batch.shots.find((s) => s.key === entryKey(e))!;
      shot.status = 'checking';
      emit();
      try {
        const info = await probe(e);
        // a clip in the list is checked in place (so its results show when it's opened); others get a temporary one
        const st = useStore.getState();
        const own = st.order.map((id) => st.items[id]).find((x) => x.entry.path === e.path);
        const m = own || ({ id: `batch:${shot.key}`, kind: 'media', media: e.kind === 'sequence' ? 'sequence' : 'image', path: e.path, name: e.name, entry: e, info, headerSpace: info.headerSpace } as MediaItem);
        current = m;
        const prev = getSeqCheck(m.id);
        const done = prev?.mode === 'full' && !prev.running;
        if (!done) await runQuick(m);
        if (opts.full && !cancel && !done) await runFull(m, (d, t) => { shot.done = d; shot.total = t; emit(); }, { source: opts.source !== false });
        if (cancel) { shot.status = 'skipped'; if (!own) dropSeqCheck(m.id); break; }
        shot.status = 'writing';
        emit();
        const d = await gatherReport(m, middleFrame(m));
        let name = `${safe(e.name)}_EXR_Check.pdf`;
        for (let i = 2; used.has(name); i++) name = `${safe(e.name)}_${i}_EXR_Check.pdf`;
        used.add(name);
        if (opts.perShot) { await mw.pdfFromHtml(reportDoc([reportBody(d)], e.name), `${outDir}/${name}`); shot.report = `${outDir}/${name}`; }
        const sum = summarize(d, opts.perShot ? name : '');
        sum.thumb = await shrink(d.heatThumb || d.thumb);
        shot.summary = sum;
        seen.set(shot.key, sum);
        shot.status = 'done';
        if (!own) dropSeqCheck(m.id);
      } catch (err: any) {
        shot.status = 'error';
        shot.error = String(err?.message || err);
      }
      emit();
    }
    if (opts.summary && seen.size) {
      batch.message = 'Writing summary…';
      emit();
      const all = [...seen.values()];
      batch.ms = Date.now() - batch.startedAt;
      await mw.pdfFromHtml(reportDoc([summaryBody(all, roots, batch.ms, given ? `${given.length} clip${given.length === 1 ? "" : "s"} in` : undefined)], 'EXR Check summary'), `${outDir}/_EXR_Check_Summary.pdf`);
      const csv = [['file', 'status', 'length', 'frames', 'frames to fix', 'frames to check', 'issues', 'suggested fixes', 'header colour space', 'layers', 'compression', 'path', 'report'],
        ...all.map((s) => [s.file || s.name, s.status === 'bad' ? 'FIX' : s.status === 'warn' ? 'CHECK' : 'OK', s.length, s.frames, s.fix.join(' '), s.check.join(' '),
          (s.issues || []).map((i) => `${i.title}${i.frames ? ` (${i.frames})` : ''}`).join('; '), [...new Set((s.issues || []).map((i) => i.fix).filter(Boolean))].join(' '),
          s.header, String(s.layers), s.compression, s.path, s.report])]
        .map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');
      await mw.writeText(`${outDir}/_EXR_Check_Summary.csv`, csv);
    }
    const all = [...seen.values()];
    batch.message = cancel ? 'Stopped' : `Done: ${all.filter((s) => s.status === 'bad').length} to fix, ${all.filter((s) => s.status === 'warn').length} to check, ${all.filter((s) => s.status === 'ok').length} clean`;
  } catch (err: any) {
    batch.message = `Batch check failed: ${err?.message || err}`;
  } finally {
    batch.running = false;
    batch.lastScan = Date.now();
    batch.ms = Date.now() - batch.startedAt;
    current = null;
    emit();
  }
}

export function stopBatch() {
  cancel = true;
  if (current) stopCheck(current);
  emit();
}

/** Shot status by clip path (for the list). */
export const statusOf = (path: string) => batch.shots.find((s) => s.path === path);

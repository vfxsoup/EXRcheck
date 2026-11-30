// EXRcheck: drop folders of EXRs, see what's wrong with them, write reports.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useStore } from './store';
import { mw } from './api';
import { Icon } from './ui/Icon';
import { Toggle } from './ui/controls';
import { probe } from './probe';
import { SPACES } from './color/cm';
import { labelOf, VIEWS } from './color/view';
import { inputSpaceOf } from './color/viewSpec';
import { ExrCheckPanel, OverlayToggles, seekTo } from './exr/ExrCheck';
import { exrState, onExrState, getSeqCheck, runQuick, renderView, framePath, pixelAt, fmtBytes, type PixelInfo } from './exr/client';
import { batch, onBatch, runBatch, stopBatch, statusOf } from './exr/batch';
import { MASK } from './exr/analyze';
import type { MediaEntry, MediaItem } from './types';

// re-render on EXR check / batch progress
let ver = 0;
onExrState(() => { ver++; });
onBatch(() => { ver++; });
const sub = (f: () => void) => { const a = onExrState(f), b = onBatch(f); return () => { a(); b(); }; };
const useProgress = () => useSyncExternalStore(sub, () => ver);

const keyOf = (e: MediaEntry) => (e.kind === 'sequence' ? e.seq!.pattern : e.path);
const fmtFrames = (m: MediaItem) => (m.entry.seq ? `${m.entry.seq.first}–${m.entry.seq.last}` : 'single frame');

/** Add every EXR sequence / file under `paths` to the list. */
export async function addPaths(paths: string[]) {
  if (!paths.length) return;
  const st = useStore.getState();
  st.set({ scanning: true });
  try {
    const entries = await mw.scanPaths(paths);
    const items = { ...useStore.getState().items };
    const order = [...useStore.getState().order];
    const fresh: MediaItem[] = [];
    for (const e of entries) {
      const id = keyOf(e);
      if (items[id]) continue;
      const info = await probe(e);
      const m: MediaItem = { id, kind: 'media', media: e.kind === 'sequence' ? 'sequence' : 'image', path: e.path, name: e.name, entry: e, info, headerSpace: info.headerSpace || null, color: { space: 'auto' } };
      items[id] = m;
      order.push(id);
      fresh.push(m);
    }
    useStore.setState({ items, order });
    if (!fresh.length) st.notify(entries.length ? 'Those EXRs are already in the list' : 'No EXR files found there', entries.length ? 'info' : 'error');
    else {
      st.notify(`Added ${fresh.length} clip${fresh.length === 1 ? '' : 's'}`, 'ok');
      if (!useStore.getState().selected) useStore.getState().select(fresh[0].id);
      // the quick check (headers + file sizes) is cheap: run it straight away for the list's status dots
      for (const m of fresh) if (m.entry.seq) await runQuick(m).catch(() => {});
    }
  } catch (err: any) {
    st.notify(`Couldn't read that: ${err?.message || err}`, 'error');
  } finally {
    useStore.getState().set({ scanning: false });
  }
}

/** Worst status of a clip so far: from a batch run, else from the frames checked. */
function clipStatus(m: MediaItem): 'bad' | 'warn' | 'ok' | 'unchecked' | 'running' {
  const c = getSeqCheck(m.id);
  if (c?.running) return 'running';
  const s = statusOf(keyOf(m.entry))?.summary?.status;
  if (s) return s;
  const rows = c?.rows || [];
  if (rows.some((r) => r.level === 'bad')) return 'bad';
  if (rows.some((r) => r.level === 'warn')) return 'warn';
  return c?.mode === 'full' ? 'ok' : 'unchecked';
}

function commonRoot(items: MediaItem[]) {
  const dirs = [...new Set(items.map((m) => keyOf(m.entry).replace(/\/[^/]*$/, '')))];
  if (!dirs.length) return '';
  const parts = dirs.map((d) => d.split('/'));
  const out: string[] = [];
  for (let i = 0; parts.every((p) => i < p.length && p[i] === parts[0][i]); i++) out.push(parts[0][i]);
  return out.join('/') || dirs[0];
}
const listed = () => { const s = useStore.getState(); return s.order.map((id) => s.items[id]); };

async function checkEverything() {
  const all = listed();
  if (!all.length) return;
  const s = useStore.getState().color;
  const root = commonRoot(all);
  await runBatch([root], '', { full: true, perShot: false, summary: false, source: s.source }, false, all.map((m) => m.entry));
  useStore.getState().notify(batch.message, 'ok');
}

// ---------------------------------------------------------------- clip list
function ClipList() {
  useProgress();
  const order = useStore((s) => s.order);
  const items = useStore((s) => s.items);
  const selected = useStore((s) => s.selected);
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<'all' | 'issues'>('all');
  const clips = order.map((id) => items[id]).filter((m) => !q || m.name.toLowerCase().includes(q.toLowerCase()) || m.path.toLowerCase().includes(q.toLowerCase()));
  const st = clips.map((m) => [m, clipStatus(m)] as const).filter(([, s]) => only === 'all' || s === 'bad' || s === 'warn');
  const n = (k: string) => order.filter((id) => clipStatus(items[id]) === k).length;
  return (
    <aside className="clips">
      <div className="clips-head">
        <input className="txt" placeholder="Filter clips…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg"><button className={only === 'all' ? 'on' : ''} onClick={() => setOnly('all')}>All {order.length}</button><button className={only === 'issues' ? 'on' : ''} onClick={() => setOnly('issues')}>Issues {n('bad') + n('warn')}</button></div>
      </div>
      <div className="clips-list">
        {st.map(([m, s]) => {
          const b = statusOf(keyOf(m.entry));
          return (
            <button key={m.id} className={`clip ${m.id === selected ? 'on' : ''}`} onClick={() => useStore.getState().select(m.id)} title={keyOf(m.entry)}>
              <span className={`dot ${s}`} />
              <span className="clip-txt">
                <span className="clip-name">{m.name.replace(/\s*\[.*\]$/, '')}</span>
                <span className="clip-sub">{fmtFrames(m)}{m.entry.seq ? ` · ${m.entry.seq.count} fr` : ''}{m.info?.width ? ` · ${m.info.width}×${m.info.height}` : ''}{m.entry.seq?.missing.length ? <b className="bad"> · {m.entry.seq.missing.length} missing</b> : null}</span>
                {b?.summary?.problems.length ? <span className="clip-why">{b.summary.problems.slice(0, 2).join(' · ')}</span> : null}
              </span>
              {s === 'running' && <span className="clip-prog">{getSeqCheck(m.id)?.done}/{getSeqCheck(m.id)?.total}</span>}
            </button>
          );
        })}
      </div>
      <div className="clips-foot">
        <span className="dot bad" /> {n('bad')} <span className="dot warn" /> {n('warn')} <span className="dot ok" /> {n('ok')} <span className="dot unchecked" /> {n('unchecked')}
        <span className="grow" />
        {order.length > 0 && !batch.running && <button className="mini" onClick={() => { if (confirm('Clear the list? Your files are not touched.')) useStore.setState({ items: {}, order: [], selected: null, frame: null }); }}>Clear</button>}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- viewer
function Viewer() {
  useProgress();
  const m = useStore((s) => (s.selected ? s.items[s.selected] : undefined));
  const frame = useStore((s) => s.frame);
  const color = useStore((s) => s.color);
  const ov = useStore((s) => s.overlay);
  const ref = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const img = useRef<{ data: ImageData; step: number; fullW: number; fullH: number; path: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [px, setPx] = useState<PixelInfo | null>(null);
  const space = m ? inputSpaceOf(m, color) : 'acescg';
  const path = m ? framePath(m, m.entry.seq ? frame ?? m.entry.seq.first : null) : '';
  const missing = !!(m?.entry.seq && frame != null && m.entry.seq.missing.includes(frame));
  const analysis = exrState.analysis && exrState.analysis.path === path ? exrState.analysis : null;

  const paint = () => {
    const c = ref.current, im = img.current;
    if (!c || !im) return;
    c.width = im.data.width; c.height = im.data.height;
    const ctx = c.getContext('2d')!;
    if (ov.on && analysis && analysis.mask) {
      const d = new ImageData(new Uint8ClampedArray(im.data.data), im.data.width, im.data.height);
      const W = analysis.width;
      for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
        const k = analysis.mask[y * im.step * W + x * im.step];
        if (!k) continue;
        const o = (y * d.width + x) * 4;
        if (ov.nan && k & (MASK.nan | MASK.inf)) { d.data[o] = 255; d.data[o + 1] = 40; d.data[o + 2] = 230; }
        else if (ov.neg && k & MASK.neg) { d.data[o] = 30; d.data[o + 1] = 230; d.data[o + 2] = 255; }
        else if (ov.over1 && k & MASK.over1) { d.data[o] = 255; d.data[o + 1] = 150; d.data[o + 2] = 20; }
      }
      ctx.putImageData(d, 0, 0);
    } else ctx.putImageData(im.data, 0, 0);
  };

  useEffect(() => {
    if (!m || missing) { img.current = null; setErr(null); const c = ref.current; if (c) c.getContext('2d')!.clearRect(0, 0, c.width, c.height); return; }
    let alive = true;
    setBusy(true);
    const maxW = Math.round((wrap.current?.clientWidth || 1200) * (window.devicePixelRatio || 1));
    const t = setTimeout(() => {
      renderView(path, space, color.view, maxW).then((r) => {
        if (!alive) return;
        img.current = { data: new ImageData(r.data as any, r.width, r.height), step: Math.max(1, Math.round(r.fullW / r.width)), fullW: r.fullW, fullH: r.fullH, path };
        setErr(null);
        paint();
        // keep a thumbnail for the 8-bit heatmap
        if (!m.thumb && ref.current) useStore.getState().update(m.id, { thumb: ref.current.toDataURL('image/jpeg', 0.8) });
      }).catch((e) => alive && setErr(String(e.message || e))).finally(() => alive && setBusy(false));
    }, 30);
    return () => { alive = false; clearTimeout(t); };
  }, [path, space, color.view, missing]);
  useEffect(paint, [ov.on, ov.nan, ov.neg, ov.over1, analysis]);

  const hover = (e: React.PointerEvent) => {
    const c = ref.current, im = img.current;
    if (!c || !im || !m) return;
    const r = c.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * im.fullW), y = Math.floor(((e.clientY - r.top) / r.height) * im.fullH);
    if (x < 0 || y < 0 || x >= im.fullW || y >= im.fullH) return setPx(null);
    pixelAt(m, m.entry.seq ? frame : null, x, y, null).then((p) => p && setPx(p));
  };

  if (!m) return <DropHint />;
  const seq = m.entry.seq;
  return (
    <section className="viewer">
      <div className="viewer-bar">
        <span className="vb-name ellip" title={keyOf(m.entry)}>{m.name}</span>
        {seq && <span className="vb-frame">frame <b>{frame ?? seq.first}</b> <span className="muted">/ {seq.first}–{seq.last}</span></span>}
        <span className="grow" />
        <OverlayToggles />
        <select className="select small vb-sel" value={color.view} onChange={(e) => useStore.getState().setColor({ view: e.target.value as any })} title="How pixels are shown (the files are never changed)">
          {VIEWS.map((v) => <option key={v.v} value={v.v}>{v.label}</option>)}
        </select>
      </div>
      <div className="viewer-img" ref={wrap} onPointerMove={hover} onPointerLeave={() => setPx(null)}>
        {missing ? <div className="viewer-msg bad">Frame {frame} is missing from the folder</div>
          : err ? <div className="viewer-msg bad">Couldn’t show this frame: {err}</div>
          : <canvas ref={ref} className={busy ? 'busy' : ''} />}
      </div>
      <div className="viewer-foot">
        {px ? <span className="px"><b>{px.x}, {px.y}</b>{px.values.slice(0, 5).map((v) => <span key={v.name} className={!isFinite(v.v) ? 'bad' : v.v < 0 ? 'neg' : ''}>{v.name.split('.').pop()} {Number.isFinite(v.v) ? v.v.toPrecision(5) : String(v.v)}</span>)}</span>
          : <span className="muted">Hover for pixel values · ←/→ step frames (⇧ ×10) · P highlights problem pixels</span>}
        <span className="grow" />
        <span className="muted">{labelOf(space)}{m.headerSpace && (m.color?.space || 'auto') === 'auto' ? ' (from header)' : ''}{m.info?.size ? ` · ${fmtBytes(m.info.size)}/frame` : ''}</span>
      </div>
    </section>
  );
}

function DropHint() {
  const scanning = useStore((s) => s.scanning);
  return (
    <section className="viewer drop-hint">
      <div className="dh">
        <img src="./icon.png" alt="" />
        <h1>EXRcheck</h1>
        <p>Drop folders of EXRs (or EXR files) anywhere on this window.<br />Every sequence inside is found, sub-folders included. Your files are only read, never changed.</p>
        <div className="dh-btns">
          <button className="btn primary" disabled={scanning} onClick={async () => addPaths(await mw.openFolder('Choose folders of EXRs'))}><Icon name="folder" size={14} /> {scanning ? 'Looking for EXRs…' : 'Add folder…'}</button>
          <button className="btn ghost" disabled={scanning} onClick={async () => addPaths(await mw.openFiles())}><Icon name="image" size={14} /> Add files…</button>
        </div>
        <ul className="dh-list">
          <li><b>Broken deliveries:</b> missing, empty, truncated, undecodable, black and held frames</li>
          <li><b>Bad pixels:</b> NaN, Inf, negatives, alpha outside 0–1</li>
          <li><b>Colour:</b> header colour space, log / display-referred guesses, histogram, gamut</li>
          <li><b>Contents:</b> layers, AOVs, cryptomattes, compression</li>
          <li><b>8-bit / AI sources:</b> banding, values on the 1/255 grid, file names in the header</li>
          <li><b>Reports:</b> a PDF per shot, plus a summary PDF and CSV</li>
        </ul>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- reports dialog
function ReportsDialog() {
  useProgress();
  const color = useStore((s) => s.color);
  const order = useStore((s) => s.order);
  const all = listed();
  const root = commonRoot(all);
  const out = color.outDir || (root ? `${root}/_EXR_Check_${new Date().toISOString().slice(0, 10)}` : '');
  const close = () => useStore.getState().set({ batchOpen: false });
  const done = batch.shots.filter((s) => s.status === 'done');
  const cur = batch.shots.find((s) => s.status === 'checking' || s.status === 'writing');
  const start = () => runBatch([root], out, { full: true, perShot: color.perShot, summary: color.summary, source: color.source }, false, all.map((m) => m.entry))
    .then(() => { if (!batch.running && color.summary && done.length) useStore.getState().notify('Reports written', 'ok'); });
  return (
    <div className="modal-back" onPointerDown={close}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="modal-head"><h2>Write reports</h2><button className="icon-btn" onClick={close}><Icon name="close" size={15} /></button></div>
        <div className="modal-body">
          <p className="lede">Checks all {order.length} clip{order.length === 1 ? '' : 's'} in the list (every frame decoded) and writes the reports. Clips already fully checked aren’t decoded again.</p>
          <section>
            <h3>Reports go to</h3>
            <div className="bc-root"><Icon name="folder" size={13} /><span>{out || '—'}</span>
              <button className="btn ghost sm" disabled={batch.running} onClick={async () => { const p = await mw.openFolder('Save reports in'); if (p[0]) useStore.getState().setColor({ outDir: p[0] }); }}>Change…</button>
              {color.outDir && <button className="mini" disabled={batch.running} onClick={() => useStore.getState().setColor({ outDir: '' })}>Default</button>}
            </div>
            <div className="toggles">
              <Toggle value={color.perShot} onChange={(v) => useStore.getState().setColor({ perShot: v })} label="A PDF report per clip (thumbnail, frame strip, what to fix, charts, every frame)" />
              <Toggle value={color.summary} onChange={(v) => useStore.getState().setColor({ summary: v })} label="Summary PDF + CSV: one row per clip with thumbnail, file, length, issues and suggested fixes" />
              <Toggle value={color.source} onChange={(v) => useStore.getState().setColor({ source: v })} label="Look for 8-bit / AI-generated images in every frame (about 5% slower; off = middle frame only)" />
            </div>
          </section>
          {batch.shots.length > 0 && (
            <section>
              <h3>{batch.running ? 'Checking…' : 'Last run'} <span className="bc-msg">{batch.message}</span></h3>
              {cur && <div className="xc-job"><span>{cur.name} {cur.status === 'writing' ? '(writing PDF)' : `${cur.done}/${cur.total}`}</span><div className="bar"><i style={{ width: `${(cur.done / Math.max(1, cur.total)) * 100}%` }} /></div></div>}
              <div className="xc-small">{done.length}/{batch.shots.length} clips{batch.ms && !batch.running ? ` · ${(batch.ms / 1000).toFixed(1)} s` : ''}</div>
            </section>
          )}
        </div>
        <div className="modal-foot">
          {batch.outDir && !batch.running && done.length > 0 && (color.summary || color.perShot) && <button className="btn ghost" onClick={() => mw.reveal(color.summary ? `${batch.outDir}/_EXR_Check_Summary.pdf` : batch.outDir)}>Show reports</button>}
          <span className="grow" />
          {batch.running ? <button className="btn" onClick={stopBatch}>Stop</button>
            : <button className="btn primary" disabled={!order.length || (!color.perShot && !color.summary)} onClick={start}>Write reports</button>}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- settings popover
function SettingsMenu({ onClose }: { onClose: () => void }) {
  const color = useStore((s) => s.color);
  useEffect(() => { const f = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest('.settings-pop, .settings-btn')) onClose(); }; window.addEventListener('pointerdown', f); return () => window.removeEventListener('pointerdown', f); }, []);
  return (
    <div className="settings-pop">
      <h3>Colour</h3>
      <label className="fld"><span>EXRs are in</span>
        <select className="select" value={color.exrSpace} onChange={(e) => useStore.getState().setColor({ exrSpace: e.target.value as any })}>
          {SPACES.filter((s) => s.kind !== 'display').map((s) => <option key={s.v} value={s.v}>{s.label}</option>)}
        </select>
      </label>
      <p className="xc-small">Used when a file’s header doesn’t name its colour space. A clip can be changed on its own in the panel.</p>
      <label className="fld"><span>Show pixels as</span>
        <select className="select" value={color.view} onChange={(e) => useStore.getState().setColor({ view: e.target.value as any })}>
          {VIEWS.map((v) => <option key={v.v} value={v.v}>{v.label}</option>)}
        </select>
      </label>
      <h3>Checks</h3>
      <Toggle value={color.source} onChange={(v) => useStore.getState().setColor({ source: v })} label="Look for 8-bit / AI-generated images in every frame" />
    </div>
  );
}

// ---------------------------------------------------------------- shell
export function App() {
  useProgress();
  const m = useStore((s) => (s.selected ? s.items[s.selected] : undefined));
  const batchOpen = useStore((s) => s.batchOpen);
  const notes = useStore((s) => s.notes);
  const scanning = useStore((s) => s.scanning);
  const count = useStore((s) => s.order.length);
  const [settings, setSettings] = useState(false);
  const [drag, setDrag] = useState(false);
  const [ver, setVer] = useState('');

  useEffect(() => {
    mw.getSettings().then((s) => s && useStore.setState({ color: { ...useStore.getState().color, ...s } }));
    mw.platform().then((p) => setVer(p.version));
    mw.takePendingOpen().then((p) => addPaths(p));
    const offOpen = mw.onOpenPaths((p) => addPaths(p));
    const offMenu = mw.onMenu(async (cmd) => {
      const st = useStore.getState();
      const cur = st.selected ? st.items[st.selected] : undefined;
      if (cmd === 'add-folder') addPaths(await mw.openFolder('Choose folders of EXRs'));
      else if (cmd === 'add-files') addPaths(await mw.openFiles());
      else if (cmd === 'check-all') checkEverything();
      else if (cmd === 'reports') st.set({ batchOpen: true });
      else if (cmd === 'export-pdf' && cur) { const { exportExrReport } = await import('./exr/report'); exportExrReport(cur, cur.entry.seq ? st.frame : null); }
      else if (cmd === 'clear' && !batch.running) useStore.setState({ items: {}, order: [], selected: null, frame: null });
      else if (cmd === 'overlay') st.set({ overlay: { ...st.overlay, on: !st.overlay.on } });
      else if (cmd === 'next-clip' || cmd === 'prev-clip') step(cmd === 'next-clip' ? 1 : -1);
    });
    const step = (d: number) => {
      const st = useStore.getState();
      const i = st.order.indexOf(st.selected || '');
      const n = st.order[Math.max(0, Math.min(st.order.length - 1, i + d))];
      if (n) st.select(n);
    };
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      const st = useStore.getState();
      const cur = st.selected ? st.items[st.selected] : undefined;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); }
      else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && cur?.entry.seq) {
        e.preventDefault();
        const s = cur.entry.seq, f = st.frame ?? s.first;
        seekTo(cur, Math.max(s.first, Math.min(s.last, f + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 10 : 1))));
      } else if (e.key === 'Home' && cur?.entry.seq) seekTo(cur, cur.entry.seq.first);
      else if (e.key === 'End' && cur?.entry.seq) seekTo(cur, cur.entry.seq.last);
      else if (e.key.toLowerCase() === 'p' && !e.metaKey) st.set({ overlay: { ...st.overlay, on: !st.overlay.on } });
    };
    window.addEventListener('keydown', key);
    return () => { offOpen(); offMenu(); window.removeEventListener('keydown', key); };
  }, []);
  useEffect(() => { mw.setTitle(m ? `${m.name} — EXRcheck` : 'EXRcheck'); }, [m?.id]);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDrag(false);
    addPaths(Array.from(e.dataTransfer.files).map((f) => mw.pathForFile(f)).filter(Boolean));
  };
  const running = batch.running;
  return (
    <div className="app mac" onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => { if (!e.relatedTarget) setDrag(false); }} onDrop={onDrop}>
      <header className="topbar">
        <div className="brand"><img className="brand-icon" src="./icon.png" alt="" /><span className="brand-name">EXRcheck</span></div>
        <div className="tb-actions">
          <button className="btn ghost sm" disabled={scanning} onClick={async () => addPaths(await mw.openFolder('Choose folders of EXRs'))}><Icon name="folder" size={13} /> Add folder</button>
          <button className="btn ghost sm" disabled={scanning} onClick={async () => addPaths(await mw.openFiles())}><Icon name="plus" size={13} /> Add files</button>
        </div>
        <div className="doc-name">{scanning ? 'Looking for EXRs…' : running ? batch.message : count ? `${count} clip${count === 1 ? '' : 's'}` : ''}</div>
        <div className="tb-actions">
          {running ? <button className="btn ghost sm" onClick={stopBatch}><Icon name="close" size={12} /> Stop</button>
            : <button className="btn ghost sm" disabled={!count} onClick={checkEverything} title="Decode every frame of every clip in the list (⌘↩)"><Icon name="alert" size={13} /> Check everything</button>}
          <button className="btn primary sm" disabled={!count} onClick={() => useStore.getState().set({ batchOpen: true })} title="PDF per clip + summary PDF / CSV (⌘R)"><Icon name="download" size={13} /> Write reports…</button>
          {m && <button className="btn ghost sm" onClick={async () => { const { exportExrReport } = await import('./exr/report'); exportExrReport(m, m.entry.seq ? useStore.getState().frame : null); }} title="This clip's report as a PDF (⌘E)"><Icon name="download" size={13} /> This clip as PDF</button>}
          <button className={`icon-btn settings-btn ${settings ? 'on' : ''}`} onClick={() => setSettings(!settings)} title="Settings"><Icon name="gear" size={16} /></button>
        </div>
        {settings && <SettingsMenu onClose={() => setSettings(false)} />}
      </header>
      <div className="body">
        <ClipList />
        <Viewer />
        <aside className="panel">{m ? <ExrCheckPanel /> : <div className="panel-empty"><p>Pick a clip on the left to see what’s wrong with it.</p></div>}</aside>
      </div>
      <footer className="statusbar"><span>EXRcheck {ver}</span><span className="sep" /><span>{navigator.hardwareConcurrency || 4} cores · frames are decoded in parallel</span><span className="grow" /><a onClick={() => mw.openExternal('https://github.com/vfxsoup/EXRcheck/blob/main/docs/MANUAL.md')}>Manual</a></footer>
      {batchOpen && <ReportsDialog />}
      {drag && <div className="drop-over"><div>Drop to add EXRs</div></div>}
      <div className="toasts">{notes.map((n) => <div key={n.id} className={`toast ${n.kind}`}>{n.text}</div>)}</div>
    </div>
  );
}

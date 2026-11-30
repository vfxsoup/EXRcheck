// EXR Check panel: is this EXR good? Real float stats, NaN/Inf/negatives, a stops histogram, a gamut plot,
// header colour-space interpretation, sequence checks, and the layers / mattes inside the file.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useStore } from '../store';
import { Icon } from '../ui/Icon';
import { Toggle } from '../ui/controls';
import { inputSpaceOf } from '../color/viewSpec';
import { labelOf } from '../color/view';
import { exrState, onExrState, analyzeFrame, framePath, isExr, fmtBytes, getSeqCheck, runQuick, runFull, stopCheck, frameRanges, negLevel, type FrameRow, type IssueKind, type Level } from './client';
import type { Analysis } from './analyze';
import { fmt, LV_COL, verdictChips, attentionItems, drawHistogram, drawGamut, drawStrip, drawHeat, type Heat } from './shared';
import type { LayerInfo } from './exr';
import type { MediaItem, ColorSpace } from '../types';

let ver = 0;
onExrState(() => { ver++; });
const useExr = () => useSyncExternalStore(onExrState, () => ver);

const KIND: Record<string, { label: string; color: string }> = {
  beauty: { label: 'colour', color: '#ffd27a' }, color: { label: 'colour AOV', color: '#ffb36b' }, matte: { label: 'matte', color: '#9fe8a8' },
  depth: { label: 'depth', color: '#7fc4ff' }, vector: { label: 'vector', color: '#c7a6ff' }, crypto: { label: 'cryptomatte', color: '#ff8fd8' }, data: { label: 'data', color: '#aab' },
};

/** Everything about the open clip: frame strip, what to fix, and the analysis of the frame on screen. */
export function ExrCheckPanel() {
  useExr();
  const items = useStore((s) => s.items);
  const selected = useStore((s) => s.selected);
  const frame = useStore((s) => s.frame);
  const color = useStore((s) => s.color);
  const m = selected ? items[selected] : undefined;
  const fn = m && m.entry.seq ? (frame ?? m.entry.seq.first) : null;
  const space = m ? (inputSpaceOf(m, color) as ColorSpace) : 'acescg';
  const path = m ? framePath(m, fn) : '';

  // analyse the frame on screen (debounced while scrubbing)
  useEffect(() => {
    if (!m) return;
    if (exrState.analysis?.path === path && exrState.analysis.mediaId === m.id && (exrState.analysis as any).space === space) return;
    const t = setTimeout(() => analyzeFrame(m, fn, space as any), 140);
    return () => clearTimeout(t);
  }, [m?.id, path, space]);

  if (!m) return null;
  const a = exrState.analysis && exrState.analysis.mediaId === m.id ? exrState.analysis : null;
  return (
    <div className="exr-check">
      {m.entry.seq && <FrameStrip m={m} current={fn} />}
      {exrState.error && !a && <div className="xc-note bad">Couldn’t read frame {fn ?? ''}: {exrState.error}</div>}
      <Attention a={a} m={m} space={space} fn={fn} />
      {a && <div className="insp-sec">This frame{fn != null ? ` (${fn})` : ''}{exrState.busy && <span className="xc-busy"> analysing…</span>}</div>}
      {a && <Verdict a={a} m={m} space={space} />}
      {a && <FileInfo a={a} m={m} />}
      {a && <ColourSpace a={a} m={m} space={space} />}
      {a && <Pixels a={a} />}
      {a && <Histogram a={a} />}
      {a && <Gamut a={a} space={space} />}
      {a && <Layers a={a} />}
    </div>
  );
}

function Verdict({ a, m, space }: { a: Analysis; m: MediaItem; space: ColorSpace }) {
  const chips = verdictChips(a, space);
  return <div className="xc-verdict">{chips.map(([t, l, tip]) => <span key={t} className={`xc-chip ${l}`} title={tip}>{l === 'ok' ? '✓' : l === 'warn' ? '!' : '✗'} {t}</span>)}<span className="xc-ms">{m.info?.width}×{m.info?.height} · {a.ms} ms</span></div>;
}

function Row({ k, v, tone }: { k: string; v: React.ReactNode; tone?: 'warn' | 'bad' }) {
  return <div className={`xc-row ${tone || ''}`}><span>{k}</span><b>{v}</b></div>;
}

function FileInfo({ a, m }: { a: Analysis; m: MediaItem }) {
  return (
    <>
      <div className="insp-sec">File</div>
      <Row k="Compression" v={`${a.header.compression}${/dwa|b44|pxr24/.test(a.header.compression) ? ' (lossy)' : ' (lossless)'}`} tone={/dwa|b44/.test(a.header.compression) && a.layers.some((l) => l.kind === 'crypto') ? 'bad' : undefined} />
      {/dwa|b44/.test(a.header.compression) && a.layers.some((l) => l.kind === 'crypto') && <div className="xc-note bad">Lossy compression on a file with cryptomattes: object IDs can be damaged. Ask for ZIP/PIZ.</div>}
      <Row k="Pixel types" v={a.header.pixelTypes} />
      <Row k="Data window" v={a.header.dataWindow} tone={a.header.windowsDiffer ? 'warn' : undefined} />
      <Row k="Display window" v={a.header.displayWindow} />
      <Row k="Layers" v={`${a.layers.length} (${a.stats.length} channels)`} />
      {a.header.tiled && <Row k="Storage" v="tiled" />}
      {m.info?.size ? <Row k="Frame size" v={fmtBytes(m.info.size)} /> : null}
    </>
  );
}

const SPACE_OPTS: ColorSpace[] = ['acescg', 'aces2065', 'lin709', 'acescct', 'logc3'];
function ColourSpace({ a, m, space }: { a: Analysis; m: MediaItem; space: ColorSpace }) {
  const prim = a.header.primaries;
  const setClip = (s: ColorSpace | 'auto') => useStore.getState().update(m.id, { color: { ...(m.color || {}), space: s } });
  const mismatch = prim?.space && prim.space !== space && !(prim.space === 'acescg' && (space === 'acescct' || space === 'acescc'));
  return (
    <>
      <div className="insp-sec">Colour space</div>
      <Row k="Header primaries" v={prim ? prim.name : 'not stated (no chromaticities)'} tone={prim ? undefined : 'warn'} />
      <Row k="Viewed as" v={<>{labelOf(space as any)} <select className="select small xc-sel" value={m.color?.space || 'auto'} onChange={(e) => setClip(e.target.value as any)}><option value="auto">auto</option>{SPACE_OPTS.map((s) => <option key={s} value={s}>{labelOf(s as any)}</option>)}</select></>} tone={mismatch ? 'bad' : undefined} />
      {mismatch && prim?.space && (
        <div className="xc-note bad">The header says {prim.name}, but this clip is treated as {labelOf(space as any)}. Colours will be wrong.
          <div className="xc-actions">
            <button className="btn primary sm" onClick={() => setClip(prim.space as ColorSpace)}>Treat this clip as {labelOf(prim.space)}</button>
            <button className="btn ghost sm" onClick={() => useStore.getState().setColor({ exrSpace: prim.space as ColorSpace })}>…make it the default</button>
          </div>
        </div>
      )}
      {a.header.hints.map((h) => <Row key={h.key} k={h.key} v={h.value} />)}
      <div className={`xc-note ${a.guess.kind === 'linear' ? '' : a.guess.kind === 'linear-clipped' ? 'warn' : 'bad'}`}>{a.guess.text}</div>
    </>
  );
}

function Pixels({ a }: { a: Analysis }) {
  const [all, setAll] = useState(false);
  const main = new Set(Object.values(a.beauty).filter(Boolean));
  const rows = all ? a.stats : a.stats.filter((s) => main.has(s.name));
  return (
    <>
      <div className="insp-sec">Pixel values (this frame, full float)</div>
      <table className="xc-table">
        <thead><tr><th>ch</th><th>min</th><th>max</th><th>mean</th><th>&gt;1</th><th>neg</th><th>NaN</th><th>Inf</th></tr></thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.name}>
              <td title={s.type}>{s.name}<i>{s.type[0]}</i></td><td>{fmt(s.min)}</td><td>{fmt(s.max)}</td><td>{fmt(s.mean)}</td>
              <td>{s.over1 ? s.over1.toLocaleString() : '–'}</td>
              <td className={s.neg ? 'warn' : ''}>{s.neg ? s.neg.toLocaleString() : '–'}</td>
              <td className={s.nan ? 'bad' : ''}>{s.nan || '–'}</td><td className={s.inf ? 'bad' : ''}>{s.inf || '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {a.stats.length > rows.length || all ? <button className="mini" onClick={() => setAll(!all)}>{all ? 'Main channels only' : `All ${a.stats.length} channels`}</button> : null}
      {a.alpha && <Row k="Alpha range" v={`${fmt(a.alpha.min)} – ${fmt(a.alpha.max)}`} tone={a.alpha.min < 0 || a.alpha.max > 1.0001 ? 'warn' : undefined} />}
    </>
  );
}

function Histogram({ a }: { a: Analysis }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (c) drawHistogram(c, a, c.clientWidth);
  }, [a]);
  return (
    <>
      <div className="insp-sec">Exposure histogram (stops from 18% grey)</div>
      <canvas ref={ref} className="xc-hist" />
      <div className="xc-small">Luminance (grey) and R / G / B, log scale. Orange line = 1.0. {a.hist.zero ? `${a.hist.zero.toLocaleString()} px at zero · ` : ''}{a.hist.neg ? `${a.hist.neg.toLocaleString()} px below zero · ` : ''}{a.hist.bad ? `${a.hist.bad.toLocaleString()} NaN/Inf` : ''}</div>
    </>
  );
}

function Gamut({ a, space }: { a: Analysis; space: ColorSpace }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const size = Math.min(c.clientWidth, 300);
    drawGamut(c, a, size);
    c.style.height = `${size}px`;
  }, [a]);
  const pct = (n: number) => (a.gamut.total ? `${((n / a.gamut.total) * 100).toFixed(n && n / a.gamut.total < 0.001 ? 3 : 1)}%` : '–');
  return (
    <>
      <div className="insp-sec">Gamut (CIE xy, read as {labelOf(space as any)})</div>
      <canvas ref={ref} className="xc-gamut" />
      <div className="xc-gamut-stats">
        <span>outside Rec.709 <b>{pct(a.gamut.outside.rec709)}</b></span>
        <span>outside P3 <b>{pct(a.gamut.outside.p3)}</b></span>
        <span className={a.gamut.outside.ap1 ? 'warn' : ''}>outside AP1 <b>{pct(a.gamut.outside.ap1)}</b></span>
      </div>
      <div className="xc-small">Yellow = this frame’s colours. Points outside AP1 (orange) are usually camera noise in the blacks or a wrong colour-space guess; lots of them, or a cloud hugging a different triangle, means the clip is probably in another space.</div>
    </>
  );
}

export function OverlayToggles() {
  const q = useStore((s) => s.overlay);
  const set = (p: Partial<typeof q>) => useStore.getState().set({ overlay: { ...q, ...p } });
  return (
    <div className="ov-toggles">
      <Toggle value={q.on} onChange={(v) => set({ on: v })} label="Highlight problems (P)" />
      {q.on && <>
        <Toggle value={q.nan} onChange={(v) => set({ nan: v })} label="NaN / Inf" />
        <Toggle value={q.neg} onChange={(v) => set({ neg: v })} label="Negative" />
        <Toggle value={q.over1} onChange={(v) => set({ over1: v })} label="Over 1.0" />
      </>}
    </div>
  );
}

// ---------------------------------------------------------------- layers & mattes
function Layers({ a }: { a: Analysis }) {
  const [filter, setFilter] = useState('');
  const crypto = a.layers.filter((l) => l.kind === 'crypto' && l.crypto);
  const cryptoGroups = [...new Map(crypto.map((l) => [l.crypto!.name, l])).values()];
  return (
    <>
      <div className="insp-sec">Layers &amp; mattes ({a.layers.length})</div>
      <div className="xc-layers">
        {a.layers.filter((l) => l.kind !== 'crypto' || l.crypto?.rank === 0 || !l.crypto).map((l) => (
          <div key={l.name} className="xc-layer">
            <span className="kind" style={{ ['--k' as any]: KIND[l.kind].color }}>{KIND[l.kind].label}</span>
            <span className="nm" title={l.channels.join(', ')}>{l.crypto ? l.crypto.name : l.name}<i>{l.crypto ? 'ID + coverage' : l.channels.map((c) => c.split('.').pop()).join('')}</i></span>
          </div>
        ))}
      </div>
      {cryptoGroups.map((l) => {
        const names = Object.keys(l.crypto!.manifest || {}).filter((n) => !filter || n.toLowerCase().includes(filter.toLowerCase()));
        return (
          <div key={l.crypto!.name} className="xc-crypto">
            <div className="xc-crypto-head"><b>{l.crypto!.name}</b> · {Object.keys(l.crypto!.manifest || {}).length} objects in the manifest</div>
            {Object.keys(l.crypto!.manifest || {}).length > 8 && <input className="txt xc-filter" placeholder="Filter objects…" value={filter} onChange={(e) => setFilter(e.target.value)} />}
            <div className="xc-objs">{names.slice(0, 300).map((n) => <span key={n} className="obj">{n}</span>)}{!names.length && <div className="xc-small">No manifest in the header: object names unknown.</div>}</div>
            {names.length > 0 && <button className="mini" onClick={() => { navigator.clipboard.writeText(names.join(', ')); useStore.getState().notify('Copied object names (paste into a Nuke Cryptomatte matteList)', 'ok'); }}>Copy names</button>}
          </div>
        );
      })}
    </>
  );
}

export const seekTo = (m: MediaItem, n: number) => { if (m.entry.seq) useStore.getState().set({ frame: n }); };

// ---------------------------------------------------------------- frame strip (a timeline of the sequence, coloured by health)
function FrameStrip({ m, current }: { m: MediaItem; current: number | null }) {
  useExr();
  const c = getSeqCheck(m.id);
  const ref = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<FrameRow | null>(null);
  const seq = m.entry.seq!;
  const rows = c?.rows || [];
  // the quick check is cheap: run it as soon as a sequence is opened here
  useEffect(() => { if (!getSeqCheck(m.id)?.mode) runQuick(m); }, [m.id]);
  useEffect(() => {
    const cv = ref.current;
    if (cv) drawStrip(cv, rows, seq.first, seq.last, current, cv.clientWidth);
  }, [rows, current, seq.first, seq.last]);
  const frameAt = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const n = seq.last - seq.first + 1;
    return seq.first + Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n)));
  };
  const issues = rows.filter((r) => r.level === 'bad' || r.level === 'warn');
  const jump = (d: number) => {
    if (!issues.length) return;
    const cur = current ?? seq.first;
    const next = d > 0 ? issues.find((r) => r.n > cur) || issues[0] : [...issues].reverse().find((r) => r.n < cur) || issues[issues.length - 1];
    seekTo(m, next.n);
  };
  const checked = rows.filter((r) => r.checked).length;
  const shown = hover || rows.find((r) => r.n === current) || null;
  return (
    <div className="xc-strip">
      <div className="xc-strip-head">
        <b>Frames {seq.first}–{seq.last}</b>
        <span className="muted">{c?.mode === 'full' ? `all frames decoded${(c as any).ms ? ` in ${((c as any).ms / 1000).toFixed(1)} s (${(c as any).lanes} at a time)` : ''}` : c?.mode === 'quick' ? `headers checked · ${checked} frames looked at` : 'not checked yet'}</span>
        <span className="grow" />
        <button className="mini" title="Previous frame with a problem" disabled={!issues.length} onClick={() => jump(-1)}>◀ issue</button>
        <button className="mini" title="Next frame with a problem" disabled={!issues.length} onClick={() => jump(1)}>issue ▶</button>
        {c?.running && c.cancel ? <button className="mini" onClick={() => stopCheck(m)}>Stop</button>
          : <button className="btn primary sm" disabled={!!c?.running} onClick={() => runFull(m, undefined, { source: useStore.getState().color.source })} title="Decode every frame: NaN / Inf, negatives, black, held and broken frames">{c?.mode === 'full' ? 'Re-check all frames' : 'Check all frames'}</button>}
      </div>
      <canvas ref={ref} className="xc-strip-cv"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seekTo(m, frameAt(e)); }}
        onPointerMove={(e) => { const n = frameAt(e); setHover(rows.find((r) => r.n === n) || null); if (e.buttons & 1) seekTo(m, n); }}
        onPointerLeave={() => setHover(null)} />
      {c?.running && c.total > 0 && <div className="xc-job"><span>Decoding {c.done}/{c.total}</span><div className="bar"><i style={{ width: `${(c.done / c.total) * 100}%` }} /></div></div>}
      <div className="xc-strip-info">
        {shown ? <><b className={shown.level}>{shown.n}</b> {shown.issues.length ? shown.issues.map((q) => q.text).join(' · ') : shown.checked ? 'no problems found' : 'not checked yet — click it to analyse, or Check all frames'}</> : <span className="muted">Click or drag along the strip to look at any frame.</span>}
      </div>
      <div className="xc-legend">
        <span><i style={{ background: LV_COL.bad }} />must fix</span><span><i style={{ background: LV_COL.warn }} />check</span><span><i style={{ background: LV_COL.info }} />FYI</span><span><i style={{ background: LV_COL.ok }} />clean</span><span><i style={{ background: LV_COL.unchecked }} />not checked</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- what needs attention
function Attention({ a, m, space, fn }: { a: (Analysis & { frame: number | null }) | null; m: MediaItem; space: ColorSpace; fn: number | null }) {
  useExr();
  const c = getSeqCheck(m.id);
  const items = attentionItems(a, !!m.entry.seq, space, c?.rows || [], c?.source);
  const fixSpace = (sp: ColorSpace) => useStore.getState().update(m.id, { color: { ...(m.color || {}), space: sp } });
  const groups: [Level, string, string][] = [['bad', 'Must fix', 'bad'], ['warn', 'Check', 'warn'], ['info', 'FYI — usually fine', 'info']];
  const nBad = items.filter((i) => i.level === 'bad').length, nWarn = items.filter((i) => i.level === 'warn').length;
  return (
    <div className="xc-attn">
      <div className={`xc-attn-head ${nBad ? 'bad' : nWarn ? 'warn' : 'ok'}`}>
        {nBad ? `✗ ${nBad} thing${nBad > 1 ? 's' : ''} to fix` : nWarn ? `! ${nWarn} thing${nWarn > 1 ? 's' : ''} to check` : c?.mode === 'full' || !m.entry.seq ? '✓ Nothing to fix' : '✓ Nothing to fix so far'}
        {m.entry.seq && c?.mode !== 'full' && <span className="muted"> · press “Check all frames” to decode the whole sequence</span>}
      </div>
      {groups.map(([lv, label]) => {
        const list = items.filter((i) => i.level === lv);
        if (!list.length) return null;
        return (
          <details key={lv} className={`xc-group ${lv}`} open={lv !== 'info'}>
            <summary>{label} ({list.length})</summary>
            {list.map((it) => (
              <div key={it.key} className={`xc-item ${lv}`}>
                <div className="t"><b>{it.title}</b>{it.frames && <span className="n">{it.frames.length} frame{it.frames.length > 1 ? 's' : ''}</span>}{it.fixSpace && <button className="btn primary sm" onClick={() => fixSpace(it.fixSpace!)}>Use {labelOf(it.fixSpace as any)}</button>}</div>
                <div className="w">{it.what}</div>
                {it.heat && <HeatThumb m={m} heat={it.heat} />}
                {it.fix && <div className="w xc-fix"><b>Fix:</b> {it.fix}</div>}
                {it.frames && m.entry.seq && (
                  <div className="f">
                    {it.frames.slice(0, 24).map((n) => <button key={n} className={`fr ${fn === n ? 'on' : ''}`} onClick={() => seekTo(m, n)}>{n}</button>)}
                    {it.frames.length > 24 && <span className="muted">…{frameRanges(it.frames.slice(24))}</span>}
                    {(it.key.startsWith('nan') || it.key.startsWith('inf') || it.key.startsWith('neg')) && <button className="mini" onClick={() => { const st = useStore.getState(); st.set({ overlay: { ...st.overlay, on: true } }); seekTo(m, it.frames![0]); }}>Show in viewer</button>}
                  </div>
                )}
              </div>
            ))}
          </details>
        );
      })}
    </div>
  );
}

/** The card's thumbnail with the tiles that look 8-bit painted over it. */
function HeatThumb({ m, heat }: { m: MediaItem; heat: Heat }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = Array.from(heat.map).join('');
  useEffect(() => {
    let alive = true;
    const draw = (im: HTMLImageElement | null) => { if (alive && ref.current) drawHeat(ref.current, im, heat, ref.current.parentElement?.clientWidth ? Math.min(360, ref.current.parentElement.clientWidth) : 320); };
    if (m.thumb) { const im = new Image(); im.onload = () => draw(im); im.onerror = () => draw(null); im.src = m.thumb; } else draw(null);
    return () => { alive = false; };
  }, [m.thumb, key]);
  return <canvas ref={ref} className="xc-heat" title="Red = strong signs of an 8-bit source, amber = weak" />;
}

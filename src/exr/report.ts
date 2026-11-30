// EXR Check PDF reports, built from the check data with the panel's own styles, so a single-shot export
// and a batch run look the same: middle-frame thumbnail, frame strip, what to fix, the analysed frame's
// values / histogram / gamut / layers, and every frame.
import { mw } from '../api';
import { useStore } from '../store';
import { labelOf, describe } from '../color/view';
import { inputSpaceOf } from '../color/viewSpec';
import { getSeqCheck, exrState, analyzeOnly, framePath, middleFrame, frameRanges, type FrameRow, type SeqSource } from './client';
import { fmt, LV_COL, verdictChips, attentionItems, drawHistogram, drawGamut, drawStrip, drawHeat, type Heat } from './shared';
import { renderThumb } from './thumb';
import type { Analysis } from './analyze';
import type { MediaItem, ColorSpace } from '../types';

const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const KIND: Record<string, { label: string; color: string }> = {
  beauty: { label: 'colour', color: '#ffd27a' }, color: { label: 'colour AOV', color: '#ffb36b' }, matte: { label: 'matte', color: '#9fe8a8' },
  depth: { label: 'depth', color: '#7fc4ff' }, vector: { label: 'vector', color: '#c7a6ff' }, crypto: { label: 'cryptomatte', color: '#ff8fd8' }, data: { label: 'data', color: '#aab' },
};

export interface ReportInput {
  m: MediaItem;
  frame: number | null; // the analysed frame
  a: Analysis | null;
  rows: FrameRow[];
  mode: 'quick' | 'full' | null;
  space: ColorSpace;
  colorDesc: string;
  thumb: string | null;
  thumbFrame: number | null;
  ms?: number;
  /** 8-bit / AI source signs over the sequence, and the thumbnail with those tiles marked. */
  source?: SeqSource | null;
  heatThumb?: string | null;
}

export interface SummaryIssue { level: 'bad' | 'warn'; title: string; frames: string; what: string; fix: string }
export interface ShotSummary { name: string; path: string; frames: string; file: string; count: number; length: string; issues: SummaryIssue[]; status: 'bad' | 'warn' | 'ok'; fix: number[]; check: number[]; problems: string[]; header: string; layers: number; compression: string; report: string; thumb: string | null; ms?: number }

function canvasUrl(draw: (c: HTMLCanvasElement) => void) {
  const c = document.createElement('canvas');
  draw(c);
  return c.toDataURL('image/png');
}

export function summarize(d: ReportInput, reportName = ''): ShotSummary {
  const items = attentionItems(d.a, !!d.m.entry.seq, d.space, d.rows, d.source);
  const seq = d.m.entry.seq;
  const fix = d.rows.filter((r) => r.level === 'bad').map((r) => r.n), check = d.rows.filter((r) => r.level === 'warn').map((r) => r.n);
  const bad = items.filter((i) => i.level === 'bad'), warn = items.filter((i) => i.level === 'warn');
  const count = seq ? seq.count : 1;
  const fps = d.m.info?.fps || 24;
  const span = seq ? seq.last - seq.first + 1 : 1;
  const secs = span / fps;
  const length = seq ? `${span} frame${span === 1 ? '' : 's'} · ${secs >= 60 ? `${Math.floor(secs / 60)}m ${Math.round(secs % 60)}s` : `${secs.toFixed(1)}s`} @ ${fps} fps` : 'single frame';
  return {
    name: d.m.name, path: seq ? seq.pattern : d.m.path, file: (seq ? seq.hashPattern || seq.pattern : d.m.path).split('/').pop() || d.m.name, count, length,
    issues: [...bad, ...warn].map((i) => ({ level: i.level as 'bad' | 'warn', title: i.title, frames: i.frames && seq ? frameRanges(i.frames) : '', what: i.what, fix: i.fix || '' })),
    frames: seq ? `${seq.first}–${seq.last}${seq.missing.length ? ` (${seq.missing.length} missing)` : ''}` : 'single file',
    status: bad.length ? 'bad' : warn.length ? 'warn' : 'ok', fix, check,
    problems: [...bad, ...warn].map((i) => `${i.title}${i.frames ? ` (${frameRanges(i.frames)})` : ''}`),
    header: d.a?.header.primaries?.name || 'not stated', layers: d.a?.layers.length || 0, compression: d.a?.header.compression || '',
    report: reportName, thumb: d.thumb, ms: d.ms,
  };
}

/** One shot's report body (HTML using the EXR Check panel's classes). */
export function reportBody(d: ReportInput): string {
  const { m, a, rows } = d;
  const seq = m.entry.seq;
  const items = attentionItems(a, !!seq, d.space, rows, d.source);
  const nBad = items.filter((i) => i.level === 'bad').length, nWarn = items.filter((i) => i.level === 'warn').length;
  const fix = rows.filter((r) => r.level === 'bad'), chk = rows.filter((r) => r.level === 'warn');
  const out: string[] = [];
  out.push(`<section class="rep-shot">
    <div class="rep-brand"><span class="rep-logo">E</span> EXRcheck</div>
    <h1>${esc(m.name)}</h1>
    ${d.thumb ? `<figure class="rep-frame"><img src="${d.thumb}"/><figcaption>${d.thumbFrame != null ? `Middle frame ${d.thumbFrame}` : 'Frame'} · ${esc(d.colorDesc)}</figcaption></figure>` : ''}
    <div class="rep-meta">
      <div><span>Path</span><b>${esc(seq ? seq.pattern : m.path)}</b></div>
      <div><span>Frames</span><b>${seq ? `${seq.first}–${seq.last} (${seq.count} present${seq.missing.length ? `, ${seq.missing.length} missing` : ''})` : 'single file'}${a ? ` · ${a.width}×${a.height}` : ''}</b></div>
      <div><span>Checked</span><b>${d.mode === 'full' ? `every frame decoded${d.ms ? ` (${(d.ms / 1000).toFixed(1)} s)` : ''}` : d.mode === 'quick' ? 'headers and file sizes (frames not all decoded)' : 'one frame only'}</b></div>
      <div><span>Report</span><b>${new Date().toLocaleString()}</b></div>
      ${seq ? `<div><span>Summary</span><b class="${fix.length ? 'bad' : chk.length ? 'warn' : 'ok'}">${fix.length ? `${fix.length} frame${fix.length > 1 ? 's' : ''} to fix (${frameRanges(fix.map((r) => r.n))})` : 'no frames to fix'}${chk.length ? ` · ${chk.length} to check (${frameRanges(chk.map((r) => r.n))})` : ''}</b></div>` : ''}
    </div>
  </section>`);
  if (seq && rows.length) {
    const strip = canvasUrl((c) => drawStrip(c, rows, seq.first, seq.last, null, 1000, 2));
    out.push(`<div class="xc-strip"><div class="xc-strip-head"><b>Frames ${seq.first}–${seq.last}</b><span class="muted">${d.mode === 'full' ? 'all frames decoded' : d.mode === 'quick' ? 'headers checked' : 'not checked'}</span></div><img class="rep-img" src="${strip}"/>
      <div class="xc-legend">${[['bad', 'must fix'], ['warn', 'check'], ['info', 'FYI'], ['ok', 'clean'], ['unchecked', 'not checked']].map(([k, l]) => `<span><i style="background:${LV_COL[k]}"></i>${l}</span>`).join('')}</div></div>`);
  }
  out.push(`<div class="xc-attn"><div class="xc-attn-head ${nBad ? 'bad' : nWarn ? 'warn' : 'ok'}">${nBad ? `✗ ${nBad} thing${nBad > 1 ? 's' : ''} to fix` : nWarn ? `! ${nWarn} thing${nWarn > 1 ? 's' : ''} to check` : '✓ Nothing to fix'}</div>`);
  for (const [lv, label] of [['bad', 'Must fix'], ['warn', 'Check'], ['info', 'FYI — usually fine']] as const) {
    const list = items.filter((i) => i.level === lv);
    if (!list.length) continue;
    out.push(`<div class="xc-group ${lv}"><div class="rep-summary">${label} (${list.length})</div>`);
    for (const it of list) out.push(`<div class="xc-item ${lv}"><div class="t"><b>${esc(it.title)}</b>${it.frames ? `<span class="n">${it.frames.length} frame${it.frames.length > 1 ? 's' : ''}</span>` : ''}</div><div class="w">${esc(it.what)}</div>${it.heat && d.heatThumb ? `<img class="rep-heat" src="${d.heatThumb}"/>` : ''}${it.fix ? `<div class="w rep-fix"><b>Fix:</b> ${esc(it.fix)}</div>` : ''}${it.frames && seq ? `<div class="f">${it.frames.slice(0, 40).map((n) => `<span class="fr">${n}</span>`).join('')}${it.frames.length > 40 ? `<span class="muted">…${esc(frameRanges(it.frames.slice(40)))}</span>` : ''}</div>` : ''}</div>`);
    out.push('</div>');
  }
  out.push('</div>');
  if (a) {
    out.push(`<div class="insp-sec">Analysed frame${d.frame != null ? ` (${d.frame})` : ''}</div>`);
    out.push(`<div class="xc-verdict">${verdictChips(a, d.space).map(([t, l]) => `<span class="xc-chip ${l}">${l === 'ok' ? '✓' : l === 'warn' ? '!' : '✗'} ${esc(t)}</span>`).join('')}</div>`);
    const row = (k: string, v: string, tone = '') => `<div class="xc-row ${tone}"><span>${esc(k)}</span><b>${esc(v)}</b></div>`;
    out.push('<div class="rep-block"><div class="insp-sec">File</div>');
    out.push(row('Compression', `${a.header.compression}${/dwa|b44|pxr24/.test(a.header.compression) ? ' (lossy)' : ' (lossless)'}`));
    out.push(row('Pixel types', a.header.pixelTypes));
    out.push(row('Data window', a.header.dataWindow, a.header.windowsDiffer ? 'warn' : ''));
    out.push(row('Display window', a.header.displayWindow));
    out.push(row('Layers', `${a.layers.length} (${a.stats.length} channels)`));
    out.push('</div><div class="rep-block"><div class="insp-sec">Colour space</div>');
    out.push(row('Header primaries', a.header.primaries ? a.header.primaries.name : 'not stated (no chromaticities)', a.header.primaries ? '' : 'warn'));
    out.push(row('Viewed as', labelOf(d.space as any)));
    for (const h of a.header.hints) out.push(row(h.key, h.value));
    out.push(`<div class="xc-note ${a.guess.kind === 'linear' ? '' : a.guess.kind === 'linear-clipped' ? 'warn' : 'bad'}">${esc(a.guess.text)}</div>`);
    out.push('</div>');
    const main = new Set(Object.values(a.beauty).filter(Boolean));
    out.push('<div class="rep-block"><div class="insp-sec">Pixel values (full float)</div><table class="xc-table"><thead><tr><th>ch</th><th>min</th><th>max</th><th>mean</th><th>&gt;1</th><th>neg</th><th>NaN</th><th>Inf</th></tr></thead><tbody>');
    for (const st of a.stats.filter((x) => main.has(x.name))) out.push(`<tr><td>${esc(st.name)}<i>${st.type[0]}</i></td><td>${fmt(st.min)}</td><td>${fmt(st.max)}</td><td>${fmt(st.mean)}</td><td>${st.over1 ? st.over1.toLocaleString() : '–'}</td><td class="${st.neg ? 'warn' : ''}">${st.neg ? st.neg.toLocaleString() : '–'}</td><td class="${st.nan ? 'bad' : ''}">${st.nan || '–'}</td><td class="${st.inf ? 'bad' : ''}">${st.inf || '–'}</td></tr>`);
    out.push('</tbody></table></div>');
    out.push(`<div class="rep-charts"><div><div class="insp-sec">Exposure histogram (stops from 18% grey)</div><img class="rep-img" src="${canvasUrl((c) => drawHistogram(c, a, 640, 2))}"/><div class="xc-small">Luminance (grey) and R / G / B, log scale. Orange line = 1.0.</div></div>`);
    const pct = (n: number) => (a.gamut.total ? `${((n / a.gamut.total) * 100).toFixed(n && n / a.gamut.total < 0.001 ? 3 : 1)}%` : '–');
    out.push(`<div><div class="insp-sec">Gamut (CIE xy)</div><img class="rep-img rep-gamut" src="${canvasUrl((c) => drawGamut(c, a, 300, 2))}"/><div class="xc-gamut-stats"><span>outside Rec.709 <b>${pct(a.gamut.outside.rec709)}</b></span><span>P3 <b>${pct(a.gamut.outside.p3)}</b></span><span class="${a.gamut.outside.ap1 ? 'warn' : ''}">AP1 <b>${pct(a.gamut.outside.ap1)}</b></span></div></div></div>`);
    out.push(`<div class="rep-block"><div class="insp-sec">Layers &amp; mattes (${a.layers.length})</div><div class="xc-layers">${a.layers.filter((l) => l.kind !== 'crypto' || !l.crypto || l.crypto.rank === 0).map((l) => `<div class="xc-layer"><span class="kind" style="--k:${KIND[l.kind].color}">${KIND[l.kind].label}</span><span class="nm">${esc(l.crypto ? l.crypto.name : l.name)}<i>${l.crypto ? `${Object.keys(l.crypto.manifest || {}).length} objects` : esc(l.channels.map((c) => c.split('.').pop()).join(''))}</i></span></div>`).join('')}</div></div>`);
  }
  if (rows.length) {
    out.push(`<div class="insp-sec rep-sec">Every frame</div><table class="xc-table rep-table"><thead><tr><th>frame</th><th>status</th><th>details</th></tr></thead><tbody>${rows.map((r) => `<tr class="${r.level}"><td>${r.n}</td><td>${r.level === 'bad' ? 'FIX' : r.level === 'warn' ? 'CHECK' : r.level === 'info' ? 'fyi' : r.checked ? 'ok' : '—'}</td><td>${esc(r.issues.map((i) => i.text).join(' · ') || (r.checked ? 'no problems found' : 'not checked'))}</td></tr>`).join('')}</tbody></table>`);
  }
  return out.join('\n');
}

function appCss() {
  const out: string[] = [];
  for (const ss of Array.from(document.styleSheets)) { try { for (const r of Array.from(ss.cssRules)) out.push(r.cssText); } catch {} }
  return out.join('\n');
}

/** A complete HTML document (one or more report bodies), ready to print. */
export function reportDoc(bodies: string[], title: string) {
  const css = `${appCss()}
    @page { size: A4; margin: 10mm; }
    html, body { background: #101215 !important; color: #e8e9ec; margin: 0; height: auto !important; min-height: 0 !important; overflow: visible !important; position: static !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { padding: 6px 10px; font-family: -apple-system, BlinkMacSystemFont, 'Inter', sans-serif; font-size: 12px; }
    .rep-page { break-after: page; }
    .rep-page:last-child { break-after: auto; }
    .xc-item, .xc-strip, .xc-verdict, figure, .xc-layer, .rep-table tr, .rep-charts > div, .rep-row { break-inside: avoid; }
    .insp-sec { break-after: avoid; page-break-after: avoid; margin-top: 12px; }
    .rep-block { break-inside: avoid; }
    .rep-brand { font-size: 11px; color: #9aa0a6; display: flex; align-items: center; gap: 6px; }
    .rep-logo { display: inline-grid; place-items: center; width: 18px; height: 18px; border-radius: 5px; background: #3ccfff; color: #021018; font-weight: 800; font-size: 11px; }
    h1 { font-size: 20px; margin: 6px 0 8px; }
    .rep-meta { display: grid; gap: 2px; font-size: 11px; margin-top: 8px; }
    .rep-meta div { display: grid; grid-template-columns: 80px 1fr; gap: 8px; }
    .rep-meta span { color: #8a9099; } .rep-meta b { font-weight: 500; overflow-wrap: anywhere; }
    .rep-meta b.bad { color: #ff8a8a; } .rep-meta b.warn { color: #ffd27a; } .rep-meta b.ok { color: #8fe0a2; }
    .rep-frame { margin: 4px 0 0; } .rep-frame img { width: 100%; max-height: 330px; object-fit: contain; background: #000; border-radius: 8px; display: block; }
    .rep-frame figcaption { font-size: 10px; color: #8a9099; margin-top: 4px; }
    .rep-img { display: block; width: 100%; height: auto; border-radius: 6px; }
    .rep-gamut { width: 260px; margin: 6px auto 0; }
    .rep-charts { display: grid; grid-template-columns: 1.6fr 1fr; gap: 14px; align-items: start; }
    .rep-summary { font-size: 10.5px; text-transform: uppercase; letter-spacing: .08em; font-weight: 700; padding: 4px 2px; }
    .xc-group.bad .rep-summary { color: #ff6b6b; } .xc-group.warn .rep-summary { color: #ffd27a; } .xc-group.info .rep-summary { color: #7fb5d6; }
    .rep-table td:nth-child(3), .rep-table th:nth-child(3) { text-align: left; }
    .rep-table tr.bad td:nth-child(2) { color: #ff6b6b; font-weight: 700; } .rep-table tr.warn td:nth-child(2) { color: #ffd27a; }
    .xc-strip-head .muted { margin-left: 8px; }
    /* summary */
    .sum-table { width: 100%; border-collapse: collapse; font-size: 11px; }
    .sum-table td, .sum-table th { padding: 6px 6px; border-top: 1px solid #23262c; vertical-align: top; text-align: left; }
    .sum-table th { color: #8a9099; font-weight: 500; font-size: 10px; text-transform: uppercase; letter-spacing: .06em; }
    .sum-table img { width: 150px; border-radius: 4px; display: block; background: #000; }
    .sum-table .st { font-weight: 700; } .sum-table .st.bad { color: #ff6b6b; } .sum-table .st.warn { color: #ffd27a; } .sum-table .st.ok { color: #8fe0a2; }
    .sum-table .nm { font-weight: 600; color: #e8e9ec; } .sum-table .p { color: #8a9099; font-size: 10px; overflow-wrap: anywhere; }
    .sum-counts { display: flex; gap: 8px; margin: 8px 0 12px; }
    .sum-table { table-layout: fixed; } .sum-table img { width: 118px; }
    .sum-table td .nm { overflow-wrap: anywhere; }
    .sum-table td.len { overflow-wrap: anywhere; } .sum-table td.len b { font-weight: 600; color: #e8e9ec; }
    .sum-nothumb { width: 118px; height: 64px; border-radius: 4px; background: #000; color: #555; font-size: 9px; display: grid; place-items: center; }
    .sum-issue { margin-bottom: 6px; } .sum-issue:last-child { margin-bottom: 0; }
    .sum-issue .t { font-weight: 600; } .sum-issue.bad .t { color: #ff8a8a; } .sum-issue.warn .t { color: #ffd27a; }
    .sum-issue .fr { font-weight: 400; color: #8a9099; font-size: 10px; }
    .sum-issue .d { color: #b4b8bf; font-size: 10.5px; } .sum-issue .fx { color: #8fe0a2; font-size: 10.5px; }
    .sum-ok { color: #8fe0a2; }
    .rep-fix { color: #8fe0a2; }
    .rep-heat { display: block; width: 360px; max-width: 100%; border-radius: 6px; margin: 6px 0 2px; }`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${css}</style></head><body>${bodies.map((b) => `<div class="rep-page">${b}</div>`).join('')}</body></html>`;
}

/** Summary page for a batch run: one row per shot with thumbnail, file name, length, what's wrong and what to do. */
export function summaryBody(rows: ShotSummary[], roots: string[], ms: number, label?: string) {
  const n = (s: string) => rows.filter((r) => r.status === s).length;
  const order = { bad: 0, warn: 1, ok: 2 } as const;
  const totalFrames = rows.reduce((a, r) => a + (r.count || 0), 0);
  // show folders relative to the checked folder when they're inside it
  const rel = (p: string) => { const dir = p.replace(/\/[^/]*$/, ''); const r = roots.find((x) => dir === x || dir.startsWith(x + '/')); return r ? dir.slice(r.length + 1) || '.' : dir; };
  const issueCell = (r: ShotSummary) => {
    const list = r.issues || [];
    if (!list.length) return r.problems?.length ? r.problems.map(esc).join('<br/>') : '<span class="sum-ok">No problems found</span>';
    return list.map((i) => `<div class="sum-issue ${i.level}"><div class="t">${esc(i.title)}${i.frames ? ` <span class="fr">frames ${esc(i.frames)}</span>` : ''}</div>${i.fix ? `<div class="fx">→ ${esc(i.fix)}</div>` : `<div class="d">${esc(i.what)}</div>`}</div>`).join('');
  };
  return `<div class="rep-brand"><span class="rep-logo">E</span> EXRcheck · summary</div>
    <h1>${rows.length} shot${rows.length === 1 ? '' : 's'} checked</h1>
    <div class="rep-meta"><div><span>Checked</span><b>${label ? `${esc(label)}<br/>` : ''}${roots.map(esc).join('<br/>')}</b></div><div><span>Frames</span><b>${totalFrames.toLocaleString()} in total</b></div><div><span>Report</span><b>${new Date().toLocaleString()} · ${(ms / 1000).toFixed(0)} s</b></div></div>
    ${rows.some((r) => (r.issues || []).some((i) => /8-bit/.test(i.title))) ? '<div class="p" style="margin-top:6px">Thumbnails: red / amber tiles mark where a shot looks like it came from an 8-bit (possibly AI-generated) image.</div>' : ''}
    <div class="sum-counts"><span class="xc-chip bad">✗ ${n('bad')} to fix</span><span class="xc-chip warn">! ${n('warn')} to check</span><span class="xc-chip ok">✓ ${n('ok')} clean</span></div>
    <table class="sum-table"><colgroup><col style="width:128px"/><col style="width:30%"/><col style="width:16%"/><col style="width:8%"/><col/></colgroup><thead><tr><th></th><th>File</th><th>Length</th><th>Status</th><th>Issue and suggested fix</th></tr></thead><tbody>
    ${[...rows].sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name)).map((r) => `<tr class="rep-row"><td>${r.thumb ? `<img src="${r.thumb}"/>` : '<div class="sum-nothumb">no preview</div>'}</td><td><div class="nm">${esc(r.file || r.name)}</div><div class="p">${esc(rel(r.path))}</div></td><td class="len">${(() => { const [n, ...rest] = (r.length || r.frames).split(' · '); return `<b>${esc(n)}</b>${rest.length ? `<div class="p">${esc(rest.join(' · '))}</div>` : ''}`; })()}<div class="p">${esc(r.frames)}</div></td><td class="st ${r.status}">${r.status === 'bad' ? 'FIX' : r.status === 'warn' ? 'CHECK' : 'OK'}</td><td>${issueCell(r)}</td></tr>`).join('')}
    </tbody></table>`;
}

/** Gather everything for one shot's report (analysis of `frame`, thumbnail of the middle frame). */
export async function gatherReport(m: MediaItem, frame: number | null, a: Analysis | null = null): Promise<ReportInput> {
  const color = useStore.getState().color;
  const space = inputSpaceOf(m, color) as ColorSpace;
  const fa = frame ?? middleFrame(m);
  const analysis = a || (await analyzeOnly(framePath(m, fa), space as any).catch(() => null));
  const mid = middleFrame(m);
  const c = getSeqCheck(m.id);
  const thumb = await renderThumb(m, mid);
  const source = c?.source || null;
  const heat: Heat | null = source?.frames.length ? source : analysis?.source?.verdict && (analysis.source.strong || analysis.source.weak) ? analysis.source : null;
  return { m, frame: fa, a: analysis, rows: c?.rows || [], mode: c?.mode || null, space, colorDesc: describe(m, color), thumb, thumbFrame: mid, ms: (c as any)?.ms, source, heatThumb: heat ? await heatUrl(thumb, heat) : null };
}

/** The thumbnail with the 8-bit-source tiles painted over it, as a JPEG data URL. */
export async function heatUrl(thumb: string | null, heat: Heat, w = 720) {
  let im: HTMLImageElement | null = null;
  if (thumb) { im = new Image(); im.src = thumb; await im.decode().catch(() => { im = null; }); }
  const c = document.createElement('canvas');
  drawHeat(c, im, heat, w, 1);
  return c.toDataURL('image/jpeg', 0.85);
}

/** Export the EXR Check of one clip as a PDF (Save dialog unless `outPath`). */
export async function exportExrReport(m: MediaItem, frame: number | null, outPath?: string) {
  const stamp = new Date().toISOString().slice(0, 10);
  const safe = m.name.replace(/\s*\[.*\]$/, '').replace(/[^\w.-]+/g, '_');
  const out = outPath || (await mw.saveDialog({ title: 'Save EXR Check report', defaultPath: `${safe}_EXR_Check_${stamp}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }] }));
  if (!out) return;
  useStore.getState().notify('Writing PDF report…');
  try {
    const a = exrState.analysis && exrState.analysis.mediaId === m.id && exrState.analysis.frame === frame ? exrState.analysis : null;
    const d = await gatherReport(m, frame, a);
    const p = await mw.pdfFromHtml(reportDoc([reportBody(d)], `${m.name} — EXR Check`), out);
    useStore.getState().notify(`Saved ${p.split('/').pop()}`, 'ok');
    if (!outPath) mw.reveal(p);
  } catch (e: any) {
    useStore.getState().notify(`PDF export failed: ${e.message || e}`, 'error');
  }
}

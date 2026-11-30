// Build docs/EXRcheck-Manual.pdf from docs/MANUAL.md:  npx electron tools/make-manual.cjs
// A tiny Markdown subset (headings, paragraphs, lists, tables, code, images, bold / code / links) is enough for the manual.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DOCS = path.join(ROOT, 'docs');
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s) => esc(s)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
  .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

function md(src) {
  const lines = src.split('\n');
  const out = [];
  let i = 0, list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*```/.test(l)) { const inItem = !!list; if (!inItem) close(); const code = []; i++; while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++].trim()); i++; out.push(`<pre>${esc(code.join('\n'))}</pre>`); continue; }
    if (/^\s*$/.test(l)) { close(); i++; continue; }
    if (/^---\s*$/.test(l)) { close(); out.push('<hr/>'); i++; continue; }
    const h = l.match(/^(#{1,3}) (.*)$/);
    if (h) { close(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); i++; continue; }
    const img = l.match(/^!\[([^\]]*)\]\(([^)]+)\)/);
    if (img) { close(); out.push(`<figure><img src="file://${path.join(DOCS, img[2])}"/><figcaption>${esc(img[1])}</figcaption></figure>`); i++; continue; }
    if (/^\|/.test(l)) {
      close();
      const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      out.push(`<table><thead><tr>${cells(rows[0]).map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(2).map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const li = l.match(/^(\s*)([-*]|\d+\.) (.*)$/);
    if (li) {
      const kind = /\d/.test(li[2]) ? 'ol' : 'ul';
      const nested = li[1].length >= 2;
      if (!nested && list !== kind) { close(); out.push(`<${kind}>`); list = kind; }
      let text = li[3];
      i++;
      // continuation lines (indented, not a new item)
      while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*([-*]|\d+\.) /.test(lines[i]) && !/^\s*```/.test(lines[i])) text += ' ' + lines[i++].trim();
      out.push(`<li${nested ? ' class="sub"' : ''}>${inline(text)}</li>`);
      // an indented code block / table inside an item
      continue;
    }
    close();
    const para = [l];
    i++;
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#|\||!\[|```|---|\s*([-*]|\d+\.) )/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  close();
  return out.join('\n');
}

const css = `
  @page { size: A4; margin: 16mm 15mm; }
  body { font: 10.5pt/1.5 -apple-system, 'Helvetica Neue', sans-serif; color: #1c1f24; }
  .cover { height: 250mm; display: flex; flex-direction: column; justify-content: center; align-items: flex-start; break-after: page; }
  .cover img { width: 150px; height: 150px; }
  .cover h1 { font-size: 40pt; margin: 18px 0 4px; border: 0; }
  .cover p { font-size: 13pt; color: #555; max-width: 120mm; }
  h1 { font-size: 22pt; margin: 0 0 8px; }
  h2 { font-size: 15pt; margin: 22px 0 6px; padding-top: 6px; border-top: 2px solid #3ccfff; break-after: avoid; }
  h3 { font-size: 11.5pt; margin: 14px 0 4px; break-after: avoid; }
  hr { display: none; }
  code { font: 9pt 'SF Mono', Menlo, monospace; background: #eef3f6; padding: 1px 4px; border-radius: 3px; }
  pre { font: 9pt 'SF Mono', Menlo, monospace; background: #0f1218; color: #d8f4ff; padding: 10px 12px; border-radius: 6px; white-space: pre-wrap; break-inside: avoid; }
  table { border-collapse: collapse; width: 100%; margin: 6px 0 10px; font-size: 9.5pt; break-inside: avoid; }
  th, td { text-align: left; padding: 5px 7px; border-bottom: 1px solid #dde2e6; vertical-align: top; }
  th { background: #f2f6f8; font-weight: 600; }
  figure { margin: 10px 0 14px; break-inside: avoid; }
  figure img { width: 100%; border-radius: 6px; box-shadow: 0 0 0 1px #d0d5da; }
  figcaption { font-size: 8.5pt; color: #777; margin-top: 4px; }
  li { margin: 2px 0; } li.sub { margin-left: 18px; list-style: circle; }
  a { color: #0a7fb0; text-decoration: none; }
  b { font-weight: 650; }
`;

app.whenReady().then(async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const body = md(fs.readFileSync(path.join(DOCS, 'MANUAL.md'), 'utf8').replace(/^# .*\n/, ''));
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>
    <div class="cover"><img src="file://${path.join(ROOT, 'build', 'icon.png')}"/><h1>EXRcheck</h1><p>Fast quality checks for OpenEXR images and sequences.<br/>Manual · version ${pkg.version}</p></div>
    ${body}</body></html>`;
  const tmp = path.join(require('os').tmpdir(), `exrcheck-manual-${Date.now()}.html`);
  fs.writeFileSync(tmp, html);
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false } });
  await w.loadFile(tmp);
  const pdf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: '<div></div>', footerTemplate: '<div style="font-size:8px;color:#999;width:100%;text-align:center">EXRcheck manual · <span class="pageNumber"></span></div>', margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
  fs.writeFileSync(path.join(DOCS, 'EXRcheck-Manual.pdf'), pdf);
  fs.unlinkSync(tmp);
  console.log('wrote docs/EXRcheck-Manual.pdf');
  app.quit();
});

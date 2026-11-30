// EXRcheck — Electron main process: window, local file protocol, folder scanning, EXR header reads, PDF printing.
// Files are only ever read; the only things written are the reports the user asks for and the settings file.
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu, nativeTheme, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { Readable } = require('stream');
const F = require('./formats.cjs');
const { readExrHeader } = require('./exrheader.cjs');

app.setName('EXRcheck');
// isolated profile for testing / automation
if (process.env.EXRCHECK_USER_DATA) app.setPath('userData', process.env.EXRCHECK_USER_DATA);
protocol.registerSchemesAsPrivileged([
  { scheme: 'exr', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true } },
]);

let win = null;
const USER = () => app.getPath('userData');

// ---------- settings ----------
const settingsFile = () => path.join(USER(), 'settings.json');
const loadSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } };
const saveSettings = (s) => { fs.mkdirSync(USER(), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); return true; };

// ---------- finding EXRs ----------
const isExr = (f) => /\.exr$/i.test(f);
function walk(p, depth, out, limit) {
  if (out.length >= limit) return;
  let st;
  try { st = fs.statSync(p); } catch { return; }
  if (st.isDirectory()) {
    if (depth < 0) return;
    let names = [];
    try { names = fs.readdirSync(p); } catch { return; }
    for (const n of names.sort()) {
      if (n.startsWith('.') || /^_EXR_Check_/.test(n)) continue; // skip our own report folders
      walk(path.join(p, n), depth - 1, out, limit);
    }
  } else if (isExr(p)) out.push(p);
}
/** Every EXR sequence (3+ numbered frames) and single EXR under `paths`. */
function scanPaths(paths, opts = {}) {
  const files = [];
  for (const p of paths) walk(p, opts.depth ?? 12, files, opts.limit ?? 500000);
  const { singles, sequences } = F.detectSequences(files);
  const entries = singles.map((f) => ({ kind: 'image', path: f, name: path.basename(f), ext: 'exr' }));
  for (const e of [...entries, ...sequences]) {
    const file = e.kind === 'sequence' ? e.seq.firstFile : e.path;
    try { const st = fs.statSync(file); e.size = st.size; e.mtime = st.mtimeMs; } catch {}
    e.dir = path.dirname(file);
  }
  return [...entries, ...sequences].sort((a, b) => a.path.localeCompare(b.path));
}

// ---------- local file protocol (the EXR worker fetches frames through it) ----------
function serveFile(request) {
  const u = new URL(request.url);
  const file = decodeURIComponent(u.pathname.slice(1));
  let st;
  try { st = fs.statSync(file); } catch { return new Response('not found', { status: 404 }); }
  const headers = { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*', 'Content-Length': String(st.size) };
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers });
}

// ---------- window ----------
function createWindow() {
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    width: 1500, height: 960, minWidth: 980, minHeight: 640,
    backgroundColor: '#0e0f12',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    title: 'EXRcheck',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, webSecurity: true },
  });
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });
}

function buildMenu() {
  const send = (cmd) => () => win && win.webContents.send('menu', cmd);
  const tpl = [
    { role: 'appMenu' },
    { label: 'File', submenu: [
      { label: 'Add Folder…', accelerator: 'CmdOrCtrl+O', click: send('add-folder') },
      { label: 'Add Files…', accelerator: 'CmdOrCtrl+Shift+O', click: send('add-files') },
      { type: 'separator' },
      { label: 'Check Everything', accelerator: 'CmdOrCtrl+Return', click: send('check-all') },
      { label: 'Write Reports…', accelerator: 'CmdOrCtrl+R', click: send('reports') },
      { label: 'Export This Clip as PDF…', accelerator: 'CmdOrCtrl+E', click: send('export-pdf') },
      { type: 'separator' },
      { label: 'Clear List', click: send('clear') },
      { type: 'separator' },
      { role: 'close' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Next Clip', accelerator: 'Down', click: send('next-clip'), registerAccelerator: false },
      { label: 'Previous Clip', accelerator: 'Up', click: send('prev-clip'), registerAccelerator: false },
      { type: 'separator' },
      { label: 'Highlight Problem Pixels', accelerator: 'P', click: send('overlay'), registerAccelerator: false },
      { type: 'separator' },
      { role: 'togglefullscreen' },
      { role: 'toggleDevTools' },
    ] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [
      { label: 'EXRcheck Manual', click: () => shell.openExternal('https://github.com/vfxsoup/EXRcheck/blob/main/docs/MANUAL.md') },
      { label: 'EXRcheck on GitHub', click: () => shell.openExternal('https://github.com/vfxsoup/EXRcheck') },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

// ---------- IPC ----------
function ipc(name, fn) { ipcMain.handle(name, (_e, ...a) => fn(...a)); }
function registerIpc() {
  ipc('platform', () => ({ platform: process.platform, version: app.getVersion(), cores: os.cpus().length }));
  ipc('getSettings', () => loadSettings());
  ipc('setSettings', (s) => saveSettings(s));
  ipc('openFolder', async (title) => { const r = await dialog.showOpenDialog(win, { title: title || 'Choose a folder', properties: ['openDirectory', 'multiSelections', 'createDirectory'] }); return r.canceled ? [] : r.filePaths; });
  ipc('openFiles', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'OpenEXR', extensions: ['exr'] }] }); return r.canceled ? [] : r.filePaths; });
  ipc('saveDialog', async (opts) => { const r = await dialog.showSaveDialog(win, opts || {}); return r.canceled ? null : r.filePath; });
  ipc('scanPaths', (paths, opts) => scanPaths(paths, opts));
  // quick check: size + key header fields per file (64 KB header read each)
  ipc('exrQuick', (paths) => paths.map((p) => {
    try {
      const st = fs.statSync(p);
      const h = st.size ? readExrHeader(p) : null;
      return { path: p, size: st.size, ok: !!h, channels: h && h.channels, compression: h && h.compression, dataWindow: h && h.dataWindow, displayWindow: h && h.displayWindow, chromaticities: h && h.chromaticities };
    } catch (e) { return { path: p, size: -1, ok: false, error: String(e.message || e) }; }
  }));
  ipc('header', (p) => { try { return readExrHeader(p); } catch { return null; } });
  // render an HTML report in a hidden window and print it to PDF
  ipc('pdfFromHtml', async (html, out) => {
    const tmp = path.join(os.tmpdir(), `exrcheck-report-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
    fs.writeFileSync(tmp, html);
    const w = new BrowserWindow({ show: false, width: 1100, height: 1400, webPreferences: { javascript: false } });
    try {
      await w.loadFile(tmp);
      const pdf = await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, pdf);
      return out;
    } finally {
      w.destroy();
      try { fs.unlinkSync(tmp); } catch {}
    }
  });
  ipc('writeText', (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); return true; });
  ipc('exists', (p) => fs.existsSync(p));
  ipc('reveal', (p) => shell.showItemInFolder(p));
  ipc('openPath', (p) => shell.openPath(p));
  ipc('openExternal', (u) => /^(https?|file):/.test(u) && shell.openExternal(u));
  ipc('setTitle', (t) => win && win.setTitle(t));
  ipc('takePendingOpen', () => { booted = true; return pendingOpen.splice(0); });
}

// Finder: files dropped on the Dock icon / "Open with", queued until the window has booted
const pendingOpen = [];
let booted = false;
// command line: `EXRcheck /path/to/folder shot.exr` (in development the first argument is the app folder)
for (const a of process.argv.slice(app.isPackaged ? 1 : 2)) {
  if (a.startsWith('-')) continue;
  try { if (isExr(a) || fs.statSync(a).isDirectory()) pendingOpen.push(path.resolve(a)); } catch {}
}
app.on('open-file', (e, p) => {
  e.preventDefault();
  if (win && booted) win.webContents.send('open-paths', [p]);
  else pendingOpen.push(p);
});

app.whenReady().then(() => {
  protocol.handle('exr', serveFile);
  registerIpc();
  buildMenu();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on('window-all-closed', () => app.quit());

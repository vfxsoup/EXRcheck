// Render an SVG to PNG at a given size with Electron's own renderer: electron tools/render-svg.cjs in.svg out.png 1024
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const [inp, out, size = '1024'] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const s = +size;
  const w = new BrowserWindow({ show: false, width: s, height: s, useContentSize: true, transparent: true, frame: false, webPreferences: { offscreen: true } });
  const svg = fs.readFileSync(inp, 'utf8');
  await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<html><body style="margin:0;background:transparent"><img style="display:block;width:${s}px;height:${s}px" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`)}`);
  await new Promise((r) => setTimeout(r, 400));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: s, height: s });
  fs.writeFileSync(out, img.resize({ width: s, height: s }).toPNG());
  app.quit();
});

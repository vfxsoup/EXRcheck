// Drive a running EXRcheck (started with --remote-debugging-port=9340) over CDP.
//   node tools/drive.mjs eval "<js expression>"
//   node tools/drive.mjs shot out.png
//   node tools/drive.mjs key "g"      (dispatch a key press)
//   node tools/drive.mjs click x y    (mouse click at CSS px)
//   node tools/drive.mjs dropfiles x y /path/one /path/two   (Finder-style file drop)
import fs from 'node:fs';

const port = process.env.CDP_PORT || 9340;
setTimeout(() => { console.error('drive: timed out'); process.exit(2); }, +(process.env.CDP_TIMEOUT || 30000));
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const j = JSON.parse(m.data);
  if (j.id && pending.has(j.id)) { pending.get(j.id)(j); pending.delete(j.id); }
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'eval') {
  const r = await send('Runtime.evaluate', { expression: args[0], awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(r.result.result?.value ?? r.result.exceptionDetails ?? r.result, null, 1));
} else if (cmd === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(args[0], Buffer.from(r.result.data, 'base64'));
  console.log('saved', args[0]);
} else if (cmd === 'shotel') {
  // screenshot of one element (CSS selector) at 2x
  const r = await send('Runtime.evaluate', { expression: `(()=>{const b=document.querySelector(${JSON.stringify(args[1])}).getBoundingClientRect();return [b.x,b.y,b.width,b.height]})()`, returnByValue: true });
  const [x, y, width, height] = r.result.result.value;
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x, y, width, height, scale: 2 }, captureBeyondViewport: true });
  fs.writeFileSync(args[0], Buffer.from(shot.result.data, 'base64'));
  console.log('saved', args[0]);
} else if (cmd === 'key') {
  // e.g. "g", "shift+e", "meta+b", "Backspace", "ArrowRight"
  const parts = args[0].split('+');
  const key = parts.pop();
  const mods = parts.reduce((m, p) => m | ({ alt: 1, ctrl: 2, meta: 4, cmd: 4, shift: 8 }[p] || 0), 0);
  const ch = key.length === 1 ? (mods & 8 ? key.toUpperCase() : key) : key;
  const code = key.length === 1 ? (/[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : /\d/.test(key) ? `Digit${key}` : key === '.' ? 'Period' : key === '`' ? 'Backquote' : key) : key;
  const vk = key.length === 1 ? key.toUpperCase().charCodeAt(0) : ({ Backspace: 8, Enter: 13, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Escape: 27, Tab: 9, Delete: 46 }[key] || 0);
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: ch, code, modifiers: mods, text: type === 'keyDown' && key.length === 1 && !(mods & 6) ? ch : undefined, windowsVirtualKeyCode: vk });
} else if (cmd === 'wheel') {
  const [x, y, dy] = args.map(Number);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
} else if (cmd === 'down' || cmd === 'move' || cmd === 'up') {
  const [x, y] = args.map(Number);
  const type = cmd === 'down' ? 'mousePressed' : cmd === 'up' ? 'mouseReleased' : 'mouseMoved';
  if (cmd === 'down') await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: cmd === 'up' ? 0 : 1, clickCount: 1 });
} else if (cmd === 'type') {
  await send('Input.insertText', { text: args[0] });
} else if (cmd === 'click') {
  const [x, y] = args.map(Number);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
} else if (cmd === 'rclick') {
  const [x, y] = args.map(Number);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'right', buttons: 2, clickCount: 1 });
} else if (cmd === 'hover') {
  const [x, y] = args.map(Number);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
} else if (cmd === 'drag') {
  const [x0, y0, x1, y1] = args.map(Number);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 12; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / 12, y: y0 + ((y1 - y0) * i) / 12, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
}
else if (cmd === 'dropfiles') {
  // simulate dragging files/folders from Finder: dropfiles x y /path/a /path/b
  const [x, y] = args.slice(0, 2).map(Number);
  const data = { items: [], files: args.slice(2), dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, x, y, data });
}
ws.close();
process.exit(0);

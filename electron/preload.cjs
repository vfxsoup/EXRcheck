// Bridge between the window and the main process (window.api).
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
const on = (channel) => (cb) => {
  const h = (_e, v) => cb(v);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};
const names = ['platform', 'getSettings', 'setSettings', 'openFolder', 'openFiles', 'saveDialog', 'scanPaths', 'exrQuick', 'header', 'pdfFromHtml',
  'writeText', 'exists', 'reveal', 'openPath', 'openExternal', 'setTitle', 'takePendingOpen'];
const api = Object.fromEntries(names.map((n) => [n, call(n)]));
api.pathForFile = (file) => webUtils.getPathForFile(file);
api.onMenu = on('menu');
api.onOpenPaths = on('open-paths');
contextBridge.exposeInMainWorld('api', api);

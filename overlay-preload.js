// Ponte do overlay: só recebe dados para mostrar
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ov', {
  onUpdate: (cb) => { ipcRenderer.on('ov-update', (_e, s) => cb(s)); },
  onAvatars: (cb) => { ipcRenderer.on('ov-avatars', (_e, a) => cb(a)); }
});

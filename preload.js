// Ponte segura entre a interface e o app (só o necessário é exposto)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  platform: process.platform,
  getSources: () => ipcRenderer.invoke('get-sources'),
  setShareSource: (id) => ipcRenderer.invoke('set-share-source', id),
  startAudio: (sourceId) => ipcRenderer.invoke('audio-start', sourceId),
  stopAudio: () => ipcRenderer.invoke('audio-stop'),
  onAudioData: (cb) => { ipcRenderer.on('audio-data', (_e, data) => cb(data)); },
  onAudioStatus: (cb) => { ipcRenderer.on('audio-status', (_e, s) => cb(s)); },
  askCamera: () => ipcRenderer.invoke('ask-camera'),
  screenAccess: () => ipcRenderer.invoke('screen-access'),
  openScreenSettings: () => ipcRenderer.invoke('open-screen-settings')
});

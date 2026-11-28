// Ponte segura entre a interface e o app (só o necessário é exposto)
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  platform: process.platform,
  // tela e som da janela
  getSources: () => ipcRenderer.invoke('get-sources'),
  setShareSource: (id) => ipcRenderer.invoke('set-share-source', id),
  startAudio: (sourceId) => ipcRenderer.invoke('audio-start', sourceId),
  stopAudio: () => ipcRenderer.invoke('audio-stop'),
  onAudioData: (cb) => { ipcRenderer.on('audio-data', (_e, data) => cb(data)); },
  onAudioStatus: (cb) => { ipcRenderer.on('audio-status', (_e, s) => cb(s)); },
  // permissões
  askCamera: () => ipcRenderer.invoke('ask-camera'),
  screenAccess: () => ipcRenderer.invoke('screen-access'),
  openScreenSettings: () => ipcRenderer.invoke('open-screen-settings'),
  // configurações do app, atalhos e bandeja
  getAppSettings: () => ipcRenderer.invoke('app-settings'),
  setAppSettings: (patch) => ipcRenderer.invoke('app-settings-set', patch),
  retryHook: () => ipcRenderer.invoke('hook-retry'),
  openAccessibility: () => ipcRenderer.invoke('open-accessibility'),
  onHotkey: (cb) => { ipcRenderer.on('hotkey', (_e, h) => cb(h)); },
  onTrayAction: (cb) => { ipcRenderer.on('tray-action', (_e, a) => cb(a)); },
  onWindowFocus: (cb) => { ipcRenderer.on('win-focus', (_e, v) => cb(!!v)); },
  setTrayState: (s) => ipcRenderer.send('tray-state', s),
  attention: () => ipcRenderer.send('attention'),
  showWindow: () => ipcRenderer.send('show-window'),
  setOverlay: (s) => ipcRenderer.send('overlay-state', s),
  setOverlayAvatars: (a) => ipcRenderer.send('overlay-avatars', a),
  onAppSettingsChanged: (cb) => { ipcRenderer.on('app-settings-changed', () => cb()); },
  // perfil e chat
  idleTime: () => ipcRenderer.invoke('idle-time'),
  readAsset: (name) => ipcRenderer.invoke('read-asset', name),
  linkPreview: (url) => ipcRenderer.invoke('link-preview', url),
  // atualização pelo app
  updateState: () => ipcRenderer.invoke('update-state'),
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  openRelease: () => ipcRenderer.invoke('open-release'),
  onUpdateState: (cb) => { ipcRenderer.on('update-state', (_e, s) => cb(s)); }
});

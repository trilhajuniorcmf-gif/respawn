// Respawn — processo principal (Electron)
const { app, BrowserWindow, ipcMain, desktopCapturer, session, systemPreferences, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
let win = null;

// só uma janela do app por vez (duas abertas brigariam pela mesma sala)
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  win = new BrowserWindow({
    width: 1200, height: 780, minWidth: 720, minHeight: 520,
    title: 'Respawn',
    backgroundColor: '#151922',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false // não pausar a chamada quando a janela estiver em segundo plano
    }
  });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  // links externos abrem no navegador, nunca dentro do app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { stopAudio(); win = null; });
}

app.whenReady().then(async () => {
  if (!isMac) Menu.setApplicationMenu(null);
  const allowed = new Set(['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write', 'display-capture']);
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => allowed.has(perm));
  // plano B para capturar a imagem: a interface escolhe a fonte e chama getDisplayMedia
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['window', 'screen'] })
      .then(list => { const s = list.find(x => x.id === pendingShareId); cb(s ? { video: s } : {}); })
      .catch(() => cb({}));
  });
  if (isMac) { try { await systemPreferences.askForMediaAccess('microphone'); } catch {} }
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { stopAudio(); app.quit(); });
app.on('before-quit', stopAudio);

// ---------- permissões ----------
ipcMain.handle('ask-camera', async () => {
  if (!isMac) return true;
  try { return await systemPreferences.askForMediaAccess('camera'); } catch { return false; }
});
ipcMain.handle('screen-access', () => isMac ? systemPreferences.getMediaAccessStatus('screen') : 'granted');
ipcMain.handle('open-screen-settings', () => {
  if (isMac) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
});

// ---------- lista de janelas e telas para o seletor ----------
let pendingShareId = null;
ipcMain.handle('set-share-source', (_e, id) => { pendingShareId = String(id || ''); return true; });
ipcMain.handle('get-sources', async () => {
  const own = win ? win.getMediaSourceId() : '';
  const list = await desktopCapturer.getSources({
    types: ['window', 'screen'],
    thumbnailSize: { width: 320, height: 180 },
    fetchWindowIcons: true
  });
  return list
    .filter(s => s.id !== own && s.name)
    .map(s => ({
      id: s.id,
      name: s.name,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : ''
    }));
});

// ---------- som da janela (programa auxiliar nativo) ----------
// O auxiliar captura só o áudio do programa dono da janela (ou, na tela inteira,
// tudo menos o próprio Respawn) e escreve PCM float32, 48 kHz, estéreo.
let audioProc = null;
let leftover = Buffer.alloc(0);

function helperPath() {
  const name = isWin ? 'audiocap.exe' : 'audiocap';
  const base = app.isPackaged ? path.join(process.resourcesPath, 'native') : path.join(__dirname, 'native', 'bin');
  return path.join(base, name);
}
function ownBundlePrefix() {
  // no Mac, os processos de áudio do Electron têm identificadores que começam com o do app
  return app.isPackaged ? 'com.respawn.app' : 'com.github.Electron';
}
function sendStatus(s) { if (win && !win.isDestroyed()) win.webContents.send('audio-status', s); }

function stopAudio() {
  if (audioProc) {
    const p = audioProc; audioProc = null;
    try { p.stdin.end(); } catch {}
    try { p.kill(); } catch {}
  }
  leftover = Buffer.alloc(0);
}

ipcMain.handle('audio-start', (_e, sourceId) => {
  stopAudio();
  if (!isWin && !isMac) return { ok: false, error: 'Sistema não suportado' };
  const exe = helperPath();
  if (!fs.existsSync(exe)) return { ok: false, error: 'Componente de áudio não encontrado' };
  const m = /^(window|screen):(\d+)/.exec(String(sourceId || ''));
  if (!m) return { ok: false, error: 'Fonte inválida' };
  const [, kind, id] = m;
  let args;
  if (isWin) args = kind === 'window' ? ['window', id] : ['exclude', String(process.pid)];
  else args = [kind, id, ownBundlePrefix(), String(process.pid)];

  const p = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  audioProc = p;
  p.stdout.on('data', chunk => {
    if (audioProc !== p || !win || win.isDestroyed()) return;
    // mantém blocos inteiros de 8 bytes (1 quadro estéreo float32)
    let buf = leftover.length ? Buffer.concat([leftover, chunk]) : chunk;
    const usable = buf.length - (buf.length % 8);
    leftover = Buffer.from(buf.subarray(usable));
    if (usable > 0) win.webContents.send('audio-data', buf.subarray(0, usable));
  });
  let errText = '';
  p.stderr.on('data', d => {
    const text = d.toString();
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (line.startsWith('READY')) sendStatus({ type: 'ready' });
      else if (line.startsWith('ERR')) { errText = line.slice(4).trim(); sendStatus({ type: 'error', message: errText }); }
    }
  });
  p.on('error', err => { if (audioProc === p) { audioProc = null; sendStatus({ type: 'error', message: err.message }); } });
  p.on('exit', code => {
    if (audioProc === p) { audioProc = null; sendStatus({ type: 'stopped', code, message: errText }); }
  });
  return { ok: true };
});
ipcMain.handle('audio-stop', () => { stopAudio(); return true; });

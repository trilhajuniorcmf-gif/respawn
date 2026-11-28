// Respawn — processo principal (Electron)
const { app, BrowserWindow, ipcMain, desktopCapturer, session, systemPreferences, shell, Menu, Tray, nativeImage, screen, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const updater = require('./updater');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
let win = null;
let tray = null;
let quitting = false;

// sons do app e áudio da galera tocam sem precisar clicar antes
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ---------- autoteste (usado pelo GitHub para conferir o instalador) ----------
if (process.env.RESPAWN_SELFTEST) {
  app.whenReady().then(() => {
    const out = { version: app.getVersion(), platform: process.platform, arch: process.arch };
    try { require('uiohook-napi'); out.hotkeys = 'ok'; } catch (e) { out.hotkeys = 'erro: ' + e.message; }
    out.peerjs = fs.existsSync(path.join(__dirname, 'node_modules', 'peerjs', 'dist', 'peerjs.min.js')) ? 'ok' : 'faltando';
    out.trayIcon = fs.existsSync(path.join(__dirname, 'app', 'assets', isMac ? 'trayTemplate.png' : 'tray.png')) ? 'ok' : 'faltando';
    out.overlay = fs.existsSync(path.join(__dirname, 'app', 'overlay.html')) && fs.existsSync(path.join(__dirname, 'overlay-preload.js')) ? 'ok' : 'faltando';
    out.audiocap = fs.existsSync(helperPath()) ? 'ok' : 'faltando';
    out.noiseAI = ['rnnoise-worklet.js', 'rnnoise.wasm', 'rnnoise_simd.wasm'].every(f => fs.existsSync(path.join(__dirname, 'app', 'vendor', f))) ? 'ok' : 'faltando';
    out.updater = typeof updater.check === 'function' && updater.newer('2.10.0', '2.9.1') && !updater.newer('2.1.0', '2.1.0') ? 'ok' : 'erro';
    out.ui = ['core', 'net', 'voice', 'stream', 'chat', 'ui'].every(f => fs.existsSync(path.join(__dirname, 'app', 'js', f + '.js'))) ? 'ok' : 'faltando';
    try { fs.writeFileSync(process.env.RESPAWN_SELFTEST, JSON.stringify(out, null, 2)); } catch {}
    app.exit(0);
  });
} else {
  // só um Respawn aberto por vez (dois brigariam pelo mesmo microfone e pela mesma conta)
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);   // o que já está aberto vem para a frente e avisa
  } else {
    app.on('second-instance', () => {
      showWindow();
      if (win && !win.isDestroyed()) {
        const { dialog } = require('electron');
        const show = () => dialog.showMessageBox(win, { type: 'info', title: 'Respawn', message: 'O Respawn já está aberto', detail: 'Só dá para usar um Respawn por vez neste computador. Trouxemos a janela que já estava aberta para a frente.', buttons: ['OK'], noLink: true }).catch(() => {});
        if (win.webContents.isLoading()) win.webContents.once('did-finish-load', show); else show();
      }
    });
    app.whenReady().then(start);
  }
}

// ---------- configurações guardadas pelo app ----------
const DEFAULTS = { closeToTray: true, openAtLogin: false, trayNoticeShown: false, binds: { ptt: null, mute: null, deafen: null },
                   overlay: { enabled: true, corner: 'tl', msgs: true } };
let settings = null;
function settingsFile() { return path.join(app.getPath('userData'), 'settings.json'); }
function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) || {}; } catch {}
  const out = Object.assign({}, DEFAULTS, s);
  out.binds = Object.assign({}, DEFAULTS.binds, s.binds || {});
  out.overlay = Object.assign({}, DEFAULTS.overlay, s.overlay || {});
  return out;
}
function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch {}
}

// ---------- janela ----------
function createWindow(hidden) {
  win = new BrowserWindow({
    width: 1240, height: 800, minWidth: 760, minHeight: 540,
    show: false,
    title: 'Respawn',
    backgroundColor: '#151922',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'app', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false // a chamada continua igual com a janela escondida
    }
  });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  win.once('ready-to-show', () => { if (!hidden) win.show(); });
  // links externos abrem no navegador, nunca dentro do app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  // avisa a interface quando a janela ganha/perde foco ou vai para a bandeja (conta as mensagens não lidas)
  win.on('focus', () => { win.flashFrame(false); sendUI('win-focus', true); updateOverlay(); });
  win.on('blur', () => { sendUI('win-focus', false); updateOverlay(); });
  win.on('hide', () => { sendUI('win-focus', false); updateOverlay(); });
  win.on('minimize', () => { sendUI('win-focus', false); updateOverlay(); });
  win.on('show', () => { sendUI('win-focus', win.isFocused()); updateOverlay(); });
  win.on('close', e => {
    if (quitting || !settings.closeToTray || !tray) return;
    e.preventDefault();
    win.hide();
    if (isWin && !settings.trayNoticeShown) {
      settings.trayNoticeShown = true; saveSettings();
      try { tray.displayBalloon({ title: 'O Respawn continua aberto', content: 'Ele fica aqui perto do relógio. Para fechar de vez, clique com o botão direito e escolha "Fechar o Respawn".', iconType: 'info' }); } catch {}
    }
  });
  win.on('closed', () => { stopAudio(); win = null; if (overlay && !overlay.isDestroyed()) overlay.destroy(); });
}

function showWindow() {
  if (!win) { createWindow(false); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function start() {
  settings = loadSettings();
  // a procura por atualização não depende de nada do resto (nem das permissões do Mac)
  let lastUpd = '';
  updater.init(st => { if (win && !win.isDestroyed()) win.webContents.send('update-state', st); if (st.status !== lastUpd) { lastUpd = st.status; updateTray(); } });
  if (!isMac) Menu.setApplicationMenu(null);
  const allowed = new Set(['media', 'notifications', 'fullscreen', 'clipboard-sanitized-write', 'display-capture', 'speaker-selection']);
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => allowed.has(perm));
  // plano B para capturar a imagem: a interface escolhe a fonte e chama getDisplayMedia
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['window', 'screen'] })
      .then(list => { const s = list.find(x => x.id === pendingShareId); cb(s ? { video: s } : {}); })
      .catch(() => cb({}));
  });
  if (isMac) { try { await systemPreferences.askForMediaAccess('microphone'); } catch {} }

  // aberto junto com o computador: começa só na bandeja
  let atLogin = process.argv.includes('--hidden');
  if (isMac) { try { atLogin = atLogin || app.getLoginItemSettings().wasOpenedAtLogin; } catch {} }

  createTray();
  createWindow(atLogin && !!tray);
  try { screen.on('display-metrics-changed', placeOverlay); screen.on('display-removed', placeOverlay); } catch {}
  if (hasBinds()) startHook(false);
  app.on('activate', () => showWindow());
}

app.on('window-all-closed', () => { if (!process.env.RESPAWN_SELFTEST) { stopAudio(); app.quit(); } });
app.on('before-quit', () => { quitting = true; stopAudio(); stopHook(); });

// ---------- bandeja (perto do relógio) ----------
let trayState = { muted: false, deaf: false, voice: '', unread: 0 };
function asset(name) { return path.join(__dirname, 'app', 'assets', name); }
function trayImage() {
  if (isMac) {
    const img = nativeImage.createFromPath(asset('trayTemplate.png'));
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromPath(asset(trayState.muted || trayState.deaf ? 'tray-muted.png' : 'tray.png'));
}
function createTray() {
  try {
    tray = new Tray(trayImage());
    tray.on('click', () => { if (!isMac) showWindow(); });
    updateTray();
  } catch { tray = null; }
}
function sendUI(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }
function updateTray() {
  if (!tray) return;
  try { tray.setImage(trayImage()); } catch {}
  const tip = ['Respawn'];
  if (trayState.voice) tip.push('Na voz · ' + trayState.voice);
  if (trayState.deaf) tip.push('Som desligado'); else if (trayState.muted) tip.push('Microfone mutado');
  if (trayState.unread) tip.push(trayState.unread === 1 ? '1 mensagem nova' : trayState.unread + ' mensagens novas');
  tray.setToolTip(tip.join(' — '));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir o Respawn', click: showWindow },
    { type: 'separator' },
    { label: 'Mutar microfone', type: 'checkbox', checked: !!trayState.muted, click: () => sendUI('tray-action', 'mute') },
    { label: 'Ensurdecer', type: 'checkbox', checked: !!trayState.deaf, click: () => sendUI('tray-action', 'deafen') },
    { label: 'Sair da voz', enabled: !!trayState.voice, click: () => sendUI('tray-action', 'leave') },
    ...(updater.state().status === 'available' ? [{ type: 'separator' }, { label: 'Atualizar para a versão ' + updater.state().version, click: () => { showWindow(); sendUI('tray-action', 'update'); } }] : []),
    { label: 'Overlay no jogo', type: 'checkbox', checked: !!settings.overlay.enabled, click: (it) => { settings.overlay.enabled = it.checked; saveSettings(); updateOverlay(); sendUI('app-settings-changed'); } },
    { type: 'separator' },
    { label: 'Fechar o Respawn', click: () => { quitting = true; app.quit(); } }
  ]));
  if (isMac) { try { app.setBadgeCount(trayState.unread || 0); } catch {} }
}
ipcMain.on('tray-state', (_e, s) => {
  if (!s || typeof s !== 'object') return;
  const next = { muted: !!s.muted, deaf: !!s.deaf, voice: String(s.voice || '').slice(0, 40), unread: Math.max(0, Math.min(999, s.unread | 0)) };
  if (JSON.stringify(next) === JSON.stringify(trayState)) return;
  trayState = next;
  updateTray();
});
ipcMain.on('attention', () => {
  if (!win || win.isFocused()) return;
  win.flashFrame(true);
  if (isMac) { try { app.dock.bounce('informational'); } catch {} }
});
ipcMain.on('show-window', () => showWindow());

// ---------- overlay no jogo ----------
// Janela transparente, sempre no topo, que não pega cliques: mostra quem está falando por cima do jogo.
// Aparece só quando você está na voz e o Respawn não está em foco.
const OW = 300, OH = 460;
let overlay = null, ovState = null, ovAvatars = {};
function ensureOverlay() {
  if (overlay && !overlay.isDestroyed()) return overlay;
  overlay = new BrowserWindow({
    width: OW, height: OH, show: false, frame: false, transparent: true, resizable: false, movable: false,
    minimizable: false, maximizable: false, focusable: false, skipTaskbar: true, hasShadow: false,
    alwaysOnTop: true, fullscreenable: false, backgroundColor: '#00000000', title: 'Respawn overlay',
    webPreferences: { preload: path.join(__dirname, 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
  });
  overlay.setIgnoreMouseEvents(true);
  try { overlay.setAlwaysOnTop(true, 'screen-saver'); } catch {}
  if (isMac) { try { overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch {} }
  overlay.loadFile(path.join(__dirname, 'app', 'overlay.html'));
  overlay.webContents.on('did-finish-load', () => sendOverlay(true));
  overlay.on('closed', () => { overlay = null; });
  placeOverlay();
  return overlay;
}
function placeOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  let wa;
  try { wa = screen.getPrimaryDisplay().workArea; } catch { return; }
  const c = settings.overlay.corner || 'tl', m = 12;
  const x = c[1] === 'r' ? wa.x + wa.width - OW - m : wa.x + m;
  const y = c[0] === 'b' ? wa.y + wa.height - OH - m : wa.y + m;
  overlay.setBounds({ x: Math.round(x), y: Math.round(y), width: OW, height: OH });
}
function sendOverlay(withAvatars) {
  if (!overlay || overlay.isDestroyed()) return;
  const s = Object.assign({}, ovState || {}, { corner: settings.overlay.corner });
  if (!settings.overlay.msgs) s.msgs = [];
  overlay.webContents.send('ov-update', s);
  if (withAvatars) overlay.webContents.send('ov-avatars', ovAvatars);
}
function updateOverlay() {
  if (!settings) return;
  const appInFront = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
  const want = settings.overlay.enabled && ovState && ovState.show && (ovState.preview || !appInFront);
  if (!want) { if (overlay && !overlay.isDestroyed() && overlay.isVisible()) overlay.hide(); return; }
  const fresh = !overlay || overlay.isDestroyed();
  ensureOverlay();
  if (!fresh) sendOverlay(false);
  if (!overlay.isVisible()) overlay.showInactive();
}
ipcMain.on('overlay-state', (_e, s) => { ovState = (s && typeof s === 'object') ? s : null; updateOverlay(); });
ipcMain.on('overlay-avatars', (_e, a) => {
  ovAvatars = (a && typeof a === 'object') ? a : {};
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('ov-avatars', ovAvatars);
});

// ---------- atalhos globais (funcionam com o jogo em foco) ----------
// uiohook-napi escuta teclado e mouse do sistema; o Respawn só reage às teclas configuradas.
let hook = null, hookState = 'off', hookError = '';
const pressed = new Set();
let HOOK_CODES = null;   // código da tecla no navegador -> código do uiohook

function buildCodes() {
  if (HOOK_CODES) return HOOK_CODES;
  HOOK_CODES = {};
  let K = {};
  try { K = require('uiohook-napi').UiohookKey || {}; } catch {}
  const map = {
    ControlLeft: 'Ctrl', ControlRight: 'CtrlRight', ShiftLeft: 'Shift', ShiftRight: 'ShiftRight',
    AltLeft: 'Alt', AltRight: 'AltRight', MetaLeft: 'Meta', MetaRight: 'MetaRight'
  };
  for (const name of Object.keys(K)) {
    let code = name;
    if (/^[A-Z]$/.test(name)) code = 'Key' + name;
    else if (/^[0-9]$/.test(name)) code = 'Digit' + name;
    HOOK_CODES[code] = K[name];
  }
  for (const [code, name] of Object.entries(map)) if (K[name] != null) HOOK_CODES[code] = K[name];
  return HOOK_CODES;
}
function bindId(b) {
  if (!b || typeof b !== 'object') return null;
  if (b.mouse) return 'm' + (b.mouse | 0);
  const k = buildCodes()[b.code];
  return k != null ? 'k' + k : null;
}
function hasBinds() { return Object.values(settings.binds).some(Boolean); }

function onInput(id, down) {
  if (down) { if (pressed.has(id)) return; pressed.add(id); }   // ignora repetição da tecla segurada
  else pressed.delete(id);
  for (const [action, b] of Object.entries(settings.binds)) {
    if (bindId(b) === id) sendUI('hotkey', { action, down });
  }
}

function startHook(prompt) {
  if (hook) return hookState;
  if (isMac) {
    let trusted = false;
    try { trusted = systemPreferences.isTrustedAccessibilityClient(!!prompt); } catch {}
    if (!trusted) { hookState = 'needs-permission'; return hookState; }
  }
  try {
    const { uIOhook } = require('uiohook-napi');
    uIOhook.on('keydown', e => onInput('k' + e.keycode, true));
    uIOhook.on('keyup', e => onInput('k' + e.keycode, false));
    // botões do meio e laterais do mouse (os laterais são os mais usados para falar)
    uIOhook.on('mousedown', e => { if (e.button >= 3) onInput('m' + e.button, true); });
    uIOhook.on('mouseup', e => { if (e.button >= 3) onInput('m' + e.button, false); });
    uIOhook.start();
    hook = uIOhook; hookState = 'on'; hookError = '';
  } catch (e) {
    hookState = 'error'; hookError = String((e && e.message) || e).slice(0, 200);
  }
  return hookState;
}
function stopHook() {
  if (!hook) return;
  try { hook.stop(); } catch {}
  hook = null; hookState = 'off'; pressed.clear();
}

function cleanBind(b) {
  if (!b || typeof b !== 'object') return null;
  const label = String(b.label || '').slice(0, 30);
  if (b.mouse) { const m = b.mouse | 0; return [3, 4, 5].includes(m) ? { mouse: m, label } : null; }
  if (typeof b.code === 'string' && /^[A-Za-z0-9]{1,24}$/.test(b.code)) return { code: b.code, label };
  return null;
}
function publicSettings() {
  const globalOk = {};
  for (const [a, b] of Object.entries(settings.binds)) globalOk[a] = !!(b && bindId(b));
  let openAtLogin = settings.openAtLogin;
  try { openAtLogin = app.getLoginItemSettings().openAtLogin; } catch {}
  return {
    version: app.getVersion(), platform: process.platform,
    closeToTray: settings.closeToTray, openAtLogin, binds: settings.binds, overlay: settings.overlay,
    hookState, hookError, globalOk, trayAvailable: !!tray
  };
}
ipcMain.handle('app-settings', () => publicSettings());
ipcMain.handle('app-settings-set', (_e, patch) => {
  if (!patch || typeof patch !== 'object') return publicSettings();
  if ('closeToTray' in patch) settings.closeToTray = !!patch.closeToTray;
  if ('openAtLogin' in patch) {
    settings.openAtLogin = !!patch.openAtLogin;
    try { app.setLoginItemSettings({ openAtLogin: settings.openAtLogin, args: ['--hidden'] }); } catch {}
  }
  if (patch.overlay && typeof patch.overlay === 'object') {
    const o = patch.overlay;
    if ('enabled' in o) settings.overlay.enabled = !!o.enabled;
    if ('msgs' in o) settings.overlay.msgs = !!o.msgs;
    if (['tl', 'tr', 'bl', 'br'].includes(o.corner)) settings.overlay.corner = o.corner;
    placeOverlay(); updateOverlay(); updateTray();
  }
  if (patch.binds && typeof patch.binds === 'object') {
    for (const a of ['ptt', 'mute', 'deafen']) if (a in patch.binds) settings.binds[a] = cleanBind(patch.binds[a]);
    pressed.clear();
    if (hasBinds()) startHook(false);
  }
  saveSettings();
  return publicSettings();
});
// ---------- atualização pelo app ----------
ipcMain.handle('update-state', () => updater.state());
ipcMain.handle('update-check', () => updater.check(true));
ipcMain.handle('update-install', () => updater.install(() => { quitting = true; stopAudio(); stopHook(); }));
ipcMain.handle('open-release', () => { const st = updater.state(); shell.openExternal(st.page || 'https://github.com/trilhajuniorcmf-gif/respawn/releases/latest'); });
ipcMain.handle('hook-retry', () => { startHook(true); return publicSettings(); });
ipcMain.handle('open-accessibility', () => {
  if (isMac) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
});

// ---------- tempo sem mexer no computador (status "Ausente" automático) ----------
ipcMain.handle('idle-time', () => { try { return powerMonitor.getSystemIdleTime(); } catch { return 0; } });

// ---------- arquivos que vêm junto com o app (supressão de ruído por IA) ----------
const ASSETS = new Set(['rnnoise-worklet.js', 'rnnoise.wasm', 'rnnoise_simd.wasm']);
ipcMain.handle('read-asset', (_e, name) => {
  if (!ASSETS.has(name)) return null;
  const buf = fs.readFileSync(path.join(__dirname, 'app', 'vendor', name));
  return name.endsWith('.js') ? buf.toString('utf8') : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

// ---------- prévia de links (o app busca a página, como o Discord faz no servidor dele) ----------
const previews = new Map();
function decodeHtml(s){ return String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim(); }
ipcMain.handle('link-preview', async (_e, url) => {
  try {
    const u = new URL(String(url));
    if (!/^https?:$/.test(u.protocol)) return null;
    if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/.test(u.hostname)) return null;
    if (previews.has(u.href)) return previews.get(u.href);
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 6000);
    let out = null;
    try {
      const r = await fetch(u.href, { signal: ctl.signal, redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (compatible; RespawnBot/1.0; link preview)', 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8' } });
      const type = r.headers.get('content-type') || '';
      if (r.ok && type.includes('text/html') && r.body) {
        const reader = r.body.getReader(); let html = '', total = 0;
        while (total < 400000) { const { done, value } = await reader.read(); if (done) break; total += value.length; html += Buffer.from(value).toString('utf8'); if (/<\/head>/i.test(html)) break; }
        try { reader.cancel(); } catch {}
        const meta = (k) => { const m = new RegExp('<meta[^>]+(?:property|name)=["\']' + k + '["\'][^>]*>', 'i').exec(html); if (!m) return ''; const c = /content=["']([^"']*)["']/i.exec(m[0]); return c ? decodeHtml(c[1]) : ''; };
        const title = meta('og:title') || meta('twitter:title') || decodeHtml((/<title[^>]*>([^<]*)<\/title>/i.exec(html) || [])[1]);
        let image = meta('og:image') || meta('twitter:image');
        if (image) { try { image = new URL(image, u.href).href; } catch { image = ''; } }
        if (image && !/^https:/.test(image)) image = '';
        out = { title: title.slice(0, 200), description: (meta('og:description') || meta('description')).slice(0, 300), image, site: (meta('og:site_name') || u.hostname).slice(0, 80) };
        if (!out.title && !out.description) out = null;
      }
    } finally { clearTimeout(timer); }
    previews.set(u.href, out);
    if (previews.size > 300) previews.delete(previews.keys().next().value);
    return out;
  } catch { return null; }
});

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
function sendStatus(s) { sendUI('audio-status', s); }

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

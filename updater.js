// Respawn — atualização pelo próprio app
// Procura a versão nova nas Releases do GitHub, baixa e instala:
//  - Windows: roda o instalador novo em modo silencioso e abre o app de novo
//  - Mac: troca o Respawn.app pela versão nova (o .zip da release), tira a quarentena e abre de novo
'use strict';
const { app, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const REPO = 'trilhajuniorcmf-gif/respawn';
const API = process.env.RESPAWN_UPDATE_API || `https://api.github.com/repos/${REPO}/releases/latest`;
const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';

let state = { status: 'idle', current: app.getVersion() };   // idle | checking | none | available | downloading | installing | error
let release = null;   // { version, notes, page, asset }
let busy = null;
let notify = () => {};

function parseVer(v){ return String(v || '').replace(/^v/i, '').split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0); }
function newer(a, b){ const x = parseVer(a), y = parseVer(b); for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; } return false; }

const T0 = Date.now(), trace = [];
function set(patch){
  state = Object.assign({}, state, patch);
  if (process.env.RESPAWN_UPDATE_TEST) { trace.push(((Date.now() - T0) / 1000).toFixed(1) + 's ' + state.status + (patch.progress != null ? ' ' + Math.round(patch.progress * 100) + '%' : '')); report(lastResult); }
  notify(publicState());
}
let lastResult = '';
function publicState(){
  return Object.assign({}, state, release ? { version: release.version, notes: release.notes, page: release.page, auto: !!release.asset && canAutoInstall().ok, why: canAutoInstall().why } : {});
}

// onde o app está instalado (no Mac: a pasta .app)
function macBundle(){ return path.resolve(path.dirname(app.getPath('exe')), '..', '..'); }
function canAutoInstall(){
  if (!app.isPackaged && !process.env.RESPAWN_UPDATE_FORCE) return { ok: false, why: 'dev' };
  if (isWin) return { ok: true };
  if (isMac) {
    const b = macBundle();
    if (!/\.app$/.test(b)) return { ok: false, why: 'bundle' };
    if (b.startsWith('/Volumes/')) return { ok: false, why: 'dmg' };            // aberto direto do .dmg
    if (b.includes('/AppTranslocation/')) return { ok: false, why: 'quarantine' }; // o Mac ainda não liberou o app
    try { fs.accessSync(path.dirname(b), fs.constants.W_OK); } catch { return { ok: false, why: 'perm' }; }
    return { ok: true };
  }
  return { ok: false, why: 'os' };
}

function pickAsset(assets){
  const re = isWin ? /^Respawn-Windows-.*\.exe$/i : isMac ? /^Respawn-Mac-.*\.zip$/i : null;
  if (!re) return null;
  const a = (assets || []).find(x => re.test(x.name));
  return a ? { name: a.name, url: a.browser_download_url, size: a.size, sha256: /^sha256:([0-9a-f]{64})$/i.test(a.digest || '') ? a.digest.slice(7).toLowerCase() : '' } : null;
}

async function check(manual){
  if (busy) return publicState();
  if (['downloading', 'installing'].includes(state.status)) return publicState();
  set({ status: 'checking', error: '', manual: !!manual });
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
    let r;
    try { r = await fetch(API, { signal: ctl.signal, headers: { accept: 'application/vnd.github+json', 'user-agent': 'Respawn-updater' } }); }
    finally { clearTimeout(t); }
    if (!r.ok) throw new Error('GitHub respondeu ' + r.status);
    const j = await r.json();
    const version = String(j.tag_name || '').replace(/^v/i, '');
    if (!version || j.draft || j.prerelease || !newer(version, app.getVersion())) { release = null; set({ status: 'none', checkedAt: Date.now() }); return publicState(); }
    release = { version, notes: String(j.body || '').slice(0, 4000), page: j.html_url || `https://github.com/${REPO}/releases/latest`, asset: pickAsset(j.assets) };
    set({ status: 'available', checkedAt: Date.now() });
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'sem resposta do GitHub' : (e.message || String(e));
    if (release) set({ status: 'available' }); else set({ status: 'error', error: msg });
  }
  return publicState();
}

function step(t){ if (process.env.RESPAWN_UPDATE_TEST) { const l = ((Date.now() - T0) / 1000).toFixed(1) + 's ' + t; trace.push(l); console.log('[upd] ' + l); report(lastResult); } }
async function downloadOnce(asset, file){
  const ctl = new AbortController();
  let idle = null;
  const poke = () => { clearTimeout(idle); idle = setTimeout(() => ctl.abort(), +process.env.RESPAWN_UPDATE_IDLE || 30000); };   // 30 s sem chegar nada: desiste e tenta de novo
  poke();
  try {
    step('fetch ' + asset.url);
    // rede do Chromium (fora do Node): o fetch do Node travava o app no Windows no fim de downloads grandes
    const r = await net.fetch(asset.url, { redirect: 'follow', signal: ctl.signal, headers: { 'user-agent': 'Respawn-updater' }, bypassCustomProtocolHandlers: true });
    step('resposta ' + r.status + ' ' + (r.headers.get('content-length') || '?'));
    if (!r.ok || !r.body) throw new Error('não consegui baixar (' + r.status + ')');
    const total = asset.size || +r.headers.get('content-length') || 0;
    const hash = crypto.createHash('sha256');
    let got = 0, last = 0;
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        poke(); hash.update(chunk); got += chunk.length;
        const now = Date.now();
        if (now - last > 250) { last = now; set({ progress: total ? Math.min(0.999, got / total) : 0, got, total }); }
        cb(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(r.body), meter, fs.createWriteStream(file));
    step('baixou ' + got);
    if (total && got !== total) throw new Error('o download veio incompleto');
    if (asset.sha256 && hash.digest('hex') !== asset.sha256) throw Object.assign(new Error('o arquivo baixado não confere'), { fatal: true });
    set({ progress: 1, got, total });
  } catch (e) {
    if (e.name === 'AbortError' || ctl.signal.aborted) throw new Error('o download parou de responder');
    throw e;
  } finally { clearTimeout(idle); }
}
async function download(asset, file){
  for (let i = 1; ; i++) {
    try { return await downloadOnce(asset, file); }
    catch (e) { step('falhou ' + i + ': ' + e.message); if (e.fatal || i >= 3) throw e; set({ progress: 0 }); await new Promise(r => setTimeout(r, 1500)); }
  }
}

function run(cmd, args){ return new Promise((res, rej) => execFile(cmd, args, { maxBuffer: 1 << 20 }, (e, so, se) => e ? rej(new Error((se || e.message).toString().trim())) : res(so))); }

async function install(beforeQuit){
  if (busy) return busy;
  if (!release || !release.asset) { if (release) shell.openExternal(release.page); return publicState(); }
  const can = canAutoInstall();
  if (!can.ok) { shell.openExternal(release.page); return publicState(); }
  busy = (async () => {
    step('install');
    const dir = path.join(app.getPath('temp'), 'respawn-update');
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, release.asset.name);
    step('pasta ' + dir);
    set({ status: 'downloading', progress: 0, error: '' });
    await download(release.asset, file);
    set({ status: 'installing' });
    // o app novo não herda as variáveis de teste (senão ele tentaria se atualizar de novo)
    const env = Object.assign({}, process.env);
    for (const k of Object.keys(env)) if (/^RESPAWN_UPDATE_/.test(k)) delete env[k];
    if (isWin) {
      // instalador silencioso; --force-run abre o Respawn de novo quando termina
      const child = spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore', windowsHide: true, env });
      child.unref();
    } else if (isMac) {
      const unz = path.join(dir, 'new');
      fs.mkdirSync(unz, { recursive: true });
      await run('/usr/bin/ditto', ['-x', '-k', file, unz]);
      const appName = fs.readdirSync(unz).find(n => n.endsWith('.app'));
      if (!appName) throw new Error('a versão nova veio sem o app');
      const fresh = path.join(unz, appName);
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', fresh]);
      const dest = macBundle();
      const script = path.join(dir, 'swap.sh');
      fs.writeFileSync(script, [
        '#!/bin/sh',
        'PID="$1"; NEW="$2"; DEST="$3"; DIR="$4"',
        'i=0; while kill -0 "$PID" 2>/dev/null && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); done',
        'rm -rf "$DEST.old"',
        'if mv "$DEST" "$DEST.old" && /usr/bin/ditto "$NEW" "$DEST"; then',
        '  /usr/bin/xattr -dr com.apple.quarantine "$DEST" 2>/dev/null',
        '  rm -rf "$DEST.old"',
        'else',
        '  rm -rf "$DEST"; mv "$DEST.old" "$DEST"',
        'fi',
        '/usr/bin/open "$DEST"',
        'rm -rf "$DIR"',
        ''
      ].join('\n'), { mode: 0o755 });
      const child = spawn('/bin/sh', [script, String(process.pid), fresh, dest, dir], { detached: true, stdio: 'ignore', env });
      child.unref();
    }
    report('installing');
    beforeQuit();
    setTimeout(() => app.quit(), 300);
    setTimeout(() => app.exit(0), 4000);   // se algo segurar o fechamento, o instalador não pode ficar esperando
  })().catch(e => { set({ status: 'error', error: e.message || String(e) }); report('error: ' + (e.message || e)); })
    .finally(() => { busy = null; });
  return busy.then(publicState);
}

// teste de ponta a ponta usado pelo GitHub: procura, baixa e instala sozinho e anota o resultado
function report(result){
  const f = process.env.RESPAWN_UPDATE_TEST;
  lastResult = result;
  if (f) { try { fs.writeFileSync(f, JSON.stringify(Object.assign({ result, trace }, publicState()), null, 2)); } catch {} }
}
let timer = null;
function init(onChange){
  notify = onChange || notify;
  if (process.env.RESPAWN_UPDATE_TEST) {
    report('start');
    let n = 0; setInterval(() => { n++; if (n % 5 === 0) step('vivo ' + n + 's'); }, 1000).unref();
    // como no uso de verdade: só depois que o app terminou de abrir
    new Promise(r => setTimeout(r, +process.env.RESPAWN_UPDATE_DELAY || 10000)).then(() => check(true)).then(st => {
      report('checked');
      if (st.status !== 'available' || !st.auto) { report('not-available'); app.quit(); return; }
      report('downloading');
      install(() => {});
    }).catch(e => report('error: ' + (e.message || e)));
    return;
  }
  if (!app.isPackaged && !process.env.RESPAWN_UPDATE_FORCE) return;
  setTimeout(() => check(false), 8000);
  timer = setInterval(() => { if (state.status !== 'available') check(false); }, 4 * 60 * 60 * 1000);
}

module.exports = { init, check, install, state: publicState, newer, canAutoInstall, _download: download };

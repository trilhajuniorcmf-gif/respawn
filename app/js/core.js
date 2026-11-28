// Respawn — núcleo: utilidades, armazenamento, perfil e estado compartilhado
'use strict';

const $ = id => document.getElementById(id);
const store = {
  get(k, d){ try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k){ try { localStorage.removeItem(k); } catch {} }
};
const rid = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => (b % 36).toString(36)).join('');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = n => ((n || '?').trim().charAt(0) || '?').toUpperCase();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hhmm = t => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const isDesk = !!window.desk;
const isMacUI = isDesk ? window.desk.platform === 'darwin' : /Mac/i.test(navigator.platform);
function fmtSize(b){ return b < 1024 ? b + ' B' : b < 1048576 ? (b / 1024).toFixed(0) + ' KB' : (b / 1048576).toFixed(1).replace('.', ',') + ' MB'; }
function dayLabel(t){
  const d = new Date(t), now = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, now)) return 'Hoje';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' });
}
function toast(t){ const el = $('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 3000); }

// ---------- constantes ----------
const PREFIX = 'respawn-lobby-v1-';     // mesmo prefixo da 1.x: as salas continuam as mesmas
const ROOM_MAX = 25;                     // pessoas por servidor
const VOICE_MAX = 15;                    // pessoas por canal de voz
const PV = 3;                            // versão do protocolo entre os apps
const FILE_MAX = 25 * 1024 * 1024;
const PEER_OPTS = Object.assign({ debug: 0 }, store.get('rs-peer-opts', {}));
const COLORS = ['#ff6a3d', '#2ee59d', '#5aa7ff', '#c58cff', '#ffc53d', '#ff5c93', '#3dd6d0', '#a3e635', '#f97316', '#e879f9'];
function colorFor(uid){ let h = 0; for (const c of String(uid)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; }

// ---------- banco local (mensagens e arquivos não cabem no localStorage) ----------
const db = (() => {
  let opening = null;
  function open(){
    return opening || (opening = new Promise((res, rej) => {
      const r = indexedDB.open('respawn', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        const m = d.createObjectStore('msgs', { keyPath: 'id' });
        m.createIndex('srv', 'srv');
        d.createObjectStore('files', { keyPath: 'id' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  }
  async function run(name, mode, fn){
    const d = await open();
    return new Promise((res, rej) => {
      const t = d.transaction(name, mode);
      const req = fn(t.objectStore(name));
      t.oncomplete = () => res(req && 'result' in req ? req.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  return {
    put: (name, v) => run(name, 'readwrite', s => s.put(v)).catch(() => {}),
    get: (name, k) => run(name, 'readonly', s => s.get(k)).catch(() => undefined),
    del: (name, k) => run(name, 'readwrite', s => s.delete(k)).catch(() => {}),
    bySrv: srv => run('msgs', 'readonly', s => s.index('srv').getAll(srv)).catch(() => [])
  };
})();

// ---------- perfil ----------
const me = { id: null, uid: store.get('rs-uid', null) || rid(12) };
store.set('rs-uid', me.uid);
let profile = Object.assign({ name: store.get('rs-name', ''), avatar: null, color: null, status: 'online', text: '' }, store.get('rs-profile', {}));
const saveProfile = () => store.set('rs-profile', profile);
let idleAuto = false;   // ausente automático (sem mexer no computador)
function myStatus(){ return profile.status === 'online' && idleAuto ? 'idle' : profile.status; }
const STATUS_TXT = { online: 'Online', idle: 'Ausente', dnd: 'Não perturbe', offline: 'Offline' };

// ---------- configurações (deste computador) ----------
const DEF_CFG = {
  inputId: '', outputId: '', camId: '', inVol: 1, outVol: 1,
  mode: 'voice', autoSens: true, sens: -50, noise: 'ai', ec: true, agc: true,
  sfx: true, sfxVol: 0.6, sfxVoice: true, sfxMute: true, sfxMsg: true, sfxLive: true,
  notifyMsg: true, notifyMention: true, autoJoin: true, autoIdle: true,
  density: 'cozy', font: 15, members: true, previews: true,
  binds: { ptt: null, mute: null, deafen: null }
};
let cfg = Object.assign({}, DEF_CFG, store.get('rs-cfg', {}));
cfg.binds = Object.assign({}, DEF_CFG.binds, cfg.binds || {});
if (typeof cfg.noise !== 'string') cfg.noise = cfg.ns === false ? 'off' : 'ai';   // vindo da 1.x
const saveCfg = () => store.set('rs-cfg', cfg);

// ---------- servidores salvos ----------
let servers = store.get('rs-servers', null);
if (!Array.isArray(servers)) {
  servers = [];
  const old = store.get('rs-room', '');           // 1.x: uma sala só
  if (old) servers.push({ code: old, name: old });
  store.set('rs-servers', servers);
}
const saveServers = () => store.set('rs-servers', servers);
const normCode = c => String(c || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);

// ---------- estado da sessão ----------
let room = '';                 // código do servidor aberto
let srvCfg = null;             // canais e nome do servidor aberto (sincronizado entre todos)
let view = { type: 'text', id: 'lobby' };
let peers = new Map();         // amigos do servidor aberto (id da conexão -> amigo)
let CR = null;                 // conexão do servidor aberto na tela
let VR = null;                 // conexão do servidor da chamada (pode ser outro: dá para olhar outro servidor sem sair da voz)
let myVoice = null;            // canal de voz em que estou (no servidor VR)
let micOn = true, deaf = false, camOn = false, screenOn = false;
let actx = null;
const watchers = new Set();    // quem está assistindo a minha transmissão

function defaultSrvCfg(name){
  return {
    name: name || 'Servidor', rev: 0, by: '',
    channels: [
      { id: 'lobby', type: 'text', name: 'geral' },
      { id: 'squad-1', type: 'voice', name: 'Squad 1', limit: VOICE_MAX },
      { id: 'squad-2', type: 'voice', name: 'Squad 2', limit: VOICE_MAX },
      { id: 'squad-3', type: 'voice', name: 'Squad 3', limit: VOICE_MAX }
    ]
  };
}
const textChannels = () => (srvCfg?.channels || []).filter(c => c.type === 'text');
const voiceChannels = () => (srvCfg?.channels || []).filter(c => c.type === 'voice');
const chById = id => (srvCfg?.channels || []).find(c => c.id === id);
const chName = id => chById(id)?.name || 'Squad';

// ---------- quem é quem ----------
function getPeer(id, R = CR){
  let p = R.peers.get(id);
  if (!p) {
    p = { id, room: R, uid: id, name: '', pv: 1, conn: null, call: null, hello: false, connecting: false,
          voice: null, mic: true, deaf: false, cam: false, screen: false, viewers: 0,
          status: 'online', text: '', avatar: null, color: null,
          mids: null, senders: {}, rCam: null, rScreen: null, rVoice: null, rSA: null,
          vol: 1, svol: 1, lmute: false, watching: false, thumb: null, rtt: null };
    R.peers.set(id, p);
  }
  return p;
}
const livePeers = () => [...peers.values()].filter(p => p.conn && p.conn.open && p.hello);
const vpeerList = () => VR ? [...VR.peers.values()] : [];                       // todos do servidor da chamada
const voicePeers = () => myVoice ? vpeerList().filter(p => p.conn && p.conn.open && p.hello && p.voice === myVoice) : [];
const vHere = () => (VR && VR === CR) ? myVoice : null;                         // meu canal de voz, se for neste servidor aberto
const vCfg = () => (VR && VR.srvCfg) || srvCfg;
const vChName = () => (vCfg()?.channels || []).find(c => c.id === myVoice)?.name || 'Squad';
const vSrvName = () => vCfg()?.name || '';
const peerByUid = uid => livePeers().find(p => p.uid === uid);

// membros já vistos neste servidor (para mostrar quem está offline)
let known = {};
function rememberMember(uid, name, color, R = CR){
  if (!uid || uid === me.uid || !R) return;
  R.known[uid] = { name: String(name || '').slice(0, 24), color: color || null, seen: Date.now() };
  store.set('rs-known-' + R.code, R.known);
}
function nameOf(uid){
  if (uid === me.uid) return profile.name;
  return peerByUid(uid)?.name || known[uid]?.name || 'Alguém';
}

// ---------- avatar ----------
function userOf(uid){
  if (uid === me.uid) return { uid, name: profile.name, avatar: profile.avatar, color: profile.color, status: myStatus(), online: true };
  const p = peerByUid(uid);
  if (p) return { uid, name: p.name, avatar: p.avatar, color: p.color, status: p.status, online: true };
  const k = known[uid] || {};
  return { uid, name: k.name || 'Alguém', avatar: null, color: k.color, status: 'offline', online: false };
}
function avatarHtml(u, size, opts = {}){
  const bg = u.color || colorFor(u.uid);
  const inner = u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : esc(initial(u.name));
  const st = opts.status ? `<span class="st ${esc(u.status || 'offline')}"></span>` : '';
  const sp = opts.speak ? ` data-speak="${esc(opts.speak)}"` : '';
  return `<span class="av${opts.cls ? ' ' + opts.cls : ''}"${sp} style="width:${size}px;height:${size}px;font-size:${Math.round(size * .4)}px;background-color:${u.avatar ? 'var(--bg3)' : bg}">${inner}${st}</span>`;
}

// ---------- texto formatado (estilo Discord) ----------
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function mentionRegex(){
  const names = new Set([profile.name, ...livePeers().map(p => p.name), ...Object.values(known).map(k => k.name)].filter(Boolean));
  const list = [...names].sort((a, b) => b.length - a.length).map(n => reEsc(esc(n)));
  list.push('everyone', 'todos');
  return new RegExp('@(' + list.join('|') + ')(?![\\p{L}\\p{N}_])', 'giu');
}
function isMention(text){
  if (!text) return false;
  const t = text.toLowerCase();
  return t.includes('@' + profile.name.toLowerCase()) || /@(everyone|todos)\b/.test(t);
}
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|️|‍|\s){1,24}$/u;
function md(text){
  if (!text) return '';
  if (EMOJI_ONLY.test(text) && [...text.trim()].length <= 16 && /\p{Extended_Pictographic}/u.test(text)) return `<span class="bigemoji">${esc(text)}</span>`;
  let s = esc(text);
  const keep = [];
  const hold = html => { keep.push(html); return `\u0000${keep.length - 1}\u0000`; };
  s = s.replace(/```(?:[a-z0-9+-]*\n)?([\s\S]*?)```/gi, (_, c) => hold(`<pre><code>${c.replace(/^\n+|\n+$/g, '')}</code></pre>`));
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
  s = s.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, u => hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`));
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
       .replace(/__([^_\n]+)__/g, '<u>$1</u>')
       .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<i>$2</i>')
       .replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<i>$2</i>')
       .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
       .replace(/\|\|([^|\n]+)\|\|/g, '<span class="spoiler" title="Spoiler — clique para ver">$1</span>');
  s = s.replace(/(^|\n)&gt; ?([^\n]*)/g, '$1<span class="quote">$2</span>');
  const me_ = profile.name.toLowerCase();
  s = s.replace(mentionRegex(), (m0, n) => {
    const raw = n.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const mine = raw.toLowerCase() === me_ || /^(everyone|todos)$/i.test(raw);
    return `<span class="ment${mine ? ' me' : ''}">@${n}</span>`;
  });
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
}

// ---------- emojis ----------
const EMOJIS = ('😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👻 👽 🤖 😺 😹 😻 🙈 🙉 🙊 ' +
  '👍 👎 👊 ✊ 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✌️ 🤞 🤟 🤘 👌 🤌 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐️ 🖖 👋 🤙 💪 🫡 🫶 ' +
  '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 ❣️ 💕 💯 💢 💥 💫 💦 💨 🔥 ✨ ⭐ 🌟 🎉 🎊 🏆 🥇 🥈 🥉 🎮 🕹️ 🎯 🎲 🧩 🎧 🎤 🎵 🎶 📢 💬 👀 🗿 ⚡ 💎 🚀 🛸 ⚔️ 🛡️ 🏹 💣 🔫 🧨 💰 💸 ⏰ ✅ ❌ ⚠️ ❓ ❗ 🆗 🆒 🆕 🔴 🟢 🟡 🔵 ' +
  '🍕 🍔 🍟 🌭 🍿 🧃 🥤 ☕ 🍺 🍻 🥂 🍩 🍪 🎂 🍫 🐶 🐱 🐸 🐵 🦁 🐯 🐻 🐼 🦊 🐔 🐧 🦆 🦉 🐍 🐢 🦈 🐙 🦄 🐝 🌈 ☀️ 🌙 ⛈️ ❄️ 🌊').split(' ');
const QUICK_REACTS = ['👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👀'];

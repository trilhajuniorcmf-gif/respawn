// Respawn — conexão entre os computadores (sem servidor próprio)
// Cada pessoa tem seu próprio id. Quem chega primeiro também abre o "anfitrião"
// do servidor (id fixo = código), que só serve de lista de presença.
// Se o anfitrião sair, outra pessoa assume sozinha.
'use strict';

let peer = null, hub = null, hubConn = null, hubMembers = null, hubTimer = null, maintTimer = null;
let roster = [];

function setNet(state, txt){
  $('sdot').className = 'sdot' + (state === 'on' ? ' on' : state === 'off' ? ' off' : '');
  $('statusTxt').textContent = txt;
}
function updateNet(){
  if (!peer || !me.id) return;
  setNet('on', `Conectado · ${1 + livePeers().length}/${ROOM_MAX}`);
}

function connect(){
  disconnect();
  setNet('wait', 'Conectando…');
  const p = new Peer(PEER_OPTS);
  peer = p;
  p.on('open', id => { if (peer !== p) return; me.id = id; setNet('wait', 'Entrando no servidor…'); claimHub(); });
  p.on('connection', c => { if (peer === p) setupData(c); });
  p.on('call', c => { if (peer === p) onIncomingCall(c); });
  p.on('disconnected', () => { if (peer === p && !p.destroyed) setTimeout(() => { try { p.reconnect(); } catch {} }, 1000); });
  p.on('error', err => {
    if (peer !== p) return;
    if (err.type === 'peer-unavailable') {
      const m = /peer\s+(\S+)/i.exec(err.message || '');
      const who = m ? m[1] : '';
      if (who === PREFIX + room) scheduleHub();
      else if (peers.has(who)) peers.get(who).connecting = false;
    } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
      setNet('off', 'Sem internet — tentando de novo…');
    } else if (err.type === 'browser-incompatible') {
      setNet('off', 'Navegador sem suporte.');
    }
  });
  clearInterval(maintTimer);
  maintTimer = setInterval(maintain, 3000);
}

// sai do servidor atual (ao trocar de servidor)
function disconnect(){
  clearInterval(maintTimer); clearTimeout(hubTimer); hubTimer = null;
  for (const p of peers.values()) { try { p.conn && p.conn.close(); } catch {} endPeerCall(p); cleanupPeerAudio(p); }
  peers.clear(); roster = [];
  try { hubConn && hubConn.close(); } catch {}
  try { hub && hub.destroy(); } catch {}
  try { peer && peer.destroy(); } catch {}
  hub = hubConn = hubMembers = null; peer = null; me.id = null;
}

function scheduleHub(ms){ clearTimeout(hubTimer); hubTimer = setTimeout(() => { hubTimer = null; claimHub(); }, ms ?? (400 + Math.random() * 1600)); }

function claimHub(){
  if (!peer || !me.id || hub || (hubConn && hubConn.open)) return;
  const myPeer = peer;
  const h = new Peer(PREFIX + room, PEER_OPTS);
  h.on('open', () => {
    if (peer !== myPeer) { h.destroy(); return; }
    hub = h; hubMembers = new Map();
    hubMembers.set(me.id, { name: profile.name, conn: null });
    hubBroadcast();
  });
  h.on('connection', hubAccept);
  h.on('error', err => {
    if (hub === h) return;
    try { h.destroy(); } catch {}
    if (peer !== myPeer) return;
    if (err.type === 'unavailable-id') joinHub();
    else scheduleHub(3000);
  });
  h.on('disconnected', () => { if (hub === h && !h.destroyed) setTimeout(() => { try { h.reconnect(); } catch {} }, 1000); });
}

// lado do anfitrião
function hubAccept(c){
  c.on('data', d => {
    c._seen = Date.now();
    if (!d || d.t !== 'join') return;
    const id = String(d.id);
    if (hubMembers.size >= ROOM_MAX && !hubMembers.has(id)) { try { c.send({ t: 'full' }); } catch {} setTimeout(() => c.close(), 500); return; }
    hubMembers.set(id, { name: String(d.name || '').slice(0, 24), conn: c });
    c._member = id;
    hubBroadcast();
  });
  c.on('close', () => { if (c._member && hubMembers && hubMembers.get(c._member)?.conn === c) { hubMembers.delete(c._member); hubBroadcast(); } });
  c.on('error', () => {});
}
function hubTick(){
  if (!hubMembers) return;
  let changed = false;
  for (const [id, m] of hubMembers) {
    if (!m.conn) continue;
    if (Date.now() - (m.conn._seen || 0) > 20000) { try { m.conn.close(); } catch {} hubMembers.delete(id); changed = true; continue; }
    if (m.conn.open) { try { m.conn.send({ t: 'ping' }); } catch {} }
  }
  if (changed) hubBroadcast();
}
function hubBroadcast(){
  if (!hubMembers) return;
  const list = [...hubMembers.entries()].map(([id, m]) => ({ id, name: m.name }));
  for (const m of hubMembers.values()) if (m.conn && m.conn.open) { try { m.conn.send({ t: 'roster', members: list }); } catch {} }
  onRoster(list);
}

// lado do participante
function joinHub(){
  if (!peer || !me.id) return;
  const c = peer.connect(PREFIX + room, { reliable: true });
  hubConn = c; c._start = Date.now(); c._seen = Date.now();
  c.on('open', () => { c._seen = Date.now(); c.send({ t: 'join', id: me.id, name: profile.name }); });
  c.on('data', d => {
    c._seen = Date.now();
    if (!d) return;
    if (d.t === 'roster' && Array.isArray(d.members)) onRoster(d.members.slice(0, ROOM_MAX));
    if (d.t === 'full') { setNet('off', `Servidor cheio (${ROOM_MAX} pessoas)`); toast(`Esse servidor já tem ${ROOM_MAX} pessoas conectadas`); }
  });
  c.on('close', () => { if (hubConn === c) { hubConn = null; scheduleHub(); } });
  c.on('error', () => {});
}

function onRoster(list){
  roster = list.map(m => ({ id: String(m.id), name: String(m.name || '').slice(0, 24) }));
  for (const m of roster) { if (m.id !== me.id) { const p = getPeer(m.id); if (!p.name) p.name = m.name; } }
  maintain();
  updateNet();
}

// abre a conexão com quem ainda não está ligado (só o lado com id menor inicia)
function maintain(){
  if (!peer || !me.id || peer.disconnected) return;
  const now = Date.now();
  for (const p of [...peers.values()]) {
    if (!p.conn || !p.conn.open) continue;
    if (now - (p.lastSeen || now) > 20000) { const c = p.conn; peerLeft(p); try { c.close(); } catch {} continue; }
    sendTo(p, { t: 'ping' });
  }
  if (myVoice) for (const p of livePeers()) if (p.voice === myVoice && !p.call) maybeCall(p);
  if (hub) hubTick();
  if (hubConn) {
    if (hubConn.open) { try { hubConn.send({ t: 'ping' }); } catch {} }
    const dead = hubConn.open ? now - hubConn._seen > 20000 : now - hubConn._start > 8000;
    if (dead) { const c = hubConn; hubConn = null; try { c.close(); } catch {} scheduleHub(); }
  }
  for (const m of roster) {
    if (m.id === me.id || me.id > m.id) continue;
    const p = getPeer(m.id);
    if (p.conn && (p.conn.open || p.connecting)) continue;
    p.connecting = true;
    setupData(peer.connect(m.id, { reliable: true }));
    setTimeout(() => { p.connecting = false; }, 8000);
  }
  if (!hub && !(hubConn && hubConn.open) && !hubTimer) scheduleHub();
}

function helloPayload(){
  return { t: 'hello', pv: PV, uid: me.uid, name: profile.name, color: profile.color, status: myStatus(), text: profile.text,
           inVoice: !!myVoice, voice: myVoice, mic: micOn, deaf, cam: camOn, screen: screenOn, viewers: watchers.size };
}
function statePayload(){
  return { t: 'state', inVoice: !!myVoice, voice: myVoice, mic: micOn, deaf, cam: camOn, screen: screenOn, viewers: watchers.size,
           status: myStatus(), text: profile.text, name: profile.name, color: profile.color };
}

function setupData(c){
  const p = getPeer(c.peer);
  if (p.conn && p.conn !== c && p.conn.open) { setTimeout(() => c.close(), 200); return; }
  p.conn = c;
  c.on('open', () => {
    p.connecting = false; p.lastSeen = Date.now();
    sendTo(p, helloPayload());
    if (profile.avatar) sendTo(p, { t: 'avatar', img: profile.avatar });
    if (srvCfg) sendTo(p, { t: 'scfg', cfg: srvCfg });
    sendSyncTo(p);
    if (screenOn) sendThumbTo(p);
  });
  c.on('data', d => onData(p, d));
  c.on('close', () => { if (p.conn === c) peerLeft(p); });
  c.on('error', () => { if (p.conn === c && !c.open) { p.conn = null; p.connecting = false; } });
}

function peerLeft(p){
  p.conn = null; p.connecting = false;
  if (p.hello) sysMsg(`<b>${esc(p.name || 'Alguém')}</b> saiu do servidor.`);
  if (myVoice && p.voice === myVoice) sfx('peerLeave');
  watchers.delete(p.id);
  endPeerCall(p);
  cleanupPeerAudio(p);
  peers.delete(p.id);
  typingNames.delete(p.id);
  if (p.uid) rememberMember(p.uid, p.name, p.color);
  renderAll();
}

function sendTo(p, o){ if (p.conn && p.conn.open) { try { p.conn.send(o); } catch {} } }
function broadcast(o){ for (const p of peers.values()) sendTo(p, o); }
function broadcastState(){ broadcast(statePayload()); renderAll(); }

// muda o canal de alguém e toca o som de entrada/saída quando é o meu canal
function setPeerVoice(p, v, quiet){
  const was = p.voice;
  p.voice = v;
  if (was === v) return;
  if (!quiet && myVoice) { if (v === myVoice) sfx('peerJoin'); else if (was === myVoice) sfx('peerLeave'); }
  if (v !== myVoice) { endPeerCall(p); watchers.delete(p.id); p.watching = false; }
}
function normVoice(d){
  if (typeof d.voice === 'string' && d.voice) return d.voice.slice(0, 24);
  return d.inVoice ? 'squad-1' : null;
}
function applyPresence(p, d){
  if (typeof d.name === 'string' && d.name.trim()) p.name = d.name.slice(0, 24);
  if (typeof d.color === 'string' && /^#[0-9a-f]{6}$/i.test(d.color)) p.color = d.color; else if (d.color === null) p.color = null;
  if (['online', 'idle', 'dnd'].includes(d.status)) p.status = d.status;
  if (typeof d.text === 'string') p.text = d.text.slice(0, 60);
  const wasLive = p.screen;
  Object.assign(p, { mic: d.mic !== false, deaf: !!d.deaf, cam: !!d.cam, screen: !!d.screen, viewers: Math.max(0, d.viewers | 0) });
  if (!p.screen) { p.watching = false; p.thumb = null; }
  return wasLive;
}

// servidor: canais sincronizados. Vale a versão mais nova (e, empatando, a de quem tem o maior id)
function newerCfg(a, b){ return !b || a.rev > b.rev || (a.rev === b.rev && String(a.by) > String(b.by)); }
function cleanCfg(c){
  if (!c || !Array.isArray(c.channels)) return null;
  const chans = c.channels.slice(0, 60).map(x => ({
    id: String(x.id || '').slice(0, 24), type: x.type === 'voice' ? 'voice' : 'text', name: String(x.name || '').slice(0, 32) || 'canal',
    limit: x.type === 'voice' ? clamp(x.limit | 0 || VOICE_MAX, 2, VOICE_MAX) : undefined
  })).filter(x => x.id);
  if (!chans.some(x => x.type === 'text')) return null;
  return { name: String(c.name || 'Servidor').slice(0, 32), rev: Math.max(0, c.rev | 0), by: String(c.by || '').slice(0, 40), channels: chans };
}
function adoptCfg(c){
  srvCfg = c;
  store.set('rs-srvcfg-' + room, c);
  const s = servers.find(x => x.code === room);
  if (s && s.name !== c.name) { s.name = c.name; saveServers(); }
  if (view.type === 'text' && !chById(view.id)) openText(textChannels()[0].id);
  if (view.type === 'voice' && !chById(view.id)) openText(textChannels()[0].id);
  if (myVoice && !chById(myVoice)) leaveVoice();
  renderAll();
}
function changeCfg(fn){
  const c = JSON.parse(JSON.stringify(srvCfg));
  fn(c);
  c.rev = (srvCfg.rev | 0) + 1; c.by = me.uid;
  const clean = cleanCfg(c);
  if (!clean) return toast('Não dá: o servidor precisa ter pelo menos um canal de texto');
  adoptCfg(clean);
  broadcast({ t: 'scfg', cfg: clean });
}

const typingNames = new Map();
function onData(p, d){
  p.lastSeen = Date.now();
  if (!d || typeof d !== 'object' || d.t === 'ping') return;
  switch (d.t) {
    case 'bye': { const c = p.conn; peerLeft(p); try { c && c.close(); } catch {} return; }
    case 'hello': {
      const first = !p.hello;
      p.hello = true; p.pv = d.pv | 0 || 1;
      p.uid = String(d.uid || p.id).slice(0, 40);
      p.vol = store.get('rs-vol-' + p.uid, 1); p.svol = store.get('rs-svol-' + p.uid, 1); p.lmute = store.get('rs-lmute-' + p.uid, false);
      applyPresence(p, d);
      setPeerVoice(p, normVoice(d), !first);
      rememberMember(p.uid, p.name, p.color);
      if (first) sysMsg(`<b>${esc(p.name)}</b> entrou no servidor.`);
      renderAll(); maybeCall(p);
      break;
    }
    case 'state': {
      const wasLive = applyPresence(p, d);
      setPeerVoice(p, normVoice(d));
      if (!wasLive && p.screen && myVoice && p.voice === myVoice) sfx('live');
      rememberMember(p.uid, p.name, p.color);
      renderAll(); maybeCall(p);
      break;
    }
    case 'avatar': {
      if (d.img === null) p.avatar = null;
      else if (typeof d.img === 'string' && d.img.length < 200000 && /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(d.img)) p.avatar = d.img;
      renderAll();
      break;
    }
    case 'scfg': {
      const c = cleanCfg(d.cfg);
      if (c && newerCfg(c, srvCfg)) adoptCfg(c);
      else if (c && srvCfg && newerCfg(srvCfg, c)) sendTo(p, { t: 'scfg', cfg: srvCfg });
      break;
    }
    case 'msg': onMsgUpsert(p, d.m); break;
    case 'sync': onSync(p, d); break;
    case 'typing': {
      clearTimeout(typingNames.get(p.id)?.timer);
      typingNames.set(p.id, { ch: String(d.ch || 'lobby'), timer: setTimeout(() => { typingNames.delete(p.id); renderTyping(); }, 3500) });
      renderTyping();
      break;
    }
    case 'fq': onFileRequest(p, d); break;
    case 'fc': onFileChunk(p, d); break;
    case 'fn': onFileMissing(p, d); break;
    case 'watch': onWatch(p, !!d.on, d.q | 0); break;
    case 'thumb': if (typeof d.img === 'string' && d.img.length < 120000 && /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(d.img)) { p.thumb = d.img; renderStage(); } break;
    case 'qlimit': p.qLimit = ['bandwidth', 'cpu'].includes(d.v) ? d.v : null; break;
    case 'mids': {
      p.mids = { au: d.au != null ? String(d.au) : null, cam: String(d.cam), screen: String(d.screen), sa: d.sa != null ? String(d.sa) : null };
      mapRemote(p); renderAll();
      break;
    }
  }
}

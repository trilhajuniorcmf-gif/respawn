// Respawn — conexão entre os computadores (sem servidor próprio)
// Cada pessoa tem seu próprio id. Quem chega primeiro também abre o "anfitrião"
// do servidor (id fixo = código), que só serve de lista de presença.
// Se o anfitrião sair, outra pessoa assume sozinha.
'use strict';
// Cada servidor tem a sua própria conexão (um "Room"). Ficam ligados no máximo dois:
// o que está aberto na tela (CR) e o da chamada de voz (VR), que continua ligado
// enquanto você dá uma olhada em outro servidor.
const rooms = new Map();   // código -> conexão com aquele servidor

function setNet(state, txt){
  $('sdot').className = 'sdot' + (state === 'on' ? ' on' : state === 'off' ? ' off' : '');
  $('statusTxt').textContent = txt;
}
function roomNet(R, state, txt){ if (R === CR) setNet(state, txt); }
function updateNet(){
  if (!CR || !CR.peer || !CR.myId) return;
  setNet('on', `Conectado · ${1 + livePeers().length}/${ROOM_MAX}`);
}

function makeRoom(code){
  const R = {
    code, peer: null, hub: null, hubConn: null, hubMembers: null, hubTimer: null, maintTimer: null,
    roster: [], peers: new Map(), myId: null, unread: 0, mentions: 0,
    srvCfg: cleanCfg(store.get('rs-srvcfg-' + code, null)) || defaultSrvCfg(servers.find(s => s.code === code)?.name),
    known: store.get('rs-known-' + code, {})
  };
  rooms.set(code, R);
  return R;
}

function roomConnect(R){
  roomDisconnect(R, true);
  roomNet(R, 'wait', 'Conectando…');
  const p = new Peer(PEER_OPTS);
  R.peer = p;
  p.on('open', id => { if (R.peer !== p) return; R.myId = id; roomNet(R, 'wait', 'Entrando no servidor…'); claimHub(R); });
  p.on('connection', c => { if (R.peer === p) setupData(R, c); });
  p.on('call', c => { if (R.peer === p) onIncomingCall(R, c); else c.close(); });
  p.on('disconnected', () => { if (R.peer === p && !p.destroyed) setTimeout(() => { try { p.reconnect(); } catch {} }, 1000); });
  p.on('error', err => {
    if (R.peer !== p) return;
    if (err.type === 'peer-unavailable') {
      const m = /peer\s+(\S+)/i.exec(err.message || '');
      const who = m ? m[1] : '';
      if (who === PREFIX + R.code) scheduleHub(R);
      else if (R.peers.has(who)) R.peers.get(who).connecting = false;
    } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
      roomNet(R, 'off', 'Sem internet — tentando de novo…');
    } else if (err.type === 'browser-incompatible') {
      roomNet(R, 'off', 'Navegador sem suporte.');
    }
  });
  clearInterval(R.maintTimer);
  R.maintTimer = setInterval(() => maintain(R), 3000);
}

// desliga a conexão com um servidor (keep = vai ligar de novo em seguida)
function roomDisconnect(R, keep){
  clearInterval(R.maintTimer); clearTimeout(R.hubTimer); R.hubTimer = null;
  for (const p of R.peers.values()) { try { if (!keep && p.conn && p.conn.open) p.conn.send({ t: 'bye' }); } catch {} try { p.conn && p.conn.close(); } catch {} endPeerCall(p); cleanupPeerAudio(p); watchers.delete(p.id); }
  R.peers.clear(); R.roster = [];
  try { R.hubConn && R.hubConn.close(); } catch {}
  try { R.hub && R.hub.destroy(); } catch {}
  try { R.peer && R.peer.destroy(); } catch {}
  R.hub = R.hubConn = R.hubMembers = null; R.peer = null; R.myId = null;
  if (!keep) rooms.delete(R.code);
}
// servidor que não está na tela nem na chamada não precisa ficar ligado
function dropIdleRooms(){ for (const R of [...rooms.values()]) if (R !== CR && R !== VR) roomDisconnect(R); renderRail(); }

function scheduleHub(R, ms){ clearTimeout(R.hubTimer); R.hubTimer = setTimeout(() => { R.hubTimer = null; claimHub(R); }, ms ?? (400 + Math.random() * 1600)); }

function claimHub(R){
  if (!R.peer || !R.myId || R.hub || (R.hubConn && R.hubConn.open)) return;
  const myPeer = R.peer;
  const h = new Peer(PREFIX + R.code, PEER_OPTS);
  h.on('open', () => {
    if (R.peer !== myPeer) { h.destroy(); return; }
    R.hub = h; R.hubMembers = new Map();
    R.hubMembers.set(R.myId, { name: profile.name, conn: null });
    hubBroadcast(R);
  });
  h.on('connection', c => hubAccept(R, c));
  h.on('error', err => {
    if (R.hub === h) return;
    try { h.destroy(); } catch {}
    if (R.peer !== myPeer) return;
    if (err.type === 'unavailable-id') joinHub(R);
    else scheduleHub(R, 3000);
  });
  h.on('disconnected', () => { if (R.hub === h && !h.destroyed) setTimeout(() => { try { h.reconnect(); } catch {} }, 1000); });
}

// lado do anfitrião
function hubAccept(R, c){
  c.on('data', d => {
    c._seen = Date.now();
    if (!d || d.t !== 'join' || !R.hubMembers) return;
    const id = String(d.id);
    if (R.hubMembers.size >= ROOM_MAX && !R.hubMembers.has(id)) { try { c.send({ t: 'full' }); } catch {} setTimeout(() => c.close(), 500); return; }
    R.hubMembers.set(id, { name: String(d.name || '').slice(0, 24), conn: c });
    c._member = id;
    hubBroadcast(R);
  });
  c.on('close', () => { if (c._member && R.hubMembers && R.hubMembers.get(c._member)?.conn === c) { R.hubMembers.delete(c._member); hubBroadcast(R); } });
  c.on('error', () => {});
}
function hubTick(R){
  if (!R.hubMembers) return;
  let changed = false;
  for (const [id, m] of R.hubMembers) {
    if (!m.conn) continue;
    if (Date.now() - (m.conn._seen || 0) > 20000) { try { m.conn.close(); } catch {} R.hubMembers.delete(id); changed = true; continue; }
    if (m.conn.open) { try { m.conn.send({ t: 'ping' }); } catch {} }
  }
  if (changed) hubBroadcast(R);
}
function hubBroadcast(R){
  if (!R.hubMembers) return;
  const list = [...R.hubMembers.entries()].map(([id, m]) => ({ id, name: m.name }));
  for (const m of R.hubMembers.values()) if (m.conn && m.conn.open) { try { m.conn.send({ t: 'roster', members: list }); } catch {} }
  onRoster(R, list);
}

// lado do participante
function joinHub(R){
  if (!R.peer || !R.myId) return;
  const c = R.peer.connect(PREFIX + R.code, { reliable: true });
  R.hubConn = c; c._start = Date.now(); c._seen = Date.now();
  c.on('open', () => { c._seen = Date.now(); c.send({ t: 'join', id: R.myId, name: profile.name }); });
  c.on('data', d => {
    c._seen = Date.now();
    if (!d) return;
    if (d.t === 'roster' && Array.isArray(d.members)) onRoster(R, d.members.slice(0, ROOM_MAX));
    if (d.t === 'full') { roomNet(R, 'off', `Servidor cheio (${ROOM_MAX} pessoas)`); if (R === CR) toast(`Esse servidor já tem ${ROOM_MAX} pessoas conectadas`); }
  });
  c.on('close', () => { if (R.hubConn === c) { R.hubConn = null; scheduleHub(R); } });
  c.on('error', () => {});
}

function onRoster(R, list){
  R.roster = list.map(m => ({ id: String(m.id), name: String(m.name || '').slice(0, 24) }));
  for (const m of R.roster) { if (m.id !== R.myId) { const p = getPeer(m.id, R); if (!p.name) p.name = m.name; } }
  maintain(R);
  if (R === CR) updateNet();
}

// abre a conexão com quem ainda não está ligado (só o lado com id menor inicia)
function maintain(R){
  if (!R.peer || !R.myId || R.peer.disconnected) return;
  const now = Date.now();
  for (const p of [...R.peers.values()]) {
    if (!p.conn || !p.conn.open) continue;
    if (now - (p.lastSeen || now) > 20000) { const c = p.conn; peerLeft(p); try { c.close(); } catch {} continue; }
    sendTo(p, { t: 'ping' });
  }
  if (myVoice && R === VR) for (const p of R.peers.values()) if (p.conn && p.conn.open && p.hello && p.voice === myVoice && !p.call) maybeCall(p);
  if (R.hub) hubTick(R);
  if (R.hubConn) {
    if (R.hubConn.open) { try { R.hubConn.send({ t: 'ping' }); } catch {} }
    const dead = R.hubConn.open ? now - R.hubConn._seen > 20000 : now - R.hubConn._start > 8000;
    if (dead) { const c = R.hubConn; R.hubConn = null; try { c.close(); } catch {} scheduleHub(R); }
  }
  for (const m of R.roster) {
    if (m.id === R.myId || R.myId > m.id) continue;
    const p = getPeer(m.id, R);
    if (p.conn && (p.conn.open || p.connecting)) continue;
    p.connecting = true;
    setupData(R, R.peer.connect(m.id, { reliable: true }));
    setTimeout(() => { p.connecting = false; }, 8000);
  }
  if (!R.hub && !(R.hubConn && R.hubConn.open) && !R.hubTimer) scheduleHub(R);
}

function voiceFields(R){
  const here = R === VR && !!myVoice;
  return { inVoice: here, voice: here ? myVoice : null, mic: micOn, deaf, cam: here && camOn, screen: here && screenOn, viewers: here ? watchers.size : 0 };
}
function helloPayload(R){
  return Object.assign({ t: 'hello', pv: PV, uid: me.uid, name: profile.name, color: profile.color, status: myStatus(), text: profile.text }, voiceFields(R));
}
function statePayload(R){
  return Object.assign({ t: 'state', status: myStatus(), text: profile.text, name: profile.name, color: profile.color }, voiceFields(R));
}

function setupData(R, c){
  const p = getPeer(c.peer, R);
  if (p.conn && p.conn !== c && p.conn.open) { setTimeout(() => c.close(), 200); return; }
  p.conn = c;
  c.on('open', () => {
    p.connecting = false; p.lastSeen = Date.now();
    sendTo(p, helloPayload(R));
    if (profile.avatar) sendTo(p, { t: 'avatar', img: profile.avatar });
    if (R.srvCfg) sendTo(p, { t: 'scfg', cfg: R.srvCfg });
    sendSyncTo(p);
    if (screenOn && R === VR) sendThumbTo(p);
  });
  c.on('data', d => onData(p, d));
  c.on('close', () => { if (p.conn === c) peerLeft(p); });
  c.on('error', () => { if (p.conn === c && !c.open) { p.conn = null; p.connecting = false; } });
}

function peerLeft(p){
  const R = p.room;
  p.conn = null; p.connecting = false;
  if (p.hello && R === CR) sysMsg(`<b>${esc(p.name || 'Alguém')}</b> saiu do servidor.`);
  if (myVoice && R === VR && p.voice === myVoice) sfx('peerLeave');
  watchers.delete(p.id);
  endPeerCall(p);
  cleanupPeerAudio(p);
  R.peers.delete(p.id);
  typingNames.delete(p.id);
  if (p.uid) rememberMember(p.uid, p.name, p.color, R);
  renderAll();
}

function sendTo(p, o){ if (p.conn && p.conn.open) { try { p.conn.send(o); } catch {} } }
function broadcastIn(R, o){ if (R) for (const p of R.peers.values()) sendTo(p, o); }
const broadcast = o => broadcastIn(CR, o);           // chat e canais: servidor aberto
const vbroadcast = o => broadcastIn(VR, o);          // transmissão: servidor da chamada
function broadcastState(){ for (const R of rooms.values()) broadcastIn(R, statePayload(R)); renderAll(); }

// muda o canal de alguém e toca o som de entrada/saída quando é o meu canal
function setPeerVoice(p, v, quiet){
  const was = p.voice;
  p.voice = v;
  if (was === v) return;
  const mine = p.room === VR && !!myVoice;
  if (!quiet && mine) { if (v === myVoice) sfx('peerJoin'); else if (was === myVoice) sfx('peerLeave'); }
  if (!mine || v !== myVoice) { endPeerCall(p); watchers.delete(p.id); p.watching = false; }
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
function adoptCfg(R, c){
  R.srvCfg = c;
  store.set('rs-srvcfg-' + R.code, c);
  const s = servers.find(x => x.code === R.code);
  if (s && s.name !== c.name) { s.name = c.name; saveServers(); renderRail(); }
  if (R === CR) {
    srvCfg = c;
    if (view.type === 'text' && !chById(view.id)) openText(textChannels()[0].id);
    if (view.type === 'voice' && !chById(view.id)) openText(textChannels()[0].id);
  }
  if (R === VR && myVoice && !c.channels.some(x => x.id === myVoice && x.type === 'voice')) leaveVoice();
  renderAll();
}
function changeCfg(fn){
  const c = JSON.parse(JSON.stringify(srvCfg));
  fn(c);
  c.rev = (srvCfg.rev | 0) + 1; c.by = me.uid;
  const clean = cleanCfg(c);
  if (!clean) return toast('Não dá: o servidor precisa ter pelo menos um canal de texto');
  adoptCfg(CR, clean);
  broadcast({ t: 'scfg', cfg: clean });
}

const typingNames = new Map();
function onData(p, d){
  p.lastSeen = Date.now();
  if (!d || typeof d !== 'object' || d.t === 'ping') return;
  const R = p.room, shown = R === CR;
  switch (d.t) {
    case 'bye': { const c = p.conn; peerLeft(p); try { c && c.close(); } catch {} return; }
    case 'hello': {
      const first = !p.hello;
      p.hello = true; p.pv = d.pv | 0 || 1;
      p.uid = String(d.uid || p.id).slice(0, 40);
      p.vol = store.get('rs-vol-' + p.uid, 1); p.svol = store.get('rs-svol-' + p.uid, 1); p.lmute = store.get('rs-lmute-' + p.uid, false);
      applyPresence(p, d);
      setPeerVoice(p, normVoice(d), !first);
      rememberMember(p.uid, p.name, p.color, R);
      if (first && shown) sysMsg(`<b>${esc(p.name)}</b> entrou no servidor.`);
      renderAll(); maybeCall(p);
      break;
    }
    case 'state': {
      const wasLive = applyPresence(p, d);
      setPeerVoice(p, normVoice(d));
      if (!wasLive && p.screen && myVoice && R === VR && p.voice === myVoice) sfx('live');
      rememberMember(p.uid, p.name, p.color, R);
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
      if (c && newerCfg(c, R.srvCfg)) adoptCfg(R, c);
      else if (c && R.srvCfg && newerCfg(R.srvCfg, c)) sendTo(p, { t: 'scfg', cfg: R.srvCfg });
      break;
    }
    case 'msg': if (shown) onMsgUpsert(p, d.m); else bgMsg(R, p, d.m); break;
    case 'sync': if (shown) onSync(p, d); else bgSync(R, p, d); break;
    case 'typing': {
      if (!shown) break;
      clearTimeout(typingNames.get(p.id)?.timer);
      typingNames.set(p.id, { ch: String(d.ch || 'lobby'), timer: setTimeout(() => { typingNames.delete(p.id); renderTyping(); }, 3500) });
      renderTyping();
      break;
    }
    case 'fq': onFileRequest(p, d); break;
    case 'fc': if (shown) onFileChunk(p, d); break;
    case 'fn': if (shown) onFileMissing(p, d); break;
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

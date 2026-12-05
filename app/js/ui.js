// Respawn — interface: servidores, canais, voz, membros, perfis, configurações e integração com o app
'use strict';

// ======================= servidores (barra da esquerda) =======================
function srvInitials(name){
  const w = String(name || '?').trim().split(/\s+/).filter(Boolean);
  return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || '?').slice(0, 2)).toUpperCase();
}
function renderRail(){
  $('srvList').innerHTML = servers.map(s => {
    const R = rooms.get(s.code), call = VR && VR.code === s.code && myVoice;
    const badge = R && R !== CR && R.unread ? `<span class="srv-badge${R.mentions ? ' ment' : ''}">${R.mentions || (R.unread > 99 ? '99+' : R.unread)}</span>` : '';
    const tip = s.name + (call ? ' — você está na voz aqui' : '');
    return `<div class="srv-wrap"><button class="srv cut${s.code === room ? ' on' : ''}${call ? ' call' : ''}" data-code="${esc(s.code)}" title="${esc(tip)}">${esc(srvInitials(s.name))}</button>${call ? '<span class="srv-call" title="Você está na voz aqui">🔊</span>' : ''}${badge}</div>`;
  }).join('');
  $('srvList').querySelectorAll('.srv').forEach(b => {
    b.onclick = () => enterRoom(b.dataset.code);
    b.oncontextmenu = e => { e.preventDefault(); serverMenu(b.dataset.code, e.clientX, e.clientY); };
  });
}
function serverMenu(code, x, y){
  const s = servers.find(v => v.code === code);
  openMenu(x, y, [
    { label: '🔗 Copiar código de convite', act: () => copyInvite(code) },
    code === room ? { label: '✏️ Renomear servidor', act: renameServer } : null,
    code === room ? { label: '＃ Criar canal de texto', act: () => channelDialog(null, 'text') } : null,
    code === room ? { label: '🎮 Criar canal de voz', act: () => channelDialog(null, 'voice') } : null,
    { sep: true },
    { label: '🚪 Sair do servidor', danger: true, act: () => leaveServer(code, s?.name) }
  ]);
}
function copyInvite(code){
  navigator.clipboard?.writeText(code || room).then(() => toast('Código de convite copiado — manda pra galera!')).catch(() => toast('Código: ' + (code || room)));
}
async function renameServer(){
  const r = await dlg('Renomear servidor', `<div class="field"><label>Nome do servidor</label><input id="dName" maxlength="32" value="${esc(srvCfg.name)}"></div>`, 'Salvar');
  if (!r.ok) return;
  const name = $('dName').value.trim(); if (!name) return;
  changeCfg(c => { c.name = name; });
  renderRail();
}
async function leaveServer(code, name){
  if (!(await confirmDlg('Sair do servidor', `Sair de "${name || code}"? Você pode voltar depois com o código <b>${esc(code)}</b>.`, 'Sair'))) return;
  servers = servers.filter(s => s.code !== code); saveServers();
  if (VR && VR.code === code) leaveVoice();
  const R = rooms.get(code);
  if (code === room) {
    if (R) roomDisconnect(R);
    CR = null; room = ''; srvCfg = null; msgs.clear(); peers = new Map();
    if (servers.length) enterRoom(servers[0].code); else showWelcome();
  } else if (R && R !== VR) roomDisconnect(R);
  renderRail();
}

// adicionar servidor
let smMode = 'create';
$('srvAdd').onclick = () => { smMode = 'create'; paintSm(); $('srvModal').classList.remove('hide'); setTimeout(() => $('smName').focus(), 50); };
$('smTabs').querySelectorAll('.tab').forEach(t => t.onclick = () => { smMode = t.dataset.m; paintSm(); });
function paintSm(){
  $('smTabs').querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.m === smMode));
  $('smCreate').classList.toggle('hidden', smMode !== 'create'); $('smJoin').classList.toggle('hidden', smMode !== 'join');
  $('smGo').textContent = smMode === 'create' ? 'Criar' : 'Entrar';
}
$('smCancel').onclick = () => $('srvModal').classList.add('hide');
$('srvModal').addEventListener('mousedown', e => { if (e.target === $('srvModal')) $('srvModal').classList.add('hide'); });
$('smGo').onclick = () => {
  if (smMode === 'create') { const n = $('smName').value.trim(); if (!n) return toast('Dê um nome ao servidor'); createServer(n); }
  else { const c = normCode($('smCode').value); if (c.length < 4) return toast('Código inválido'); joinServer(c); }
  $('srvModal').classList.add('hide'); $('smName').value = ''; $('smCode').value = '';
};
[$('smName'), $('smCode')].forEach(i => i.onkeydown = e => { if (e.key === 'Enter') $('smGo').click(); });
function createServer(name){
  const slug = name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'servidor';
  const code = slug + '-' + rid(6);
  const c = defaultSrvCfg(name); c.rev = 1; c.by = me.uid;
  store.set('rs-srvcfg-' + code, c);
  servers.push({ code, name }); saveServers();
  enterRoom(code).then(() => setTimeout(() => toast('Servidor criado! Clique em 👤＋ no topo para copiar o convite.'), 400));
}
function joinServer(code){
  if (!servers.some(s => s.code === code)) { servers.push({ code, name: code }); saveServers(); }
  enterRoom(code);
}

async function enterRoom(code){
  code = normCode(code); if (!code) return;
  if (room === code && CR && CR.peer) return;
  // a chamada continua: o servidor dela fica ligado em segundo plano enquanto você olha outro
  room = code; store.set('rs-active', code);
  if (!servers.some(s => s.code === code)) { servers.push({ code, name: code }); saveServers(); }
  CR = rooms.get(code) || makeRoom(code);
  CR.unread = CR.mentions = 0;
  peers = CR.peers; known = CR.known; srvCfg = CR.srvCfg;
  typingNames.forEach(t => clearTimeout(t.timer)); typingNames.clear();
  replyTo = null; editingId = null;
  dropIdleRooms();
  await loadRoomMessages();
  if (room !== code) return;            // trocou de novo enquanto carregava
  const lastCh = store.get('rs-lastch-' + code, 'lobby');
  view = { type: 'text', id: chById(lastCh)?.type === 'text' ? lastCh : textChannels()[0].id };
  readMarkAt = lastRead[view.id] || 0;
  $('welcome').classList.add('hide');
  renderAll(); renderView(); renderRail();
  if (!CR.peer) roomConnect(CR); else updateNet();
  // manda o histórico para quem já estava ligado (as mensagens que chegaram em segundo plano estão no banco)
  for (const p of livePeers()) sendSyncTo(p);
}

// ======================= canais =======================
function renderChannels(){
  if (!srvCfg) { $('channels').innerHTML = ''; return; }
  $('srvName').textContent = srvCfg.name;
  const stats = chanStats();
  let h = `<div class="cat"><span>Canais de texto</span><button data-new="text" title="Criar canal de texto">＋</button></div>`;
  for (const c of textChannels()) {
    const s = stats[c.id], on = view.type === 'text' && view.id === c.id;
    h += `<button class="ch${on ? ' active' : ''}${s && !on ? ' unread' : ''}" data-text="${esc(c.id)}"><span class="ic">#</span><span class="nm">${esc(c.name)}</span>${s && s.mentions && !on ? `<span class="badge">${s.mentions}</span>` : ''}<span class="gear" data-edit-ch="${esc(c.id)}" title="Editar canal">⚙</span></button>`;
  }
  h += `<div class="cat"><span>Canais de voz</span><button data-new="voice" title="Criar canal de voz">＋</button></div>`;
  for (const c of voiceChannels()) {
    const users = [];
    if (vHere() === c.id) users.push({ key: 'me', uid: me.uid, mic: micOn, deaf, cam: camOn, screen: screenOn });
    for (const p of livePeers()) if (p.voice === c.id) users.push({ key: p.id, uid: p.uid, mic: p.mic, deaf: p.deaf, cam: p.cam, screen: p.screen, lmute: p.lmute });
    const lim = c.limit || VOICE_MAX;
    const on = view.type === 'voice' && view.id === c.id;
    h += `<button class="ch${on ? ' active' : ''}" data-voice="${esc(c.id)}" title="${vHere() === c.id ? 'Abrir o canal' : 'Entrar em ' + esc(c.name)}"><span class="ic">🎮</span><span class="nm">${esc(c.name)}</span><span class="cnt">${users.length ? users.length + '/' + lim : ''}</span><span class="gear" data-edit-ch="${esc(c.id)}" title="Editar canal">⚙</span></button>`;
    h += '<div class="voice-users">' + users.map(u => {
      const usr = userOf(u.uid);
      return `<div class="vu" data-user="${esc(u.uid)}">${avatarHtml(usr, 22, { speak: u.key })}<span class="nm">${esc(usr.name)}</span><span class="flags">${u.screen ? '<span class="live-tag">AO VIVO</span>' : ''}${u.cam ? '📷' : ''}${u.lmute ? '🔕' : ''}${u.deaf ? '🎧' : u.mic ? '' : '🔇'}</span></div>`;
    }).join('') + '</div>';
  }
  $('channels').innerHTML = h;
  paintSpeaking();
}
$('channels').addEventListener('click', e => {
  const t = e.target;
  const ed = t.closest('[data-edit-ch]'); if (ed) { e.stopPropagation(); channelDialog(ed.dataset.editCh); return; }
  const nw = t.closest('[data-new]'); if (nw) { channelDialog(null, nw.dataset.new); return; }
  const u = t.closest('[data-user]'); if (u) { openProfile(u.dataset.user, u); return; }
  const tx = t.closest('[data-text]'); if (tx) { openText(tx.dataset.text); closeDrawer(); return; }
  const vc = t.closest('[data-voice]'); if (vc) { if (vHere() === vc.dataset.voice) openVoice(vc.dataset.voice); else joinVoice(vc.dataset.voice); closeDrawer(); }
});
$('channels').addEventListener('contextmenu', e => {
  const ch = e.target.closest('[data-text],[data-voice]'); if (!ch) return;
  e.preventDefault();
  const id = ch.dataset.text || ch.dataset.voice;
  openMenu(e.clientX, e.clientY, [
    ch.dataset.text ? { label: '✔ Marcar como lido', act: () => { const l = chanMsgs(id); if (l.length) { lastRead[id] = l[l.length - 1].ts; store.set('rs-read-' + room, lastRead); renderChannels(); } } } : null,
    { label: '⚙ Editar canal', act: () => channelDialog(id) }
  ]);
});
async function channelDialog(id, type){
  const c = id ? chById(id) : { type, name: '', limit: VOICE_MAX };
  if (!c) return;
  const isVoice = c.type === 'voice';
  const r = await dlg(id ? 'Editar canal' : (isVoice ? 'Criar canal de voz' : 'Criar canal de texto'),
    `<div class="field"><label>Nome do canal</label><input id="dName" maxlength="32" value="${esc(c.name)}" placeholder="${isVoice ? 'Ex.: Ranked' : 'Ex.: memes'}"></div>` +
    (isVoice ? `<div class="field"><label>Limite de pessoas <span class="val" id="dLimV">${c.limit || VOICE_MAX}</span></label><input type="range" id="dLim" min="2" max="${VOICE_MAX}" value="${c.limit || VOICE_MAX}" style="width:100%;accent-color:var(--accent)"></div>` : ''),
    id ? 'Salvar' : 'Criar', { danger: id ? 'Apagar canal' : null, onOpen: () => { const l = $('dLim'); if (l) l.oninput = () => $('dLimV').textContent = l.value; } });
  if (r.danger) {
    if (!isVoice && textChannels().length <= 1) return toast('O servidor precisa ter pelo menos um canal de texto');
    if (!(await confirmDlg('Apagar canal', `Apagar o canal <b>${esc(c.name)}</b> para todo mundo?`, 'Apagar'))) return;
    changeCfg(cf => { cf.channels = cf.channels.filter(x => x.id !== id); });
    return;
  }
  if (!r.ok) return;
  const name = $('dName').value.trim().replace(/\s+/g, isVoice ? ' ' : '-').slice(0, 32);
  if (!name) return;
  const limit = isVoice ? +$('dLim').value : undefined;
  if (id) changeCfg(cf => { const x = cf.channels.find(v => v.id === id); if (x) { x.name = name; if (isVoice) x.limit = limit; } });
  else {
    const nid = rid(8);
    changeCfg(cf => { cf.channels.push({ id: nid, type: isVoice ? 'voice' : 'text', name, limit }); });
    if (!isVoice) openText(nid);
  }
}
$('srvHead').onclick = e => {
  if (!room) return;
  const r = $('srvHead').getBoundingClientRect();
  openMenu(r.left + 8, r.bottom + 4, [
    { label: '👤 Convidar pessoas', sub: 'Copia o código do servidor', act: () => copyInvite(room) },
    { label: '✏️ Renomear servidor', act: renameServer },
    { label: '＃ Criar canal de texto', act: () => channelDialog(null, 'text') },
    { label: '🎮 Criar canal de voz', act: () => channelDialog(null, 'voice') },
    { sep: true },
    { label: '🚪 Sair do servidor', danger: true, act: () => leaveServer(room, srvCfg?.name) }
  ], r.width - 16);
};
$('invBtn').onclick = () => copyInvite(room);
$('memBtn').onclick = () => { cfg.members = !cfg.members; saveCfg(); applyLook(); };

// ======================= vistas (texto / voz) =======================
function openText(id){
  if (!chById(id)) return;
  if (editingId) editingId = null;
  view = { type: 'text', id };
  store.set('rs-lastch-' + room, id);
  readMarkAt = lastRead[id] || 0;
  setReply(null);
  renderView();
  if (appFocused) markRead();
  renderChannels();
}
function openVoice(id){
  view = { type: 'voice', id };
  renderView(); renderChannels();
}
function renderView(){
  const isText = view.type === 'text';
  const c = chById(view.id);
  $('textView').classList.toggle('hidden', !isText);
  $('voiceView').classList.toggle('hidden', isText);
  $('mhIcon').textContent = isText ? '#' : '🎮';
  $('mhName').textContent = c ? c.name : '';
  $('mhTopic').textContent = isText ? '' : (vHere() === view.id ? `${voiceCount(view.id)}/${c?.limit || VOICE_MAX} na voz` : '');
  document.body.classList.toggle('voice-view', !isText);
  if (isText) {
    $('input').placeholder = c ? `Conversar em #${c.name}` : '';
    renderMessages(); renderTyping();
    setTimeout(() => { if (!isTouch) $('input').focus(); }, 30);
  } else renderStage();
  applyLook();
}
const isTouch = matchMedia('(pointer:coarse)').matches;

// ======================= palco da voz =======================
let focusKey = null, autoFocus = true;
const tileEls = new Map();
function tileFor(key){
  let t = tileEls.get(key);
  if (!t) {
    t = document.createElement('div');
    t.className = 'tile';
    t.innerHTML = `<span class="av tile-av"></span><video autoplay playsinline muted></video><div class="label"></div><div class="qbadge hidden"></div><div class="watch hidden"></div>
      <div class="tools"><span class="volw hidden" title="Volume">🔉<input type="range" min="0" max="2" step="0.05"><b class="vv"></b></span><button data-act="squal" class="hidden" title="Qualidade da transmissão">⚙ Qualidade</button><button data-act="unwatch" class="hidden" title="Parar de assistir">⏹ Parar</button><button data-act="cams" class="hidden" title="Mostrar ou esconder as câmeras por cima da transmissão">👥 Câmeras</button><button data-act="cinema" class="hidden" title="Modo cinema (Esc sai)">🎬 Cinema</button><button data-act="pin" title="Destacar">📌</button><button data-act="fs" title="Tela cheia">⛶</button></div>`;
    t.querySelector('[data-act="cinema"]').onclick = e => { e.stopPropagation(); setCinema(!document.body.classList.contains('cinema'), key); };
    t.querySelector('[data-act="cams"]').onclick = e => { e.stopPropagation(); camFloat.on = !camFloat.on; saveCamFloat(); renderStage(); };
    t.querySelector('[data-act="pin"]').onclick = e => { e.stopPropagation(); focusKey = focusKey === key ? null : key; autoFocus = false; renderStage(); };
    t.querySelector('[data-act="fs"]').onclick = e => { e.stopPropagation(); document.fullscreenElement ? document.exitFullscreen() : t.requestFullscreen?.().catch(() => {}); };
    t.querySelector('[data-act="squal"]').onclick = e => {
      e.stopPropagation();
      const r = e.currentTarget.getBoundingClientRect();
      if (key === 'scr:me') openStreamQuality(r.left, r.bottom + 4);
      else { const p = peers.get(key.slice(4)); if (p) openViewerQuality(p, r.left, r.bottom + 4); }
    };
    t.querySelector('[data-act="unwatch"]').onclick = e => { e.stopPropagation(); const p = peers.get(key.slice(4)); if (p) watchStream(p, false); };
    t.ondblclick = e => { if (e.target.closest('.tools,.watch,.camfloat')) return; document.fullscreenElement ? document.exitFullscreen() : t.requestFullscreen?.().catch(() => {}); };
    tileEls.set(key, t);
  }
  return t;
}
function setVideo(v, track){
  const cur = v.srcObject && v.srcObject.getTracks()[0];
  if (cur === track) return;
  v.srcObject = track ? new MediaStream([track]) : null;
  if (track) v.play().catch(() => {});
}
function renderStage(){
  const box = $('tiles');
  const inThis = view.type === 'voice' && vHere() === view.id;
  $('vvJoin').classList.toggle('hidden', view.type !== 'voice' || inThis);
  $('tiles').classList.toggle('hidden', !inThis);
  $('controls').classList.toggle('hidden', !inThis);
  if (view.type === 'voice' && !inThis) {
    const c = chById(view.id);
    const who = livePeers().filter(p => p.voice === view.id);
    $('vvName').textContent = c ? c.name : '';
    $('vvWho').textContent = (who.length ? who.map(p => p.name).join(', ') + (who.length === 1 ? ' está na voz.' : ' estão na voz.') : 'Ninguém na voz agora.')
      + (myVoice && VR !== CR ? ` Entrar aqui tira você da voz em ${vSrvName()}.` : '');
  }
  if (!myVoice) { tileEls.forEach(t => t.remove()); tileEls.clear(); return; }
  if (!inThis) return;
  const items = [];
  items.push({ key: 'cam:me', uid: me.uid, name: profile.name + ' (você)', track: camTrack, video: !!camTrack, mirror: true, speak: 'me', mic: micOn, deaf });
  for (const p of voicePeers()) {
    const live = !!(p.call && p.mids);
    items.push({ key: 'cam:' + p.id, uid: p.uid, name: p.name, track: live && p.cam ? p.rCam : null, video: live && p.cam && !!p.rCam, speak: p.id, peer: p, mic: p.mic, deaf: p.deaf, status: !p.call ? 'conectando…' : '', rtt: p.rtt });
  }
  if (screenOn && screenTrack) items.push({ key: 'scr:me', uid: me.uid, name: 'Sua transmissão', track: screenTrack, video: true, screen: true, own: true });
  for (const p of voicePeers()) if (p.screen) items.push({ key: 'scr:' + p.id, uid: p.uid, name: p.name, track: p.watching ? p.rScreen : null, video: p.watching && !!p.rScreen, screen: true, peer: p, watching: p.watching });

  if (focusKey && !items.some(i => i.key === focusKey)) { focusKey = null; autoFocus = true; }
  if (!focusKey && autoFocus) { const s = items.find(i => i.screen && i.watching) || items.find(i => i.screen && !i.own) || items.find(i => i.screen); if (s) focusKey = s.key; }
  if (focusKey && autoFocus && !items.find(i => i.key === focusKey)?.screen) focusKey = null;

  const keys = new Set(items.map(i => i.key));
  for (const [k, t] of tileEls) if (!keys.has(k)) { t.remove(); tileEls.delete(k); }
  let mainBox = null, strip = null;
  if (focusKey) {
    box.className = 'tiles spot';
    mainBox = box.querySelector('.spot-main') || Object.assign(document.createElement('div'), { className: 'spot-main' });
    strip = box.querySelector('.spot-strip') || Object.assign(document.createElement('div'), { className: 'spot-strip' });
    if (mainBox.parentNode !== box || strip.parentNode !== box) { box.innerHTML = ''; box.append(mainBox, strip); }
    strip.classList.toggle('hidden', items.length < 2);
    box.style.gridTemplateColumns = '';
  } else {
    box.className = 'tiles' + (items.length > 6 ? ' many' : '');
    box.querySelectorAll('.spot-main,.spot-strip').forEach(e => { [...e.children].forEach(c => box.appendChild(c)); e.remove(); });
    const n = items.length;
    const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : n <= 16 ? 4 : 5;
    box.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  }
  for (const it of items) {
    const t = tileFor(it.key);
    const parent = focusKey ? (it.key === focusKey ? mainBox : strip) : box;
    if (t.parentNode !== parent) parent.appendChild(t);
    const u = userOf(it.uid);
    const av = t.querySelector('.tile-av');
    av.style.backgroundColor = u.avatar ? 'var(--bg3)' : (u.color || colorFor(it.uid));
    av.innerHTML = u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : esc(initial(u.name));
    const v = t.querySelector('video');
    setVideo(v, it.video ? it.track : null);
    v.classList.toggle('mirror', !!it.mirror);
    t.classList.toggle('has-video', it.video && !!it.track);
    t.classList.toggle('screen', !!it.screen);
    const ping = it.rtt != null ? ` <span style="color:${it.rtt < 100 ? 'var(--green)' : it.rtt < 200 ? 'var(--yellow)' : 'var(--red)'}">${it.rtt} ms</span>` : '';
    t.querySelector('.label').innerHTML = (it.screen ? '🖥️ ' : '') + esc(it.name) + (it.deaf ? ' 🎧' : it.mic === false ? ' 🔇' : '') + (it.peer?.lmute && !it.screen ? ' 🔕' : '') + (it.status ? ` <span style="color:var(--dim)">${it.status}</span>` : (it.screen ? '' : ping));
    if (it.speak) t.dataset.speak = it.speak; else delete t.dataset.speak;
    t.querySelector('[data-act="pin"]').textContent = focusKey === it.key ? '✕' : '📌';
    t.querySelector('[data-act="cinema"]').classList.toggle('hidden', !it.screen || (!it.own && !it.watching));
    t.querySelector('[data-act="unwatch"]').classList.toggle('hidden', !(it.screen && !it.own && it.watching));
    t.querySelector('[data-act="squal"]').classList.toggle('hidden', !(it.screen && (it.own || it.watching)));
    const qb = t.querySelector('.qbadge');
    qb.classList.toggle('hidden', !it.screen);
    if (it.screen && !it.own && !it.watching) qb.innerHTML = `<span class="live-tag">AO VIVO</span> 👁 ${it.peer.viewers || 0}`;
    // "Assistir transmissão" com prévia (como no Discord)
    const w = t.querySelector('.watch');
    const showWatch = it.screen && !it.own && !it.watching;
    w.classList.toggle('hidden', !showWatch);
    if (showWatch) {
      w.style.backgroundImage = it.peer.thumb ? `url("${it.peer.thumb}")` : '';
      if (!w.firstChild || w._for !== it.peer.id) {
        w._for = it.peer.id;
        w.innerHTML = `<div class="wbox"><div>${esc(it.name)} está transmitindo</div><button class="btn cut">▶ Assistir transmissão</button></div>`;
        w.querySelector('button').onclick = e => { e.stopPropagation(); watchStream(it.peer, true); };
      }
    }
    // volume: da voz (câmera) ou da transmissão
    const vw = t.querySelector('.volw');
    const volFor = it.peer && (!it.screen || it.watching);
    vw.classList.toggle('hidden', !volFor);
    if (volFor) {
      const r = vw.querySelector('input'), lab = vw.querySelector('.vv');
      const k = it.screen ? 'svol' : 'vol';
      vw.title = it.screen ? 'Volume da transmissão' : 'Volume de ' + it.name;
      r.max = it.screen ? STREAM_MAX : 2;
      r.value = it.peer[k]; lab.textContent = Math.round(it.peer[k] * 100) + '%';
      r.oninput = () => { it.peer[k] = +r.value; lab.textContent = Math.round(r.value * 100) + '%'; store.set((it.screen ? 'rs-svol-' : 'rs-vol-') + it.peer.uid, it.peer[k]); applyVolume(it.peer); };
    }
  }
  if (!focusKey) items.forEach(it => box.appendChild(tileFor(it.key)));
  renderCamFloat(items);
  document.querySelectorAll('#tiles video').forEach(v => { if (v.srcObject && v.paused) v.play().catch(() => {}); });
  paintSpeaking();
}
$('vvJoinBtn').onclick = () => joinVoice(view.id);

// ======================= câmeras em miniatura por cima da transmissão =======================
// No modo cinema e na tela cheia a coluna do lado some; as câmeras ligadas ficam por cima da
// transmissão, num canto (arrastável), como no Discord.
const camFloat = Object.assign({ on: true, corner: 'br', size: 'm' }, store.get('rs-camfloat', {}));
const saveCamFloat = () => store.set('rs-camfloat', camFloat);
const camEls = new Map();
let camBox = null;
function camBoxEl(){
  if (camBox) return camBox;
  camBox = document.createElement('div');
  camBox.id = 'camFloat';
  camBox.innerHTML = `<div class="cf-list"></div><div class="cf-tools"><button data-cf="size" title="Tamanho das câmeras">⤢</button><button data-cf="hide" title="Esconder as câmeras">✕</button></div>`;
  camBox.querySelector('[data-cf="size"]').onclick = e => { e.stopPropagation(); camFloat.size = { s: 'm', m: 'l', l: 's' }[camFloat.size] || 'm'; saveCamFloat(); renderStage(); };
  camBox.querySelector('[data-cf="hide"]').onclick = e => { e.stopPropagation(); camFloat.on = false; saveCamFloat(); renderStage(); };
  camBox.ondblclick = e => e.stopPropagation();
  // arrastar para outro canto
  camBox.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('button')) return;
    const host = camBox.parentElement; if (!host) return;
    const hr = host.getBoundingClientRect(), br = camBox.getBoundingClientRect();
    const ox = e.clientX - br.left, oy = e.clientY - br.top;
    camBox.setPointerCapture(e.pointerId); camBox.classList.add('drag');
    const move = ev => {
      const x = Math.min(Math.max(0, ev.clientX - hr.left - ox), hr.width - br.width);
      const y = Math.min(Math.max(0, ev.clientY - hr.top - oy), hr.height - br.height);
      Object.assign(camBox.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
    };
    const up = ev => {
      camBox.removeEventListener('pointermove', move); camBox.removeEventListener('pointerup', up); camBox.removeEventListener('pointercancel', up);
      camBox.classList.remove('drag');
      const r = camBox.getBoundingClientRect();
      const cx = r.left + r.width / 2 - hr.left, cy = r.top + r.height / 2 - hr.top;
      camFloat.corner = (cy < hr.height / 2 ? 't' : 'b') + (cx < hr.width / 2 ? 'l' : 'r');
      camBox.style.left = camBox.style.top = camBox.style.right = camBox.style.bottom = '';
      saveCamFloat(); renderStage();
    };
    camBox.addEventListener('pointermove', move); camBox.addEventListener('pointerup', up); camBox.addEventListener('pointercancel', up);
  });
  return camBox;
}
function renderCamFloat(items){
  const focus = focusKey && items.find(i => i.key === focusKey);
  const host = focus && focus.screen ? tileEls.get(focusKey) : null;
  const cams = items.filter(i => !i.screen && i.video && i.track);
  // botão "👥 Câmeras" na transmissão em destaque (aparece no cinema e na tela cheia)
  tileEls.forEach((t, k) => {
    const b = t.querySelector('[data-act="cams"]');
    b.classList.toggle('hidden', !(host && k === focusKey && cams.length));
    b.classList.toggle('off', !camFloat.on);
    b.textContent = camFloat.on ? '👥 Esconder câmeras' : `👥 Câmeras (${cams.length})`;
  });
  // só existem quando aparecem (cinema ou tela cheia da transmissão), para não tocar vídeo escondido
  const visible = host && (document.body.classList.contains('cinema') || document.fullscreenElement === host);
  if (!visible || !cams.length || !camFloat.on) {
    if (camBox) camBox.remove();
    camEls.forEach(el => { el.querySelector('video').srcObject = null; }); camEls.clear();
    if (camBox) camBox.querySelector('.cf-list').innerHTML = '';
    return;
  }
  const box = camBoxEl();
  if (box.parentNode !== host) host.appendChild(box);
  box.className = `camfloat c-${camFloat.corner} z-${camFloat.size}`;
  const list = box.querySelector('.cf-list');
  const keys = new Set(cams.map(c => c.key));
  for (const [k, el] of camEls) if (!keys.has(k)) { el.querySelector('video').srcObject = null; el.remove(); camEls.delete(k); }
  for (const c of cams) {
    let el = camEls.get(c.key);
    if (!el) {
      el = document.createElement('div'); el.className = 'cf-cam';
      el.innerHTML = '<video autoplay playsinline muted></video><span class="cf-name"></span>';
      camEls.set(c.key, el);
    }
    const v = el.querySelector('video');
    setVideo(v, c.track);
    v.classList.toggle('mirror', !!c.mirror);
    el.querySelector('.cf-name').textContent = c.name.replace(' (você)', '') + (c.deaf ? ' 🎧' : c.mic === false ? ' 🔇' : '');
    el.dataset.speak = c.speak;
    el.title = c.name;
  }
  cams.forEach((c, i) => { const el = camEls.get(c.key); if (list.children[i] !== el) list.insertBefore(el, list.children[i] || null); });
}
document.addEventListener('fullscreenchange', () => { if (view.type === 'voice') renderStage(); });

// ======================= controles e painel de voz =======================
function renderControls(){
  const mic = micOn ? '🎙️' : '🔇';
  for (const id of ['cMic', 'ubMic']) { $(id).textContent = mic; $(id).classList.toggle('off', !micOn); }
  $('ubDeaf').classList.toggle('off', deaf); $('cDeaf').classList.toggle('off', deaf);
  $('cCam').classList.toggle('on', camOn); $('vpCam').classList.toggle('on', camOn);
  $('cScreen').classList.toggle('on', screenOn); $('vpScreen').classList.toggle('on', screenOn);
  $('cScreen').dataset.tip = screenOn ? 'Encerrar transmissão' : 'Transmitir tela';
  $('vpScreen').textContent = screenOn ? '⏹ Encerrar' : '🖥️ Transmitir';
  const sound = !!screenAudioTrack || deskAudioOn;
  $('cSysAudio').classList.toggle('hidden', !myVoice || (isDesk ? !screenOn : (!screenOn && !screenAudioTrack)));
  $('cSysAudio').classList.toggle('on', sound);
  $('cSysAudio').dataset.tip = sound ? 'Parar o som da transmissão' : 'Mandar o som junto na transmissão';
  renderMe();
  renderVoicePanel();
  pushTray();
  pushOverlay();
}
function renderVoicePanel(){
  $('voicePanel').classList.toggle('on', !!myVoice);
  if (!myVoice) return;
  const rtts = voicePeers().map(p => p.rtt).filter(v => v != null);
  const avg = rtts.length ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : null;
  const st = $('vpStatus');
  st.className = 'vp-status' + (avg == null ? '' : avg < 120 ? '' : avg < 250 ? ' mid' : ' bad');
  st.innerHTML = `<span class="bars"><i></i><i></i><i></i></span> Voz conectada${avg != null ? ` · ${avg} ms` : ''}`;
  st.title = rtts.length ? voicePeers().filter(p => p.rtt != null).map(p => `${p.name}: ${p.rtt} ms`).join('\n') : 'Ping com a galera do canal';
  $('vpSub').textContent = `${vChName()} / ${vSrvName()}`;
}
function renderMe(){
  $('meName').textContent = profile.name || '—';
  $('meAvWrap').innerHTML = avatarHtml(userOf(me.uid), 32, { status: true, speak: 'me' });
  let st = profile.text || STATUS_TXT[myStatus()];
  if (deaf) st = 'Som desligado';
  else if (myVoice && cfg.mode === 'ptt') st = cfg.binds.ptt ? `Segure ${bindLabel(cfg.binds.ptt)} para falar` : 'Apertar para falar: escolha a tecla';
  $('meStatus').textContent = st;
}
$('cMic').onclick = $('ubMic').onclick = toggleMic;
$('cDeaf').onclick = $('ubDeaf').onclick = () => setDeaf(!deaf);
$('cCam').onclick = $('vpCam').onclick = toggleCam;
$('cScreen').onclick = $('vpScreen').onclick = toggleScreen;
$('cSysAudio').onclick = () => {
  if (!isDesk) return addSystemAudio();
  if (deskAudioOn) { stopDeskAudio(); renderControls(); toast('Som da transmissão desligado'); } else startDeskAudio();
};
$('cChat').onclick = () => openText(store.get('rs-lastch-' + room, textChannels()[0]?.id) || textChannels()[0].id);
$('cLeave').onclick = $('vpLeave').onclick = leaveVoice;
$('vpSub').onclick = async () => { if (!myVoice) return; if (VR !== CR) await enterRoom(VR.code); openVoice(myVoice); };

// ======================= membros =======================
function renderMembers(){
  if (!room) { $('memList').innerHTML = ''; return; }
  const online = [{ uid: me.uid, voice: vHere(), screen: screenOn, cam: camOn, text: profile.text, status: myStatus() }]
    .concat(livePeers().map(p => ({ uid: p.uid, voice: p.voice, screen: p.screen, cam: p.cam, text: p.text, status: p.status })));
  const onUids = new Set(online.map(o => o.uid));
  const offline = Object.entries(known).filter(([uid]) => !onUids.has(uid)).map(([uid, k]) => ({ uid, name: k.name })).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 50);
  const ord = { online: 0, idle: 1, dnd: 2 };
  online.sort((a, b) => (ord[a.status] - ord[b.status]) || nameOf(a.uid).localeCompare(nameOf(b.uid)));
  const row = (o, off) => {
    const u = userOf(o.uid);
    const sub = off ? '' : o.screen ? `<span class="live">🔴 Transmitindo${o.voice ? ' em ' + esc(chName(o.voice)) : ''}</span>` : o.voice ? `<span class="live">🎮 ${esc(chName(o.voice))}${o.cam ? ' · 📷' : ''}</span>` : o.text ? `<span>${esc(o.text)}</span>` : '';
    return `<button class="mem${off ? ' offline' : ''}" data-user="${esc(o.uid)}">${avatarHtml(u, 34, { status: !off, speak: o.uid === me.uid ? 'me' : (peerByUid(o.uid)?.id || '') })}<div class="info"><b style="color:${off ? 'inherit' : (u.color || 'inherit')}">${esc(u.name)}${o.uid === me.uid ? ' <span style="color:var(--dim);font-weight:400">(você)</span>' : ''}</b>${sub}</div></button>`;
  };
  $('memList').innerHTML = `<div class="mem-cat">Online — ${online.length}</div>` + online.map(o => row(o)).join('') + (offline.length ? `<div class="mem-cat">Offline — ${offline.length}</div>` + offline.map(o => row(o, true)).join('') : '');
}
$('memList').addEventListener('click', e => { const m = e.target.closest('[data-user]'); if (m) openProfile(m.dataset.user, m); });

function renderAll(){
  renderRail(); renderChannels(); renderMembers(); renderControls();
  if (view.type === 'voice') { renderStage(); $('mhTopic').textContent = vHere() === view.id ? `${voiceCount(view.id)}/${chById(view.id)?.limit || VOICE_MAX} na voz` : ''; }
  updateNet(); paintSpeaking();
}

// ======================= cartão de perfil =======================
function openProfile(uid, anchor){
  closeMenu();
  const u = userOf(uid), p = peerByUid(uid), mine = uid === me.uid;
  const pop = $('popup');
  const color = u.color || colorFor(uid);
  const st = mine ? myStatus() : u.status;
  const voice = mine ? vHere() : p?.voice;
  let h = `<div class="pp-banner" style="background:${color}"></div><div class="pp-av">${avatarHtml(u, 80, { status: true })}</div><div class="pp-body">
    <div class="pp-name">${esc(u.name)}</div>
    <div class="pp-st">${esc(STATUS_TXT[st] || '')}${(mine ? profile.text : p?.text) ? ' — ' + esc(mine ? profile.text : p.text) : ''}</div>`;
  if (voice) h += `<div class="pp-sec"><label>Na voz</label><div style="margin-top:4px">🎮 ${esc(chName(voice))}${(mine ? screenOn : p?.screen) ? ' · <span class="live-tag">AO VIVO</span>' : ''}</div></div>`;
  if (p) {
    h += `<div class="pp-sec"><label>Volume da voz <span id="ppVolV">${Math.round(p.vol * 100)}%</span></label><input type="range" id="ppVol" min="0" max="2" step="0.05" value="${p.vol}">
      <label class="chk"><input type="checkbox" id="ppMute"${p.lmute ? ' checked' : ''}> Silenciar para mim</label></div>`;
    if (p.screen) h += `<div class="pp-sec"><label>Volume da transmissão <span id="ppSVolV">${Math.round(p.svol * 100)}%</span></label><input type="range" id="ppSVol" min="0" max="${STREAM_MAX}" step="0.05" value="${p.svol}"></div>`;
    h += `<div class="pp-btns"><button class="btn sec" id="ppMention">@ Mencionar</button>${p.screen && vHere() && p.voice === myVoice && !p.watching ? '<button class="btn cut" id="ppWatch">▶ Assistir</button>' : ''}</div>`;
  } else if (mine) h += `<div class="pp-btns"><button class="btn sec" id="ppEdit">✏️ Editar perfil</button></div>`;
  else h += `<div class="pp-sec"><label>Offline</label><div class="note" style="margin-top:4px">Visto por último em ${known[uid]?.seen ? new Date(known[uid].seen).toLocaleString('pt-BR') : '—'}</div></div>`;
  pop.innerHTML = h + '</div>';
  pop.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  let x = r.right + 10, y = r.top;
  if (x + 310 > window.innerWidth) x = Math.max(8, r.left - 310);
  pop.style.left = x + 'px';
  pop.style.top = clamp(y, 8, window.innerHeight - pop.offsetHeight - 8) + 'px';
  if (p) {
    $('ppVol').oninput = () => { p.vol = +$('ppVol').value; $('ppVolV').textContent = Math.round(p.vol * 100) + '%'; store.set('rs-vol-' + p.uid, p.vol); applyVolume(p); renderStage(); };
    $('ppMute').onchange = () => { p.lmute = $('ppMute').checked; store.set('rs-lmute-' + p.uid, p.lmute); applyVolume(p); renderAll(); };
    if ($('ppSVol')) $('ppSVol').oninput = () => { p.svol = +$('ppSVol').value; $('ppSVolV').textContent = Math.round(p.svol * 100) + '%'; store.set('rs-svol-' + p.uid, p.svol); applyVolume(p); };
    $('ppMention').onclick = () => { closePopup(); if (view.type !== 'text') openText(store.get('rs-lastch-' + room, textChannels()[0].id)); const i = $('input'); i.value += (i.value && !/\s$/.test(i.value) ? ' ' : '') + '@' + p.name + ' '; i.focus(); };
    if ($('ppWatch')) $('ppWatch').onclick = () => { closePopup(); openVoice(myVoice); watchStream(p, true); };
  }
  if ($('ppEdit')) $('ppEdit').onclick = () => { closePopup(); openSettings('profile'); };
}
const closePopup = () => $('popup').classList.add('hidden');
document.addEventListener('mousedown', e => {
  if (!e.target.closest('#popup') && !e.target.closest('[data-user]')) closePopup();
  if (!e.target.closest('#menu')) closeMenu();
});

// menu de status (clique no seu nome)
$('meChip').onclick = () => {
  const r = $('meChip').getBoundingClientRect();
  const item = (s, dot) => ({ label: `<span class="st ${dot}" style="position:static;display:inline-block;width:10px;height:10px;border:0"></span> ${STATUS_TXT[s]}${profile.status === s ? ' ✓' : ''}`, act: () => setStatus(s), html: true });
  openMenu(r.left, r.top - 8, [
    item('online', 'online'), item('idle', 'idle'),
    { label: `<span class="st dnd" style="position:static;display:inline-block;width:10px;height:10px;border:0"></span> Não perturbe${profile.status === 'dnd' ? ' ✓' : ''}`, sub: 'Sem sons nem avisos de mensagens', act: () => setStatus('dnd'), html: true },
    { sep: true },
    { label: '💬 ' + (profile.text ? 'Editar recado' : 'Definir um recado'), act: editStatusText },
    { label: '👤 Editar perfil', act: () => openSettings('profile') }
  ], 220, true);
};
function setStatus(s){ profile.status = s; saveProfile(); broadcastState(); }
async function editStatusText(){
  const r = await dlg('Recado', `<div class="field"><label>O que você está fazendo?</label><input id="dName" maxlength="60" value="${esc(profile.text)}" placeholder="Ex.: jogando ranked 🎮"></div>`, 'Salvar', { danger: profile.text ? 'Limpar' : null });
  if (r.danger) profile.text = ''; else if (r.ok) profile.text = $('dName').value.trim();
  else return;
  saveProfile(); broadcastState();
}

// ======================= menus e diálogos =======================
function openMenu(x, y, items, width, above){
  const m = $('menu');
  m.innerHTML = '';
  for (const it of items.filter(Boolean)) {
    if (it.sep) { m.insertAdjacentHTML('beforeend', '<div class="sep"></div>'); continue; }
    const b = document.createElement('button');
    if (it.danger) b.className = 'danger';
    b.innerHTML = (it.html ? it.label : esc(it.label)) + (it.sub ? `<span class="mi-sub">${esc(it.sub)}</span>` : '');
    if (it.sub) b.style.cssText = 'flex-direction:column;align-items:flex-start;gap:0';
    b.onclick = () => { closeMenu(); it.act(); };
    m.appendChild(b);
  }
  m.style.minWidth = (width || 200) + 'px';
  m.classList.remove('hidden');
  const h = m.offsetHeight, w = m.offsetWidth;
  m.style.left = clamp(x, 8, window.innerWidth - w - 8) + 'px';
  m.style.top = clamp(above ? y - h : y, 8, window.innerHeight - h - 8) + 'px';
}
function closeMenu(){ $('menu').classList.add('hidden'); }
let dlgResolve = null;
function dlg(title, bodyHtml, okLabel, opts = {}){
  return new Promise(res => {
    dlgResolve = res;
    $('dlgTitle').textContent = title;
    $('dlgBody').innerHTML = bodyHtml;
    $('dlgOk').textContent = okLabel || 'Salvar';
    $('dlgOk').className = 'btn cut' + (opts.dangerOk ? ' danger' : '');
    $('dlgDanger').hidden = !opts.danger; $('dlgDanger').textContent = opts.danger || '';
    $('dlgDanger').className = 'btn sec';
    $('dlg').classList.remove('hide');
    opts.onOpen && opts.onOpen();
    const first = $('dlgBody').querySelector('input');
    setTimeout(() => { if (first) { first.focus(); first.select?.(); } else $('dlgOk').focus(); }, 30);
  });
}
function endDlg(r){ $('dlg').classList.add('hide'); const f = dlgResolve; dlgResolve = null; f && f(r); }
$('dlgOk').onclick = () => endDlg({ ok: true });
$('dlgCancel').onclick = () => endDlg({ ok: false });
$('dlgDanger').onclick = () => endDlg({ ok: false, danger: true });
$('dlg').addEventListener('mousedown', e => { if (e.target === $('dlg')) endDlg({ ok: false }); });
$('dlgBody').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); endDlg({ ok: true }); } });
async function confirmDlg(title, html, okLabel){
  const r = await dlg(title, `<p style="color:var(--muted);text-align:left">${html}</p>`, okLabel || 'Confirmar', { dangerOk: true });
  return r.ok;
}

// ======================= primeira vez =======================
function showWelcome(){
  $('wName').value = profile.name || '';
  $('welcome').classList.remove('hide');
  setTimeout(() => $(profile.name ? 'wCode' : 'wName').focus(), 50);
}
$('wGo').onclick = () => {
  const n = $('wName').value.trim();
  if (!n) return toast('Digite seu nick');
  profile.name = n.slice(0, 24); saveProfile(); store.set('rs-name', profile.name);
  const c = normCode($('wCode').value);
  $('welcome').classList.add('hide');
  if (c) { if (c.length < 4) return toast('Código inválido'); joinServer(c); }
  else createServer('Servidor de ' + profile.name);
};
[$('wName'), $('wCode')].forEach(i => i.onkeydown = e => { if (e.key === 'Enter') $('wGo').click(); });

// ======================= sons do app =======================
let sfxGain = null, lastMsgSound = 0;
const SFX_CAT = { join: 'voice', leave: 'voice', peerJoin: 'voice', peerLeave: 'voice', mute: 'mute', unmute: 'mute', deafen: 'mute', undeafen: 'mute', msg: 'msg', mention: 'msg', live: 'live' };
function sfx(kind){
  if (!cfg.sfx) return;
  const cat = SFX_CAT[kind];
  if ((cat === 'voice' && !cfg.sfxVoice) || (cat === 'mute' && !cfg.sfxMute) || (cat === 'msg' && !cfg.sfxMsg) || (cat === 'live' && !cfg.sfxLive)) return;
  if (cat === 'msg') { if (Date.now() - lastMsgSound < 900) return; lastMsgSound = Date.now(); }
  let ctx; try { ctx = getActx(); } catch { return; }
  if (!sfxGain) { sfxGain = ctx.createGain(); sfxGain.connect(ctx.destination); }
  sfxGain.gain.value = cfg.sfxVol * 0.5;
  const T = ctx.currentTime + 0.01;
  const tone = (f, t0, dur, type, vol) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, T + t0);
    g.gain.setValueAtTime(0.0001, T + t0); g.gain.exponentialRampToValueAtTime(vol, T + t0 + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, T + t0 + dur);
    o.connect(g); g.connect(sfxGain); o.start(T + t0); o.stop(T + t0 + dur + 0.03);
  };
  switch (kind) {
    case 'join': tone(523, 0, .12, 'triangle', .7); tone(784, .09, .2, 'triangle', .7); break;
    case 'leave': tone(784, 0, .12, 'triangle', .7); tone(440, .09, .22, 'triangle', .7); break;
    case 'peerJoin': tone(660, 0, .09, 'sine', .6); tone(990, .07, .14, 'sine', .6); break;
    case 'peerLeave': tone(880, 0, .09, 'sine', .6); tone(587, .07, .16, 'sine', .6); break;
    case 'mute': tone(440, 0, .07, 'square', .18); tone(330, .06, .08, 'square', .18); break;
    case 'unmute': tone(330, 0, .07, 'square', .18); tone(440, .06, .08, 'square', .18); break;
    case 'deafen': tone(330, 0, .09, 'square', .18); tone(220, .08, .12, 'square', .18); break;
    case 'undeafen': tone(220, 0, .09, 'square', .18); tone(330, .08, .12, 'square', .18); break;
    case 'msg': tone(1046, 0, .14, 'sine', .45); break;
    case 'mention': tone(988, 0, .1, 'sine', .6); tone(1318, .1, .2, 'sine', .6); break;
    case 'live': tone(587, 0, .1, 'triangle', .6); tone(740, .08, .1, 'triangle', .6); tone(880, .16, .22, 'triangle', .6); break;
  }
}

// ======================= overlay no jogo =======================
// mostra por cima do jogo quem está no seu canal de voz, quem está falando e mensagens novas
let ovTimer = null, ovMsgs = [], lastOvAv = '';
function pushOverlay(){
  if (!isDesk || !window.desk.setOverlay) return;
  clearTimeout(ovTimer);
  ovTimer = setTimeout(() => {
    const show = !!myVoice;
    const users = !show ? [] : [{ uid: me.uid, name: profile.name, color: profile.color || colorFor(me.uid), sp: speaking.has('me'), me: true, mic: micOn, deaf, scr: screenOn }]
      .concat(voicePeers().map(p => ({ uid: p.uid, name: p.name, color: p.color || colorFor(p.uid), sp: speaking.has(p.id), mic: p.mic, deaf: p.deaf, scr: p.screen })));
    const now = Date.now(); ovMsgs = ovMsgs.filter(m => now - m.t < 9000);
    window.desk.setOverlay({ show, channel: show ? vChName() : '', users, msgs: show ? ovMsgs : [] });
    const av = {}; for (const u of users) { const a = userOf(u.uid).avatar; if (a) av[u.uid] = a; }
    const sig = Object.entries(av).map(([k, v]) => k + v.length).join('|');
    if (sig !== lastOvAv) { lastOvAv = sig; window.desk.setOverlayAvatars(av); }
  }, 60);
}
function overlayMsg(m){
  if (!myVoice || m.uid === me.uid) return;
  ovMsgs.push({ from: m.from || nameOf(m.uid), text: (m.text || (m.file ? '📎 ' + m.file.name : '')).slice(0, 140), t: Date.now() });
  ovMsgs = ovMsgs.slice(-4);
  pushOverlay();
}

// ======================= bandeja, não lidas e foco =======================
let lastTray = '';
function pushTray(){
  if (!isDesk) return;
  const s = { muted: !micOn, deaf, voice: myVoice ? vChName() : '', unread: unreadAway };
  const j = JSON.stringify(s);
  if (j !== lastTray) { lastTray = j; window.desk.setTrayState(s); }
}
function onFocusChange(v){
  appFocused = v;
  if (v) { if (unreadAway) { unreadAway = 0; updateUnread(); } markRead(); }
}
window.addEventListener('focus', () => onFocusChange(true));
window.addEventListener('blur', () => onFocusChange(false));

// ausente automático depois de 10 minutos sem mexer no computador
let lastInput = Date.now();
['mousemove', 'keydown', 'mousedown', 'wheel'].forEach(ev => window.addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true }));
setInterval(async () => {
  let idleSec = (Date.now() - lastInput) / 1000;
  if (isDesk && window.desk.idleTime) { try { idleSec = await window.desk.idleTime(); } catch {} }
  const v = cfg.autoIdle && idleSec > 600;
  if (v !== idleAuto) { idleAuto = v; if (room) broadcastState(); }
}, 30000);

// ======================= configurações =======================
let sTab = 'profile', capturing = null, appSettings = null;
function openSettings(tab){
  sTab = tab || sTab;
  $('settings').classList.remove('hide');
  $('tabApp').classList.toggle('hidden', !isDesk);
  renderSettings();
  if (sTab === 'voice') acquireMic('settings').then(refreshDevices).catch(() => refreshDevices());
  if (isDesk) window.desk.getAppSettings().then(s => { appSettings = s; renderSettings(); }).catch(() => {});
}
function closeSettings(){
  $('settings').classList.add('hide');
  capturing = null;
  if (testing) toggleMicTest();
  if (micUsers.has('settings')) releaseMic('settings');
}
$('ubSet').onclick = () => openSettings();
$('sClose').onclick = closeSettings;
$('settings').addEventListener('mousedown', e => { if (e.target === $('settings')) closeSettings(); });
document.querySelectorAll('.snav [data-tab]').forEach(b => b.onclick = () => {
  sTab = b.dataset.tab; capturing = null;
  if (sTab === 'voice' && !micUsers.has('settings')) acquireMic('settings').then(refreshDevices).catch(() => refreshDevices());
  renderSettings();
});
async function refreshDevices(){
  if (!navigator.mediaDevices?.enumerateDevices) return;
  let list = [];
  try { list = await navigator.mediaDevices.enumerateDevices(); } catch {}
  const fill = (id, kind, cur) => {
    const sel = $(id);
    const devs = list.filter(d => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
    sel.innerHTML = '<option value="">Padrão do sistema</option>' + devs.map((d, i) => `<option value="${esc(d.deviceId)}">${esc(d.label || `Dispositivo ${i + 1}`)}</option>`).join('');
    sel.value = devs.some(d => d.deviceId === cur) ? cur : '';
  };
  fill('sIn', 'audioinput', cfg.inputId); fill('sOut', 'audiooutput', cfg.outputId); fill('sCam', 'videoinput', cfg.camId);
  $('sOut').disabled = !(window.AudioContext && AudioContext.prototype.setSinkId);
}
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (!$('settings').classList.contains('hide')) refreshDevices(); });
const pct = db_ => clamp((db_ + 80) / 70 * 100, 0, 100);
function meterPaint(){
  if ($('settings').classList.contains('hide') || sTab !== 'voice') return;
  const thr = threshold();
  $('sMeter').style.width = pct(micLevel) + '%';
  $('sMeter').classList.toggle('hot', micLevel > thr && cfg.mode === 'voice');
  $('sThrMark').style.left = pct(thr) + '%';
  $('sThrMark').classList.toggle('hidden', cfg.mode === 'ptt');
  if (cfg.autoSens) $('sSens').value = Math.round(thr);
}
function bindLabel(b){ return b ? (b.label || b.code || 'Mouse ' + b.mouse) : ''; }
function seg(id, val){ $(id).querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === String(val))); }
function renderSettings(){
  document.querySelectorAll('.snav [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === sTab));
  document.querySelectorAll('.sbody [data-pane]').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== sTab));
  $('sVer').textContent = appSettings ? 'Respawn ' + appSettings.version : '';
  // perfil
  const u = userOf(me.uid);
  $('peBanner').style.background = u.color || colorFor(me.uid);
  $('peAv').innerHTML = avatarHtml(u, 72, { status: true });
  $('peName').textContent = profile.name; $('peText').textContent = profile.text || STATUS_TXT[myStatus()];
  if (document.activeElement !== $('sNick')) $('sNick').value = profile.name;
  if (document.activeElement !== $('sText')) $('sText').value = profile.text;
  $('sColors').innerHTML = [null, ...COLORS].map(c => `<button data-c="${c || ''}" class="${(profile.color || null) === c ? 'on' : ''}" style="background:${c || colorFor(me.uid)}" title="${c ? c : 'Automática'}">${c ? '' : 'A'}</button>`).join('');
  $('sColors').querySelectorAll('button').forEach(b => b.onclick = () => { profile.color = b.dataset.c || null; saveProfile(); broadcastState(); renderSettings(); });
  $('sAvDel').disabled = !profile.avatar;
  // voz e vídeo
  $('sInVol').value = cfg.inVol; $('sInVolV').textContent = Math.round(cfg.inVol * 100) + '%';
  $('sOutVol').value = cfg.outVol; $('sOutVolV').textContent = Math.round(cfg.outVol * 100) + '%';
  seg('sMode', cfg.mode); seg('sNoise', cfg.noise);
  $('sSensBox').classList.toggle('hidden', cfg.mode !== 'voice');
  $('sModeNote').innerHTML = cfg.mode === 'ptt' ? (cfg.binds.ptt ? `Segure <b>${esc(bindLabel(cfg.binds.ptt))}</b> para falar.` : 'Escolha a tecla em <a id="goKeys">Atalhos</a>.') : 'O microfone abre sozinho quando você fala.';
  const gk = $('goKeys'); if (gk) gk.onclick = () => { sTab = 'keys'; renderSettings(); };
  $('sAuto').checked = cfg.autoSens; $('sSens').disabled = cfg.autoSens; if (!cfg.autoSens) $('sSens').value = cfg.sens;
  $('sEc').checked = cfg.ec; $('sAgc').checked = cfg.agc;
  $('sTest').textContent = testing ? 'Parar teste' : 'Testar microfone'; $('sTest').classList.toggle('on', testing);
  // atalhos
  document.querySelectorAll('[data-bind]').forEach(b => {
    const a = b.dataset.bind, bd = cfg.binds[a];
    b.classList.toggle('cap', capturing === a);
    b.textContent = capturing === a ? 'Aperte uma tecla…' : bd ? bindLabel(bd) : 'Definir';
    const onlyHere = bd && appSettings && appSettings.hookState === 'on' && appSettings.globalOk && !appSettings.globalOk[a];
    b.parentNode.querySelector('.kwarn').textContent = onlyHere ? 'Essa tecla só funciona com o Respawn em foco — escolha outra para usar no jogo.' : '';
  });
  document.querySelectorAll('[data-clear]').forEach(b => b.classList.toggle('hidden', !cfg.binds[b.dataset.clear]));
  renderHookNote();
  // sons
  $('sSfx').checked = cfg.sfx; $('sSfxVol').value = cfg.sfxVol;
  ['sSfxVoice', 'sSfxMute', 'sSfxMsg', 'sSfxLive'].forEach((id, i) => { $(id).checked = cfg[['sfxVoice', 'sfxMute', 'sfxMsg', 'sfxLive'][i]]; $(id).disabled = !cfg.sfx; });
  $('sSfxVol').disabled = !cfg.sfx;
  $('sNotifMsg').checked = cfg.notifyMsg; $('sNotifMention').checked = cfg.notifyMention;
  // aparência
  seg('sDensity', cfg.density); $('sFont').value = cfg.font; $('sFontV').textContent = cfg.font + 'px';
  $('sMembers').checked = cfg.members; $('sPreviews').checked = cfg.previews;
  // app
  $('sAutoJoin').checked = cfg.autoJoin; $('sIdle').checked = cfg.autoIdle;
  if (appSettings) {
    $('sTray').checked = appSettings.closeToTray; $('sTray').disabled = !appSettings.trayAvailable; $('sLogin').checked = appSettings.openAtLogin;
    const ov = appSettings.overlay || {};
    $('sOv').checked = !!ov.enabled; $('sOvMsgs').checked = !!ov.msgs; $('sOvMsgs').disabled = !ov.enabled; seg('sOvCorner', ov.corner || 'tl');
  }
  meterPaint();
}
function renderHookNote(){
  const n = $('sHookNote');
  n.innerHTML = '';
  if (!isDesk) { n.textContent = 'No navegador, os atalhos só funcionam com esta aba em foco. No app do Respawn eles funcionam até com o jogo aberto.'; return; }
  const s = appSettings; if (!s) return;
  if (s.hookState === 'on') { n.innerHTML = '<span class="ok">✔ Os atalhos funcionam mesmo com o jogo em foco.</span>'; return; }
  if (s.hookState === 'off') { n.textContent = 'Defina uma tecla abaixo para ativar os atalhos.'; return; }
  if (s.hookState === 'needs-permission') {
    n.innerHTML = 'Para os atalhos funcionarem com o jogo em foco, o Mac precisa liberar o Respawn em <b>Acessibilidade</b>. Depois de liberar, clique em “Tentar de novo”.<div class="row" style="margin-top:8px"></div>';
    const row = n.querySelector('.row');
    const b1 = document.createElement('button'); b1.className = 'btn sec'; b1.textContent = 'Liberar';
    b1.onclick = async () => { appSettings = await window.desk.retryHook(); window.desk.openAccessibility(); applyHookState(); };
    const b2 = document.createElement('button'); b2.className = 'btn sec'; b2.textContent = 'Tentar de novo';
    b2.onclick = async () => { appSettings = await window.desk.retryHook(); applyHookState(); if (appSettings.hookState !== 'on') toast('Ainda sem permissão. Se já liberou, feche e abra o Respawn.'); };
    row.append(b1, b2);
    return;
  }
  n.textContent = 'Não consegui ativar os atalhos globais — por enquanto eles só funcionam com o Respawn em foco.' + (s.hookError ? ` (${s.hookError})` : '');
}
function applyHookState(){ hookOn = !!(appSettings && appSettings.hookState === 'on'); renderSettings(); renderControls(); }
const KEY_NAMES = { Space: 'Espaço', ControlLeft: 'Ctrl', ControlRight: 'Ctrl direito', ShiftLeft: 'Shift', ShiftRight: 'Shift direito',
  AltLeft: isMacUI ? 'Option' : 'Alt', AltRight: isMacUI ? 'Option direito' : 'Alt Gr', MetaLeft: isMacUI ? 'Cmd' : 'Win', MetaRight: isMacUI ? 'Cmd direito' : 'Win direito',
  CapsLock: 'Caps Lock', Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End',
  PageUp: 'Page Up', PageDown: 'Page Down', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', NumLock: 'Num Lock', ScrollLock: 'Scroll Lock', PrintScreen: 'Print Screen', Pause: 'Pause' };
function keyLabel(e){
  if (KEY_NAMES[e.code]) return KEY_NAMES[e.code];
  if (/^Numpad/.test(e.code)) return 'Num ' + e.code.slice(6).replace('Multiply', '*').replace('Add', '+').replace('Subtract', '-').replace('Divide', '/').replace('Decimal', '.');
  if (/^F\d+$/.test(e.code)) return e.code;
  if (e.key && e.key.length === 1 && e.key !== ' ') return e.key.toUpperCase();
  return e.code;
}
async function setBind(action, b){
  for (const a of Object.keys(cfg.binds)) if (a !== action && b && JSON.stringify(cfg.binds[a]) === JSON.stringify(b)) cfg.binds[a] = null;
  cfg.binds[action] = b; saveCfg(); capturing = null;
  if (isDesk) { try { appSettings = await window.desk.setAppSettings({ binds: cfg.binds }); } catch {} applyHookState(); } else renderSettings();
  renderControls();
}
document.querySelectorAll('[data-bind]').forEach(b => b.onclick = () => { capturing = capturing === b.dataset.bind ? null : b.dataset.bind; renderSettings(); });
document.querySelectorAll('[data-clear]').forEach(b => b.onclick = () => setBind(b.dataset.clear, null));
const typingTarget = t => t && ((t.tagName === 'INPUT' && !['checkbox', 'range', 'radio', 'button'].includes(t.type)) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
function localHotkey(match, down, e){
  if (hookOn || capturing) return;
  if (down && typingTarget(e.target)) return;
  for (const [a, b] of Object.entries(cfg.binds)) if (b && match(b)) { if (down) e.preventDefault(); onHotkey(a, down); }
}
document.addEventListener('keydown', e => {
  if (capturing) {
    e.preventDefault(); e.stopPropagation();
    if (e.code === 'Escape') { capturing = null; renderSettings(); return; }
    setBind(capturing, { code: e.code, label: keyLabel(e) }); return;
  }
  if (e.code === 'Escape') {
    if (!$('dlg').classList.contains('hide')) { endDlg({ ok: false }); return; }
    if (!$('settings').classList.contains('hide')) { closeSettings(); return; }
    closePopup(); closeMenu(); closeEmoji();
  }
  if (e.repeat) return;
  localHotkey(b => b.code === e.code, true, e);
}, true);
document.addEventListener('keyup', e => localHotkey(b => b.code === e.code, false, e), true);
const MOUSE = { 1: 3, 3: 4, 4: 5 };
document.addEventListener('mousedown', e => {
  const m = MOUSE[e.button];
  if (capturing && m) { e.preventDefault(); setBind(capturing, { mouse: m, label: m === 3 ? 'Botão do meio' : 'Mouse ' + m }); return; }
  if (m) localHotkey(b => b.mouse === m, true, e);
}, true);
document.addEventListener('mouseup', e => { const m = MOUSE[e.button]; if (m) localHotkey(b => b.mouse === m, false, e); }, true);
window.addEventListener('blur', () => { if (!hookOn && pttDown) onHotkey('ptt', false); });

// controles das configurações
const bindCheck = (id, key, after) => $(id).onchange = () => { cfg[key] = $(id).checked; saveCfg(); after && after(); renderSettings(); renderControls(); };
const bindSeg = (id, key, after) => $(id).querySelectorAll('button').forEach(b => b.onclick = () => { cfg[key] = b.dataset.v; saveCfg(); after && after(); renderSettings(); renderControls(); });
$('sNick').onchange = () => { const n = $('sNick').value.trim().slice(0, 24); if (!n) return renderSettings(); profile.name = n; saveProfile(); store.set('rs-name', n); broadcastState(); renderSettings(); };
$('sText').onchange = () => { profile.text = $('sText').value.trim().slice(0, 60); saveProfile(); broadcastState(); renderSettings(); };
$('sAvBtn').onclick = () => $('sAvIn').click();
$('sAvIn').onchange = async () => {
  const f = $('sAvIn').files[0]; $('sAvIn').value = ''; if (!f) return;
  try { profile.avatar = await squareImage(f, 128); saveProfile(); broadcast({ t: 'avatar', img: profile.avatar }); renderAll(); renderSettings(); }
  catch { toast('Não consegui abrir essa imagem'); }
};
$('sAvDel').onclick = () => { profile.avatar = null; saveProfile(); broadcast({ t: 'avatar', img: null }); renderAll(); renderSettings(); };
function squareImage(file, size){
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(img.width, img.height);
      const c = document.createElement('canvas'); c.width = c.height = size;
      c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(img.src); res(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = rej; img.src = URL.createObjectURL(file);
  });
}
$('sIn').onchange = () => { cfg.inputId = $('sIn').value; saveCfg(); reloadMic(); };
$('sOut').onchange = () => { cfg.outputId = $('sOut').value; saveCfg(); applyOutput(); sfx('peerJoin'); };
$('sCam').onchange = () => { cfg.camId = $('sCam').value; saveCfg(); restartCam(); };
$('sInVol').oninput = () => { cfg.inVol = +$('sInVol').value; saveCfg(); if (mic) mic.inGain.gain.value = cfg.inVol; $('sInVolV').textContent = Math.round(cfg.inVol * 100) + '%'; };
$('sOutVol').oninput = () => { cfg.outVol = +$('sOutVol').value; saveCfg(); if (outGain && !deaf) outGain.gain.value = cfg.outVol; $('sOutVolV').textContent = Math.round(cfg.outVol * 100) + '%'; };
bindSeg('sMode', 'mode', () => { pttDown = false; });
bindSeg('sNoise', 'noise', () => { rnnFailed = false; reloadMic(); });
bindCheck('sAuto', 'autoSens');
$('sSens').oninput = () => { cfg.sens = +$('sSens').value; saveCfg(); meterPaint(); };
bindCheck('sEc', 'ec', reloadMic); bindCheck('sAgc', 'agc', reloadMic);
$('sTest').onclick = toggleMicTest;
bindCheck('sSfx', 'sfx'); bindCheck('sSfxVoice', 'sfxVoice'); bindCheck('sSfxMute', 'sfxMute'); bindCheck('sSfxMsg', 'sfxMsg'); bindCheck('sSfxLive', 'sfxLive');
$('sSfxVol').oninput = () => { cfg.sfxVol = +$('sSfxVol').value; saveCfg(); };
$('sSfxVol').onchange = () => sfx('peerJoin');
bindCheck('sNotifMsg', 'notifyMsg', () => { if (cfg.notifyMsg && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); });
bindCheck('sNotifMention', 'notifyMention');
$('sSfxTest').onclick = () => ['peerJoin', 'mute', 'unmute', 'msg', 'mention', 'live', 'peerLeave'].forEach((k, i) => setTimeout(() => { lastMsgSound = 0; sfx(k); }, i * 450));
bindSeg('sDensity', 'density', applyLook);
$('sFont').oninput = () => { cfg.font = +$('sFont').value; saveCfg(); applyLook(); $('sFontV').textContent = cfg.font + 'px'; };
bindCheck('sMembers', 'members', applyLook);
bindCheck('sPreviews', 'previews', () => view.type === 'text' && renderMessages(true));
bindCheck('sAutoJoin', 'autoJoin');
bindCheck('sIdle', 'autoIdle');
$('sTray').onchange = async () => { appSettings = await window.desk.setAppSettings({ closeToTray: $('sTray').checked }); renderSettings(); };
$('sLogin').onchange = async () => { appSettings = await window.desk.setAppSettings({ openAtLogin: $('sLogin').checked }); renderSettings(); };
const setOv = async patch => { if (!isDesk) return; appSettings = await window.desk.setAppSettings({ overlay: patch }); renderSettings(); };
$('sOv').onchange = () => setOv({ enabled: $('sOv').checked });
$('sOvMsgs').onchange = () => setOv({ msgs: $('sOvMsgs').checked });
$('sOvCorner').querySelectorAll('button').forEach(b => b.onclick = () => setOv({ corner: b.dataset.v }));
function applyLook(){
  document.documentElement.style.setProperty('--fs', cfg.font + 'px');
  document.body.classList.toggle('compact', cfg.density === 'compact');
  document.body.classList.toggle('no-members', !cfg.members || view.type === 'voice');
  $('memBtn').classList.toggle('on', cfg.members);
}

// celular: gaveta de canais
const closeDrawer = () => document.body.classList.remove('drawer');
$('menuBtn').onclick = e => { e.stopPropagation(); document.body.classList.toggle('drawer'); };
document.querySelector('.main').addEventListener('click', e => { if (!e.target.closest('#menuBtn')) closeDrawer(); });

// ======================= integração com o app (atalhos globais, bandeja, foco) =======================
if (isDesk) {
  window.desk.onHotkey(h => { if (h && !capturing) onHotkey(h.action, !!h.down); });
  window.desk.onTrayAction(a => { if (a === 'mute') toggleMic(); else if (a === 'deafen') setDeaf(!deaf); else if (a === 'leave') leaveVoice(); });
  window.desk.onWindowFocus && window.desk.onWindowFocus(v => onFocusChange(v));
  window.desk.getAppSettings().then(s => {
    appSettings = s;
    const local = Object.values(cfg.binds).some(Boolean), app = Object.values(s.binds || {}).some(Boolean);
    if (app || !local) { cfg.binds = Object.assign({}, DEF_CFG.binds, s.binds || {}); saveCfg(); }
    else window.desk.setAppSettings({ binds: cfg.binds }).then(x => { appSettings = x; applyHookState(); });
    applyHookState();
  }).catch(() => {});
}

// ======================= atualização pelo app =======================
let upd = null, updHidden = '', updNotes = false;
const WHY = {
  dmg: 'Você abriu o Respawn direto do .dmg. Arraste ele para a pasta Aplicativos para atualizar pelo app.',
  quarantine: 'O Mac ainda está segurando o Respawn em quarentena. Rode uma vez o comando do Terminal do README e da próxima vez ele atualiza sozinho.',
  perm: 'Sem permissão para trocar o app na pasta onde ele está.',
  bundle: 'Não achei onde o Respawn está instalado.'
};
function fmtMB(n){ return (n / 1048576).toFixed(n > 104857600 ? 0 : 1).replace('.', ',') + ' MB'; }
function renderUpdate(){
  const box = $('upd'), st = upd || {};
  const has = st.version && ['available', 'downloading', 'installing', 'error'].includes(st.status) && !(st.status === 'error' && !st.page);
  $('srvUpd').classList.toggle('hidden', !(st.version && st.status !== 'none'));
  $('srvUpd').title = st.version ? 'Atualizar para a versão ' + st.version : '';
  // configurações → App
  $('sVer').textContent = 'Versão ' + (st.current || '—');
  const n = $('sUpdNote');
  if (st.status === 'checking') n.textContent = 'Procurando…';
  else if (st.status === 'none') n.innerHTML = '<span class="ok">Você está na versão mais nova.</span>';
  else if (st.status === 'available') n.textContent = 'A versão ' + st.version + ' está disponível.';
  else if (st.status === 'downloading') n.textContent = 'Baixando a versão ' + st.version + '…';
  else if (st.status === 'installing') n.textContent = 'Instalando… o Respawn vai abrir de novo sozinho.';
  else if (st.status === 'error') n.textContent = 'Não deu para ' + (st.version ? 'atualizar' : 'procurar atualizações') + ': ' + (st.error || 'erro desconhecido') + '.';
  $('sUpdCheck').disabled = ['checking', 'downloading', 'installing'].includes(st.status);

  const busy = st.status === 'downloading' || st.status === 'installing';
  if (!has || (!busy && st.status !== 'error' && updHidden === st.version)) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  let h = '';
  if (st.status === 'available' || st.status === 'error') {
    h = `<h4>${st.status === 'error' ? 'A atualização não deu certo' : 'Respawn <b>' + esc(st.version) + '</b> chegou'}</h4>`;
    if (st.status === 'error') h += `<p>${esc(st.error || '')}. Dá para tentar de novo ou baixar pelo site.</p>`;
    else if (st.auto) h += `<p>Leva menos de um minuto: o app baixa, instala e abre de novo sozinho.${myVoice ? ' <b>Você vai sair da voz por alguns segundos.</b>' : ''} <a data-u="notes">${updNotes ? 'Esconder' : 'Ver'} novidades</a></p>`;
    else h += `<p>${esc(WHY[st.why] || 'Baixe a versão nova pelo site.')} <a data-u="notes">${updNotes ? 'Esconder' : 'Ver'} novidades</a></p>`;
    if (updNotes && st.notes) h += `<div class="upd-notes">${esc(st.notes.replace(/\*\*|__|`/g, '').replace(/^#+\s*/gm, ''))}</div>`;
    h += '<div class="upd-btns">';
    if (st.auto) h += `<button class="btn go" data-u="go">${st.status === 'error' ? 'Tentar de novo' : 'Atualizar agora'}</button>`;
    h += `<button class="btn sec" data-u="site">${st.auto ? 'Baixar pelo site' : 'Abrir a página de download'}</button><button class="btn sec" data-u="later">Depois</button></div>`;
  } else if (st.status === 'downloading') {
    const pct = Math.round((st.progress || 0) * 100);
    h = `<h4>Baixando o Respawn <b>${esc(st.version)}</b>… ${pct}%</h4><p>${st.total ? fmtMB(st.got || 0) + ' de ' + fmtMB(st.total) : 'Pode continuar usando o app enquanto isso.'}</p><div class="upd-bar"><i style="width:${pct}%"></i></div>`;
  } else {
    h = `<h4>Instalando o Respawn <b>${esc(st.version)}</b>…</h4><p>O app vai fechar e abrir de novo sozinho em alguns segundos.${window.desk.platform === 'darwin' ? ' Se a transmissão ou os atalhos pararem, ative o Respawn de novo em Gravação de Tela e Acessibilidade.' : ''}</p><div class="upd-bar"><i style="width:100%"></i></div>`;
  }
  box.innerHTML = h;
}
function startUpdate(){
  if (!upd || !upd.version) return;
  updHidden = '';
  if (!upd.auto) { window.desk.openRelease(); return; }
  try { for (const R of rooms.values()) for (const p of R.peers.values()) if (p.conn && p.conn.open) p.conn.send({ t: 'bye' }); } catch {}
  window.desk.installUpdate();
}
if (isDesk && window.desk.updateState) {
  $('upd').onclick = e => {
    const a = e.target.closest('[data-u]'); if (!a) return;
    const u = a.dataset.u;
    if (u === 'go') startUpdate();
    else if (u === 'site') window.desk.openRelease();
    else if (u === 'later') { updHidden = upd.version; renderUpdate(); }
    else if (u === 'notes') { updNotes = !updNotes; renderUpdate(); }
  };
  $('srvUpd').onclick = () => { updHidden = ''; renderUpdate(); };
  $('sUpdCheck').onclick = async () => { updHidden = ''; upd = await window.desk.checkUpdate(); renderUpdate(); };
  window.desk.onUpdateState(st => { upd = st; renderUpdate(); });
  window.desk.onTrayAction(a => { if (a === 'update') startUpdate(); });
  window.desk.updateState().then(st => { upd = st; renderUpdate(); }).catch(() => {});
} else { $('sVer').textContent = 'Versão do navegador'; $('sUpdCheck').classList.add('hidden'); }

// diagnóstico (só ligado nos testes)
if (store.get('rs-debug', false)) {
  window.__rs = () => ({ pttDown, gateOn, micOn, deaf, mode: cfg.mode, micLevel, thr: threshold(), hookOn, users: [...micUsers], voice: myVoice, unread: unreadAway, watchers: [...watchers], room, rnn: !!(mic && mic.rnn) });
  window.__rsPcs = () => vpeerList().filter(p => p.call && p.call.peerConnection).map(p => ({ name: p.name, pc: p.call.peerConnection }));
}

// ======================= início =======================
window.addEventListener('beforeunload', () => { for (const R of [...rooms.values()]) { try { roomDisconnect(R); } catch {} } });
applyLook();
renderMe();
renderRail();
(() => {
  if (!profile.name || !servers.length) return showWelcome();
  const last = store.get('rs-active', '');
  const code = servers.some(s => s.code === last) ? last : servers[0].code;
  if (cfg.autoJoin) enterRoom(code);
  else { renderRail(); toast('Escolha um servidor na barra da esquerda'); }
})();

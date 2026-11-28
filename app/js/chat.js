// Respawn — chat: mensagens, respostas, edições, reações, arquivos e prévias de links
'use strict';

const msgs = new Map();          // id -> mensagem (servidor aberto)
const fileUrls = new Map();      // id do arquivo -> endereço local para mostrar
const fileState = new Map();     // id -> 'loading' | 'missing'
let lastRead = {};               // canal -> horário da última mensagem lida
let readMarkAt = 0;              // para desenhar a linha "NOVAS"
let replyTo = null, editingId = null;
let unreadAway = 0, appFocused = true;

// ---------- carregar e guardar ----------
async function loadRoomMessages(){
  msgs.clear();
  const list = await db.bySrv(room);
  for (const m of list) msgs.set(m.id, m);
  // 1.x guardava o histórico no localStorage: traz para o banco novo uma vez
  const old = store.get('rs-hist-' + room, null);
  if (Array.isArray(old) && old.length) {
    for (const o of old) { const m = cleanMsg(Object.assign({ ch: 'lobby', v: 1 }, o)); if (m && !msgs.has(m.id)) { msgs.set(m.id, m); db.put('msgs', m); } }
    store.del('rs-hist-' + room);
  }
  lastRead = store.get('rs-read-' + room, {});
}
function saveMsg(m){ msgs.set(m.id, m); db.put('msgs', m); }
function cleanMsg(m, srv = room){
  if (!m || typeof m !== 'object' || !m.id) return null;
  const o = {
    id: String(m.id).slice(0, 64), srv, ch: String(m.ch || 'lobby').slice(0, 24),
    uid: String(m.uid || '').slice(0, 40), from: String(m.from || '').slice(0, 24), text: String(m.text || '').slice(0, 4000),
    ts: +m.ts || Date.now(), v: Math.max(0, m.v | 0), edited: +m.edited || 0, deleted: !!m.deleted,
    reply: m.reply ? String(m.reply).slice(0, 64) : null, reactions: {}
  };
  if (m.reactions && typeof m.reactions === 'object') {
    for (const [e, us] of Object.entries(m.reactions).slice(0, 20)) {
      if (!Array.isArray(us) || e.length > 16) continue;
      const list = [...new Set(us.map(String))].slice(0, 50);
      if (list.length) o.reactions[e] = list;
    }
  }
  if (m.file && typeof m.file === 'object') o.file = { id: String(m.file.id || '').slice(0, 64), name: String(m.file.name || 'arquivo').slice(0, 120), size: Math.max(0, +m.file.size || 0), type: String(m.file.type || '').slice(0, 80) };
  if (typeof m.img === 'string' && m.img.startsWith('data:image/') && m.img.length < 3e6) o.img = m.img;
  if (o.deleted) { o.text = ''; delete o.file; delete o.img; o.reactions = {}; }
  return o;
}
const chanMsgs = ch => [...msgs.values()].filter(m => m.ch === ch).sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1));

// ---------- receber ----------
function onMsgUpsert(p, raw){
  const m = cleanMsg(raw);
  if (!m) return;
  const cur = msgs.get(m.id);
  if (cur && m.v <= cur.v) return;
  saveMsg(m);
  if (!cur) {
    const t = typingNames.get(p.id); if (t) { clearTimeout(t.timer); typingNames.delete(p.id); renderTyping(); }
    if (m.uid !== me.uid && Date.now() - m.ts < 60000) incoming(m);
  }
  if (view.type === 'text' && view.id === m.ch) {
    if (!cur) appendOrRender(m); else rerenderMsg(m.id);
    if (appFocused) markRead();
  }
  renderChannels();
}
// sincronia: cada um manda o que tem; o outro devolve o que falta ou está mais novo
function sendSyncTo(p){
  if (p.room !== CR) return bgSendSync(p);
  const ids = [...msgs.values()].sort((a, b) => b.ts - a.ts).slice(0, 600).map(m => [m.id, m.v]);
  sendTo(p, { t: 'sync', srv: room, ids });
}

// ---------- servidor em segundo plano (o da chamada, enquanto você olha outro) ----------
// as mensagens vão direto para o banco; quando você volta para ele, elas aparecem
async function bgSendSync(p){
  const R = p.room, list = await db.bySrv(R.code);
  sendTo(p, { t: 'sync', srv: R.code, ids: list.sort((a, b) => b.ts - a.ts).slice(0, 600).map(m => [m.id, m.v]) });
}
async function bgSync(R, p, d){
  if (d.srv && d.srv !== R.code) return;
  const have = new Map(Array.isArray(d.ids) ? d.ids.filter(x => Array.isArray(x)).map(x => [String(x[0]), x[1] | 0]) : []);
  const list = await db.bySrv(R.code);
  for (const m of list.filter(m => !have.has(m.id) || have.get(m.id) < m.v).sort((a, b) => a.ts - b.ts).slice(-300)) sendTo(p, { t: 'msg', m });
}
async function bgMsg(R, p, raw){
  const m = cleanMsg(raw, R.code);
  if (!m) return;
  const cur = await db.get('msgs', m.id);
  if (cur && m.v <= cur.v) return;
  if (R === CR) return onMsgUpsert(p, raw);      // voltou para esse servidor enquanto lia o banco
  await db.put('msgs', m);
  if (cur || m.deleted || m.uid === me.uid) return;
  const read = store.get('rs-read-' + R.code, {});
  if (m.ts <= (read[m.ch] || 0)) return;
  const mention = isMention(m.text);
  R.unread++; if (mention) R.mentions++;
  renderRail();
  if (Date.now() - m.ts > 60000) return;
  if (typeof overlayMsg === 'function') overlayMsg(m);
  const dnd = myStatus() === 'dnd';
  if (!dnd && mention) sfx('mention');
  if (!appFocused) { unreadAway++; updateUnread(); isDesk && window.desk.attention(); }
  if (!dnd && ((cfg.notifyMsg && !appFocused) || (mention && cfg.notifyMention)) && 'Notification' in window && Notification.permission === 'granted') {
    try {
      const ch = (R.srvCfg?.channels || []).find(c => c.id === m.ch);
      const n = new Notification((mention ? '@ ' : '') + (m.from || 'Respawn') + ' (' + (R.srvCfg?.name || R.code) + (ch ? ' · #' + ch.name : '') + ')', { body: m.file ? '📎 ' + m.file.name : m.text, silent: true });
      n.onclick = async () => { isDesk ? window.desk.showWindow() : window.focus(); await enterRoom(R.code); openText(m.ch); };
    } catch {}
  }
}
function onSync(p, d){
  if (d.srv && d.srv !== room) return;
  const have = new Map(Array.isArray(d.ids) ? d.ids.filter(x => Array.isArray(x)).map(x => [String(x[0]), x[1] | 0]) : []);
  const legacy = Array.isArray(d.ids) && d.ids.length && !Array.isArray(d.ids[0]);   // 1.x mandava só os ids
  if (legacy) for (const id of d.ids) have.set(String(id), 1 << 30);
  const send = [...msgs.values()].filter(m => !have.has(m.id) || have.get(m.id) < m.v).sort((a, b) => a.ts - b.ts).slice(-300);
  for (const m of send) sendTo(p, { t: 'msg', m });
}

function incoming(m){
  if (typeof overlayMsg === 'function') overlayMsg(m);
  const mention = isMention(m.text);
  const away = !appFocused;
  const elsewhere = !(view.type === 'text' && view.id === m.ch);
  const dnd = myStatus() === 'dnd';
  if (!dnd) { if (mention) sfx('mention'); else if (away) sfx('msg'); }
  if (!away && !(mention && elsewhere)) return;
  if (away) { unreadAway++; updateUnread(); isDesk && window.desk.attention(); }
  if (!dnd && (away || elsewhere) && (cfg.notifyMsg && away || (mention && cfg.notifyMention))) notify(m, mention);
}
function notify(m, mention){
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const where = chById(m.ch) ? ' (#' + chById(m.ch).name + ')' : '';
    const n = new Notification((mention ? '@ ' : '') + (m.from || 'Respawn') + where, { body: m.file ? '📎 ' + m.file.name : m.text, silent: true, icon: userOf(m.uid).avatar || undefined });
    n.onclick = () => { isDesk ? window.desk.showWindow() : window.focus(); openText(m.ch); };
  } catch {}
}
function updateUnread(){ document.title = unreadAway ? `(${unreadAway}) Respawn` : 'Respawn'; pushTray(); }

// ---------- enviar e mudar ----------
function newMsg(text, extra){
  return Object.assign({ id: me.uid + '-' + Date.now().toString(36) + rid(4), srv: room, ch: view.id, uid: me.uid, from: profile.name,
                         text, ts: Date.now(), v: 1, edited: 0, deleted: false, reply: replyTo, reactions: {} }, extra || {});
}
function sendMsg(text, extra){
  if (!room || view.type !== 'text') return;
  if (!text && !(extra && extra.file)) return;
  const m = newMsg(text, extra);
  saveMsg(m);
  broadcast({ t: 'msg', m });
  setReply(null);
  appendOrRender(m, true);
  markRead();
  renderChannels();
}
function bump(m){ m.v = (m.v | 0) + 1; saveMsg(m); broadcast({ t: 'msg', m }); rerenderMsg(m.id); renderChannels(); }
function editMsg(id, text){
  const m = msgs.get(id); if (!m || m.uid !== me.uid) return;
  text = text.trim();
  if (!text && !m.file) return deleteMsg(id, true);
  if (text === m.text) return;
  m.text = text.slice(0, 4000); m.edited = Date.now(); bump(m);
}
async function deleteMsg(id, skipConfirm){
  const m = msgs.get(id); if (!m || m.uid !== me.uid) return;
  if (!skipConfirm && !(await confirmDlg('Apagar mensagem', 'Tem certeza? A mensagem some para todo mundo que estiver online (e para quem entrar depois).', 'Apagar'))) return;
  m.deleted = true; m.text = ''; delete m.file; delete m.img; m.reactions = {}; bump(m);
}
function toggleReact(id, emoji){
  const m = msgs.get(id); if (!m || m.deleted) return;
  const list = m.reactions[emoji] || [];
  const i = list.indexOf(me.uid);
  if (i >= 0) list.splice(i, 1); else list.push(me.uid);
  if (list.length) m.reactions[emoji] = list; else delete m.reactions[emoji];
  bump(m);
}

// ---------- arquivos (vão direto de um computador para o outro) ----------
async function sendFiles(files, text){
  let first = true;
  for (const f of files) {
    if (f.size > FILE_MAX) { toast(`"${f.name}" passa de ${fmtSize(FILE_MAX)} — não dá para enviar`); continue; }
    const id = rid(18);
    await db.put('files', { id, blob: f, name: f.name, type: f.type, size: f.size });
    fileUrls.set(id, URL.createObjectURL(f));
    sendMsg(first ? (text || '') : '', { file: { id, name: f.name || 'arquivo', size: f.size, type: f.type || '' } });
    first = false;
  }
}
const pendingReq = new Map();
const isMedia = f => /^(image|video)\//.test(f.type || '');
async function ensureFile(m, force){
  const f = m.file;
  if (!f || fileUrls.has(f.id) || pendingReq.has(f.id)) return;
  const rec = await db.get('files', f.id);
  if (rec && rec.blob) { fileUrls.set(f.id, URL.createObjectURL(rec.blob)); rerenderMsg(m.id); return; }
  if (force || (isMedia(f) && f.size <= 12 * 1024 * 1024)) requestFile(f.id, m.uid, m.id);
}
function requestFile(fid, authorUid, msgId){
  const cands = livePeers().sort((a, b) => (b.uid === authorUid) - (a.uid === authorUid)).map(p => p.id);
  if (!cands.length) { fileState.set(fid, 'missing'); rerenderMsg(msgId); return; }
  const r = { cands, idx: -1, from: null, chunks: [], got: 0, n: 0, msgId, timer: null };
  pendingReq.set(fid, r);
  fileState.set(fid, 'loading');
  askNext(fid);
}
function askNext(fid){
  const r = pendingReq.get(fid); if (!r) return;
  clearTimeout(r.timer);
  r.idx++; r.from = null; r.chunks = []; r.got = 0; r.n = 0;
  if (r.idx >= r.cands.length) { pendingReq.delete(fid); fileState.set(fid, 'missing'); rerenderMsg(r.msgId); return; }
  const p = peers.get(r.cands[r.idx]);
  if (!p) return askNext(fid);
  sendTo(p, { t: 'fq', id: fid });
  r.timer = setTimeout(() => askNext(fid), 6000);
}
async function onFileRequest(p, d){
  const rec = await db.get('files', String(d.id || ''));
  if (!rec || !rec.blob) return sendTo(p, { t: 'fn', id: d.id });
  const buf = await rec.blob.arrayBuffer();
  const CH = 48 * 1024, n = Math.max(1, Math.ceil(buf.byteLength / CH));
  const buffered = c => (c.dataChannel?.bufferedAmount || 0) + (c.bufferSize || 0);
  for (let i = 0; i < n; i++) {
    while (p.conn && p.conn.open && buffered(p.conn) > 1000000) await new Promise(r => setTimeout(r, 30));
    if (!p.conn || !p.conn.open) return;
    sendTo(p, { t: 'fc', id: rec.id, i, n, type: rec.type, b: buf.slice(i * CH, (i + 1) * CH) });
  }
}
function onFileChunk(p, d){
  const fid = String(d.id || ''), r = pendingReq.get(fid);
  if (!r || (r.from && r.from !== p.id)) return;
  r.from = p.id; r.n = d.n | 0;
  clearTimeout(r.timer); r.timer = setTimeout(() => askNext(fid), 15000);
  const i = d.i | 0;
  if (i < 0 || i >= r.n || r.chunks[i]) return;
  const b = d.b instanceof ArrayBuffer ? d.b : (d.b && d.b.buffer) ? d.b.buffer.slice(d.b.byteOffset, d.b.byteOffset + d.b.byteLength) : null;
  if (!b) return;
  r.chunks[i] = b; r.got++;
  const bar = document.querySelector(`.prog[data-f="${fid}"] i`);
  if (bar) bar.style.width = Math.round(r.got / r.n * 100) + '%';
  if (r.got === r.n) {
    clearTimeout(r.timer); pendingReq.delete(fid); fileState.delete(fid);
    const m = msgs.get(r.msgId);
    const blob = new Blob(r.chunks, { type: (m && m.file && m.file.type) || d.type || '' });
    db.put('files', { id: fid, blob, name: m?.file?.name || 'arquivo', type: blob.type, size: blob.size });
    fileUrls.set(fid, URL.createObjectURL(blob));
    rerenderMsg(r.msgId);
    if (r.download) downloadFile(fid, m?.file?.name);
  }
}
function onFileMissing(p, d){
  const r = pendingReq.get(String(d.id || ''));
  if (r && r.cands[r.idx] === p.id) askNext(String(d.id));
}
function downloadFile(fid, name){
  const url = fileUrls.get(fid); if (!url) return;
  const a = document.createElement('a'); a.href = url; a.download = name || 'arquivo'; document.body.appendChild(a); a.click(); a.remove();
}

// ---------- prévias de links ----------
const previewCache = new Map();
function firstLink(text){
  const t = String(text || '').replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  const m = /\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/.exec(t);
  return m ? m[0] : null;
}
async function loadPreview(id, url){
  if (!cfg.previews) return;
  let pv = previewCache.get(url);
  if (pv === undefined) {
    if (/\.(png|jpe?g|gif|webp)(\?.*)?$/i.test(url)) pv = { image: url, imageOnly: true };
    else if (isDesk && window.desk.linkPreview) { try { pv = await window.desk.linkPreview(url); } catch { pv = null; } }
    else pv = null;
    previewCache.set(url, pv);
  }
  const el = document.querySelector(`.msg[data-id="${CSS.escape(id)}"] .body`);
  if (!el || !pv || el.querySelector('.embed, .att.linkimg')) return;
  const div = document.createElement('div');
  if (pv.imageOnly) { div.className = 'att linkimg'; div.innerHTML = `<img src="${esc(pv.image)}" alt="" loading="lazy">`; }
  else if (pv.title || pv.description) {
    div.className = 'embed';
    div.innerHTML = (pv.site ? `<div class="es">${esc(pv.site)}</div>` : '') + `<a class="et" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(pv.title || url)}</a>` +
      (pv.description ? `<div class="ed">${esc(pv.description)}</div>` : '') + (pv.image ? `<img src="${esc(pv.image)}" alt="" loading="lazy">` : '');
  } else return;
  const reacts = el.querySelector('.reacts');
  el.insertBefore(div, reacts);
  const box = $('msgs'); if (box._stick) box.scrollTop = box.scrollHeight;
}

// ---------- desenhar ----------
function attachmentHtml(m){
  if (m.img) return `<div class="att"><img src="${esc(m.img)}" alt="imagem" data-zoom="1"></div>`;
  const f = m.file; if (!f) return '';
  const url = fileUrls.get(f.id), st = fileState.get(f.id);
  if (url && /^image\//.test(f.type)) return `<div class="att"><img src="${url}" alt="${esc(f.name)}" data-zoom="1"></div>`;
  if (url && /^video\//.test(f.type)) return `<div class="att"><video src="${url}" controls preload="metadata"></video></div>`;
  const icon = /^image\//.test(f.type) ? '🖼️' : /^video\//.test(f.type) ? '🎬' : /^audio\//.test(f.type) ? '🎵' : /zip|rar|7z|tar/.test(f.type + f.name) ? '🗜️' : '📄';
  let action;
  if (url) action = `<button class="fdl" data-dl="${esc(f.id)}">Baixar</button>`;
  else if (st === 'loading') action = '';
  else if (st === 'missing') action = `<button class="fdl" data-get="${esc(f.id)}" title="Ninguém online tem esse arquivo agora — tenta de novo quando quem enviou estiver online">Tentar de novo</button>`;
  else action = `<button class="fdl" data-get="${esc(f.id)}">Baixar</button>`;
  const sub = st === 'loading' ? 'recebendo…' : st === 'missing' ? 'quem tem o arquivo não está online' : fmtSize(f.size);
  return `<div class="att"><div class="filecard"><span class="fi">${icon}</span><div class="fn"><b>${esc(f.name)}</b><span>${sub}</span>${st === 'loading' ? `<div class="prog" data-f="${esc(f.id)}"><i></i></div>` : ''}</div>${action}</div></div>`;
}
function reactionsHtml(m){
  const e = Object.entries(m.reactions || {});
  if (!e.length) return '<div class="reacts"></div>';
  return '<div class="reacts">' + e.map(([emo, us]) => {
    const who = us.map(nameOf).slice(0, 8).join(', ') + (us.length > 8 ? '…' : '');
    return `<button class="react${us.includes(me.uid) ? ' mine' : ''}" data-react="${esc(emo)}" title="${esc(who)}">${esc(emo)} <b>${us.length}</b></button>`;
  }).join('') + `<button class="react" data-react-add="1" title="Adicionar reação">😀＋</button></div>`;
}
function msgHtml(m, cont){
  const u = userOf(m.uid);
  const mine = m.uid === me.uid;
  const name = esc(u.online || m.uid === me.uid ? u.name : (m.from || u.name));
  const color = u.color || colorFor(m.uid);
  const mention = !mine && isMention(m.text);
  let reply = '';
  if (m.reply) {
    const r = msgs.get(m.reply);
    reply = r ? `<div class="reply" data-jump="${esc(r.id)}">${avatarHtml(userOf(r.uid), 16)}<b>${esc(nameOf(r.uid) || r.from)}</b><span>${r.deleted ? '<i>mensagem apagada</i>' : esc((r.text || (r.file ? '📎 ' + r.file.name : '')).slice(0, 120))}</span></div>`
              : `<div class="reply"><span><i>mensagem original não encontrada</i></span></div>`;
  }
  const body = m.deleted ? '<div class="txt deleted">mensagem apagada</div>'
    : (editingId === m.id
      ? `<div class="edit-box"><textarea data-edit="${esc(m.id)}">${esc(m.text)}</textarea><div class="eh">Esc para <a data-edit-cancel>cancelar</a> · Enter para <a data-edit-save>salvar</a></div></div>`
      : (m.text ? `<div class="txt">${md(m.text)}${m.edited ? '<span class="edited" title="' + esc(new Date(m.edited).toLocaleString('pt-BR')) + '">(editada)</span>' : ''}</div>` : ''));
  const tools = m.deleted ? '' : `<div class="mtools"><button data-act="react" title="Reagir">😀</button><button data-act="reply" title="Responder">↩️</button>${mine ? '<button data-act="edit" title="Editar">✏️</button><button data-act="del" class="danger" title="Apagar">🗑️</button>' : ''}</div>`;
  return `<div class="msg${cont ? ' cont' : ''}${mention ? ' mention' : ''}${editingId === m.id ? ' editing' : ''}" data-id="${esc(m.id)}">
    <div class="gutter">${avatarHtml(u, 40)}<time>${hhmm(m.ts)}</time></div>
    <div class="body">${reply}<div class="line"><span class="meta"><span class="who" data-user="${esc(m.uid)}" style="color:${color}">${name}</span><time title="${esc(new Date(m.ts).toLocaleString('pt-BR'))}">${dayLabel(m.ts) === 'Hoje' ? 'Hoje às ' + hhmm(m.ts) : dayLabel(m.ts) + ' ' + hhmm(m.ts)}</time></span>${body}</div>${m.deleted ? '' : attachmentHtml(m)}${m.deleted ? '' : reactionsHtml(m)}</div>
    ${tools}</div>`;
}
let rendered = [];   // mensagens desenhadas no canal aberto (em ordem)
function groupWith(prev, m){
  return prev && prev.uid === m.uid && !m.reply && m.ts - prev.ts < 7 * 60000 && dayLabel(prev.ts) === dayLabel(m.ts) && !prev.deleted && !m.deleted;
}
function renderMessages(keepScroll){
  const box = $('msgs');
  if (view.type !== 'text') return;
  const ch = chById(view.id);
  const list = chanMsgs(view.id).slice(-400);
  rendered = list;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const oldTop = box.scrollTop;
  let html = `<div class="welcome"><div class="big cut">#</div><h2>Bem-vindos a #${esc(ch ? ch.name : 'geral')}!</h2><p>Este é o começo do canal #${esc(ch ? ch.name : 'geral')}. As mensagens vão direto entre os computadores de quem está no servidor.</p></div>`;
  let prev = null, lineDone = false;
  for (const m of list) {
    if (!prev || dayLabel(prev.ts) !== dayLabel(m.ts)) { html += `<div class="day">${esc(dayLabel(m.ts))}</div>`; prev = null; }
    if (!lineDone && readMarkAt && m.ts > readMarkAt && m.uid !== me.uid) { html += '<div class="newline">NOVAS</div>'; lineDone = true; prev = null; }
    html += msgHtml(m, groupWith(prev, m));
    prev = m;
  }
  box.innerHTML = html;
  if (keepScroll && !atBottom) box.scrollTop = oldTop;
  else box.scrollTop = box.scrollHeight;
  box._stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  afterRender(list);
}
function afterRender(list){
  for (const m of list) {
    if (m.deleted) continue;
    if (m.file && !fileUrls.has(m.file.id)) ensureFile(m);
    const link = firstLink(m.text);
    if (link) loadPreview(m.id, link);
  }
}
function appendOrRender(m, mine){
  const box = $('msgs');
  const last = rendered[rendered.length - 1];
  if (last && m.ts < last.ts) return renderMessages(true);
  const atBottom = mine || box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  let html = '';
  if (!last || dayLabel(last.ts) !== dayLabel(m.ts)) html += `<div class="day">${esc(dayLabel(m.ts))}</div>`;
  html += msgHtml(m, groupWith(last && dayLabel(last.ts) === dayLabel(m.ts) ? last : null, m));
  box.insertAdjacentHTML('beforeend', html);
  rendered.push(m);
  if (atBottom) box.scrollTop = box.scrollHeight;
  box._stick = atBottom;
  afterRender([m]);
}
function rerenderMsg(id){
  if (view.type !== 'text') return;
  const el = document.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
  const m = msgs.get(id);
  if (!el || !m) return;
  const box = $('msgs');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const cont = el.classList.contains('cont');
  const tmp = document.createElement('div'); tmp.innerHTML = msgHtml(m, cont && !m.deleted);
  el.replaceWith(tmp.firstElementChild);
  if (atBottom) box.scrollTop = box.scrollHeight;
  afterRender([m]);
  if (editingId === id) { const ta = document.querySelector(`[data-edit="${CSS.escape(id)}"]`); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); autoGrow(ta); } }
}
function sysMsg(html){
  if (view.type !== 'text') return;
  const box = $('msgs');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const el = document.createElement('div'); el.className = 'sys'; el.innerHTML = '→ ' + html;
  box.appendChild(el);
  rendered.push({ uid: '', ts: Date.now(), sys: true });
  if (atBottom) box.scrollTop = box.scrollHeight;
}
function renderTyping(){
  const names = [...typingNames.entries()].filter(([, t]) => view.type === 'text' && t.ch === view.id).map(([id]) => peers.get(id)?.name).filter(Boolean);
  $('typing').innerHTML = !names.length ? '' : names.length === 1 ? `<b>${esc(names[0])}</b> está digitando…`
    : names.length <= 3 ? names.map(n => `<b>${esc(n)}</b>`).join(', ') + ' estão digitando…' : 'Várias pessoas estão digitando…';
}

// ---------- lido / não lido ----------
function markRead(){
  if (view.type !== 'text') return;
  const list = chanMsgs(view.id);
  const last = list.length ? list[list.length - 1].ts : 0;
  if ((lastRead[view.id] || 0) < last) { lastRead[view.id] = last; store.set('rs-read-' + room, lastRead); renderChannels(); }
}
function chanStats(){
  const s = {};
  for (const m of msgs.values()) {
    if (m.deleted || m.uid === me.uid) continue;
    if (m.ts <= (lastRead[m.ch] || 0)) continue;
    const x = s[m.ch] || (s[m.ch] = { unread: 0, mentions: 0 });
    x.unread++;
    if (isMention(m.text)) x.mentions++;
  }
  return s;
}

// ---------- caixa de texto ----------
const input = $('input');
function autoGrow(ta){ ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px'; }
function setReply(id){
  replyTo = id;
  const m = id && msgs.get(id);
  $('replyBar').classList.toggle('hidden', !m);
  if (m) { $('replyTxt').innerHTML = `Respondendo a <b>${esc(nameOf(m.uid) || m.from)}</b>`; input.focus(); }
}
$('replyX').onclick = () => setReply(null);
let lastTypingSent = 0;
input.addEventListener('input', () => {
  autoGrow(input);
  if (input.value && Date.now() - lastTypingSent > 2500) { lastTypingSent = Date.now(); broadcast({ t: 'typing', ch: view.id }); }
  updateAutocomplete();
});
input.addEventListener('keydown', e => {
  if (acOpen() && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) { acKey(e); return; }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    const v = input.value.trim();
    if (!v) return;
    input.value = ''; autoGrow(input);
    sendMsg(v);
  } else if (e.key === 'Escape') { if (replyTo) setReply(null); }
  else if (e.key === 'ArrowUp' && !input.value) {
    const mine = rendered.filter(m => m.uid === me.uid && !m.deleted && !m.sys).pop();
    if (mine) { e.preventDefault(); startEdit(mine.id); }
  }
});
input.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); sendFiles(files, input.value.trim()); input.value = ''; autoGrow(input); }
});
$('attachBtn').onclick = () => $('fileIn').click();
$('fileIn').onchange = () => { const f = [...$('fileIn').files]; $('fileIn').value = ''; if (f.length) { sendFiles(f, input.value.trim()); input.value = ''; autoGrow(input); } };
// arrastar e soltar arquivos no chat
let dragDepth = 0;
$('textView').addEventListener('dragenter', e => { if ([...e.dataTransfer.types].includes('Files')) { dragDepth++; $('drop').classList.remove('hidden'); } });
$('textView').addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').classList.add('hidden'); } });
$('textView').addEventListener('dragover', e => e.preventDefault());
$('textView').addEventListener('drop', e => { e.preventDefault(); dragDepth = 0; $('drop').classList.add('hidden'); const f = [...e.dataTransfer.files]; if (f.length) sendFiles(f, ''); });

// editar mensagem
function startEdit(id){ editingId = id; rerenderMsg(id); }
function stopEdit(save){
  const id = editingId; if (!id) return;
  const ta = document.querySelector(`[data-edit="${CSS.escape(id)}"]`);
  editingId = null;
  if (save && ta) editMsg(id, ta.value); else rerenderMsg(id);
  input.focus();
}

// ações nas mensagens (um único ouvinte para tudo)
$('msgs').addEventListener('click', e => {
  const t = e.target;
  const msgEl = t.closest('.msg');
  const id = msgEl?.dataset.id;
  if (t.closest('.spoiler')) { t.closest('.spoiler').classList.toggle('show'); return; }
  const who = t.closest('[data-user]'); if (who) { openProfile(who.dataset.user, who); return; }
  if (t.dataset.zoom) { const lb = document.createElement('div'); lb.className = 'lightbox'; const i = document.createElement('img'); i.src = t.src; lb.appendChild(i); lb.onclick = () => lb.remove(); document.body.appendChild(lb); return; }
  if (t.closest('.embed img')) { window.open(t.closest('.embed').querySelector('a').href, '_blank'); return; }
  const jump = t.closest('[data-jump]'); if (jump) { const el = document.querySelector(`.msg[data-id="${CSS.escape(jump.dataset.jump)}"]`); if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); } return; }
  const rb = t.closest('[data-react]'); if (rb && id) { toggleReact(id, rb.dataset.react); return; }
  if (t.closest('[data-react-add]') && id) { openEmoji(t.closest('[data-react-add]'), emo => toggleReact(id, emo)); return; }
  const dl = t.closest('[data-dl]'); if (dl) { downloadFile(dl.dataset.dl, msgs.get(id)?.file?.name); return; }
  const get = t.closest('[data-get]'); if (get && id) { fileState.delete(get.dataset.get); const m = msgs.get(id); requestFile(get.dataset.get, m.uid, id); const r = pendingReq.get(get.dataset.get); if (r && !isMedia(m.file)) r.download = true; rerenderMsg(id); return; }
  if (t.closest('[data-edit-cancel]')) { stopEdit(false); return; }
  if (t.closest('[data-edit-save]')) { stopEdit(true); return; }
  const act = t.closest('.mtools [data-act]');
  if (act && id) {
    const a = act.dataset.act;
    if (a === 'react') openEmoji(act, emo => toggleReact(id, emo), true);
    else if (a === 'reply') setReply(id);
    else if (a === 'edit') startEdit(id);
    else if (a === 'del') deleteMsg(id, e.shiftKey);
  }
});
$('msgs').addEventListener('keydown', e => {
  const ta = e.target.closest('[data-edit]'); if (!ta) return;
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); stopEdit(true); }
  else if (e.key === 'Escape') { e.preventDefault(); stopEdit(false); }
});
$('msgs').addEventListener('input', e => { if (e.target.matches('[data-edit]')) autoGrow(e.target); });
$('msgs').addEventListener('scroll', () => { const b = $('msgs'); b._stick = b.scrollHeight - b.scrollTop - b.clientHeight < 80; });

// ---------- @menções: sugestões enquanto digita ----------
let acItems = [], acSel = 0, acStart = -1;
const acOpen = () => !$('ac').classList.contains('hidden');
function updateAutocomplete(){
  const pos = input.selectionStart, before = input.value.slice(0, pos);
  const m = /(^|\s)@([^\s@]{0,24})$/.exec(before);
  if (!m) return closeAc();
  const q = m[2].toLowerCase();
  acStart = pos - m[2].length - 1;
  const names = new Map();
  for (const p of livePeers()) names.set(p.uid, { uid: p.uid, name: p.name, online: true });
  for (const [uid, k] of Object.entries(known)) if (!names.has(uid)) names.set(uid, { uid, name: k.name, online: false });
  acItems = [...names.values()].filter(x => x.name.toLowerCase().includes(q)).sort((a, b) => b.online - a.online || a.name.localeCompare(b.name)).slice(0, 8);
  if ('everyone'.startsWith(q) || 'todos'.startsWith(q)) acItems.push({ uid: '', name: 'everyone', special: 'Avisa todo mundo do servidor' });
  if (!acItems.length) return closeAc();
  acSel = 0; paintAc();
}
function paintAc(){
  const box = $('ac');
  box.innerHTML = '<div class="ah">Membros</div>' + acItems.map((x, i) => `<button data-i="${i}" class="${i === acSel ? 'sel' : ''}">${x.uid ? avatarHtml(userOf(x.uid), 24, { status: true }) : '<span style="width:24px;text-align:center">@</span>'}<span>${esc(x.name)}</span>${x.special ? `<span class="note" style="margin:0 0 0 auto">${esc(x.special)}</span>` : ''}</button>`).join('');
  box.classList.remove('hidden');
  box.querySelectorAll('button').forEach(b => b.onmousedown = e => { e.preventDefault(); acSel = +b.dataset.i; acPick(); });
}
function closeAc(){ $('ac').classList.add('hidden'); acItems = []; }
function acPick(){
  const x = acItems[acSel]; if (!x) return closeAc();
  const pos = input.selectionStart;
  input.value = input.value.slice(0, acStart) + '@' + x.name + ' ' + input.value.slice(pos);
  const np = acStart + x.name.length + 2;
  input.setSelectionRange(np, np);
  closeAc(); input.focus();
}
function acKey(e){
  e.preventDefault();
  if (e.key === 'ArrowDown') { acSel = (acSel + 1) % acItems.length; paintAc(); }
  else if (e.key === 'ArrowUp') { acSel = (acSel - 1 + acItems.length) % acItems.length; paintAc(); }
  else if (e.key === 'Escape') closeAc();
  else acPick();
}
input.addEventListener('blur', () => setTimeout(closeAc, 150));

// ---------- emojis ----------
let emojiCb = null;
function openEmoji(anchor, cb, quick){
  emojiCb = cb;
  const pop = $('emojiPop');
  pop.innerHTML = `<input placeholder="Procurar não funciona com emoji 😅 — só clique" disabled style="display:none"><div class="eg">${(quick ? QUICK_REACTS.concat(EMOJIS.filter(e => !QUICK_REACTS.includes(e))) : EMOJIS).map(e => `<button data-e="${esc(e)}">${esc(e)}</button>`).join('')}</div>`;
  pop.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  const x = clamp(r.right - 340, 8, window.innerWidth - 348), y = r.top - 308 > 8 ? r.top - 308 : Math.min(r.bottom + 8, window.innerHeight - 308);
  pop.style.left = x + 'px'; pop.style.top = y + 'px';
  pop.querySelectorAll('[data-e]').forEach(b => b.onclick = () => { const f = emojiCb; closeEmoji(); f && f(b.dataset.e); });
}
function closeEmoji(){ $('emojiPop').classList.add('hidden'); emojiCb = null; }
$('emojiBtn').onclick = e => {
  e.stopPropagation();
  if (!$('emojiPop').classList.contains('hidden')) return closeEmoji();
  openEmoji($('emojiBtn'), emo => {
    const s = input.selectionStart ?? input.value.length;
    input.value = input.value.slice(0, s) + emo + input.value.slice(input.selectionEnd ?? s);
    input.focus(); input.setSelectionRange(s + emo.length, s + emo.length); autoGrow(input);
  });
};
document.addEventListener('mousedown', e => { if (!e.target.closest('#emojiPop') && !e.target.closest('#emojiBtn') && !e.target.closest('[data-act="react"]') && !e.target.closest('[data-react-add]')) closeEmoji(); });

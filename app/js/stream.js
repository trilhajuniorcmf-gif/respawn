// Respawn — transmissão de tela (estilo Go Live)
'use strict';

const SCREEN_AUDIO = { echoCancellation: false, noiseSuppression: false, autoGainControl: false,
                       restrictOwnAudio: true, suppressLocalAudioPlayback: false };
let screenSourceId = null, deskAudioOn = false, feeder = null, feederReady = null;
let screenAudioTrack = null, screenAudioNode = null;
let pickKind = 'window', pickSel = null, pickSources = [];

// ---------- escolher o que transmitir ----------
function segInit(id, key){
  $(id).querySelectorAll('button').forEach(b => {
    b.classList.toggle('on', String(quality[key]) === b.dataset.v);
    b.onclick = () => { setQuality(key, key === 'fps' ? +b.dataset.v : b.dataset.v); segInit(id, key); };
  });
}
// muda uma opção da transmissão; se já estiver ao vivo, aplica na hora
function setQuality(key, v){
  quality[key] = v;
  if (key === 'codec' || key === 'mode') cpuFallback = false;
  saveQuality(); pickerHint();
  if (screenTrack) applyLiveQuality();
}
async function applyLiveQuality(){
  if (!screenTrack) return;
  try { screenTrack.contentHint = MODES[quality.mode].hint; } catch {}
  const [w, h] = dims();
  try { await screenTrack.applyConstraints({ width: { max: w }, height: { max: h }, frameRate: { max: quality.fps } }); } catch {}
  applySendParams();
}
const mbps = v => (v / 1e6).toFixed(v < 1e7 ? 1 : 0).replace('.', ',');
function codecLabel(){
  const c = wantedCodec();
  return CODEC_NAME[c] + (hwEnc.has(c) ? ' na placa de vídeo' : ' no processador');
}
function pickerHint(){
  if (!$('pHint')) return;
  const c = wantedCodec();
  const need = (BITRATE[quality.res + '-' + quality.fps] || 8e6) * (c === 'H264' ? 1.25 : 1);
  const per = quality.up ? Math.min(need, quality.up * 1e6 * 0.8) : need;
  $('pHint').textContent = `Usa até ${mbps(per)} Mbps de envio por pessoa assistindo · ${codecLabel()}` +
    (quality.mode === 'detail' && quality.fps === 60 ? ' · no modo Texto o fps cai quando a tela mexe muito' : '');
  const auto = $('pCodec') && $('pCodec').querySelector('option[value="auto"]');
  if (auto) { const q = quality.codec; quality.codec = 'auto'; auto.textContent = 'Automático (' + codecLabel() + ')'; quality.codec = q; }
}
async function openPicker(){
  await hwReady;
  segInit('pMode', 'mode'); segInit('pRes', 'res'); segInit('pFps', 'fps');
  $('pCodec').value = quality.codec; $('pCodec').onchange = () => setQuality('codec', $('pCodec').value);
  $('pUp').value = String(quality.up); $('pUp').onchange = () => setQuality('up', +$('pUp').value);
  pickerHint();
  $('pSound').checked = store.get('rs-sound', true);
  pickSel = null;
  $('picker').classList.remove('hide');
  if (!isDesk) {
    $('pTabs').classList.add('hidden'); $('pSrcs').classList.add('hidden');
    $('pGo').textContent = 'Escolher o que transmitir'; $('pGo').disabled = false;
    $('pNote').textContent = 'O navegador vai abrir a lista de janelas e telas. Para mandar o som, marque "Compartilhar áudio" lá também.';
    return;
  }
  $('pGo').textContent = 'Transmitir'; $('pGo').disabled = true;
  $('pNote').textContent = isMacUI ? 'Se a lista vier vazia, libere o Respawn em Ajustes do Sistema → Privacidade e Segurança → Gravação de Tela e Áudio do Sistema, e abra o app de novo.' : '';
  await loadSources();
}
async function loadSources(){
  const box = $('pSrcs');
  box.innerHTML = '<div style="color:var(--dim);padding:20px">Carregando…</div>';
  if (isMacUI) {
    const st = await window.desk.screenAccess();
    if (st === 'denied' || st === 'restricted') {
      box.innerHTML = '';
      const d = document.createElement('div'); d.style.padding = '20px'; d.style.gridColumn = '1 / -1';
      d.innerHTML = 'O Mac ainda não deixou o Respawn ver a tela.<br><br>Clique abaixo, ative <b>Respawn</b> em “Gravação de Tela e Áudio do Sistema” e depois feche e abra o app de novo.<br><br>';
      const b = document.createElement('button'); b.className = 'btn'; b.style.width = 'auto'; b.textContent = 'Abrir Ajustes';
      b.onclick = () => window.desk.openScreenSettings();
      d.appendChild(b); box.appendChild(d);
      return;
    }
  }
  try { pickSources = await window.desk.getSources(); } catch { pickSources = []; }
  renderSources();
}
function renderSources(){
  const list = pickSources.filter(s => s.kind === pickKind);
  const box = $('pSrcs'); box.innerHTML = '';
  if (!list.length) { box.innerHTML = `<div style="color:var(--dim);padding:20px;grid-column:1/-1">${pickKind === 'window' ? 'Nenhuma janela encontrada.' : 'Nenhuma tela encontrada.'}</div>`; return; }
  list.forEach(s => {
    const b = document.createElement('button');
    b.className = 'src' + (pickSel && pickSel.id === s.id ? ' sel' : '');
    const th = document.createElement('div'); th.className = 'th';
    if (s.thumb) { const i = document.createElement('img'); i.src = s.thumb; th.appendChild(i); }
    const nm = document.createElement('div'); nm.className = 'nm';
    if (s.icon) { const ic = document.createElement('img'); ic.src = s.icon; nm.appendChild(ic); }
    const sp = document.createElement('span'); sp.textContent = s.name; sp.title = s.name; nm.appendChild(sp);
    b.append(th, nm);
    b.onclick = () => { pickSel = s; $('pGo').disabled = false; renderSources(); };
    b.ondblclick = () => { pickSel = s; doShare(); };
    box.appendChild(b);
  });
}
$('pTabs').querySelectorAll('.tab').forEach(t => t.onclick = () => {
  pickKind = t.dataset.kind; pickSel = null; $('pGo').disabled = true;
  $('pTabs').querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
  renderSources();
});
const closePicker = () => $('picker').classList.add('hide');
$('pCancel').onclick = closePicker;
$('picker').addEventListener('mousedown', e => { if (e.target === $('picker')) closePicker(); });
$('pGo').onclick = doShare;
function doShare(){
  const withSound = $('pSound').checked; store.set('rs-sound', withSound);
  if (!isDesk) { closePicker(); return startBrowserShare(withSound); }
  if (!pickSel) return;
  const src = pickSel; closePicker();
  startDesktopShare(src, withSound);
}

async function toggleScreen(){
  if (!myVoice) await joinVoice();
  if (!myVoice) return;
  if (screenOn) return stopScreen();
  openPicker();
}
const dims = () => RES[quality.res] || RES['1080'];

async function startBrowserShare(withSound){
  if (!navigator.mediaDevices?.getDisplayMedia) return toast('Transmitir tela não funciona neste navegador');
  const [w, h] = dims();
  let s;
  try {
    s = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: quality.fps, max: quality.fps } },
      audio: withSound ? SCREEN_AUDIO : false,
      systemAudio: withSound ? 'include' : 'exclude', windowAudio: 'system', selfBrowserSurface: 'exclude'
    });
  } catch { return; }
  const a = s.getAudioTracks()[0];
  beginScreen(s.getVideoTracks()[0], null);
  if (a) { attachScreenAudio(a); toast('🔴 Ao vivo com som'); }
  else if (withSound) toast('Ao vivo sem som. Para mandar o som, clique no 🔊 embaixo');
}
async function startDesktopShare(src, withSound){
  const [w, h] = dims();
  let s = null;
  try {
    s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: src.id, maxWidth: w, maxHeight: h, maxFrameRate: quality.fps } } });
  } catch {
    try {
      await window.desk.setShareSource(src.id);
      s = await navigator.mediaDevices.getDisplayMedia({ video: { width: { max: w }, height: { max: h }, frameRate: { ideal: quality.fps, max: quality.fps } }, audio: false });
    } catch { s = null; }
  }
  if (!s) return toast('Não consegui capturar ' + (src.kind === 'window' ? 'essa janela' : 'essa tela') + (isMacUI ? ' — verifique a permissão de Gravação de Tela' : ''));
  beginScreen(s.getVideoTracks()[0], src.id);
  if (withSound) startDeskAudio();
}
function beginScreen(track, sourceId){
  if (screenTrack) stopScreen(true);
  screenTrack = track; screenOn = true; screenSourceId = sourceId;
  cpuFallback = false; cpuTicks = 0; watchQ.clear();
  try { screenTrack.contentHint = MODES[quality.mode].hint; } catch {}
  screenTrack.onended = () => { if (screenTrack === track) stopScreen(); };
  watchers.clear();
  sfx('live');
  applyTracks(); broadcastState();
  // primeira miniatura assim que o primeiro quadro estiver pronto
  thumbVideo = document.createElement('video'); thumbVideo.muted = true; thumbVideo._track = track;
  thumbVideo.srcObject = new MediaStream([track]);
  thumbVideo.onloadeddata = () => setTimeout(broadcastThumb, 400);
  thumbVideo.play().catch(() => {});
}
function stopScreen(silent){
  const t = screenTrack;
  screenTrack = null; screenOn = false; screenSourceId = null;
  t && t.stop();
  stopScreenAudio();
  watchers.clear(); watchQ.clear();
  if (!silent) { applyTracks(); broadcastState(); }
}

// ---------- som da transmissão (faixa separada da voz, com volume próprio para quem assiste) ----------
const FEEDER_SRC = `
class Feeder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 48000 * 2 * 2; this.buf = new Float32Array(this.cap);
    this.r = 0; this.w = 0; this.n = 0; this.on = false;
    this.port.onmessage = e => {
      const d = e.data;
      if (d === 'reset') { this.r = this.w = this.n = 0; this.on = false; return; }
      const cap = this.cap;
      if (!d || d.length >= cap) return;
      for (let i = 0; i < d.length; i++) { this.buf[this.w] = d[i]; this.w = (this.w + 1) % cap; }
      this.n += d.length;
      const max = 28800, keep = 7680;
      if (this.n > max) { const drop = this.n - keep; this.r = (this.r + drop) % cap; this.n -= drop; }
    };
  }
  process(inputs, outputs) {
    const out = outputs[0], L = out[0], R = out[1] || out[0], f = L.length, cap = this.cap;
    if (!this.on && this.n >= 3840) this.on = true;
    if (!this.on || this.n < f * 2) { L.fill(0); if (out[1]) R.fill(0); if (this.n < f * 2) this.on = false; return true; }
    for (let i = 0; i < f; i++) { L[i] = this.buf[this.r]; R[i] = this.buf[(this.r + 1) % cap]; this.r = (this.r + 2) % cap; }
    this.n -= f * 2;
    return true;
  }
}
registerProcessor('feeder', Feeder);`;
function ensureFeeder(){
  if (!feederReady) feederReady = (async () => {
    const ctx = getActx();
    const url = URL.createObjectURL(new Blob([FEEDER_SRC], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(url);
    feeder = new AudioWorkletNode(ctx, 'feeder', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    return feeder;
  })().catch(e => { feederReady = null; throw e; });
  return feederReady;
}
async function startDeskAudio(){
  if (!isDesk || !screenSourceId) return;
  ensureDests();
  try { await ensureFeeder(); } catch { return toast('Não consegui preparar o áudio'); }
  feeder.port.postMessage('reset');
  try { feeder.disconnect(); } catch {}
  feeder.connect(streamDest);
  deskAudioOn = true;
  const r = await window.desk.startAudio(screenSourceId);
  if (!r || !r.ok) { deskAudioOn = false; try { feeder.disconnect(); } catch {} renderControls(); return toast('Sem som: ' + ((r && r.error) || 'erro desconhecido')); }
  renderControls();
}
function stopDeskAudio(){
  if (!deskAudioOn) return;
  deskAudioOn = false;
  isDesk && window.desk.stopAudio();
  try { feeder && feeder.disconnect(); } catch {}
  feeder && feeder.port.postMessage('reset');
}
if (isDesk) {
  window.desk.onAudioData(u8 => {
    if (!deskAudioOn || !feeder) return;
    const f = new Float32Array(u8.byteLength >> 2);
    new Uint8Array(f.buffer).set(new Uint8Array(u8.buffer, u8.byteOffset, f.length * 4));
    feeder.port.postMessage(f, [f.buffer]);
  });
  window.desk.onAudioStatus(s => {
    if (s.type === 'ready') toast('🔊 Som da janela indo junto na transmissão');
    else if (s.type === 'error') toast('Sem som da janela: ' + s.message);
    else if (s.type === 'stopped' && deskAudioOn) {
      deskAudioOn = false; try { feeder.disconnect(); } catch {}
      renderControls();
      if (s.code) toast('O som da janela parou' + (s.message ? ': ' + s.message : ''));
    }
  });
}
async function addSystemAudio(){
  if (!myVoice) return;
  if (screenAudioTrack) { stopScreenAudio(); renderControls(); return toast('Som do computador desligado'); }
  toast('Escolha "Tela inteira" e marque "Compartilhar áudio do sistema"');
  try {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: SCREEN_AUDIO, systemAudio: 'include', selfBrowserSurface: 'exclude' });
    s.getVideoTracks().forEach(t => t.stop());
    const a = s.getAudioTracks()[0];
    if (!a) return toast('Nenhum som foi liberado — marque "Compartilhar áudio do sistema"');
    attachScreenAudio(a);
    toast('🔊 Som do computador indo junto na transmissão');
  } catch {}
  renderControls();
}
function attachScreenAudio(a){
  stopScreenAudio();
  ensureDests();
  screenAudioTrack = a;
  screenAudioNode = actx.createMediaStreamSource(new MediaStream([a]));
  screenAudioNode.connect(streamDest);
  a.onended = () => { stopScreenAudio(); renderControls(); };
  renderControls();
}
function stopScreenAudio(){
  stopDeskAudio();
  try { screenAudioNode && screenAudioNode.disconnect(); } catch {}
  screenAudioTrack && screenAudioTrack.stop();
  screenAudioNode = screenAudioTrack = null;
}

// ---------- assistir (Go Live) ----------
// quem assiste avisa quem transmite; só então a imagem e o som da transmissão passam a ser enviados
function onWatch(p, on, q){
  if (!screenOn) return;
  const had = watchers.has(p.id);
  if (on) watchers.add(p.id); else watchers.delete(p.id);
  const h = on && (q === 720 || q === 480) ? q : 0;
  const hadQ = watchQ.get(p.id) || 0;
  if (h) watchQ.set(p.id, h); else watchQ.delete(p.id);
  if (had !== on) broadcastState();
  if (had !== on || hadQ !== h) applySendParams();
}
function watchStream(p, on){
  p.watching = on;
  sendTo(p, { t: 'watch', on, q: p.wq || 0 });
  applyVolume(p);
  if (on) { focusKey = 'scr:' + p.id; autoFocus = false; }
  else if (focusKey === 'scr:' + p.id) { focusKey = null; autoFocus = true; }
  renderStage(); renderChannels();
}

// quem assiste escolhe quanto quer receber (economia de internet)
function setWatchQuality(p, q){ p.wq = q; if (p.watching) sendTo(p, { t: 'watch', on: true, q }); }
function openViewerQuality(p, x, y){
  const cur = p.wq || 0;
  const it = (q, label, sub) => ({ label: (cur === q ? '✓ ' : '\u2003 ') + label, sub, act: () => setWatchQuality(p, q) });
  openMenu(x, y, [it(0, 'Qualidade máxima', 'o que ' + (p.name || 'a pessoa') + ' estiver mandando'), it(720, 'Até 720p', 'gasta menos internet'), it(480, 'Até 480p', 'para internet fraca')], 230);
}
// quem transmite muda a qualidade sem parar a transmissão
function openStreamQuality(x, y){
  const ck = (k, v) => quality[k] === v ? '✓ ' : '\u2003 ';
  openMenu(x, y, [
    { label: ck('mode', 'motion') + '🎮 Jogos e filmes', sub: 'prioriza a fluidez', act: () => setQuality('mode', 'motion') },
    { label: ck('mode', 'balanced') + '⚖️ Equilíbrio', act: () => setQuality('mode', 'balanced') },
    { label: ck('mode', 'detail') + '📝 Texto e código', sub: 'prioriza a nitidez', act: () => setQuality('mode', 'detail') },
    { sep: true },
    ...['720', '1080', '1440', 'src'].map(r => ({ label: ck('res', r) + (r === 'src' ? 'Resolução original' : r + 'p'), act: () => setQuality('res', r) })),
    { sep: true },
    { label: ck('fps', 30) + '30 fps', act: () => setQuality('fps', 30) },
    { label: ck('fps', 60) + '60 fps', act: () => setQuality('fps', 60) }
  ], 220);
}

// prévia: uma miniatura a cada 8 s para quem ainda não está assistindo
let thumbVideo = null;
function grabThumb(){
  if (!screenTrack) return null;
  if (!thumbVideo || thumbVideo._track !== screenTrack) {
    thumbVideo = document.createElement('video'); thumbVideo.muted = true; thumbVideo._track = screenTrack;
    thumbVideo.srcObject = new MediaStream([screenTrack]); thumbVideo.play().catch(() => {});
  }
  if (!thumbVideo.videoWidth) return null;
  const c = document.createElement('canvas'); c.width = 384; c.height = 216;
  const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 384, 216);
  const r = Math.min(384 / thumbVideo.videoWidth, 216 / thumbVideo.videoHeight);
  const w = thumbVideo.videoWidth * r, h = thumbVideo.videoHeight * r;
  g.drawImage(thumbVideo, (384 - w) / 2, (216 - h) / 2, w, h);
  return c.toDataURL('image/jpeg', 0.6);
}
function broadcastThumb(){ const img = grabThumb(); if (img) vbroadcast({ t: 'thumb', img }); }
function sendThumbTo(p){ const img = grabThumb(); if (img) sendTo(p, { t: 'thumb', img }); }
setInterval(() => { if (screenOn) broadcastThumb(); }, 8000);

// ---------- modo cinema e qualidade real ----------
function setCinema(on, key){
  document.body.classList.toggle('cinema', !!on);
  if (on && key) { focusKey = key; autoFocus = false; }
  document.querySelectorAll('[data-act="cinema"]').forEach(b => b.textContent = on ? '✕ Sair do cinema' : '🎬 Cinema');
  if (on) renderStage();
}
document.addEventListener('keydown', e => { if (e.code === 'Escape' && document.body.classList.contains('cinema') && !document.fullscreenElement) setCinema(false); });

const LIMIT_TXT = { bandwidth: 'internet de quem transmite no limite', cpu: 'processador de quem transmite no limite' };
const fmtRes = (w, h) => !w ? '' : (h >= 2000 ? '4K' : h >= 1400 ? '1440p' : h >= 1000 ? '1080p' : h >= 700 ? '720p' : h + 'p');
const codecOf = (st, r) => { const c = r.codecId && st.get(r.codecId); return c ? CODEC_NAME[c.mimeType.split('/')[1].toUpperCase()] || '' : ''; };
let lastLim = 'none', cpuTicks = 0;
async function qualityTick(){
  if (!myVoice) return;
  for (const p of voicePeers()) {
    const tile = tileEls.get('scr:' + p.id);
    const pc = p.call && p.call.peerConnection;
    if (!tile || !pc || !p.rScreen || !p.watching) continue;
    try {
      const st = await pc.getStats(p.rScreen);
      st.forEach(r => {
        if (r.type !== 'inbound-rtp' || r.kind !== 'video') return;
        const now = performance.now(), prev = p.qPrev;
        const mbps = prev ? (r.bytesReceived - prev.bytes) * 8 / ((now - prev.t) * 1000) : 0;
        p.qPrev = { bytes: r.bytesReceived, t: now };
        const lim = p.qLimit ? ' · ' + LIMIT_TXT[p.qLimit] : '';
        const cd = codecOf(st, r);
        const b = tile.querySelector('.qbadge');
        b.innerHTML = `<span class="live-tag">AO VIVO</span> ${fmtRes(r.frameWidth, r.frameHeight)} · ${Math.round(r.framesPerSecond || 0)} fps · ${mbps.toFixed(1).replace('.', ',')} Mbps${cd ? ' · ' + cd : ''}${p.wq ? ' · até ' + p.wq + 'p' : ''}${esc(lim)}`;
        b.classList.toggle('warn', !!lim);
      });
    } catch {}
  }
  const mine = tileEls.get('scr:me');
  if (mine && screenTrack) {
    let w = 0, h = 0, fps = 0, lim = 'none', total = 0, cd = '', hw = null;
    for (const p of voicePeers()) {
      if (!p.senders.screen || !streamOnFor(p)) continue;
      try {
        const st = await p.senders.screen.getStats();
        st.forEach(r => {
          if (r.type !== 'outbound-rtp') return;
          const now = performance.now(), prev = p.qOut;
          if (prev) total += (r.bytesSent - prev.bytes) * 8 / ((now - prev.t) * 1000);
          p.qOut = { bytes: r.bytesSent, t: now };
          if (r.frameHeight > h) { w = r.frameWidth; h = r.frameHeight; fps = r.framesPerSecond || 0; }
          if (!cd) cd = codecOf(st, r);
          if (typeof r.powerEfficientEncoder === 'boolean') hw = hw || r.powerEfficientEncoder;
          if (r.qualityLimitationReason && r.qualityLimitationReason !== 'none') lim = r.qualityLimitationReason;
        });
      } catch {}
    }
    const b = mine.querySelector('.qbadge');
    const n = watchers.size;
    const who = `👁 ${n} ${n === 1 ? 'assistindo' : 'assistindo'}`;
    const enc = cd ? ` · ${cd}${hw === true ? ' (placa de vídeo)' : hw === false ? ' (processador)' : ''}` : '';
    b.innerHTML = `<span class="live-tag">AO VIVO</span> ` + (h ? `${fmtRes(w, h)} · ${Math.round(fps)} fps · ${total.toFixed(1).replace('.', ',')} Mbps${enc} · ${who}` : who) +
      (LIMIT_TXT[lim] ? ' · ' + (lim === 'cpu' ? 'seu processador no limite — tente 720p ou 30 fps' : 'sua internet no limite — tente 720p') : '');
    // o processador não está dando conta do codec atual: troca para o H.264, que é bem mais leve
    cpuTicks = lim === 'cpu' ? cpuTicks + 1 : 0;
    if (cpuTicks >= 3 && quality.codec === 'auto' && !cpuFallback && wantedCodec() !== 'H264') {
      cpuFallback = true; cpuTicks = 0; applySendParams();
      toast('Seu processador estava no limite: mudei a transmissão para H.264 para manter a fluidez');
    }
    b.classList.toggle('warn', !!LIMIT_TXT[lim]);
    if (lim !== lastLim) { lastLim = lim; vbroadcast({ t: 'qlimit', v: lim }); }
  }
}
setInterval(qualityTick, 2000);

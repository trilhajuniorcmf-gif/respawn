// Respawn — voz: microfone, chamadas, volumes, câmera e conexão
'use strict';

let mixDest = null, streamDest = null, outGain = null;
let camTrack = null, screenTrack = null, localStream = null, camSlot = null, screenSlot = null;

function getActx(){
  if (!actx) {
    try { actx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' }); }
    catch { actx = new (window.AudioContext || window.webkitAudioContext)(); }
    if (cfg.outputId && actx.setSinkId) actx.setSinkId(cfg.outputId).catch(() => {});
  }
  if (actx.state === 'suspended') actx.resume().catch(() => {});
  return actx;
}
// tudo o que a galera manda passa por aqui (volume geral e ensurdecer)
function ensureOut(){
  getActx();
  if (!outGain) { outGain = actx.createGain(); outGain.connect(actx.destination); }
  outGain.gain.value = deaf ? 0 : cfg.outVol;
  return outGain;
}
function ensureDests(){
  getActx();
  if (!mixDest) mixDest = actx.createMediaStreamDestination();          // sua voz
  if (!streamDest) streamDest = actx.createMediaStreamDestination();    // som da transmissão (faixa separada)
}
const voiceTrack = () => mixDest.stream.getAudioTracks()[0];
const saTrack = () => streamDest.stream.getAudioTracks()[0];

// ---------- ajustes da ligação ----------
function stereoSdp(sdp){
  const m = /a=rtpmap:(\d+) opus\/48000\/2/i.exec(sdp);
  if (!m) return sdp;
  // todas as faixas de áudio usam o mesmo codec: os parâmetros precisam ser iguais em todas (senão a ligação é recusada)
  const re = new RegExp('a=fmtp:' + m[1] + ' ([^\\r\\n]*)', 'g');
  return sdp.replace(re, (_l, params) => {
    let p = params;
    if (!/(^|;)\s*stereo=/.test(p)) p += ';stereo=1';
    if (!/sprop-stereo=/.test(p)) p += ';sprop-stereo=1';
    if (!/maxaveragebitrate=/.test(p)) p += ';maxaveragebitrate=160000';
    return 'a=fmtp:' + m[1] + ' ' + p;
  });
}
// câmera: VP8 (leve, aguenta muita gente); transmissão: VP9 (bem mais nítido para tela).
// E a ligação já começa com banda alta em vez de subir devagar.
function tuneSdp(sdp){
  sdp = stereoSdp(sdp);
  const lines = sdp.split('\r\n');
  const codec = {}, apt = {}, hasFmtp = {};
  for (const l of lines) {
    let m = /^a=rtpmap:(\d+) ([^/]+)\//.exec(l); if (m) codec[m[1]] = m[2].toUpperCase();
    m = /^a=fmtp:(\d+) (.*)$/.exec(l); if (m) { hasFmtp[m[1]] = true; const a = /apt=(\d+)/.exec(m[2]); if (a) apt[m[1]] = a[1]; }
  }
  const base = pt => codec[pt] === 'RTX' ? codec[apt[pt]] : codec[pt];
  const ORDER = [{ VP8: 0, H264: 1, VP9: 2 }, { VP9: 0, H264: 1, VP8: 2 }];
  const MAIN = ['VP9', 'VP8', 'H264', 'AV1'];
  let vIdx = -1;
  const out = [];
  for (const l of lines) {
    const mv = /^(m=video \d+ \S+ )(.*)$/.exec(l);
    if (mv) {
      vIdx++;
      const rank = ORDER[Math.min(vIdx, 1)];
      const r = pt => rank[base(pt)] ?? 3;
      out.push(mv[1] + mv[2].split(' ').map((pt, i) => [pt, i]).sort((a, b) => r(a[0]) - r(b[0]) || a[1] - b[1]).map(x => x[0]).join(' '));
      continue;
    }
    const fm = /^a=fmtp:(\d+) (.*)$/.exec(l);
    if (fm && MAIN.includes(codec[fm[1]]) && !/x-google-start-bitrate/.test(fm[2])) { out.push(l + ';x-google-start-bitrate=4000'); continue; }
    out.push(l);
    const rm = /^a=rtpmap:(\d+) ([^/]+)\//.exec(l);
    if (rm && MAIN.includes(rm[2].toUpperCase()) && !hasFmtp[rm[1]]) out.push('a=fmtp:' + rm[1] + ' x-google-start-bitrate=4000');
  }
  return out.join('\r\n');
}
function makeBlank(){
  const c = document.createElement('canvas'); c.width = 320; c.height = 180;
  const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 320, 180);
  const t = c.captureStream(1).getVideoTracks()[0];
  const iv = setInterval(() => { if (t.readyState !== 'live') clearInterval(iv); else g.fillRect(0, 0, 1, 1); }, 1000);
  return t;
}

// ---------- microfone ----------
// microfone -> [supressão de ruído por IA] -> volume -> "portão" (só abre quando você fala) -> chamada
let mic = null;
const micUsers = new Set();      // 'voice', 'settings', 'test'
let gate = null, gateOn = false, monitorGain = null, gateTimer = null;
let micLevel = -100, noiseFloor = -70, holdUntil = 0, pttDown = false, pttRelease = 0, testing = false;
let rnnReady = null, rnnBin = null, rnnFailed = false;

function audioConstraints(){
  const a = { echoCancellation: cfg.ec, noiseSuppression: cfg.noise === 'std', autoGainControl: cfg.agc, channelCount: 1 };
  if (cfg.inputId) a.deviceId = { exact: cfg.inputId };
  return a;
}
async function openMicStream(){
  try { return await navigator.mediaDevices.getUserMedia({ audio: audioConstraints() }); }
  catch (e) {
    if (!cfg.inputId) throw e;
    cfg.inputId = ''; saveCfg();
    toast('O microfone escolhido não foi encontrado — usando o padrão');
    return navigator.mediaDevices.getUserMedia({ audio: audioConstraints() });
  }
}
function ensureGraph(){
  ensureDests();
  if (!gate) { gate = actx.createGain(); gate.gain.value = 0; gate.connect(mixDest); }
  if (!monitorGain) { monitorGain = actx.createGain(); monitorGain.gain.value = 0; gate.connect(monitorGain); monitorGain.connect(actx.destination); }
}
// supressão de ruído por IA (RNNoise) — os arquivos vêm junto com o app
function loadRnnoise(){
  if (!rnnReady) rnnReady = (async () => {
    const simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
    const wasmName = simd ? 'rnnoise_simd.wasm' : 'rnnoise.wasm';
    let js, wasm;
    if (isDesk && window.desk.readAsset) { js = await window.desk.readAsset('rnnoise-worklet.js'); wasm = await window.desk.readAsset(wasmName); }
    else { js = await (await fetch('vendor/rnnoise-worklet.js')).text(); wasm = await (await fetch('vendor/' + wasmName)).arrayBuffer(); }
    if (typeof js !== 'string') js = new TextDecoder().decode(js);
    const url = URL.createObjectURL(new Blob([js], { type: 'application/javascript' }));
    await getActx().audioWorklet.addModule(url);
    rnnBin = wasm instanceof ArrayBuffer ? wasm : (wasm.buffer ? wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) : wasm);
    return true;
  })().catch(e => { rnnReady = null; throw e; });
  return rnnReady;
}
async function attachMic(stream){
  detachMic();
  const src = actx.createMediaStreamSource(stream);
  let head = src, rnn = null;
  if (cfg.noise === 'ai' && !rnnFailed) {
    try {
      await loadRnnoise();
      // a IA limpa um canal só: entrada e saída em mono, senão o canal da direita sai mudo
      // (o microfone chega em estéreo no navegador) e a galera ouve você só de um lado do fone
      rnn = new AudioWorkletNode(actx, '@sapphi-red/web-noise-suppressor/rnnoise', {
        channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers', outputChannelCount: [1],
        processorOptions: { maxChannels: 1, wasmBinary: rnnBin.slice(0) } });
      src.connect(rnn); head = rnn;
    } catch (e) { rnnFailed = true; toast('A supressão de ruído por IA não abriu aqui — usando a padrão'); }
  }
  const inGain = actx.createGain(); inGain.gain.value = cfg.inVol;
  const an = actx.createAnalyser(); an.fftSize = 1024;
  head.connect(inGain); inGain.connect(an); inGain.connect(gate);
  mic = { stream, src, rnn, inGain, an, buf: new Float32Array(an.fftSize) };
  const track = stream.getAudioTracks()[0];
  if (track) track.onended = () => { if (mic && mic.stream === stream && micUsers.size) { cfg.inputId = ''; saveCfg(); reloadMic(); } };
}
function detachMic(){
  if (!mic) return;
  try { mic.src.disconnect(); mic.inGain.disconnect(); } catch {}
  if (mic.rnn) { try { mic.rnn.port.postMessage('destroy'); mic.rnn.disconnect(); } catch {} }
  mic.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  mic = null;
}
async function acquireMic(user){
  ensureGraph();
  if (!mic) await attachMic(await openMicStream());
  micUsers.add(user);
  if (!gateTimer) gateTimer = setInterval(gateTick, 20);
}
function releaseMic(user){
  micUsers.delete(user);
  if (!micUsers.size) { detachMic(); clearInterval(gateTimer); gateTimer = null; micLevel = -100; setGate(false); setSpeaking('me', false); meterPaint(); }
}
let reloading = null;
async function reloadMic(){
  if (!micUsers.size) return;
  if (reloading) return reloading;
  reloading = (async () => { try { await attachMic(await openMicStream()); } catch { toast('Não consegui abrir esse microfone'); } })();
  await reloading; reloading = null;
}
function threshold(){ return cfg.autoSens ? clamp(noiseFloor + 14, -62, -28) : cfg.sens; }
function setGate(on){
  if (!gate || on === gateOn) return;
  gateOn = on;
  gate.gain.setTargetAtTime(on ? 1 : 0, actx.currentTime, on ? 0.004 : 0.03);
}
function gateTick(){
  if (!mic) return;
  mic.an.getFloatTimeDomainData(mic.buf);
  let s = 0; for (let i = 0; i < mic.buf.length; i++) s += mic.buf[i] * mic.buf[i];
  const rms = Math.sqrt(s / mic.buf.length);
  micLevel = rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
  noiseFloor = micLevel < noiseFloor ? micLevel : Math.min(micLevel, noiseFloor + 0.01);
  const now = performance.now(), thr = threshold();
  if (micLevel > thr) holdUntil = now + 350;
  const voiceOpen = now < holdUntil;
  let open;
  if (cfg.mode === 'ptt') open = (myVoice || !testing) ? (pttDown || now < pttRelease) : voiceOpen;
  else open = voiceOpen;
  open = open && micOn && !deaf;
  setGate(open);
  setSpeaking('me', !!myVoice && open && micLevel > thr - 8);
  meterPaint();
}
async function toggleMicTest(){
  if (testing) { testing = false; if (monitorGain) monitorGain.gain.value = 0; releaseMic('test'); }
  else {
    try { await acquireMic('test'); } catch { return toast('Não consegui acessar o microfone'); }
    testing = true; monitorGain.gain.value = 1;
  }
  renderSettings();
}

// ---------- atalhos ----------
let hookOn = false;
function onHotkey(action, down){
  if (action === 'ptt') {
    if (cfg.mode !== 'ptt') return;
    if (down) pttDown = true; else { if (pttDown) pttRelease = performance.now() + 200; pttDown = false; }
    return;
  }
  if (!down) return;
  if (action === 'mute') toggleMic();
  else if (action === 'deafen') setDeaf(!deaf);
}

// ---------- entrar, trocar e sair da voz ----------
function voiceCount(ch){ return livePeers().filter(p => p.voice === ch).length + (vHere() === ch ? 1 : 0); }
async function joinVoice(ch){
  const vc = voiceChannels();
  if (!vc.length) return;
  ch = chById(ch)?.type === 'voice' ? ch : (vHere() || (chById(store.get('rs-lastvoice', '')) ? store.get('rs-lastvoice', '') : vc[0].id));
  if (vHere() === ch) { openVoice(ch); return; }
  const lim = chById(ch).limit || VOICE_MAX;
  if (voiceCount(ch) >= lim) return toast(`O canal ${chName(ch)} está cheio (${lim} pessoas)`);
  if (myVoice && VR === CR) { switchVoice(ch); openVoice(ch); return; }
  // na voz em outro servidor: sai de lá e entra aqui (como no Discord)
  if (myVoice) leaveVoice(true);
  if (!navigator.mediaDevices?.getUserMedia) return toast('Microfone indisponível neste navegador.');
  try { await acquireMic('voice'); } catch { return toast('Não consegui acessar o microfone — verifique a permissão'); }
  ensureOut();
  camSlot = makeBlank(); screenSlot = makeBlank();
  localStream = new MediaStream([voiceTrack(), camSlot, screenSlot, saTrack()]);
  myVoice = ch; VR = CR; store.set('rs-lastvoice', ch);
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  $('voicePanel').classList.add('on');
  sfx('join');
  openVoice(ch);
  broadcastState();
  for (const p of vpeerList()) maybeCall(p);
  renderRail();
}
function switchVoice(ch){
  myVoice = ch; store.set('rs-lastvoice', ch);
  for (const p of vpeerList()) if (p.voice !== ch) { endPeerCall(p); watchers.delete(p.id); p.watching = false; }
  focusKey = null; autoFocus = true;
  sfx('join');
  broadcastState();
  for (const p of vpeerList()) maybeCall(p);
}
function leaveVoice(moving){
  if (!myVoice) return;
  const was = myVoice, wasHere = VR === CR;
  for (const p of vpeerList()) { endPeerCall(p); p.watching = false; }
  watchers.clear();
  stopScreen(true);
  [camTrack, camSlot, screenSlot].forEach(t => t && t.stop());
  camTrack = camSlot = screenSlot = null; camOn = false;
  myVoice = null; localStream = null; pttDown = false;
  releaseMic('voice');
  setSpeaking('me', false);
  focusKey = null; autoFocus = true;
  $('voicePanel').classList.remove('on');
  setCinema(false);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (!moving) sfx('leave');
  broadcastState();
  VR = null;
  // o servidor da chamada só ficava ligado por causa dela
  dropIdleRooms();
  if (wasHere && view.type === 'voice' && view.id === was) renderView();
}

// ---------- chamadas ----------
function maybeCall(p){
  const R = p.room;
  if (!myVoice || R !== VR || p.voice !== myVoice || p.call || !R.peer || !p.conn || !p.conn.open || !localStream) return;
  if (R.myId < p.id) {
    const c = R.peer.call(p.id, localStream, { sdpTransform: tuneSdp });
    if (c) setupCall(p, c);
  }
}
function onIncomingCall(R, c){
  const p = R === VR ? R.peers.get(c.peer) : null;
  // recusa só se a pessoa com certeza está em outro canal (o aviso dela pode chegar depois da ligação)
  if (!myVoice || !localStream || !p || (p.hello && p.voice && p.voice !== myVoice)) { c.close(); return; }
  if (p.call) { try { p.call.close(); } catch {} }
  c.answer(localStream, { sdpTransform: tuneSdp });
  setupCall(p, c);
}
function setupCall(p, c){
  p.call = c; p.mids = null; p.rCam = p.rScreen = null;
  const pc = c.peerConnection;
  const s = pc ? pc.getSenders() : [];
  p.senders = { au: s.find(x => x.track === voiceTrack()), cam: s.find(x => x.track === camSlot), screen: s.find(x => x.track === screenSlot), sa: s.find(x => x.track === saTrack()) };
  applyTracksTo(p);
  c.on('stream', () => { sendMids(p); mapRemote(p); applySendParams(); renderAll(); });
  // ligação que caiu ou nunca conectou: desliga para o maintain() ligar de novo
  const drop = () => { if (p.call === c && pc.connectionState !== 'connected') { try { c.close(); } catch {} if (p.call === c) { p.call = null; clearRemote(p); renderAll(); } } };
  let dropTimer = setTimeout(drop, 25000);
  if (pc) pc.addEventListener('connectionstatechange', () => {
    const st = pc.connectionState;
    clearTimeout(dropTimer);
    if (st === 'connected') { sendMids(p); mapRemote(p); applySendParams(); }
    else if (st === 'failed') drop();
    else if (st === 'disconnected') dropTimer = setTimeout(drop, 10000);
    else if (st !== 'closed') dropTimer = setTimeout(drop, 25000);
  });
  c.on('close', () => { if (p.call === c) { p.call = null; clearRemote(p); renderAll(); } });
  c.on('error', () => { if (p.call === c) { p.call = null; clearRemote(p); renderAll(); } });
}
function endPeerCall(p){
  if (p.call) { try { p.call.close(); } catch {} p.call = null; }
  clearRemote(p);
}
function clearRemote(p){
  p.mids = null; p.rCam = p.rScreen = null; p.senders = {}; p.rtt = null;
  setRemoteAudio(p, 'v', null); setRemoteAudio(p, 'sa', null);
  setSpeaking(p.id, false);
}
function cleanupPeerAudio(p){ setRemoteAudio(p, 'v', null); setRemoteAudio(p, 'sa', null); }

function midOf(p, sender){
  const t = sender && p.call && p.call.peerConnection && p.call.peerConnection.getTransceivers().find(x => x.sender === sender);
  return t ? t.mid : null;
}
function sendMids(p){
  const m = { au: midOf(p, p.senders.au), cam: midOf(p, p.senders.cam), screen: midOf(p, p.senders.screen), sa: midOf(p, p.senders.sa) };
  if (m.cam != null && m.screen != null) sendTo(p, Object.assign({ t: 'mids' }, m));
  else setTimeout(() => { if (p.call) sendMids(p); }, 500);
}
// liga as faixas que chegam: voz, som da transmissão, câmera e tela
function mapRemote(p){
  const pc = p.call && p.call.peerConnection; if (!pc) return;
  const tr = pc.getTransceivers();
  const byMid = mid => (mid != null && tr.find(t => t.mid === mid)?.receiver.track) || null;
  let v = null, sa = null;
  if (p.mids && p.mids.au != null) { v = byMid(p.mids.au); sa = byMid(p.mids.sa); }
  else v = tr.find(t => t.receiver.track && t.receiver.track.kind === 'audio')?.receiver.track || null;
  setRemoteAudio(p, 'v', v);
  setRemoteAudio(p, 'sa', sa);
  if (p.mids) { p.rCam = byMid(p.mids.cam); p.rScreen = byMid(p.mids.screen); }
}
// o áudio de cada amigo passa pelo app: volume de 0% a 200%, mudo só para mim e detecção de fala
function setRemoteAudio(p, k, track){
  const key = 'a_' + k, cur = p[key];
  if (cur && cur.track === track) return;
  if (cur) { try { cur.src.disconnect(); cur.gain.disconnect(); if (cur.lim) { cur.lim.disconnect(); cur.lim.drive.disconnect(); } } catch {} cur.el.srcObject = null; cur.el.remove(); }
  p[key] = null;
  if (!track) return;
  ensureOut();
  const el = document.createElement('audio');
  el.muted = true; el.autoplay = true;          // o Chrome só entrega o áudio da chamada se ele estiver ligado a um elemento
  el.srcObject = new MediaStream([track]);
  $('audioBox').appendChild(el);
  el.play().catch(() => {});
  const src = actx.createMediaStreamSource(el.srcObject);
  const gain = actx.createGain();
  // voz é mono: pega o primeiro canal e toca igual nos dois lados do fone
  // (quem está na 2.1 ou antes com a supressão por IA manda a voz só no canal da esquerda)
  if (k === 'v') { gain.channelCount = 1; gain.channelCountMode = 'explicit'; gain.channelInterpretation = 'discrete'; }
  src.connect(gain);
  // som da transmissão acima de 100%: passa por um limitador, senão filme e jogo (que já vêm alto) só estouram em vez de ficar mais alto
  let lim = null;
  if (k === 'sa') {
    lim = actx.createDynamicsCompressor();
    lim.threshold.value = -1; lim.knee.value = 2; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.2;
    lim.drive = actx.createGain();
    lim.connect(lim.drive); lim.drive.connect(softClip());
  } else gain.connect(outGain);
  let an = null;
  if (k === 'v') { an = actx.createAnalyser(); an.fftSize = 512; src.connect(an); }
  p[key] = { track, el, src, gain, lim, via: null, an, buf: an ? new Uint8Array(512) : null };
  applyVolume(p);
  if (an && !speakTimer) speakTimer = setInterval(speakTick, 60);
}
// volume que o ouvido percebe: para soar o dobro, o som precisa de +10 dB (3,16×), não de 2×.
// 200% = +10 dB, 500% = +23 dB, 50% = metade do volume percebido
const STREAM_MAX = 5;
// proteção final: abaixo de 80% passa igual; perto do máximo arredonda em vez de estourar
let softClipNode = null;
function softClip(){
  if (softClipNode) return softClipNode;
  const n = 4096, curve = new Float32Array(n), k = 0.8;
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1) * 2 - 1, ax = Math.abs(x);     // a curva cobre a entrada de -1 a 1 (acima disso fica no fim da curva)
    curve[i] = Math.sign(x) * (ax <= k ? ax : k + (1 - k) * Math.tanh((ax - k) / (1 - k)));
  }
  softClipNode = actx.createWaveShaper(); softClipNode.curve = curve; softClipNode.oversample = 'none';
  softClipNode.connect(ensureOut());
  return softClipNode;
}
const loudGain = v => v <= 0 ? 0 : Math.pow(v, Math.log2(Math.pow(10, 10 / 20)));
function applyVolume(p){
  if (p.a_v) p.a_v.gain.gain.value = p.lmute ? 0 : p.vol;
  const a = p.a_sa;
  if (a) {
    const g = p.watching ? loudGain(Math.min(STREAM_MAX, p.svol)) : 0;
    a.gain.gain.setTargetAtTime(g, actx.currentTime, 0.03);
    // até 100% vai direto; acima disso passa pelo limitador
    // acima de 200% o som já está no teto: dali em diante ele é "empurrado" contra o teto com saturação suave
    const gdb = g > 0 ? 20 * Math.log10(g) : -99;
    a.lim.drive.gain.setTargetAtTime(Math.pow(10, Math.min(8, Math.max(0, (gdb - 10) * 0.6)) / 20), actx.currentTime, 0.03);
    const via = g > 1 ? 'lim' : 'direct';
    if (a.via !== via) {
      try { a.gain.disconnect(); } catch {}
      a.gain.connect(via === 'lim' ? a.lim : outGain);
      a.via = via;
    }
  }
}
function applyOutput(){
  if (actx && actx.setSinkId) actx.setSinkId(cfg.outputId || '').catch(() => {});
}
document.addEventListener('click', () => {
  if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
  document.querySelectorAll('audio, video').forEach(v => { if (v.srcObject && v.paused) v.play().catch(() => {}); });
});

// ---------- envio: banda e prioridade de cada faixa ----------
// ---------- transmissão: resolução, fluidez, codec e banda ----------
const RES = { '720': [1280, 720], '1080': [1920, 1080], '1440': [2560, 1440], 'src': [3840, 2160] };
// teto de banda (VP9/AV1). O H.264 precisa de ~25% a mais para a mesma nitidez.
const BITRATE = { '720-30': 4e6, '720-60': 6e6, '1080-30': 8e6, '1080-60': 12e6, '1440-30': 12e6, '1440-60': 18e6, 'src-30': 20e6, 'src-60': 30e6 };
// "motion" deixa o codificador priorizar quadros por segundo; "detail" prioriza a nitidez (e derruba o fps)
const MODES = { motion: { hint: 'motion', pref: 'maintain-framerate' }, balanced: { hint: 'motion', pref: 'balanced' }, detail: { hint: 'detail', pref: 'maintain-resolution' } };
const CODECS = ['auto', 'h264', 'vp9', 'av1'];
let quality = Object.assign({ res: '1080', fps: 60, mode: 'motion', codec: 'auto', up: 0 }, store.get('rs-quality', {}));
if (!RES[quality.res]) quality.res = '1080';
if (![30, 60].includes(quality.fps)) quality.fps = 60;
if (!MODES[quality.mode]) quality.mode = 'motion';
if (!CODECS.includes(quality.codec)) quality.codec = 'auto';
quality.up = Math.max(0, +quality.up || 0);
const saveQuality = () => store.set('rs-quality', quality);
// codificadores na placa de vídeo (bem mais leves que no processador)
const hwEnc = new Set();
const hwReady = (async () => {
  if (!navigator.mediaCapabilities?.encodingInfo) return;
  for (const c of ['H264', 'VP9', 'AV1']) {
    try {
      const r = await navigator.mediaCapabilities.encodingInfo({ type: 'webrtc', video: { contentType: 'video/' + c, width: 1920, height: 1080, framerate: 60, bitrate: 12e6 } });
      if (r.supported && r.powerEfficient) hwEnc.add(c);
    } catch {}
  }
})();
let cpuFallback = false;   // o processador não deu conta: usa o codec mais leve
function wantedCodec(){
  if (quality.codec !== 'auto') return quality.codec.toUpperCase();
  if (cpuFallback) return 'H264';
  if (quality.mode === 'detail') return 'VP9';                       // texto fica mais nítido no VP9
  if (quality.mode === 'balanced' && (hwEnc.has('VP9') || (quality.fps <= 30 && quality.res !== 'src' && quality.res !== '1440'))) return 'VP9';
  return 'H264';                                                     // o mais rápido, com ou sem placa de vídeo
}
const CODEC_NAME = { H264: 'H.264', VP9: 'VP9', AV1: 'AV1', VP8: 'VP8' };
function codecFor(prm, name){
  const list = (prm.codecs || []).filter(c => c.mimeType.toUpperCase() === 'VIDEO/' + name);
  if (name !== 'H264') return list[0] || null;
  const pm1 = list.filter(c => /packetization-mode=1/.test(c.sdpFmtpLine || ''));
  return pm1.find(c => /profile-level-id=42e0/i.test(c.sdpFmtpLine)) || pm1.find(c => /profile-level-id=4200/i.test(c.sdpFmtpLine)) || pm1[0] || null;
}
// teto de banda para cada pessoa assistindo
function streamCap(p, w){
  const codec = wantedCodec();
  const mult = codec === 'H264' ? 1.25 : 1;
  let cap = (BITRATE[quality.res + '-' + quality.fps] || 8e6) * mult, scale = 1;
  const want = watchQ.get(p.id);                                     // quem assiste pediu menos qualidade
  const srcH = (screenTrack && screenTrack.getSettings().height) || RES[quality.res][1];
  if (want && srcH > want + 8) {
    scale = srcH / want;
    cap = Math.min(cap, want >= 720 ? BITRATE['720-' + quality.fps] * mult : 2.5e6 * mult);
  }
  if (quality.up) cap = Math.min(cap, quality.up * 1e6 * 0.8 / w);   // limite de envio que a pessoa escolheu
  else if (w > 2) cap *= Math.max(0.5, 2 / w);
  return { cap: Math.round(Math.max(cap, 300000)), scale, codec };
}
const watchQ = new Map();   // id de quem assiste → altura pedida (720/480)
function setEnc(sender, fn){
  if (!sender) return;
  // se o navegador recusar (ex.: troca de codec), tenta de novo sem trocar o codec
  const run = opts => { const prm = sender.getParameters(); if (!prm.encodings || !prm.encodings.length) return null; fn(prm.encodings[0], prm, opts); return sender.setParameters(prm); };
  try { const r = run({}); if (r) r.catch(() => { try { const r2 = run({ noCodec: true }); if (r2) r2.catch(() => {}); } catch {} }); } catch {}
}
// quem recebe a transmissão: só quem clicou em "Assistir" (versões antigas recebem sempre)
const streamOnFor = p => screenOn && (p.pv < 3 || watchers.has(p.id));
function applySendParams(){
  const calls = vpeerList().filter(p => p.call);
  const n = calls.length;
  const w = Math.max(1, calls.filter(streamOnFor).length);
  for (const p of calls) {
    const s = p.senders;
    setEnc(s.au, e => { e.maxBitrate = n <= 6 ? 64000 : 40000; e.priority = 'high'; e.networkPriority = 'high'; });
    setEnc(s.cam, e => {
      if (screenTrack) { e.maxBitrate = 500000; e.scaleResolutionDownBy = 1.5; }
      else if (n <= 4) { e.maxBitrate = 1200000; e.scaleResolutionDownBy = 1; }
      else if (n <= 8) { e.maxBitrate = 500000; e.scaleResolutionDownBy = 1.5; }
      else { e.maxBitrate = 250000; e.scaleResolutionDownBy = 2; }
      e.priority = 'low'; e.networkPriority = 'low';
    });
    const on = streamOnFor(p);
    setEnc(s.screen, (e, prm, opts) => {
      const { cap, scale, codec } = streamCap(p, w);
      e.active = on;
      e.maxBitrate = cap;
      e.maxFramerate = quality.fps; e.scaleResolutionDownBy = scale;
      e.priority = 'high'; e.networkPriority = 'high';
      prm.degradationPreference = MODES[quality.mode].pref;
      const c = opts.noCodec ? null : codecFor(prm, codec);
      if (c && (!e.codec || e.codec.mimeType !== c.mimeType || (e.codec.sdpFmtpLine || '') !== (c.sdpFmtpLine || ''))) e.codec = c;
    });
    setEnc(s.sa, e => { e.active = on; e.maxBitrate = 160000; e.priority = 'high'; });
  }
}
setInterval(() => { if (myVoice) applySendParams(); }, 5000);

function applyTracksTo(p){
  const s = p.senders;
  if (s.cam && camSlot) s.cam.replaceTrack(camTrack || camSlot).then(applySendParams).catch(() => {});
  if (s.screen && screenSlot) s.screen.replaceTrack(screenTrack || screenSlot).then(applySendParams).catch(() => {});
}
function applyTracks(){ for (const p of vpeerList()) if (p.call) applyTracksTo(p); renderAll(); }

// ---------- câmera ----------
async function openCamera(){
  if (isDesk) await window.desk.askCamera();
  const v = { width: { ideal: 1280 }, height: { ideal: 720 } };
  if (cfg.camId) v.deviceId = { exact: cfg.camId };
  try { return await navigator.mediaDevices.getUserMedia({ video: v }); }
  catch (e) {
    if (!cfg.camId) throw e;
    cfg.camId = ''; saveCfg(); delete v.deviceId;
    return navigator.mediaDevices.getUserMedia({ video: v });
  }
}
async function toggleCam(){
  if (!myVoice) await joinVoice();
  if (!myVoice) return;
  if (camOn) { camTrack && camTrack.stop(); camTrack = null; camOn = false; }
  else {
    try {
      const s = await openCamera();
      camTrack = s.getVideoTracks()[0]; camOn = true;
      camTrack.onended = () => { camOn = false; camTrack = null; applyTracks(); broadcastState(); };
    } catch { return toast('Não consegui acessar a câmera'); }
  }
  applyTracks(); broadcastState();
}
async function restartCam(){
  if (!camOn) return;
  try {
    const s = await openCamera();
    const old = camTrack; camTrack = s.getVideoTracks()[0];
    camTrack.onended = () => { camOn = false; camTrack = null; applyTracks(); broadcastState(); };
    if (old) { old.onended = null; old.stop(); }
    applyTracks();
  } catch { toast('Não consegui abrir essa câmera'); }
}

// ---------- mutar e ensurdecer ----------
let micBeforeDeaf = true;
function toggleMic(){
  if (deaf) {
    deaf = false; micOn = true; ensureOut();
    sfx('undeafen'); broadcastState(); return;
  }
  micOn = !micOn;
  sfx(micOn ? 'unmute' : 'mute');
  broadcastState();
}
function setDeaf(v){
  if (v === deaf) return;
  if (v) { micBeforeDeaf = micOn; micOn = false; } else micOn = micBeforeDeaf;
  deaf = v;
  if (outGain) outGain.gain.value = deaf ? 0 : cfg.outVol;
  sfx(v ? 'deafen' : 'undeafen');
  broadcastState();
}

// ---------- quem está falando ----------
const speaking = new Set();
let speakTimer = null;
function speakTick(){
  let any = false;
  for (const p of vpeerList()) {
    const a = p.a_v;
    if (!a || !a.an) continue;
    any = true;
    a.an.getByteTimeDomainData(a.buf);
    let sum = 0; for (const v of a.buf) { const x = (v - 128) / 128; sum += x * x; }
    setSpeaking(p.id, !!p.mic && !p.lmute && Math.sqrt(sum / a.buf.length) > 0.03);
  }
  if (!any) { clearInterval(speakTimer); speakTimer = null; }
}
function setSpeaking(key, on){
  if (on === speaking.has(key)) return;
  on ? speaking.add(key) : speaking.delete(key);
  paintSpeaking();
}
function paintSpeaking(){
  document.querySelectorAll('[data-speak]').forEach(el => el.classList.toggle('speak', speaking.has(el.dataset.speak)));
  if (typeof pushOverlay === 'function') pushOverlay();
}

// ---------- qualidade da conexão (ping) ----------
async function pingTick(){
  if (!myVoice) return;
  for (const p of voicePeers()) {
    const pc = p.call && p.call.peerConnection;
    if (!pc) continue;
    try {
      const st = await pc.getStats();
      let rtt = null;
      st.forEach(r => { if (r.type === 'candidate-pair' && (r.nominated || r.selected) && r.state === 'succeeded' && r.currentRoundTripTime != null) rtt = Math.round(r.currentRoundTripTime * 1000); });
      p.rtt = rtt;
    } catch {}
  }
  renderVoicePanel();
}
setInterval(pingTick, 3000);

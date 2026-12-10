import QRCode from './vendor/qr-code/index.js';
import { roomCodePattern as roomPattern } from './game.js';
import { hostTransport, playerTransport } from './transport.js';

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const player = query.has('sala') || query.get('modo') === 'participante';
const page = new URL('./', location.href);
const storagePrefix = `peerbuzz-standalone:${page.pathname}`;
const storageKey = `${storagePrefix}:player`;
const timeFormatter = new Intl.NumberFormat('es', { maximumFractionDigits: 3 });
const video = $('video');

let session;
try { if (player) session = JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
let state;
let lastCode = (query.get('sala') ?? '').toUpperCase();
let roomStatus;
let noticeTimer;
let pingId = 0;
let pings = new Map();
let samples = [];
let pendingPress;
let nextStart = false;
let activePlayback;
let lastFrameSent = -Infinity;
let displayedRoom;
let objectUrl;
let demo = true;

if (player) {
  $('host-view').hidden = true;
  $('player-view').hidden = false;
  $('host-tab').removeAttribute('aria-current');
  $('player-tab').setAttribute('aria-current', 'page');
  $('code').value = lastCode;
  if (lastCode && session?.room !== lastCode) session = null;
} else {
  $('create').disabled = true;
  video.poster = new URL('demo.png', page).href;
  video.src = new URL('demo.webm', page).href;
}

function el(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function setSession(value) {
  session = value;
  if (!player) return;
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch {}
}

function notice(message) {
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5000);
}

function transportStatus() {
  if (pendingPress && !connected()) pendingPress.retry = true;
  render();
}

function transportOpened(room) {
  samples = [];
  pings = new Map();
  if (player) {
    if (session?.room === room) send('restore', session);
    else send('inspect', { room });
  }
  ping();
  setTimeout(ping, 120);
  setTimeout(ping, 380);
  render();
}

const transportOptions = {
  Peer: globalThis.peerjs?.Peer, onMessage: receive, onStatus: transportStatus, onOpen: transportOpened,
  onError(message) {
    if (!session) roomStatus = null;
    notice(message);
    render();
  }
};
let storage;
try { storage = sessionStorage; } catch {}
const transport = player
  ? playerTransport({ ...transportOptions, getSession: () => session })
  : hostTransport({ ...transportOptions, storage, key: `${storagePrefix}:room` });
const connected = () => transport.connected();
const clock = () => samples.reduce((best, sample) => !best || sample.rtt < best.rtt ? sample : best, null);
const serverTime = time => time + clock().offset;

function send(type, fields = {}) {
  return transport.send({ ...fields, type });
}

function ping() {
  if (!connected()) return;
  const id = ++pingId;
  pings.set(id, performance.now());
  if (pings.size > 20) pings.delete(pings.keys().next().value);
  send('ping', { id });
}

function openRoom() {
  if (player) {
    const code = session?.room ?? lastCode;
    if (roomPattern.test(code)) transport.lookup(code);
  } else {
    transport.start();
  }
}

function receive(message) {
  if (message.type === 'pong') {
    const sent = pings.get(message.id);
    if (sent === undefined) return;
    const arrived = performance.now();
    const first = samples.length === 0;
    pings.delete(message.id);
    samples.push({ rtt: arrived - sent, offset: message.time - (sent + arrived) / 2 });
    if (samples.length > 10) samples.shift();
    if (first) render();
  } else if (message.type === 'session') {
    const { room, role, name, token } = message;
    setSession({ room, role, name, token });
    if (role === 'player') {
      const url = new URL(page);
      url.searchParams.set('sala', room);
      history.replaceState(null, '', url);
      lastCode = room;
    }
  } else if (message.type === 'state') {
    const showResults = !player && message.phase === 'results' && state?.phase !== 'results';
    if (message.role === 'host' && (message.phase === 'results' || message.phase === 'lobby')) {
      if (activePlayback) video.pause();
      activePlayback = null;
    }
    state = message;
    if (pendingPress && (state.answered || state.round !== pendingPress.round ||
        !['live', 'closing'].includes(state.phase))) {
      pendingPress = null;
    } else if (pendingPress && pendingPress.retry) {
      pendingPress.retry = false;
      send('press', { round: pendingPress.round, at: pendingPress.at });
    }
    if (!player && state.phase === 'live' && nextStart) {
      nextStart = false;
      activePlayback = state.round;
      lastFrameSent = -Infinity;
      playVideo();
    }
    render();
    if (showResults) {
      if (document.fullscreenElement === $('screen')) {
        document.exitFullscreen().catch(() => {});
      } else if (video.webkitDisplayingFullscreen) {
        video.webkitExitFullscreen();
      }
      $('host-results').scrollIntoView({ block: 'nearest' });
    }
  } else if (message.type === 'room-status') {
    if (message.room !== lastCode) return;
    roomStatus = message;
    render();
  } else if (message.type === 'accepted') {
    if (state?.round === message.round) {
      state.answered = true;
      pendingPress = null;
      render();
    }
  } else if (message.type === 'error') {
    if (message.action === 'restore') {
      setSession(null);
      state = null;
      pendingPress = null;
      if (player && roomPattern.test(lastCode)) send('inspect', { room: lastCode });
    }
    if (message.action === 'start') nextStart = false;
    if (message.action === 'press') pendingPress = null;
    if (message.action === 'join') send('inspect', { room: lastCode });
    if (message.action === 'inspect') roomStatus = null;
    notice(message.message);
    render();
  }
}

function renderRanking(container, results, fallback) {
  if (!results.length) {
    container.replaceChildren(el('p', fallback, 'empty'));
    return;
  }
  const list = el('ol', undefined, 'rank-list');
  for (const { place, name, deltaMs } of results) {
    const row = el('li');
    const value = Math.abs(deltaMs);
    const gap = value >= 1000 ? `${timeFormatter.format(value / 1000)} s` : `${value} ms`;
    const detail = deltaMs ? `${gap} ${deltaMs < 0 ? 'antes' : 'después'}` : 'Tiempo exacto';
    row.append(el('span', place, 'place'), el('strong', name), el('span', detail, 'rank-delta'));
    list.append(row);
  }
  container.replaceChildren(list);
}

function drawQR(link) {
  try {
    const encoder = new QRCode(-1, 0);
    encoder.addData(link);
    encoder.make();
    const matrix = encoder.modules;
    const qr = $('qr');
    const size = matrix.length;
    const scale = 5;
    qr.width = qr.height = (size + 8) * scale;
    const ctx = qr.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, qr.width, qr.height);
    ctx.fillStyle = '#191730';
    matrix.forEach((row, y) => row.forEach((dark, x) => {
      if (dark) ctx.fillRect((x + 4) * scale, (y + 4) * scale, scale, scale);
    }));
    $('qr-placeholder').hidden = true;
    qr.hidden = false;
  } catch {
    $('room-hint').textContent = 'Usa el enlace o el código para entrar.';
  }
}

function renderHost() {
  const code = state?.room;
  const phase = state?.phase;
  const lobby = phase === 'lobby';
  const live = phase === 'live';
  const closing = phase === 'closing';
  const results = phase === 'results';
  const participants = state?.participants ?? [];
  $('create').hidden = Boolean(code);
  $('create').disabled = transport.status !== 'ready';
  $('start').hidden = live || closing || results;
  $('start').disabled = !lobby || !connected() || !clock() || nextStart || !Number.isFinite(video.duration);
  $('finish').hidden = !live && !closing;
  $('finish').disabled = !connected() || !state?.targetSeen || closing;
  $('reset').hidden = !live && !results;
  $('reset').disabled = !connected();
  $('reset').textContent = live ? 'Cancelar ronda' : 'Nueva ronda';
  $('target').disabled = live || closing;
  $('video-file').disabled = live || closing;
  $('preview').hidden = (!video.paused || live || closing) && !(live && activePlayback && video.paused && !video.ended);
  $('preview').setAttribute('aria-label', live ? 'Continuar la reproducción' : 'Reproducir la vista previa');
  $('copy').disabled = !code;
  $('join-link').hidden = !code;
  $('round-status').classList.toggle('live', live);
  $('round-status').textContent = live ? 'En directo' : closing ? 'Cerrando' : results ? 'Finalizada' : lobby ? 'En espera' : 'Sin ronda';
  $('room-code').textContent = code ?? '— — —';
  const count = String(participants.length);
  if ($('people-count').textContent !== count) $('people-count').textContent = count;
  if (displayedRoom !== code) {
    displayedRoom = code;
    $('qr').hidden = true;
    $('qr-placeholder').hidden = false;
    if (code) {
      const url = new URL(page);
      url.searchParams.set('sala', code);
      $('join-link').href = url.href;
      $('room-hint').textContent = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
        ? 'Este enlace funciona en este equipo. Usa una URL pública para jugar desde el móvil.'
        : 'Escanea el QR o introduce el código para entrar.';
      drawQR(url.href);
    } else {
      $('room-hint').textContent = 'El QR se genera al crear la sala.';
    }
  }

  if (participants.length) {
    const list = el('ul', undefined, 'people-list');
    for (const person of participants) {
      const row = el('li');
      row.append(el('span', person.name));
      if (person.answered) row.append(el('small', 'Pulsó'));
      list.append(row);
    }
    $('people').replaceChildren(list);
  } else {
    $('people').replaceChildren(el('p', 'No hay participantes conectados.', 'empty'));
  }
  const fallback = live || closing ? `${state.answers} ${state.answers === 1 ? 'respuesta recibida' : 'respuestas recibidas'}.`
    : results ? 'Esta ronda terminó sin respuestas.' : 'Los resultados aparecerán al terminar la ronda.';
  renderRanking($('results'), state?.results ?? [], fallback);
}

function renderPlayer() {
  const joined = state?.role === 'player';
  const results = state?.phase === 'results';
  const live = state?.phase === 'live';
  $('code-form').hidden = joined;
  $('find-room').disabled = !transport.available || transport.status === 'connecting';
  $('join-form').hidden = joined || !roomStatus;
  if (!joined && roomStatus) {
    $('name').disabled = !roomStatus.open;
    $('join').disabled = !connected() || !roomStatus.open;
    $('join').textContent = roomStatus.open ? 'Unirme a la sala' : 'Espera a la siguiente ronda';
  }
  $('player-game').hidden = !joined;
  $('player-results').hidden = !joined || !results;
  $('player-title').textContent = !joined ? 'Únete a la partida' : results ? 'Resultados de la ronda' : 'Mira la pantalla';
  $('player-subtitle').hidden = joined && results;
  if (!joined) return;
  $('player-room').textContent = `Sala ${state.room}`;
  $('player-name').textContent = state.name;
  $('buzz').disabled = !live || state.answered || Boolean(pendingPress) || !connected() || !clock();
  $('buzz').querySelector('span').textContent = state.answered ? 'Registrado' : 'Pulsar';
  let status = 'Esperando a que empiece la ronda…';
  if (!connected()) status = 'Reconectando con la sala…';
  else if (pendingPress) status = 'Confirmando la pulsación…';
  else if (results) status = state.answered ? 'Tu pulsación aparece en el ranking.' : 'Esta ronda ha terminado.';
  else if (state.answered) status = 'Tu pulsación está confirmada.';
  else if (state.phase === 'closing') status = 'La ronda se está cerrando…';
  else if (live) status = clock() ? 'Pulsa cuando ocurra el evento.' : 'Sincronizando el pulsador…';
  $('buzz-status').textContent = status;
  if (results) renderRanking($('player-ranking'), state.results, 'Esta ronda terminó sin respuestas.');
}

function render() {
  const status = transport.status;
  $('connection').classList.toggle('online', status === 'online');
  $('connection').querySelector('span').textContent = {
    online: 'Conectado', ready: 'Sin conexión activa', connecting: 'Conectando',
    reconnecting: 'Reconectando', unavailable: 'PeerJS no disponible'
  }[status];
  if (player) renderPlayer();
  else renderHost();
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '00:00';
  const minutes = Math.floor(seconds / 60).toString().padStart(2, '0');
  return `${minutes}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
}

function parseTarget(value) {
  const match = /^(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?$/.exec(value.trim());
  if (!match) return NaN;
  return Number(match[1]) * 60_000 + Number(match[2]) * 1000 + Number((match[3] ?? '').padEnd(3, '0'));
}

function updateVideoTime() {
  $('duration').textContent = formatTime(video.duration);
  $('video-time').textContent = formatTime(video.currentTime);
  $('progress').max = video.duration || 1;
  $('progress').value = video.currentTime;
}

function playVideo() {
  video.play().catch(() => {
    notice('Pulsa reproducir en el vídeo para continuar.');
    render();
  });
}

function sendFrame(now, mediaMs, force = false) {
  if (state?.phase !== 'live' || state.targetSeen || activePlayback !== state.round ||
      !clock() || !connected() || video.seeking || video.paused && !force) return;
  const nearTarget = Math.abs(mediaMs - state.targetMs) <= 150;
  if (!force && !nearTarget && now - lastFrameSent < 130) return;
  lastFrameSent = now;
  send('frame', { round: state.round, at: serverTime(now), mediaMs });
}

if (!player) {
  $('create').addEventListener('click', () => send('create'));
  $('copy').addEventListener('click', async () => {
    const link = $('join-link').href;
    try {
      await navigator.clipboard.writeText(link);
      notice('Enlace copiado.');
    } catch { window.prompt('Copia este enlace para invitar a la sala.', link); }
  });
  $('video-file').addEventListener('change', event => {
    const file = event.target.files[0];
    if (!file) return;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    demo = false;
    video.muted = false;
    video.removeAttribute('poster');
    video.src = objectUrl;
    $('video-name').textContent = file.name;
    render();
  });
  $('preview').addEventListener('click', () => {
    if (video.ended) video.currentTime = 0;
    playVideo();
  });
  video.addEventListener('click', () => {
    if (!activePlayback && !video.paused) video.pause();
  });
  $('fullscreen').addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else if ($('screen').requestFullscreen) await $('screen').requestFullscreen();
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
      else notice('Este navegador no permite abrir el vídeo a pantalla completa.');
    } catch { notice('No se pudo abrir la pantalla completa.'); }
  });
  $('start').addEventListener('click', () => {
    const targetMs = parseTarget($('target').value);
    const durationMs = video.duration * 1000;
    if (!Number.isFinite(targetMs) || targetMs <= 0 || targetMs >= durationMs) {
      notice('Introduce un instante dentro del vídeo, por ejemplo 00:08 o 01:23.500.');
      $('target').focus();
      return;
    }
    video.pause();
    video.currentTime = 0;
    if (send('start', { targetMs, durationMs })) {
      nextStart = true;
      video.muted = demo;
      render();
    }
  });
  $('finish').addEventListener('click', () => {
    if (send('finish')) video.pause();
  });
  $('reset').addEventListener('click', () => send('reset'));
  for (const event of ['timeupdate', 'durationchange', 'loadedmetadata']) {
    video.addEventListener(event, updateVideoTime);
  }
  for (const event of ['play', 'pause', 'loadedmetadata']) video.addEventListener(event, render);
  video.addEventListener('error', () => {
    notice('El navegador no puede reproducir este archivo de vídeo.');
    render();
  });
  video.addEventListener('ended', () => {
    if (state?.phase === 'live' && activePlayback === state.round) {
      sendFrame(performance.now(), video.duration * 1000, true);
      send('finish');
    }
    render();
  });
  if (video.requestVideoFrameCallback) {
    const onFrame = (now, frame) => {
      sendFrame(frame.expectedDisplayTime ?? now, frame.mediaTime * 1000);
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
  } else {
    const track = () => {
      sendFrame(performance.now(), video.currentTime * 1000);
      requestAnimationFrame(track);
    };
    requestAnimationFrame(track);
  }
} else {
  $('code-form').addEventListener('submit', event => {
    event.preventDefault();
    const room = $('code').value.trim().toUpperCase();
    if (!roomPattern.test(room)) {
      notice('Introduce un código de sala válido de seis caracteres.');
      return;
    }
    $('code').value = room;
    lastCode = room;
    roomStatus = null;
    transport.lookup(room);
    render();
  });
  $('join-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = $('name').value.trim();
    if (!name) {
      notice('Escribe tu nombre para entrar.');
      $('name').focus();
      return;
    }
    send('join', { room: lastCode, name });
  });
  const press = event => {
    if ($('buzz').disabled) return;
    const now = performance.now();
    const timestamp = event.timeStamp > 0 && event.timeStamp <= now + 100 ? event.timeStamp : now;
    const payload = { round: state.round, at: serverTime(timestamp) };
    if (send('press', payload)) {
      pendingPress = payload;
      render();
    }
  };
  $('buzz').addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) press(event);
  });
  $('buzz').addEventListener('click', event => {
    if (event.detail === 0) press(event);
  });
  setInterval(() => {
    if (!session && roomStatus && !roomStatus.open && roomPattern.test(lastCode)) {
      send('inspect', { room: lastCode });
    }
  }, 3500);
  window.addEventListener('focus', () => {
    ping();
    if (!session && roomPattern.test(lastCode)) send('inspect', { room: lastCode });
  });
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) ping();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) openRoom();
});
window.addEventListener('pagehide', () => transport.close());
render();
if (transport.available) openRoom();
else notice('No se pudo cargar PeerJS. Comprueba tu conexión y recarga la página.');
setInterval(() => {
  transport.tick();
  ping();
}, 2800);

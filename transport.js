import { createGame, newRoomCode, roomCodePattern } from './game.js';

const label = 'peerbuzz-standalone-v1';
const peerId = code => `${label}-${code}`;
const remoteActions = new Set(['inspect', 'join', 'restore', 'ping', 'press']);
const timeout = 18_000;
const staleAfter = 24_000;

function errorMessage(error) {
  if (error?.type === 'peer-unavailable') {
    return 'No encontramos esa sala. Revisa el código y comprueba que el anfitrión siga conectado.';
  }
  if (error?.type === 'browser-incompatible') return 'Este navegador no es compatible con WebRTC.';
  return 'No se pudo establecer la conexión. Comprueba tu red e inténtalo de nuevo.';
}

export function hostTransport({ Peer, storage, key, onMessage, onStatus, onOpen, onError }) {
  let snapshot;
  try {
    const saved = JSON.parse(storage.getItem(key));
    if (roomCodePattern.test(saved?.code ?? '')) snapshot = saved;
  } catch {}
  const available = typeof Peer === 'function';
  const connections = new Map();
  let status = available ? 'ready' : 'unavailable';
  let peer;
  let game;
  let timer;
  let retry;

  function setStatus(value) {
    status = value;
    onStatus();
  }

  function run(client, message) {
    try {
      game.handle(client, message);
    } catch (error) {
      client.send({ type: 'error', action: message.type, message: error.message });
    }
  }

  function accept(connection) {
    if (connection.label !== label || connections.size >= 90) {
      connection.close();
      return;
    }
    const currentGame = game;
    const client = {
      lastSeen: performance.now(),
      send(message) {
        if (connection.open) connection.send(message);
      }
    };
    function close() {
      if (!connections.delete(connection)) return;
      currentGame?.disconnect(client);
      connection.close();
    }
    client.close = close;
    connections.set(connection, client);
    connection.on('close', close);
    connection.on('error', close);
    connection.on('data', message => {
      if (!connections.has(connection) || !currentGame) return;
      if (message?.type === 'leave') {
        close();
        return;
      }
      if (!remoteActions.has(message?.type)) return;
      client.lastSeen = performance.now();
      run(client, message);
    });
  }

  const host = { send: message => queueMicrotask(() => onMessage(message)) };

  function release() {
    clearTimeout(timer);
    clearTimeout(retry);
    const previous = peer;
    peer = null;
    previous?.destroy();
  }

  function listen(code, attempts = 0) {
    release();
    setStatus(game ? 'reconnecting' : 'connecting');
    let current = null;
    function failed(error) {
      if (peer !== current) return;
      release();
      if (game) {
        setStatus('reconnecting');
        retry = setTimeout(() => listen(code), 2000);
      } else if (error?.type === 'unavailable-id' && attempts < 3) {
        retry = setTimeout(() => listen(snapshot ? code : newRoomCode(), attempts + 1), 650);
      } else {
        setStatus('ready');
        onError(error?.type === 'unavailable-id'
          ? 'El código de esta sala aún está en uso. Cierra la pestaña anterior o vuelve a intentarlo.'
          : errorMessage(error));
      }
    }
    try {
      current = peer = new Peer(peerId(code), { secure: true });
    } catch (error) {
      failed(error);
      return;
    }
    timer = setTimeout(() => failed(), timeout);
    current.on('open', () => {
      if (peer !== current) return;
      clearTimeout(timer);
      clearTimeout(retry);
      if (!game) {
        game = createGame({ code, snapshot, save(value) {
          snapshot = value;
          try { storage.setItem(key, JSON.stringify(value)); } catch {}
        } });
        game.attachHost(host);
        onOpen();
      }
      setStatus('online');
    });
    current.on('connection', connection => {
      if (peer === current && game) accept(connection);
      else connection.close();
    });
    current.on('disconnected', () => {
      if (peer !== current) return;
      if (!game) {
        failed();
        return;
      }
      setStatus('reconnecting');
      clearTimeout(retry);
      retry = setTimeout(() => {
        if (peer !== current) return;
        try {
          current.reconnect();
          timer = setTimeout(() => failed(), timeout);
        } catch (error) { failed(error); }
      }, 1200);
    });
    current.on('error', error => {
      if (!game || !['peer-unavailable', 'webrtc'].includes(error.type)) failed(error);
    });
    current.on('close', () => failed());
  }

  return {
    available,
    get status() { return status; },
    connected: () => Boolean(game),
    start() {
      if (available && snapshot) listen(snapshot.code);
    },
    send(message) {
      if (message.type === 'create' && status === 'ready') {
        listen(snapshot?.code ?? newRoomCode());
        return true;
      }
      if (!game) return false;
      run(host, message);
      return true;
    },
    tick() {
      for (const client of connections.values()) {
        if (performance.now() - client.lastSeen > staleAfter) client.close();
      }
    },
    close() {
      release();
      game?.dispose();
      game = null;
      connections.clear();
    }
  };
}

export function playerTransport({ Peer, onMessage, onStatus, onOpen, onError, getSession }) {
  const available = typeof Peer === 'function';
  let status = available ? 'ready' : 'unavailable';
  let peer;
  let channel;
  let room;
  let timer;
  let retry;
  let backoff = 600;
  let lastSeen = 0;

  function setStatus(value) {
    status = value;
    onStatus();
  }

  function release() {
    clearTimeout(timer);
    clearTimeout(retry);
    const previous = peer;
    peer = null;
    channel = null;
    previous?.destroy();
  }

  function dial(code) {
    release();
    room = code;
    setStatus('connecting');
    let current = null;
    function failed(error) {
      if (peer !== current) return;
      release();
      if (getSession()?.room === code && error?.type !== 'browser-incompatible') {
        setStatus('reconnecting');
        retry = setTimeout(() => dial(code), backoff);
        backoff = Math.min(backoff * 2, 6000);
      } else {
        setStatus('ready');
        onError(errorMessage(error));
      }
    }
    try {
      current = peer = new Peer({ secure: true });
    } catch (error) {
      failed(error);
      return;
    }
    timer = setTimeout(() => failed(), timeout);
    current.on('open', () => {
      if (peer !== current || channel) return;
      try {
        channel = current.connect(peerId(code), { label, serialization: 'json', reliable: true });
        if (!channel) throw new Error();
      } catch (error) {
        failed(error);
        return;
      }
      channel.on('open', () => {
        if (peer !== current) return;
        clearTimeout(timer);
        lastSeen = performance.now();
        backoff = 600;
        setStatus('online');
        onOpen(code);
      });
      channel.on('data', message => {
        if (peer !== current || !message || typeof message.type !== 'string') return;
        lastSeen = performance.now();
        onMessage(message);
      });
      channel.on('error', failed);
      channel.on('close', () => failed());
    });
    current.on('error', error => {
      if (!channel?.open) failed(error);
    });
    current.on('close', () => failed());
  }

  return {
    available,
    get status() { return status; },
    connected: () => Boolean(channel?.open),
    lookup(code) {
      if (!available) return;
      if (channel?.open && room === code) channel.send({ type: 'inspect', room: code });
      else if (room !== code || !['connecting', 'reconnecting'].includes(status)) dial(code);
    },
    send(message) {
      if (!channel?.open) return false;
      channel.send(message);
      return true;
    },
    tick() {
      if (channel?.open && performance.now() - lastSeen > staleAfter) channel.close();
    },
    close() {
      if (channel?.open) channel.send({ type: 'leave' });
      release();
      status = available ? 'ready' : 'unavailable';
    }
  };
}

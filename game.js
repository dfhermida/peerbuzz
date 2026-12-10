export const roomCodePattern = /^[A-HJ-NP-Z2-9]{6}$/;
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const playerLimit = 60;
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(24)),
  byte => byte.toString(16).padStart(2, '0')).join('');

export function newRoomCode() {
  const values = crypto.getRandomValues(new Uint32Array(6));
  return Array.from(values, value => alphabet[value % alphabet.length]).join('');
}
const nameKey = name => name.toLocaleLowerCase('es');

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function createGame({
  code, snapshot, save = () => {}, now = () => performance.timeOrigin + performance.now(), grace = 1000
}) {
  const room = {
    code, clients: new Set(), players: new Map(snapshot?.players ?? []),
    phase: snapshot?.phase ?? 'lobby', sequence: snapshot?.sequence ?? 0,
    round: snapshot?.round ? { ...snapshot.round, answers: new Map(snapshot.round.answers) } : null,
    results: snapshot?.results ?? []
  };
  let timer;

  function send(client, type, fields = {}) {
    client.send({ type, ...fields });
  }

  function connectedNames() {
    const names = new Set();
    for (const client of room.clients) {
      if (client.role === 'player') names.add(client.name);
    }
    return names;
  }

  function publish() {
    const round = room.round;
    save({
      code, players: [...room.players], phase: room.phase, sequence: room.sequence,
      round: round && { ...round, answers: [...round.answers] }, results: room.results
    });
    const participants = [...connectedNames()].map(name => ({
      name, answered: round?.answers.has(name) ?? false
    }));
    for (const client of room.clients) {
      const isHost = client.role === 'host';
      const answered = round?.answers.has(client.name) ?? false;
      send(client, 'state', {
        room: room.code, role: client.role, name: client.name, answered,
        phase: room.phase, round: room.sequence, answers: round?.answers.size ?? 0,
        results: room.phase === 'results' ? room.results : [],
        ...(isHost && { participants, targetMs: round?.targetMs, durationMs: round?.durationMs,
          targetSeen: round?.targetAt != null })
      });
    }
  }

  function disconnect(client) {
    if (!room.clients.delete(client)) return;
    if (client.role === 'player' && !connectedNames().has(client.name)) publish();
  }

  function attach(client, role, name) {
    client.role = role;
    client.name = name;
    room.clients.add(client);
  }

  function complete() {
    clearTimeout(timer);
    const { answers, targetAt } = room.round;
    const ordered = [...answers].map(([name, time]) => {
      const delta = time - targetAt;
      return { name, deltaMs: Math.sign(delta) * Math.round(Math.abs(delta)) || 0 };
    }).sort((a, b) => Math.abs(a.deltaMs) - Math.abs(b.deltaMs) || a.name.localeCompare(b.name, 'es'));
    let place = 0;
    room.results = ordered.map((entry, index) => {
      if (!index || Math.abs(entry.deltaMs) !== Math.abs(ordered[index - 1].deltaMs)) place = index + 1;
      return { ...entry, place };
    });
    room.phase = 'results';
    publish();
  }

  function handle(client, message) {
    const received = now();
    const { type } = message;
    if (type === 'ping') {
      send(client, 'pong', { id: message.id, time: now() });
      return;
    }
    if (['inspect', 'restore', 'join'].includes(type)) {
      requireThat(message.room === room.code, 'No encontramos esa sala. Revisa el código.');
      if (type === 'inspect') {
        send(client, 'room-status', { room: room.code, open: room.phase === 'lobby' });
        return;
      }
      if (type === 'restore') {
        const participant = typeof message.name === 'string' && room.players.get(nameKey(message.name));
        requireThat(participant && message.token === participant.secret, 'Tu sesión ya no está disponible.');
        attach(client, 'player', participant.name);
        publish();
        return;
      }
      requireThat(room.phase === 'lobby', 'La ronda ya ha empezado. Espera a la siguiente.');
      const name = typeof message.name === 'string' ? message.name.trim().normalize('NFC') : '';
      requireThat(name.length >= 1 && name.length <= 30 && !/[\p{Cc}]/u.test(name),
        'Escribe un nombre de entre 1 y 30 caracteres en una línea.');
      const key = nameKey(name);
      const active = connectedNames();
      const previous = room.players.get(key);
      requireThat(!previous || !active.has(previous.name), 'Ese nombre ya está ocupado.');
      if (!previous && room.players.size >= playerLimit) {
        const inactive = [...room.players].find(([, participant]) => !active.has(participant.name));
        requireThat(inactive, 'La sala está llena.');
        room.players.delete(inactive[0]);
      }
      const secret = token();
      room.players.set(key, { name, secret });
      attach(client, 'player', name);
      send(client, 'session', { room: room.code, role: 'player', name, token: secret });
      publish();
      return;
    }

    requireThat(room.clients.has(client), 'Conéctate a una sala primero.');
    const round = room.round;
    if (type === 'press') {
      requireThat(client.role === 'player', 'Solo los participantes pueden pulsar.');
      if (message.round === room.sequence && round?.answers.has(client.name)) {
        send(client, 'accepted', { round: room.sequence });
        return;
      }
      requireThat((room.phase === 'live' || room.phase === 'closing') && message.round === room.sequence,
        'Esta ronda está cerrada.');
      requireThat(Number.isFinite(message.at), 'La hora de la pulsación no es válida.');
      const time = Math.min(message.at, received);
      requireThat(time >= round.openedAt && time >= received - 3500 &&
        (round.closeAt == null || time <= round.closeAt), 'La pulsación llegó fuera de la ronda.');
      round.answers.set(client.name, time);
      send(client, 'accepted', { round: room.sequence });
      publish();
      return;
    }

    requireThat(client.role === 'host', 'Esta acción está reservada al anfitrión.');
    if (type === 'start') {
      requireThat(room.phase === 'lobby', 'La sala debe estar en espera.');
      const { targetMs, durationMs } = message;
      requireThat(Number.isFinite(targetMs) && Number.isFinite(durationMs) && targetMs > 0 &&
        durationMs <= 14_400_000 && targetMs < durationMs, 'El objetivo debe estar dentro del vídeo.');
      room.sequence++;
      room.round = { openedAt: received, targetMs, durationMs, targetAt: null, lastFrame: null, answers: new Map() };
      room.phase = 'live';
    } else if (type === 'frame') {
      if (room.phase !== 'live' || message.round !== room.sequence || round.targetAt != null) return;
      const { at, mediaMs } = message;
      if (!Number.isFinite(at) || !Number.isFinite(mediaMs) || mediaMs < 0 ||
          mediaMs > round.durationMs + 100 || at < round.openedAt - 100 || at > received + 500) return;
      const previous = round.lastFrame;
      if (previous && (at <= previous.at || mediaMs <= previous.mediaMs)) return;
      round.lastFrame = { at, mediaMs };
      if (mediaMs >= round.targetMs) {
        const fraction = previous ? (round.targetMs - previous.mediaMs) / (mediaMs - previous.mediaMs) : 1;
        round.targetAt = previous ? previous.at + (at - previous.at) * fraction : at;
        publish();
      }
      return;
    } else if (type === 'finish') {
      if (room.phase === 'closing') return;
      requireThat(room.phase === 'live' && round.targetAt != null, 'Espera a que el vídeo llegue al objetivo.');
      room.phase = 'closing';
      round.closeAt = received;
      timer = setTimeout(complete, grace);
    } else if (type === 'reset') {
      requireThat(room.phase === 'live' || room.phase === 'results', 'Espera a que se publiquen los resultados.');
      room.phase = 'lobby';
      room.round = null;
      room.results = [];
    } else {
      throw new Error('Acción desconocida.');
    }
    publish();
  }

  function attachHost(client) {
    attach(client, 'host');
    send(client, 'session', { room: room.code, role: 'host' });
    publish();
  }

  if (room.phase === 'closing') {
    timer = setTimeout(complete, Math.max(0, room.round.closeAt + grace - now()));
  }
  return { handle, attachHost, disconnect, dispose: () => clearTimeout(timer) };
}

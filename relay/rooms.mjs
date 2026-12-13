// In-memory room store: versions, due stamping, change listeners and idle expiry.
import { randomBytes } from 'node:crypto';

export const SEEN_KEYS_MAX = 64;

export function createRoomStore({ now = Date.now, maxRooms = 50, idleMs = 12 * 3600e3 } = {}) {
  const boot = randomBytes(16).toString('hex');
  const rooms = new Map();
  const listeners = new Set();
  let counter = 0;

  const changed = () => { for (const fn of [...listeners]) fn(); };
  const isDue = (e) => (e.agentSeat === 0 || e.agentSeat === 1) && (e.over || e.turn === e.agentSeat);

  function publish(id, envelope) {
    const prev = rooms.get(id);
    if (!prev && rooms.size >= maxRooms) return { ok: false, error: 'too many rooms' };
    const room = prev || { id, version: 0, pageOnline: false, due: false, dueSeq: 0, seenDueKeys: new Set() };
    if (prev && prev.envelope.gameId !== envelope.gameId) room.seenDueKeys.clear();
    room.envelope = envelope;
    room.version += 1;
    room.updatedAt = now();
    room.due = isDue(envelope);
    if (room.due) {
      const key = `${envelope.gameId}:${envelope.over ? 'over' : envelope.rev}`;
      if (!room.seenDueKeys.has(key)) {
        room.seenDueKeys.add(key);
        // rev only grows within a game, so old keys never come back; keep the set bounded.
        if (room.seenDueKeys.size > SEEN_KEYS_MAX) room.seenDueKeys.delete(room.seenDueKeys.values().next().value);
        room.dueSeq = ++counter;
      }
    }
    rooms.set(id, room);
    changed();
    return { ok: true, version: room.version };
  }

  function remove(id) {
    const had = rooms.delete(id);
    if (had) changed();
    return had;
  }

  function setStreamOpen(id, open) {
    const room = rooms.get(id);
    if (!room) return;
    room.pageOnline = !!open;
    room.updatedAt = now();
  }

  function dueAfter(after) {
    return [...rooms.values()]
      .filter((r) => r.due && r.dueSeq > after)
      .sort((a, b) => a.dueSeq - b.dueSeq);
  }

  function sweep() {
    const t = now();
    let dropped = false;
    for (const [id, room] of rooms) {
      if (!room.pageOnline && t - room.updatedAt > idleMs) {
        rooms.delete(id);
        dropped = true;
      }
    }
    if (dropped) changed();
  }

  function meta(room) {
    const e = room.envelope;
    return {
      id: room.id, game: e.game, gameId: e.gameId, seats: e.seats, agentSeat: e.agentSeat,
      turn: e.turn, ply: e.ply, over: e.over, rev: e.rev, pageOnline: room.pageOnline,
      due: room.due, dueSeq: room.dueSeq, updatedAt: room.updatedAt, version: room.version,
    };
  }

  function full(room, after = 0) {
    const { state, events } = room.envelope;
    return { ...meta(room), state, events: events.filter((ev) => ev.n > after) };
  }

  return {
    boot,
    publish,
    get: (id) => rooms.get(id),
    remove,
    list: () => [...rooms.values()],
    setStreamOpen,
    dueAfter,
    cursor: () => counter,
    onChange(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    sweep,
    meta,
    full,
  };
}

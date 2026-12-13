// Validates a published room envelope; state and events stay opaque to the relay.
const GAME = /^[a-z0-9-]{1,32}$/;
const GAME_ID = /^[0-9A-Za-z_-]{1,64}$/;
const ROOM_ID = /^[0-9a-f]{32}$/;

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const isSeatRef = (v) => v === 0 || v === 1 || v === null;
const isSeat = (s) => isPlain(s) && typeof s.name === 'string' && s.name.length <= 100;

export function isRoomId(s) {
  return typeof s === 'string' && ROOM_ID.test(s);
}

export function validateEnvelope(body) {
  const bad = { ok: false, error: 'bad envelope' };
  if (!isPlain(body)) return bad;
  if (typeof body.game !== 'string' || !GAME.test(body.game)) return bad;
  if (typeof body.gameId !== 'string' || !GAME_ID.test(body.gameId)) return bad;
  if (!Array.isArray(body.seats) || body.seats.length !== 2 || !body.seats.every(isSeat)) return bad;
  if (!isSeatRef(body.agentSeat) || !isSeatRef(body.turn)) return bad;
  if (!isCount(body.ply) || !isCount(body.rev)) return bad;
  if (typeof body.over !== 'boolean') return bad;
  if (!isPlain(body.state)) return bad;
  if (!Array.isArray(body.events) || !body.events.every(isPlain)) return bad;
  const { game, gameId, seats, agentSeat, turn, ply, over, rev, state, events } = body;
  return { ok: true, envelope: { game, gameId, seats, agentSeat, turn, ply, over, rev, state, events } };
}

// Tests for relay/envelope.mjs validation and relay/rooms.mjs room store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEnvelope, isRoomId } from '../relay/envelope.mjs';
import { createRoomStore, SEEN_KEYS_MAX } from '../relay/rooms.mjs';

const mk = (o = {}) => ({
  game: 'yatzy', gameId: 'k3f9', seats: [{ name: 'Mase' }, { name: 'Juno' }],
  agentSeat: 1, turn: 0, ply: 7, over: false, rev: 12, state: {}, events: [], ...o,
});
const ID = (n) => String(n).padStart(32, '0');

test('validateEnvelope accepts the doc example and rejects each bad field', () => {
  const r = validateEnvelope({ ...mk(), extra: 1 });
  assert.equal(r.ok, true);
  assert.equal('extra' in r.envelope, false);
  assert.deepEqual(r.envelope, mk());
  assert.equal(validateEnvelope(mk({ agentSeat: null, turn: null })).ok, true);
  const bad = [
    null, [], 'x',
    mk({ game: 'Yatzy' }), mk({ game: 5 }), mk({ game: 'a'.repeat(33) }),
    mk({ gameId: '' }), mk({ gameId: 'a b' }), mk({ gameId: 7 }),
    mk({ seats: [{ name: 'a' }] }), mk({ seats: 'ab' }),
    mk({ seats: [{ name: 'a' }, { name: 5 }] }), mk({ seats: [{ name: 'a' }, null] }),
    mk({ seats: [{ name: 'a' }, { name: 'x'.repeat(101) }] }),
    mk({ agentSeat: 2 }), mk({ turn: 'x' }), mk({ ply: -1 }), mk({ rev: 1.5 }),
    mk({ over: 'no' }), mk({ state: [] }), mk({ state: null }),
    mk({ events: {} }), mk({ events: [1] }),
  ];
  for (const b of bad) assert.deepEqual(validateEnvelope(b), { ok: false, error: 'bad envelope' });
  assert.equal(validateEnvelope(mk({ seats: [{ name: 'x'.repeat(100) }, { name: '' }] })).ok, true);
});

test('isRoomId accepts 32 lowercase hex only', () => {
  assert.equal(isRoomId('a'.repeat(32)), true);
  assert.equal(isRoomId('A'.repeat(32)), false);
  assert.equal(isRoomId('a'.repeat(31)), false);
  assert.equal(isRoomId(5), false);
});

test('publish creates then replaces; version counts up', () => {
  const s = createRoomStore();
  assert.match(s.boot, /^[0-9a-f]{32}$/);
  assert.equal(s.cursor(), 0);
  assert.deepEqual(s.publish(ID(1), mk()), { ok: true, version: 1 });
  assert.deepEqual(s.publish(ID(1), mk({ ply: 8 })), { ok: true, version: 2 });
  assert.equal(s.get(ID(1)).envelope.ply, 8);
  assert.equal(s.get(ID(2)), undefined);
  assert.equal(s.list().length, 1);
  assert.equal(s.remove(ID(1)), true);
  assert.equal(s.remove(ID(1)), false);
  assert.equal(s.list().length, 0);
});

test('a 51st room is refused with too many rooms; republishing an existing room still works', () => {
  const s = createRoomStore();
  for (let i = 1; i <= 50; i++) assert.equal(s.publish(ID(i), mk()).ok, true);
  assert.deepEqual(s.publish(ID(51), mk()), { ok: false, error: 'too many rooms' });
  assert.equal(s.get(ID(51)), undefined);
  assert.equal(s.publish(ID(7), mk({ rev: 13 })).ok, true);
});

test('due when agentSeat matches turn, or over; not due with agentSeat null', () => {
  const s = createRoomStore();
  s.publish(ID(1), mk({ agentSeat: 1, turn: 1 }));
  assert.equal(s.get(ID(1)).due, true);
  s.publish(ID(1), mk({ agentSeat: 1, turn: 0, rev: 13 }));
  assert.equal(s.get(ID(1)).due, false);
  s.publish(ID(1), mk({ agentSeat: 1, turn: null, over: true, rev: 14 }));
  assert.equal(s.get(ID(1)).due, true);
  s.publish(ID(2), mk({ agentSeat: null, turn: 0 }));
  assert.equal(s.get(ID(2)).due, false);
  s.publish(ID(2), mk({ agentSeat: null, turn: null, over: true }));
  assert.equal(s.get(ID(2)).due, false);
  assert.equal(s.get(ID(2)).dueSeq, 0);
});

test('a new rev stamps a new dueSeq; the same rev republished does not', () => {
  const s = createRoomStore();
  s.publish(ID(1), mk({ turn: 1, rev: 1 }));
  const first = s.get(ID(1)).dueSeq;
  assert.equal(first, 1);
  s.publish(ID(1), mk({ turn: 1, rev: 1, ply: 9 }));
  assert.equal(s.get(ID(1)).dueSeq, first);
  s.publish(ID(1), mk({ turn: 1, rev: 2 }));
  assert.equal(s.get(ID(1)).dueSeq, 2);
  assert.equal(s.cursor(), 2);
});

test('undo then replay: rev 5 due, rev 6 not due, rev 7 due → two stamps, never a repeat key', () => {
  const s = createRoomStore();
  s.publish(ID(1), mk({ turn: 1, rev: 5 }));
  assert.equal(s.get(ID(1)).dueSeq, 1);
  s.publish(ID(1), mk({ turn: 0, rev: 6 }));
  assert.equal(s.get(ID(1)).due, false);
  assert.equal(s.get(ID(1)).dueSeq, 1);
  s.publish(ID(1), mk({ turn: 1, rev: 7 }));
  assert.equal(s.get(ID(1)).dueSeq, 2);
  assert.equal(s.cursor(), 2);
  s.publish(ID(1), mk({ turn: 1, rev: 5 }));
  assert.equal(s.get(ID(1)).dueSeq, 2);
});

test('over stamps once under gameId:over however often it is republished', () => {
  const s = createRoomStore();
  s.publish(ID(1), mk({ turn: null, over: true, rev: 20 }));
  assert.equal(s.get(ID(1)).dueSeq, 1);
  s.publish(ID(1), mk({ turn: null, over: true, rev: 21 }));
  s.publish(ID(1), mk({ turn: null, over: true, rev: 21 }));
  assert.equal(s.get(ID(1)).dueSeq, 1);
  assert.equal(s.cursor(), 1);
});

test('a new gameId clears seen keys, so rev 0 of the new game stamps', () => {
  const s = createRoomStore();
  s.publish(ID(1), mk({ turn: 1, rev: 0 }));
  assert.equal(s.get(ID(1)).dueSeq, 1);
  s.publish(ID(1), mk({ gameId: 'other', turn: 1, rev: 0 }));
  assert.equal(s.get(ID(1)).dueSeq, 2);
  s.publish(ID(1), mk({ gameId: 'other', turn: 1, rev: 0 }));
  assert.equal(s.get(ID(1)).dueSeq, 2);
});

test('seen due keys stay bounded: the oldest is dropped past SEEN_KEYS_MAX', () => {
  const s = createRoomStore();
  for (let rev = 0; rev < SEEN_KEYS_MAX + 10; rev++) s.publish(ID(1), mk({ turn: 1, rev }));
  const room = s.get(ID(1));
  assert.equal(room.seenDueKeys.size, SEEN_KEYS_MAX);
  assert.equal(room.dueSeq, SEEN_KEYS_MAX + 10);
  assert.equal(room.seenDueKeys.has(`${room.envelope.gameId}:${SEEN_KEYS_MAX + 9}`), true);
  // The current key is still known, so republishing it does not re-stamp.
  s.publish(ID(1), mk({ turn: 1, rev: SEEN_KEYS_MAX + 9 }));
  assert.equal(s.get(ID(1)).dueSeq, SEEN_KEYS_MAX + 10);
});

test('dueAfter returns only due rooms above after, ascending; cursor is the highest issued', () => {
  const s = createRoomStore();
  s.publish(ID(1), mk({ turn: 1 }));
  s.publish(ID(2), mk({ turn: 1 }));
  s.publish(ID(3), mk({ turn: 0 }));
  s.publish(ID(1), mk({ turn: 1, rev: 13 }));
  assert.equal(s.cursor(), 3);
  assert.deepEqual(s.dueAfter(0).map((r) => r.id), [ID(2), ID(1)]);
  assert.deepEqual(s.dueAfter(2).map((r) => r.id), [ID(1)]);
  assert.deepEqual(s.dueAfter(3), []);
});

test('a room that stops being due is not in dueAfter even if its dueSeq is above after', () => {
  const s = createRoomStore();
  s.publish(ID(1), mk({ turn: 1 }));
  s.publish(ID(1), mk({ turn: 0, rev: 13 }));
  assert.equal(s.get(ID(1)).dueSeq, 1);
  assert.deepEqual(s.dueAfter(0), []);
});

test('onChange fires on publish, remove and sweep', () => {
  let t = 1000;
  const s = createRoomStore({ now: () => t, idleMs: 100 });
  let n = 0;
  const off = s.onChange(() => { n++; });
  s.publish(ID(1), mk());
  assert.equal(n, 1);
  s.remove(ID(9));
  assert.equal(n, 1);
  s.remove(ID(1));
  assert.equal(n, 2);
  s.publish(ID(1), mk());
  s.sweep();
  assert.equal(n, 3);
  t += 101;
  s.sweep();
  assert.equal(n, 4);
  assert.equal(s.list().length, 0);
  s.sweep();
  assert.equal(n, 4);
  off();
  s.publish(ID(1), mk());
  assert.equal(n, 4);
});

test('sweep drops a room idle past idleMs, keeps one with pageOnline true', () => {
  let t = 0;
  const s = createRoomStore({ now: () => t, idleMs: 100 });
  s.publish(ID(1), mk());
  s.publish(ID(2), mk());
  s.publish(ID(3), mk());
  s.setStreamOpen(ID(2), true);
  s.setStreamOpen(ID(99), true);
  assert.equal(s.get(ID(2)).pageOnline, true);
  t = 100;
  s.sweep();
  assert.equal(s.list().length, 3);
  t = 101;
  s.setStreamOpen(ID(3), false);
  s.sweep();
  assert.deepEqual(s.list().map((r) => r.id).sort(), [ID(2), ID(3)]);
  t = 500;
  s.sweep();
  assert.deepEqual(s.list().map((r) => r.id), [ID(2)]);
  s.setStreamOpen(ID(2), false);
  t = 700;
  s.sweep();
  assert.equal(s.list().length, 0);
});

test('full(room, after) filters events by n > after; meta omits state and events', () => {
  const s = createRoomStore({ now: () => 42 });
  const events = [{ n: 1 }, { n: 2 }, { n: 3 }];
  s.publish(ID(1), mk({ turn: 1, state: { a: 1 }, events }));
  const room = s.get(ID(1));
  const m = s.meta(room);
  assert.deepEqual(m, {
    id: ID(1), game: 'yatzy', gameId: 'k3f9', seats: mk().seats, agentSeat: 1, turn: 1,
    ply: 7, over: false, rev: 12, pageOnline: false, due: true, dueSeq: 1, updatedAt: 42, version: 1,
  });
  assert.equal('state' in m, false);
  assert.equal('events' in m, false);
  assert.deepEqual(s.full(room, 1).events, [{ n: 2 }, { n: 3 }]);
  assert.deepEqual(s.full(room).events, events);
  assert.deepEqual(s.full(room).state, { a: 1 });
  assert.equal(s.full(room).dueSeq, 1);
});

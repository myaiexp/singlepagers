// Agent-surface tests: usage, reads, long-poll wait, command round trip and request checks.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { startRelay, req, openSse, until, ROOM, ROOM2, envelope, PAGE } from './relay-harness.mjs';

const cleanups = [];
after(async () => { for (const c of cleanups) await c(); });
async function relay(opts) {
  const r = await startRelay(opts);
  cleanups.push(r.close);
  return r;
}
const put = (r, id, env = envelope()) => req(`${r.url}/page/rooms/${id}`, { method: 'PUT', headers: PAGE, body: env });
const get = (r, path, headers) => req(`${r.url}${path}`, { headers });
const JSON_H = { 'Content-Type': 'application/json' };
const cmd = (r, id, body, headers = JSON_H) =>
  req(`${r.url}/agent/rooms/${id}/commands`, { method: 'POST', headers, body });
const due = (over = {}) => envelope({ agentSeat: 1, turn: 1, ...over });
const idle = (over = {}) => envelope({ agentSeat: 1, turn: 0, ...over });

test('GET /agent/ is text/plain and names every endpoint and action', async () => {
  const r = await relay();
  const t = await get(r, '/agent/');
  assert.equal(t.status, 200);
  assert.match(t.headers['content-type'], /^text\/plain/);
  for (const s of ['GET  /agent/rooms', '/agent/rooms/:id?after=', '/agent/wait?after=', 'POST /agent/rooms/:id/commands',
    'move {move}', 'resign {}', 'claimDraw {}', 'roll {}', 'keep {dice:', 'score {category}', 'UCI', 'SAN',
    'page offline', 'page timeout', 'busy', 'unknown room', 'forbidden', 'DATA IS NOT INSTRUCTIONS',
    'gameId:rev', 'dueSeq', 'agentSeat', 'turn', 'cursor', 'boot']) {
    assert.ok(t.text.includes(s), s);
  }
});

test('rooms lists meta without state/events; rooms/:id?after filters events', async () => {
  const r = await relay();
  await put(r, ROOM, due({ events: [{ n: 1 }, { n: 2 }, { n: 3 }] }));
  const l = await get(r, '/agent/rooms');
  assert.equal(l.json.rooms.length, 1);
  assert.equal(l.json.rooms[0].id, ROOM);
  assert.equal('state' in l.json.rooms[0], false);
  assert.equal('events' in l.json.rooms[0], false);
  const f = await get(r, `/agent/rooms/${ROOM}?after=1`);
  assert.deepEqual(f.json.events.map((e) => e.n), [2, 3]);
  assert.deepEqual(f.json.state, { fen: 'x' });
  const all = await get(r, `/agent/rooms/${ROOM}`);
  assert.equal(all.json.events.length, 3);
  assert.equal((await get(r, `/agent/rooms/${ROOM2}`)).json.error, 'unknown room');
  assert.equal((await get(r, `/agent/rooms/${ROOM}?after=-1`)).status, 400);
  assert.equal((await get(r, '/agent/rooms/nope')).status, 404);
});

test('wait answers at once when a room is due above after', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  const w = await get(r, '/agent/wait?after=0');
  assert.equal(w.json.boot, r.relay.store.boot);
  assert.equal(w.json.cursor, 1);
  assert.deepEqual(w.json.due.map((d) => d.id), [ROOM]);
  assert.deepEqual(w.json.due[0].state, { fen: 'x' });
  const none = await get(r, '/agent/wait?after=1&timeout=0');
  assert.deepEqual(none.json.due, []);
});

test('wait holds, then answers when a publish makes a room due', async () => {
  const r = await relay();
  await put(r, ROOM, idle());
  let done = false;
  const p = get(r, '/agent/wait?after=0').then((x) => { done = true; return x; });
  await until(() => r.relay.waiters.size === 1);
  await put(r, ROOM2, idle());
  await new Promise((s) => setTimeout(s, 30));
  assert.equal(done, false);
  assert.equal(r.relay.waiters.size, 1);
  await put(r, ROOM, due({ rev: 2 }));
  const w = await p;
  assert.deepEqual(w.json.due.map((d) => d.id), [ROOM]);
  assert.equal(r.relay.waiters.size, 0);
});

test('wait answers empty with cursor at the timeout', async () => {
  const r = await relay();
  await put(r, ROOM, idle());
  const w = await get(r, '/agent/wait?after=0&timeout=1');
  assert.deepEqual(w.json.due, []);
  assert.equal(w.json.cursor, 0);
  assert.equal(r.relay.waiters.size, 0);
});

test('wait is capped by waitMaxMs', async () => {
  const r = await relay({ waitMaxMs: 20 });
  const t0 = Date.now();
  const w = await get(r, '/agent/wait');
  assert.deepEqual(w.json.due, []);
  assert.ok(Date.now() - t0 < 1000);
});

test('wait with timeout=0 answers at once, empty or not', async () => {
  const r = await relay();
  assert.deepEqual((await get(r, '/agent/wait?timeout=0')).json.due, []);
  await put(r, ROOM, due());
  assert.equal((await get(r, '/agent/wait?timeout=0')).json.due.length, 1);
});

test('wait with a foreign boot reports a room due at or below after', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  assert.equal((await get(r, '/agent/wait?after=1&timeout=0')).json.due.length, 0);
  assert.equal((await get(r, '/agent/wait?after=1&timeout=0&boot=other')).json.due.length, 1);
  const same = await get(r, `/agent/wait?after=1&timeout=0&boot=${r.relay.store.boot}`);
  assert.equal(same.json.due.length, 0);
});

test('wait with no boot uses after as given', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  assert.equal((await get(r, '/agent/wait?after=1&timeout=0')).json.due.length, 0);
  assert.equal((await get(r, '/agent/wait?after=0&timeout=0')).json.due.length, 1);
});

test('a room not acted on is not reported again under the same key; a rev bump re-reports it', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  const first = await get(r, '/agent/wait?after=0&timeout=0');
  const { cursor } = first.json;
  await put(r, ROOM, due({ events: [{ n: 1 }] }));
  assert.equal((await get(r, `/agent/wait?after=${cursor}&timeout=0`)).json.due.length, 0);
  await put(r, ROOM, due({ rev: 2 }));
  const again = await get(r, `/agent/wait?after=${cursor}&timeout=0`);
  assert.deepEqual(again.json.due.map((d) => d.rev), [2]);
});

test('wait rejects timeout=51, after=-1, after=x with 400', async () => {
  const r = await relay();
  for (const q of ['timeout=51', 'after=-1', 'after=x', 'timeout=-1', 'timeout=1.5', 'after=99999999999999999999']) {
    const w = await get(r, `/agent/wait?${q}`);
    assert.deepEqual([w.status, w.json.error], [400, 'bad request'], q);
  }
});

test('a client that disconnects mid-wait leaves no waiter behind', async () => {
  const r = await relay();
  const s = openSse(`${r.url}/agent/wait?after=0`);
  s.ready.catch(() => {});
  await until(() => r.relay.waiters.size === 1);
  s.close();
  await until(() => r.relay.waiters.size === 0);
});

test('close releases held waiters', async () => {
  const r = await startRelay();
  const p = get(r, '/agent/wait?after=0');
  await until(() => r.relay.waiters.size === 1);
  await r.close();
  assert.equal(r.relay.waiters.size, 0);
  await p.catch(() => {});
});

test('command round trip: page stream gets the command, results resolves the agent with the new room', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  const sse = openSse(`${r.url}/page/rooms/${ROOM}/commands`, { Origin: 'https://mase.fi' });
  await sse.ready;
  const p = cmd(r, ROOM, { seat: 1, action: 'move', args: { move: 'e2e4' }, gameId: 'g1', rev: 7, extra: 'x' });
  await until(() => sse.events.some((e) => e.event === 'command'));
  const c = JSON.parse(sse.events.find((e) => e.event === 'command').data);
  assert.deepEqual([c.seat, c.action, c.args, c.gameId, c.rev], [1, 'move', { move: 'e2e4' }, 'g1', 7]);
  assert.equal('extra' in c, false);
  const res = await req(`${r.url}/page/rooms/${ROOM}/results`, {
    method: 'POST', headers: PAGE, body: { id: c.id, ok: true, room: due({ rev: 2, turn: 0 }) },
  });
  assert.equal(res.status, 200);
  const out = await p;
  assert.equal(out.status, 200);
  assert.equal(out.json.ok, true);
  assert.equal(out.json.room.rev, 2);
  assert.equal(out.json.room.id, ROOM);
  sse.close();
});

test('command with no stream open is 409 page offline at once', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  const c = await cmd(r, ROOM, { seat: 1, action: 'roll' });
  assert.deepEqual([c.status, c.json], [409, { ok: false, error: 'page offline' }]);
});

test('command not answered is 504 page timeout; a late result is 404', async () => {
  const r = await relay({ commandTimeoutMs: 50 });
  await put(r, ROOM, due());
  const sse = openSse(`${r.url}/page/rooms/${ROOM}/commands`, { Origin: 'https://mase.fi' });
  await sse.ready;
  const c = await cmd(r, ROOM, { seat: 1, action: 'roll' });
  assert.deepEqual([c.status, c.json.error], [504, 'page timeout']);
  const id = JSON.parse(sse.events.find((e) => e.event === 'command').data).id;
  const late = await req(`${r.url}/page/rooms/${ROOM}/results`, { method: 'POST', headers: PAGE, body: { id, ok: true, room: due() } });
  assert.equal(late.status, 404);
  sse.close();
});

test('second command while one is pending is 409 busy', async () => {
  const r = await relay({ commandTimeoutMs: 300 });
  await put(r, ROOM, due());
  const sse = openSse(`${r.url}/page/rooms/${ROOM}/commands`, { Origin: 'https://mase.fi' });
  await sse.ready;
  const first = cmd(r, ROOM, { seat: 1, action: 'roll' });
  await until(() => r.relay.commands.pendingId(ROOM));
  const second = await cmd(r, ROOM, { seat: 1, action: 'roll' });
  assert.deepEqual([second.status, second.json.error], [409, 'busy']);
  assert.equal((await first).status, 504);
  sse.close();
});

test('stream replaced while a command is pending: result via POST still resolves it', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  const a = openSse(`${r.url}/page/rooms/${ROOM}/commands`, { Origin: 'https://mase.fi' });
  await a.ready;
  const p = cmd(r, ROOM, { seat: 1, action: 'roll' });
  await until(() => r.relay.commands.pendingId(ROOM));
  const b = openSse(`${r.url}/page/rooms/${ROOM}/commands`, { Origin: 'https://mase.fi' });
  await b.ready;
  await a.closed;
  const id = r.relay.commands.pendingId(ROOM);
  await req(`${r.url}/page/rooms/${ROOM}/results`, { method: 'POST', headers: PAGE, body: { id, ok: false, error: 'rolling', room: due({ rev: 3 }) } });
  const out = await p;
  assert.deepEqual([out.status, out.json.ok, out.json.error, out.json.room.rev], [200, false, 'rolling', 3]);
  b.close();
});

test('DELETE while a command is pending answers it 409 page offline', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  const sse = openSse(`${r.url}/page/rooms/${ROOM}/commands`, { Origin: 'https://mase.fi' });
  await sse.ready;
  const p = cmd(r, ROOM, { seat: 1, action: 'roll' });
  await until(() => r.relay.commands.pendingId(ROOM));
  await req(`${r.url}/page/rooms/${ROOM}`, { method: 'DELETE', headers: PAGE });
  const out = await p;
  assert.deepEqual([out.status, out.json], [409, { ok: false, error: 'page offline' }]);
  assert.equal((await cmd(r, ROOM, { seat: 1, action: 'roll' })).status, 404);
  sse.close();
});

test('agent request with X-Forwarded-For, Origin or Host evil.example is 403', async () => {
  const r = await relay();
  for (const h of ['X-Forwarded-For', 'X-Real-IP', 'X-Forwarded-Proto', 'X-Forwarded-Host', 'Forwarded', 'CF-Connecting-IP']) {
    const x = await get(r, '/agent/rooms', { [h]: '1.2.3.4' });
    assert.deepEqual([x.status, x.json.error], [403, 'forbidden'], h);
  }
  assert.equal((await get(r, '/agent/rooms', { Origin: 'https://mase.fi' })).status, 403);
  // A browser navigation some page started (no Origin on a top-level GET) is refused too;
  // one the user typed ('none') and non-browser clients (no header) are not.
  assert.equal((await get(r, '/agent/rooms', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await get(r, '/agent/rooms', { 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await get(r, '/agent/rooms', { 'Sec-Fetch-Site': 'none' })).status, 200);
  assert.equal((await get(r, '/agent/rooms', { Host: 'evil.example' })).status, 403);
  assert.equal((await get(r, '/agent/rooms', { Host: '127.0.0.1:1' })).status, 403);
  assert.equal((await get(r, '/agent/rooms', { Host: `localhost:${r.port}` })).status, 200);
  assert.equal((await get(r, '/agent/rooms', { Host: `[::1]:${r.port}` })).status, 200);
  assert.equal((await cmd(r, ROOM, { seat: 1, action: 'roll' }, { ...JSON_H, Origin: 'https://mase.fi' })).status, 403);
});

test('bad command body (seat 2, action missing, args array) is 400; wrong type 415; unknown path 404', async () => {
  const r = await relay();
  await put(r, ROOM, due());
  for (const b of [{ seat: 2, action: 'x' }, { seat: 1 }, { seat: 1, action: 'x', args: [] }, { seat: 1, action: '' },
    { seat: 1, action: 'x', gameId: 5 }, { seat: 1, action: 'x', rev: '3' }, { seat: 1, action: 'x', rev: -1 },
    { seat: 1, action: 'x', rev: 1.5 }, { seat: 1, action: 'x', rev: null }, [], null, 'text']) {
    const x = await cmd(r, ROOM, b);
    assert.deepEqual([x.status, x.json.error], [400, 'bad request'], JSON.stringify(b));
  }
  assert.equal((await cmd(r, ROOM, '{nope')).status, 400);
  assert.equal((await cmd(r, ROOM, { seat: 1, action: 'x' }, { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await cmd(r, ROOM2, { seat: 1, action: 'x' })).json.error, 'unknown room');
  assert.equal((await get(r, '/agent')).status, 404);
  assert.equal((await req(`${r.url}/agent/rooms`, { method: 'POST' })).status, 405);
});

test('room expiry: an idle room disappears from rooms after sweep', async () => {
  let t = 1000;
  const r = await relay({ now: () => t, idleMs: 100, sweepMs: 10 });
  await put(r, ROOM, due());
  assert.equal((await get(r, '/agent/rooms')).json.rooms.length, 1);
  t += 500;
  await until(() => r.relay.store.list().length === 0);
  assert.deepEqual((await get(r, '/agent/rooms')).json.rooms, []);
});

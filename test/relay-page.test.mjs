// Page-surface tests: publish, stream, results, delete, request checks and routing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { startRelay, req, openSse, until, ROOM, ROOM2, envelope, PAGE } from './relay-harness.mjs';

const cleanups = [];
after(async () => { for (const c of cleanups) await c(); });
async function relay(opts) {
  const r = await startRelay(opts);
  cleanups.push(r.close);
  return r;
}
const put = (r, id, env = envelope(), headers = PAGE) =>
  req(`${r.url}/page/rooms/${id}`, { method: 'PUT', headers, body: env });

test('PUT publishes and replaces; version increments', async () => {
  const r = await relay();
  const a = await put(r, ROOM);
  assert.deepEqual(a.json, { ok: true, version: 1 });
  const b = await put(r, ROOM, envelope({ rev: 2 }));
  assert.equal(b.json.version, 2);
  assert.equal(r.relay.store.get(ROOM).envelope.rev, 2);
});

test('PUT beyond maxRooms is 429', async () => {
  const r = await relay({ maxRooms: 1 });
  await put(r, ROOM);
  const x = await put(r, ROOM2);
  assert.equal(x.status, 429);
  assert.equal(x.json.error, 'too many rooms');
});

test('PUT without Origin, or with a sibling subdomain Origin, is 403', async () => {
  const r = await relay();
  const noOrigin = await put(r, ROOM, envelope(), { 'Content-Type': 'application/json' });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json.error, 'forbidden');
  const sib = await put(r, ROOM, envelope(), { ...PAGE, Origin: 'https://evil.mase.fi' });
  assert.equal(sib.status, 403);
  assert.equal(r.relay.store.get(ROOM), undefined);
});

test('PUT with text/plain is 415; malformed JSON is 400; bad envelope is 400', async () => {
  const r = await relay();
  const url = `${r.url}/page/rooms/${ROOM}`;
  const t = await req(url, { method: 'PUT', headers: { ...PAGE, 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(t.status, 415);
  const m = await req(url, { method: 'PUT', headers: PAGE, body: '{nope' });
  assert.deepEqual([m.status, m.json.error], [400, 'bad request']);
  const e = await req(url, { method: 'PUT', headers: PAGE, body: { game: 'chess' } });
  assert.deepEqual([e.status, e.json.error], [400, 'bad envelope']);
});

test('body over the cap is 413, by Content-Length and by streamed size', async () => {
  const r = await relay({ bodyCap: 1024 });
  const url = `${r.url}/page/rooms/${ROOM}`;
  const big = JSON.stringify(envelope({ state: { pad: 'x'.repeat(2000) } }));
  const a = await req(url, { method: 'PUT', headers: PAGE, body: big });
  assert.deepEqual([a.status, a.json.error], [413, 'body too large']);
  const b = await req(url, { method: 'PUT', headers: PAGE, body: ['{"pad":"', 'x'.repeat(600), 'x'.repeat(600), '"}'] });
  assert.deepEqual([b.status, b.json.error], [413, 'body too large']);
});

test('stream on an unknown room is 404; stream with a foreign Origin is 403', async () => {
  const r = await relay();
  const s = await req(`${r.url}/page/rooms/${ROOM}/commands`);
  assert.deepEqual([s.status, s.json.error], [404, 'unknown room']);
  await put(r, ROOM);
  const f = await req(`${r.url}/page/rooms/${ROOM}/commands`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(f.status, 403);
});

test('stream sets pageOnline; closing it clears pageOnline', async () => {
  const r = await relay();
  await put(r, ROOM);
  const s = openSse(`${r.url}/page/rooms/${ROOM}/commands`);
  await s.ready;
  assert.equal(s.status, 200);
  assert.equal(s.headers['content-type'], 'text/event-stream');
  assert.equal(s.headers['cache-control'], 'no-store');
  assert.equal(s.headers['x-accel-buffering'], 'no');
  await until(() => r.relay.store.get(ROOM).pageOnline);
  s.close();
  await s.closed;
  await until(() => !r.relay.store.get(ROOM).pageOnline);
});

test('a second stream sends replaced to the first and ends it', async () => {
  const r = await relay();
  await put(r, ROOM);
  const a = openSse(`${r.url}/page/rooms/${ROOM}/commands`);
  await a.ready;
  await until(() => r.relay.store.get(ROOM).pageOnline);
  const b = openSse(`${r.url}/page/rooms/${ROOM}/commands`);
  await b.ready;
  await a.closed;
  assert.deepEqual(a.events, [{ event: 'replaced', data: '{}' }]);
  assert.equal(r.relay.store.get(ROOM).pageOnline, true);
  assert.equal(r.relay.streams.send(ROOM, 'command', { id: 'x' }), true);
  await until(() => b.events.length === 1);
  assert.equal(b.events[0].event, 'command');
  assert.equal(r.relay.streams.send(ROOM2, 'command', {}), false);
  b.close();
});

test('keepalive comments arrive every keepaliveMs', async () => {
  const r = await relay({ keepaliveMs: 30 });
  await put(r, ROOM);
  const s = openSse(`${r.url}/page/rooms/${ROOM}/commands`);
  await s.ready;
  await until(() => s.comments >= 2);
  s.close();
});

test('results: unknown id is 404; invalid room is 400 and keeps the command pending; valid resolves', async () => {
  const r = await relay();
  await put(r, ROOM);
  const url = `${r.url}/page/rooms/${ROOM}/results`;
  const none = await req(url, { method: 'POST', headers: PAGE, body: { id: 'zz', ok: true, room: envelope() } });
  assert.deepEqual([none.status, none.json.error], [404, 'unknown command']);
  const arr = await req(url, { method: 'POST', headers: PAGE, body: '[]' });
  assert.equal(arr.status, 404);

  const s = openSse(`${r.url}/page/rooms/${ROOM}/commands`);
  await s.ready;
  await until(() => r.relay.store.get(ROOM).pageOnline);
  const sent = r.relay.commands.send(ROOM, { seat: 1, action: 'resign', args: {} },
    (ev) => r.relay.streams.send(ROOM, 'command', ev));
  await until(() => s.events.length === 1);
  const { id } = JSON.parse(s.events[0].data);
  const bad = await req(url, { method: 'POST', headers: PAGE, body: { id, ok: true, room: {} } });
  assert.deepEqual([bad.status, bad.json.error], [400, 'bad envelope']);
  assert.equal(r.relay.commands.pendingId(ROOM), id);
  const good = await req(url, { method: 'POST', headers: PAGE, body: { id, ok: false, error: 'illegal move', room: envelope({ rev: 5 }) } });
  assert.deepEqual(good.json, { ok: true });
  assert.deepEqual(await sent, { status: 200, body: { ok: false, error: 'illegal move' } });
  assert.equal(r.relay.store.get(ROOM).envelope.rev, 5);
  s.close();
});

test('results publish honours the room cap', async () => {
  const r = await relay({ maxRooms: 1 });
  await put(r, ROOM);
  const sent = r.relay.commands.send(ROOM, { seat: 1, action: 'x' }, () => true);
  const id = r.relay.commands.pendingId(ROOM);
  r.relay.store.remove(ROOM);
  await put(r, ROOM2);
  const x = await req(`${r.url}/page/rooms/${ROOM}/results`, { method: 'POST', headers: PAGE, body: { id, ok: true, room: envelope() } });
  assert.equal(x.status, 429);
  r.relay.commands.failRoom(ROOM, 409, 'page offline');
  await sent;
});

test('DELETE removes the room and ends its stream; pending command answers page offline', async () => {
  const r = await relay();
  await put(r, ROOM);
  const s = openSse(`${r.url}/page/rooms/${ROOM}/commands`);
  await s.ready;
  await until(() => r.relay.store.get(ROOM).pageOnline);
  const sent = r.relay.commands.send(ROOM, { seat: 1, action: 'x' }, () => true);
  const nope = await req(`${r.url}/page/rooms/${ROOM}`, { method: 'DELETE', headers: { Origin: 'https://evil.example' } });
  assert.equal(nope.status, 403);
  const d = await req(`${r.url}/page/rooms/${ROOM}`, { method: 'DELETE', headers: { Origin: 'https://mase.fi' } });
  assert.deepEqual(d.json, { ok: true });
  await s.closed;
  assert.deepEqual(s.events, []);
  assert.deepEqual((await sent).body, { ok: false, error: 'page offline' });
  assert.equal(r.relay.store.get(ROOM), undefined);
  const again = await req(`${r.url}/page/rooms/${ROOM}`, { method: 'DELETE', headers: { Origin: 'https://mase.fi' } });
  assert.equal(again.status, 404);
});

test('raw-path routing: /page/rooms/%2e%2e/x is 404', async () => {
  const r = await relay();
  for (const p of ['/page/rooms/%2e%2e/x', '/page/rooms/short', '/page/rooms/' + ROOM + '/extra']) {
    const x = await req(r.url + p, { headers: { Origin: 'https://mase.fi' } });
    assert.equal(x.status, 404, p);
  }
});

// A URL string would be normalised by the client before sending; an options
// object sends the dot segments as-is, which is what nginx or curl --path-as-is can do.
test('raw-path routing: a literal /page/../agent/rooms path is 404, never the agent route', async () => {
  const r = await relay();
  const status = await new Promise((resolve, reject) => {
    const x = httpRequest({ host: '127.0.0.1', port: r.port, path: '/page/../agent/rooms', agent: false,
      headers: { Host: `127.0.0.1:${r.port}` } }, (res) => { res.resume(); resolve(res.statusCode); });
    x.on('error', reject);
    x.end();
  });
  assert.equal(status, 404);
});

test('unknown path 404, wrong method 405, query string ignored for routing', async () => {
  const r = await relay();
  assert.equal((await req(`${r.url}/nope`)).status, 404);
  const m = await req(`${r.url}/page/rooms/${ROOM}/results`, { method: 'GET' });
  assert.equal(m.status, 405);
  const q = await req(`${r.url}/page/rooms/${ROOM}/commands?x=1`);
  assert.equal(q.status, 404);
});

test('a handler that throws answers 500 and the relay keeps serving', async () => {
  const r = await relay();
  const orig = console.error;
  console.error = () => {};
  r.relay.store.publish = () => { throw new Error('boom'); };
  const x = await put(r, ROOM);
  console.error = orig;
  assert.equal(x.status, 500);
  assert.equal((await req(`${r.url}/nope`)).status, 404);
});

test('createRelay requires an origin; close works on a relay that never listened', async () => {
  const { createRelay } = await import('../relay/app.mjs');
  assert.throws(() => createRelay({}), /origin/);
  const r = createRelay({ origin: 'https://mase.fi' });
  await r.close();
});

test('close ends open streams; a client aborting mid-body is survived', async () => {
  const { request } = await import('node:http');
  const r = await startRelay();
  await put(r, ROOM);
  const s = openSse(`${r.url}/page/rooms/${ROOM}/commands`);
  await s.ready;
  await new Promise((resolve) => {
    const c = request(`${r.url}/page/rooms/${ROOM}`, { method: 'PUT', headers: { ...PAGE, 'Content-Length': 100 } });
    c.on('error', resolve);
    c.write('{"a":');
    setTimeout(() => c.destroy(), 20);
  });
  assert.equal((await req(`${r.url}/nope`)).status, 404);
  await r.close();
  await s.closed;
});

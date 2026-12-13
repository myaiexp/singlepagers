// Chess page against a real relay: human moves through the page, the agent commands through /agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRelay, req, until } from './relay-harness.mjs';
import { bridgePage } from './page-bridge.mjs';
import { loadChess } from './chess-fixtures.mjs';

const JSON_H = { 'Content-Type': 'application/json' };

async function boot(t, seat = '1') {
  const relay = await startRelay();
  let bridge;
  const page = loadChess({ patch(s) { bridge = bridgePage(s, { relayUrl: relay.url }); } });
  t.after(async () => {
    page.run("linkChoose('off')");
    await new Promise((r) => setTimeout(r, 30));
    bridge.closeAll();
    await relay.close();
  });
  page.run(`linkChoose(${JSON.stringify(seat)})`);
  await until(() => page.run('link.status') === 'linked');
  const id = page.run('link.roomId');
  const command = (body) => req(`${relay.url}/agent/rooms/${id}/commands`, { method: 'POST', headers: JSON_H, body });
  const get = (path) => req(`${relay.url}${path}`);
  return { relay, page, id, command, get };
}

test('agent plays black: the room becomes due after the human move, the agent move lands on the board', async (t) => {
  const { page, id, command, get } = await boot(t);
  const gameId = page.run('app.gameId');
  page.play('e2e4');
  await until(() => page.run('link.lastSent').includes('"turn":1'));
  const w = await get('/agent/wait?after=0&timeout=5');
  assert.deepEqual(w.json.due.map((d) => d.id), [id]);
  const out = await command({ seat: 1, action: 'move', args: { move: 'e5' }, gameId });
  assert.equal(out.status, 200);
  assert.equal(out.json.ok, true);
  assert.deepEqual(out.json.room.state.moves, ['e4', 'e5']);
  assert.deepEqual(JSON.parse(page.run('JSON.stringify(game.moves)')), ['e2e4', 'e7e5']);
});

test('agent command on the human turn is refused with not your turn through the relay', async (t) => {
  const { command, page } = await boot(t);
  const out = await command({ seat: 1, action: 'move', args: { move: 'e5' } });
  assert.equal(out.status, 200);
  assert.deepEqual(out.json.ok, false);
  assert.equal(out.json.error, 'not your turn');
  assert.equal(page.run('game.moves.length'), 0);
});

test('agent resign ends the game; the room is due once under gameId:over', async (t) => {
  const { page, id, command, get, relay } = await boot(t);
  page.play('e2e4');
  await until(() => page.run('link.lastSent').includes('"turn":1'));
  const out = await command({ seat: 1, action: 'resign' });
  assert.equal(out.json.ok, true);
  assert.equal(out.json.room.over, true);
  const room = (await get(`/agent/rooms/${id}`)).json;
  assert.equal(room.over, true);
  const seq = room.dueSeq;
  const before = relay.relay.store.cursor();
  // Republishing the finished game does not stamp the room due again.
  page.run('linkNudge()');
  await until(() => page.run('link.inFlight') === false && page.run('link.lastSent').includes('"rev":' + page.run('app.rev')));
  assert.equal((await get(`/agent/rooms/${id}`)).json.dueSeq, seq);
  assert.equal(relay.relay.store.cursor(), before);
  const w = await get(`/agent/wait?after=${seq}&timeout=0`);
  assert.deepEqual(w.json.due, []);
});

test('switching Off deletes the room and the next agent command is 404 unknown room', async (t) => {
  const { page, id, command, get } = await boot(t);
  page.run("linkChoose('off')");
  for (let i = 0; i < 200 && (await get(`/agent/rooms/${id}`)).status !== 404; i++) await new Promise((r) => setTimeout(r, 10));
  const out = await command({ seat: 1, action: 'resign' });
  assert.equal(out.status, 404);
  assert.equal(out.json.error, 'unknown room');
});

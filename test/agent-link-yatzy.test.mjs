// Yatzy page against a real relay: the human seat acts through the page, the agent through /agent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, stableElements } from './dom-stub.mjs';
import { startRelay, req, until } from './relay-harness.mjs';
import { bridgePage } from './page-bridge.mjs';
import { YATZY_PATH } from './pages.mjs';

const JSON_H = { 'Content-Type': 'application/json' };

function loadYatzy(relayUrl, seed = {}) {
  let bridge;
  const page = loadPage(YATZY_PATH, {
    seed,
    patch(s) {
      stableElements(s, { recordClasses: true });
      stableElements(s, { method: 'querySelector', recordClasses: true });
      stableElements(s, { method: 'querySelectorAll' });
      bridge = bridgePage(s, { relayUrl });
    },
  });
  if (page.loadError) throw page.loadError;
  return { ...page, bridge };
}

// Turn the link off (clears retry timers), let the DELETE land, then close the bridged streams.
async function stop(page) {
  page.run("linkChoose('off')");
  await new Promise((r) => setTimeout(r, 30));
  page.bridge.closeAll();
}

const settled = (page) => page.run('isRolling') === false;
const linked = (page) => page.run('link.status') === 'linked';

async function boot(t, seat = '1') {
  const relay = await startRelay();
  const page = loadYatzy(relay.url);
  t.after(async () => { await stop(page); await relay.close(); });
  await until(() => settled(page), 3000);
  page.run(`linkChoose(${JSON.stringify(seat)})`);
  await until(() => linked(page));
  const id = page.run('link.roomId');
  const command = (body) => req(`${relay.url}/agent/rooms/${id}/commands`, { method: 'POST', headers: JSON_H, body });
  const get = (path) => req(`${relay.url}${path}`);
  return { relay, page, id, command, get };
}

// The human (seat 0) rolls (a turn starts unrolled), then scores chance, which hands the turn to the agent.
async function humanScores(page) {
  page.run('rollDice()');
  await until(() => settled(page), 3000);
  page.run("scoreCategory('chance')");
  await until(() => page.run('currentSeatNo') === 2);
  await until(() => settled(page), 3000);
}

test('agent plays seat 1 for a full turn: roll, keep, roll, score; events show the human rolls first', async (t) => {
  const { page, id, command, get } = await boot(t);
  await humanScores(page);
  await until(() => page.run('link.lastSent').includes('"turn":1') && !page.run('link.inFlight'));
  const w = await get('/agent/wait?after=0&timeout=5');
  assert.deepEqual(w.json.due.map((d) => d.id), [id]);
  const gameId = w.json.due[0].gameId;
  const run = (action, args) => command({ seat: 1, action, args, gameId });
  assert.equal(w.json.due[0].state.rolled, false, 'the agent starts its turn with nothing rolled');
  let out = await run('score', { category: 'chance' });
  assert.deepEqual([out.json.ok, out.json.error], [false, 'nothing rolled']);
  out = await run('roll');
  assert.equal(out.json.ok, true, JSON.stringify(out.json));
  assert.equal(out.json.room.state.rollsLeft, 2);
  out = await run('keep', { dice: [0, 1] });
  assert.equal(out.json.ok, true, JSON.stringify(out.json));
  out = await run('roll');
  assert.equal(out.json.ok, true, JSON.stringify(out.json));
  assert.equal(out.json.room.state.rolling, false);
  assert.equal(out.json.room.state.rollsLeft, 1);
  out = await run('score', { category: 'chance' });
  assert.equal(out.json.ok, true, JSON.stringify(out.json));
  assert.equal(out.json.room.turn, 0);
  assert.equal(typeof out.json.room.state.seats[1].scores.chance, 'number');
  const events = (await get(`/agent/rooms/${id}`)).json.events;
  const kinds = events.map((e) => `${e.seat}:${e.type}`);
  assert.equal(kinds[0], '0:roll');
  assert.ok(kinds.includes('0:score'));
  assert.ok(kinds.indexOf('1:roll') > kinds.indexOf('0:score'));
  assert.equal(kinds.at(-1), '1:score');
});

test('the agent is woken at its turn start with nothing rolled', async (t) => {
  const { page, id, get } = await boot(t);
  await humanScores(page);
  // No automatic roll for seat 1: the page is idle and the room is due as soon as it has reported.
  assert.equal(page.run('isRolling'), false);
  assert.equal(page.run('hasRolled'), false);
  const w = await get('/agent/wait?after=0&timeout=5');
  assert.deepEqual(w.json.due.map((d) => d.id), [id]);
  const room = w.json.due[0];
  assert.equal(room.state.rolling, false);
  assert.equal(room.state.rolled, false);
  assert.equal(room.state.rollsLeft, 3);
  assert.equal(room.turn, 1);
  assert.ok(!room.events.some((e) => e.type === 'roll' && e.seat === 1));
});

test('a second tab replaces the first: the first shows open in another tab and stops executing', async (t) => {
  const { relay, page, id, command } = await boot(t);
  await humanScores(page);
  await until(() => page.run('link.lastSent').includes('"turn":1') && !page.run('link.inFlight'));
  // A reload of the same browser profile: the stored pref reconnects to the same room.
  const second = loadYatzy(relay.url, { yatzy_link: JSON.stringify({ agentSeat: 1, roomId: id }) });
  try {
    await until(() => page.run('link.status') === 'open in another tab');
    assert.match(page.sandbox.document.getElementById('agentLink').innerHTML, /open in another tab/);
    await until(() => second.run('link.status') === 'linked');
    const before = page.run('JSON.stringify(yatzyAgent.state().kept)');
    const out = await command({ seat: 1, action: 'keep', args: { dice: [0, 1, 2] } });
    // The replaced page stops executing: its game is untouched.
    assert.equal(page.run('JSON.stringify(yatzyAgent.state().kept)'), before);
    // The second tab (a fresh game, seat 0 to move) holds the stream now, so it answers the command.
    assert.equal(out.json.error, 'not your turn', JSON.stringify(out.json));
    assert.equal(out.json.room.gameId, second.run('gameId'));
    assert.notEqual(out.json.room.gameId, page.run('gameId'));
  } finally {
    await stop(second);
  }
});

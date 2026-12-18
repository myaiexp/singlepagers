// Yatzy agent API: state/envelope/run, the event log, gameId/rev, roll settle,
// and the UI guards. Timers are queued so rolls settle on flush().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, stableElements, queueTimers, dispatch } from './dom-stub.mjs';
import { YATZY_PATH } from './pages.mjs';

function load({ dice = [3, 3, 3, 3, 3] } = {}) {
  let timers;
  let flush;
  let elements;
  let i = 0;
  const { sandbox, run, loadError } = loadPage(YATZY_PATH, {
    patch(s) {
      elements = stableElements(s, { recordClasses: true });
      stableElements(s, { method: 'querySelector', recordClasses: true });
      stableElements(s, { method: 'querySelectorAll' });
      ({ timers, flush } = queueTimers(s));
      // Deterministic dice: each Math.random() yields the next face in `dice`.
      s.Math = Object.create(Math);
      s.Math.random = () => (dice[i++ % dice.length] - 1) / 6 + 0.01;
    },
  });
  assert.equal(loadError, undefined, loadError && loadError.stack);
  run('link.agentSeat = 0');
  return { sandbox, run, flush, timers, elements };
}

// Results cross the vm realm boundary; round-trip them so deepEqual compares plain objects.
const cmd = async (run, c) => JSON.parse(JSON.stringify(await run(`yatzyAgent.run(${JSON.stringify(c)})`)));
const env = (run) => JSON.parse(run('JSON.stringify(yatzyAgent.envelope())'));
const SEAT0 = { seat: 0 };
// A turn no longer opens with an automatic roll: take the first roll and settle it.
const openRoll = (run, flush) => { run('rollDice()'); flush(); };

test('state(): nothing rolled at load; dice, kept, rollsLeft after the first roll settles, potentials for open categories', () => {
  const { run, flush } = load();
  let st = env(run).state;
  assert.equal(st.rolling, false);
  assert.equal(st.rolled, false);
  assert.equal(st.rollsLeft, 3);
  assert.deepEqual(st.potentials, {});
  run('rollDice()');
  assert.equal(env(run).state.rolling, true);
  flush();
  st = env(run).state;
  assert.deepEqual(st.dice, [3, 3, 3, 3, 3]);
  assert.deepEqual(st.kept, [false, false, false, false, false]);
  assert.equal(st.rollsLeft, 2);
  assert.equal(st.rolled, true);
  assert.equal(st.potentials.threes, 15);
  assert.equal(st.potentials.yatzy, 50);
  assert.equal(st.categories.length, 15);
  assert.deepEqual(st.categories[0], { id: 'ones', label: 'Ones', section: 'upper' });
  assert.equal(st.categories[14].section, 'lower');
  assert.equal(st.seats[0].scores.ones, null);
  assert.equal(st.seats[0].total, 0);
});

test('envelope(): seats 0/1 map from player1/player2; turn null when over; ply counts filled categories', () => {
  const { run } = load();
  run(`players.player1.name = 'Ann'; players.player2.name = 'Bo'`);
  let e = env(run);
  assert.equal(e.game, 'yatzy');
  assert.match(e.gameId, /^[0-9a-f]{16}$/);
  assert.deepEqual(e.seats, [{ name: 'Ann' }, { name: 'Bo' }]);
  assert.equal(e.agentSeat, 0);
  assert.equal(e.turn, 0);
  assert.equal(e.ply, 0);
  assert.equal(e.over, false);
  run(`currentSeatNo = 2`);
  assert.equal(env(run).turn, 1);
  run(`player1Scores.upper[0].value = 1; player2Scores.lower[0].value = 2`);
  assert.equal(env(run).ply, 2);
  run(`for (const s of [player1Scores, player2Scores]) for (const c of [...s.upper, ...s.lower]) c.value = 0`);
  e = env(run);
  assert.equal(e.over, true);
  assert.equal(e.turn, null);
  assert.equal(e.ply, 30);
});

test('run roll resolves after the dice settle with the new dice in the envelope', async () => {
  const { run, flush } = load({ dice: [1, 1, 1, 1, 1, 6, 6, 6, 6, 6] });
  openRoll(run, flush);
  const p = cmd(run, { ...SEAT0, action: 'roll' });
  let done = false;
  p.then(() => { done = true; });
  await Promise.resolve();
  assert.equal(done, false);
  assert.equal(env(run).state.rolling, true);
  flush();
  assert.deepEqual(await p, { ok: true });
  const st = env(run).state;
  assert.deepEqual(st.dice, [6, 6, 6, 6, 6]);
  assert.equal(st.rollsLeft, 1);
});

test('run roll as the first roll of a turn is allowed, and newGame cancels a pending one', async () => {
  const { run, flush } = load();
  const first = cmd(run, { ...SEAT0, action: 'roll' });
  flush();
  assert.deepEqual(await first, { ok: true });
  assert.equal(env(run).state.rollsLeft, 2);
});

test('run roll cancelled by newGame resolves roll cancelled', async () => {
  const { run, flush } = load();
  openRoll(run, flush);
  const p = cmd(run, { ...SEAT0, action: 'roll' });
  run('newGame()');
  assert.deepEqual(await p, { ok: false, error: 'roll cancelled' });
});

test('run refuses: not your seat, not your turn, game over, stale game, rolling, no rolls left', async () => {
  const { run, flush } = load();
  const roll = { ...SEAT0, action: 'roll' };
  assert.deepEqual(await cmd(run, { ...roll, seat: 1 }), { ok: false, error: 'not your seat' });
  run('rollDice()');
  assert.deepEqual(await cmd(run, roll), { ok: false, error: 'rolling' });
  flush();
  assert.deepEqual(await cmd(run, { ...roll, gameId: 'ffffffffffffffff' }), { ok: false, error: 'stale game' });
  const rev = run('rev');
  assert.deepEqual(await cmd(run, { ...roll, rev: rev + 1 }), { ok: false, error: 'stale position' });
  assert.deepEqual(await cmd(run, { ...roll, rev, seat: 1 }), { ok: false, error: 'not your seat' });
  run('currentSeatNo = 2');
  assert.deepEqual(await cmd(run, roll), { ok: false, error: 'not your turn' });
  run('currentSeatNo = 1; rollsRemaining = 0');
  assert.deepEqual(await cmd(run, roll), { ok: false, error: 'no rolls left' });
  run(`for (const s of [player1Scores, player2Scores]) for (const c of [...s.upper, ...s.lower]) c.value = 0`);
  assert.deepEqual(await cmd(run, roll), { ok: false, error: 'game over' });
  assert.deepEqual(await cmd(run, { ...roll, seat: null }), { ok: false, error: 'not your seat' });
  assert.deepEqual(await cmd(run, undefined), { ok: false, error: 'not your seat' });
});

test('run keep sets the kept set exactly (not a toggle); bad args; nothing rolled', async () => {
  const { run, flush } = load();
  const keep = (dice) => cmd(run, { ...SEAT0, action: 'keep', args: { dice } });
  assert.deepEqual(await keep([0]), { ok: false, error: 'nothing rolled' });
  openRoll(run, flush);
  assert.deepEqual(await keep([0, 2]), { ok: true });
  assert.deepEqual(env(run).state.kept, [true, false, true, false, false]);
  assert.deepEqual(await keep([0, 2]), { ok: true });
  assert.deepEqual(env(run).state.kept, [true, false, true, false, false]);
  assert.deepEqual(await keep([]), { ok: true });
  assert.deepEqual(env(run).state.kept, [false, false, false, false, false]);
  for (const bad of [[5], [-1], [1, 1], ['1'], [1.5], 'x', undefined]) {
    assert.deepEqual(await keep(bad), { ok: false, error: 'bad args' }, JSON.stringify(bad));
  }
  assert.deepEqual(await cmd(run, { ...SEAT0, action: 'keep' }), { ok: false, error: 'bad args' });
});

test('run score fills the category and passes the turn; unknown category; category filled', async () => {
  const { run, flush } = load();
  const score = (category) => cmd(run, { ...SEAT0, action: 'score', args: { category } });
  assert.deepEqual(await score('nope'), { ok: false, error: 'unknown category' });
  assert.deepEqual(await cmd(run, { ...SEAT0, action: 'score' }), { ok: false, error: 'unknown category' });
  run(`player1Scores.upper[0].value = 3`);
  assert.deepEqual(await score('ones'), { ok: false, error: 'category filled' });
  assert.deepEqual(await score('threes'), { ok: false, error: 'nothing rolled' });
  openRoll(run, flush);
  assert.deepEqual(await score('threes'), { ok: true });
  const e = env(run);
  assert.equal(e.state.seats[0].scores.threes, 15);
  assert.equal(e.turn, 1);
  assert.deepEqual(await cmd(run, { ...SEAT0, action: 'bogus' }), { ok: false, error: 'not your turn' });
  run('link.agentSeat = 1; isRolling = false');
  assert.deepEqual(await cmd(run, { seat: 1, action: 'bogus' }), { ok: false, error: 'unknown action' });
});

test('run catches an exception as page error', async () => {
  const { run, flush } = load();
  openRoll(run, flush);
  run(`console.error = () => {}; scoreCategory = () => { throw new Error('boom'); }`);
  const r = await cmd(run, { ...SEAT0, action: 'score', args: { category: 'ones' } });
  assert.deepEqual(r, { ok: false, error: 'page error' });
});

test('event log: roll 1 with kept [], roll 2 with the held indices, score, for both seats', async () => {
  const { run, flush } = load({ dice: [1, 2, 3, 4, 5, 6, 6, 6, 6, 6, 2, 2, 2, 2, 2] });
  openRoll(run, flush);
  await cmd(run, { ...SEAT0, action: 'keep', args: { dice: [0, 1] } });
  const p = cmd(run, { ...SEAT0, action: 'roll' });
  flush();
  await p;
  await cmd(run, { ...SEAT0, action: 'score', args: { category: 'sixes' } });
  assert.equal(env(run).events.length, 3, 'seat 1 does not roll on its own');
  openRoll(run, flush); // seat 1's first roll, taken explicitly
  const ev = env(run).events;
  assert.deepEqual(ev.map((e) => [e.n, e.seat, e.type]), [
    [1, 0, 'roll'], [2, 0, 'roll'], [3, 0, 'score'], [4, 1, 'roll'],
  ]);
  assert.deepEqual(ev[0], { n: 1, seat: 0, type: 'roll', rollNo: 1, dice: [1, 2, 3, 4, 5], kept: [] });
  assert.equal(ev[1].rollNo, 2);
  assert.deepEqual(ev[1].kept, [0, 1]);
  assert.deepEqual(ev[1].dice, [1, 2, 6, 6, 6]);
  assert.deepEqual(ev[2], { n: 3, seat: 0, type: 'score', category: 'sixes', points: 18, dice: [1, 2, 6, 6, 6] });
  assert.equal(ev[3].rollNo, 1);
});

test('event log: over entry with totals and winner (and null on a tie)', () => {
  for (const [p1, p2, winner] of [[10, 5, 0], [5, 10, 1], [7, 7, null]]) {
    const { run } = load();
    run(`for (const s of [player1Scores, player2Scores]) for (const c of [...s.upper, ...s.lower]) c.value = 0;
         player1Scores.lower[7].value = ${p1}; player2Scores.lower[7].value = null;
         currentSeatNo = 2; diceValues = [${p2}, 0, 0, 0, 0]; hasRolled = true; isRolling = false`);
    run(`scoreCategory('chance')`);
    const ev = env(run).events;
    const over = ev[ev.length - 1];
    assert.deepEqual(over, { n: over.n, seat: null, type: 'over', totals: [p1, p2], winner });
    assert.equal(env(run).turn, null);
  }
});

test('newGame: fresh gameId, rev 0, log reset; nextTurn bumps rev', () => {
  const { run, flush } = load();
  const id = env(run).gameId;
  assert.equal(env(run).rev, 0);
  run('nextTurn()');
  assert.equal(env(run).rev, 1);
  run('endGame()');
  assert.equal(env(run).rev, 2);
  run('newGame()');
  const e = env(run);
  assert.notEqual(e.gameId, id);
  assert.match(e.gameId, /^[0-9a-f]{16}$/);
  assert.equal(e.rev, 0);
  assert.deepEqual(e.events, []);
  assert.equal(env(run).state.rolled, false, 'newGame does not roll');
  openRoll(run, flush);
  assert.equal(env(run).events[0].n, 1);
});

test('UI guards: with linkBlocksInput() true, die click, uiRoll and uiScore do nothing', () => {
  const { run, flush, timers, sandbox } = load();
  openRoll(run, flush);
  run('linkBlocksInput = () => true');
  const die = sandbox.document.querySelectorAll('.die')[0];
  dispatch(die, 'click');
  assert.deepEqual(env(run).state.kept, [false, false, false, false, false]);
  run('uiRoll()');
  assert.equal(timers.length, 0);
  run(`uiScore('chance')`);
  assert.equal(env(run).ply, 0);
  run('linkBlocksInput = () => false');
  dispatch(die, 'click');
  assert.equal(env(run).state.kept[0], true);
  run('uiRoll()');
  assert.equal(timers.length, 1);
  flush();
  run(`uiScore('chance')`);
  assert.equal(env(run).ply, 1);
});

test('rendered score rows call uiScore, the Roll button calls uiRoll', () => {
  const { run, flush, elements } = load();
  assert.doesNotMatch(elements.get('scorecardBody1').innerHTML, /onclick="uiScore/, 'no rows are offered before the first roll');
  openRoll(run, flush);
  assert.match(elements.get('scorecardBody1').innerHTML, /onclick="uiScore\('chance'\)"/);
  assert.doesNotMatch(elements.get('scorecardBody1').innerHTML, /onclick="scoreCategory/);
});

// A turn starts unrolled (no automatic first roll): init, nextTurn and newGame
// never call rollDice. Until the first roll the board keeps the last player's
// final dice, dimmed (`stale`), with a #lastTurn caption naming who scored what;
// the first roll clears both. scoreCategory and the agent `score` do nothing
// before a roll, because the dice on the board are not the scorer's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, stableElements, queueTimers } from './dom-stub.mjs';
import { YATZY_PATH } from './pages.mjs';

function load({ dice = [4, 4, 4, 4, 4] } = {}) {
  let timers;
  let flush;
  let i = 0;
  const { sandbox, run, loadError } = loadPage(YATZY_PATH, {
    patch(s) {
      stableElements(s, { recordClasses: true });
      stableElements(s, { method: 'querySelector', recordClasses: true });
      stableElements(s, { method: 'querySelectorAll' });
      ({ timers, flush } = queueTimers(s));
      s.Math = Object.create(Math);
      s.Math.random = () => (dice[i++ % dice.length] - 1) / 6 + 0.01;
    },
  });
  assert.equal(loadError, undefined, loadError && loadError.stack);
  const doc = sandbox.document;
  return {
    sandbox, run, flush, timers,
    stale: () => doc.getElementById('diceContainer').classList.contains('stale'),
    caption: () => doc.getElementById('lastTurn').textContent,
  };
}

const dice = (run) => JSON.parse(run('JSON.stringify(diceValues)'));
const roll = (run, flush) => { run('uiRoll()'); flush(); };
const START = 'Press Roll Dice to start your turn';

test('no roll on load: nothing queued, dice are the initial 1-5, stale with the start caption', () => {
  const { run, timers, stale, caption } = load();
  assert.equal(timers.length, 0, 'init queues no roll settle');
  assert.equal(run('isRolling'), false);
  assert.equal(run('hasRolled'), false);
  assert.equal(run('rollsRemaining'), 3);
  assert.deepEqual(dice(run), [1, 2, 3, 4, 5]);
  assert.equal(stale(), true);
  assert.equal(caption(), START);
});

test('the first roll clears stale and the caption; later rolls keep them clear', () => {
  const { run, flush, stale, caption } = load();
  run('rollDice()');
  assert.equal(stale(), false, 'cleared as the roll starts');
  assert.equal(caption(), '');
  flush();
  assert.deepEqual(dice(run), [4, 4, 4, 4, 4]);
  assert.equal(stale(), false);
  assert.equal(caption(), '');
  roll(run, flush);
  assert.equal(stale(), false);
  assert.equal(caption(), '');
});

test('after a score nobody rolls: the scorer\'s dice stay, stale, captioned with who scored what', () => {
  const { run, flush, timers, stale, caption } = load();
  run(`players.player1.name = 'Ann'; players.player2.name = 'Bo'`);
  roll(run, flush);
  run(`scoreCategory('fours')`);
  flush(); // the score-flash timer
  flush(); // and its row cleanup
  assert.equal(timers.length, 0, 'nextTurn queues no roll');
  assert.equal(run('currentSeatNo'), 2);
  assert.equal(run('hasRolled'), false);
  assert.equal(run('isRolling'), false);
  assert.equal(run('rollsRemaining'), 3);
  assert.deepEqual(dice(run), [4, 4, 4, 4, 4], 'the last player\'s final dice stay on the board');
  assert.equal(run('currentGameRolls[2]'), 0);
  assert.equal(stale(), true);
  assert.equal(caption(), 'Ann scored 20 in Fours');
  assert.deepEqual(JSON.parse(run('JSON.stringify(lastTurn)')), { seatNo: 1, categoryId: 'fours', points: 20 });

  // The next player's first roll replaces the board and clears the caption.
  roll(run, flush);
  assert.equal(stale(), false);
  assert.equal(caption(), '');
  assert.equal(run('currentGameRolls[2]'), 1);
  run(`scoreCategory('chance')`);
  assert.equal(caption(), 'Bo scored 20 in Chance');
  assert.equal(run('currentSeatNo'), 1);
});

test('a zero score is named too', () => {
  const { run, flush, caption } = load();
  roll(run, flush);
  run(`scoreCategory('ones')`);
  assert.equal(caption(), 'Player 1 scored 0 in Ones');
});

test('newGame does not roll, resets the dice and drops the last-turn caption', () => {
  const { run, flush, timers, stale, caption } = load();
  roll(run, flush);
  run(`scoreCategory('fours')`);
  flush();
  flush();
  assert.match(caption(), /scored 20 in Fours/);
  run('newGame()');
  assert.equal(timers.length, 0);
  assert.equal(run('hasRolled'), false);
  assert.equal(run('isRolling'), false);
  assert.equal(run('currentSeatNo'), 1);
  assert.deepEqual(dice(run), [1, 2, 3, 4, 5]);
  assert.equal(run('lastTurn'), null);
  assert.equal(stale(), true);
  assert.equal(caption(), START);
});

test('scoreCategory before the first roll does nothing', () => {
  const { run, flush, stale } = load();
  run(`scoreCategory('chance')`);
  assert.equal(run(`player1Scores.lower.find(c => c.id === 'chance').value`), null);
  assert.equal(run('currentSeatNo'), 1);
  assert.equal(run('lastTurn'), null);
  assert.equal(stale(), true);
  roll(run, flush);
  run(`scoreCategory('chance')`);
  assert.equal(run(`player1Scores.lower.find(c => c.id === 'chance').value`), 20);
  assert.equal(run('currentSeatNo'), 2);
});

test('the agent score command answers nothing rolled before a roll, and works after', async () => {
  const { run, flush } = load();
  run('link.agentSeat = 0');
  const score = async () => JSON.parse(JSON.stringify(
    await run(`yatzyAgent.run({ seat: 0, action: 'score', args: { category: 'chance' } })`)));
  assert.deepEqual(await score(), { ok: false, error: 'nothing rolled' });
  assert.equal(run('currentSeatNo'), 1);
  assert.equal(run(`player1Scores.lower.find(c => c.id === 'chance').value`), null);
  run('rollDice()');
  flush();
  assert.deepEqual(await score(), { ok: true });
  assert.equal(run('currentSeatNo'), 2);
});

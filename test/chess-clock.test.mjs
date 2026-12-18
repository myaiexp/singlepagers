// Thinking-time clocks: stubbed clock, pause, hidden tab, persistence, undo, display.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from './dom-stub.mjs';
import { loadChess } from './chess-fixtures.mjs';

// A page whose clock is a number the test moves; setInterval calls are recorded.
function clocked(opts = {}) {
  const intervals = [];
  const g = loadChess({
    ...opts,
    patch(s) {
      s.setInterval = (fn, ms) => { intervals.push({ fn, ms, cleared: false }); return intervals.length - 1; };
      s.clearInterval = (id) => { if (intervals[id]) intervals[id].cleared = true; };
      s.document.hidden = false;
      opts.patch?.(s);
    },
  });
  let t = 1_000_000;
  g.run('nowMs = () => globalThis.__now');
  g.sandbox.__now = t;
  // Move the clock in 1s ticks, as the interval would.
  g.advance = (ms) => {
    for (let left = ms; left > 0; left -= 1000) {
      t += Math.min(1000, left);
      g.sandbox.__now = t;
      g.run('tick()');
    }
  };
  g.jump = (ms) => { t += ms; g.sandbox.__now = t; };
  g.run(opts.seed ? 'clock.last = nowMs()' : 'clock.last = nowMs(); app.running = 0');
  g.intervals = intervals;
  return g;
}
const ms = (g) => g.run('[playerMs("w"), playerMs("b")].join()');

test('fmtTime: m:ss, and h:mm:ss past an hour', () => {
  const { run } = loadChess();
  assert.equal(run('fmtTime(0)'), '0:00');
  assert.equal(run('fmtTime(12999)'), '0:12');
  assert.equal(run('fmtTime(61000)'), '1:01');
  assert.equal(run('fmtTime(3599000)'), '59:59');
  assert.equal(run('fmtTime(3600000)'), '1:00:00');
  assert.equal(run('fmtTime(3725000)'), '1:02:05');
});

test('the side to move accumulates; a move stores the ply time and passes the clock', () => {
  const g = clocked();
  assert.equal(g.intervals.length, 1);
  assert.equal(g.intervals[0].ms, 1000);
  g.advance(12000);
  assert.equal(ms(g), '12000,0');
  assert.match(g.el('clock-w').textContent, /0:12/);
  g.play('e2e4');
  assert.deepEqual(g.saved().times, [12000]);
  assert.equal(g.saved().running, 0);
  g.advance(5000);
  assert.equal(ms(g), '12000,5000');
  assert.equal(g.intervals.length, 1, 'one interval for the whole game');
});

test('one step is capped, so a sleeping device does not add hours', () => {
  const g = clocked();
  g.jump(3 * 3600 * 1000);
  g.run('tick()');
  assert.equal(ms(g), '10000,0');
});

test('pause stops both clocks, locks the board, and resume continues', () => {
  const g = clocked();
  g.advance(3000);
  g.run('togglePause()');
  assert.equal(g.el('pauseBtn').textContent, 'Resume');
  assert.equal(g.el('board').className, 'board paused');
  assert.match(g.el('status').innerHTML, /^Paused - /);
  assert.equal(g.saved().running, 3000, 'written on pause');
  assert.equal(g.intervals[0].cleared, true);
  g.jump(60000);
  g.run('tapSquare(52)');
  assert.equal(g.run('selected'), null, 'a move attempt while paused does nothing');
  g.run('selected = 52; pendingPromo = { from: 8, to: 0 }; choosePromo("q")');
  assert.equal(g.run('game.moves.length'), 0);
  g.run('selected = null; pendingPromo = null');
  assert.equal(ms(g), '3000,0', 'paused time is not counted');
  g.run('togglePause()');
  assert.equal(g.el('pauseBtn').textContent, 'Pause');
  g.advance(2000);
  assert.equal(ms(g), '5000,0');
  assert.equal(g.intervals.length, 2, 'resume starts a new interval');
});

test('a hidden tab stops the clock and writes the running time; visible resumes', () => {
  const g = clocked();
  g.advance(4000);
  g.sandbox.document.hidden = true;
  g.jump(500);
  dispatch(g.sandbox.document, 'visibilitychange');
  assert.equal(g.saved().running, 4500);
  g.jump(3600000);
  g.sandbox.document.hidden = false;
  dispatch(g.sandbox.document, 'visibilitychange');
  g.advance(1000);
  assert.equal(ms(g), '5500,0', 'the hidden hour is not counted');
});

test('pagehide writes the running time without stopping', () => {
  const g = clocked();
  g.advance(7000);
  dispatch(g.run('window'), 'pagehide');
  assert.equal(g.saved().running, 7000);
});

test('no setItem on ticks', () => {
  const g = clocked();
  g.play('e2e4');
  let writes = 0;
  const set = g.sandbox.localStorage.setItem;
  g.sandbox.localStorage.setItem = (...a) => { writes++; return set(...a); };
  g.advance(30000);
  assert.equal(writes, 0);
});

test('the clock stops at game end and the overlay shows each total and the game time', () => {
  const g = clocked();
  g.advance(3000);
  g.play('f2f3');
  g.advance(2000);
  g.play('e7e5');
  g.advance(4000);
  g.play('g2g4');
  g.advance(1000);
  g.play('d8h4');
  assert.equal(g.run('app.result.type'), 'checkmate');
  assert.equal(g.intervals[0].cleared, true);
  g.advance(9000);
  assert.deepEqual(g.saved().times, [3000, 2000, 4000, 1000]);
  assert.equal(g.el('gameOverTimes').innerHTML, 'Mase: 0:07<br>Juno: 0:03<br>Game time: 0:10');
  assert.equal(g.el('pauseBtn').disabled, true);
  g.run('togglePause()');
  assert.equal(g.run('paused'), false);
});

test('reload resumes with the same totals', () => {
  const g = clocked();
  g.advance(3000);
  g.play('e2e4');
  g.advance(2500);
  dispatch(g.run('window'), 'pagehide');
  const again = clocked({ seed: { chess_v1: g.store('chess_v1') } });
  assert.equal(again.run('app.running'), 2500);
  assert.equal(again.run('game.times.join()'), '3000');
  assert.match(again.el('moves').innerHTML, /e4 <small>0:03<\/small>/);
});

test('old blobs and bad times load without being marked corrupt', () => {
  const base = { v: 1, seats: [{ name: 'A' }, { name: 'B' }], whiteSeat: 0, result: null, counted: false, settings: {} };
  const load = (extra) => loadChess({ seed: { chess_v1: JSON.stringify({ ...base, moves: ['e2e4', 'e7e5'], ...extra }) } });
  const summary = (g) => g.run('game.times.join() + "|" + app.running');
  for (const [extra, want] of [
    [{}, '0,0|0'],
    [{ times: [1000] }, '0,0|0'],
    [{ times: [1000, 2000, 3000] }, '0,0|0'],
    [{ times: 'x' }, '0,0|0'],
    [{ times: [1000, 'x'], running: 'y' }, '1000,0|0'],
    [{ times: ['1500', -5], running: '800' }, '1500,0|800'],
  ]) {
    const g = load(extra);
    assert.equal(g.alerts.length, 0);
    assert.equal(g.run('game.moves.length'), 2);
    assert.equal(summary(g), want);
  }
});

test('undo keeps both totals exact: the opponent\'s running time is banked, the undone ply resumes', () => {
  const g = clocked();
  g.advance(3000);
  g.play('e2e4');
  g.advance(2000);
  g.play('e7e5');
  g.advance(1000);
  assert.equal(ms(g), '4000,2000');
  g.run('undo()');
  assert.deepEqual(g.saved().times, [3000]);
  assert.equal(g.run('app.running'), 2000, 'black resumes from where it was');
  assert.equal(g.run('app.banked.w'), 1000, 'white\'s thinking is banked, not charged to black');
  assert.equal(g.saved().banked.w, 1000);
  assert.equal(ms(g), '4000,2000', 'totals unchanged by undo');
  g.run('undo()');
  assert.equal(g.run('app.running'), 3000);
  assert.equal(g.run('app.banked.b'), 2000);
  assert.deepEqual(g.saved().times, []);
  assert.equal(ms(g), '4000,2000');
  g.advance(1000);
  assert.equal(ms(g), '5000,2000');
  g.play('d2d4');
  assert.equal(ms(g), '5000,2000', 'a move after undo keeps the bank');
});

test('banked is repaired when missing or malformed, and a new game clears it', () => {
  const base = { v: 1, seats: [{ name: 'A' }, { name: 'B' }], whiteSeat: 0, moves: [], result: null, counted: false, settings: {} };
  const bank = (banked) => {
    const g = loadChess({ seed: { chess_v1: JSON.stringify({ ...base, banked }) } });
    assert.equal(g.alerts.length, 0);
    return g.run('app.banked.w + "," + app.banked.b');
  };
  assert.equal(bank(undefined), '0,0');
  assert.equal(bank('x'), '0,0');
  assert.equal(bank(null), '0,0');
  assert.equal(bank({ w: 'q', b: '1500' }), '0,1500');
  const g = loadChess({ seed: { chess_v1: JSON.stringify({ ...base, banked: { w: 900, b: 100 } }) } });
  g.run('newGame()');
  assert.equal(g.saved().banked.w + g.saved().banked.b, 0);
});

test('the move list shows each time next to its SAN, and new game resets the times', () => {
  const g = clocked();
  g.advance(12000);
  g.play('e2e4');
  g.advance(65000);
  g.play('e7e5');
  assert.match(g.el('moves').innerHTML, /<span>e4 <small>0:12<\/small><\/span><span class="cur">e5 <small>1:05<\/small>/);
  g.advance(2000);
  g.run('confirm = () => true; newGame()');
  assert.deepEqual(g.saved().times, []);
  assert.equal(g.saved().running, 0);
  assert.equal(ms(g), '0,0');
  assert.equal(g.intervals[0].cleared, true);
  assert.equal(g.intervals.length, 2);
  g.run('togglePause()');
  g.run('newGame()');
  assert.equal(g.run('paused'), false);
});

test('a resigned game keeps the running time in the total', () => {
  const g = clocked();
  g.advance(6000);
  g.run('confirm = () => true; resign()');
  assert.match(g.el('gameOverTimes').innerHTML, /Mase: 0:06<br>Juno: 0:00<br>Game time: 0:06/);
  assert.equal(g.saved().running, 6000);
});

test('persist() only writes and render() only paints; the callers bring the clock up to date', () => {
  const g = clocked();
  g.jump(4000);
  g.run('persist()');
  assert.equal(g.saved().running, 0, 'persist does not accrue');
  assert.equal(g.run('app.running'), 0);
  g.run('paused = true; render()');
  assert.equal(g.run('clock.last !== null'), true, 'render leaves the clock alone');
  g.run('paused = false');
  // Time since the last tick still counts where it is saved or settled.
  dispatch(g.run('window'), 'pagehide');
  assert.equal(g.saved().running, 4000);
  g.jump(2000);
  g.run('confirm = () => true; resign()');
  assert.equal(g.saved().running, 6000);
});

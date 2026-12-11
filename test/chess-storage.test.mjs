// chess_v1 storage: corrupt/illegal blobs are kept and bypassed, refused writes
// never throw, and the tally is counted exactly once.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChess, FOOLS_MATE } from './chess-fixtures.mjs';

const blob = (over = {}) => ({
  v: 1,
  seats: [{ name: 'Mase', wins: 0, draws: 0, losses: 0 }, { name: 'Juno', wins: 0, draws: 0, losses: 0 }],
  whiteSeat: 0, moves: [], result: null, counted: false, settings: { autoRotate: false },
  ...over,
});
const seeded = (over) => ({ chess_v1: JSON.stringify(blob(over)) });

test('a fresh page writes nothing until something happens, and has default names', () => {
  const g = loadChess();
  assert.equal(g.store('chess_v1'), null);
  assert.equal(g.run('app.seats.map((x) => x.name).join()'), 'Mase,Juno');
  assert.equal(g.run('app.whiteSeat'), 0);
  g.play('e2e4');
  assert.deepEqual(g.saved().moves, ['e2e4']);
  assert.equal(g.alerts.length, 0);
});

test('a saved game is replayed on load', () => {
  const g = loadChess({ seed: seeded({ moves: ['e2e4', 'e7e5', 'g1f3'], whiteSeat: 1, settings: { autoRotate: true } }) });
  assert.equal(g.run('game.sans.join(" ")'), 'e4 e5 Nf3');
  assert.equal(g.run('tip(game).turn'), 'b');
  assert.equal(g.run('app.whiteSeat'), 1);
  assert.equal(g.run('app.settings.autoRotate'), true);
});

for (const [name, raw] of [
  ['unparseable JSON', '{"v":1,"seats":['],
  ['wrong version', JSON.stringify(blob({ v: 2 }))],
  ['not an object', '42'],
  ['seats not a pair', JSON.stringify(blob({ seats: [] }))],
  ['seat without a name', JSON.stringify(blob({ seats: [{}, {}] }))],
  ['bad whiteSeat', JSON.stringify(blob({ whiteSeat: 2 }))],
  ['moves not strings', JSON.stringify(blob({ moves: [12] }))],
  ['unknown result type', JSON.stringify(blob({ result: { type: 'boredom', winner: null } }))],
  ['bad result winner', JSON.stringify(blob({ result: { type: 'resign', winner: 'x' } }))],
  ['illegal move when replayed', JSON.stringify(blob({ moves: ['e2e5'] }))],
  ['malformed move', JSON.stringify(blob({ moves: ['xx'] }))],
]) {
  test(`corrupt blob (${name}) is kept, alerted once, and writes divert to the recovery key`, () => {
    const g = loadChess({ seed: { chess_v1: raw } });
    assert.equal(g.alerts.length, 1);
    assert.match(g.alerts[0], /chess_v1_recovery/);
    g.play('e2e4', 'e7e5');
    assert.equal(g.store('chess_v1'), raw, 'canonical bytes untouched');
    assert.deepEqual(JSON.parse(g.store('chess_v1_recovery')).moves, ['e2e4', 'e7e5']);
    assert.equal(g.alerts.length, 1, 'no second alert');
    // The recovery copy is read back in its place on the next load.
    const again = loadChess({ seed: { chess_v1: raw, chess_v1_recovery: g.store('chess_v1_recovery') } });
    assert.equal(again.run('game.sans.join(" ")'), 'e4 e5');
    assert.equal(again.store('chess_v1'), raw);
  });
}

test('a recovery blob that is itself corrupt is left in place; the page runs in memory', () => {
  const g = loadChess({ seed: { chess_v1: 'garbage', chess_v1_recovery: '{nope' } });
  assert.equal(g.alerts.length, 1);
  assert.match(g.alerts[0], /both look corrupted/);
  g.play('e2e4');
  assert.equal(g.run('game.sans.join(" ")'), 'e4', 'still playable');
  assert.equal(g.store('chess_v1'), 'garbage');
  assert.equal(g.store('chess_v1_recovery'), '{nope');
});

test('a recovery copy that turns corrupt between writes is not overwritten', () => {
  const g = loadChess({ seed: { chess_v1: 'garbage' } });
  g.play('e2e4');
  g.sandbox.localStorage.setItem('chess_v1_recovery', '{broken');
  g.play('e7e5');
  assert.equal(g.store('chess_v1_recovery'), '{broken');
  g.play('g1f3');
  assert.equal(g.store('chess_v1_recovery'), '{broken');
});

test('a refused setItem never throws, alerts once, and play continues in memory', () => {
  const g = loadChess({
    patch(s) {
      s.localStorage.setItem = () => { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
    },
  });
  g.play('e2e4', 'e7e5');
  assert.equal(g.run('game.sans.join(" ")'), 'e4 e5');
  assert.equal(g.alerts.length, 1);
  assert.match(g.alerts[0], /QuotaExceededError/);
});

test('localStorage null (blocked) loads, plays and alerts once', () => {
  const g = loadChess({ patch(s) { s.localStorage = null; } });
  g.play('d2d4', 'd7d5');
  assert.equal(g.run('game.sans.join(" ")'), 'd4 d5');
  assert.equal(g.alerts.length, 1);
  g.run('renameSeat(0)');
});

test('an error without a name still alerts', () => {
  const g = loadChess({ patch(s) { s.localStorage.setItem = () => { throw null; }; } });
  g.play('e2e4');
  assert.match(g.alerts[0], /storage error/);
});

test('stored counters are read defensively', () => {
  const seats = [
    { name: 'Mase', wins: '3', draws: 'x', losses: -4 },
    { name: 'Juno', wins: null, draws: 2.9, losses: ' 7 ' },
  ];
  const g = loadChess({ seed: seeded({ seats }) });
  assert.equal(g.run('app.seats.map((x) => [x.wins, x.draws, x.losses].join()).join("|")'), '3,0,0|0,2,7');
});

test('an empty stored name falls back to the default', () => {
  const g = loadChess({ seed: seeded({ seats: [{ name: '  ' }, { name: 'Zed' }] }) });
  assert.equal(g.run('app.seats.map((x) => x.name).join()'), 'Mase,Zed');
});

test('the finished game is counted once, in the same write as the final move', () => {
  const g = loadChess();
  g.play(...FOOLS_MATE);
  const first = g.saved();
  assert.equal(first.counted, true);
  assert.deepEqual(first.moves, FOOLS_MATE);
  assert.equal(first.seats[1].wins, 1);
  const again = loadChess({ seed: { chess_v1: g.store('chess_v1') } });
  assert.equal(again.run('app.seats[1].wins'), 1);
  assert.equal(again.store('chess_v1'), g.store('chess_v1'), 'reload writes nothing');
  assert.equal(again.run('app.result.type'), 'checkmate');
});

test('an uncounted finished game is counted once on load', () => {
  const result = { type: 'resign', winner: 'w' };
  const g = loadChess({ seed: seeded({ result, moves: ['e2e4'] }) });
  assert.equal(g.run('app.seats[0].wins'), 1);
  assert.equal(g.run('app.seats[1].losses'), 1);
  const again = loadChess({ seed: { chess_v1: g.store('chess_v1') } });
  assert.equal(again.run('app.seats[0].wins'), 1);
  // A mate in the move list with no stored result is derived, then counted.
  const mate = loadChess({ seed: seeded({ moves: FOOLS_MATE }) });
  assert.equal(mate.run('app.result.type'), 'checkmate');
  assert.equal(mate.saved().seats[1].wins, 1);
});

test('draw results count for both seats; resigning credits the opponent', () => {
  const g = loadChess();
  g.run('endGame({ type: "agreed", winner: null })');
  assert.equal(g.run('app.seats.map((x) => x.draws).join()'), '1,1');
  const r = loadChess({ seed: seeded({ whiteSeat: 1, moves: ['e2e4'] }) });
  r.run('confirm = () => true; resign()');
  assert.equal(r.run('app.result.winner'), 'w', 'black was to move and resigned');
  assert.equal(r.run('app.seats[1].wins'), 1, 'seat 1 holds white');
});

test('undo takes back one ply and is refused once the game is over', () => {
  const g = loadChess();
  g.run('undo()');
  g.play('e2e4', 'e7e5');
  g.run('undo()');
  assert.deepEqual(g.saved().moves, ['e2e4']);
  assert.equal(g.run('tip(game).turn'), 'b');
  g.play('e7e5', 'g1f3');
  g.run('endGame({ type: "agreed", winner: null })');
  g.run('undo()');
  assert.equal(g.run('game.moves.length'), 3);
});

test('new game alternates colours, keeps the tally, and does not recount', () => {
  const g = loadChess();
  g.play(...FOOLS_MATE);
  g.run('newGame()');
  assert.equal(g.run('app.whiteSeat'), 1);
  assert.equal(g.run('app.result'), null);
  assert.equal(g.run('game.moves.length'), 0);
  assert.equal(g.saved().counted, false);
  assert.equal(g.saved().seats[1].wins, 1, 'tally kept');
  g.play(...FOOLS_MATE);
  assert.equal(g.saved().seats[0].wins, 1, 'Mase now has black and mates');
  g.run('newGame()');
  assert.equal(g.run('app.whiteSeat'), 0);
});

test('new game mid-game asks first; declining keeps the game', () => {
  const g = loadChess();
  g.play('e2e4');
  g.run('newGame()');
  assert.equal(g.run('game.moves.length'), 1);
  g.run('confirm = () => true; newGame()');
  assert.equal(g.run('game.moves.length'), 0);
  assert.equal(g.run('app.whiteSeat'), 1);
});

test('reset stats needs a confirm and clears the recovery copy too', () => {
  const seats = [{ name: 'Mase', wins: 4, draws: 1, losses: 2 }, { name: 'Juno', wins: 2, draws: 1, losses: 4 }];
  const g = loadChess({ seed: { chess_v1: 'garbage', chess_v1_recovery: JSON.stringify(blob({ seats })) } });
  assert.equal(g.run('app.seats[0].wins'), 4);
  g.run('resetStats()');
  assert.equal(g.run('app.seats[0].wins'), 4, 'declined');
  g.run('confirm = () => true; resetStats()');
  assert.equal(g.run('app.seats.map((x) => x.wins + x.draws + x.losses).join()'), '0,0');
  assert.equal(g.store('chess_v1_recovery'), null);
  assert.equal(JSON.parse(g.store('chess_v1')).seats[0].wins, 0, 'writes go to the canonical key again');
  g.play('e2e4');
  assert.deepEqual(g.saved().moves, ['e2e4']);
});

test('reset stats survives a refused removeItem', () => {
  const g = loadChess({ patch(s) { s.localStorage.removeItem = () => { throw new Error('no'); }; } });
  g.run('confirm = () => true; resetStats()');
  assert.equal(g.alerts.length, 1, 'the refused remove is reported once');
  assert.equal(g.run('app.seats[0].wins'), 0);
});

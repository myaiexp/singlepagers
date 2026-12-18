// Chess agent API: state/envelope/run, event log, gameId and rev persistence.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChess, FOOLS_MATE, START } from './chess-fixtures.mjs';

const plain = (x) => JSON.parse(JSON.stringify(x));
const agent = (seat = 0) => {
  const g = loadChess();
  g.run(`link.agentSeat = ${seat}`);
  const cmd = async (action, args, extra = {}) =>
    plain(await g.run(`chessAgent.run(${JSON.stringify({ seat, action, args, ...extra })})`));
  const move = (m, extra) => cmd('move', { move: m }, extra);
  const state = () => plain(g.run('chessAgent.state()'));
  const env = () => plain(g.run('chessAgent.envelope()'));
  return { g, cmd, move, state, env };
};
const THREEFOLD = ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1', 'f6g8'];
const PROMO = ['a2a4', 'b7b5', 'a4b5', 'a7a6', 'b5a6', 'e7e6', 'a6a7', 'e6e5'];

test('state(): start position FEN, white seat 0, 20 legal moves with SAN, clocks, no claim', () => {
  const { state } = agent();
  const s = state();
  assert.equal(s.fen, START);
  assert.equal(s.toMove, 'w');
  assert.deepEqual(s.seats, { w: 0, b: 1 });
  assert.equal(s.legal.length, 20);
  assert.deepEqual(s.legal.find((m) => m.uci === 'g1f3'), { uci: 'g1f3', san: 'Nf3' });
  assert.deepEqual(s.moves, []);
  assert.equal(s.lastMove, null);
  assert.equal(s.check, false);
  assert.equal(s.result, null);
  assert.deepEqual(s.clocks, { w: 0, b: 0 });
  assert.equal(s.claim, null);
  assert.equal(s.paused, false);
});

test('state() after a new game names the swapped colours', () => {
  const { g, state } = agent();
  g.run('newGameStart()');
  assert.deepEqual(state().seats, { w: 1, b: 0 });
});

test('state(): check, last move, result with winner seat, claim', () => {
  const { g, state } = agent();
  g.play(...FOOLS_MATE);
  const s = state();
  assert.equal(s.check, true);
  assert.equal(s.lastMove, 'd8h4');
  assert.deepEqual(s.result, { type: 'checkmate', winner: 'b', winnerSeat: 1 });
  assert.equal(s.claim, null);
  const t = agent();
  t.g.play(...THREEFOLD);
  assert.equal(t.state().claim, 'threefold');
});

test('envelope(): turn is the seat to move, null when over; ply and rev', () => {
  const { g, env } = agent(1);
  let e = env();
  assert.equal(e.game, 'chess');
  assert.match(e.gameId, /^[0-9a-f]{16}$/);
  assert.deepEqual(e.seats, [{ name: 'Mase' }, { name: 'Juno' }]);
  assert.equal(e.agentSeat, 1);
  assert.equal(e.turn, 0);
  assert.equal(e.ply, 0);
  assert.equal(e.over, false);
  assert.equal(e.rev, 0);
  g.play('e2e4');
  e = env();
  assert.equal(e.turn, 1);
  assert.equal(e.ply, 1);
  assert.equal(e.rev, 1);
  g.play('e7e5', 'd1h5', 'b8c6', 'f1c4', 'g8f6', 'h5f7');
  e = env();
  assert.equal(e.over, true);
  assert.equal(e.turn, null);
  assert.equal(e.state.result.type, 'checkmate');
  assert.equal(e.events.at(-1).type, 'over');
});

test('run move by UCI and by SAN (Nf3, exd5, O-O, e8=Q+ with suffix stripped)', async () => {
  const a = agent(0);
  assert.deepEqual(await a.move('g1f3'), { ok: true });
  assert.equal(a.state().moves[0], 'Nf3');
  const b = agent(0);
  assert.deepEqual(await b.move('Nf3'), { ok: true });
  assert.equal(b.state().lastMove, 'g1f3');
  const c = agent(0);
  c.g.play('e2e4', 'd7d5');
  assert.deepEqual(await c.move('exd5?!'), { ok: true });
  assert.equal(c.state().lastMove, 'e4d5');
  const d = agent(0);
  d.g.play('e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5');
  assert.deepEqual(await d.move('O-O'), { ok: true });
  assert.equal(d.state().lastMove, 'e1g1');
  const e = agent(0);
  e.g.play(...PROMO);
  assert.deepEqual(await e.move('axb8=Q+'), { ok: true });
  assert.equal(e.state().lastMove, 'a7b8q');
  const f = agent(0);
  f.g.play(...PROMO);
  assert.deepEqual(await f.move('a7b8n'), { ok: true });
});

test('run refuses: not your seat, not your turn, game over, stale game, paused', async () => {
  const { g, cmd, move, env } = agent(0);
  assert.deepEqual(await cmd('move', { move: 'e2e4' }, { seat: 1 }), { ok: false, error: 'not your seat' });
  assert.deepEqual(await move('e2e4', { gameId: 'ffffffffffffffff' }), { ok: false, error: 'stale game' });
  assert.deepEqual(await move('e2e4', { gameId: env().gameId }), { ok: true });
  assert.deepEqual(await move('e7e5'), { ok: false, error: 'not your turn' });
  g.play('e7e5');
  g.run('paused = true');
  assert.deepEqual(await move('d2d4'), { ok: false, error: 'paused' });
  g.run('paused = false');
  g.run('endGame({ type: "agreed", winner: null })');
  assert.deepEqual(await move('d2d4'), { ok: false, error: 'game over' });
});

test('a command read at an older rev is refused after the human undoes and replays', async () => {
  // Seat 1 (black) is the agent. White plays e4; the agent reads the room at that rev.
  const { g, move, env, state } = agent(1);
  g.play('e2e4');
  const seen = env();
  assert.equal(seen.turn, 1);
  // While it thinks, the human takes e4 back and plays d4: the agent is due again, same gameId.
  g.run('undo()');
  g.play('d2d4');
  const now = env();
  assert.equal(now.gameId, seen.gameId);
  assert.equal(now.turn, 1);
  // e7e5 is legal in both positions, so only the rev tells the move apart.
  assert.deepEqual(await move('e7e5', { gameId: seen.gameId, rev: seen.rev }), { ok: false, error: 'stale position' });
  assert.deepEqual(state().moves, ['d4']);
  assert.deepEqual(await move('e7e5', { gameId: now.gameId, rev: now.rev }), { ok: true });
  // A command without rev is not checked, as before.
  g.play('g1f3');
  assert.deepEqual(await move('b8c6'), { ok: true });
});

test('run refuses illegal move, bad args, promotion piece required, unknown action', async () => {
  const a = agent(0);
  assert.deepEqual(await a.move('e2e5'), { ok: false, error: 'illegal move' });
  assert.deepEqual(await a.move('Nf6'), { ok: false, error: 'illegal move' });
  assert.deepEqual(await a.cmd('move', {}), { ok: false, error: 'bad args' });
  assert.deepEqual(await a.cmd('move', undefined), { ok: false, error: 'bad args' });
  assert.deepEqual(await a.cmd('move', { move: 5 }), { ok: false, error: 'bad args' });
  assert.deepEqual(await a.cmd('castle', {}), { ok: false, error: 'unknown action' });
  a.g.play(...PROMO);
  assert.deepEqual(await a.move('a7b8'), { ok: false, error: 'promotion piece required' });
  assert.equal(a.state().moves.length, PROMO.length);
});

test('run resign ends the game for the agent seat without confirm()', async () => {
  const { g, cmd, state } = agent(0);
  g.sandbox.confirm = () => { throw new Error('confirm called'); };
  assert.deepEqual(await cmd('resign', {}), { ok: true });
  assert.deepEqual(state().result, { type: 'resign', winner: 'b', winnerSeat: 1 });
});

test('run claimDraw: refused with no claim; ends the game in a threefold position', async () => {
  const { g, cmd, state } = agent(0);
  assert.deepEqual(await cmd('claimDraw', {}), { ok: false, error: 'no draw to claim' });
  g.play(...THREEFOLD);
  assert.deepEqual(await cmd('claimDraw', {}), { ok: true });
  assert.deepEqual(state().result, { type: 'threefold', winner: null, winnerSeat: null });
});

test('run never calls confirm, prompt or alert; a throw inside is page error', async () => {
  const { g, cmd, move } = agent(0);
  const boom = () => { throw new Error('dialog opened'); };
  g.sandbox.confirm = boom;
  g.sandbox.prompt = boom;
  g.sandbox.alert = boom;
  await move('e2e4');
  g.play('e7e5');
  await cmd('resign', {});
  const errors = [];
  const orig = g.sandbox.console.error;
  g.sandbox.console.error = (e) => errors.push(e);
  const h = agent(0);
  assert.deepEqual(plain(await h.g.run('chessAgent.run(null)')), { ok: false, error: 'page error' });
  g.sandbox.console.error = orig;
  assert.deepEqual(plain(await g.run('chessAgent.run(undefined)')), { ok: false, error: 'page error' });
});

test('event log: move entries for both seats with ms, undo entry, over entry', () => {
  const { g, env } = agent(0);
  g.run('app.running = 1500');
  g.play('e2e4');
  g.play('e7e5');
  g.run('undo()');
  g.play('e7e6');
  g.run('undo()');
  g.run('undo()');
  const ev = env().events;
  assert.deepEqual(ev.map((e) => e.n), ev.map((_, i) => i + 1));
  assert.ok(ev[0].ms >= 1500 && ev[0].ms < 5000);
  assert.deepEqual(ev[0], { n: 1, seat: 0, type: 'move', san: 'e4', uci: 'e2e4', ms: ev[0].ms });
  assert.deepEqual(ev[1], { n: 2, seat: 1, type: 'move', san: 'e5', uci: 'e7e5', ms: ev[1].ms });
  assert.equal(typeof ev[1].ms, 'number');
  assert.deepEqual(ev[2], { n: 3, seat: 1, type: 'undo', san: 'e5' });
  assert.deepEqual([ev[3].seat, ev[3].san], [1, 'e6']);
  assert.deepEqual(ev.slice(-2).map((e) => [e.seat, e.type, e.san]), [[1, 'undo', 'e6'], [0, 'undo', 'e4']]);
  const h = agent(0);
  h.g.play(...FOOLS_MATE);
  assert.deepEqual(h.env().events.at(-1), {
    n: 5, seat: null, type: 'over', result: { type: 'checkmate', winner: 'b', winnerSeat: 1 },
  });
});

test('reload mid-game keeps gameId and rev and logs one resync entry', () => {
  const a = agent(0);
  a.g.play('e2e4', 'e7e5');
  const before = a.env();
  const g = loadChess({ seed: { chess_v1: a.g.store('chess_v1') } });
  const after = plain(g.run('chessAgent.envelope()'));
  assert.equal(after.gameId, before.gameId);
  assert.equal(after.rev, before.rev);
  assert.deepEqual(after.events, [{ n: 1, seat: null, type: 'resync', ply: 2 }]);
  assert.deepEqual(plain(loadChess().run('linkEvents')), [], 'a fresh page logs nothing');
});

test('new game: fresh gameId, log reset, rev bumped', () => {
  const { g, env } = agent(0);
  g.play('e2e4');
  const before = env();
  g.run('newGameStart()');
  const after = env();
  assert.notEqual(after.gameId, before.gameId);
  assert.match(after.gameId, /^[0-9a-f]{16}$/);
  assert.deepEqual(after.events, []);
  assert.equal(after.rev, before.rev + 1);
});

test('rev bumps on move, undo, new game, endGame', () => {
  const { g } = agent(0);
  const rev = () => g.run('app.rev');
  g.play('e2e4');
  assert.equal(rev(), 1);
  g.run('undo()');
  assert.equal(rev(), 2);
  g.run('newGameStart()');
  assert.equal(rev(), 3);
  g.run('endGame({ type: "agreed", winner: null })');
  assert.equal(rev(), 4);
  assert.equal(g.saved().rev, 4);
});

test('blob without gameId loads with a fresh one and is not treated as corrupt', () => {
  const blob = (over) => JSON.stringify({
    v: 1, seats: [{ name: 'A' }, { name: 'B' }], whiteSeat: 0, moves: ['e2e4'], result: null, counted: false,
    settings: { autoRotate: false }, ...over,
  });
  const g = loadChess({ seed: { chess_v1: blob({}) } });
  assert.equal(g.alerts.length, 0);
  assert.equal(g.run('app.rev'), 0);
  assert.match(g.run('app.gameId'), /^[0-9a-f]{16}$/);
  const bad = loadChess({ seed: { chess_v1: blob({ gameId: 'XYZ', rev: '7' }) } });
  assert.equal(bad.alerts.length, 0);
  assert.match(bad.run('app.gameId'), /^[0-9a-f]{16}$/);
  assert.equal(bad.run('app.rev'), 7);
  const ok = loadChess({ seed: { chess_v1: blob({ gameId: '0123456789abcdef', rev: 3 }) } });
  assert.equal(ok.run('app.gameId'), '0123456789abcdef');
  assert.equal(ok.run('app.rev'), 3);
});

test('UI guards: with linkBlocksInput() true, tapSquare/choosePromo/resign/offerDraw/claimDraw do nothing', () => {
  const g = loadChess();
  let asked = 0;
  g.sandbox.confirm = () => { asked += 1; return true; };
  g.play(...THREEFOLD);
  g.run('linkBlocksInput = () => true');
  g.run('tapSquare(52)');
  assert.equal(g.run('selected'), null);
  g.run('pendingPromo = { from: 8, to: 0 }');
  g.run('choosePromo("q")');
  assert.equal(g.run('game.moves.length'), THREEFOLD.length);
  g.run('pendingPromo = null');
  g.run('resign()');
  g.run('offerDraw()');
  g.run('claimDraw()');
  assert.equal(asked, 0);
  assert.equal(g.run('app.result'), null);
  g.run('linkBlocksInput = () => false');
  g.run('claimDraw()');
  assert.equal(g.run('app.result.type'), 'threefold');
});

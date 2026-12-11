// Game-end rules: mate, stalemate, dead positions, repetition, 50/75-move.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChess, FOOLS_MATE } from './chess-fixtures.mjs';

const j = JSON.stringify;
const { run, play, saved, el } = loadChess();
// "type:winner|claims" for a position (reps = times it has occurred).
const verdict = (fen, reps = 1) => run(`(() => {
  const v = evaluate(parseFEN(${j(fen)}), ${reps});
  return (v.end ? v.end.type + ':' + v.end.winner : 'none') + '|' + v.claims.join(',');
})()`);

test('checkmate and stalemate', () => {
  assert.equal(verdict('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3'), 'checkmate:b|');
  assert.equal(verdict('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'), 'stalemate:null|');
  assert.equal(verdict('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'), 'none|');
});

test('insufficient material: only dead positions end the game', () => {
  for (const fen of [
    '4k3/8/8/8/8/8/8/4K3 w - - 0 1',
    '4k3/8/8/8/8/8/8/2B1K3 w - - 0 1',
    '4k3/8/8/8/8/8/8/1N2K3 w - - 0 1',
    '4kb2/8/8/8/8/8/8/2B1K3 w - - 0 1', // bishops on the same square colour
  ]) assert.equal(verdict(fen), 'insufficient:null|', fen);
  for (const fen of [
    '2b1k3/8/8/8/8/8/8/2B1K3 w - - 0 1', // opposite-colour bishops can still mate
    '4k3/8/8/8/8/8/8/1N1NK3 w - - 0 1',
    '4kn2/8/8/8/8/8/8/1N2K3 w - - 0 1',
    '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1',
    '4k3/8/8/8/8/8/8/3RK3 w - - 0 1',
  ]) assert.equal(verdict(fen), 'none|', fen);
});

test('50-move and repetition draws are claimable, 75-move and fivefold are automatic', () => {
  const fen = (half) => `4k3/8/8/8/8/8/R7/4K3 w - - ${half} 80`;
  assert.equal(verdict(fen(99)), 'none|');
  assert.equal(verdict(fen(100)), 'none|fifty');
  assert.equal(verdict(fen(149)), 'none|fifty');
  assert.equal(verdict(fen(150)), 'seventyfive:null|');
  assert.equal(verdict(fen(100), 3), 'none|threefold,fifty');
  assert.equal(verdict(fen(0), 2), 'none|');
  assert.equal(verdict(fen(0), 3), 'none|threefold');
  assert.equal(verdict(fen(0), 5), 'fivefold:null|');
  // Mate on the 75th move still counts as mate.
  assert.equal(verdict('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 150 3'), 'checkmate:b|');
});

test('repetition key counts en passant only when the capture is legal', () => {
  const key = (fen) => run(`(() => { const s = parseFEN(${j(fen)}); return positionKey(s, legalMoves(s)); })()`);
  const base = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1';
  assert.equal(key(base), key(base.replace(' e3 ', ' - ')), 'no black pawn can take on e3');
  const live = 'rnbqkbnr/pppp1ppp/8/8/3pP3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 3';
  assert.notEqual(key(live), key(live.replace(' e3 ', ' - ')), 'dxe3 is legal');
});

test('fool\'s mate ends the game, writes the result and counts the win once', () => {
  play(...FOOLS_MATE);
  assert.equal(run('app.result.type'), 'checkmate');
  assert.equal(run('app.result.winner'), 'b');
  assert.equal(run('game.sans.join(" ")'), 'f3 e5 g4 Qh4#');
  const blob = saved();
  assert.equal(blob.counted, true);
  assert.equal(blob.seats[0].losses, 1, 'Mase had white and lost');
  assert.equal(blob.seats[1].wins, 1);
  assert.equal(el('gameOver').hidden, false);
});

test('threefold is claimable via the button; fivefold ends the game by itself', () => {
  const { run: r, play: p, el: e, saved: s } = loadChess();
  const shuffle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
  p(...shuffle, ...shuffle);
  assert.equal(r('evaluateGame(game).claims.join()'), 'threefold');
  assert.equal(r('app.result'), null, 'claimable, not automatic');
  assert.equal(e('claimBtn').hidden, false);
  assert.match(e('claimBtn').textContent, /threefold/);
  r('claimDraw()');
  assert.equal(r('app.result.type'), 'threefold');
  assert.equal(s().seats[0].draws, 1);
  assert.equal(s().seats[1].draws, 1);

  const auto = loadChess();
  auto.play(...shuffle, ...shuffle, ...shuffle, ...shuffle);
  assert.equal(auto.run('app.result.type'), 'fivefold');
  assert.equal(auto.run('app.result.winner'), null);
});

test('50-move claim through the page and the claim button text', () => {
  const g = loadChess();
  g.run(`game = createGame(); game.states[0] = parseFEN('4k3/8/8/8/8/8/R7/4K3 w - - 100 80');
    game.legals[0] = legalMoves(game.states[0]); render();`);
  assert.equal(g.run('evaluateGame(game).claims.join()'), 'fifty');
  assert.match(g.el('claimBtn').textContent, /50-move/);
  g.run('claimDraw()');
  assert.equal(g.run('app.result.type'), 'fifty');
  g.run('claimDraw()');
  assert.equal(g.run('app.seats[0].draws'), 1, 'a second claim does nothing');
});

test('claimDraw with nothing to claim does nothing', () => {
  const g = loadChess();
  g.run('claimDraw()');
  assert.equal(g.run('app.result'), null);
});

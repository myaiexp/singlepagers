// Move generator correctness: perft counts through the page's own legalMoves/applyMove.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChess, perftFor, START } from './chess-fixtures.mjs';

const perft = perftFor(loadChess().run);

const CASES = [
  ['start', START, [20, 400, 8902]],
  ['kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039]],
  ['position 3', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812]],
  ['position 4', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264]],
  ['position 5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486]],
];

for (const [name, fen, counts] of CASES) {
  test(`perft ${name}`, () => {
    counts.forEach((expected, i) => assert.equal(perft(fen, i + 1), expected, `depth ${i + 1}`));
  });
}

test('FEN round-trips through parseFEN/toFEN', () => {
  const { run } = loadChess();
  for (const [, fen] of CASES) {
    assert.equal(run(`toFEN(parseFEN(${JSON.stringify(fen)}))`), fen);
  }
  const ep = 'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3';
  assert.equal(run(`toFEN(parseFEN(${JSON.stringify(ep)}))`), ep);
  assert.throws(() => run(`parseFEN('8/8 w - - 0 1')`), /bad FEN/);
});

test('UCI round-trip, and malformed UCI is rejected', () => {
  const { run } = loadChess();
  assert.equal(run(`moveToUci(moveFromUci('e7e8q'))`), 'e7e8q');
  assert.equal(run(`moveToUci(moveFromUci('g1f3'))`), 'g1f3');
  assert.equal(run(`moveFromUci('e9e4')`), null);
  assert.equal(run(`moveFromUci('e2')`), null);
});

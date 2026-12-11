// Rules edge cases and SAN: castling, en passant, promotion, disambiguation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChess } from './chess-fixtures.mjs';

const { run } = loadChess();
const j = JSON.stringify;
const ucis = (fen) => run(`legalMoves(parseFEN(${j(fen)})).map(moveToUci).join(' ')`).split(' ');
const has = (fen, uci) => ucis(fen).includes(uci);
const san = (fen, uci) => run(`moveToSAN(parseFEN(${j(fen)}), moveFromUci(${j(uci)}))`);
const after = (fen, uci) => run(`toFEN(applyMove(parseFEN(${j(fen)}), moveFromUci(${j(uci)})))`);

test('castling needs rights, empty squares and a safe king path', () => {
  const both = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  assert.ok(has(both, 'e1g1') && has(both, 'e1c1'));
  assert.ok(!has('r3k2r/8/8/8/8/8/8/R3K2R w kq - 0 1', 'e1g1'));
  assert.ok(!has('r3k2r/8/8/8/8/8/8/R2QK2R w KQkq - 0 1', 'e1c1'), 'blocked');
  assert.ok(!has('4r3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1g1'), 'out of check');
  assert.ok(!has('4r3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1c1'), 'out of check');
  assert.ok(!has('5r2/k7/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1g1'), 'through check');
  assert.ok(has('5r2/k7/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1c1'));
  assert.ok(!has('6r1/k7/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1g1'), 'into check');
  assert.ok(has('1r6/k7/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1c1'), 'b1 may be attacked');
  assert.ok(has(both.replace(' w ', ' b '), 'e8g8') && has(both.replace(' w ', ' b '), 'e8c8'));
});

test('castling moves the rook, and rights fall with king, rook and a captured rook', () => {
  const both = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  assert.equal(after(both, 'e1g1'), 'r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1');
  assert.equal(after(both, 'e1c1'), 'r3k2r/8/8/8/8/8/8/2KR3R b kq - 1 1');
  assert.equal(after(both, 'a1a2'), 'r3k2r/8/8/8/8/8/R7/4K2R b Kkq - 1 1');
  assert.equal(after(both, 'e1e2'), 'r3k2r/8/8/8/8/8/4K3/R6R b kq - 1 1');
  // A bishop takes the rook on h1: white keeps only the queenside right.
  assert.equal(after('4k3/8/8/8/8/8/6b1/R3K2R b KQ - 0 1', 'g2h1'), '4k3/8/8/8/8/8/8/R3K2b w Q - 0 2');
  // A black rook taking a8 removes black's queenside right.
  assert.equal(after('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'a1a8'), 'R3k2r/8/8/8/8/8/8/4K2R b Kk - 0 1');
});

test('en passant: legal, removes the pawn, and a horizontal pin forbids it', () => {
  const ep = 'rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3';
  assert.ok(has(ep, 'e5d6'));
  assert.equal(after(ep, 'e5d6'), 'rnbqkbnr/ppp1pppp/3P4/8/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3');
  assert.ok(!has(ep.replace(' d6 ', ' - '), 'e5d6'));
  const pinned = '7k/8/8/KPp4r/8/8/8/8 w - c6 0 1';
  assert.ok(!has(pinned, 'b5c6'), 'capturing would expose the king along rank 5');
  assert.ok(has(pinned, 'b5b6'));
  assert.equal(after('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1', 'e2e4'), '4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1');
});

test('a pawn reaching the last rank offers Q, R, B and N', () => {
  const fen = '7k/P7/8/8/8/8/8/K7 w - - 0 1';
  assert.deepEqual(ucis(fen).filter((u) => u.startsWith('a7')), ['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n']);
  assert.equal(after(fen, 'a7a8n'), 'N6k/8/8/8/8/8/8/K7 b - - 0 1');
  assert.equal(after('7K/8/8/8/8/8/p7/7k b - - 0 1', 'a2a1q'), '7K/8/8/8/8/8/8/q6k w - - 0 2');
});

test('SAN: pieces, captures, pawn captures, en passant', () => {
  assert.equal(san('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'g1f3'), 'Nf3');
  assert.equal(san('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', 'e2e4'), 'e4');
  assert.equal(san('4k3/8/8/3p4/4B3/8/8/4K3 w - - 0 1', 'e4d5'), 'Bxd5');
  assert.equal(san('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'e4d5'), 'exd5');
  assert.equal(san('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3', 'e5d6'), 'exd6');
});

test('SAN disambiguation: file, rank, and both', () => {
  assert.equal(san('4k3/8/8/8/8/8/4K3/R6R w - - 0 1', 'a1d1'), 'Rad1');
  assert.equal(san('4k3/8/8/R7/8/8/8/R3K3 w - - 0 1', 'a1a3'), 'R1a3');
  assert.equal(san('8/8/k7/8/4Q2Q/8/8/K6Q w - - 0 1', 'h4e1'), 'Qh4e1');
  // A rival that is pinned is not a rival: only one rook can really reach d1.
  assert.equal(san('4r2k/8/8/8/8/N3N3/8/4K3 w - - 0 1', 'a3c4'), 'Nc4');
  assert.equal(san('4k3/8/8/8/8/N3N3/8/4K3 w - - 0 1', 'a3c4'), 'Nac4');
});

test('SAN: promotion, castling, check and mate suffixes', () => {
  assert.equal(san('7k/P7/8/8/8/8/8/K7 w - - 0 1', 'a7a8n'), 'a8=N');
  assert.equal(san('7k/P7/8/8/8/8/8/K7 w - - 0 1', 'a7a8q'), 'a8=Q+');
  assert.equal(san('1r5k/P7/8/8/8/8/8/K7 w - - 0 1', 'a7b8q'), 'axb8=Q+');
  assert.equal(san('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1g1'), 'O-O');
  assert.equal(san('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1', 'e1c1'), 'O-O-O');
  assert.equal(san('5k2/8/8/8/8/8/8/4K2R w K - 0 1', 'e1g1'), 'O-O+');
  assert.equal(san('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR b KQkq - 1 3', 'h4h3'), 'Qh3');
  assert.equal(san('rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2', 'd8h4'), 'Qh4#');
});

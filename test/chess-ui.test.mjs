// UI wiring: tap-to-move, promotion picker, orientation, panel text, dialogs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChess, FOOLS_MATE } from './chess-fixtures.mjs';

const SQ = (name) => 'abcdefgh'.indexOf(name[0]) + (8 - Number(name[1])) * 8;
// Square name -> class list, in display order, from the rendered board.
function cells(g) {
  const out = [];
  for (const m of g.el('board').innerHTML.matchAll(/<button class="([^"]*)" aria-label="([^"]*)"/g)) {
    out.push([m[2].split(' ').pop(), m[1].split(' ')]);
  }
  return out;
}
const classes = (g, name) => cells(g).find(([n]) => n === name)[1];
const tap = (g, ...names) => names.forEach((n) => g.run(`tapSquare(${SQ(n)})`));

test('tap a piece, see its targets, tap a target to move', () => {
  const g = loadChess();
  tap(g, 'e2');
  assert.ok(classes(g, 'e2').includes('sel'));
  assert.deepEqual(cells(g).filter(([, c]) => c.includes('target')).map(([n]) => n).sort(), ['e3', 'e4']);
  tap(g, 'e4');
  assert.deepEqual(g.saved().moves, ['e2e4']);
  assert.equal(g.run('selected'), null);
  assert.ok(classes(g, 'e2').includes('last') && classes(g, 'e4').includes('last'));
  assert.equal(g.run('tip(game).turn'), 'b');
});

test('tapping again deselects; another own piece reselects; empty or enemy squares do not select', () => {
  const g = loadChess();
  tap(g, 'e2', 'e2');
  assert.equal(g.run('selected'), null);
  tap(g, 'e2', 'g1');
  assert.equal(g.run('selected'), SQ('g1'));
  tap(g, 'e5');
  assert.equal(g.run('selected'), null, 'an empty non-target square clears the selection');
  tap(g, 'e7');
  assert.equal(g.run('selected'), null, 'cannot select the opponent\'s piece');
  tap(g, 'g1', 'e7');
  assert.equal(g.run('selected'), null, 'an enemy piece that is not a target deselects');
  assert.equal(g.run('game.moves.length'), 0);
});

test('captures show a ring, and the captured piece and material lead are shown', () => {
  const g = loadChess();
  g.play('e2e4', 'd7d5');
  tap(g, 'e4');
  assert.ok(classes(g, 'd5').includes('cap') && classes(g, 'd5').includes('target'));
  assert.ok(!classes(g, 'e5').includes('cap'));
  tap(g, 'd5');
  assert.match(g.el('stripBottom').innerHTML, /\+1/);
  assert.match(g.el('stripBottom').innerHTML, /class="pc b">♟︎/);
  assert.doesNotMatch(g.el('stripTop').innerHTML, /\+1/);
  assert.match(g.el('moves').innerHTML, /1\.<\/span><span>e4 <small>0:00<\/small><\/span><span>d5 <small>/);
  assert.match(g.el('moves').innerHTML, /2\.<\/span><span class="cur">exd5/);
});

test('en passant is shown as a capture target', () => {
  const g = loadChess();
  g.play('e2e4', 'a7a6', 'e4e5', 'd7d5');
  tap(g, 'e5');
  assert.ok(classes(g, 'd6').includes('cap'));
  tap(g, 'd6');
  assert.equal(g.run('tip(game).board[' + SQ('d5') + ']'), null);
});

test('a check highlights the king and the status says so', () => {
  const g = loadChess();
  g.play('e2e4', 'f7f6', 'd1h5');
  assert.ok(classes(g, 'e8').includes('check'));
  assert.match(g.el('status').innerHTML, /Juno to move \(Black\) - check!/);
  assert.ok(!classes(g, 'e1').includes('check'));
});

// 1.h4 g5 2.hxg5 h6 3.gxh6 Nf6 4.h7 Rg8: white's h7 pawn may take g8 or push to h8.
const PROMO_LINE = ['h2h4', 'g7g5', 'h4g5', 'h7h6', 'g5h6', 'g8f6', 'h6h7', 'h8g8'];

test('promotion: the picker offers Q/R/B/N and the choice is played', () => {
  const g = loadChess();
  g.play(...PROMO_LINE);
  tap(g, 'h7', 'g8');
  assert.equal(g.run('game.moves.length'), PROMO_LINE.length, 'not played yet');
  assert.equal(g.el('promo').hidden, false);
  const html = g.el('promoChoices').innerHTML;
  for (const k of ['q', 'r', 'b', 'n']) assert.match(html, new RegExp(`choosePromo\\('${k}'\\)`));
  assert.match(html, /class="pc w"/);
  tap(g, 'a2');
  assert.equal(g.run('selected'), SQ('h7'), 'taps are ignored while the picker is open');
  g.run("choosePromo('n')");
  assert.equal(g.run('game.moves[game.moves.length - 1]'), 'h7g8n');
  assert.match(g.run('game.sans[game.sans.length - 1]'), /^hxg8=N/);
  assert.equal(g.run('tip(game).board[' + SQ('g8') + ']'), 'N');
  assert.equal(g.el('promo').hidden, true);
});

test('promotion can be cancelled, and a stray choice does nothing', () => {
  const g = loadChess();
  g.run("choosePromo('q')");
  g.play(...PROMO_LINE);
  tap(g, 'h7', 'h8');
  assert.equal(g.el('promo').hidden, false);
  g.run('cancelPromo()');
  assert.equal(g.el('promo').hidden, true);
  assert.equal(g.run('game.moves.length'), PROMO_LINE.length);
  assert.equal(g.run('selected'), SQ('h7'), 'the piece stays selected');
  tap(g, 'h8');
  g.run("choosePromo('q')");
  assert.equal(g.run('game.moves[game.moves.length - 1]'), 'h7h8q');
});

test('flip board and auto-rotate decide which side is at the bottom', () => {
  const g = loadChess();
  const first = () => cells(g)[0][0];
  assert.equal(first(), 'a8');
  g.run('flipBoard()');
  assert.equal(first(), 'h1');
  g.run('flipBoard()');
  g.sandbox.document.getElementById('autoRotate').checked = false;
  g.run('toggleAutoRotate(true)');
  assert.equal(g.saved().settings.autoRotate, true);
  assert.equal(g.el('autoRotate').checked, true);
  assert.equal(first(), 'a8', 'white to move');
  g.play('e2e4');
  assert.equal(first(), 'h1', 'black to move rotates the board');
  g.run('flipBoard()');
  assert.equal(first(), 'a8', 'manual flip inverts the auto-rotation');
  g.run('toggleAutoRotate(false)');
  assert.equal(g.saved().settings.autoRotate, false);
  assert.match(g.el('stripTop').innerHTML, /Mase/, 'white is now on top');
});

test('rank and file labels and the filled glyph set with the text-presentation selector', () => {
  const g = loadChess();
  const html = g.el('board').innerHTML;
  assert.equal([...html.matchAll(/class="lab rk"/g)].length, 8);
  assert.equal([...html.matchAll(/class="lab fl"/g)].length, 8);
  assert.equal([...html.matchAll(/class="pc [wb]">[♚♛♜♝♞♟]︎<\/span>/g)].length, 32);
  assert.doesNotMatch(html, /[♔♕♖♗♘♙]/);
});

test('names are tappable, trimmed and escaped; the tally stays with the seat', () => {
  const g = loadChess({ seed: { chess_v1: JSON.stringify({
    v: 1, seats: [{ name: 'Mase', wins: 3, draws: 1, losses: 2 }, { name: 'Juno', wins: 2, draws: 1, losses: 3 }],
    whiteSeat: 0, moves: [], result: null, counted: false, settings: {} }) } });
  g.sandbox.prompt = () => '  <b onclick=1>x</b>  ';
  g.run('renameSeat(0)');
  for (const id of ['stripTop', 'stripBottom', 'stats', 'status']) {
    assert.doesNotMatch(g.el(id).innerHTML, /<b /, id);
  }
  assert.match(g.el('stats').innerHTML, /&lt;b onclick=1&gt;x&lt;\/b&gt;/);
  assert.match(g.el('stats').innerHTML, /<td>3<\/td><td>1<\/td><td>2<\/td>/);
  assert.equal(g.saved().seats[0].wins, 3);
  g.sandbox.prompt = () => null;
  g.run('renameSeat(1)');
  g.sandbox.prompt = () => '   ';
  g.run('renameSeat(1)');
  assert.equal(g.run('app.seats[1].name'), 'Juno');
  g.sandbox.prompt = () => 'x'.repeat(50);
  g.run('renameSeat(1)');
  assert.equal(g.run('app.seats[1].name.length'), 20);
});

test('resign and offer draw ask for confirmation by name', () => {
  const g = loadChess();
  const asked = [];
  g.sandbox.confirm = (m) => { asked.push(m); return false; };
  g.run('offerDraw()');
  g.run('resign()');
  assert.match(asked[0], /Mase offers a draw[\s\S]*Juno, do you accept/);
  assert.match(asked[1], /^Mase, resign/);
  assert.equal(g.run('app.result'), null);
  g.sandbox.confirm = () => true;
  g.run('offerDraw()');
  assert.equal(g.run('app.result.type'), 'agreed');
  g.run('resign()');
  g.run('offerDraw()');
  assert.equal(g.run('app.result.type'), 'agreed', 'a finished game cannot be resigned');
  const r = loadChess();
  r.sandbox.confirm = () => true;
  r.run('resign()');
  assert.equal(r.run('app.result.type'), 'resign');
  assert.equal(r.run('app.result.winner'), 'b');
  assert.equal(r.saved().seats[1].wins, 1);
});

test('the game-over overlay names the result, can be dismissed, and New game hides it', () => {
  const g = loadChess();
  g.play(...FOOLS_MATE);
  assert.equal(g.el('gameOver').hidden, false);
  assert.equal(g.el('gameOverText').innerHTML, 'Checkmate - Juno wins');
  assert.equal(g.el('undoBtn').disabled, true);
  assert.equal(g.el('resignBtn').disabled, true);
  g.run('tapSquare(' + SQ('a2') + ')');
  assert.equal(g.run('selected'), null, 'the board is locked');
  g.run('dismissOverlay()');
  assert.equal(g.el('gameOver').hidden, true);
  g.run('newGame()');
  assert.equal(g.el('gameOver').hidden, true);
  assert.equal(g.el('undoBtn').disabled, true, 'nothing to undo in a new game');
  assert.match(g.el('status').innerHTML, /Juno to move \(White\)/, 'Juno has white in game two');
  g.play('e2e4');
  assert.equal(g.el('undoBtn').disabled, false);
});

test('every result type has its own wording', () => {
  const g = loadChess();
  const say = (type, winner) => g.run(`resultText({ type: ${JSON.stringify(type)}, winner: ${JSON.stringify(winner)} })`);
  assert.equal(say('resign', 'w'), 'Mase wins - Juno resigned');
  assert.match(say('stalemate', null), /Stalemate/);
  assert.match(say('insufficient', null), /insufficient material/);
  assert.match(say('fivefold', null), /fivefold/);
  assert.match(say('seventyfive', null), /75-move/);
  assert.match(say('threefold', null), /threefold/);
  assert.match(say('fifty', null), /50-move/);
  assert.match(say('agreed', null), /agreement/);
});

test('the move list and tally render for a loaded game, and the checkbox follows the setting', () => {
  const g = loadChess({ seed: { chess_v1: JSON.stringify({
    v: 1, seats: [{ name: 'A', wins: 0, draws: 0, losses: 0 }, { name: 'B', wins: 0, draws: 0, losses: 0 }],
    whiteSeat: 1, moves: ['e2e4', 'e7e5', 'g1f3'], result: null, counted: false, settings: { autoRotate: true } }) } });
  assert.equal(g.el('autoRotate').checked, true);
  assert.match(g.el('moves').innerHTML, /2\.<\/span><span class="cur">Nf3 <small>0:00<\/small><\/span><span><\/span>/);
  assert.match(g.el('status').innerHTML, /A to move \(Black\)/);
});

// Graze board: the cached cell layer, small-cell rendering and snake drawing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch, captureCreated } from './dom-stub.mjs';
import { loadGraze, gameExpr, recordingCanvas } from './graze-fixtures.mjs';

const json = (run, expr) => JSON.parse(run(`JSON.stringify(${expr})`));
const el = (g, id) => g.elements.get(id);

// A page whose created canvases (the board's cell layer) are recorded.
function loadRecorded(opts = {}) {
  let created;
  const g = loadGraze({ ...opts, patch(sb) { created = captureCreated(sb, (c) => recordingCanvas(c)); if (opts.patch) opts.patch(sb); } });
  const layers = created.filter((c) => c.tag === 'canvas');
  assert.equal(layers.length, 1, 'one offscreen layer');
  return { g, layer: layers[0].el.getContext('2d'), board: recordingCanvas(el(g, 'board')) };
}

// The fillRects of the layer's most recent full redraw (it starts at a clearRect).
const lastDraw = (ctx) => {
  const at = ctx.calls.map((c) => c.op).lastIndexOf('clearRect');
  return ctx.calls.slice(at).filter((c) => c.op === 'fillRect');
};

test('the cell layer holds one fillRect per uneaten cell; each frame blits it and draws the snakes', () => {
  const { g, layer, board } = loadRecorded();
  g.run('tapBall(game, 0); tapBall(game, 1)');
  g.run('tick(game); tick(game)');
  g.run('renderBoard(0.5)');
  const cells = g.run('remainingCells(game)');
  assert.equal(lastDraw(layer).length, cells);
  assert.equal(board.ops('fillRect').length, 0, 'the board itself draws no cells');
  assert.equal(board.ops('drawImage').length, 1);
  const labels = board.ops('fillText');
  assert.equal(labels.length, g.run('game.active.length'));
  assert.deepEqual(labels.map((c) => c.args[0]).sort(), json(g.run, 'game.active.map((s) => String(s.count))').sort());
  assert.equal(board.ops('stroke').length, 2 * labels.length, 'outline and body per snake');
});

test('the layer is redrawn only when a cell was eaten, on resize and on level start', () => {
  const { g, layer, board } = loadRecorded();
  const draws = () => layer.ops('clearRect').length;
  g.run('renderBoard(0)');
  const base = draws();
  g.run('renderBoard(0.3); renderBoard(0.6)');
  assert.equal(draws(), base, 'no new eaten cells, no redraw');
  assert.equal(board.ops('drawImage').length >= 3, true, 'but every frame blits');
  g.run('game.cells[game.cells.findIndex((c) => c !== -1)] = -1; game.eaten++; renderBoard(0)');
  assert.equal(draws(), base + 1);
  g.run('sizeCanvas(); renderBoard(0)');
  assert.equal(draws(), base + 2, 'resize');
  g.run('restartLevel()');
  assert.equal(draws(), base + 3, 'level start');
  g.run('game = newGame(LEVELS[1]); renderBoard(0)');
  assert.equal(draws(), base + 4, 'a different game');
});

test('eating a cell bumps game.eaten and the next frame redraws the layer', () => {
  const { g, layer } = loadRecorded();
  g.run(`game = ${gameExpr(['rrr'], [[['r', 3]]])}; levelIndex = 0; prevBodies = new Map(); sizeCanvas(); renderBoard(0)`);
  const before = layer.ops('clearRect').length;
  g.run('tapBall(game, 0)');
  for (let i = 0; i < 30 && g.run('game.eaten') === 0; i++) g.run('tick(game)');
  assert.equal(g.run('game.eaten'), 1);
  g.run('renderBoard(0)');
  assert.equal(layer.ops('clearRect').length, before + 1);
});

test('small cells drop the gap; large cells keep a one-device-pixel gap', () => {
  const { g, layer } = loadRecorded({ patch(s) { s.devicePixelRatio = 2; } });
  el(g, 'stage').clientWidth = 40; // 40 / (w + 2) is well under 6 css px
  g.run('sizeCanvas(); renderBoard(0)');
  assert.ok(g.run('cell') < 6);
  const edges = lastDraw(layer);
  const a = edges[0].args;
  const b = edges[1].args; // the next cell on the row, or the next row's first
  if (a[1] === b[1]) assert.equal(a[0] + a[2], b[0], 'adjacent cells touch');
  el(g, 'stage').clientWidth = 4000;
  el(g, 'stage').clientHeight = 4000;
  g.run('sizeCanvas(); renderBoard(0)');
  assert.ok(g.run('cell') > 6);
  const big = lastDraw(layer);
  const c = g.run('cell');
  for (const r of big.slice(0, 20)) assert.ok(r.args[2] <= c && r.args[2] >= c - 1.5, `gap about one device pixel, width ${r.args[2]} of ${c}`);
});

test('snakes are at least 6px wide, heads 18px across with an 11px count, and the body shrinks with the count', () => {
  const { g, board } = loadRecorded();
  g.run(`game = ${gameExpr(['rrrrrrrrrrrrrrrrrrrrrrrrrrrrrr'], [[['r', 30]]])}; levelIndex = 0; prevBodies = new Map()`);
  el(g, 'stage').clientWidth = 100; // tiny cells
  g.run('sizeCanvas()');
  assert.ok(g.run('cell') < 4);
  g.run('tapBall(game, 0); for (let i = 0; i < 40; i++) tick(game); game.active[0].count = 20; renderBoard(0)');
  assert.ok(g.run('els.board.getContext("2d").lineWidth') >= 6, 'body at least 6px wide');
  const arcs = board.ops('arc');
  assert.ok(arcs.every((c) => c.args[2] >= 9), 'head radius at least 9 (18px across)');
  assert.match(String(g.run('(() => { const c = els.board.getContext("2d"); return c.font; })()')), /bold 11px monospace/);
  assert.equal(g.run('visibleBody(game.active[0]).length'), 14);
  g.run('game.active[0].count = 4');
  assert.equal(g.run('visibleBody(game.active[0]).length'), 6);
  g.run('game.active[0].count = 0');
  assert.equal(g.run('visibleBody(game.active[0]).length'), 3);
  assert.equal(g.run('snakePoints(game.active[0], 1).length'), 3);
});

test('head labels are black on light colours and white on dark ones', () => {
  const g = loadGraze();
  assert.equal(g.run('inkFor("#facc15")'), '#000');
  assert.equal(g.run('inkFor("#2563eb")'), '#fff');
  assert.match(g.run('shade("#ffffff", 0.5)'), /rgb\(128,128,128\)/);
});

test('snake heads are interpolated between the previous and current body', () => {
  const g = loadGraze();
  g.run(`game = ${gameExpr(['rrr'], [[['r', 3]]])}; levelIndex = 0; prevBodies = new Map(); sizeCanvas()`);
  g.run('tapBall(game, 0); frame(0); frame(70)');
  const c = g.run('cell');
  const [head] = json(g.run, 'game.active[0].body');
  const [old] = json(g.run, 'prevBodies.get(game.active[0].id)');
  assert.notDeepEqual(head, old, 'the head moved');
  const at = (a) => json(g.run, `snakePoints(game.active[0], ${a})[0]`);
  assert.deepEqual(at(0), [(old[0] + 1.5) * c, (old[1] + 1.5) * c]);
  assert.deepEqual(at(1), [(head[0] + 1.5) * c, (head[1] + 1.5) * c]);
  const mid = at(0.5);
  assert.equal(mid[0], ((old[0] + head[0]) / 2 + 1.5) * c);
  assert.equal(mid[1], ((old[1] + head[1]) / 2 + 1.5) * c);
});

test('sizeCanvas fills the stage with a fractional cell and scales the backing store by devicePixelRatio', () => {
  const { g, layer } = loadRecorded({ patch(s) { s.devicePixelRatio = 2; } });
  const stage = el(g, 'stage');
  stage.clientWidth = 400;
  stage.clientHeight = 3000;
  g.run('sizeCanvas()');
  const [w, h] = g.run('[game.w + 2, game.h + 2]');
  const c = g.run('cell');
  assert.equal(c, Math.min(400 / w, 3000 / h));
  assert.ok(Math.abs(c * w - 400) < 1e-9, 'width-limited: the picture fills the stage width');
  assert.equal(el(g, 'board').style.width, `${c * w}px`);
  assert.equal(el(g, 'board').style.height, `${c * h}px`);
  assert.equal(el(g, 'board').width, Math.round(c * w * 2));
  assert.equal(el(g, 'board').height, Math.round(c * h * 2));
  assert.equal(g.run('layer.width'), el(g, 'board').width, 'the layer matches the board backing store');
  assert.equal(g.run('layer.height'), el(g, 'board').height);
  stage.clientHeight = 100;
  g.run('sizeCanvas()');
  assert.equal(g.run('cell'), 100 / h, 'height-limited');
  dispatch(g.run('window'), 'resize');
  assert.equal(g.run('cell'), 100 / h);
  assert.ok(layer);
});

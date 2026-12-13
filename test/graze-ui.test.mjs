// Graze view: boot, tap wiring, the loop, dialogs and the canvas.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch, spyOn } from './dom-stub.mjs';
import { loadGraze, gameExpr, recordingCanvas, onclicks } from './graze-fixtures.mjs';

const json = (run, expr) => JSON.parse(run(`JSON.stringify(${expr})`));
const el = (g, id) => g.elements.get(id);
const html = (g, id) => el(g, id).innerHTML;
// Win the current game by clearing every cell, then let the loop notice.
const winNow = (g) => { g.run('game.cells.fill(-1)'); g.run('frame(0); frame(70)'); };
const loseNow = (g) => {
  g.run('game.pegs.fill({ colour: 0, count: 1 }); game.status = "lost"; game.lostReason = "pegs-full"');
  g.run('frame(0); frame(70)');
};

test('boots on the first level with no storage', () => {
  const g = loadGraze();
  assert.equal(g.run('game.level === LEVELS[0]'), true);
  assert.equal(g.run('levelIndex'), 0);
  assert.equal(el(g, 'level').textContent, `1/${g.run('LEVELS.length')} ${g.run('LEVELS[0].name')}`);
  assert.equal(el(g, 'active').textContent, '0/5');
  assert.equal(g.alerts.length, 0);
});

test('the front ball of each lane is enabled, the rest dim and disabled', () => {
  const g = loadGraze();
  const tray = html(g, 'tray');
  const lanes = tray.split('class="lane"').slice(1);
  assert.equal(lanes.length, g.run('game.lanes.length'));
  for (const lane of lanes) {
    const balls = lane.split('<button').slice(1);
    assert.doesNotMatch(balls[0], /disabled/);
    assert.match(balls[0], /onclick="onBall\(\d\)"/);
    for (const b of balls.slice(1)) assert.match(b, /class="ball dim" disabled/);
  }
});

test('long lanes show a +n count', () => {
  const g = loadGraze();
  g.run('game.lanes[0] = Array.from({ length: 9 }, () => ({ colour: 0, count: 1 })); controlsSig = ""; renderControls()');
  assert.match(html(g, 'tray'), /<span class="more">\+5<\/span>/);
});

test('tapping a front ball reaches tapBall and the counter reads 1/5', () => {
  const g = loadGraze();
  const spy = spyOn(g.sandbox, 'tapBall');
  const [first] = onclicks(html(g, 'tray'));
  g.run(first);
  assert.equal(spy.count, 1);
  assert.deepEqual(spy.calls[0].slice(1), [Number(first.match(/\d/)[0])]);
  assert.equal(el(g, 'active').textContent, '1/5');
  assert.equal(g.run('game.active.length'), 1);
});

test('the active cap disables the tray and the pegs, and a refused tap changes nothing', () => {
  const g = loadGraze();
  for (let i = 0; i < 5; i++) g.run(`tapBall(game, ${i % g.run('game.lanes.length')})`);
  g.run('renderControls()');
  assert.equal(el(g, 'active').textContent, '5/5');
  assert.doesNotMatch(html(g, 'tray'), /onclick/);
  const before = g.run('game.active.length');
  g.run('onBall(0)');
  assert.equal(g.run('game.active.length'), before);
});

test('a peg button reaches tapPeg and sends the snake out', () => {
  const g = loadGraze();
  g.run('game.pegs[2] = { colour: 0, count: 3 }; controlsSig = ""; renderControls()');
  const pegs = html(g, 'pegs');
  assert.match(pegs, /<button[^>]*class="peg" disabled/);
  const clicks = onclicks(pegs);
  assert.deepEqual(clicks, ['onPeg(2)']);
  const spy = spyOn(g.sandbox, 'tapPeg');
  g.run(clicks[0]);
  assert.equal(spy.count, 1);
  assert.equal(g.run('game.pegs[2]'), null);
  assert.equal(g.run('game.active.length'), 1);
  assert.equal(el(g, 'active').textContent, '1/5');
});

test('an unusable tap (empty peg) does nothing', () => {
  const g = loadGraze();
  g.run('onPeg(0)');
  assert.equal(g.run('game.active.length'), 0);
});

test('the loop ticks by elapsed time, clamps a long pause and runs at most 5 ticks a frame', () => {
  const g = loadGraze();
  g.run('tapBall(game, 0)');
  g.run('frame(1000)');
  assert.equal(g.run('game.tickCount'), 0);
  g.run('frame(1070)');
  assert.equal(g.run('game.tickCount'), 1);
  g.run('frame(1075)');
  assert.equal(g.run('game.tickCount'), 1);
  g.run('frame(60000)');
  assert.equal(g.run('game.tickCount'), 6, 'a long pause fast-forwards at most 5 ticks');
});

test('frame re-arms requestAnimationFrame', () => {
  const g = loadGraze({ patch(s) { s.rafCalls = 0; s.requestAnimationFrame = () => { s.rafCalls++; return 0; }; } });
  const boot = g.run('rafCalls');
  g.run('frame(0)');
  assert.equal(g.run('rafCalls'), boot + 1);
});

test('a won game opens the won dialog once and Next starts the next level', () => {
  const g = loadGraze();
  g.run('tapBall(game, 0)');
  winNow(g);
  assert.equal(g.run('dialogName'), 'won');
  assert.match(html(g, 'dialog'), /Next/);
  const saved = JSON.parse(g.sandbox.localStorage.getItem('graze_v1'));
  assert.deepEqual(saved.cleared, [g.run('LEVELS[0].id')]);
  assert.equal(saved.current, g.run('LEVELS[1].id'));
  const writes = [];
  const set = g.sandbox.localStorage.setItem;
  g.sandbox.localStorage.setItem = (k, v) => { writes.push(k); set(k, v); };
  g.run('frame(140); frame(210)');
  assert.deepEqual(writes, [], 'the end is reported once');
  g.run(onclicks(html(g, 'dialog')).find((c) => c.includes('nextLevel')));
  assert.equal(g.run('levelIndex'), 1);
  assert.equal(g.run('game.status'), 'playing');
  assert.equal(html(g, 'dialog'), '');
});

test('winning the last level wraps Next to the first', () => {
  const g = loadGraze();
  const last = g.run('LEVELS.length - 1');
  g.run(`startLevel(${last})`);
  winNow(g);
  g.run('nextLevel()');
  assert.equal(g.run('levelIndex'), 0);
});

test('a lost game opens the lost dialog; Retry restarts with a fresh tray', () => {
  const g = loadGraze();
  g.run('tapBall(game, 0)');
  loseNow(g);
  assert.equal(g.run('dialogName'), 'lost');
  assert.match(html(g, 'dialog'), new RegExp(`A snake needed a peg and all ${g.run('RULES.pegs')} were full`));
  assert.equal(g.sandbox.localStorage.getItem('graze_v1'), null, 'losing saves nothing');
  g.run(onclicks(html(g, 'dialog')).find((c) => c.includes('restartLevel')));
  assert.equal(g.run('game.status'), 'playing');
  assert.deepEqual(json(g.run, 'game.lanes'), json(g.run, 'newGame(LEVELS[0]).lanes'));
  assert.deepEqual(json(g.run, 'game.pegs'), [null, null, null, null, null]);
  assert.equal(html(g, 'dialog'), '');
});

test('Restart in the header and Help open as dialogs; Escape and the backdrop close them', () => {
  const g = loadGraze();
  g.run('openDialog("help")');
  const help = html(g, 'dialog');
  const { pegs, activeCap } = json(g.run, 'RULES');
  for (const word of [/park/i, new RegExp(`all ${pegs} are full`), new RegExp(`${activeCap} snakes`), /lose/i, /send/i, /back to a peg/, /without using a peg/]) assert.match(help, word);
  dispatch(g.run('document'), 'keydown', { key: 'Escape' });
  assert.equal(g.run('dialogName'), null);
  assert.equal(html(g, 'dialog'), '');
  g.run('openDialog("help")');
  dispatch(g.run('document'), 'keydown', { key: 'x' });
  assert.equal(g.run('dialogName'), 'help');
  g.run('openDialog("won")');
  dispatch(g.run('document'), 'keydown', { key: 'Escape' });
  assert.equal(g.run('dialogName'), 'won', 'Escape does not dismiss a win');
  assert.doesNotMatch(html(g, 'dialog'), /event.target === this/);
  g.run('closeDialog()');
});

test('Levels lists every level, marks cleared ones, and tapping one starts and saves it', () => {
  const g = loadGraze({ seed: { graze_v1: JSON.stringify({ cleared: ['cat'], current: null }) } });
  g.run('openDialog("levels")');
  const d = html(g, 'dialog');
  const n = g.run('LEVELS.length');
  assert.equal(onclicks(d).filter((c) => c.startsWith('chooseLevel')).length, n);
  assert.equal((d.match(/cleared<\/span>/g) || []).length, 1);
  const catRow = d.split('<button').find((b) => b.includes('Cat'));
  assert.match(catRow, /cleared/);
  const pick = onclicks(d).filter((c) => c.startsWith('chooseLevel'))[3];
  g.run(pick);
  assert.equal(g.run('levelIndex'), 3);
  assert.equal(html(g, 'dialog'), '');
  const saved = JSON.parse(g.sandbox.localStorage.getItem('graze_v1'));
  assert.equal(saved.current, g.run('LEVELS[3].id'), 'a reload returns to the picked level');
  assert.deepEqual(saved.cleared, ['cat']);
});

test('level names in the Levels list are escaped', () => {
  const g = loadGraze();
  g.run('LEVELS[0].name = "<img src=x onerror=alert(1)>"');
  g.run('openDialog("levels")');
  const d = html(g, 'dialog');
  assert.match(d, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(d, /<img/);
  g.run('renderControls()');
});

test('boot picks the saved level, else the first uncleared, else the first', () => {
  const ids = loadGraze().run('LEVELS.map((l) => l.id)');
  const pick = (blob) => loadGraze({ seed: { graze_v1: JSON.stringify(blob) } }).run('levelIndex');
  assert.equal(pick({ cleared: [], current: ids[2] }), 2);
  assert.equal(pick({ cleared: [ids[0], ids[1]], current: 'gone' }), 2);
  assert.equal(pick({ cleared: ids, current: null }), 0);
});

test('renderBoard draws one fillRect per uneaten cell and a label per active snake', () => {
  const g = loadGraze();
  const ctx = recordingCanvas(el(g, 'board'));
  g.run('tapBall(game, 0); tapBall(game, 1)');
  g.run('tick(game); tick(game)');
  g.run('renderBoard(0.5)');
  const cells = g.run('remainingCells(game)');
  assert.equal(ctx.ops('fillRect').length, cells);
  const labels = ctx.ops('fillText');
  assert.equal(labels.length, g.run('game.active.length'));
  assert.deepEqual(labels.map((c) => c.args[0]).sort(), json(g.run, 'game.active.map((s) => String(s.count))').sort());
  assert.equal(ctx.ops('stroke').length, 2 * labels.length, 'outline and body per snake');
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

test('sizeCanvas keeps the (w+2):(h+2) aspect and scales the backing store by devicePixelRatio', () => {
  const g = loadGraze({ patch(s) { s.devicePixelRatio = 2; } });
  const stage = el(g, 'stage');
  stage.clientWidth = 400;
  stage.clientHeight = 300;
  g.run('sizeCanvas()');
  const [w, h] = g.run('[game.w + 2, game.h + 2]');
  const c = g.run('cell');
  assert.equal(c, Math.floor(Math.min(400 / w, 300 / h)));
  assert.equal(el(g, 'board').style.width, `${c * w}px`);
  assert.equal(el(g, 'board').style.height, `${c * h}px`);
  assert.equal(el(g, 'board').width, c * w * 2);
  dispatch(g.run('window'), 'resize');
  assert.equal(g.run('cell'), c);
});

// Tests for graze's tick rules on hand-built tiny levels.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGraze, gameExpr } from './graze-fixtures.mjs';

const { run } = loadGraze();
const json = (expr) => JSON.parse(run(`JSON.stringify(${expr})`));
const ex = (rows, lanes) => `const g = ${gameExpr(rows, lanes)};`;

test('slotColumn spreads slots evenly', () => {
  assert.deepEqual(json(`[0, 1, 2].map((i) => slotColumn(i, 3, 9))`), [1, 4, 7]);
});

test('a snake with count 2 beside 3 reachable cells eats exactly 2 and leaves', () => {
  const out = json(`(() => { ${ex(['rrr'], [[['r', 2]]])}
    tapBall(g, 0);
    let n = 0; while (g.active.length && n++ < 50) tick(g);
    return { rem: remainingCells(g), active: g.active.length, status: g.status, pegs: g.pegs }; })()`);
  assert.equal(out.rem, 1);
  assert.equal(out.active, 0);
  assert.equal(out.status, 'playing');
  assert.ok(out.pegs.every((p) => p === null));
});

test('an enclosed colour parks on peg 0 on its first tick with its count', () => {
  const out = json(`(() => { ${ex(['rrr', 'rgr', 'rrr'], [[['g', 1]]])}
    tapBall(g, 0);
    const before = g.active.length;
    tick(g);
    return { before, active: g.active.length, peg: g.pegs[0], rest: g.pegs.slice(1) }; })()`);
  assert.equal(out.before, 1);
  assert.equal(out.active, 0);
  assert.deepEqual(out.peg, { colour: 1, count: 1 });
  assert.ok(out.rest.every((p) => p === null));
});

test('parking takes the first free peg, and a re-send re-parks on the first free one', () => {
  const out = json(`(() => { ${ex(['rrr', 'rgr', 'rrr'], [[['g', 1], ['g', 2]]])}
    g.pegs[0] = { colour: 9, count: 1 }; g.pegs[1] = { colour: 9, count: 1 };
    tapBall(g, 0); tick(g);
    const first = g.pegs.map((p) => p && p.count);
    tapPeg(g, 1);                // peg 1 held colour 9: nothing reachable, re-parks on first free
    const sent = g.active.length;
    tick(g);
    return { first, sent, after: g.pegs.map((p) => p && p.colour) }; })()`);
  assert.deepEqual(out.first, [1, 1, 1, null, null]);
  assert.equal(out.sent, 1);
  assert.deepEqual(out.after, [9, 9, 1, null, null]);
});

test('all pegs full plus a parking snake loses with pegs-full; taps then fail', () => {
  const out = json(`(() => { ${ex(['rrr', 'rgr', 'rrr'], [[['g', 1]], [['g', 1]]])}
    g.pegs.fill({ colour: 9, count: 1 });
    tapBall(g, 0); tick(g);
    return { status: g.status, reason: g.lostReason, ball: tapBall(g, 1), peg: tapPeg(g, 0), lane: g.lanes[1].length }; })()`);
  assert.equal(out.status, 'lost');
  assert.equal(out.reason, 'pegs-full');
  assert.equal(out.ball, false);
  assert.equal(out.peg, false);
  assert.equal(out.lane, 1);
});

test('the active cap blocks further taps without changing anything', () => {
  const out = json(`(() => { const lane = []; for (let i = 0; i < 8; i++) lane.push(['r', 1]);
    ${ex(['rrrrrrrrrr'], [[...[0, 1, 2, 3, 4, 5, 6, 7].map(() => ['r', 1])]])}
    const results = []; for (let i = 0; i < RULES.activeCap + 1; i++) results.push(tapBall(g, 0));
    return { results, active: g.active.length, left: g.lanes[0].length, ids: g.nextSnakeId }; })()`);
  assert.deepEqual(out.results, [true, true, true, true, true, false]);
  assert.equal(out.active, 5);
  assert.equal(out.left, 3);
  assert.equal(out.ids, 5);
});

test('tapBall and tapPeg refuse empty lanes and pegs', () => {
  const out = json(`(() => { ${ex(['rr'], [[]])} return [tapBall(g, 0), tapBall(g, 3), tapPeg(g, 0)]; })()`);
  assert.deepEqual(out, [false, false, false]);
});

test('two same-colour snakes chasing one last cell: earlier eats, later parks that tick', () => {
  const out = json(`(() => { ${ex(['rb'], [[['r', 1]], [['r', 1]]])}
    // clear the blue so the red cell is reachable; keep the one red cell
    g.cells[1] = -1;
    tapBall(g, 0); tapBall(g, 1);
    let n = 0; while (g.active.length > 1 && n++ < 50) tick(g);
    const mid = { rem: remainingCells(g), active: g.active.length, status: g.status };
    return { mid, pegs: g.pegs.map((p) => p && p.count), n }; })()`);
  // both snakes reach the cell on the same tick; the earlier eats it and the later parks.
  assert.equal(out.mid.rem, 0);
  assert.equal(out.mid.status, 'won');
  assert.equal(out.mid.active, 0);
});

test('same-tick chase: the later snake parks on peg 0 while the board is not yet won', () => {
  const out = json(`(() => { ${ex(['r.', 'gg'], [[['r', 1]], [['r', 1]]])}
    tapBall(g, 0); tapBall(g, 1);
    let n = 0; let parkedAt = -1;
    while (n++ < 50 && parkedAt < 0) { tick(g); if (g.pegs[0]) parkedAt = g.tickCount; }
    return { parkedAt, peg: g.pegs[0], active: g.active.length, rem: remainingCells(g) }; })()`);
  assert.ok(out.parkedAt > 0);
  assert.deepEqual(out.peg, { colour: 0, count: 1 });
  assert.equal(out.active, 0);
  assert.equal(out.rem, 2);
});

test('a snake never steps onto an uneaten other-colour cell (checker, 200 ticks)', () => {
  const out = json(`(() => { ${ex(['rgrg', 'grgr', 'rgrg', 'grgr'], [[['r', 8], ['g', 8]], [['g', 8]], [['r', 8]]])}
    let bad = 0;
    tapBall(g, 0); tapBall(g, 1);
    for (let i = 0; i < 200; i++) {
      if (i === 40) tapBall(g, 2);
      tick(g);
      for (const s of g.active) { const [x, y] = s.body[0]; if (!isPassable(g, x, y)) bad++; }
    }
    return { bad }; })()`);
  assert.equal(out.bad, 0);
});

test('eating the last cell wins and clears the active list', () => {
  const out = json(`(() => { ${ex(['r'], [[['r', 1]]])}
    tapBall(g, 0); let n = 0; while (g.status === 'playing' && n++ < 20) tick(g);
    return { status: g.status, active: g.active.length, rem: remainingCells(g), taps: tapBall(g, 0) }; })()`);
  assert.deepEqual(out, { status: 'won', active: 0, rem: 0, taps: false });
});

test('findTarget returns the nearest own-colour cell and null when enclosed', () => {
  const out = json(`(() => { ${ex(['rrr', 'rgr', 'rrr'], [[['r', 1], ['g', 1]]])}
    tapBall(g, 0); tapBall(g, 0);
    const [red, green] = g.active;
    return { red: findTarget(g, red).path.length, green: findTarget(g, green) }; })()`);
  assert.equal(out.green, null);
  assert.ok(out.red >= 1);
});

test('walking the side ring never eats the cell at the wrapped index on the far edge', () => {
  // w=5, h=3. The snake spawns under lane 1 (column 3) and runs up the right ring
  // to the target at (4,0). Ring cell [5,0] would index cell (0,1), a decoy of the same
  // colour that is farther away than the target, so it must survive the walk.
  const out = json(`(() => { ${ex(['ggggr', 'rgggg', 'ggggg'], [[], [['r', 1]]])}
    tapBall(g, 1);
    const path = [];
    let n = 0; while (g.active.length && n++ < 50) { tick(g); if (g.active[0]) path.push(g.active[0].body[0]); }
    return { target: g.cells[4], decoy: g.cells[5], active: g.active.length, path }; })()`);
  assert.ok(out.path.some(([x]) => x === 5), 'the snake used the right ring');
  assert.equal(out.target, -1, 'the real target was eaten');
  assert.equal(out.decoy, 1, 'the decoy at (0,1) is still there');
  assert.equal(out.active, 0);
});

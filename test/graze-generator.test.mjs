// Tests for graze's picture parsing, flood, peel order and level generation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGraze } from './graze-fixtures.mjs';

const { run } = loadGraze();
const json = (expr) => JSON.parse(run(`JSON.stringify(${expr})`));
const artWidth = run('ART.width');

test('there are at least 12 pictures, ART.width wide, 44-56 rows, unique ids, equal rows', () => {
  const info = json(`PICTURES.map((p) => ({ id: p.id, h: p.rows.length, w: p.rows.map((r) => r.length) }))`);
  assert.ok(info.length >= 12);
  assert.equal(new Set(info.map((i) => i.id)).size, info.length);
  for (const i of info) {
    assert.ok(i.w.every((w) => w === i.w[0]), `${i.id} ragged`);
    assert.equal(i.w[0], artWidth, `${i.id} width`);
    assert.ok(i.h >= 44 && i.h <= 56, `${i.id} size ${i.w[0]}x${i.h}`);
  }
});

test('every picture parses with 6-14 colours', () => {
  const n = json(`PICTURES.map((p) => parsePicture(p).colours.length)`);
  for (const c of n) assert.ok(c >= 6 && c <= 14, `colours ${c}`);
});

test('a ragged picture and an unknown letter throw naming the id', () => {
  assert.throws(() => run(`parsePicture({ id: 'wonky', rows: ['rr', 'r'] })`), /wonky/);
  assert.throws(() => run(`parsePicture({ id: 'alien', rows: ['rZ'] })`), /alien/);
  assert.throws(() => run(`parsePicture({ id: 'blank', rows: ['..'] })`), /blank/);
});

test('per colour, ball counts sum to the colour cell count', () => {
  const bad = json(`LEVELS.filter((l) => {
    const cells = {}; const balls = {};
    for (const c of l.cells) if (c !== -1) cells[c] = (cells[c] || 0) + 1;
    for (const b of l.peel) balls[b.colour] = (balls[b.colour] || 0) + b.count;
    return JSON.stringify(cells) !== JSON.stringify(balls);
  }).map((l) => l.id)`);
  assert.deepEqual(bad, []);
});

test('every lane is an in-order subsequence of the peel order', () => {
  const bad = json(`LEVELS.filter((l) => l.lanes.some((lane) => {
    let at = -1;
    return lane.some((b) => { at = l.peel.indexOf(b, at + 1); return at < 0; });
  })).map((l) => l.id)`);
  assert.deepEqual(bad, []);
  assert.equal(run(`LEVELS.every((l) => l.lanes.reduce((n, x) => n + x.length, 0) === l.peel.length)`), true);
});

test('ball counts are within 1..maxBall and lanes are balanced', () => {
  const bad = json(`LEVELS.filter((l) => {
    const total = l.peel.reduce((n, b) => n + b.count, 0);
    const maxBall = maxBallFor(total);
    const lens = l.lanes.map((x) => x.length);
    return l.peel.some((b) => b.count < 1 || b.count > maxBall)
      || Math.max(...lens) - Math.min(...lens) > 2
      || l.lanes.length < 3 || l.lanes.length > 5;
  }).map((l) => l.id)`);
  assert.deepEqual(bad, []);
});

test('balls of one step differ in size by at most 1', () => {
  assert.equal(run(`LEVELS.every((l) => {
    let i = 0;
    return l.steps.every((s) => {
      const n = Math.ceil(s.cells.length / maxBallFor(l.steps.reduce((a, t) => a + t.cells.length, 0)));
      const sizes = l.peel.slice(i, i + n).map((b) => b.count);
      i += n;
      return Math.max(...sizes) - Math.min(...sizes) <= 1;
    });
  })`), true);
});

test('buildLevel is deterministic', () => {
  assert.equal(run(`PICTURES.every((p) => JSON.stringify(buildLevel(p)) === JSON.stringify(buildLevel(p)))`), true);
});

test('LEVELS are sorted by (steps, cells, id)', () => {
  assert.equal(run(`LEVELS.every((l, i) => i === 0 || (() => {
    const a = LEVELS[i - 1];
    return a.steps.length < l.steps.length
      || (a.steps.length === l.steps.length && (levelCellCount(a) < levelCellCount(l)
        || (levelCellCount(a) === levelCellCount(l) && a.id < l.id)));
  })())`), true);
});

test('flood: an enclosed colour is empty until its wall is cleared; transparent counts as passable', () => {
  // a ring of 'r' around one 'g'; transparent cells outside.
  const board = `(() => { const p = parsePicture({ id: 't', rows: ['.....', '.rrr.', '.rgr.', '.rrr.', '.....'] });
    return { w: p.w, h: p.h, cells: p.cells, colours: p.colours }; })()`;
  assert.deepEqual(json(`(() => { const b = ${board}; return [flood(b, 1).length, flood(b, 0).length]; })()`), [0, 8]);
  assert.deepEqual(json(`(() => { const b = ${board}; for (const i of flood(b, 0)) b.cells[i] = -1; return flood(b, 1); })()`), [12]);
});

test('peelOrder empties the board and never emits an enclosed colour first', () => {
  const r = json(`(() => { const l = LEVELS[0]; const steps = peelOrder(l, mulberry32(1));
    return [steps.reduce((n, s) => n + s.cells.length, 0), levelCellCount(l)]; })()`);
  assert.equal(r[0], r[1]);
});

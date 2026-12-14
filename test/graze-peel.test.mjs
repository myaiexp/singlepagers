// peelOrder is one BFS per step. The old implementation, a flood of every colour on every
// step, is kept here as an oracle: both must produce identical steps (same colours, same
// cells, same RNG draws) for every picture and for large synthetic ones.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGraze } from './graze-fixtures.mjs';
import { synthRows } from './graze-synth.mjs';

const { run } = loadGraze();
const json = (expr) => JSON.parse(run(`JSON.stringify(${expr})`));

// The pre-optimisation implementation, driven through the page's own helpers.
const ORACLE = `
function oracleFlood(board, colour) {
  const { w, h, cells } = board;
  const seen = new Set();
  const region = new Set();
  const queue = [];
  const visit = (x, y) => {
    const key = (y + 1) * (w + 2) + (x + 1);
    if (seen.has(key)) return;
    seen.add(key);
    queue.push([x, y]);
  };
  for (let x = -1; x <= w; x++) { visit(x, -1); visit(x, h); }
  for (let y = -1; y <= h; y++) { visit(-1, y); visit(w, y); }
  for (let i = 0; i < queue.length; i++) {
    const [x, y] = queue[i];
    for (const [nx, ny] of neighbours(x, y)) {
      if (nx < -1 || nx > w || ny < -1 || ny > h) continue;
      const inside = nx >= 0 && nx < w && ny >= 0 && ny < h;
      const c = inside ? cells[ny * w + nx] : -1;
      if (c !== -1 && c !== colour) continue;
      if (c === colour) region.add(ny * w + nx);
      visit(nx, ny);
    }
  }
  return [...region].sort((a, b) => a - b);
}
function oraclePeel(board, rng) {
  const cells = Array.from(board.cells);
  const work = { w: board.w, h: board.h, cells };
  const steps = [];
  let left = cells.filter((c) => c !== -1).length;
  while (left > 0) {
    const options = [];
    for (let c = 0; c < board.colours.length; c++) {
      const region = oracleFlood(work, c);
      if (region.length) options.push({ colour: c, cells: region });
    }
    const pick = options[Math.floor(rng() * options.length)];
    for (const i of pick.cells) cells[i] = -1;
    left -= pick.cells.length;
    steps.push(pick);
  }
  return steps;
}
`;
run(ORACLE);

// Both implementations on one board with identically seeded RNGs, as JSON.
const both = (picExpr, seed) => json(`(() => {
  const board = parsePicture(${picExpr});
  const a = peelOrder(board, mulberry32(${seed}));
  const b = oraclePeel(board, mulberry32(${seed}));
  return { same: JSON.stringify(a) === JSON.stringify(b), steps: a.length, cells: a.reduce((n, s) => n + s.cells.length, 0) };
})()`);

test('peelOrder matches the flood-per-colour oracle for every picture', () => {
  const ids = json('PICTURES.map((p) => p.id)');
  assert.ok(ids.length > 0);
  for (let i = 0; i < ids.length; i++) {
    const r = both(`PICTURES[${i}]`, 1 + i);
    assert.ok(r.same, `${ids[i]} differs from the oracle`);
    assert.ok(r.steps > 0 && r.cells > 0);
  }
});

test('peelOrder matches the oracle on large synthetic pictures with outlines and enclosed pockets', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const rows = synthRows(seed, 44, 50);
    const r = both(`{ id: 'synth${seed}', rows: ${JSON.stringify(rows)} }`, seed * 7);
    assert.ok(r.same, `synthetic picture ${seed} differs from the oracle`);
    assert.ok(r.steps > 10, 'a real peel, not one step');
  }
});

test('peelOrder matches the oracle on odd shapes: thin, tall, mostly transparent', () => {
  const shapes = [
    synthRows(11, 3, 40, { blobs: 4, pockets: 0, gaps: 0.2 }),
    synthRows(12, 40, 3, { blobs: 4, pockets: 0, gaps: 0.2 }),
    synthRows(13, 30, 30, { blobs: 10, pockets: 4, gaps: 0.5 }),
    synthRows(14, 20, 20, { blobs: 0, pockets: 3, gaps: 0 }),
  ];
  shapes.forEach((rows, i) => {
    assert.ok(both(`{ id: 'odd${i}', rows: ${JSON.stringify(rows)} }`, 3 + i).same, `odd shape ${i}`);
  });
});

test('a pocket enclosed by one colour is peeled with that colour, in the same step', () => {
  const rows = ['.......', '.rrrrr.', '.r...r.', '.r.g.r.', '.r...r.', '.rrrrr.', '.......'];
  const steps = json(`peelOrder(parsePicture({ id: 'pocket', rows: ${JSON.stringify(rows)} }), mulberry32(1))`);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].cells.length, 16, 'the whole ring in one step, the pocket does not block it');
  assert.equal(steps[1].cells.length, 1);
});

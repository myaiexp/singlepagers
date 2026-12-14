// Timing of the two hot paths on a synthetic 44x50 multi-colour picture: the peel order
// (one BFS per step) and the snake search (typed arrays), each against the implementation
// it replaced. Times are printed; the assertions only pin identical results and
// "not slower", so a loaded machine cannot fail the run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGraze, playPeelOrder } from './graze-fixtures.mjs';
import { synthRows } from './graze-synth.mjs';

const { run } = loadGraze();
const rows = synthRows(5, 44, 50);
const ms = (f) => { const t = process.hrtime.bigint(); const out = f(); return { out, ms: Number(process.hrtime.bigint() - t) / 1e6 }; };

// The Map-based findTarget this replaced.
run(`
function oldFindTarget(game, snake) {
  const [hx, hy] = snake.body[0];
  const key = (x, y) => (y + 1) * (game.w + 2) + (x + 1);
  const parent = new Map([[key(hx, hy), null]]);
  const queue = [[hx, hy]];
  const pathTo = (x, y) => {
    const path = [];
    let k = key(x, y);
    let cur = [x, y];
    while (parent.get(k)) {
      path.unshift(cur);
      cur = parent.get(k);
      k = key(cur[0], cur[1]);
    }
    return path;
  };
  for (let i = 0; i < queue.length; i++) {
    const [x, y] = queue[i];
    for (const [nx, ny] of neighbours(x, y)) {
      if (!inRing(game, nx, ny)) continue;
      if (inGrid(game, nx, ny) && game.cells[ny * game.w + nx] === snake.colour) {
        parent.set(key(nx, ny), [x, y]);
        return { path: pathTo(nx, ny) };
      }
      if (!isPassable(game, nx, ny) || parent.has(key(nx, ny))) continue;
      parent.set(key(nx, ny), [x, y]);
      queue.push([nx, ny]);
    }
  }
  return null;
}
const realFindTarget = findTarget;
`);

test('findTarget returns the same target and path as the Map version along a full replay', () => {
  run(`LEVELS.push(buildLevel({ id: 'synth', rows: ${JSON.stringify(rows)} }))`);
  const r = JSON.parse(run(`(() => {
    const level = LEVELS[LEVELS.length - 1];
    const g = newGame(level);
    let compared = 0;
    let bad = 0;
    for (const ball of level.peel) {
      tapBall(g, g.lanes.findIndex((l) => l[0] === ball));
      let guard = 0;
      while (g.active.length && g.status === 'playing' && guard++ < 5000) {
        for (const s of g.active) {
          if (g.tickCount % 3 === 0) { compared++; if (JSON.stringify(findTarget(g, s)) !== JSON.stringify(oldFindTarget(g, s))) bad++; }
        }
        tick(g);
      }
    }
    return JSON.stringify({ compared, bad, status: g.status });
  })()`));
  assert.ok(r.compared > 1000);
  assert.equal(r.bad, 0);
  assert.equal(r.status, 'won');
});

test('timing: peelOrder and the peel-order replay on a synthetic 44x50 picture, old vs new', () => {
  const picture = `{ id: 'synth', rows: ${JSON.stringify(rows)} }`;
  const peelNew = ms(() => run(`(() => { const b = parsePicture(${picture}); return peelOrder(b, mulberry32(9)).length; })()`));
  const peelOld = ms(() => run(`(() => { const b = parsePicture(${picture}); const steps = []; const cells = Array.from(b.cells);
    const work = { w: b.w, h: b.h, cells }; let left = cells.filter((c) => c !== -1).length; const rng = mulberry32(9);
    while (left > 0) { const options = [];
      for (let c = 0; c < b.colours.length; c++) { const region = flood(work, c); if (region.length) options.push({ colour: c, cells: region }); }
      const pick = options[Math.floor(rng() * options.length)]; for (const i of pick.cells) cells[i] = -1; left -= pick.cells.length; steps.push(pick); }
    return steps.length; })()`));
  assert.equal(peelNew.out, peelOld.out, 'same number of steps');
  const index = run('LEVELS.length - 1');
  const replayNew = ms(() => playPeelOrder(run, index));
  run('findTarget = oldFindTarget');
  const replayOld = ms(() => playPeelOrder(run, index));
  run('findTarget = realFindTarget');
  assert.equal(replayNew.out.status, 'won');
  assert.equal(replayOld.out.status, 'won');
  console.log(`# graze timing (44x50, ${run('LEVELS[LEVELS.length - 1].colours.length')} colours, ${peelNew.out} peel steps, ${replayNew.out.ticks} ticks)`);
  console.log(`#   peelOrder   old ${peelOld.ms.toFixed(1)} ms  new ${peelNew.ms.toFixed(1)} ms`);
  console.log(`#   replay      old findTarget ${replayOld.ms.toFixed(1)} ms  new findTarget ${replayNew.ms.toFixed(1)} ms`);
  assert.ok(peelNew.ms < peelOld.ms, 'the one-BFS peel is faster');
  assert.ok(replayNew.ms < replayOld.ms, 'typed-array findTarget is faster');
});

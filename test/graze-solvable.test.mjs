// Every picture must be solvable in peel order, one snake at a time, without parking.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGraze, playPeelOrder } from './graze-fixtures.mjs';

const { run } = loadGraze();
const count = JSON.parse(run('LEVELS.length'));

for (let i = 0; i < count; i++) {
  const id = run(`LEVELS[${i}].id`);
  test(`${id} wins in peel order without using a peg`, () => {
    const r = playPeelOrder(run, i);
    assert.equal(r.status, 'won');
    assert.equal(r.pegUsed, false);
  });
}

test('the page boots on the first level', () => {
  assert.equal(run('game.level === LEVELS[0]'), true);
});

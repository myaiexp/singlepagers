// graze_v1 storage: a bad blob is kept and bypassed, refused writes never throw,
// and reset clears both copies.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGraze } from './graze-fixtures.mjs';

// Ids come from the shipped levels, so replacing the pictures never strands a fixture.
const [ID_A, ID_B] = loadGraze().run('LEVELS.map((l) => l.id)');

const store = (g, key) => g.sandbox.localStorage.getItem(key);
const win = (g) => { g.run('game.cells.fill(-1)'); g.run('frame(0); frame(70)'); };
const good = (over = {}) => JSON.stringify({ cleared: [ID_A], current: ID_A, ...over });

test('a fresh page writes nothing; a win writes cleared and the next level', () => {
  const g = loadGraze();
  assert.equal(store(g, 'graze_v1'), null);
  win(g);
  const saved = JSON.parse(store(g, 'graze_v1'));
  assert.deepEqual(saved, { cleared: [ID_A], current: ID_B, fast: false });
  assert.equal(store(g, 'graze_v1_recovery'), null);
  assert.equal(g.alerts.length, 0);
});

test('a win does not record the same level twice', () => {
  const g = loadGraze();
  win(g);
  g.run('restartLevel()');
  win(g);
  assert.equal(JSON.parse(store(g, 'graze_v1')).cleared.length, 1);
});

test('saved progress is read on load', () => {
  const g = loadGraze({ seed: { graze_v1: good() } });
  assert.deepEqual(g.run('progress.cleared'), [ID_A]);
  assert.equal(g.run('game.level.id'), ID_A);
});

for (const [name, raw] of [
  ['unparseable JSON', '{bad'],
  ['not an object', '42'],
  ['an array', '[]'],
  ['null', 'null'],
  ['cleared not an array', JSON.stringify({ cleared: ID_A, current: null })],
  ['cleared with a non-string', JSON.stringify({ cleared: [1], current: null })],
  ['current of the wrong type', JSON.stringify({ cleared: [], current: 7 })],
  ['current missing', JSON.stringify({ cleared: [] })],
]) {
  test(`corrupt blob (${name}) is kept, alerted once, and the win diverts to the recovery key`, () => {
    const g = loadGraze({ seed: { graze_v1: raw } });
    assert.equal(g.alerts.length, 1);
    assert.match(g.alerts[0], /graze_v1_recovery/);
    win(g);
    assert.equal(store(g, 'graze_v1'), raw, 'canonical bytes untouched');
    assert.deepEqual(JSON.parse(store(g, 'graze_v1_recovery')).cleared, [g.run('LEVELS[0].id')]);
    assert.equal(g.alerts.length, 1, 'no second alert');
    const again = loadGraze({ seed: { graze_v1: raw, graze_v1_recovery: store(g, 'graze_v1_recovery') } });
    assert.deepEqual(again.run('progress.cleared'), [g.run('LEVELS[0].id')]);
    assert.equal(again.run('levelIndex'), 1, 'resumes on the level after the win');
    assert.equal(store(again, 'graze_v1'), raw);
  });
}

test('a corrupt recovery copy too: both are left alone and the page runs in memory', () => {
  const g = loadGraze({ seed: { graze_v1: '{bad', graze_v1_recovery: '{nope' } });
  assert.equal(g.alerts.length, 1);
  assert.match(g.alerts[0], /both look corrupted/);
  win(g);
  assert.equal(g.run('dialogName'), 'won', 'still playable');
  assert.equal(g.run('progress.cleared.length'), 1);
  assert.equal(store(g, 'graze_v1'), '{bad');
  assert.equal(store(g, 'graze_v1_recovery'), '{nope');
});

test('a recovery copy that turns corrupt between writes is not overwritten', () => {
  const g = loadGraze({ seed: { graze_v1: '{bad' } });
  win(g);
  g.sandbox.localStorage.setItem('graze_v1_recovery', '{broken');
  g.run('restartLevel()');
  win(g);
  assert.equal(store(g, 'graze_v1_recovery'), '{broken');
  g.run('saveProgress()');
  assert.equal(store(g, 'graze_v1_recovery'), '{broken');
});

test('a refused setItem is caught and alerted once; the page keeps working', () => {
  const g = loadGraze({
    patch(s) {
      s.localStorage.setItem = () => { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
    },
  });
  win(g);
  assert.equal(g.alerts.length, 1);
  assert.match(g.alerts[0], /QuotaExceededError/);
  g.run('restartLevel()');
  win(g);
  assert.equal(g.alerts.length, 1);
  assert.equal(g.run('progress.cleared.length'), 1);
  g.run('nextLevel()');
  assert.equal(g.run('game.status'), 'playing');
});

test('a refused write with no error name still alerts', () => {
  const g = loadGraze({ patch(s) { s.localStorage.setItem = () => { throw null; }; } });
  win(g);
  assert.match(g.alerts[0], /storage error/);
});

test('an unreadable localStorage is treated as empty and never throws', () => {
  const g = loadGraze({ patch(s) { s.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } }; } });
  assert.equal(g.run('levelIndex'), 0);
  win(g);
  assert.equal(g.alerts.length, 1);
  g.sandbox.confirm = () => true;
  g.run('resetProgress()');
  assert.equal(g.alerts.length, 1, 'the refusal is reported once');
});

test('reset with confirm removes both keys, returns to level 1 and clears the diversion', () => {
  const g = loadGraze({ seed: { graze_v1: '{bad', graze_v1_recovery: good() } });
  g.run('startLevel(2)');
  g.sandbox.confirm = () => true;
  g.run('resetProgress()');
  assert.equal(store(g, 'graze_v1'), null);
  assert.equal(store(g, 'graze_v1_recovery'), null);
  assert.equal(g.run('levelIndex'), 0);
  assert.equal(g.run('progress.cleared.length'), 0);
  win(g);
  assert.ok(store(g, 'graze_v1'), 'writes go to the canonical key again');
  assert.equal(store(g, 'graze_v1_recovery'), null);
});

test('reset without confirm changes nothing', () => {
  const g = loadGraze({ seed: { graze_v1: good() } });
  g.run('startLevel(1)');
  g.run('resetProgress()');
  assert.equal(store(g, 'graze_v1'), good());
  assert.equal(g.run('levelIndex'), 1);
});

test('fast: a missing or non-boolean value reads as off without marking the blob corrupt', () => {
  for (const fast of [undefined, 'yes', 1, null]) {
    const raw = JSON.stringify({ cleared: [ID_A], current: ID_A, fast });
    const g = loadGraze({ seed: { graze_v1: raw } });
    assert.equal(g.alerts.length, 0);
    assert.equal(g.run('progress.fast'), false);
    assert.equal(g.run('canonicalBad'), false);
    win(g);
    assert.equal(JSON.parse(store(g, 'graze_v1')).fast, false, 'repaired on the next write');
    assert.equal(store(g, 'graze_v1_recovery'), null);
  }
});

test('fast: true is read, kept across a win, and the toggle saves at once', () => {
  const g = loadGraze({ seed: { graze_v1: good({ fast: true }) } });
  assert.equal(g.run('progress.fast'), true);
  assert.equal(g.run('tickInterval()'), g.run('RULES.tickMs / 2'));
  g.run('toggleFast()');
  assert.deepEqual(JSON.parse(store(g, 'graze_v1')), { cleared: [ID_A], current: ID_A, fast: false });
  g.run('toggleFast()');
  assert.equal(JSON.parse(store(g, 'graze_v1')).fast, true);
  win(g);
  assert.equal(JSON.parse(store(g, 'graze_v1')).fast, true);
});

test('reset progress keeps the speed preference', () => {
  const g = loadGraze({ seed: { graze_v1: good({ fast: true }) } });
  g.sandbox.confirm = () => true;
  g.run('resetProgress()');
  assert.equal(g.run('progress.fast'), true);
  assert.equal(store(g, 'graze_v1'), null);
});

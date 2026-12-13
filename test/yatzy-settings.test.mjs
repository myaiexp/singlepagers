// Settings (yatzy_settings): the dice-as-numbers switch, its persistence, and a
// stored blob that cannot be read. Same node:vm + stub-DOM harness as the other
// yatzy tests; the five dice and the switch are replaced with recording stand-ins.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPage, captureAlerts } from './dom-stub.mjs';
import { YATZY_PATH } from './pages.mjs';

function load(seed = {}) {
  const dice = Array.from({ length: 5 }, () => ({
    textContent: '', classList: { add() {}, remove() {} }, addEventListener() {},
  }));
  const switchAttrs = {};
  let alerts;
  const { sandbox, run, loadError } = loadPage(YATZY_PATH, {
    seed,
    patch(sb) {
      alerts = captureAlerts(sb);
      const qsa = sb.document.querySelectorAll.bind(sb.document);
      sb.document.querySelectorAll = (sel) => (sel === '.die' ? dice : qsa(sel));
      const byId = sb.document.getElementById.bind(sb.document);
      const sw = { setAttribute(k, v) { switchAttrs[k] = v; } };
      sb.document.getElementById = (id) => (id === 'diceNumbersSwitch' ? sw : byId(id));
    },
  });
  assert.equal(loadError, undefined, loadError && loadError.stack);
  // Show known values; init rolls nothing, so the dice still hold the placeholders.
  run('diceValues = [1, 2, 3, 4, 6]; updateDiceDisplay()');
  return { ls: sandbox.localStorage, run, faces: () => dice.map((d) => d.textContent), switchAttrs, alerts };
}

test('by default the dice show their faces and the switch reads off', () => {
  const { faces, run, switchAttrs } = load();
  assert.deepEqual(faces(), ['⚀', '⚁', '⚂', '⚃', '⚅']);
  run('showSettingsModal()');
  assert.equal(switchAttrs['aria-checked'], 'false');
});

test('the switch turns the dice into numbers at once, and back', () => {
  const { faces, run, switchAttrs } = load();
  run('toggleDiceNumbers()');
  assert.deepEqual(faces(), ['1', '2', '3', '4', '6']);
  assert.equal(switchAttrs['aria-checked'], 'true');
  run('toggleDiceNumbers()');
  assert.deepEqual(faces(), ['⚀', '⚁', '⚂', '⚃', '⚅']);
  assert.equal(switchAttrs['aria-checked'], 'false');
});

test('the choice is saved and the next load uses it', () => {
  const first = load();
  first.run('toggleDiceNumbers()');
  const saved = first.ls.getItem('yatzy_settings');
  assert.deepEqual(JSON.parse(saved), { diceNumbers: true });

  const second = load({ yatzy_settings: saved });
  assert.deepEqual(second.faces(), ['1', '2', '3', '4', '6']);
});

test('an unknown stored key survives a write', () => {
  const { ls, run } = load({ yatzy_settings: JSON.stringify({ diceNumbers: false, later: 'x' }) });
  run('toggleDiceNumbers()');
  assert.deepEqual(JSON.parse(ls.getItem('yatzy_settings')), { diceNumbers: true, later: 'x' });
});

test('an unreadable or wrong-shape blob reads as the defaults and is never overwritten', () => {
  for (const bad of ['{"diceNumbers": tr', JSON.stringify({ diceNumbers: 'yes' }), '[true]']) {
    const { ls, run, faces, alerts } = load({ yatzy_settings: bad });
    assert.deepEqual(faces(), ['⚀', '⚁', '⚂', '⚃', '⚅'], bad);
    run('toggleDiceNumbers()');
    assert.equal(ls.getItem('yatzy_settings'), bad, 'the stored blob is left as it was');
    assert.deepEqual(JSON.parse(ls.getItem('yatzy_settings_recovery')), { diceNumbers: true });
    assert.equal(alerts.length, 1, 'the player is told once');
  }
});

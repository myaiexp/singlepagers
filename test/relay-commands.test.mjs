// Unit tests for the pending-command registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommands } from '../relay/commands.mjs';

test('send delivers with an 8-byte hex id; result resolves it once', async () => {
  const c = createCommands({ timeoutMs: 1000 });
  let got;
  const p = c.send('r', { seat: 0, action: 'a' }, (ev) => { got = ev; return true; });
  assert.match(got.id, /^[0-9a-f]{16}$/);
  assert.equal(c.result('r', 'other', {}), false);
  assert.equal(c.result('r', got.id, { ok: true }), true);
  assert.deepEqual(await p, { status: 200, body: { ok: true } });
  assert.equal(c.result('r', got.id, { ok: true }), false);
  assert.equal(c.pendingId('r'), null);
});

test('busy, offline, timeout and closeAll', async () => {
  const c = createCommands({ timeoutMs: 20 });
  assert.equal((await c.send('r', {}, () => false)).body.error, 'page offline');
  const p = c.send('r', {}, () => true);
  assert.deepEqual(await c.send('r', {}, () => true), { status: 409, body: { ok: false, error: 'busy' } });
  assert.deepEqual(await p, { status: 504, body: { ok: false, error: 'page timeout' } });
  const q = c.send('r', {}, () => true);
  c.failRoom('other', 409, 'x');
  c.closeAll();
  assert.equal((await q).body.error, 'page offline');
});

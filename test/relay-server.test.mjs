// Service entry tests: spawn relay/server.mjs, check listen line, loopback binding, SIGTERM and bad config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { req } from './relay-harness.mjs';

const SERVER = fileURLToPath(new URL('../relay/server.mjs', import.meta.url));

async function freePort() {
  const s = createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

function run(env) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { out.stdout += d; });
  child.stderr.on('data', (d) => { out.stderr += d; });
  out.exit = new Promise((r) => child.on('exit', (code, signal) => r({ code, signal })));
  out.child = child;
  return out;
}

const until = async (fn) => { for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 10)); };

for (const sig of ['SIGTERM', 'SIGINT']) {
  test(`server listens on 127.0.0.1, serves /agent/ and exits 0 on ${sig}`, async () => {
    const port = await freePort();
    const p = run({ RELAY_PORT: String(port), RELAY_ORIGIN: 'https://mase.fi' });
    await until(() => p.stdout.includes('\n'));
    assert.match(p.stdout, new RegExp(`^relay listening on 127\\.0\\.0\\.1:${port} \\(origin https://mase\\.fi, boot [0-9a-f]{32}\\)\\n$`));
    const a = await req(`http://127.0.0.1:${port}/agent/`);
    assert.equal(a.status, 200);
    assert.match(a.text, /AGENT LINK RELAY/);
    p.child.kill(sig);
    assert.deepEqual(await p.exit, { code: 0, signal: null });
  });
}

test('bad or missing config exits 2 with a message', async () => {
  const port = String(await freePort());
  for (const env of [
    { RELAY_PORT: port, RELAY_ORIGIN: '' },
    { RELAY_PORT: port, RELAY_ORIGIN: 'https://mase.fi/' },
    { RELAY_PORT: port, RELAY_ORIGIN: 'not a url' },
    { RELAY_PORT: '', RELAY_ORIGIN: 'https://mase.fi' },
    { RELAY_PORT: '0', RELAY_ORIGIN: 'https://mase.fi' },
    { RELAY_PORT: '65536', RELAY_ORIGIN: 'https://mase.fi' },
    { RELAY_PORT: '80x', RELAY_ORIGIN: 'https://mase.fi' },
  ]) {
    const p = run(env);
    assert.deepEqual(await p.exit, { code: 2, signal: null }, JSON.stringify(env));
    assert.match(p.stderr, /^relay: RELAY_(PORT|ORIGIN) /);
  }
  const p = run({ RELAY_PORT: undefined, RELAY_ORIGIN: undefined });
  assert.equal((await p.exit).code, 2);
});

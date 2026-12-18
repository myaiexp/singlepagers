// The shared agent link client (connect, publish, retry, stream), run against both pages with fakes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHESS_PATH, YATZY_PATH } from './pages.mjs';
import { bootPage, response, ROOM } from './link-fakes.mjs';

const PREF = { agentSeat: 0, roomId: ROOM };
const prefSeed = (key, pref = PREF) => ({ [key]: JSON.stringify(pref) });

for (const [name, path, key] of [['chess', CHESS_PATH, 'chess_link'], ['yatzy', YATZY_PATH, 'yatzy_link']]) {
  const t = (title, fn) => test(`${name}: ${title}`, fn);
  const roomUrl = (tail = '') => `/play/rooms/${ROOM}${tail}`;
  // A command the agent (seat 0, to move) can play on this page.
  const GOOD = name === 'chess'
    ? { seat: 0, action: 'move', args: { move: 'e2e4' } }
    : { seat: 0, action: 'keep', args: { dice: [0] } };

  t('link off by default: no fetch, no EventSource at load or after play', async () => {
    const p = await bootPage(path);
    await p.nudge();
    p.run('linkRefresh()');
    await p.choose('off');
    assert.equal(p.status(), 'off');
    assert.equal(p.fetch.calls.length, 0);
    assert.equal(p.es.instances.length, 0);
  });

  t('choosing a seat creates a 32-hex room id, stores the pref, PUTs the envelope, then opens the stream', async () => {
    const p = await bootPage(path);
    p.run("linkChoose('1')");
    assert.equal(p.fetch.calls.length, 1);
    assert.equal(p.es.instances.length, 0);
    await p.tick();
    const id = p.run('link.roomId');
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.deepEqual(JSON.parse(p.store(key)), { agentSeat: 1, roomId: id });
    const [put] = p.fetch.calls;
    assert.equal(put.method, 'PUT');
    assert.equal(put.url, `/play/rooms/${id}`);
    assert.equal(put.headers['Content-Type'], 'application/json');
    assert.equal(put.json.game, name);
    assert.equal(put.json.agentSeat, 1);
    assert.equal(p.es.instances.length, 1);
    assert.equal(p.es.last().url, `/play/rooms/${id}/commands`);
    assert.equal(p.status(), 'connecting');
  });

  t('reload with a stored seat returns to the same room id and reconnects', async () => {
    const p = await bootPage(path, { seed: prefSeed(key) });
    assert.equal(p.run('link.agentSeat'), 0);
    assert.equal(p.fetch.puts()[0].url, roomUrl());
    assert.equal(p.es.last().url, roomUrl('/commands'));
    p.es.last().open();
    await p.tick();
    assert.equal(p.status(), 'linked');
  });

  t('stream open + publish 200 → linked; input blocked on the agent turn only; Nudge shown and bumps rev', async () => {
    const p = await bootPage(path);
    await p.link('0');
    assert.equal(p.status(), 'linked');
    assert.equal(p.blocked(), true);
    const html = p.el('agentLink').innerHTML;
    assert.match(html, /aria-label="Agent plays"/);
    assert.match(html, /linked/);
    assert.match(html, /Nudge/);
    const before = p.fetch.puts().length;
    const rev = p.env().rev;
    await p.nudge();
    assert.equal(p.env().rev, rev + 1);
    assert.equal(p.fetch.puts().length, before + 1);
    assert.equal(p.fetch.puts().at(-1).json.rev, rev + 1);
    // The other seat is the human's: not the agent's turn, so no block and no Nudge.
    await p.choose('1');
    p.es.last().open();
    await p.tick();
    assert.equal(p.status(), 'linked');
    assert.equal(p.blocked(), false);
    assert.doesNotMatch(p.el('agentLink').innerHTML, /Nudge/);
  });

  t('publish 401 → sign-in needed with the hub login link; no retry scheduled', async () => {
    const p = await bootPage(path, { fetchHandler: () => response(401, '{"error":"unauthorized"}') });
    await p.choose('0');
    assert.equal(p.status(), 'sign-in needed');
    assert.match(p.el('agentLink').innerHTML, /href="https:\/\/db\.mase\.fi\/login"/);
    assert.equal(p.timers.length, 0);
    assert.equal(p.es.instances.length, 0);
    await p.nudge();
    p.run('linkOnVisible()');
    // A command that reaches the handler anyway is not run and posts no result.
    p.run(`linkOnCommand(${JSON.stringify(JSON.stringify({ id: 'x', ...GOOD }))})`);
    await p.tick();
    assert.equal(p.fetch.calls.length, 1);
    assert.equal(p.run('link.seen.length'), 0);
    assert.equal(p.blocked(), false);
  });

  t('publish 500 / network error → unreachable with backoff 1s, 2s, 4s … capped at 30s; success resets', async () => {
    let mode = 'status';
    const p = await bootPage(path, {
      fetchHandler: () => { if (mode === 'throw') throw new Error('offline'); return response(mode === 'status' ? 500 : 200, 'boom'); },
    });
    await p.choose('0');
    assert.equal(p.status(), 'unreachable');
    const seen = [p.retryMs()];
    for (let i = 0; i < 6; i++) {
      if (i === 2) mode = 'throw';
      p.retry();
      await p.tick();
      seen.push(p.retryMs());
    }
    assert.deepEqual(seen, [1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    assert.equal(p.status(), 'unreachable');
    assert.ok(p.logs.warn.length >= 7);
    mode = 'ok';
    p.retry();
    await p.tick();
    assert.equal(p.timers.length, 0);
    assert.equal(p.es.instances.length, 1);
    // The backoff holds until the stream opens too: a PUT alone is not a working link.
    assert.equal(p.retryMs(), 30000);
    p.es.last().open();
    await p.tick();
    assert.equal(p.retryMs(), 0);
    assert.equal(p.status(), 'linked');
    mode = 'status';
    await p.nudge();
    assert.equal(p.status(), 'unreachable');
    assert.equal(p.retryMs(), 1000);
  });

  t('publish 413 / 400 logs the response with console.warn and shows unreachable', async () => {
    let n = 0;
    const p = await bootPage(path, {
      fetchHandler: () => {
        n += 1;
        if (n === 1) return response(413, 'body too large');
        return { ok: false, status: 400, text: () => Promise.reject(new Error('no body')) };
      },
    });
    await p.choose('0');
    assert.equal(p.status(), 'unreachable');
    assert.deepEqual(p.logs.warn.at(-1).slice(-2), [413, 'body too large']);
    p.retry();
    await p.tick();
    assert.equal(p.logs.warn.at(-1).at(-2), 400);
    assert.equal(p.logs.warn.at(-1).at(-1), '');
    assert.equal(p.status(), 'unreachable');
  });

  t('notify during an in-flight PUT coalesces into exactly one more PUT', async () => {
    const p = await bootPage(path);
    p.fetch.hold();
    p.run("linkChoose('0')");
    p.run('linkNudge()');
    p.run('linkNudge()');
    p.run('linkNotify()');
    assert.equal(p.fetch.calls.length, 1);
    p.fetch.calls[0].resolve(response(200));
    await p.tick();
    assert.equal(p.fetch.calls.length, 2);
    assert.equal(p.fetch.calls[1].json.rev, p.env().rev);
    p.fetch.calls[1].resolve(response(200));
    await p.tick();
    assert.equal(p.fetch.calls.length, 2);
    // A forced publish (tab visible) during flight is not swallowed either.
    p.fetch.hold(false);
    p.fetch.hold();
    p.run('linkOnVisible()');
    p.run('linkOnVisible()');
    p.fetch.calls[2].resolve(response(200));
    await p.tick();
    assert.equal(p.fetch.calls.length, 4);
  });

  t('an idle linked page makes no further PUTs after the first one settles (no render loop)', async () => {
    const p = await bootPage(path);
    await p.link('0');
    const n = p.fetch.calls.length;
    for (let i = 0; i < 3; i++) { p.run('linkRefresh()'); p.run('linkNotify()'); }
    await p.tick();
    assert.equal(p.fetch.calls.length, n);
  });

  if (name === 'chess') {
    t('selecting a square re-renders but does not publish an unchanged envelope', async () => {
      const p = await bootPage(path);
      await p.link('1');
      const n = p.fetch.calls.length;
      p.run("tapSquare('e2')");
      p.run("tapSquare('e2')");
      await p.tick();
      assert.equal(p.fetch.calls.length, n);
    });
  }

  t('stream error readyState 0 → connecting; readyState 2 → probe publish', async () => {
    const p = await bootPage(path);
    await p.link('0');
    const es = p.es.last();
    es.fail(0);
    assert.equal(p.status(), 'connecting');
    es.fail(0);
    assert.equal(p.status(), 'connecting');
    const n = p.fetch.puts().length;
    es.fail(2);
    await p.tick();
    // The probe waits out the backoff, so a stream that keeps failing cannot spin.
    assert.equal(p.fetch.puts().length, n);
    assert.equal(p.retryMs(), 1000);
    p.retry();
    await p.tick();
    assert.equal(p.fetch.puts().length, n + 1);
    assert.equal(p.es.instances.length, 2);
    assert.equal(p.status(), 'connecting');
    // A stale stream's events are ignored.
    es.fail(2);
    es.command(GOOD);
    await p.tick();
    assert.equal(p.fetch.puts().length, n + 1);
    assert.equal(p.fetch.results().length, 0);
  });

  t('a stream that fails fatally while every PUT succeeds backs off, and resets once it opens', async () => {
    const p = await bootPage(path);
    await p.link('0');
    const seen = [];
    for (let i = 0; i < 3; i++) {
      p.es.last().fail(2);
      await p.tick();
      seen.push(p.retryMs());
      p.retry();
      await p.tick();
    }
    assert.deepEqual(seen, [1000, 2000, 4000]);
    p.es.last().open();
    await p.tick();
    assert.equal(p.retryMs(), 0);
    assert.equal(p.status(), 'linked');
  });

  t('replaced → EventSource closed, open in another tab, no further publishes, commands ignored', async () => {
    const p = await bootPage(path);
    await p.link('0');
    const es = p.es.last();
    es.emit('replaced');
    assert.equal(es.closed, true);
    assert.equal(p.status(), 'open in another tab');
    assert.match(p.el('agentLink').innerHTML, /open in another tab/);
    const n = p.fetch.calls.length;
    await p.nudge();
    p.run('linkOnVisible()');
    es.command(GOOD);
    p.run(`linkOnCommand(${JSON.stringify(JSON.stringify({ id: 'x', ...GOOD }))})`);
    await p.tick();
    assert.equal(p.fetch.calls.length, n);
    assert.equal(p.blocked(), false);
    es.emit('replaced');
    assert.equal(p.timers.length, 0);
  });

  t('replaced while a PUT is in flight leaves no stuck in-flight flag', async () => {
    const p = await bootPage(path);
    await p.link('0');
    p.fetch.hold();
    p.run('linkPublish(true)');
    await p.tick();
    assert.equal(p.run('link.inFlight'), true);
    const held = p.fetch.calls[p.fetch.calls.length - 1];
    p.es.last().emit('replaced');
    assert.equal(p.run('link.inFlight'), false);
    held.resolve(response(200, '{}'));
    await p.tick();
    assert.equal(p.status(), 'open in another tab');
    assert.equal(p.run('link.inFlight'), false);
  });

}

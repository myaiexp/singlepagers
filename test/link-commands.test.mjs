// The shared agent link client (commands, Off, storage, resilience), run against both pages with fakes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from './dom-stub.mjs';
import { CHESS_PATH, YATZY_PATH } from './pages.mjs';
import { bootPage, response, flushAsync, ROOM } from './link-fakes.mjs';

const PREF = { agentSeat: 0, roomId: ROOM };
const prefSeed = (key, pref = PREF) => ({ [key]: JSON.stringify(pref) });

for (const [name, path, key] of [['chess', CHESS_PATH, 'chess_link'], ['yatzy', YATZY_PATH, 'yatzy_link']]) {
  const t = (title, fn) => test(`${name}: ${title}`, fn);
  const roomUrl = (tail = '') => `/play/rooms/${ROOM}${tail}`;
  // A command the agent (seat 0, to move) can play on this page.
  const GOOD = name === 'chess'
    ? { seat: 0, action: 'move', args: { move: 'e2e4' } }
    : { seat: 0, action: 'keep', args: { dice: [0] } };

  t('command: runs once, posts { id, ok, room } with the post-command envelope; duplicate id ignored', async () => {
    const p = await bootPage(path);
    // A yatzy turn starts unrolled, and keep needs dice: take the first roll.
    if (name === 'yatzy') { p.run('rollDice()'); p.settle(); }
    await p.link('0');
    p.es.last().command({ id: 'c1', ...GOOD });
    await p.tick();
    const posts = p.fetch.results();
    assert.equal(posts.length, 1);
    assert.equal(posts[0].method, 'POST');
    assert.equal(posts[0].url, `/play/rooms/${p.run('link.roomId')}/results`);
    assert.equal(posts[0].headers['Content-Type'], 'application/json');
    assert.equal(posts[0].json.id, 'c1');
    assert.equal(posts[0].json.ok, true);
    assert.equal('error' in posts[0].json, false);
    assert.deepEqual(posts[0].json.room, JSON.parse(JSON.stringify(p.env())));
    if (name === 'chess') assert.equal(posts[0].json.room.ply, 1);
    else assert.deepEqual(posts[0].json.room.state.kept, [true, false, false, false, false]);
    p.es.last().command({ id: 'c1', ...GOOD });
    await p.tick();
    assert.equal(p.fetch.results().length, 1);
    // The memory is the last 50 ids: the 51st id pushes c1 out.
    for (let i = 0; i < 50; i++) p.es.last().command({ id: `d${i}`, seat: 1, action: 'x' });
    await p.tick();
    assert.equal(p.run('link.seen.length'), 50);
    assert.equal(p.run("link.seen.includes('c1')"), false);
  });

  t('command refusal is posted with ok false and the error string', async () => {
    const p = await bootPage(path);
    await p.link('0');
    p.es.last().command({ id: 'r1', seat: 1, action: 'move', args: {} });
    await p.tick();
    const post = p.fetch.results()[0].json;
    assert.equal(post.ok, false);
    assert.equal(post.error, 'not your seat');
    assert.ok(post.room);
  });

  t('a throwing linkRun posts page error and the page keeps working', async () => {
    const p = await bootPage(path);
    await p.link('0');
    p.run("linkRun = () => { throw new Error('boom'); }");
    p.es.last().command({ id: 'b1', ...GOOD });
    p.run("linkRun = async () => undefined");
    p.es.last().command({ id: 'b2', ...GOOD });
    await p.tick();
    const [a, b] = p.fetch.results().map((c) => c.json);
    assert.deepEqual([a.ok, a.error, b.ok, b.error], [false, 'page error', false, 'page error']);
    assert.ok(p.logs.error.length >= 1);
    const n = p.fetch.puts().length;
    await p.nudge();
    assert.equal(p.fetch.puts().length, n + 1);
  });

  t('command plumbing failures are logged, never thrown', async () => {
    const p = await bootPage(path);
    await p.link('0');
    p.es.last().command('not json');
    p.fetch.handler = (c) => (c.url.endsWith('/results') ? response(500) : response(200));
    p.es.last().command({ id: 'f1', ...GOOD });
    await p.tick();
    assert.deepEqual(p.logs.warn.at(-1), ['agent link: results rejected', 500]);
    p.fetch.handler = (c) => { if (c.url.endsWith('/results')) throw new Error('down'); return response(200); };
    p.es.last().command({ id: 'f2', seat: 1, action: 'x' });
    await p.tick();
    assert.match(String(p.logs.warn.at(-1)[0]), /command failed/);
  });

  t('Off: DELETE sent with keepalive, stream closed, pref keeps the room id, input unblocked at once', async () => {
    const p = await bootPage(path);
    await p.link('0');
    const id = p.run('link.roomId');
    const es = p.es.last();
    assert.equal(p.blocked(), true);
    p.run("linkChoose('off')");
    assert.equal(p.blocked(), false);
    assert.equal(p.status(), 'off');
    assert.equal(es.closed, true);
    const del = p.fetch.calls.at(-1);
    assert.equal(del.method, 'DELETE');
    assert.equal(del.url, `/play/rooms/${id}`);
    assert.equal(del.keepalive, true);
    assert.deepEqual(JSON.parse(p.store(key)), { agentSeat: null, roomId: id });
    await p.tick();
    const n = p.fetch.calls.length;
    await p.nudge();
    assert.equal(p.fetch.calls.length, n);
    // Turning it back on returns to the same room.
    await p.choose('1');
    assert.equal(p.run('link.roomId'), id);
    // A failing DELETE is logged, not thrown.
    p.fetch.handler = () => Promise.reject(new Error('gone'));
    p.run("linkChoose('off')");
    await p.tick();
    assert.match(String(p.logs.warn.at(-1)[0]), /leave failed/);
  });

  t('input never blocked in connecting, unreachable, sign-in needed or open in another tab', async () => {
    const p = await bootPage(path);
    await p.link('0');
    assert.equal(p.blocked(), true);
    for (const status of ['connecting', 'unreachable', 'sign-in needed', 'open in another tab', 'off']) {
      p.run(`link.status = ${JSON.stringify(status)}`);
      assert.equal(p.blocked(), false, status);
    }
  });

  t('seat names are escaped in the control', async () => {
    const p = await bootPage(path);
    p.run(name === 'chess'
      ? "app.seats[0].name = '<img src=x onerror=1>'; render()"
      : "players.player1.name = '<img src=x onerror=1>'; updateUI()");
    const html = p.el('agentLink').innerHTML;
    assert.match(html, /&lt;img src=x onerror=1&gt;/);
    assert.doesNotMatch(html, /<img/);
  });

  t('unreadable pref reads as Off and is never overwritten; writes go to <key>_recovery', async () => {
    const p = await bootPage(path, { seed: { [key]: '{broken' } });
    assert.equal(p.run('link.agentSeat'), null);
    assert.equal(p.fetch.calls.length, 0);
    assert.equal(p.alerts.filter((a) => a.includes(key)).length, 1);
    await p.choose('0');
    assert.equal(p.store(key), '{broken');
    assert.equal(JSON.parse(p.store(`${key}_recovery`)).agentSeat, 0);
    await p.choose('1');
    assert.equal(JSON.parse(p.store(`${key}_recovery`)).agentSeat, 1);
    // The recovery copy going bad mid-session is left alone too.
    p.sandbox.localStorage.setItem(`${key}_recovery`, '{rot');
    await p.choose('0');
    assert.equal(p.store(`${key}_recovery`), '{rot');
    await p.choose('0');
    assert.equal(p.store(`${key}_recovery`), '{rot');
    p.sandbox.localStorage.setItem(`${key}_recovery`, JSON.stringify({ agentSeat: 0, roomId: p.run('link.roomId') }));
    const q = await bootPage(path, { seed: { [key]: '{broken', [`${key}_recovery`]: p.store(`${key}_recovery`) } });
    assert.equal(q.run('link.agentSeat'), 0);
    assert.equal(q.run('link.roomId'), p.run('link.roomId'));
    assert.equal(q.store(key), '{broken');
    // A wrong-shape blob is unreadable too.
    const r = await bootPage(path, { seed: { [key]: JSON.stringify({ agentSeat: 7, roomId: 'x' }) } });
    assert.equal(r.run('link.agentSeat'), null);
    assert.equal(r.store(key), JSON.stringify({ agentSeat: 7, roomId: 'x' }));
  });

  t('both pref copies unreadable → memory only, no write to either', async () => {
    const p = await bootPage(path, { seed: { [key]: '{a', [`${key}_recovery`]: '{b' } });
    assert.equal(p.alerts.filter((a) => a.includes(key)).length, 1);
    await p.choose('0');
    assert.equal(p.status(), 'connecting');
    await p.choose('1');
    assert.equal(p.run('link.agentSeat'), 1);
    assert.equal(p.store(key), '{a');
    assert.equal(p.store(`${key}_recovery`), '{b');
  });

  t('stats reset leaves the link pref in place', async () => {
    const p = await bootPage(path);
    await p.choose('0');
    p.sandbox.confirm = () => true;
    p.run(name === 'chess' ? 'resetStats()' : 'confirmResetStats()');
    assert.deepEqual(JSON.parse(p.store(key)), { agentSeat: 0, roomId: p.run('link.roomId') });
  });

  t('visibilitychange to visible republishes', async () => {
    const p = await bootPage(path);
    await p.link('0');
    const n = p.fetch.puts().length;
    p.sandbox.document.hidden = true;
    p.run('linkOnVisible()');
    await p.tick();
    assert.equal(p.fetch.puts().length, n);
    p.sandbox.document.hidden = false;
    dispatch(p.sandbox.document, 'visibilitychange');
    await p.tick();
    assert.equal(p.fetch.puts().length, n + 1);
  });

  t('an old browser without fetch or EventSource shows unreachable and does not throw', async () => {
    const p = await bootPage(path, { noNetwork: true, seed: prefSeed(key) });
    assert.equal(p.status(), 'unreachable');
    await p.choose('1');
    assert.equal(p.status(), 'unreachable');
    p.run('linkNotify()');
    await p.choose('off');
    assert.equal(p.status(), 'off');
  });

  t('link functions never throw into game code', async () => {
    const p = await bootPage(path);
    await p.link('0');
    p.run("linkEnvelope = () => { throw new Error('env'); }");
    p.run('linkNotify()');
    await p.tick();
    assert.ok(p.logs.error.length >= 1);
    const q = await bootPage(path);
    q.run("linkRefresh = () => { throw new Error('paint'); }");
    await q.choose('0');
    q.es.last().open();
    await q.tick();
    assert.ok(q.logs.error.some((e) => String(e[0]).includes('paint') || e[0]?.message === 'paint'));
    const r = await bootPage(path);
    r.run("linkPrefWrite = () => { throw new Error('disk'); }");
    r.run("linkChoose('0')");
    assert.ok(r.logs.error.length >= 1);
    const s = await bootPage(path, { patch(sb) { sb.document.addEventListener = () => { throw new Error('dom'); }; } }).catch((e) => e);
    assert.ok(s.logs ? s.logs.error.length >= 1 : s instanceof Error);
  });

  t('a settled publish after the link was switched meanwhile is dropped', async () => {
    const p = await bootPage(path);
    p.fetch.hold();
    p.run("linkChoose('0')");
    p.run("linkChoose('off')");
    p.fetch.calls[0].resolve(response(200));
    await p.tick();
    assert.equal(p.status(), 'off');
    assert.equal(p.es.instances.length, 0);
  });
}


test('yatzy: no publish while a roll is in flight; one publish when it settles', async () => {
  const p = await bootPage(YATZY_PATH);
  await p.link('1');
  const n = p.fetch.puts().length;
  p.run('uiRoll()');
  assert.equal(p.run('isRolling'), true);
  p.run('linkNotify()');
  await p.tick();
  assert.equal(p.fetch.puts().length, n);
  p.settle();
  await p.tick();
  assert.equal(p.fetch.puts().length, n + 1);
});

test('yatzy: the Roll button is disabled while the link blocks the agent turn', async () => {
  const p = await bootPage(YATZY_PATH);
  await p.link('0');
  assert.equal(p.el('rollBtn').disabled, true);
  await p.choose('1');
  assert.equal(p.el('rollBtn').disabled, false);
});

test('yatzy: a status change after the roll settles keeps the human scoring rows live; the agent turn offers none', async () => {
  const p = await bootPage(YATZY_PATH);
  assert.equal(/onclick="uiScore\(/.test(p.el('scorecardBody1').innerHTML), false, 'no rows before the first roll');
  p.run('rollDice()');
  p.settle();
  const live = () => /onclick="uiScore\(/.test(p.el('scorecardBody1').innerHTML);
  assert.equal(live(), true);
  await p.link('1');
  assert.equal(p.status(), 'linked');
  assert.equal(live(), true);
  await p.link('0');
  assert.equal(p.blocked(), true);
  assert.equal(live(), false);
});

test('chess: the unrelated envelope clock does not break the control cache', async () => {
  const p = await bootPage(CHESS_PATH);
  p.run('render()');
  const html = p.el('agentLink').innerHTML;
  p.run('render()');
  assert.equal(p.el('agentLink').innerHTML, html);
  await flushAsync();
});

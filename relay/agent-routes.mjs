// /agent/... handlers: usage, room reads, long-poll wait and command forwarding.
import { fail, readJson, reply } from './http-util.mjs';
import { USAGE } from './usage.mjs';

const FORWARDING = ['x-forwarded-for', 'x-real-ip', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded', 'cf-connecting-ip'];
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const BAD = [400, 'bad request'];

// Parses a bounded non-negative integer query value; absent gives the default, junk gives null.
function intParam(params, name, dflt, max = Number.MAX_SAFE_INTEGER) {
  const raw = params.get(name);
  if (raw === null) return dflt;
  if (!/^\d{1,15}$/.test(raw)) return null;
  const n = Number(raw);
  return n <= max ? n : null;
}

export function agentRoutes({ store, streams, commands, bodyCap, waitMaxMs, waiters }) {
  // Wraps a handler with the agent-surface header checks (no page Origin rule here).
  const guarded = (handler, { json = false } = {}) => async (req, res, params) => {
    const h = req.headers;
    const hosts = ['127.0.0.1', 'localhost', '[::1]'].map((n) => `${n}:${req.socket.localPort}`);
    // Sec-Fetch-Site other than 'none' is a browser request some page started.
    const browser = h['sec-fetch-site'] !== undefined && h['sec-fetch-site'] !== 'none';
    if (FORWARDING.some((k) => h[k] !== undefined) || h.origin !== undefined || browser || !hosts.includes(h.host)) {
      return fail(res, 403, 'forbidden');
    }
    if (json && !String(h['content-type'] || '').startsWith('application/json')) {
      return fail(res, 415, 'bad request');
    }
    return handler(req, res, params);
  };
  const query = (req) => new URL(req.url, 'http://relay').searchParams;

  function usage(req, res) {
    const body = Buffer.from(USAGE);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length });
    res.end(body);
  }

  function list(req, res) {
    reply(res, 200, { rooms: store.list().map(store.meta) });
  }

  function one(req, res, { id }) {
    const after = intParam(query(req), 'after', 0);
    if (after === null) return fail(res, ...BAD);
    const room = store.get(id);
    if (!room) return fail(res, 404, 'unknown room');
    reply(res, 200, store.full(room, after));
  }

  function wait(req, res) {
    const q = query(req);
    let after = intParam(q, 'after', 0);
    const timeout = intParam(q, 'timeout', 50, 50);
    if (after === null || timeout === null) return fail(res, ...BAD);
    if (q.has('boot') && q.get('boot') !== store.boot) after = 0;
    const answer = () => reply(res, 200, {
      boot: store.boot, cursor: store.cursor(), due: store.dueAfter(after).map((r) => store.full(r)),
    });
    if (timeout === 0 || store.dueAfter(after).length) return answer();
    const waiter = { release(send) {
      clearTimeout(timer);
      unsubscribe();
      waiters.delete(waiter);
      if (send) answer();
    } };
    const unsubscribe = store.onChange(() => { if (store.dueAfter(after).length) waiter.release(true); });
    const timer = setTimeout(() => waiter.release(true), Math.min(timeout * 1000, waitMaxMs));
    timer.unref();
    waiters.add(waiter);
    res.on('close', () => waiter.release(false));
  }

  async function command(req, res, { id }) {
    const g = await readJson(req, bodyCap);
    if (g.error) return fail(res, g.status, g.error);
    const b = g.value;
    const ok = isPlain(b) && (b.seat === 0 || b.seat === 1) && typeof b.action === 'string' && b.action !== ''
      && (b.args === undefined || isPlain(b.args)) && (b.gameId === undefined || typeof b.gameId === 'string')
      && (b.rev === undefined || (Number.isSafeInteger(b.rev) && b.rev >= 0));
    if (!ok) return fail(res, ...BAD);
    if (!store.get(id)) return fail(res, 404, 'unknown room');
    const cmd = { seat: b.seat, action: b.action };
    if (b.args !== undefined) cmd.args = b.args;
    if (b.gameId !== undefined) cmd.gameId = b.gameId;
    if (b.rev !== undefined) cmd.rev = b.rev;
    const out = await commands.send(id, cmd, (c) => streams.send(id, 'command', c));
    const room = store.get(id);
    reply(res, out.status, out.status === 200 && room ? { ...out.body, room: store.full(room) } : out.body);
  }

  return [
    { pattern: '/agent/', methods: { GET: guarded(usage) } },
    { pattern: '/agent/rooms', methods: { GET: guarded(list) } },
    { pattern: '/agent/rooms/:id', methods: { GET: guarded(one) } },
    { pattern: '/agent/wait', methods: { GET: guarded(wait) } },
    { pattern: '/agent/rooms/:id/commands', methods: { POST: guarded(command, { json: true }) } },
  ];
}

// /page/... handlers: publish, command stream, command results, room delete.
import { validateEnvelope } from './envelope.mjs';
import { checkPage, fail, readJson, reply } from './http-util.mjs';

export function pageRoutes({ store, streams, commands, origin, bodyCap }) {
  // Runs the header checks (and body read when json); returns null after replying on failure.
  async function guard(req, res, { mutating, json }) {
    const bad = checkPage(req, origin, { mutating, json });
    if (bad) return fail(res, bad.status, bad.error), null;
    if (!json) return {};
    const body = await readJson(req, bodyCap);
    if (body.error) return fail(res, body.status, body.error), null;
    return body;
  }

  async function put(req, res, { id }) {
    const g = await guard(req, res, { mutating: true, json: true });
    if (!g) return;
    const v = validateEnvelope(g.value);
    if (!v.ok) return fail(res, 400, v.error);
    const out = store.publish(id, v.envelope);
    if (!out.ok) return fail(res, 429, out.error);
    reply(res, 200, { ok: true, version: out.version });
  }

  async function stream(req, res, { id }) {
    if (!await guard(req, res, { mutating: false, json: false })) return;
    if (!store.get(id)) return fail(res, 404, 'unknown room');
    streams.open(id, res);
  }

  async function results(req, res, { id }) {
    const g = await guard(req, res, { mutating: true, json: true });
    if (!g) return;
    const b = g.value;
    const plain = b !== null && typeof b === 'object' && !Array.isArray(b);
    if (!plain || typeof b.id !== 'string' || commands.pendingId(id) !== b.id) {
      return fail(res, 404, 'unknown command');
    }
    const v = validateEnvelope(b.room);
    if (!v.ok) return fail(res, 400, v.error);
    const out = store.publish(id, v.envelope);
    if (!out.ok) return fail(res, 429, out.error);
    const outcome = { ok: b.ok === true };
    if (typeof b.error === 'string') outcome.error = b.error;
    commands.result(id, b.id, outcome);
    reply(res, 200, { ok: true });
  }

  async function del(req, res, { id }) {
    if (!await guard(req, res, { mutating: true, json: false })) return;
    if (!store.remove(id)) return fail(res, 404, 'unknown room');
    streams.close(id);
    commands.failRoom(id, 409, 'page offline');
    reply(res, 200, { ok: true });
  }

  return [
    { pattern: '/page/rooms/:id', methods: { PUT: put, DELETE: del } },
    { pattern: '/page/rooms/:id/commands', methods: { GET: stream } },
    { pattern: '/page/rooms/:id/results', methods: { POST: results } },
  ];
}

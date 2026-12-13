// HTTP helpers: JSON replies, capped body reading, origin/content-type checks, raw-path route matching.
import { isRoomId } from './envelope.mjs';

export function reply(res, status, obj, extra = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extra,
  });
  res.end(body);
}

export function fail(res, status, error) {
  // An early 413 may leave an unread body behind; close the connection after answering.
  reply(res, status, { ok: false, error }, status === 413 ? { Connection: 'close' } : {});
}

// Resolves { value } or { status, error }; never rejects.
export function readJson(req, cap) {
  return new Promise((resolve) => {
    const declared = Number(req.headers['content-length']);
    if (declared > cap) return resolve({ status: 413, error: 'body too large' });
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > cap) return finish({ status: 413, error: 'body too large' });
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        finish({ value: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      } catch {
        finish({ status: 400, error: 'bad request' });
      }
    });
    req.on('error', () => finish({ status: 400, error: 'bad request' }));
    req.on('close', () => finish({ status: 400, error: 'bad request' }));
  });
}

// Page-surface header checks. Returns null when fine, else { status, error }.
export function checkPage(req, origin, { mutating, json }) {
  const o = req.headers.origin;
  if (o !== undefined && o !== origin) return { status: 403, error: 'forbidden' };
  if (mutating && o !== origin) return { status: 403, error: 'forbidden' };
  if (json && !String(req.headers['content-type'] || '').startsWith('application/json')) {
    return { status: 415, error: 'bad request' };
  }
  return null;
}

// routes: [{ pattern: '/page/rooms/:id', methods: { GET: handler } }]; ':id' must be a room id.
export function matchRoute(routes, path) {
  const parts = path.split('/');
  for (const route of routes) {
    const segs = route.pattern.split('/');
    if (segs.length !== parts.length) continue;
    const params = {};
    const hit = segs.every((s, i) => {
      if (s !== ':id') return s === parts[i];
      params.id = parts[i];
      return isRoomId(parts[i]);
    });
    if (hit) return { route, params };
  }
  return null;
}

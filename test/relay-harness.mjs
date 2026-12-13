// Test helpers: start a relay on an ephemeral loopback port, plain-http request and SSE clients.
import { request } from 'node:http';
import { createRelay } from '../relay/app.mjs';

export async function startRelay(opts = {}) {
  const relay = createRelay({ origin: 'https://mase.fi', ...opts });
  await new Promise((resolve) => relay.server.listen(0, '127.0.0.1', resolve));
  const port = relay.server.address().port;
  return { url: `http://127.0.0.1:${port}`, port, relay, close: () => relay.close() };
}

// body: string/Buffer, a plain value (JSON-encoded), or an array of strings sent as chunked pieces.
export function req(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    const chunks = Array.isArray(body) ? body : null;
    let payload = chunks ? null : body;
    if (payload !== undefined && !chunks && typeof payload !== 'string' && !Buffer.isBuffer(payload)) {
      payload = JSON.stringify(payload);
    }
    if (payload !== undefined && payload !== null) h['Content-Length'] = Buffer.byteLength(payload);
    const r = request(url, { method, headers: h, agent: false }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json;
        try { json = JSON.parse(text); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, json, text });
      });
    });
    r.on('error', reject);
    if (chunks) for (const c of chunks) r.write(c);
    r.end(payload ?? undefined);
  });
}

export function openSse(url, headers = {}) {
  const out = { events: [], comments: 0, status: 0, headers: {} };
  let buf = '';
  let markClosed;
  out.closed = new Promise((resolve) => { markClosed = resolve; });
  out.ready = new Promise((resolve, reject) => {
    const r = request(url, { headers, agent: false }, (res) => {
      out.status = res.statusCode;
      out.headers = res.headers;
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (block.startsWith(':')) { out.comments += 1; continue; }
          const ev = { event: 'message', data: '' };
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) ev.event = line.slice(7);
            else if (line.startsWith('data: ')) ev.data += line.slice(6);
          }
          out.events.push(ev);
        }
      });
      res.on('close', markClosed);
      resolve(out);
    });
    r.on('error', (e) => { markClosed(); reject(e); });
    r.end();
    out.close = () => r.destroy();
  });
  return out;
}

export async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('until: timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

export const ROOM = 'a'.repeat(32);
export const ROOM2 = 'b'.repeat(32);

export function envelope(over = {}) {
  return {
    game: 'chess', gameId: 'g1', seats: [{ name: 'A' }, { name: 'B' }], agentSeat: 1, turn: 0,
    ply: 0, over: false, rev: 1, state: { fen: 'x' }, events: [], ...over,
  };
}

export const PAGE = { Origin: 'https://mase.fi', 'Content-Type': 'application/json' };

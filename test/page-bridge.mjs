// Bridge a vm-loaded page's fetch and EventSource to a real relay over node:http.
import { request } from 'node:http';
import vm from 'node:vm';

// Response factory evaluated inside the page's realm, so the page and JSON.parse see its own builtins.
const MAKE_RESPONSE = `(function (status, text) {
  return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text) };
})`;

export function bridgePage(sandbox, { relayUrl, origin = 'https://mase.fi' }) {
  const streams = new Set();
  let make = null;
  const rewrite = (url) => (String(url).startsWith('/play/') ? `${relayUrl}/page/${String(url).slice(6)}` : String(url));

  sandbox.fetch = (url, init = {}) => new Promise((resolve, reject) => {
    const method = init.method || 'GET';
    const headers = { ...(init.headers || {}) };
    if (method !== 'GET') headers.Origin = origin;
    const body = init.body === undefined ? undefined : String(init.body);
    if (body !== undefined) headers['Content-Length'] = Buffer.byteLength(body);
    const r = request(rewrite(url), { method, headers, agent: false }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        make ||= vm.runInContext(MAKE_RESPONSE, sandbox);
        resolve(make(res.statusCode, Buffer.concat(parts).toString('utf8')));
      });
    });
    r.on('error', reject);
    r.end(body);
  });

  sandbox.EventSource = class BridgedEventSource {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.handlers = new Map();
      let buf = '';
      this.req = request(rewrite(url), { headers: { Accept: 'text/event-stream' }, agent: false }, (res) => {
        if (this.readyState === 2) return res.destroy();
        if (res.statusCode !== 200) { this.readyState = 2; res.resume(); this.emit('error', {}); return; }
        this.readyState = 1;
        res.setEncoding('utf8');
        res.on('data', (d) => {
          buf += d;
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            if (block.startsWith(':')) continue;
            let type = 'message';
            let data = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event: ')) type = line.slice(7);
              else if (line.startsWith('data: ')) data += line.slice(6);
            }
            this.emit(type, { type, data });
          }
        });
        res.on('close', () => { if (this.readyState !== 2) { this.readyState = 0; this.emit('error', {}); } });
        this.emit('open', {});
      });
      this.req.on('error', () => { if (this.readyState !== 2) { this.readyState = 0; this.emit('error', {}); } });
      this.req.end();
      streams.add(this);
    }
    addEventListener(type, fn) {
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      this.handlers.get(type).push(fn);
    }
    emit(type, ev) { for (const fn of this.handlers.get(type) || []) fn(ev); }
    close() {
      this.readyState = 2;
      streams.delete(this);
      this.req.destroy();
    }
  };

  sandbox.setTimeout = (fn, ms, ...args) => setTimeout(fn, ms, ...args);
  sandbox.clearTimeout = (id) => clearTimeout(id);
  // setInterval stays the sandbox no-op so chess's clock tick never keeps the process alive.

  // Closes every open stream. Call it after the page's link is off, so no retry timer outlives the relay.
  return { closeAll() { for (const es of [...streams]) es.close(); } };
}

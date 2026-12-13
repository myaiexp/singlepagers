// Fakes for the agent link client: recording fetch, scriptable EventSource, and a loader
// that boots either page with them installed and its timers queued.

import { loadPage, stableElements, queueTimers } from './dom-stub.mjs';
import { CHESS_PATH } from './pages.mjs';

export const ROOM = 'ab12'.repeat(8);

export function response(status, body = '') {
  return { ok: status >= 200 && status < 300, status, async text() { return body; } };
}

// Records every call as { url, method, headers, body, keepalive, json }. `handler(call)` answers
// (a response, a promise of one, or a throw); default 200. `hold()` makes the next calls wait
// until the test calls call.resolve(response) / call.reject(error).
export function createFetch() {
  const calls = [];
  const api = {
    calls,
    handler: () => response(200),
    held: false,
    hold(on = true) { api.held = on; },
    puts: () => calls.filter((c) => c.method === 'PUT'),
    results: () => calls.filter((c) => c.url.endsWith('/results')),
    fn(url, init = {}) {
      const call = {
        url, method: init.method || 'GET', headers: init.headers, body: init.body, keepalive: init.keepalive,
        json: init.body ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      if (api.held) {
        return new Promise((resolve, reject) => { call.resolve = resolve; call.reject = reject; });
      }
      return Promise.resolve().then(() => api.handler(call));
    },
  };
  return api;
}

export function createEventSource() {
  const instances = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.closed = false;
      this.handlers = new Map();
      instances.push(this);
    }
    addEventListener(type, fn) {
      if (!this.handlers.has(type)) this.handlers.set(type, []);
      this.handlers.get(type).push(fn);
    }
    close() { this.closed = true; this.readyState = 2; }
    emit(type, data) { for (const fn of this.handlers.get(type) || []) fn({ type, data }); }
    open() { this.readyState = 1; this.emit('open'); }
    fail(readyState) { this.readyState = readyState; this.emit('error'); }
    command(cmd) { this.emit('command', typeof cmd === 'string' ? cmd : JSON.stringify(cmd)); }
  }
  return { instances, Ctor: FakeEventSource, last: () => instances[instances.length - 1] };
}

// Let every pending promise continuation run.
export const flushAsync = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };

// Boot a page with the fakes. Options: seed (localStorage), fetchHandler, noNetwork (leave fetch and
// EventSource undefined, as in an old browser), patch(sandbox).
export async function bootPage(path, { seed = {}, fetchHandler, noNetwork = false, patch } = {}) {
  const fetchApi = createFetch();
  if (fetchHandler) fetchApi.handler = fetchHandler;
  const sources = createEventSource();
  const alerts = [];
  const logs = { warn: [], error: [] };
  let timerApi;
  const isChess = path === CHESS_PATH;
  const page = loadPage(path, {
    seed,
    patch(s) {
      stableElements(s, { recordClasses: true });
      stableElements(s, { method: 'querySelector', recordClasses: true });
      stableElements(s, { method: 'querySelectorAll' });
      timerApi = queueTimers(s);
      s.alert = (m) => { alerts.push(String(m)); };
      s.console = { ...console, warn: (...a) => logs.warn.push(a), error: (...a) => logs.error.push(a) };
      if (!noNetwork) {
        s.fetch = fetchApi.fn;
        s.EventSource = sources.Ctor;
      }
      if (patch) patch(s);
    },
  });
  if (page.loadError) throw page.loadError;
  const { sandbox, run } = page;
  const { timers } = timerApi;
  const fire = (pred) => {
    const i = timers.findIndex(pred);
    if (i === -1) throw new Error('no such timer');
    const [t] = timers.splice(i, 1);
    t.fn(...t.args);
  };
  const api = {
    isChess, sandbox, run, fetch: fetchApi, es: sources, alerts, logs, timers, fire,
    el: (id) => sandbox.document.getElementById(id),
    store: (k) => sandbox.localStorage.getItem(k),
    status: () => run('link.status'),
    blocked: () => run('linkBlocksInput()'),
    env: () => JSON.parse(run('JSON.stringify(linkEnvelope())')),
    // Fire the 500 ms roll timers (yatzy); chess has none.
    settle() { while (timers.some((t) => t.ms === 500)) fire((t) => t.ms === 500); },
    // Fire the pending retry timer, whatever its delay.
    retry() { fire((t) => t.ms === run('link.backoffMs')); },
    retryMs: () => run('link.backoffMs'),
    async tick() { await flushAsync(); },
    // Choose a seat (or 'off') through the control handler and let the publish settle.
    async choose(value) { run(`linkChoose(${JSON.stringify(value)})`); await flushAsync(); },
    // Choose, open the stream and settle: the status ends 'linked'.
    async link(value = '0') {
      await api.choose(value);
      sources.last().open();
      await flushAsync();
    },
    // Any envelope change that goes through the page's own notify path.
    async nudge() { run('linkNudge()'); await flushAsync(); },
  };
  api.settle();
  await flushAsync();
  return api;
}

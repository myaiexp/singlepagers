// createRelay: wires store, streams, commands, route table and the sweep timer.
import { createServer } from 'node:http';
import { agentRoutes } from './agent-routes.mjs';
import { createCommands } from './commands.mjs';
import { fail, matchRoute } from './http-util.mjs';
import { pageRoutes } from './page-routes.mjs';
import { createRoomStore } from './rooms.mjs';
import { createStreams } from './stream.mjs';

export function createRelay({
  origin,
  now = Date.now,
  commandTimeoutMs = 15000,
  keepaliveMs = 20000,
  waitMaxMs = 50000,
  idleMs = 12 * 3600e3,
  maxRooms = 50,
  bodyCap = 256 * 1024,
  sweepMs = 60000,
}) {
  if (!origin) throw new Error('origin is required');
  const store = createRoomStore({ now, maxRooms, idleMs });
  const commands = createCommands({ timeoutMs: commandTimeoutMs });
  const streams = createStreams({ keepaliveMs, onState: (id, open) => store.setStreamOpen(id, open) });
  const waiters = new Set();
  const deps = { store, streams, commands, origin, bodyCap, waitMaxMs, waiters };
  const routes = [...pageRoutes(deps), ...agentRoutes(deps)];

  const server = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    const hit = matchRoute(routes, path);
    if (!hit) return fail(res, 404, 'bad request');
    const handler = hit.route.methods[req.method];
    if (!handler) return fail(res, 405, 'bad request');
    try {
      await handler(req, res, hit.params);
    } catch {
      console.error(`relay: ${req.method} ${hit.route.pattern} 500`);
      if (!res.headersSent) fail(res, 500, 'bad request');
      else res.destroy();
    }
  });

  const sweeper = setInterval(store.sweep, sweepMs);
  sweeper.unref();

  async function close() {
    clearInterval(sweeper);
    for (const w of [...waiters]) w.release(true);
    streams.closeAll();
    commands.closeAll();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  return { server, store, commands, streams, waiters, close };
}

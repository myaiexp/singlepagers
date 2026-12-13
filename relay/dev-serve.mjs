// Manual dev server: pages, /play/ and /agent/ on one loopback port.
// Usage: node relay/dev-serve.mjs [port]   (default 3561). Not run by the service or the suite.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRelay } from './app.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || 3561);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('usage: node relay/dev-serve.mjs [port]');
  process.exit(2);
}

// The browser's Origin must equal the relay's, so open the pages at exactly this host.
const origin = `http://127.0.0.1:${port}`;
const relay = createRelay({ origin });

const server = createServer(async (req, res) => {
  const [path, query] = req.url.split(/\?(.*)/s);
  if (path.startsWith('/play/')) {
    // In-process proxy: the relay sees the same request with its page path.
    req.url = `/page/${path.slice('/play/'.length)}${query ? `?${query}` : ''}`;
    return relay.server.emit('request', req, res);
  }
  if (path.startsWith('/agent/')) return relay.server.emit('request', req, res);
  // Only the repo's top-level pages, the same set the deploy hook publishes.
  const page = path === '/' ? null : /^\/([a-z0-9-]+\.html)$/.exec(path)?.[1];
  if (!page) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found\n');
  }
  try {
    const body = await readFile(join(ROOT, page));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found\n');
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`dev-serve on ${origin} (relay boot ${relay.store.boot})`);
  console.log(`  pages:  ${origin}/chess.html  ${origin}/yatzy.html`);
  console.log(`  agent:  ${origin}/agent/`);
});

const stop = () => relay.close().then(() => server.close(() => process.exit(0)));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

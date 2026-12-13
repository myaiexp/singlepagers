// Service entry: reads RELAY_PORT and RELAY_ORIGIN, listens on 127.0.0.1, closes on SIGTERM/SIGINT.
import { createRelay } from './app.mjs';

function config(env) {
  const raw = env.RELAY_PORT ?? '';
  const port = /^\d{1,5}$/.test(raw) ? Number(raw) : 0;
  if (port < 1 || port > 65535) return { error: 'RELAY_PORT must be an integer 1-65535' };
  let origin = env.RELAY_ORIGIN ?? '';
  try {
    if (new URL(origin).origin !== origin) throw new Error('not an origin');
  } catch {
    origin = '';
  }
  if (!origin) return { error: 'RELAY_ORIGIN must be an origin such as https://mase.fi (scheme and host, no path)' };
  return { port, origin };
}

const cfg = config(process.env);
if (cfg.error) {
  console.error(`relay: ${cfg.error}`);
  process.exit(2);
}

const relay = createRelay({ origin: cfg.origin });
relay.server.listen(cfg.port, '127.0.0.1', () => {
  console.log(`relay listening on 127.0.0.1:${cfg.port} (origin ${cfg.origin}, boot ${relay.store.boot})`);
});

const stop = () => { relay.close().then(() => process.exit(0)); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

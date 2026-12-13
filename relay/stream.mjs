// One SSE stream per room: open, replace, keepalive, send and close.
export function createStreams({ keepaliveMs, onState }) {
  const streams = new Map();

  function drop(id, entry) {
    clearInterval(entry.timer);
    if (streams.get(id) === entry) streams.delete(id);
  }

  function open(id, res) {
    const old = streams.get(id);
    if (old) {
      drop(id, old);
      old.res.write('event: replaced\ndata: {}\n\n');
      old.res.end();
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const entry = { res, timer: setInterval(() => res.write(': keepalive\n\n'), keepaliveMs) };
    entry.timer.unref();
    streams.set(id, entry);
    res.on('close', () => {
      const current = streams.get(id) === entry;
      drop(id, entry);
      if (current) onState(id, false);
    });
    onState(id, true);
  }

  function send(id, event, data) {
    const entry = streams.get(id);
    if (!entry) return false;
    entry.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  }

  function close(id) {
    const entry = streams.get(id);
    if (!entry) return;
    drop(id, entry);
    entry.res.end();
  }

  function closeAll() {
    for (const id of [...streams.keys()]) close(id);
  }

  return { open, send, close, closeAll };
}

// One pending command per room: delivery, timeout and result matching.
import { randomBytes } from 'node:crypto';

export function createCommands({ timeoutMs }) {
  const pending = new Map();

  function settle(roomId, status, body) {
    const p = pending.get(roomId);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(roomId);
    p.resolve({ status, body });
  }

  function send(roomId, cmd, deliver) {
    if (pending.has(roomId)) return Promise.resolve({ status: 409, body: { ok: false, error: 'busy' } });
    const id = randomBytes(8).toString('hex');
    if (!deliver({ id, ...cmd })) {
      return Promise.resolve({ status: 409, body: { ok: false, error: 'page offline' } });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => settle(roomId, 504, { ok: false, error: 'page timeout' }),
        timeoutMs,
      );
      pending.set(roomId, { id, resolve, timer });
    });
  }

  function result(roomId, id, outcome) {
    const p = pending.get(roomId);
    if (!p || p.id !== id) return false;
    settle(roomId, 200, outcome);
    return true;
  }

  function failRoom(roomId, status, error) {
    settle(roomId, status, { ok: false, error });
  }

  function closeAll() {
    for (const roomId of [...pending.keys()]) failRoom(roomId, 409, 'page offline');
  }

  return { send, result, failRoom, closeAll, pendingId: (roomId) => pending.get(roomId)?.id ?? null };
}

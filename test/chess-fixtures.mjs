// Shared helpers for the chess tests: load the page, play UCI lines, read results.

import { loadPage, stableElements, captureAlerts } from './dom-stub.mjs';
import { CHESS_PATH } from './pages.mjs';

// Load chess.html with stable elements (so innerHTML/hidden can be read back) and
// captured alerts. `seed` pre-fills localStorage; `patch` runs after the defaults.
export function loadChess({ seed = {}, patch } = {}) {
  let elements;
  let alerts;
  const page = loadPage(CHESS_PATH, {
    seed,
    patch(s) {
      elements = stableElements(s, { recordClasses: true });
      alerts = captureAlerts(s);
      if (patch) patch(s);
    },
  });
  if (page.loadError) throw page.loadError;
  const { sandbox, run } = page;
  const store = (key) => sandbox.localStorage.getItem(key);
  const saved = () => JSON.parse(store('chess_v1'));
  const el = (id) => sandbox.document.getElementById(id);
  // Play moves through the page's own game, persisting like a tap would.
  const play = (...ucis) => {
    for (const u of ucis) {
      const m = run(`moveFromUci(${JSON.stringify(u)})`);
      run(`playMove(${JSON.stringify(m)})`);
    }
  };
  return { sandbox, run, elements, alerts, store, saved, el, play };
}

// Count leaf nodes through the page's own legalMoves/applyMove.
export function perftFor(run) {
  run(`globalThis.perft = function perft(s, d) {
    if (d === 0) return 1;
    let n = 0;
    for (const m of legalMoves(s)) n += d === 1 ? 1 : perft(applyMove(s, m), d - 1);
    return n;
  }`);
  return (fen, depth) => run(`perft(parseFEN(${JSON.stringify(fen)}), ${depth})`);
}

export const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const FOOLS_MATE = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];

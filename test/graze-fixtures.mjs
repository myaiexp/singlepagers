// Shared helpers for the graze tests: load the page, build tiny games, replay the peel order.

import { loadPage, stableElements, captureAlerts } from './dom-stub.mjs';
import { GRAZE_PATH } from './pages.mjs';

export function loadGraze({ seed = {}, patch } = {}) {
  let elements;
  let alerts;
  const page = loadPage(GRAZE_PATH, {
    seed,
    patch(s) {
      elements = stableElements(s, { recordClasses: true });
      alerts = captureAlerts(s);
      if (patch) patch(s);
    },
  });
  if (page.loadError) throw page.loadError;
  return { sandbox: page.sandbox, run: page.run, elements, alerts };
}

// Build a hand-made level from rows of palette letters plus lanes of [letter, count].
// Colour indices follow first appearance in the rows. Returns a JS expression
// string that evaluates (in the page) to a fresh game.
export function gameExpr(rows, lanes = []) {
  return `(() => {
    const p = parsePicture({ id: 'hand', rows: ${JSON.stringify(rows)} });
    const idx = (ch) => p.colours.indexOf(PALETTE[ch]);
    const lanes = ${JSON.stringify(lanes)}.map((l) => l.map(([ch, count]) => ({ colour: idx(ch), count })));
    return newGame({ id: 'hand', name: 'Hand', w: p.w, h: p.h, cells: p.cells, colours: p.colours, steps: [], lanes, peel: [] });
  })()`;
}

// Play level `index` in peel order, one snake at a time, entirely inside the page.
// Returns { status, pegUsed, ticks }.
export function playPeelOrder(run, index) {
  return JSON.parse(run(`(() => {
    const level = LEVELS[${index}];
    const g = newGame(level);
    let pegUsed = false;
    for (const ball of level.peel) {
      const lane = g.lanes.findIndex((l) => l[0] === ball);
      if (lane < 0 || !tapBall(g, lane)) return JSON.stringify({ status: 'stuck', pegUsed, ticks: g.tickCount });
      let guard = 0;
      while (g.active.length && g.status === 'playing' && guard++ < 5000) {
        tick(g);
        if (g.pegs.some((p) => p)) pegUsed = true;
      }
    }
    return JSON.stringify({ status: g.status, pegUsed, ticks: g.tickCount });
  })()`));
}

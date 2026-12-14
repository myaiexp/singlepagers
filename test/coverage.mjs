// Aggregate NODE_V8_COVERAGE for vm-loaded page scripts and relay modules; fail below the floors.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PAGES = ['chess.html', 'graze.html', 'palaute.html', 'yatzy.html'];

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RELAY_URL_PREFIX = `${pathToFileURL(join(REPO_ROOT, 'relay')).href}/`;
// A manual tool for real-browser checks, never run by the suite or the service.
export const RELAY_EXCLUDED = new Set(['relay/dev-serve.mjs']);

// Current measured function-entry rate, rounded down: chess 113/113 = 100%,
// graze 109/109 = 100% (2026-12-14), palaute 160/160 = 100%, yatzy 105/109 = 96.3%. A ratchet, not a target: raise it when coverage rises.
// A one-function drop fails both (palaute 159/160 = 99.4%, yatzy 104/109 = 95.4%).
export const FLOORS = {
  'chess.html': 100,
  'graze.html': 100,
  'palaute.html': 100,
  'yatzy.html': 96,
  // Every relay module is entered by the relay suites; a new one needs both floors
  // (coverage.test.mjs fails a relay/*.mjs on disk without them).
  'relay/agent-routes.mjs': 100,
  'relay/app.mjs': 100,
  'relay/commands.mjs': 100,
  'relay/envelope.mjs': 100,
  'relay/http-util.mjs': 100,
  'relay/page-routes.mjs': 100,
  'relay/rooms.mjs': 100,
  'relay/server.mjs': 100,
  'relay/stream.mjs': 100,
  'relay/usage.mjs': 100,
};

// Current measured block rate, rounded down: chess 535/542 = 98.7%, graze 414/422 = 98.1% (2026-12-14), palaute 423/431 = 98.1%,
// yatzy 315/333 = 94.6%. A one-block palaute drop fails (422/431 = 97.9%).
// Yatzy stays at 94: one block under the measurement (314/333 = 94.3%) still
// clears, and 309/329 = 93.9% does not. V8 sometimes omits one covered range
// in yatzy calculateScore; that snapshot stays above this floor.
export const BLOCK_FLOORS = {
  'chess.html': 98,
  'graze.html': 98,
  'palaute.html': 98,
  'yatzy.html': 94,
  // Relay block rates measured 2026-12-13, rounded down (server.mjs is measured
  // through the child processes relay-server.test.mjs spawns). Never below 90.
  'relay/agent-routes.mjs': 98,
  'relay/app.mjs': 94,
  'relay/commands.mjs': 100,
  'relay/envelope.mjs': 100,
  'relay/http-util.mjs': 97,
  'relay/page-routes.mjs': 97,
  'relay/rooms.mjs': 100,
  'relay/server.mjs': 94,
  'relay/stream.mjs': 93,
  'relay/usage.mjs': 100,
};

export function percent(entered, total) {
  if (!total) return 0;
  return Math.round((1000 * entered) / total) / 10;
}

// Every measured file: the pages, then each relay module with a floor.
export const TARGETS = [...PAGES, ...Object.keys(FLOORS).filter((f) => f.startsWith('relay/')).sort()];

// A page's vm script ('chess.html#script'), or a relay module loaded from this repo's relay/ dir.
export function pageFromUrl(url) {
  const s = String(url);
  for (const page of PAGES) {
    if (s.includes(`${page}#script`)) return page;
  }
  if (s.startsWith(RELAY_URL_PREFIX)) {
    const name = s.slice(RELAY_URL_PREFIX.length);
    const file = `relay/${name}`;
    if (/^[a-z0-9-]+\.mjs$/.test(name) && !RELAY_EXCLUDED.has(file)) return file;
  }
  return null;
}

function functionKey(fn) {
  const range = fn?.ranges?.[0] || {};
  return `${fn?.functionName ?? ''}:${range.startOffset}:${range.endOffset}`;
}

function rangesOf(fn) {
  return Array.isArray(fn?.ranges) ? fn.ranges : [];
}

// Tightest range in this file that contains [start, end], or null when none does.
// V8 omits a range whose count matches the range around it, so a missing range
// inherits that parent instead of counting as a gap.
function enclosingCount(ranges, start, end) {
  let best = null;
  let bestSpan = Infinity;
  for (const range of ranges) {
    const rangeStart = range?.startOffset;
    const rangeEnd = range?.endOffset;
    if (typeof rangeStart !== 'number' || typeof rangeEnd !== 'number') continue;
    if (rangeStart <= start && rangeEnd >= end) {
      const span = rangeEnd - rangeStart;
      if (span < bestSpan) {
        bestSpan = span;
        best = range;
      }
    }
  }
  return best ? (best.count || 0) : null;
}

function blockCoverage(rangeSets) {
  const seen = new Map();
  for (const ranges of rangeSets) {
    for (const range of ranges) {
      if (typeof range?.startOffset !== 'number' || typeof range?.endOffset !== 'number') continue;
      seen.set(`${range.startOffset}:${range.endOffset}`, range);
    }
  }
  let covered = 0;
  for (const range of seen.values()) {
    let enclosed = false;
    let hit = false;
    for (const ranges of rangeSets) {
      const count = enclosingCount(ranges, range.startOffset, range.endOffset);
      if (count == null) continue;
      enclosed = true;
      if (count > 0) {
        hit = true;
        break;
      }
    }
    if (enclosed && hit) covered += 1;
  }
  return { covered, total: seen.size };
}

export function readCoverageFiles(dir) {
  if (!existsSync(dir)) {
    throw new Error(`no V8 coverage directory at ${dir}`);
  }
  const names = readdirSync(dir).filter((n) => /^coverage-.*\.json$/.test(n));
  if (names.length === 0) {
    throw new Error(`no coverage-*.json files in ${dir}`);
  }
  const scripts = [];
  for (const name of names) {
    let data;
    try {
      data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch (err) {
      throw new Error(`unreadable coverage file ${name}: ${err.message}`);
    }
    if (!Array.isArray(data?.result)) {
      throw new Error(`coverage file ${name} has no result array`);
    }
    for (const script of data.result) scripts.push(script);
  }
  return scripts;
}

export function summarize(dir) {
  const byPage = Object.fromEntries(TARGETS.map((p) => [p, new Map()]));
  for (const script of readCoverageFiles(dir)) {
    const page = pageFromUrl(script?.url);
    if (!page) continue;
    // A relay module with no floor still gets a row, which fails until it is given one.
    if (!byPage[page]) byPage[page] = new Map();
    const map = byPage[page];
    for (const fn of script.functions || []) {
      const ranges = rangesOf(fn);
      const key = functionKey(fn);
      let entry = map.get(key);
      if (!entry) {
        entry = { count: 0, rangeSets: [] };
        map.set(key, entry);
      }
      entry.count = Math.max(entry.count, ranges[0]?.count || 0);
      entry.rangeSets.push(ranges);
    }
  }
  return Object.keys(byPage).map((page) => {
    const map = byPage[page];
    const total = map.size;
    const entered = [...map.values()].filter((entry) => entry.count > 0).length;
    const pct = percent(entered, total);
    const floor = FLOORS[page];
    let blocks = 0;
    let blockTotal = 0;
    for (const entry of map.values()) {
      const block = blockCoverage(entry.rangeSets);
      blocks += block.covered;
      blockTotal += block.total;
    }
    const blockPct = percent(blocks, blockTotal);
    const blockFloor = BLOCK_FLOORS[page];
    const fnOk = total > 0 && pct >= floor;
    const blockOk = blockTotal > 0 && blockPct >= blockFloor;
    return {
      page, entered, total, pct, floor,
      blocks, blockTotal, blockPct, blockFloor,
      ok: fnOk && blockOk,
    };
  });
}

function statusOf(row) {
  if (row.ok) return 'ok';
  if (row.floor === undefined || row.blockFloor === undefined) return 'FAIL no floor';
  const fnOk = row.total > 0 && row.pct >= row.floor;
  const blockOk = row.blockTotal > 0 && row.blockPct >= row.blockFloor;
  if (!fnOk && !blockOk) return 'FAIL';
  if (!fnOk) return 'FAIL functions';
  return 'FAIL blocks';
}

const WIDTH = 22;

export function formatReport(rows) {
  const lines = [
    `${'file'.padEnd(WIDTH)}  fn hit  fn tot   fn %  fn floor  blk hit  blk tot   blk %  blk floor  status`,
  ];
  for (const r of rows) {
    const pct = r.pct.toFixed(1).padStart(5);
    const blockPct = r.blockPct.toFixed(1).padStart(5);
    lines.push([
      r.page.padEnd(WIDTH),
      String(r.entered).padStart(6),
      String(r.total).padStart(6),
      `${pct}%`,
      `${String(r.floor ?? '-').padStart(7)}%`,
      String(r.blocks).padStart(7),
      String(r.blockTotal).padStart(7),
      `${blockPct}%`,
      `${String(r.blockFloor ?? '-').padStart(8)}%`,
      statusOf(r),
    ].join('  '));
  }
  return lines.join('\n');
}

export function coverageDirFromArgs(argv = process.argv, env = process.env) {
  return argv[2] || env.NODE_V8_COVERAGE || '.coverage';
}

export function main(argv = process.argv, env = process.env, io = console) {
  const dir = coverageDirFromArgs(argv, env);
  try {
    const rows = summarize(dir);
    io.log(formatReport(rows));
    if (rows.some((r) => !r.ok)) {
      const need = rows.filter((r) => !r.ok)
        .map((r) => `${r.page} functions ≥ ${r.floor ?? '?'}%, blocks ≥ ${r.blockFloor ?? '?'}%`).join('; ');
      io.error(`coverage below floor (need ${need})`);
      return 1;
    }
    return 0;
  } catch (err) {
    io.error(`coverage: ${err.message}`);
    io.error('hint: NODE_V8_COVERAGE=.coverage node --test test/*.test.mjs && node test/coverage.mjs');
    return 1;
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain && !process.env.NODE_TEST_CONTEXT) {
  process.exit(main());
}

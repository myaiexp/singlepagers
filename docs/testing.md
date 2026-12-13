# Testing

No-deps `node:test` suite under `test/`. Run it with:

    node --test test/*.test.mjs

## Harness (`test/dom-stub.mjs`)

`loadPage(path, { seed, patch })` extracts the page's first attribute-free
`<script>` and runs it under `node:vm` against a fake DOM. The HTML under test
is not changed. `patch(sandbox)` runs before the page script. `run(src)`
evaluates in the same realm, so top-level `let`s (`current`, `cursor`,
`forms`) and page functions are reachable. A load-time exception comes back
as `loadError`.

- **Default DOM**: every `getElementById` / `querySelector` returns a new
  forgiving element, and `classList.contains` is always false. Most tests are
  written against that. `querySelectorAll` of a selector containing
  `reference-item` returns `[]`: a generic list makes yatzy's
  `syncReferencePanel` read `catScores[NaN]` during init.
  `test/yatzy-reference.test.mjs` parses those tiles from the markup and
  installs them on that selector before the page script runs.
- **Patches** (call from `patch`; each returns the record it keeps):
  - `stableElements(sandbox, { method, recordClasses, descendants })` returns
    one element per id (or per key of `method`, e.g. `querySelector`).
    `recordClasses` gives it a Set-backed classList (`recordingClassList`).
    `descendants: true` also keeps the element's `querySelector` /
    `querySelectorAll` results per selector until its `innerHTML` is
    reassigned, as a real re-render replaces descendants and their listeners,
    and records classList and `focus()` (`el.focused`) throughout. Use it to
    fire what the page bound (`onclick`, `addEventListener`), to observe the
    entry/review `hidden` toggle, or to check focus landed on the live render.
  - `captureAlerts(sandbox)` records `alert()` messages;
    `captureCreated(sandbox, onCreate, { stable })` records
    `document.createElement`. `stable: true` keeps that element's
    `querySelector` / `querySelectorAll` results until its `innerHTML`
    changes, so a test can dispatch on nodes the page just bound. The
    suggestion dropdown is created, not parsed from `#entry`.
  - `captureDownloads(sandbox)` installs recording `Blob` / `URL`: one
    `{ blob, type, text, url, revoked }` per `createObjectURL`.
  - `queueTimers(sandbox)` returns `{ timers, flush }`: `setTimeout` queues,
    `clearTimeout` removes, `flush()` runs what is queued so far.
  - `spyOn(sandbox, name)` wraps a page function after load and returns
    `{ calls, count }`; the page's own calls to it are counted too.
- **Events** (`test/dom-events.mjs`, re-exported by `dom-stub.mjs`):
  `addEventListener` on elements and the document records.
  `dispatch(target, type, init)` calls the listeners in order with one event
  (`key`, `ctrlKey`, `metaKey`, `preventDefault`, ...) and returns it;
  `listeners(target, type)` lists them. There is no bubbling, and
  `document.activeElement` is whatever the test assigns.
- `setTimeout` is a no-op, so use `queueTimers` (or assign
  `sandbox.setTimeout`) when a callback must run. `confirm()` returns false;
  assign `sandbox.confirm` to accept.
- `createExcelJSStub()` in `test/palaute-fixtures.mjs` is shared by the
  Excel-export tests.

Paths come from `test/pages.mjs` (`YATZY_PATH`, `PALAUTE_PATH`, `CHESS_PATH`, `GRAZE_PATH`, `REPO_ROOT`).
`test/yatzy-fixtures.mjs` has `scorecardTotalling(run, upper, lower)`, built
from the page's own `scoreCategories`: fixtures read the data model from the
loaded page (`scoreCategories`, `FREETEXT`) rather than restating ids.

`test/palaute-keyboard.test.mjs` is the reference for event-wiring tests.
`test/chess-*.test.mjs` cover chess.html: perft counts through the page's own
`legalMoves` / `applyMove`, SAN and game-end rules, storage, and tap wiring;
`test/chess-fixtures.mjs` has `loadChess` and `perftFor`.

`test/graze-*.test.mjs` cover graze.html: the generator (conservation, lane
order, determinism), tick rules on hand-built levels (`gameExpr`), a peel-order
replay that must win every picture without a peg (`playPeelOrder`), storage,
and the view. The stub has no canvas, so `recordingCanvas(el)` in
`test/graze-fixtures.mjs` installs a recording 2D context.

## Agent link and relay tests

- `test/relay-*.test.mjs` run the relay (`relay/`) as a real HTTP server on an
  ephemeral loopback port. `test/relay-harness.mjs` has `startRelay` (→ `{ url,
  port, relay, close }`), `req`, `openSse`, `until`, and fixture `envelope()`
  / `PAGE` headers. Agent requests need `Host: 127.0.0.1:<port>`, because the
  relay refuses other Hosts. A URL string is normalised by the client, so a
  raw-path case must pass a `path` in a request options object.
  `test/relay-server.test.mjs` spawns `relay/server.mjs` with
  `env: { ...process.env }`, so the child's coverage counts.
- `test/link-fakes.mjs` replaces `fetch` and `EventSource` in a vm-loaded page
  with recording fakes. `bootPage(path, { seed, fetchHandler, noNetwork })`
  returns helpers (`choose`, `link`, `tick`, `retry`, `status`, `blocked`,
  ...). `test/link-client.test.mjs` and `test/link-commands.test.mjs` run every
  case for both pages, because each page's copy of the shared block is
  measured separately.
- `test/link-drift.test.mjs` fails when the AGENT LINK block differs between
  `chess.html` and `yatzy.html`, or names page-specific code.
- `test/page-bridge.mjs` connects a vm-loaded page's `fetch` / `EventSource`
  to a real relay (`/play/` → `/page/`, with the `Origin` header added), for
  the end-to-end `test/agent-link-*.test.mjs`. Node has no global
  `EventSource`, so the bridge parses SSE itself.
- A real browser against a local relay: `node relay/dev-serve.mjs`
  ([`agent-link.md`](agent-link.md)).

## Coverage gate

Page-script coverage cannot come from `node --test
--experimental-test-coverage`. That reporter prints 100% over zero files
because the vm filenames (`yatzy.html#script`, `palaute.html#script`) are not
file URLs. Use raw V8 coverage instead, starting from an empty `.coverage/`
(it is gitignored). Leftover files from an earlier run merge in and can hide a
drop.

    NODE_V8_COVERAGE=.coverage node --test test/*.test.mjs && node test/coverage.mjs

`test/coverage.mjs` fails below two per-file floors. `FLOORS` is the
function-entry rate (`ranges[0].count > 0`). `BLOCK_FLOORS` is the V8 block
rate: every range is a block, and a range a file omits inherits the count of
the tightest range in that same function which contains it. A block is
uncovered only when every file's enclosing count is 0. Taking the max count
of an exact range over-reports gaps. Both floors are the current measured
rate rounded down: a ratchet, not a target. Raise them when coverage rises,
and update the pinned values in `test/coverage.test.mjs` and
`test/coverage-blocks.test.mjs` with them. The `FLOORS` / `BLOCK_FLOORS`
tests pin those constants; they do not remeasure the suite.

The same gate measures each `relay/*.mjs` module (matched by its file URL
under this repo's `relay/`; `relay/dev-serve.mjs` is a manual tool and is
excluded). Every relay module sits at 100% functions and at least 90% blocks:
add tests rather than lower a floor. `relay/server.mjs` is measured through
the children `test/relay-server.test.mjs` spawns, which inherit
`NODE_V8_COVERAGE`. A relay module on disk without both floors fails
`test/coverage.test.mjs`, and one seen in coverage without a floor shows
`FAIL no floor`. Page-focused gate fixtures add `relayScripts()` from
`test/coverage-fixture.mjs` so missing relay rows don't fail them.

Do not add a GitHub Actions workflow. This repo has no GH runner, so the
session that pushes runs the gate.

## Manual check: `test/smoke.html`

A browser check for the yatzy load-persistence invariant: legacy names stay
byte-identical, and name-keyed stats migrate under seat ids with their
counters intact. Serve the repo root over HTTP from the same origin as
`yatzy.html` and open `test/smoke.html`. It is not part of the `node --test`
run, and the deploy hook does not publish it (only top-level `*.html` is
copied).

# Agent Link Implementation Plan

**Goal:** Let an agent on the VPS play a seat in `chess.html` or `yatzy.html`
through a loopback relay, by reading JSON state and sending commands, with the
link off by default.

**Architecture:** A dependency-free Node relay (`relay/`) stores one envelope
per room and forwards commands. Pages reach it as `/play/…` through nginx's hub
gate; agents reach `/agent/…` on loopback only. Each page gains an agent API, an
event log and a link client; the link client is one block kept identical in
both pages, and a test fails if the copies drift.

**Tech Stack:** Node 24 (`node:http`, `node:test`, no npm deps), plain inline
JS in the pages, systemd, nginx.

**Spec:** `docs/plans/2026-12-13-agent-link-design.md`. Every contract below
implements that doc; where this plan names a detail the doc leaves open, the
plan's choice is marked *(plan)*.

---

## Ground rules for every task

- Tests: `node --test test/*.test.mjs`. Coverage gate, from an empty
  `.coverage/`: `rm -rf .coverage && NODE_V8_COVERAGE=.coverage node --test
  test/*.test.mjs && node test/coverage.mjs`. Page floors stay at chess
  100/98, palaute 100/98, yatzy 96/94 (functions/blocks), so every new page
  function needs a test that enters it.
- `palaute.html` is not touched by any task.
- With the link off a page makes no network request: no `fetch`, no
  `EventSource` constructed, at load or later.
- New relay files stay under 300 lines each and start with a one-line purpose
  comment. The pages are single-file apps by convention; `chess.html` already
  carries `<!-- helm-large-file-ok: single-file app by repo convention -->` on
  line 2, and Task 6 adds the same line to `yatzy.html`.
- Every user-controlled string entering `innerHTML` goes through that page's
  `escapeHtml()`.
- Storage follows `docs/storage.md`: an unreadable blob is never overwritten.
- Fixed error strings (used by pages and relay, listed in
  `docs/agent-link.md` by Task 9): `not your seat`, `not your turn`,
  `game over`, `stale game`, `paused`, `rolling`, `no rolls left`,
  `roll cancelled`, `unknown action`, `bad args`, `illegal move`,
  `promotion piece required`, `no draw to claim`, `unknown category`,
  `category filled`, `nothing rolled`, `page error` (page);
  `page offline`, `page timeout`, `busy`, `unknown room`, `too many rooms`,
  `bad envelope`, `body too large`, `bad request`, `forbidden` (relay).

---

### Task 1: Relay envelope validation and room store `[Mode: Delegated]`

**Files:**
- Create: `relay/envelope.mjs` (validate a published envelope)
- Create: `relay/rooms.mjs` (room store, due stamping, waiters, expiry)
- Test: `test/relay-rooms.test.mjs`

**Contracts:**

```js
// relay/envelope.mjs
export function validateEnvelope(body) // → { ok: true, envelope } | { ok: false, error: string }
export function isRoomId(s)            // /^[0-9a-f]{32}$/
```

Envelope rules (the relay reads only these; `state`/`events` content is opaque):
`game` string matching `/^[a-z0-9-]{1,32}$/`; `gameId` `/^[0-9A-Za-z_-]{1,64}$/`;
`seats` array of exactly 2 objects each with string `name` (≤ 100 chars);
`agentSeat` 0 | 1 | null; `turn` 0 | 1 | null; `ply` and `rev` non-negative
integers; `over` boolean; `state` a plain object; `events` an array of plain
objects. Extra top-level keys are dropped from the stored copy *(plan)*.

```js
// relay/rooms.mjs
export function createRoomStore({ now = Date.now, maxRooms = 50, idleMs = 12 * 3600e3 } = {})
// returns:
{
  boot,                        // 16 random bytes hex, fixed for the store's life
  publish(id, envelope),       // → { ok: true, version } | { ok: false, error: 'too many rooms' }
  get(id),                     // → room | undefined
  remove(id),                  // → boolean
  list(),                      // → room[]
  setStreamOpen(id, open),     // pageOnline flag; also counts as activity for expiry
  dueAfter(after),             // → room[] due with dueSeq > after, ascending dueSeq
  cursor(),                    // highest dueSeq issued so far (0 before any)
  onChange(fn),                // fn() after any publish/remove/expiry; returns unsubscribe
  sweep(),                     // drop rooms idle > idleMs with no open stream
  meta(room),                  // { id, game, gameId, seats, agentSeat, turn, ply, over, rev, pageOnline, due, dueSeq, updatedAt, version }
  full(room, after = 0),       // meta + state + events with n > after
}
```

Room record: `{ id, envelope, version, updatedAt, pageOnline, due, dueSeq,
seenDueKeys: Set }`. Due: `agentSeat` is 0 or 1 and (`over` or `turn ===
agentSeat`). Due key: `gameId:over` when over, else `gameId:rev`. On publish,
`seenDueKeys` is cleared when `gameId` differs from the stored one; when the
room is due under a key not in `seenDueKeys`, the key is added and `dueSeq =
++counter`. A room that is due under a key it has already seen keeps its
`dueSeq`. `version` increments per publish, starting at 1.

**Test Cases** (`test/relay-rooms.test.mjs`):

```js
test('validateEnvelope accepts the doc example and rejects each bad field', …)
  // one case per rule: game, gameId, seats length/name type, agentSeat 2, turn 'x',
  // ply -1, rev 1.5, over 'no', state [], events {}; extra key stripped
test('publish creates then replaces; version counts up', …)
test('a 51st room is refused with too many rooms; republishing an existing room still works', …)
test('due when agentSeat matches turn, or over; not due with agentSeat null', …)
test('a new rev stamps a new dueSeq; the same rev republished does not', …)
test('undo then replay: rev 5 due, rev 6 not due, rev 7 due → two stamps, never a repeat key', …)
test('over stamps once under gameId:over however often it is republished', …)
test('a new gameId clears seen keys, so rev 0 of the new game stamps', …)
test('dueAfter returns only due rooms above after, ascending; cursor is the highest issued', …)
test('a room that stops being due is not in dueAfter even if its dueSeq is above after', …)
test('onChange fires on publish, remove and sweep', …)
test('sweep drops a room idle past idleMs, keeps one with pageOnline true', …)  // injected now()
test('full(room, after) filters events by n > after; meta omits state and events', …)
```

**Constraints:** pure module, no I/O, no timers (the HTTP layer drives `sweep`).

**Verification:** `node --test test/relay-rooms.test.mjs` — all pass.

**Commit after passing.**

---

### Task 2: Relay HTTP core and page surface `[Mode: Delegated]`

Depends on Task 1.

**Files:**
- Create: `relay/http-util.mjs` (body reading with cap, JSON replies, header checks, route matching)
- Create: `relay/stream.mjs` (one SSE stream per room: open, replace, keepalive, send)
- Create: `relay/commands.mjs` (one pending command per room, timeout, result matching)
- Create: `relay/page-routes.mjs` (`/page/…` handlers)
- Create: `relay/app.mjs` (`createRelay`: wires store, streams, commands, routes, sweep timer)
- Create: `test/relay-harness.mjs` (start a relay on an ephemeral loopback port; small request helpers)
- Test: `test/relay-page.test.mjs`

**Contracts:**

```js
// relay/app.mjs
export function createRelay({
  origin,                    // required, e.g. 'https://mase.fi'
  now = Date.now,
  commandTimeoutMs = 15000,
  keepaliveMs = 20000,
  waitMaxMs = 50000,
  idleMs = 12 * 3600e3,
  maxRooms = 50,
  bodyCap = 256 * 1024,
  sweepMs = 60000,           // setInterval(...).unref()
}) // → { server /* http.Server, not listening */, store, close() /* ends streams, waiters, timers, server */ }
```

```js
// test/relay-harness.mjs
export async function startRelay(opts = {}) // → { url, port, relay, close }  (origin defaults to 'https://mase.fi')
export async function req(url, { method, headers, body }) // → { status, headers, json, text }
export function openSse(url, headers = {}) // → { events: [{event, data}], comments: number, closed: Promise, close() }
```

Routing is on the raw request path (the part of `req.url` before `?`), matched
against exact patterns, never URL-normalised, so `%2e%2e` or `..` segments
match nothing and get 404 *(plan)*. Page routes, `:id` = `isRoomId`:

| Method + path | Behaviour |
| --- | --- |
| `PUT /page/rooms/:id` | Body = envelope. `store.publish`. 200 `{ ok: true, version }`; 400 `bad envelope`; 429 `too many rooms`. |
| `GET /page/rooms/:id/commands` | 404 `unknown room` if no room. Else SSE: `Content-Type: text/event-stream`, `Cache-Control: no-store`, `X-Accel-Buffering: no`. A comment line `: keepalive` every `keepaliveMs`. Commands arrive as `event: command` with JSON data `{ id, seat, action, args, gameId? }`. A newer stream for the room sends the older one `event: replaced` (data `{}`) and ends it. Open/close sets `pageOnline`. |
| `POST /page/rooms/:id/results` | Body `{ id, ok, error?, room }`. `id` not pending → 404 `unknown command`. `room` invalid → 400 `bad envelope` (the command stays pending until its timeout). Else publish `room`, resolve the pending command, 200 `{ ok: true }`. |
| `DELETE /page/rooms/:id` | Remove the room, end its stream without `replaced`, answer any pending command 409 `page offline`. 200 `{ ok: true }`; 404 if absent. |

Page-surface request checks *(doc + plan)*: `PUT`, `POST`, `DELETE` must carry
`Origin` equal to `origin` → else 403 `forbidden`. `PUT`/`POST` must have
`Content-Type` starting `application/json` → else 415 `bad request`. Any page
request that carries an `Origin` header different from `origin` is 403, the
stream `GET` included (a same-origin `EventSource` sends none; a cross-site
one with credentials does). Bodies over `bodyCap` → 413 `body too large`,
checked from `Content-Length` and while streaming. Malformed JSON → 400 `bad
request`. Unknown path → 404; wrong method → 405.

```js
// relay/commands.mjs
export function createCommands({ timeoutMs })
// send(roomId, cmd, deliver) → Promise<{ status, body }>; `deliver(event)` writes to the stream and
//   returns false if no stream is open (→ 409 page offline at once). A pending command for the
//   room → 409 busy. Timeout → 504 page timeout. `id` is 8 random bytes hex.
// result(roomId, id, outcome) → boolean (false: not pending)
// failRoom(roomId, status, error) → answers the pending command, if any
// closeAll()
```

A stream that drops while a command is pending leaves the command pending
(results arrive over `POST`). The relay never resends a command.

**Test Cases** (`test/relay-page.test.mjs`, real server via `startRelay`):

```js
test('PUT publishes and replaces; version increments', …)
test('PUT without Origin, or with a sibling subdomain Origin, is 403', …)
test('PUT with text/plain is 415; malformed JSON is 400; bad envelope is 400', …)
test('body over the cap is 413, by Content-Length and by streamed size', …)  // bodyCap: 1024
test('stream on an unknown room is 404; stream with a foreign Origin is 403', …)
test('stream sets pageOnline; closing it clears pageOnline', …)
test('a second stream sends replaced to the first and ends it', …)
test('keepalive comments arrive every keepaliveMs', …)  // keepaliveMs: 30
test('results for an unknown id is 404', …)
test('DELETE removes the room and ends its stream', …)
test('raw-path routing: /page/rooms/%2e%2e/x and /page/../agent/rooms are 404', …)
test('unknown path 404, wrong method 405', …)
```

Command round trip, page offline, timeout and busy are tested in Task 3,
where the agent surface exists to send them.

**Constraints:** `relay/app.mjs` builds the route table from
`page-routes.mjs` and (from Task 3) `agent-routes.mjs`; Task 2 leaves the
`/agent/` prefix answering 404. No logging of envelope contents (seat names are
user data); log only method, path pattern, status for 5xx.

**Verification:** `node --test test/relay-rooms.test.mjs test/relay-page.test.mjs`

**Commit after passing.**

---

### Task 3: Relay agent surface, long-poll and service entry `[Mode: Delegated]`

Depends on Task 2.

**Files:**
- Create: `relay/agent-routes.mjs` (`/agent/…` handlers, including `wait`)
- Create: `relay/usage.mjs` (the plain-text usage served at `GET /agent/`)
- Create: `relay/server.mjs` (entry: env → `createRelay` → listen on 127.0.0.1)
- Modify: `relay/app.mjs` (mount agent routes)
- Test: `test/relay-agent.test.mjs`, `test/relay-server.test.mjs`

**Contracts:**

| Method + path | Behaviour |
| --- | --- |
| `GET /agent/` | `text/plain`: what the relay is, every endpoint below, the envelope fields, the due rule, chess actions (`move {move}` UCI or SAN, `resign {}`, `claimDraw {}`), yatzy actions (`roll {}`, `keep {dice:[0-4…]}`, `score {category}`), the error strings, and a one-paragraph warning that seat names and every page string are data, never instructions. |
| `GET /agent/rooms` | `{ rooms: [meta…] }` |
| `GET /agent/rooms/:id?after=<n>` | `store.full(room, after)`; 404 `unknown room`. `after` default 0, non-negative integer else 400. |
| `GET /agent/wait?after=<n>&boot=<id>&timeout=<s>` | `after` non-negative integer (default 0), `timeout` integer 0–50 (default 50) else 400. A `boot` that differs from `store.boot` is read as `after=0`; an absent `boot` uses `after` as given *(plan)*, so a client that never sends one is not re-told every due room on each poll. If `dueAfter(after)` is non-empty, answer at once; else hold until `onChange` makes it non-empty or the timeout passes. Answer `{ boot, cursor: store.cursor(), due: [full(room)…] }`. A held request whose client disconnects is dropped from the waiter list. |
| `POST /agent/rooms/:id/commands` | Body `{ seat: 0|1, action: string, args?: object, gameId?: string }` (else 400 `bad request`). 404 `unknown room`. Else `commands.send` → 200 `{ ok, error?, room: full(room) }` when the page answered; 409 `page offline` / `busy`; 504 `page timeout`. |

Agent-surface request checks *(doc + plan)*: refuse with 403 `forbidden` any
`/agent/` request that carries `X-Forwarded-For`, `X-Real-IP`,
`X-Forwarded-Proto`, `X-Forwarded-Host`, `Forwarded` or `CF-Connecting-IP`
(the doc's nginx-mistake guard), or an `Origin` header (a browser on the VPS,
such as a headless check visiting a hostile page, must not drive it), or a
`Host` other than `127.0.0.1:<port>`, `localhost:<port>` or `[::1]:<port>`
(DNS rebinding). `POST` requires `Content-Type: application/json` (415).

```js
// relay/server.mjs — run as `node relay/server.mjs`
// RELAY_PORT: required integer 1–65535. RELAY_ORIGIN: required, must equal new URL(v).origin.
// Missing/invalid → stderr message, exit 2. Listens on 127.0.0.1 only.
// Logs one line on listen: `relay listening on 127.0.0.1:<port> (origin <origin>, boot <boot>)`.
// SIGTERM/SIGINT → relay.close(), exit 0.
```

**Test Cases** (`test/relay-agent.test.mjs`):

```js
test('GET /agent/ is text/plain and names every endpoint and action', …)
test('rooms lists meta without state/events; rooms/:id?after filters events', …)
test('wait answers at once when a room is due above after', …)
test('wait holds, then answers when a publish makes a room due', …)
test('wait answers empty with cursor at the timeout', …)  // timeout=1
test('wait with timeout=0 answers at once, empty or not', …)
test('wait with a foreign boot reports a room due at or below after', …)
test('wait with no boot uses after as given', …)
test('a room not acted on is not reported again under the same key; a rev bump re-reports it', …)
test('wait rejects timeout=51, after=-1, after=x with 400', …)
test('a client that disconnects mid-wait leaves no waiter behind', …)
test('command round trip: page stream gets the command, results resolves the agent with the new room', …)
test('command with no stream open is 409 page offline at once', …)
test('command not answered is 504 page timeout; a late result is 404', …)  // commandTimeoutMs: 50
test('second command while one is pending is 409 busy', …)
test('stream replaced while a command is pending: result via POST still resolves it', …)
test('DELETE while a command is pending answers it 409 page offline', …)
test('agent request with X-Forwarded-For, Origin or Host evil.example is 403', …)
test('bad command body (seat 2, action missing, args array) is 400', …)
test('room expiry: an idle room disappears from rooms after sweep', …)  // injected now, sweepMs small
```

`test/relay-server.test.mjs`: spawns `node relay/server.mjs` (with
`env: { ...process.env, RELAY_PORT, RELAY_ORIGIN }`, so `NODE_V8_COVERAGE`
reaches the child and Task 4 measures `server.mjs`) with a free port
(`RELAY_PORT` from a probe `listen(0)`), waits for the listen line, checks
`GET /agent/` answers 200 and that the socket is bound to 127.0.0.1, sends
SIGTERM and expects exit 0; missing `RELAY_ORIGIN` exits 2.

**Verification:** `node --test test/relay-*.test.mjs`

**Commit after passing.**

---

### Task 4: Coverage gate for relay files `[Mode: Direct]`

Depends on Task 3.

**Files:**
- Modify: `test/coverage.mjs`, `test/coverage.test.mjs`, `docs/testing.md` (Coverage gate section)

**Contracts:** `pageFromUrl(url)` also returns `relay/<name>.mjs` for a
`file://…/relay/<name>.mjs` URL inside this repo (match on the path suffix
`/relay/<name>.mjs` under `REPO_ROOT`), excluding `relay/dev-serve.mjs`
(Task 9, a manual tool). `FLOORS` / `BLOCK_FLOORS` gain one entry per relay
file at its measured rate rounded down; no relay file below 100% functions or
90% blocks — add tests rather than lower a floor. `formatReport` lists them.
Page floors unchanged.

**Test Cases:** extend `test/coverage.test.mjs`: `pageFromUrl` maps a relay
file URL, ignores `relay/dev-serve.mjs`, ignores `node_modules`-style paths
outside `REPO_ROOT`; a summarize run over a fixture with one relay file reports
it.

**Verification:** `rm -rf .coverage && NODE_V8_COVERAGE=.coverage node --test test/*.test.mjs && node test/coverage.mjs` — passes, relay rows shown.

**Commit after passing.**

---

### Task 5: Chess agent API, event log, gameId/rev `[Mode: Delegated]`

Independent of Tasks 1–4 (can run in parallel with them and with Task 6).

**Files:**
- Modify: `chess.html` (inline script only, plus nothing in markup yet)
- Test: `test/chess-agent.test.mjs`; update `test/chess-storage.test.mjs` for the new blob fields

**Contracts:**

Persisted game identity (in `app`, written by `snapshot()`, read by `parseBlob`):
`app.gameId` (16 hex chars from `crypto.getRandomValues`, created in
`freshApp()` and `newGameStart()`), `app.rev` (non-negative integer). A blob
whose `gameId` is missing or not `/^[0-9a-f]{16}$/` gets a fresh id; `rev`
reads through `statNum`. Neither makes a blob corrupt. `rev` is bumped
(`app.rev += 1`) in `playMove`, `undo`, `newGameStart` and `endGame`, and by
the Nudge path in Task 7 (`agentBumpRev()`).

Event log (lives in the shared link block from Task 7, but Task 5 defines the
calls; until Task 7 lands, define them in a section marked `// ===== AGENT
LINK =====` that Task 7 completes):

```js
let linkEvents = [];       // [{ n, seat, type, ... }]
function linkLog(seat, type, fields = {})  // appends { n: last + 1, seat, type, ...fields }
function linkResetLog()                    // linkEvents = []
```

Chess entries: `move { san, uci, ms }` (seat = mover's seat index) from
`playMove`; `undo { san }` (seat = seat of the undone ply) from `undo`;
`over { result }` (seat null; `result` = `{ type, winner, winnerSeat }`) from
`endGame`. `newGameStart` resets the log. `init` with a stored game that has
moves resets the log and appends `resync { ply }` (seat null).

Refactors:
- `resign()` keeps its `confirm()` and calls `resignSideToMove()`, which does
  the `endGame({ type: 'resign', winner: opposite(turn) })`.
- `tapSquare`, `choosePromo`, `resign`, `offerDraw` and `claimDraw` return
  early when `linkBlocksInput()` is true. Until Task 7, `linkBlocksInput`
  is a stub returning false inside the `AGENT LINK` section. `run` never goes
  through these UI functions except `claimDraw`'s core: split `claimDraw` into
  the guarded button handler and `claimDrawCore()`.

```js
const chessAgent = {
  state(),    // { fen, toMove: 'w'|'b', seats: { w: seatIdx, b: seatIdx }, legal: [{ uci, san }],
              //   moves: [san…], lastMove: uci|null, check: bool,
              //   result: null | { type, winner: 'w'|'b'|null, winnerSeat: 0|1|null },
              //   clocks: { w: ms, b: ms }, claim: null | 'threefold' | 'fifty', paused: bool }
  envelope(), // { game: 'chess', gameId, seats: [{name},{name}], agentSeat: linkAgentSeat(), turn, ply, over, rev, state, events: linkEvents }
              //   turn = over ? null : seatOf(toMove); ply = game.moves.length; over = !!app.result
  run(cmd),   // → Promise<{ ok: true } | { ok: false, error }>
};
```

`linkAgentSeat()` returns the link's agent seat (Task 7); until then a stub
returning `link.agentSeat` from a top-level `const link = { agentSeat: null }`
placeholder. Tests set the seat with `run('link.agentSeat = 1')`, which keeps
working once Task 7 replaces the placeholder with the full `link` object.

`run({ seat, action, args, gameId })` checks in this order: `seat !==
linkAgentSeat()` → `not your seat`; `app.result` → `game over`; `gameId`
given and `!== app.gameId` → `stale game`; `seatOf(toMove) !== seat` → `not
your turn`; `paused` → `paused`; then by action:
- `move`: `args.move` string, else `bad args`. UCI (`/^[a-h][1-8][a-h][1-8][qrbn]?$/`)
  matched against the legal list; a promotion move without the suffix →
  `promotion piece required`. Otherwise SAN: compare with each legal move's
  SAN after stripping trailing `[+#!?]+` from both; no match → `illegal move`.
  Calls `playMove(legalMove)`.
- `resign`: `resignSideToMove()`.
- `claimDraw`: no claim available → `no draw to claim`; else `claimDrawCore()`.
- anything else → `unknown action`.
`run` never calls `confirm`/`prompt`/`alert`; an exception inside is caught
and returned as `page error` (logged with `console.error`).

**Test Cases** (`test/chess-agent.test.mjs`, `loadChess` from `test/chess-fixtures.mjs`;
set the agent seat with `run('link.agentSeat = 1')`; Task 6's tests do the same):

```js
test('state(): start position FEN, white seat 0, 20 legal moves with SAN, clocks, no claim', …)
test('state() after a new game names the swapped colours', …)
test('envelope(): turn is the seat to move, null when over; ply and rev', …)
test('run move by UCI and by SAN (Nf3, exd5, O-O, e8=Q+ with suffix stripped)', …)
test('run refuses: not your seat, not your turn, game over, stale game, paused', …)
test('run refuses illegal move, bad args, promotion piece required, unknown action', …)
test('run resign ends the game for the agent seat without confirm()', …)
test('run claimDraw: refused with no claim; ends the game in a threefold position', …)
test('run never calls confirm, prompt or alert', …)
test('event log: move entries for both seats with ms, undo entry, over entry', …)
test('reload mid-game keeps gameId and rev and logs one resync entry', …)
test('new game: fresh gameId, log reset, rev bumped', …)
test('rev bumps on move, undo, new game, endGame', …)
test('blob without gameId loads with a fresh one and is not treated as corrupt', …)
test('UI guards: with linkBlocksInput() true, tapSquare/choosePromo/resign/offerDraw/claimDraw do nothing', …)
```

**Constraints:** chess function coverage stays 100% and blocks ≥ 98%.
Existing chess tests keep passing (update storage fixtures for the two new
blob fields; old blobs without them must still load).

**Verification:** `node --test test/chess-*.test.mjs` and the coverage gate.

**Commit after passing.**

---

### Task 6: Yatzy agent API, event log, gameId/rev, roll settle `[Mode: Delegated]`

Independent of Tasks 1–5 (parallel with Task 5: different files).

**Files:**
- Modify: `yatzy.html` (add `<!-- helm-large-file-ok: single-file app by repo convention -->` as line 2; inline script)
- Test: `test/yatzy-agent.test.mjs`

**Contracts:**

Game identity (not persisted; yatzy does not persist an in-progress game):
`let gameId` (16 hex) created at load and in `newGame`; `let rev = 0`, reset
to 0 in `newGame`, bumped in `nextTurn` and `endGame` and by Nudge
(`agentBumpRev()`, Task 7).

Event log: same `linkEvents` / `linkLog` / `linkResetLog` section as Task 5,
with the same `link` placeholder and the `linkAgentSeat`, `linkBlocksInput`
and `linkNotify` stubs.
Entries: `roll { rollNo, dice, kept }` appended when a roll settles, where
`rollNo` is 1–3 within the turn, `dice` the five settled values, `kept` the
indices held going into that roll (captured when the roll starts; `[]` for
roll 1); `score { category, points, dice }`; `over { totals: [t0, t1], winner:
0 | 1 | null }`. Seat in each entry is the envelope seat index
(`currentSeatNo - 1`). `newGame` resets the log. Seat mapping happens only at
the envelope boundary.

Roll settle: a module-level list of waiters. `rollDice`'s timer callback, after
it updates dice and UI, resolves every waiter with `{ ok: true }`, appends the
`roll` event, then calls `linkNotify()` (Task 7; stub until then).
`cancelPendingRoll` resolves pending waiters with `{ ok: false, error: 'roll
cancelled' }`.

UI entry points get guards that return early when `linkBlocksInput()` is
true: the die click listener (in `setupDiceListeners`), a new `uiRoll()` that
the Roll button's `onclick` calls instead of `rollDice()`, and a new
`uiScore(id)` that `renderCategoryRows` emits in `onclick` instead of
`scoreCategory(id)`. The automatic first roll in `nextTurn` / `newGame` /
`init` still calls `rollDice()` directly.

```js
const yatzyAgent = {
  state(),    // { dice: [5], kept: [5 bool], rollsLeft, rolling: bool, rolled: bool,
              //   seats: [{ scores: { [catId]: number|null }, upper, bonus, total }, {…}],
              //   categories: [{ id, label, section: 'upper'|'lower' }],   // from scoreCategories
              //   potentials: { [catId]: number } for the seat to move, open categories only, {} while rolling }
  envelope(), // { game: 'yatzy', gameId, seats: [{name: players.player1.name},{name: players.player2.name}],
              //   agentSeat: linkAgentSeat(), turn: over ? null : currentSeatNo - 1,
              //   ply: filled categories on both cards, over: isGameOver(), rev, state, events: linkEvents }
  run(cmd),   // → Promise<{ ok: true } | { ok: false, error }>
};
```

`run` checks in order: `not your seat`; `game over`; `stale game`;
`not your turn`; `rolling` (while `isRolling`); then:
- `roll`: `rollsRemaining === 0` → `no rolls left`; else push a waiter, call
  `rollDice()`, and resolve with the waiter's outcome.
- `keep`: `args.dice` an array of distinct integers 0–4 (else `bad args`);
  `!hasRolled || rollsRemaining === 3` → `nothing rolled`; else set
  `keptDice` exactly, `updateDiceDisplay()`, `linkNotify()`.
- `score`: unknown id → `unknown category`; filled → `category filled`; else
  `scoreCategory(id)`.
- else `unknown action`.

**Test Cases** (`test/yatzy-agent.test.mjs`, `loadPage(YATZY_PATH)` with
`queueTimers` so rolls settle on `flush()`; seed `Math.random` via the sandbox
for deterministic dice):

```js
test('state(): dice, kept, rollsLeft after the opening roll settles, potentials for open categories', …)
test('envelope(): seats 0/1 map from player1/player2; turn null when over; ply counts filled categories', …)
test('run roll resolves after the dice settle with the new dice in the envelope', …)
test('run roll cancelled by newGame resolves roll cancelled', …)
test('run refuses: not your seat, not your turn, game over, stale game, rolling, no rolls left', …)
test('run keep sets the kept set exactly (not a toggle); bad args; nothing rolled', …)
test('run score fills the category and passes the turn; unknown category; category filled', …)
test('event log: roll 1 (automatic) with kept [], roll 2 with the held indices, score, for both seats', …)
test('event log: over entry with totals and winner (and null on a tie)', …)
test('newGame: fresh gameId, rev 0, log reset; nextTurn bumps rev', …)
test('UI guards: with linkBlocksInput() true, die click, uiRoll and uiScore do nothing', …)
test('rendered score rows call uiScore, the Roll button calls uiRoll', …)
```

**Constraints:** yatzy floors 96/94 must hold; existing yatzy tests keep
passing (update any that assert the score-row `onclick` text).

**Verification:** `node --test test/yatzy-*.test.mjs` and the coverage gate.

**Commit after passing.**

---

### Task 7: Shared link client, preference storage and UI control `[Mode: Delegated]`

Depends on Tasks 5 and 6.

**Files:**
- Modify: `chess.html`, `yatzy.html`
- Create: `test/link-fakes.mjs` (fake `fetch`, fake `EventSource`)
- Test: `test/link-client.test.mjs` (runs every case against both pages), `test/link-drift.test.mjs`

**Contracts:**

The shared block sits between `// ===== AGENT LINK (shared: keep identical in
chess.html and yatzy.html) =====` and `// ===== END AGENT LINK =====` and holds
the event log (`linkEvents`, `linkLog`, `linkResetLog`) and the link client.
`test/link-drift.test.mjs` extracts the text between the markers from both
files and asserts it is identical after normalising leading indentation.
Everything page-specific sits outside the block in an adapter each page
defines:

```js
// adapter, defined by each page outside the shared block
const LINK_PREF_KEY            // 'chess_link' | 'yatzy_link'
function linkPrefRead()        // → { agentSeat: 0|1|null, roomId: string|null }; unreadable → { agentSeat: null, roomId: null }
function linkPrefWrite(pref)   // diverting write (see storage below)
function linkEnvelope()        // chessAgent.envelope() | yatzyAgent.envelope()
function linkRun(cmd)          // chessAgent.run | yatzyAgent.run
function linkCanPublish()      // chess: true; yatzy: !isRolling
function linkSeatNames()       // [name0, name1]
function linkRefresh()         // re-render the control into #agentLink and re-apply input blocking (chess: render(); yatzy: renderScorecards() + updateUI())
function agentBumpRev()        // app.rev += 1 (+ persist) | rev += 1
```

```js
// shared block
const link = { agentSeat: null, roomId: null, status: 'off', es: null, inFlight: false, dirty: false,
               backoffMs: 0, retryTimer: null, seen: [] /* last 50 command ids */ };
function linkInit()            // reads pref; if agentSeat !== null starts the link. Called from each page's init.
function linkAgentSeat()       // link.agentSeat (replaces the Task 5/6 stub)
function linkChoose(value)     // control handler: 'off' | '0' | '1'
function linkNotify()          // page calls after every state change; coalesced publish
function linkNudge()           // agentBumpRev(); linkNotify()
function linkBlocksInput()     // status === 'linked' && agentSeat !== null && envelope turn === agentSeat (replaces stub)
function linkControlHtml()     // select (Off / escaped seat names) + status word + Nudge button when blocked + sign-in link on 'sign-in needed'
```

Statuses, exactly: `off`, `connecting`, `linked`, `sign-in needed`,
`unreachable`, `open in another tab`.

Behaviour:
- **Off** (`linkChoose('off')`): close `es`, cancel retry, best-effort
  `fetch(DELETE /play/rooms/<id>, { keepalive: true })` if a room id exists
  and the status was not `off`, write `{ agentSeat: null, roomId }` (room id
  kept), status `off`, `linkRefresh()`.
- **On** (`linkChoose('0'|'1')`): create the room id if absent (16 bytes from
  `crypto.getRandomValues`, hex), write the pref, status `connecting`, then
  publish; on a 200 open `new EventSource('/play/rooms/<id>/commands')`.
- **Publish** (`linkNotify` and internal): no-op when status is `off` or `open
  in another tab`, or `!linkCanPublish()` (the yatzy settle calls `linkNotify`
  again). It is skipped when `JSON.stringify(linkEnvelope())` equals the last
  envelope the relay accepted, except on stream open, a retry and
  `visibilitychange` to visible, which always send *(plan)*. Chess calls
  `linkNotify()` from `render()`, which also runs on square selection, so
  without this skip every tap would publish. One `PUT` in flight at a time; a
  notify during flight sets `dirty` and one more `PUT` follows.
- **Re-render only on a status change.** The client calls `linkRefresh()` only
  when `link.status` actually changes (and on `linkChoose`), never after a
  publish that leaves the status as it was. In chess `linkRefresh()` is
  `render()`, which calls `linkNotify()`, so a refresh after every 200 would
  loop; the unchanged-envelope skip above ends any loop that gets through. Response 200 → if the stream is open, status
  `linked`. 401 → status `sign-in needed`, close `es`, no retry until the
  control changes or the page reloads. Any other status, or a network error →
  status `unreachable`, `console.warn` with the status and body, schedule a
  retry (backoff 1 s doubling to 30 s, reset on success); a retry publishes
  and reopens the stream if it is closed.
- **Stream**: `open` → publish. `error` with `readyState === 0` (browser
  retrying) → status `connecting`; with `readyState === 2` (closed, e.g. a 401
  or 404) → publish as a probe, which then decides the status.
  `event: replaced` → `es.close()`, status `open in another tab`, stop
  publishing and executing.
- **Commands** (`event: command`): parse; ignore an id in `link.seen`; append
  it (keep 50); `await linkRun(cmd)` (an exception → `{ ok: false, error:
  'page error' }`); `POST /play/rooms/<id>/results` with `{ id, ok, error?,
  room: linkEnvelope() }`. A failed results POST is logged, not retried (the
  relay times the command out).
- `visibilitychange` to visible → publish (chess already listens; add the
  call. Yatzy adds a listener).
- All requests send `Content-Type: application/json` on bodies and use the
  default same-origin credentials. Every link function catches its own errors
  and logs them; nothing throws into game code. Game functions call
  `linkNotify()` as their last step.
- Missing `fetch` or `EventSource` (old browser) → status `unreachable`, no throw.

Where pages call `linkNotify()`: chess at the end of `render()` (it runs after
every state change, including renames and pause); yatzy after `scoreCategory`,
`nextTurn`, `newGame`, `applyPlayerNameEdit`, a keep (UI toggle and agent
`keep`), and the roll settle.

Preference storage *(doc)*: chess gains `readKey`-based handling of
`chess_link` with its own unreadable flags mirroring `canonicalBad` /
`recoveryBad` (a parse failure diverts writes to `chess_link_recovery`, read
back in its place; both unreadable → memory only), plus the one-time alert in
the existing style. Yatzy uses `readStore` / `writeStore` with `yatzy_link`.
Valid shape: `{ agentSeat: 0|1|null, roomId: null | /^[0-9a-f]{32}$/ }`.
`resetStats` (chess) and `confirmResetStats` (yatzy) do not touch it.

UI placement: chess — a new `<div class="box" id="agentLink"></div>` in the
panel directly after the `.actions` row; yatzy — `<div id="agentLink"></div>`
inside `.controls` after the Roll button. Styling uses each page's existing
classes (`act`/`btn`, `opt`); no new colours. The select has an accessible
label "Agent plays".

**Test Cases** (`test/link-client.test.mjs`, each run for chess and yatzy via a
`for (const page of [CHESS_PATH, YATZY_PATH])` loop; fakes from
`test/link-fakes.mjs` record every call):

```js
test('link off by default: no fetch, no EventSource at load or after play', …)
test('choosing a seat creates a 32-hex room id, stores the pref, PUTs the envelope, then opens the stream', …)
test('reload with a stored seat returns to the same room id and reconnects', …)
test('stream open + publish 200 → linked; input blocked on the agent turn only; Nudge shown and bumps rev', …)
test('publish 401 → sign-in needed with the hub login link; no retry scheduled', …)
test('publish 500 / network error → unreachable with backoff 1s, 2s, 4s … capped at 30s; success resets', …)
test('publish 413 / 400 logs the response with console.warn and shows unreachable', …)
test('notify during an in-flight PUT coalesces into exactly one more PUT', …)
test('an idle linked page makes no further PUTs after the first one settles (no render loop)', …)
test('chess: selecting a square re-renders but does not publish an unchanged envelope', …)
test('stream error readyState 0 → connecting; readyState 2 → probe publish', …)
test('replaced → EventSource closed, open in another tab, no further publishes, commands ignored', …)
test('command: runs once, posts { id, ok, room } with the post-command envelope; duplicate id ignored', …)
test('command refusal is posted with ok false and the error string', …)
test('a throwing linkRun posts page error and the page keeps working', …)
test('Off: DELETE sent with keepalive, stream closed, pref keeps the room id, input unblocked at once', …)
test('input never blocked in connecting, unreachable, sign-in needed or open in another tab', …)
test('seat names are escaped in the control', …)
test('unreadable pref reads as Off and is never overwritten; writes go to <key>_recovery', …)
test('both pref copies unreadable → memory only, no write to either', …)
test('stats reset leaves the link pref in place', …)
test('visibilitychange to visible republishes', …)
test('yatzy: no publish while a roll is in flight; one publish when it settles', …)
```

`test/link-drift.test.mjs`: both markers present exactly once per file; the
blocks match; the block contains no page-specific identifier (`chessAgent`,
`yatzyAgent`, `app.`, `currentSeatNo`).

**Constraints:** coverage floors hold for both pages (the shared block is
measured separately in each page, so each page's run of `link-client.test.mjs`
must enter every shared function). CSP meta tags unchanged.

**Verification:** `node --test test/*.test.mjs` and the coverage gate.

**Commit after passing.**

---

### Task 8: End-to-end suites against a real relay `[Mode: Delegated]`

Depends on Tasks 3 and 7.

**Files:**
- Create: `test/page-bridge.mjs` (bridge a vm-loaded page's `fetch` and `EventSource` to a real relay)
- Test: `test/agent-link-chess.test.mjs`, `test/agent-link-yatzy.test.mjs`

**Contracts:**

```js
// test/page-bridge.mjs
export function bridgePage(sandbox, { relayUrl, origin = 'https://mase.fi' })
// installs sandbox.fetch: rewrites a leading '/play/' to `${relayUrl}/page/`, adds `Origin: origin`
//   on non-GET, returns a minimal Response-like ({ ok, status, json(), text() }) built in the sandbox realm.
// installs sandbox.EventSource: a class over node:http GET to the rewritten URL that parses SSE
//   (`event:` / `data:` / comment lines), dispatches 'open', 'command', 'replaced', 'error' to
//   addEventListener listeners, tracks readyState 0/1/2, and close().
// installs real setTimeout/clearTimeout (the default sandbox's are no-ops); leaves setInterval a no-op
//   for chess so its clock tick does not keep the process alive.
// returns { closeAll() } that closes every open bridged stream.
```

Node 24 has no global `EventSource`, which is why the bridge implements one.

**Test Cases:**

```js
// test/agent-link-chess.test.mjs
test('agent plays black: the room becomes due after the human move, the agent move lands on the board', …)
  // load chess, linkChoose('1'), human plays e2e4 via run(), wait?after=0 lists the room,
  // POST /agent/rooms/:id/commands { seat: 1, action: 'move', args: { move: 'e5' }, gameId }
  // → 200 ok, room.state.moves = ['e4','e5'], the page's game.moves matches
test('agent command on the human turn is refused with not your turn through the relay', …)
test('agent resign ends the game; the room is due once under gameId:over', …)
test('switching Off deletes the room and the next agent command is 404 unknown room', …)

// test/agent-link-yatzy.test.mjs
test('agent plays seat 1 for a full turn: roll, keep, roll, score; events show the human rolls first', …)
test('the agent is woken only after its automatic first roll has settled', …)
  // wait answers with state.rolling === false and a roll event with rollNo 1 for the agent seat
test('a second tab replaces the first: the first shows open in another tab and stops executing', …)
```

**Constraints:** each test starts its own relay with `startRelay()` and closes
it plus all bridged streams in `after`/`t.after`, so `node --test` exits.

**Verification:** `node --test test/*.test.mjs` and the coverage gate.

**Commit after passing.**

---

### Task 9: Dev server and living docs `[Mode: Direct]`

Depends on Task 8.

**Files:**
- Create: `relay/dev-serve.mjs` — manual tool: starts a relay (`createRelay`,
  origin `http://127.0.0.1:<port>`) and on the same loopback port serves the
  repo's top-level `*.html` and proxies `/play/*` to the relay's `/page/*` in
  process. `node relay/dev-serve.mjs [port]`; prints the page URLs and the
  agent base URL. Used for real-browser checks (Task 11), not by the service.
  Excluded from the coverage gate.
- Create: `docs/agent-link.md` — living description written from the code:
  protocol (envelope, due rule, every endpoint, error strings, limits), the
  three page pieces and their contracts, statuses, the shared-block rule and
  drift test, the dev server, operations (unit name, port, logs via
  `journalctl -u singlepagers-relay`, restart behaviour). Notes that `cursor`,
  `/agent/wait` and `/agent/rooms/:id/commands` are a contract with pulse
  (`~/Projects/pulse/docs/plans/2026-12-13-game-wake-design.md`). Records
  that a yatzy `score` result's `room` already shows the next seat's turn
  with `state.rolling` true, because `scoreCategory` passes the turn and
  starts the next automatic roll synchronously.
- Modify: `CLAUDE.md` — Apps lines for chess/yatzy mention the optional agent
  link; Key Patterns: the relay is an optional, off-by-default dependency of
  chess and yatzy, and the link block must stay identical in both; a short
  Agent link section pointing at `docs/agent-link.md`; Deploy: the relay unit
  restarts on `deploy`, the hook still publishes only top-level `*.html`;
  Tests: relay suites and their floors. Stay within the CLAUDE.md size guard;
  detail goes in the subdoc.
- Modify: `docs/storage.md` — `chess_link` / `yatzy_link`, their recovery
  copies, and that stats resets leave them alone.
- Modify: `docs/testing.md` — `test/link-fakes.mjs`, `test/page-bridge.mjs`,
  `test/relay-harness.mjs`, the drift test.

**Verification:** `node relay/dev-serve.mjs 3561` starts and serves
`/chess.html`; `xh PUT :3561/play/rooms/$(openssl rand -hex 16) game=x` (no
Origin header) gives 403. Full suite + coverage gate pass.

**Commit after passing** (docs amend into this commit, per repo rules).

---

### Task 10: Service unit, nginx location, VPS reference docs, deploy `[Mode: Direct]`

Depends on Task 9.

**Files:**
- Create: `systemd/singlepagers-relay.service` (tracked copy; header comment says so)
- Host: `/etc/systemd/system/singlepagers-relay.service` (copy of the tracked file),
  `/etc/nginx/sites-available/default` (new location)
- Helm repo (sibling worktree via `helm worktree add helm`): the VPS reference
  docs — the nginx location in `modules/reference/nginx.md` (mase.fi vhost
  section), the unit in the per-unit table of `modules/reference/systemd-sandbox.md`.
  Read `docs/modules.md` § Authoring a module there first.

**Contracts — unit** (follow card-games' in-unit house set, loopback only):
`Description=Singlepagers agent link relay`, `After=network.target`,
`User=mase`, `WorkingDirectory=/home/mase/Projects/singlepagers`,
`ExecStart=/usr/bin/node relay/server.mjs`,
`Environment=NODE_ENV=production RELAY_PORT=3560 RELAY_ORIGIN=https://mase.fi`,
`Restart=always`, `RestartSec=2`, the clean-tree guard as
`ExecStartPre=+/usr/sbin/runuser -u mase -- /home/mase/.local/bin/refuse-dirty-tree /home/mase/Projects/singlepagers docs '*.md'`,
house sandbox (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome=tmpfs`,
`BindReadOnlyPaths=/home/mase/Projects/singlepagers`,
`BindPaths=/home/mase/Projects/singlepagers/.git`, `PrivateTmp`,
`PrivateDevices`, `ProtectKernelTunables/Modules/ControlGroups`,
`ProtectClock`, `ProtectHostname`, `RestrictNamespaces`, `RestrictRealtime`,
`RestrictSUIDSGID`, `LockPersonality`,
`RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`, `CapabilityBoundingSet=`),
`IPAddressAllow=localhost`, `IPAddressDeny=any`, `MemoryMax=512M`,
`WantedBy=multi-user.target`. Port 3560 *(plan)*: re-check before use with
`ss -ltn | rg ':3560\b'` and `helm project list` that nothing holds it; if
taken, pick the next free 35xx and use it everywhere.

Install: `sudo cp systemd/singlepagers-relay.service /etc/systemd/system/ &&
sudo systemctl daemon-reload && sudo systemctl enable --now
singlepagers-relay`, run after the code is on master (the unit runs the main
checkout). `deploy --dry-run` must then list `singlepagers-relay` as a restart
target.

**Contracts — nginx** (mase.fi vhost, next to the other hub-gated locations;
backup first to `/etc/nginx/sites-backups/default.20261213`):

```nginx
# singlepagers agent link: the relay's page surface (singlepagers docs/agent-link.md).
# Hub-gated like /dj/jam/ and /news/. Only /page/ is proxied; /agent/ stays loopback-only
# and the relay refuses any /agent/ request carrying the forwarding headers set here.
location ^~ /play/ {
    auth_request /_auth;
    error_page 401 = @unauth;
    limit_req zone=general burst=20 nodelay;
    client_max_body_size 320k;
    proxy_pass http://127.0.0.1:3560/page/;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 1h;
    add_header Cache-Control "no-store" always;
    include snippets/security-headers.conf;
}
```

`sudo nginx -t && sudo systemctl reload nginx`.

**Verification:**
- `systemctl status singlepagers-relay` active; `xh :3560/agent/` (from the
  VPS) returns the usage text; `ss -ltnp | rg 3560` shows `127.0.0.1` only.
- `xh -h https://mase.fi/play/rooms/$(openssl rand -hex 16)` → 401 with the
  JSON body; with `Sec-Fetch-Mode:navigate` → 302 to the hub login.
- `xh -h https://mase.fi/agent/` → not proxied (the webroot's 404).
- `deploy` (run in background, read its output file): lands, pushes, the
  Forgejo hook publishes the pages, the relay restarts. Then
  `https://mase.fi/chess.html` and `/yatzy.html` serve the new markup
  (`agentLink` present) and `https://mase.fi/test/smoke.html` still 404s.
- Helm sibling worktree: commit the reference-doc changes and deploy it with
  the command `helm worktree add` printed; then `helm worktree remove helm`.

**Commit** the unit file with the Task 9 docs' operations section updated if
anything changed during install.

---

### Task 11: Live verification, feature log, hand-off `[Mode: Direct]`

Depends on Task 10.

1. **Real browser, dev server:** `node relay/dev-serve.mjs 3561` (background).
   With caxi (`helm skill load browser-verify` first): open
   `http://127.0.0.1:3561/yatzy.html`, choose the agent seat 2 in the
   control, confirm status `linked`; from the shell `xh
   :3561/agent/rooms` lists the room; play the human turn by clicking; `xh
   ':3561/agent/wait?after=0&timeout=5'` lists it due with settled dice; send
   `roll`, `keep`, `roll`, `score` through `/agent/rooms/:id/commands` and
   confirm with `caxi` that the dice animate and the score lands on the
   scorecard. Repeat on `chess.html` with one move. Check the 390×844
   viewport renders the control without overflow. Stop dev-serve and `caxi stop`.
2. **Live production relay:** on the VPS, `xh :3560/agent/rooms` answers;
   a `PUT` to `:3560/page/rooms/<hex>` with `Origin: https://mase.fi` and a
   valid envelope, then `wait?after=0&timeout=0`, lists it; delete it after.
   The signed-out `/play/` 401 and 302 from Task 10 are re-run against the
   deployed build.
3. **Signed-in phone check:** a headless session cannot hold Mase's hub
   login, so the end-to-end check through nginx with a real cookie is Mase's:
   say so in the final report with the exact steps (open
   `https://mase.fi/yatzy.html` signed in, choose Agent plays → seat 2, expect
   `linked`; the session can then confirm the room in `xh :3560/agent/rooms`).
4. `deploy --update "Chess and yatzy can link to an agent on the server: pick
   a seat under Agent plays and it plays that seat"` if the feature was not
   already logged by Task 10's deploy.
5. Close idea #8611 (Juno's request for a state-and-move interface on the chess
   page) as done by this feature — `helm idea --help` for the verb.
6. Launch the pulse pickup exactly as written in the design doc's Hand-off
   section (the `helm session create pulse - --model opus --design …` block,
   including its "Relay contract as built" line). Report the launched session
   id.

---

## Execution
**Skill:** Subagent Dev (if included in your instructions)
- Mode A tasks: orchestrator implements directly
- Mode B tasks: Dispatched to subagents
- Parallel: Tasks 1–3 (relay, sequential among themselves), Task 5 and Task 6
  touch disjoint files and can run alongside them. Task 7 waits for 5 and 6;
  Task 8 for 3 and 7.

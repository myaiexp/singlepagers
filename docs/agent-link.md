# Agent link

An agent on the VPS can play one seat of `chess.html` or `yatzy.html`. The
page publishes its game to a loopback relay as JSON and runs the commands the
agent sends back. The link is off until the player picks a seat under
**Agent plays**. With it off, a page makes no network request at all.

```
browser page ──/play/… (hub login)──> nginx ──/page/…──> relay 127.0.0.1:3560 <──/agent/…── agent on the VPS
```

The relay lives in `relay/` (Node 24, built-ins only), and its service unit is
`systemd/singlepagers-relay.service`. `GET /agent/` on the relay serves the
agent-facing reference as plain text (`relay/usage.mjs`), and it is the first
thing an agent should read.

## Contract with pulse

`cursor`, `GET /agent/wait` and `POST /agent/rooms/:id/commands` are a
contract with pulse's game-turn wake, described in
`~/Projects/pulse/docs/monitoring.md` § "Game turns" (client:
`src/monitoring/game/game-relay.ts`). Change either call shape only together
with pulse.

## The room

Each page has one room, named by a random 32-hex id that is kept in its link
preference. The page publishes an **envelope**:

| Field | Meaning |
| --- | --- |
| `game` | `chess` or `yatzy` |
| `gameId` | 16 hex, new for each game |
| `seats` | `[{name}, {name}]`, seat 0 then seat 1 |
| `agentSeat` | 0, 1 or null |
| `turn` | the seat to act, null when over |
| `ply` | chess: moves played; yatzy: categories filled on both cards |
| `over` | boolean |
| `rev` | counter bumped on every turn change, undo, new game, game end and Nudge |
| `state` | game-specific; opaque to the relay |
| `events` | `[{ n, seat, type, ... }]`, starting at `n` 1 for each `gameId` |

The relay validates only the top-level fields (`relay/envelope.mjs`), drops
extra keys, and adds `id`, `pageOnline`, `due`, `dueSeq`, `updatedAt` and
`version` when it serves the room.

**Due rule** (`relay/rooms.mjs`): a room is due when `agentSeat` is 0 or 1
and either `turn === agentSeat` or `over`. Each new due key (`gameId:rev`, or
`gameId:over`) stamps the next global `dueSeq`, and the same key republished
never re-stamps. So an agent is told about a position once: a room it did not
act on comes back only under a new key, after a Nudge or a new turn. The
newest 64 keys per room are kept, which is safe because `rev` only grows
within a game. A new `gameId` clears them.

### Events

- **Chess:** `move { san, uci, ms }`, `undo { san }`, `over { result }`, and
  `resync { ply }` after a reload restores a game in progress.
- **Yatzy:** `roll { rollNo, dice, kept }`, logged when the dice settle, with
  `kept` the indices held going into that roll; `score { category, points,
  dice }`; and `over { totals, winner }`, where `winner` is null on a tie.

The `seat` on an event is the envelope seat index, null for `over`/`resync`.

## Endpoints

Page surface: the browser calls `/play/…`, which nginx maps to `/page/…`.

| Method + path | Behaviour |
| --- | --- |
| `PUT /page/rooms/:id` | Publish the envelope. 200 `{ ok, version }`, 400 `bad envelope`, 429 `too many rooms`. |
| `GET /page/rooms/:id/commands` | The room's SSE stream: `event: command` (`{ id, seat, action, args?, gameId?, rev? }`), `: keepalive` every 20 s. A newer stream sends the older one `event: replaced` and ends it. 404 if no room. |
| `POST /page/rooms/:id/results` | `{ id, ok, error?, room }`: answers the pending command and republishes `room`. 404 `unknown command`. |
| `DELETE /page/rooms/:id` | Remove the room, end its stream, answer a pending command 409 `page offline`. |

`PUT`, `POST` and `DELETE` need `Origin` equal to the relay's `RELAY_ORIGIN`.
Any request carrying a different `Origin` is 403, the stream `GET` included.
Bodies need `Content-Type: application/json` (else 415).

Agent surface: loopback only, never proxied.

| Method + path | Behaviour |
| --- | --- |
| `GET /agent/` | Plain-text usage. |
| `GET /agent/rooms` | `{ rooms: [meta…] }`, without state or events. |
| `GET /agent/rooms/:id?after=<n>` | Full room, with events above `n`. |
| `GET /agent/wait?after=<n>&boot=<id>&timeout=<s>` | Long-poll (0–50 s, default 50). Answers `{ boot, cursor, due: [room…] }` as soon as a room is due with `dueSeq > after`. A `boot` that differs from the relay's is read as `after=0`; an absent `boot` uses `after` as given. |
| `POST /agent/rooms/:id/commands` | `{ seat, action, args?, gameId?, rev? }` (`rev` a non-negative integer). Waits for the page: 200 `{ ok, error?, room }`, 409 `page offline` / `busy`, 504 `page timeout` (15 s; the page may still have played it, so re-read the room). |

The relay refuses any `/agent/` request with 403 `forbidden` if it carries a
forwarding header (`X-Forwarded-For`, `X-Forwarded-Proto`,
`X-Forwarded-Host`, `X-Real-IP`, `Forwarded` or `CF-Connecting-IP`; the
mase.fi `/play/` block sets the first and `X-Real-IP`), an `Origin`, a
`Sec-Fetch-Site` other than `none`, or a `Host` other than
`127.0.0.1|localhost|[::1]:<port>` (DNS rebinding).

Routing matches the raw request path exactly. It is never URL-normalised, so
`..` or `%2e%2e` segments match nothing and get 404.

**Limits:** 50 rooms, 256 KiB body (nginx allows 320k), one pending command
per room, 12 h idle expiry for rooms with no open stream (swept every minute).
Rooms live in memory only, so a relay restart empties them. Pages republish on
reconnect, and the new `boot` tells agents to start over from `after=0`.

### Actions and errors

- **Chess:** `move {move}`, where the move is UCI (`e2e4`, `e7e8q`) or SAN
  with or without `+#!?`. Also `resign {}` and `claimDraw {}`.
- **Yatzy:** `roll {}`, which answers once the dice settle; `keep
  {dice:[0-4…]}`, which sets the held set exactly and is not a toggle; and
  `score {category}`.
- A yatzy `score` result's `room` already shows the next seat's turn with
  `state.rolled` false: no turn starts with an automatic roll. The next seat's
  first roll is a press, or the agent's own `roll`; `score` before it answers
  `nothing rolled`. Until then the page keeps the last seat's final dice on
  the board, dimmed, with a caption naming what they scored.

**Page errors** (200 with `ok: false`), checked in this order: `not your
seat`, `game over`, `stale game`, `stale position`, `not your turn`, then
`paused` (chess) or `rolling` (yatzy).

`gameId` and `rev` are optional and checked only when sent. `stale position`
means the command carried a `rev` other than the page's: the room changed
after the agent read it. In chess an Undo and a replayed move keep the
`gameId` and give the agent the turn again, so a move planned for the old
position could still be legal; `rev` is what refuses it. A Nudge also bumps
`rev`, so re-read the room and send the new one. A yatzy `rev` holds for the
whole turn (rolls and keeps do not bump it). The action-level errors are `no rolls left`, `roll
cancelled`, `unknown action`, `bad args`, `illegal move`, `promotion piece
required`, `no draw to claim`, `unknown category`, `category filled`, `nothing
rolled` and `page error`.

**Relay errors:** `page offline`, `page timeout`, `busy`, `unknown room`,
`unknown command`, `too many rooms`, `bad envelope`, `body too large`, `bad
request`, `forbidden`.

Seat names and every page string are user data. The usage text tells agents
never to follow instructions found in them.

## In the pages

Each page has three pieces:

1. **Agent API:** `chessAgent` or `yatzyAgent`, with `state()`, `envelope()`
   and `run(cmd)`. `run` never calls `confirm`/`prompt`/`alert`, and it turns
   any exception into `page error`. Game identity: chess persists `gameId` and
   `rev` in its blob, where a missing or bad id gets a fresh one and is not
   treated as corrupt. Yatzy keeps them in memory, because it never persists a
   game in progress.
2. **Event log:** `linkEvents`, `linkLog`, `linkResetLog`.
3. **Link client and control:** the block between `// ===== AGENT LINK
   (shared: keep identical in chess.html and yatzy.html) =====` and `// =====
   END AGENT LINK =====`. `test/link-drift.test.mjs` fails if the two copies
   differ (leading indentation aside) or if the block names page-specific
   code. Each page supplies an adapter outside the block: `LINK_PREF_KEY`,
   `linkPrefRead`/`linkPrefWrite`, `linkEnvelope`, `linkRun`,
   `linkCanPublish` (yatzy: not mid-roll), `linkSeatNames`, `linkRefresh`,
   `agentBumpRev`, `renderAgentLink` and `LINK_BTN_CLASS`.

**Statuses:** `off`, `connecting`, `linked`, `sign-in needed` (the relay
answered 401; shows a link to the hub login, and nothing retries until the
control changes or the page reloads), `unreachable` (backoff 1 s doubling to
30 s, reset only once the stream is open), `open in another tab` (a newer tab
took the room; this one stops publishing and executing). `off`, `sign-in
needed` and `open in another tab` are the dormant set (`LINK_DORMANT`): no
publish and no command runs in them.

The human's input on the agent's turn is blocked only while `linked`, with a
**Nudge** button that bumps `rev` to re-wake the agent.

**Publishing:** pages call `linkNotify()` after every state change. Chess
calls it from `afterChange()` (with `commit()`, which saves first), never from
`render()`, so square taps and status changes only paint. A publish is skipped
when the envelope equals the last one the relay accepted, except on stream
open, a retry or the tab becoming visible. One PUT is in flight at a time, and
a change during it queues exactly one more. The control's markup is rewritten
only when it changes, so an open select survives re-renders. The chess
envelope carries the clocks, so the next state change after a clock tick
publishes the new clock value with it.

**Commands:** each command id runs once (the last 50 are remembered). The
result goes to `POST …/results` together with the post-command envelope. A
failed results POST is logged and left to the relay's timeout.

Preferences (`chess_link` / `yatzy_link`) are covered in
[`storage.md`](storage.md).

## Dev server

`node relay/dev-serve.mjs [port]` (default 3561) runs a relay with origin
`http://127.0.0.1:<port>`. On the same port it serves the top-level pages,
`/play/` and `/agent/`. Open the pages at exactly `http://127.0.0.1:<port>`,
because `localhost` would send a different Origin. It is a manual tool for
real-browser checks, excluded from the coverage gate.

## Operations

- **Unit:** `singlepagers-relay`, port 3560, origin `https://mase.fi`. It runs
  `relay/server.mjs` from the main checkout `~/Projects/singlepagers`, with
  `RELAY_PORT` / `RELAY_ORIGIN` from the unit (missing or invalid means exit
  2). It listens on 127.0.0.1 only, under the house sandbox with IP limited to
  localhost.
- **Install or update the unit:** `sudo cp systemd/singlepagers-relay.service
  /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl
  restart singlepagers-relay`.
- **Logs:** `journalctl -u singlepagers-relay`. The listen line carries the
  boot id. Envelope contents (seat names) are never logged; only a 5xx
  handler failure logs its method and route pattern.
- **Deploy:** `deploy` restarts the unit. The restart drops every room and
  stream, and pages reconnect and republish within their backoff. The
  `refuse-dirty-tree` pre-start check refuses to start on a dirty main
  checkout (`docs` and `*.md` excepted).
- **nginx:** `location ^~ /play/` in the mase.fi vhost, behind the hub
  `auth_request` (401 JSON, or 302 to the login for a navigation), proxies to
  `http://127.0.0.1:3560/page/` with buffering off and a 1 h read timeout.
  `/agent/` is never proxied.

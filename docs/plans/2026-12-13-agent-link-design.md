# Agent link: let an agent play chess and yatzy without the screen

Approved by Mase on 2026-12-13.

## Goal

An AI agent plays a seat in `chess.html` or `yatzy.html` by reading JSON state
and sending commands. It needs no screenshots, no pointer and no keyboard focus
on the device showing the game, and it works when the game is open on a phone.
The agent also sees what the human did since its last turn: in yatzy every roll,
which dice were kept and what was scored.

The agent that matters is Juno. She runs on the same server as the relay and is
woken by her own runtime, which is designed in that runtime's repo. This doc
covers the pages, the relay, and the contract her runtime builds against.

## Decided forks

- **Transport is a relay service on mase.fi.** The page talks to it over
  same-origin HTTP; the agent talks to it over loopback. Browser remote
  debugging and a window-title/typed-command channel were considered and
  dropped: both need access to the machine showing the game and neither works
  on a phone.
- **The relay is game-agnostic.** It stores and forwards state, events and
  commands. The page stays the only rules authority.
- **The relay does not wake anyone.** It offers a long-poll that answers when a
  room needs the agent. Waking the agent belongs to the agent's runtime.
- **The browser side is gated by the hub login.** Only a browser signed in at
  the hub can open a room. Everyone else gets the normal game with the link
  unavailable.
- **Relay code lives in this repo.** Page and relay change in one commit and
  one test run drives a real page against the real relay.
- **Link code is inlined in both pages**, duplicated, so each page is still one
  file and works standalone with the link off.
- **The link is off by default.** With it off the page makes no network
  request.
- **Roll history goes to the agent only.** No new history UI in yatzy.
- **`palaute.html` is not touched.** Its promise that nothing leaves the
  browser stays true.

## Architecture

```
browser (chess.html / yatzy.html)
   |  same-origin HTTPS, hub login required
   v
nginx  /play/...  ->  relay  /page/...        (loopback service)
                      relay  /agent/...   <-  agent on the server (loopback only)
```

One Node process, no dependencies, bound to loopback. Rooms live in memory. A
relay restart loses nothing that matters: every publish from the page carries
the complete state and event log, so the next publish rebuilds the room.

The relay has two path prefixes on one port:

- `/page/…` is what nginx exposes under `https://mase.fi/play/…`.
- `/agent/…` is never proxied. The relay also refuses an `/agent/` request that
  carries any forwarding header nginx sets, so a future nginx mistake cannot
  expose it.

## The room

A room is one browser's copy of one game page. The page creates the room id
(128 random bits from `crypto.getRandomValues`, hex) the first time the link is
switched on and keeps it with the link preference, so a reload returns to the
same room. Tabs of one browser share localStorage and therefore one room id;
the stream replacement rule below keeps only one of them active.

Each publish replaces the room's content with this envelope:

```json
{
  "game": "yatzy",
  "gameId": "k3f9…",
  "seats": [{ "name": "Mase" }, { "name": "Juno" }],
  "agentSeat": 1,
  "turn": 0,
  "ply": 7,
  "over": false,
  "rev": 12,
  "state": { },
  "events": [ ]
}
```

The relay reads only the envelope fields. `state` and `events` are opaque to it.

- `gameId` is 64 random bits, hex. `events` restarts at `n` 1 with every new
  `gameId`, so a consumer keys its event cursor by `gameId`, not by room.
  - Chess: created in `newGameStart` and persisted in the `chess_v1` blob, so a
    reload continues the same game. A stored blob without one (written before
    this change) gets a fresh id; that is not a corrupt blob.
  - Yatzy: the page does not persist an in-progress game, so a reload is a new
    game. A `gameId` is created at page load and in `newGame`.
- `seats` are indexed 0 and 1 in both games. Yatzy's internal seat numbers
  (1 | 2) are mapped at the envelope boundary. In chess the index is
  `app.seats`' index; which colour each seat plays is in `state`.
- `agentSeat` is 0, 1 or `null` (link on with nobody chosen is not a state:
  Off sends nothing).
- `turn` is the seat index to move, `null` once `over` is true.
- `ply` counts completed turns, for display. In chess it is the half-move
  count; in yatzy it is the number of categories scored so far by both seats.
- `rev` is a counter the page bumps on every turn change, undo, new game and
  Nudge (see UI), and never on the agent's own commands inside its turn (a
  yatzy roll or keep). It never decreases within a `gameId`: chess persists it
  with the game, yatzy starts it at 0 with each `gameId`.

### When a room is due

A room is **due** when `agentSeat` is 0 or 1 and either `turn === agentSeat` or
`over` is true. Its **due key** is `gameId:rev`, or `gameId:over` once the game
has ended. Each time a room becomes due with a due key it has not had before,
the relay stamps it with the next value of a process-wide counter, `dueSeq`.
Because `rev` only grows, an undo followed by a replay, or a Nudge after a
reload, always produces a new key. The agent's own commands inside its turn
leave `rev` alone, so they never re-stamp the room.

## Page surface (`/play/…` in the browser, `/page/…` at the relay)

All requests are same-origin and carry the hub cookie. Writes must send
`Content-Type: application/json` and an `Origin` equal to the configured site
origin; the relay refuses anything else, because the hub cookie is also sent
from sibling subdomains.

| Call | Purpose |
| --- | --- |
| `PUT /play/rooms/:id` | Publish the envelope. Response: `{ ok, version }`. |
| `GET /play/rooms/:id/commands` | Server-sent events. Each event is one command: `{ id, seat, action, args }`. A comment line every 20 s keeps intermediaries from closing the stream. |
| `POST /play/rooms/:id/results` | The page's answer to one command: `{ id, ok, error?, room }`, where `room` is the envelope after the command. The relay stores `room` exactly as a publish, then answers the agent, so the agent's response can never carry a stale room. A result for an id that is not pending (unknown, or already timed out) is answered 404 and ignored. |
| `DELETE /play/rooms/:id` | Sent when the link is switched off. |

One command stream per room. A newer connection replaces the older one; the
relay sends the older one a `replaced` event and closes it. On `replaced` the
tab calls `close()` on its `EventSource` (otherwise it would reconnect and
take the stream back), stops publishing and executing commands, and shows
"open in another tab". It resumes only when the control is changed or the page
is reloaded.

Delivery is at most once. The relay sends each command once, to the stream
open when it arrives, and never resends it on a reconnect. The page executes
each command `id` at most once (it remembers the recent ids), so a duplicate
delivery cannot play twice.

The page publishes after every state change, on stream open and on
`visibilitychange` to visible. Mobile browsers drop the stream when the tab is
backgrounded or the screen locks; `EventSource` reconnects by itself and the
publish on open brings the relay up to date.

## Agent surface (`/agent/…`, loopback only)

| Call | Purpose |
| --- | --- |
| `GET /agent/` | Plain-text usage for an agent that has never seen the relay. |
| `GET /agent/rooms` | Every room: id, envelope fields without `state`/`events`, `pageOnline`, `due`, `dueSeq`, `updatedAt`. |
| `GET /agent/rooms/:id?after=<n>` | Full envelope; `events` limited to those with `n` above `after`. |
| `GET /agent/wait?after=<dueSeq>&boot=<id>&timeout=<s>` | Long-poll. Answers at once when any room is due with `dueSeq` above `after`, otherwise when one becomes so, otherwise empty at the timeout (max 50 s). Response: `{ boot, cursor, due: [room…] }`, each room with its full envelope. |
| `POST /agent/rooms/:id/commands` | `{ seat, action, args, gameId? }`. Held until the page answers. Response: `{ ok, error?, room }` with the envelope after the command. |

`boot` is a random id the relay picks at start. A `wait` whose `boot` differs
from the relay's is treated as `after=0`, so after a relay restart every room
that is still due is reported once more. `wait` is level-triggered: a room is
reported only while it is still due, so a repeat can only announce a turn that
is still waiting.

`cursor` is the highest `dueSeq` the relay has issued when it answers. Every
room that is due with a `dueSeq` above `after` and at most `cursor` is in that
answer, so passing `cursor` as the next `after` skips nothing. A room the agent
was told about and did not act on keeps its `dueSeq`, which is now at or below
the agent's `after`: it is announced again only after a Nudge or a new turn
gives it a new due key. `timeout` is 0 to 50 seconds (0 answers at once);
anything else is HTTP 400. `after` must be a non-negative integer.

Command outcomes:

- Page stream not connected: answered at once, HTTP 409, `error: "page offline"`.
- Page does not answer within 15 s: HTTP 504, `error: "page timeout"`. The
  page may still have played the command; the agent re-reads the room before
  trying again.
- A command is already pending for the room: HTTP 409, `error: "busy"`.
- The page refused it: HTTP 200 with `ok: false` and the page's reason.

A stream that drops while a command is pending does not fail the command: the
page answers over `POST /results`, not the stream, so the command waits for
the answer or the 15 s timeout. The relay remembers no outcome after it
answers the agent; a restart drops pending commands, and their agents get a
closed connection.

## In the pages

Each page gains three pieces. They are the same shape in both files.

### 1. Agent API

One object per page (`chessAgent`, `yatzyAgent`) with `state()`, `envelope()`
and `run(command)`. `run` calls the same game functions the buttons reach
(`playMove`, `endGame`, `rollDice`, `scoreCategory`, …), so rules, clocks,
statistics and animations behave exactly as for a tap. It never opens
`confirm()` or `prompt()`. Every refusal returns `{ ok: false, error:
"<reason>" }`; today `tapSquare` and `rollDice` return silently on an illegal
or mistimed action, so `run` checks first and calls only when the action will
take effect.

Two refactors this needs:

- Chess `resign()` opens `confirm()` itself. It splits into the button's
  confirm wrapper and a core that ends the game for the side to move; `run`
  calls the core.
- The input block (see UI) sits in the UI entry points only: chess
  `tapSquare` and `choosePromo` plus the resign, offer-draw and claim-draw
  buttons; yatzy's die click listener, the Roll button and the scorecard row
  `onclick` (which today calls `scoreCategory` directly, so it gains a UI
  wrapper). `run` calls the cores below those entry points and is never
  blocked by it.

`run` refuses a command when `seat` is not `agentSeat`, when it is not that
seat's turn, when the game is over, when a `gameId` is given and differs from
the current one, (chess) when the game is paused, and (yatzy) while a roll is
in flight. An unknown `action` or malformed `args` is refused too.

Chess actions:

- `move { move }` accepts UCI (`e2e4`, `e7e8q`) or SAN (`Nf3`). SAN matches a
  legal move's SAN with any trailing `+`, `#`, `!` or `?` ignored on both
  sides. An illegal or unparseable move is refused, never guessed.
- `resign {}`.
- `claimDraw {}`, valid only when the page would show the claim button.

Chess `state`: FEN, colour to move, which seat plays which colour, legal moves
as `{ uci, san }`, the SAN move list, last move, check flag, result, both clocks
in ms, whether a draw can be claimed, whether the game is paused.

Yatzy actions:

- `roll {}`. The roll finishes on a 500 ms timer, so the page answers the
  command when the dice have settled, with the final dice in the envelope. A
  roll cancelled before it settles (a human starts a new game) is answered
  `ok: false, error: "roll cancelled"`. Refused with no rolls left.
- `keep { dice: [indices] }` sets the kept set exactly; it is not a toggle.
  Indices are distinct integers 0-4. Refused under the same conditions that
  make `toggleKeepDie` a no-op (nothing rolled yet this turn).
- `score { category }` with the page's own category id. Refused for an
  unknown id or a category that seat has already filled.

The page rolls the first roll of every turn by itself (`nextTurn`, `newGame`
and `init` call `rollDice`). The agent's turn therefore starts with roll 1
already taken; its `roll` commands are rolls 2 and 3. That first roll is
logged like any other. While a roll is in flight the yatzy page does not
publish; it publishes when the dice settle, so a room never becomes due
showing dice that are still rolling.

Yatzy `state`: dice, kept flags, rolls left, whether a roll is in flight,
whether the seat has rolled this turn, both scorecards (per category score or null, upper total, bonus, grand
total), the category list with ids and labels, and for the seat to move the
score each open category would give with the current dice.

### 2. Event log

An append-only array per game, each entry `{ n, seat, type, … }` with `n`
increasing from 1. It records both seats.

- Chess: `move { san, uci, ms }`, `undo`, `over { result }`.
- Yatzy: `roll { rollNo, dice, kept }` where `kept` is which dice were held
  going into that roll, `score { category, points, dice }`,
  `over { totals, winner }`.

The log is not persisted. After a chess reload mid-game the log restarts with
one `resync` entry; `state` (which carries the full move list) is the truth and
the log is narration.

### 3. Link client and UI

A small control near the existing action buttons: **Agent plays: Off / ‹seat 1
name› / ‹seat 2 name›**, plus one status word:

| Status | Meaning |
| --- | --- |
| off | No network activity. |
| connecting | Stream opening or reconnecting. |
| linked | Stream open, last publish accepted. |
| sign-in needed | The relay answered 401. Shows a link to the hub login. |
| unreachable | Network or server error; retries with backoff. |
| open in another tab | This tab's stream was replaced. |

Seat names go through each file's `escapeHtml()` like every other
user-controlled value.

While the status is `linked` and it is the agent seat's turn, board and dice
input for that turn is blocked, so a stray tap cannot play the agent's move. A
**Nudge** button appears in that state; it bumps `rev` and republishes, which
makes the room due again under a new key. In every other status input is never
blocked, and choosing **Off** hands the seat back to the human at once, so a
missing agent cannot strand a game.

The preference `{ agentSeat, roomId }` lives in its own key per page,
`chess_link` and `yatzy_link`, and follows the Storage rules in `CLAUDE.md`
like the other keys: an unreadable value reads as Off and is never
overwritten, so writes divert to `<key>_recovery` (read back in its place); if
that copy is unreadable too, the preference is kept in memory only. Yatzy
reads and writes it through its existing `readStore` / `writeStore`. Chess's
store is built around the one `chess_v1` blob, so it gains the same
read/divert logic for `chess_link`. Stats resets do not touch the preference.
Switching to Off writes `agentSeat: null` and keeps the room id, so turning
the link back on returns to the same room.

Existing two-human behaviour is unchanged when the link is off. Undo, new game,
rename, draw offers and stats reset stay human-only controls.

## Error handling

- Relay down or unreachable: the page shows `unreachable`, keeps the game fully
  playable by hand, and retries with capped backoff.
- Not signed in: `sign-in needed`; no retry loop until the page is reloaded or
  the control is changed.
- A command for a finished or replaced game: a command may carry the `gameId`
  the agent last saw, and the page refuses one that differs from the current
  game. The relay passes the field through without reading it.
- Malformed publish or oversized body: HTTP 400 / 413 from the relay; the page
  shows `unreachable` and logs the response to the console.
- A non-fatal failure in the link client never throws into game code. Game
  functions run to completion first; publishing happens after.

## Limits and security

- Body cap 256 KB. At most 50 rooms; a publish that would create a 51st is
  refused with HTTP 429 (the page shows `unreachable`), never by evicting a
  live room. A room with no publish and no open stream for 12 hours is
  dropped.
- One pending command per room.
- The relay never interprets `state`, `events` or seat names. Agents must treat
  seat names as data. The hub login gate is what keeps a stranger from putting
  text in front of an agent.
- The agent surface exposes game actions for the agent's seat only: no stats
  reset, no rename, no new game, no undo.
- The pages' CSP is unchanged: `default-src 'self'` already permits same-origin
  `fetch` and `EventSource`. It must keep blocking the injected analytics
  beacon.
- nginx: the `/play/` location uses the same hub `auth_request` and JSON 401
  handling as the other gated locations on the mase.fi vhost, with response
  buffering off and a read timeout long enough for the event stream. It is host
  configuration. This repository is public, so the block itself is recorded in
  the VPS reference docs, not here.

## Testing

- Relay: `node:test` suites against a real server on an ephemeral port: publish
  and replace, due stamping and due keys, `wait` (immediate, held, timeout,
  boot mismatch), command round trip, page offline, timeout, busy, stream
  replacement, origin and content-type refusals, body cap, room expiry.
- Pages: the existing `loadPage` harness with a stubbed `fetch` and
  `EventSource`: every action and every refusal of `run`, the envelope after
  each kind of change, the event log for both seats, input blocking and its
  release, each status, preference storage including an unreadable blob.
- End to end: one suite per page that loads the page under `node:vm` with
  `fetch` and `EventSource` bridged to a real relay instance, and plays a short
  game through the agent surface.
- Coverage floors in `test/coverage.mjs` stay where they are for the pages, so
  the new page code is covered like the rest (yatzy's floors leave little
  slack). The relay files get their own floor. `coverage.mjs` today measures
  only the vm-loaded page scripts (`pageFromUrl`), so it gains a second match
  for the relay's `file://` modules.

## Service and deploy

- Relay source under `relay/`, split so no file passes 300 lines (HTTP routing,
  room store with the due logic, event-stream handling).
- A tracked systemd unit runs it from the main checkout. Port and site origin
  come from the environment. The plan picks a free loopback port and follows the
  VPS infrastructure skill for the unit, the working-tree guard and how `deploy`
  restarts it.
- The Forgejo hook keeps publishing only top-level `*.html`; `relay/` is not
  copied to the web root.
- Verification before calling it done: with the link on in a real browser,
  list the room from the server, run a full yatzy turn and a chess move through
  `/agent/`, watch them animate in the page, and confirm `/play/` answers 401
  to a signed-out browser.

## Docs to update with the build

- `CLAUDE.md`: Key Patterns (the relay is an optional, off-by-default
  dependency of chess and yatzy), a short Agent link section pointing at a new
  `docs/agent-link.md`, Tests.
- `docs/agent-link.md`: the living description of the protocol and the page
  pieces, written from the code as built.
- `docs/storage.md`: the link preference.
- VPS reference docs: the nginx location, the unit and the port.
- Log the feature to mase.fi when it ships.

## Hand-off to the agent runtime

The consumer that wakes Juno is designed in the `pulse` repo
(`docs/plans/2026-12-13-game-wake-design.md` there). It builds against the agent
surface above, so `GET /agent/wait` and `POST /agent/rooms/:id/commands` are a
contract: a change to either after this point needs that design updated too.

The spec review at pickup kept both call shapes and pinned down three points
the pulse design must match:

- `cursor` is the highest `dueSeq` issued at answer time; a room the agent did
  not act on is announced again only under a new due key (Nudge or new turn),
  as the pulse doc already assumes.
- `events` restarts at `n` 1 with each new `gameId`, so pulse's per-room "highest
  event `n` delivered" must be kept per `gameId`, or reset when it changes.
- The envelope carries `rev` (bumped on turn change, undo, new game and Nudge)
  in place of a `nudge` counter; the due key is `gameId:rev`.

Last step of the implementation here, once the relay is verified live: launch
the pulse pickup.

```bash
helm session create pulse - --model opus --design docs/plans/2026-12-13-game-wake-design.md <<'PROMPT'
Design pickup: docs/plans/2026-12-13-game-wake-design.md
Decided: the wake is a pulse monitor source fed by the relay's /agent/wait long-poll; a new `game` turn type, declinable, no quiet-hours gate; commands are given in the [game] prompt, with a short Games section in the system prompt
Out of scope: Juno starting games, draw offers with the agent, changes to the relay contract
Relay contract as built: singlepagers docs/agent-link.md; note events restart at n=1 per gameId, so the delivered-event cursor is per gameId
PROMPT
```

## Out of scope

Each is filed as an idea in this project.

- A Helm skill so ordinary Helm sessions can play (#8617). The agent surface
  already serves them through `GET /agent/`.
- Two humans on two devices playing through the relay (#8608).
- Draw offers to or from the agent (#8619).
- Roll history shown in the yatzy UI (#8620).
- Agents that do not run on the server, including a copy-position button and
  typed moves for a chat-only AI, and moving the games out of this repo (#8621).

Shipping this closes idea #8611 (Juno's request for a state-and-move interface
on the chess page). In chess the seat names swap colours on a new game, which
confused play before; the state names which seat plays which colour so the
agent never has to infer it.

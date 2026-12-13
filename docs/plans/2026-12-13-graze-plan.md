# Graze Implementation Plan

**Goal:** Ship `graze.html`, a single-file pixel-art puzzle where tapped colour balls send snakes that eat the picture (design: `docs/plans/2026-12-13-graze-design.md`).

**Architecture:** One self-contained HTML file (repo convention, `helm-large-file-ok` marker) whose inline script has a pure model section (picture parsing, level generation, tick simulation) and a view section (canvas board, tray/pegs buttons, base.css dialogs, localStorage progress). Tests load the inline script under `node:vm` through `test/dom-stub.mjs` and drive the model directly.

**Tech Stack:** Vanilla JS/HTML/CSS, `https://mase.fi/base.css`, `node:test` with no dependencies.

---

## File map

| File | Responsibility |
| --- | --- |
| `graze.html` (create) | The game: markup, CSS, inline script (model then view) |
| `test/graze-fixtures.mjs` (create) | `loadGraze(opts)`, `playPeelOrder(run)`, `recordingCanvas()` |
| `test/graze-generator.test.mjs` (create) | parse, conservation, lane subsequence, determinism, ordering |
| `test/graze-rules.test.mjs` (create) | tick rules: movement, eat, park, re-send, cap, lose, win |
| `test/graze-solvable.test.mjs` (create) | every picture solves in peel order without parking |
| `test/graze-ui.test.mjs` (create) | tap wiring, dialogs, render against recording canvas |
| `test/graze-storage.test.mjs` (create) | progress blob, corrupt diversion, refused write, reset |
| `test/pages.mjs`, `test/coverage.mjs`, `test/coverage.test.mjs`, `test/csp-sri.test.mjs` (modify) | register the page in the gate |
| `CLAUDE.md`, `docs/graze.md` (create), `docs/storage.md`, `docs/testing.md` (modify) | docs |

The inline script must be the first attribute-free `<script>` (harness extracts it). Top-level declarations are `const`/`let`/`function` so `run('name')` reaches them.

---

### Task 1: Model — pictures, generator, simulation [Mode: Delegated]

**Files:** Create `graze.html` (line 2 is `<!-- helm-large-file-ok: single-file app by repo convention -->`, as in chess.html; markup skeleton + full model section; view can be a stub `render()` no-op this task), `test/graze-fixtures.mjs`, `test/graze-generator.test.mjs`, `test/graze-rules.test.mjs`, `test/graze-solvable.test.mjs`; modify `test/pages.mjs` (`GRAZE_PATH`).

**Contracts (top-level in the inline script):**

```
RULES = { pegs: 5, activeCap: 5, tickMs: 70 }           // tunables, one object
PALETTE = { r: '#…', o, y, g, d, b, n, c, p, k, w, x, m, s, e }  // letter → hex; '.' = transparent
PICTURES = [{ id: 'heart', name: 'Heart', rows: ['..rr.rr..', …] }, …]  // ≥ 12 original pictures, 8–16 cells per side
neighbours(x, y) → [[x,y-1],[x+1,y],[x,y+1],[x-1,y]]     // the ONE adjacency (4-neighbour)
parsePicture(pic) → { w, h, cells: Int8Array|number[] (colour index or -1), colours: [hex] }
   // throws Error naming pic.id on ragged rows, unknown letter, or zero coloured cells
flood(board, colour) → Set|array of cell indices: cells of `colour` connected to the outside ring through empty ∪ colour
peelOrder(board, rng) → [{ colour, cells: [index] }]    // steps; each step = full flood region of a seeded-random available colour
mulberry32(seed) / hashString(str) → seeded PRNG
buildLevel(pic) → { id, name, w, h, cells, colours, steps, lanes: [[{ colour, count }]], peel: [{ colour, count }] (flat ball list in peel order) }
   // maxBall = clamp(round(totalCells / 12), 6, 30); a step of n cells → ceil(n/maxBall) balls of near-equal size (sizes differ by ≤1)
   // laneCount = clamp(round(sqrt(balls)), 3, 5); deal in peel order to a seeded-random lane among those with length ≤ min+1
LEVELS = PICTURES.map(buildLevel) sorted by (steps.length, cell count, id)
newGame(level) → { level, cells (copy), lanes (copied queues), pegs: Array(RULES.pegs).fill(null), active: [], status: 'playing', lostReason: null, tickCount: 0, nextSnakeId }
snake = { id, colour, count, body: [[x,y], …] (head first), from: 'ball'|'peg' }
slotColumn(i, n, w) → floor((i + 0.5) * w / n)        // spawn column; spawn row is h (ring row below)
tapBall(game, lane) → bool   // false if not playing, cap reached, or lane empty; shifts lane front, spawns snake
tapPeg(game, i) → bool       // false if not playing, cap reached, or peg empty; frees peg, spawns snake under peg i
findTarget(game, snake) → { path: [[x,y],…] } | null    // BFS from head over ring ∪ empty; nearest own-colour cell; deterministic neighbour order
parkSnake(game, snake) → void  // first free peg (keeps count); none free → status 'lost', lostReason 'pegs-full'
tick(game) → void            // for each active snake in spawn order: target → park, or step 1 cell (eat on arrival; count 0 → leaves); then win check
remainingCells(game) → number
```

Ring coordinates run from -1 to w (x) and -1 to h (y); a coordinate is passable when it is in the ring or its cell is -1. Snakes never block. A snake spawned this tick is first processed on the next `tick` (spawn is instant, the first step costs a tick) — except the reachability check: `tapBall`/`tapPeg` do not park; parking happens on the snake's first tick. Win: `remainingCells === 0` → `status = 'won'` (all snakes are spent then; clear `active`).

**Test cases (spec):**

- generator: every `PICTURES` entry parses; ids unique; every row of a picture has equal length; a ragged picture and an unknown letter throw with the id in the message; per colour, sum of ball counts === cell count; every lane is an in-order subsequence of `level.peel`; ball counts ≥ 1 and ≤ maxBall; `buildLevel` twice → deep-equal; lane lengths differ by ≤ 2 (the min+1 dealing rule allows a lane at min+1 to receive one more); `LEVELS` sorted by (steps, cells).
- flood: a colour fully enclosed by another colour has an empty flood; after clearing the enclosing colour it is non-empty; transparent cells count as passable.
- rules (hand-built tiny levels via `newGame({...})` with explicit cells/lanes):
  - a snake with count 2 next to 3 reachable own cells eats exactly 2 and leaves; the active slot frees.
  - a snake whose colour is fully enclosed parks on peg 0 on its first tick, count unchanged, active list empty.
  - pegs 0 and 1 full, peg 2 free → a parking snake lands on peg 2; tapPeg(1) then a re-send with nothing reachable lands on peg 1 (first free).
  - all pegs full + a parking snake → status 'lost', lostReason 'pegs-full'; further taps return false.
  - cap: after `RULES.activeCap` taps, the next tapBall/tapPeg returns false and changes nothing.
  - two same-colour snakes chasing one last reachable cell: the earlier-spawned eats it, and the other (with no own-colour cell left reachable) parks on peg 0 that same tick.
  - a snake never steps onto an uneaten other-colour cell (walk 200 ticks on a checker picture, assert every head position is passable at the time).
  - eating the last cell sets status 'won'.
- solvable: `playPeelOrder(run, levelIndex)` — tap the lane holding the next peel ball, tick until no active snake, assert no peg ever occupied; end status 'won'. Run for every `LEVELS` entry.

**Constraints:** pictures are original art (no recreation of any existing game's levels); use only PALETTE letters; colours on AMOLED black stay visible (`x` is a dark grey outline, not #000). No DOM access in the model section.

**Verification:** `node --test test/graze-*.test.mjs` passes; `node --test test/*.test.mjs` still passes. Commit `feat(graze): …model`.

---

### Task 2: View — board, tray, pegs, dialogs, storage [Mode: Delegated]

**Files:** Modify `graze.html` (markup, CSS, view section); create `test/graze-ui.test.mjs`, `test/graze-storage.test.mjs`; extend `test/graze-fixtures.mjs` (`recordingCanvas`).

**Markup / style:** `<link rel="stylesheet" href="https://mase.fi/base.css">`. CSP meta exactly:
`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://mase.fi; font-src 'self' https://mase.fi; img-src 'self' data:; object-src 'none'; base-uri 'self'` with the repo's beacon comment (see chess.html head). Portrait mobile-first column: header bar (`Graze`, level name `k/N`, `#active` counter `n/5`, buttons Levels / Help / Restart as `.btn`), `<canvas id="board">` sized to `min(100vw - 16px, 100dvh - <tray+pegs+header>)` with aspect `(w+2)/(h+2)`, `#pegs` row of 5 square slots, `#tray` lanes (columns; front ball enabled, others `.dim` + disabled). Balls round (game pieces), chrome square. Dialogs: `.modal-backdrop` + `.modal` for help, levels, won, lost.

**Contracts:**

```
STORE_KEY = 'graze_v1'; RECOVERY_KEY = 'graze_v1_recovery'
loadProgress() → { cleared: string[], current: string|null }  // validation: object, cleared array of strings, current string|null
saveProgress()                                               // divert/memory-only rules per docs/storage.md
resetProgress()                                              // confirm(); removes both keys; back to first level
startLevel(index) / restartLevel() / nextLevel()
renderBoard(alpha)     // canvas: ring margin, cells, snakes interpolated by alpha in [0,1); head label = count, black/white by luminance
renderControls()       // #pegs, #tray, #active, header level label; innerHTML via escapeHtml; buttons call onBall(lane) / onPeg(i)
frame(now)             // rAF loop: accumulate, run ≤ 5 ticks per frame, render; after status change show dialog once
openDialog(name) / closeDialog()   // 'help' | 'levels' | 'won' | 'lost'
```

On win: add level id to `cleared`, set `current` to the next level, save. On load: `current` unknown → first uncleared level (or first). Help text states the rules from the design doc's Rules section in plain words, including: parking, five pegs, the active cap, how to lose, re-sending a pegged snake, and that with all pegs full and nothing on them reachable a pegged snake just bounces back (Restart or tap a ball).

**Test cases:**

- boot: `loadError` undefined; with no storage starts at `LEVELS[0]`.
- tapping a front ball button reaches `tapBall` (spyOn) and `#active` text becomes `1/5`; a back-row ball is disabled.
- a tapped peg button reaches `tapPeg`.
- a won game opens the won dialog once and records the id in `graze_v1`; next level starts on Next.
- a lost game opens the lost dialog with the pegs-full message; Retry restarts with a fresh tray (deep-equal to `newGame` lanes).
- Levels dialog lists every level with a cleared mark for cleared ids; tapping one starts it.
- storage: seeded `graze_v1 = '{bad'` → one alert, the bad string stays byte-identical after a win, the win lands in `graze_v1_recovery`, a reload reads recovery; both unreadable → memory only, no write to either; `setItem` throwing → caught, alerted once, page keeps working; reset (confirm true) removes both keys.
- render: `renderBoard` against `recordingCanvas()` draws one fillRect per uneaten cell and a head label per active snake.
- `escapeHtml` applied to level names in the Levels list: patch a hostile name onto a `LEVELS` entry through `run`, open Levels, assert the markup holds `&lt;` (no test-only picture in `PICTURES`).

**Verification:** `node --test test/*.test.mjs` passes. Real browser check: `python3 -m http.server` from the repo root, then open `graze.html` via the verifier. Commit `feat(graze): …view`.

---

### Task 3: Gate and docs [Mode: Direct]

- `test/pages.mjs` `GRAZE_PATH` (if Task 1 has not), `test/coverage.mjs` `PAGES` + `FLOORS`/`BLOCK_FLOORS` for `graze.html` at the measured rate rounded down, pins in `test/coverage.test.mjs`, a graze case in `test/csp-sri.test.mjs` (exact policy, including `https://mase.fi` in `style-src` and `font-src`) and graze added to the beacon-comment loop.
- `CLAUDE.md` app entry + CSP line mention; `docs/graze.md` (rules, generator, adding a picture); `docs/storage.md` table row; `docs/testing.md` graze lines.
- Ideas: backlog items from the design's Out of scope.

**Verification:** `rm -rf .coverage && NODE_V8_COVERAGE=.coverage node --test test/*.test.mjs && node test/coverage.mjs` passes. Then deploy, fetch `https://mase.fi/graze.html`.

---
## Execution
**Skill:** Subagent Dev (if included in your instructions)
- Mode A tasks: orchestrator implements directly
- Mode B tasks: Dispatched to subagents

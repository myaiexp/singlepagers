# Graze: a pixel-art puzzle where colour snakes eat the picture

Date: 2026-12-13. Status: approved (Mase delegated the open rules to the session).

## Goal

A new single-page game, `graze.html`, in the genre of the "pixel art eaten by
colour snakes" mobile puzzles. It has no ads, shop, boosters or currencies.
Name, art and look are original. Chrome uses the mase.fi design system
(base.css), and the pixel art supplies the colour.

## Mechanic (fixed by Mase)

- A pixel-art picture on a grid of coloured cells.
- Below it, a tray of numbered colour balls in lanes. Only each lane's front
  ball can be tapped. The balls behind it are dimmed until the front is used.
- Tapping a ball sends out a snake of that colour that eats that many cells of
  its colour. The number on the ball is the cell count.
- Five pegs are a holding area for snakes.
- A counter `n/5` shows how many snakes are on the map at once. That cap is
  separate from the pegs.
- A level is cleared when the whole picture has been eaten.

## Rules

Mase pinned three rules from the original game (2026-12-14): a snake that can't
find any more cells of its colour goes to a peg; the level fails when a snake
needs a peg and none of the five is free; tapping a snake on a peg sends it
back out onto the map. Rules 5, 6 and 8 below are those, and nothing is
added to them. The rest fills in how movement works.

All tunable numbers live in one `RULES` object at the top of the script
(`pegs: 5`, `activeCap: 5`, `tickMs`). The rule decisions below each live in
one named function, so a rule change touches one place.

1. **Movement.** The picture sits inside a one-cell outside ring. A snake moves
   one cell per tick through passable cells: the outside ring and cells that
   are already eaten (empty). It cannot cross an uneaten cell of another colour.
   Adjacency is 4-neighbour everywhere: movement, "touches", and the
   generator's `R_c` flood all share one `neighbours` function. Snake bodies
   never block. Snakes may share cells, spawn cell included.
2. **Targeting.** On every tick a snake runs a BFS from its head over passable
   cells. Its target is the nearest uneaten cell of its own colour that touches
   that region. It steps one cell toward the target. Stepping onto the target
   eats the cell, and the count goes down by one. Because the target is the
   nearest such cell, a path never crosses an uneaten own-colour cell before
   reaching it. Snakes ignore each other: two snakes of one colour may chase
   the same cell, one eats it, and the other retargets on its next tick.
   Snakes are processed in spawn order within a tick, so the result is
   deterministic.
3. **Spawn.** A ball's snake enters on the ring row below the picture, at the
   column under its lane. A peg's snake enters under its peg. Lanes and pegs
   map to columns evenly spaced across the picture width:
   `floor((i + 0.5) * W / n)` for slot `i` of `n`. The trip from there to
   the cells is part of the timing.
4. **Done.** A snake whose count reaches 0 leaves the map and frees its active
   slot.
5. **Parking.** When a snake can't find any more cells of its colour (no
   uneaten cell of its colour is reachable), it goes to the first free peg and
   keeps its remaining count. This is checked on every tick, so it also
   happens at spawn. Parking is instant and frees the active slot at once.
   Spawning is also instant, and neither has an animation that holds a slot
   or a peg.
6. **Pegs.** Tapping a pegged snake sends it back out onto the map. That
   counts against the active cap, and the peg frees at once. A snake re-sent
   with nothing reachable parks again on the first free peg, as in rule 5.
   That may be a different peg.
7. **Active cap.** While `activeCap` snakes are on the map, ball and peg taps
   do nothing, and the counter shows `5/5`.
8. **Lose.** The level fails when a snake needs a peg and none of the five is
   free. Nothing else loses.

   No other dead end exists. If cells remain, the outermost ones are reachable
   for their colour, and by conservation (below) that colour's remaining
   appetite is in a ball, on a peg or active. If it is in a lane-front ball or
   on a peg, tapping it makes progress. If it is deeper in a lane, the fronts
   in the way can be spent onto pegs, and at worst the pegs fill and the level
   fails. With all pegs full and nothing on them reachable, re-sending a
   pegged snake only returns it to a peg. The player can still Restart, or
   tap a ball and fail. The Help text says this, so a snake bouncing back is
   not read as a freeze.
9. **Win:** no uneaten cell remains. Total appetite equals total cells, so
   every snake is spent at that moment.

Simultaneous snakes are the skill element. Sending the next ball before the
previous snake has opened its colour costs a peg. Sending in order but slowly
never does.

## Level generation (logic, not tables)

The only authored content is the pictures: rows of palette letters, with `.`
for transparent cells (empty from the start). Everything else is derived:

1. **Peel order.** Start from the full picture. Repeat until it is empty: for
   each colour `c`, find `R_c`, the `c` cells connected to the outside through
   empty ∪ `c` cells. From the colours with a non-empty `R_c`, pick one with a
   PRNG seeded from the picture id, emit balls for it, and clear `R_c`. Some
   colour always has a non-empty `R_c`, because the outermost remaining cell
   touches empty space.
2. **Balls.** `|R_c|` is split into `ceil(n / maxBall)` balls of near-equal
   size. `maxBall` is derived from the picture's cell count.
3. **Lanes.** The lane count is derived from the ball count (3 to 5 lanes).
   Balls are dealt in peel order, each to a seeded-random lane among the
   shortest ones (length within 1 of the minimum), so lanes stay balanced.
4. **Solvable by construction.** Every lane is a subsequence of the peel
   order, so the next ball in peel order is always at the front of its lane
   once the earlier ones are spent. Playing in peel order, one snake at a
   time, each snake of colour `c` has at least its count left in `R_c`, and
   nothing else changes the board meanwhile. So no snake ever parks. A test
   replays this for every picture.
5. **Conservation.** Per colour, the ball counts sum to that colour's cell
   count.
6. **Level order.** Pictures are sorted by a difficulty derived from their
   generated level (peel steps, then cell count), not by a hand-kept index.
   Progress is keyed by picture id, so adding a picture never shifts anyone's
   cleared marks.

Same picture, same seed, same level. Retrying a level gives the same tray.

## Page structure (`graze.html`, one file, repo convention)

- **Model:** pure functions with no DOM access, so they are testable under
  `node:vm`. `parsePicture`, `peelOrder`, `buildLevel`, `newGame(level)`,
  `tapBall(game, lane)`, `tapPeg(game, i)`, `tick(game)`, `reachable(game, colour)`,
  and the rule functions (`findTarget`, `parkSnake`). `game.status` is `'playing' | 'won' | 'lost'`, with
  `game.lostReason` set to `'pegs-full'`.
- **Loop:** one `requestAnimationFrame` loop. It runs a fixed number of
  `tick`s per elapsed `tickMs`, clamped after a long pause so the board does
  not fast-forward, then renders. Snake bodies are interpolated between
  ticks.
- **Render:** the picture and snakes go on a `<canvas>` scaled for
  devicePixelRatio. Each snake head shows its remaining count, in black or
  white chosen by luminance. Pegs, lanes and balls are buttons, re-rendered
  through `innerHTML` with `escapeHtml` per repo convention.
- **Chrome:** links `https://mase.fi/base.css`: a header bar (title, level
  name `k/N`, the active counter, and Levels / Help / Restart buttons) and
  `.modal-backdrop` / `.modal` dialogs for win, lose, help and level select.
  The balls are round game pieces. Everything else stays square, per the
  design system.
- **CSP:** the repo pattern, `'self' 'unsafe-inline'`, still blocking the
  injected Cloudflare beacon. `style-src` and `font-src` also name
  `https://mase.fi`, so base.css and its font load when the page is served
  from localhost.

## Storage

Key `graze_v1` holds `{ cleared: [pictureId], current: pictureId }`. It
follows `docs/storage.md`: a blob that fails to parse or validate is never
overwritten. It is alerted once, and writes divert to `graze_v1_recovery`,
which is read in its place. A recovery copy that fails too means the page
runs in memory only. A refused `setItem` is caught and alerted once. "Reset
progress" (Levels dialog, confirm) clears both keys. Mid-level state is not
stored: a reload restarts the current level.

## Error handling

- A picture whose rows differ in length or that uses an unknown letter throws
  at parse time. A test parses every picture, so this is caught in tests and
  never reaches players.
- An unknown stored picture id (one removed later) falls back to the first
  uncleared picture.

## Testing

`test/graze-*.test.mjs` on the existing `loadPage` harness, with `GRAZE_PATH`
in `test/pages.mjs`:

- **Generator:** every picture parses. Per colour, ball counts equal cell
  counts. Every lane is a subsequence of the peel order. Generation is
  deterministic.
- **Solvability:** for every picture, play the peel order one snake at a time,
  ticking until idle. The result is a win, and no snake ever parks.
- **Rules:** parking on no target, a peg re-send, the active cap, two snakes of one colour chasing one cell (the earlier-spawned one
  eats it), pegs-full loss and win. Render runs against a recording canvas
  stub (`getContext`), because `test/dom-stub.mjs` has none.
- **CSP:** a new case in `test/csp-sri.test.mjs` pins graze's policy,
  including `https://mase.fi` in `style-src` and `font-src`.
- **Storage:** corrupt-blob diversion, recovery read-back, a refused write,
  and reset.
- **UI wiring:** ball and peg taps reach the model, and dialogs open.
- **Gate:** `graze.html` in `test/coverage.mjs` with function and block floors
  measured at the end, plus the CSP test.

## Out of scope (backlog)

Procedurally generated pictures (endless mode), saving mid-level state,
colour-blind marks on balls and cells, sound and haptics, a link from the
mase.fi games page, a picture editor, and stars or best-time scoring.

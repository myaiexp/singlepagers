# Graze

`graze.html` is a pixel-art puzzle. Coloured snakes, sent from numbered balls,
eat the picture. It has no ads, shop or currencies. The chrome is
`https://mase.fi/base.css`, and the canvas draws the picture and snakes.

## Rules

Mase pinned three rules from the genre: a snake that can't find more of its
colour goes to a peg, the level fails when a snake needs a peg and none is
free, and tapping a pegged snake sends it back out. The rest describes how
snakes move.

- The picture sits inside a one-cell ring. Snakes move one cell per tick
  through the ring and through eaten cells, using 4-neighbour adjacency
  (`neighbours`). They cannot cross another colour's uneaten cells, and they
  never block each other.
- Snakes keep up to `SNAKE_MAX = 14` body cells. The view draws only the first
  `clamp(count + 2, 3, 14)`, so a snake shortens as it eats. `game.eaten`
  counts eaten cells (bumped in `stepSnake`) and tells the view when to redraw.
- `findTarget` runs a BFS from the head to the nearest reachable cell of the
  snake's colour. The snake steps toward it and eats it on arrival. When its
  count reaches 0, the snake leaves.
- No reachable cell → `parkSnake` puts it on the first free peg, keeping its
  count. With no free peg the level is lost (`lostReason: 'pegs-full'`), and
  nothing else loses.
- At most `RULES.activeCap` snakes are on the board, and taps do nothing at
  the cap. Parking frees the slot at once.
- A ball's snake spawns on the ring row below the picture, under its lane. A
  peg's snake spawns under its peg. Columns come from
  `slotColumn(i, n, w) = floor((i + 0.5) * w / n)`.
- The level is won when no cell is left.

The header's **2×** button halves the tick interval. `tickInterval()` is
`RULES.tickMs`, halved while `progress.fast` is on, and `frame` reads it;
`RULES` itself is never mutated. Toggling saves at once.

To change a number, edit `RULES` (`pegs`, `activeCap`, `tickMs`). To change a
rule, edit the one function that holds it: `findTarget` for targeting,
`parkSnake` for parking and losing, `tick` for the order of play. The Help
dialog and the lost message read their numbers from `RULES`.

## Levels are generated

The only authored content is `PICTURES`: an id, a name, and rows of
`PALETTE` letters, with `.` for transparent cells. `buildLevel` derives the
rest:

1. **`peelOrder`.** (Implemented as one BFS per step over the passable space,
   then per-colour growth from the frontier; `test/graze-peel.test.mjs` keeps
   the old flood-per-colour version as an oracle and asserts identical steps.)
   Repeatedly take every colour whose flood region is
   non-empty. A flood region is that colour's cells connected to the outside
   through empty cells and its own colour. Pick one with a PRNG seeded from
   the picture id, then clear that region.
2. **Balls.** Each step is split into balls of near-equal size, at most
   `maxBall = clamp(round(cells / 12), 6, 30)` cells each.
3. **Lanes.** There are `clamp(round(sqrt(balls)), 3, 5)` lanes. Balls are
   dealt in peel order to a seeded-random lane whose length is within one of
   the shortest.
4. **`LEVELS`.** The pictures are sorted by peel steps, then by cell count.
   Progress is keyed by picture id, so adding a picture never moves anyone's
   cleared marks.

**Solvable by construction.** Each lane is in peel order, so the next peel
ball is always at a lane front. Played one snake at a time, a snake's region
holds at least its count. `test/graze-solvable.test.mjs` replays the peel
order for every picture and asserts a win with no peg ever used.

## Adding a picture

Append to `PICTURES`. Rows must all have the same length and use only
`PALETTE` letters, and the picture must be original art. Run
`node --test test/graze-*.test.mjs`. Parsing, conservation and solvability
are checked for every picture, and the level's position comes from its
difficulty.

## Storage

`graze_v1` holds `{ cleared, current, fast }`; `fast` is the 2× toggle. The rules are in
[`storage.md`](storage.md). Mid-level state is not saved, so a reload
restarts the level.

## Drawing

The picture is drawn at a fractional cell size so it fills the stage width.
Cells go to an offscreen layer canvas that is redrawn only when `game.eaten`
changes, on resize and at level start. Each frame blits the layer, then draws
the snakes. Under about 6 css px the 1-device-pixel gap between cells is
dropped. Snakes are at least 6px wide, heads at least 18px across with a count
of at least 11px.

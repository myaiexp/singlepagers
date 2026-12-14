# Graze at scale: large pictures drawn from shapes

Date: 2026-12-14. Status: approved. Mase confirmed the concept on
2026-12-14 and made picture scale a requirement. He delegated the approach
("go with your own recommendations").

## Problem

v1's pictures are hand-typed letter grids of 8–13 cells per side. Shown
full-width on a phone, every cell is huge, and the pictures look crude. The
reference game uses grids of about 48×58, with balls of 30–40 and dozens of
colour regions. The more zoomed in a picture is, the worse it looks. Scale is
now a requirement, and so are the deeper levels that come with it (idea #8654).

## Decision: pictures are scenes of shapes, rasterised at a chosen resolution

Typing letters cell by cell does not scale to 2,000–3,000 cells, and the art
would be poor. Instead, a picture is a short list of layered shapes, and
`rasterize(scene, width)` turns it into the same `rows` of palette letters
that `parsePicture` already reads. Everything after that (peel order, balls,
lanes, solvability, the tick rules) is unchanged.

Alternatives considered:

- **Hand-authored large letter grids.** About 3,000 characters per picture,
  and they can't be edited or tuned.
- **Upscaling the small grids.** Gives the same crude look with more cells.
- **Importing images.** Good for the player's own photos (backlog), but it
  gives no built-in levels without third-party art.

### Scene format

```
{ id, name, aspect,          // aspect = height / width
  shapes: [ shape, … ] }     // painted in order; later shapes cover earlier ones
```

Coordinates use one design space: `x` runs 0..100 across the width, and `y`
runs 0..100·aspect down the height, so circles stay round. Shapes:

- `{ fill: L }`: the whole picture (background).
- `{ rect: [x, y, w, h], fill: L }`
- `{ circle: [cx, cy, r], fill: L }`
- `{ ellipse: [cx, cy, rx, ry], fill: L }`. Rects and ellipses take an
  optional `rot` in degrees, about their centre.
- `{ poly: [[x, y], …], fill: L }`: even-odd point-in-polygon.
- `{ line: [[x, y], …], width: w, fill: L }`: a thick polyline (distance to
  segment ≤ w/2).
- Any shape with `stroke: L`. Its boundary cells get `L`. A boundary cell is
  inside the shape and has a 4-neighbour outside it. This draws the dark
  outlines that give the reference its layered regions.

Each cell is sampled at its centre. `L` is a `PALETTE` letter, and an unknown
letter throws, naming the scene id. `.` (transparent) is still allowed, but
scenes are expected to fill the rectangle as the reference does.

### Resolution

- `ART.width = 44`. The height is `round(44 · aspect)`, between 44 and 56.
  On a 390px-wide phone a cell is about 8px, which matches the reference's
  density.
- Resolution is the one number to change. A test rasterises every scene at
  the shipped width. The generator and the solvability replay run on the
  result.
- The palette grows to about 24 letters, with light and dark shades of the
  main hues, so scenes can shade. Each scene uses 8–14 colours. Two colours
  in one scene must stay easy to tell apart on a ball, as a light and a dark
  green are in the reference.

### Content

Fourteen original scenes replace the 13 small pictures (the old ids are
retired; see Progress). Each has a full background and 8 or more shapes with
outlines, for example: sunset lake, lighthouse, hot-air balloons, koi pond,
fox in snow, mountain cabin, mushroom forest, rocket and moon, owl at night,
flower vase, sailboat, tropical fish, cherry blossom, desert. All art is
original, and none recreates the reference's levels.

## Knock-on changes (all derived, no new tables)

- **Ball sizes.** `maxBall = clamp(round(0.75 · sqrt(totalCells)), 6, 60)`.
  2,400 cells give 37, which matches the reference's 30–40 balls. A
  test-sized 20-cell level still gives 6. Lane count is unchanged
  (`clamp(round(sqrt(balls)), 3, 5)`), so large levels get 5 lanes.
- **Speed.** `RULES.tickMs` drops to 40. A **2×** toggle in the header (the
  reference has one) halves the tick interval. It is stored as
  `fast: boolean` in the progress blob, and missing reads as false, so v1
  blobs stay valid.
- **Performance budgets.**
  - `peelOrder` must not flood every colour on every step. One BFS over
    passable space per step finds the frontier, and per-colour regions grow
    from it. Building all `LEVELS` takes under 150 ms in node on this box,
    measured in a test that reports the time and asserts it with headroom.
    Levels are built eagerly, because the derived order needs every level
    built (see Resolved details).
  - `findTarget` uses typed arrays rather than a `Map`.
  - The board caches the cell layer and redraws it only when a cell has been
    eaten. Each frame draws the cached layer plus the snakes.
- **Rendering at small cells.**
  - Cells are drawn at fractional sizes so the picture fills the width,
    with a 1-device-pixel gap. When cells are under about 6px, the gap is
    dropped.
  - A snake is drawn at least 6px wide. Its visible length grows with its
    remaining count, up to 14 cells.
  - The head is at least 18px across and carries a readable count of at
    least 11px. Rendering is the only thing that changes; the logical ring
    stays one cell wide.
- **Progress.** Old ids in `cleared` no longer match any level and are
  ignored. An unknown `current` already falls back to the first uncleared
  level.
- **Tests.**
  - Fixtures that name old ids (`'cat'`) take ids from `LEVELS` instead.
  - The solvability replay runs on the full-size scenes, with a raised test
    timeout if needed.
  - New: rasteriser unit tests for each shape (a known cell is in or out),
    stroke boundary cells, aspect handling, unknown letters throwing, and
    every scene filling at least 90% of its cells.

## Resolved details (spec review, 2026-12-14)

These settle what the sections above leave open. Where they differ, this
section wins.

- **Grid mapping.**
  - `W = ART.width` and `H = round(W · aspect)`. One uniform scale,
    `s = 100 / W` design units per cell.
  - Cell `(x, y)` samples the design point `((x + 0.5)·s, (y + 0.5)·s)`.
  - The design height is `100·H/W`, so circles stay round.
- **Stroke.**
  - A boundary cell is one whose centre is inside the shape and that has a
    4-neighbour whose centre, tested geometrically against the shape
    (off-grid positions included), is outside it.
  - `{ fill }` (whole picture) takes no stroke.
  - A shape may have `stroke` without `fill`, which makes an outline-only
    shape. A shape with neither throws.
  - On a thin `line`, every cell may be boundary. That is allowed.
- **Palette.**
  - The existing 15 lowercase letters keep their hexes, because
    `gameExpr` and the rules tests use them.
  - New shades get uppercase letters.
  - Every pair of letters used in one scene must be at least 48 apart in
    RGB Euclidean distance. A test enforces it.
- **Pictures.**
  - `SCENES` is the authored list. `PICTURES` is derived as
    `SCENES.map((sc) => ({ id, name, rows: rasterize(sc, ART.width) }))`.
  - `buildLevel(picture)` is unchanged.
  - `maxBallFor(total)` is a named function, so tests call it instead of
    restating the formula.
- **Peel speed with identical output.**
  - Each step runs one BFS from the ring over passable (empty) cells. That
    gives the reachable empty set `E` and, for each colour, its frontier:
    the colour's cells adjacent to `E` or the ring.
  - Each colour with a frontier grows `R_c` from that frontier through
    `c` cells and through empty cells not in `E`. That covers transparent
    pockets enclosed by `c`, so `R_c` equals the old flood.
  - Options are listed in ascending colour order, and the RNG is drawn
    exactly as before.
  - A test keeps the old flood-per-colour `peelOrder` as an oracle and
    asserts identical steps for every picture.
- **Build budget.** Building all `LEVELS`, rasterising included, takes under
  300 ms in node on this box. The test logs the time.
- **Replay cost.**
  - `findTarget` uses a reused `Int32Array` parent buffer with a generation
    stamp. It does no `Map` work and allocates nothing per call beyond the
    returned path.
  - The solvability replay for all scenes finishes within node:test's
    default timeout. Measure it and report the time.
- **Tray quality.** For every scene, a test requires that a level has at
  most 110 balls and that at most 20% of its balls hold fewer than 5 cells.
  Scenes are authored to pass, with no stray islands of 1–3 cells.
- **2× speed.**
  - The `graze_v1` shape is `{ cleared, current, fast }`. `fast` is always
    written.
  - On load, a missing or non-boolean `fast` reads as false. It never marks
    the blob corrupt, and it is repaired on the next write.
  - Toggling 2× saves at once. `docs/storage.md` lists the write triggers
    as a win, a level pick and the 2× toggle.
  - The loop reads `tickInterval()`, which is `RULES.tickMs`, halved when
    `fast` is on. `RULES` itself is never mutated.
- **Board cache.**
  - The cell layer is drawn to an offscreen canvas from
    `document.createElement('canvas')`.
  - It is redrawn when `game.eaten` (a counter `stepSnake` bumps per eaten
    cell) differs from the cached value, on resize, and on level start.
  - Tests install `recordingCanvas` on the created canvas through
    `captureCreated`.
- **Snake length.**
  - The model keeps up to `SNAKE_MAX = 14` body cells (it was 4).
  - The view draws the first `clamp(count + 2, 3, 14)` points, so a
    snake's visible length shrinks as it eats.
  - Interpolation is unchanged.
- **Old progress.** Old ids in `cleared` stay in storage untouched. They are
  ignored because no level has them, and a scene that brings an id back
  restores its mark.
- **Tests to rewrite, not just re-id.**
  - The generator's size and colour-count asserts (now `ART.width`, and
    6–14 colours for scenes).
  - The hardcoded `maxBall` formulas.
  - Any seeded `'cat'` id, which comes from `LEVELS` instead. That includes
    the single-cleared-mark count.
  - `sizeCanvas` (fractional cell), `renderBoard` (layer canvas), and the
    saved-blob `deepEqual`s (`fast`).

## Out of scope (backlog)

Making a level from the player's own photo (in-browser palette
quantisation, no upload), pinch-zoom, and bead-style cell shading.

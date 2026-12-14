// Synthetic large pictures for the graze peel and timing tests: layered blobs with
// outlines, plus transparent pockets enclosed by one colour. Seeded, so reproducible.

export const SYNTH_LETTERS = 'roygdbncpk';

function lcg(seed) {
  let a = seed >>> 0;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

// Rows of palette letters, w x h. `gaps` carves transparent cells at random.
export function synthRows(seed, w = 44, h = 50, { blobs = 28, pockets = 5, gaps = 0.01 } = {}) {
  const rnd = lcg(seed);
  const pick = (n) => Math.floor(rnd() * n);
  const grid = Array.from({ length: h }, () => Array(w).fill(SYNTH_LETTERS[0]));
  for (let i = 0; i < blobs; i++) {
    const letter = SYNTH_LETTERS[pick(SYNTH_LETTERS.length)];
    const cx = rnd() * w;
    const cy = rnd() * h;
    const rx = 2 + rnd() * 9;
    const ry = 2 + rnd() * 9;
    const inside = (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
    const cells = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (inside(x, y)) cells.push([x, y]);
    for (const [x, y] of cells) {
      const edge = [[0, -1], [1, 0], [0, 1], [-1, 0]].some(([dx, dy]) => !inside(x + dx, y + dy));
      grid[y][x] = edge && rnd() < 0.8 ? 'x' : letter;
    }
  }
  for (let i = 0; i < pockets; i++) {
    const letter = SYNTH_LETTERS[pick(SYNTH_LETTERS.length)];
    const pw = 4 + pick(6);
    const ph = 4 + pick(6);
    const x0 = pick(w - pw);
    const y0 = pick(h - ph);
    for (let y = y0; y < y0 + ph; y++) {
      for (let x = x0; x < x0 + pw; x++) {
        const rim = x === x0 || y === y0 || x === x0 + pw - 1 || y === y0 + ph - 1;
        grid[y][x] = rim ? letter : '.';
      }
    }
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rnd() < gaps) grid[y][x] = '.';
  return grid.map((r) => r.join(''));
}

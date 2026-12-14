// Tests for graze's scene rasteriser and the shipped scenes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGraze } from './graze-fixtures.mjs';

const { run } = loadGraze();
const json = (expr) => JSON.parse(run(`JSON.stringify(${expr})`));
// Rasterise a scene made of `shapes` at `width` (aspect 1 unless given).
const raster = (shapes, width = 10, aspect = 1) =>
  json(`rasterize({ id: 'unit', aspect: ${aspect}, shapes: ${JSON.stringify(shapes)} }, ${width})`);

test('a bare fill paints every cell, and later shapes cover earlier ones', () => {
  assert.deepEqual(raster([{ fill: 'r' }], 3), ['rrr', 'rrr', 'rrr']);
  const rows = raster([{ fill: 'r' }, { rect: [0, 0, 100, 50], fill: 'b' }], 4);
  assert.deepEqual(rows, ['bbbb', 'bbbb', 'rrrr', 'rrrr']);
});

test('rect: cells whose centre is inside are painted', () => {
  const rows = raster([{ rect: [20, 20, 30, 30], fill: 'r' }]);
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    assert.equal(ch, x >= 2 && x <= 4 && y >= 2 && y <= 4 ? 'r' : '.', `${x},${y}`);
  }));
});

test('circle and ellipse', () => {
  const c = raster([{ circle: [50, 50, 20], fill: 'g' }]);
  assert.equal(c[5][5], 'g');
  assert.equal(c[5][3], 'g'); // centre 35,55 is 15.8 from the middle
  assert.equal(c[5][2], '.'); // centre 25,55 is 25.5 from the middle
  assert.equal(c[0][0], '.');
  const e = raster([{ ellipse: [50, 50, 30, 10], fill: 'g' }]);
  assert.equal(e[5][2], 'g');
  assert.equal(e[3][5], '.');
});

test('rot turns a rect and an ellipse about their centre', () => {
  const e = raster([{ ellipse: [50, 50, 30, 10], rot: 90, fill: 'g' }]);
  assert.equal(e[2][5], 'g');
  assert.equal(e[5][2], '.');
  const r = raster([{ rect: [20, 40, 60, 20], rot: 90, fill: 'g' }]);
  assert.equal(r[2][5], 'g');
  assert.equal(r[5][2], '.');
  const plain = raster([{ rect: [20, 40, 60, 20], fill: 'g' }]);
  assert.equal(plain[5][2], 'g');
  assert.equal(plain[2][5], '.');
});

test('poly is even-odd, so an inner loop is a hole', () => {
  const tri = raster([{ poly: [[0, 0], [100, 0], [0, 100]], fill: 'y' }]);
  assert.equal(tri[1][1], 'y');
  assert.equal(tri[8][8], '.');
  const ring = raster([{ poly: [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0], [30, 30], [70, 30], [70, 70], [30, 70], [30, 30]], fill: 'y' }]);
  assert.equal(ring[5][1], 'y');
  assert.equal(ring[5][5], '.');
});

test('line is a thick polyline: distance to a segment within half the width', () => {
  const rows = raster([{ line: [[10, 50], [90, 50]], width: 20, fill: 'n' }]);
  assert.equal(rows[4].slice(1, 9), 'nnnnnnnn');
  assert.equal(rows[5].slice(1, 9), 'nnnnnnnn');
  assert.equal(rows[3], '..........');
  assert.equal(rows[6], '..........');
  const bend = raster([{ line: [[10, 10], [10, 90], [90, 90]], width: 10, fill: 'n' }]);
  assert.equal(bend[1][1], 'n');
  assert.equal(bend[8][5], 'n');
  assert.equal(bend[1][8], '.');
});

test('stroke paints the boundary cells, a 4-neighbour outside the shape', () => {
  const rows = raster([{ rect: [20, 20, 30, 30], fill: 'r', stroke: 'x' }]);
  assert.deepEqual(rows.slice(2, 5).map((r) => r.slice(2, 5)), ['xxx', 'xrx', 'xxx']);
  const dot = raster([{ circle: [50, 50, 20], fill: 'g', stroke: 'x' }]);
  assert.equal(dot[5][5], 'g');
  assert.equal(dot[5][3], 'x');
  assert.equal(dot[3][5], 'x');
});

test('a stroke-only shape leaves what is under it, and a thin line is all boundary', () => {
  const rows = raster([{ fill: 'w' }, { rect: [20, 20, 30, 30], stroke: 'x' }]);
  assert.deepEqual(rows.slice(2, 5).map((r) => r.slice(2, 5)), ['xxx', 'xwx', 'xxx']);
  const thin = raster([{ line: [[10, 55], [90, 55]], width: 4, fill: 'n', stroke: 'x' }]);
  assert.equal(thin[5].slice(1, 9), 'xxxxxxxx');
});

test('the boundary test is geometric, so a shape on the picture edge gets an edge stroke', () => {
  const edge = raster([{ rect: [0, 0, 30, 30], fill: 'r', stroke: 'x' }]);
  assert.equal(edge[1][0], 'x');
  assert.equal(edge[0][1], 'x');
  const over = raster([{ rect: [-10, -10, 40, 40], fill: 'r', stroke: 'x' }]);
  assert.equal(over[1][0], 'r');
  assert.equal(over[1][1], 'r');
  assert.equal(over[2][1], 'x');
});

test('the whole-picture fill takes no stroke', () => {
  assert.deepEqual(raster([{ fill: 'r', stroke: 'x' }], 3), ['rrr', 'rrr', 'rrr']);
});

test('aspect sets the height, circles stay round, and scale is uniform', () => {
  const rows = raster([{ circle: [50, 50, 20], fill: 'g' }], 10, 2);
  assert.equal(rows.length, 20);
  assert.ok(rows.every((r) => r.length === 10));
  const rowsHit = rows.filter((r) => r.includes('g')).length;
  const colsHit = [...Array(10).keys()].filter((x) => rows.some((r) => r[x] === 'g')).length;
  assert.equal(rowsHit, colsHit);
  assert.equal(raster([{ fill: 'r' }], 20, 1.5).length, 30);
  const small = raster([{ rect: [-10, -10, 60, 60], fill: 'r' }], 10);
  const big = raster([{ rect: [-10, -10, 60, 60], fill: 'r' }], 20);
  assert.equal(small.filter((r) => r.includes('r')).length, 5);
  assert.equal(big.filter((r) => r.includes('r')).length, 10);
  assert.equal(big[0].indexOf('.'), 10);
});

test("'.' is a valid transparent paint", () => {
  assert.deepEqual(raster([{ fill: 'r' }, { rect: [0, 0, 50, 100], fill: '.' }], 2), ['.r', '.r']);
});

test('bad shapes and letters throw, naming the scene id', () => {
  assert.throws(() => raster([{ fill: 'Z' }]), /unit/);
  assert.throws(() => raster([{ circle: [5, 5, 3], fill: 'r', stroke: '?' }]), /unit/);
  assert.throws(() => raster([{ circle: [5, 5, 3], stroke: 'q' }]), /unit/);
  assert.throws(() => raster([{ circle: [5, 5, 3] }]), /unit/);
  assert.throws(() => raster([{ rect: [0, 0, 5, 5] }]), /fill or a stroke/);
});

test('maxBallFor is clamp(round(0.75 * sqrt(total)), 6, 60)', () => {
  assert.equal(run('maxBallFor(2400)'), 37);
  assert.equal(run('maxBallFor(20)'), 6);
  assert.equal(run('maxBallFor(1)'), 6);
  assert.equal(run('maxBallFor(10000000)'), 60);
  assert.equal(run('maxBallFor(1600)'), 30);
});

test('the palette keeps its 15 lowercase letters and adds shades up to 24-28', () => {
  const p = json('PALETTE');
  assert.deepEqual(Object.fromEntries(Object.entries(p).filter(([k]) => k === k.toLowerCase())), {
    r: '#ef4444', o: '#f97316', y: '#facc15', g: '#22c55e', d: '#15803d', b: '#60a5fa', n: '#2563eb', c: '#22d3ee',
    p: '#f472b6', k: '#b45309', w: '#f4f4f5', x: '#3f3f46', m: '#a855f7', s: '#d6b98c', e: '#9ca3af',
  });
  const n = Object.keys(p).length;
  assert.ok(n >= 24 && n <= 28, `palette has ${n} letters`);
});

// ---- the shipped scenes ----

const info = json(`SCENES.map((sc) => {
  const rows = rasterize(sc, ART.width);
  const letters = [...new Set(rows.join('').split('').filter((c) => c !== '.'))];
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  let minDist = Infinity;
  for (const a of letters) for (const b of letters) {
    if (a < b) minDist = Math.min(minDist, Math.hypot(...rgb(PALETTE[a]).map((v, i) => v - rgb(PALETTE[b])[i])));
  }
  const level = LEVELS.find((l) => l.id === sc.id);
  const small = level.peel.filter((b) => b.count < 5).length;
  return {
    id: sc.id, aspect: sc.aspect, shapes: sc.shapes.length, firstIsFill: Object.keys(sc.shapes[0]).join() === 'fill',
    w: rows[0].length, h: rows.length, ragged: rows.some((r) => r.length !== rows[0].length),
    filled: rows.join('').split('').filter((c) => c !== '.').length / (rows.length * rows[0].length),
    colours: letters.length, minDist, balls: level.peel.length, small,
    picture: JSON.stringify(PICTURES.find((p) => p.id === sc.id).rows) === JSON.stringify(rows),
  };
})`);

test('there are 14 scenes with unique ids, each shown as a derived picture', () => {
  assert.equal(info.length, 14);
  assert.equal(new Set(info.map((i) => i.id)).size, 14);
  assert.equal(run('ART.width'), 44);
  assert.equal(run('PICTURES.length'), 14);
  for (const i of info) assert.ok(i.picture, `${i.id} PICTURES row mismatch`);
});

for (const i of info) {
  test(`${i.id}: ${i.w}x${i.h}, full background, 8+ shapes, 6-14 colours, readable palette, tray quality`, () => {
    assert.equal(i.w, 44);
    assert.equal(i.h, Math.round(44 * i.aspect));
    assert.ok(i.h >= 44 && i.h <= 56, `height ${i.h}`);
    assert.equal(i.ragged, false);
    assert.ok(i.firstIsFill, 'starts with a full background fill');
    assert.ok(i.shapes >= 8, `${i.shapes} shapes`);
    assert.ok(i.filled >= 0.9, `filled ${i.filled}`);
    assert.ok(i.colours >= 6 && i.colours <= 14, `${i.colours} colours`);
    assert.ok(i.minDist >= 48, `closest colours are ${i.minDist} apart`);
    assert.ok(i.balls <= 110, `${i.balls} balls`);
    assert.ok(i.small / i.balls <= 0.2, `${i.small} of ${i.balls} balls hold under 5 cells`);
  });
}

// rasterize only tests cells inside each shape's shapeBounds box. A brute-force
// scan of every cell with the same shapeInside test must give the same rows,
// for every shape kind, rotated or not, including shapes hanging off the edge.
test('the bounding-box scan matches a full-grid scan for every shape kind', () => {
  const brute = (shapes, W, aspect) => json(`(() => {
    const shapes = ${JSON.stringify(shapes)};
    const H = Math.round(${W} * ${aspect});
    const s = 100 / ${W};
    const grid = Array.from({ length: H }, () => Array(${W}).fill('.'));
    for (const sh of shapes) {
      const inside = shapeInside(sh);
      const hits = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < ${W}; x++) {
        if (!inside((x + 0.5) * s, (y + 0.5) * s)) continue;
        const edge = sh.stroke !== undefined && neighbours(x, y).some(([nx, ny]) => !inside((nx + 0.5) * s, (ny + 0.5) * s));
        hits.push([x, y, edge]);
      }
      for (const [x, y, edge] of hits) grid[y][x] = edge ? sh.stroke : sh.fill !== undefined ? sh.fill : grid[y][x];
    }
    return grid.map((r) => r.join(''));
  })()`);
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const coord = () => rnd() * 140 - 20; // -20..120: some shapes hang off the picture
  for (let n = 0; n < 60; n++) {
    const shapes = Array.from({ length: 6 }, () => {
      const kind = pick(['rect', 'circle', 'ellipse', 'poly', 'line']);
      const paint = rnd() < 0.3 ? { stroke: 'x' } : rnd() < 0.5 ? { fill: pick(['r', 'g', 'b']), stroke: 'x' } : { fill: pick(['r', 'g', 'b']) };
      const rot = rnd() < 0.5 ? { rot: rnd() * 180 } : {};
      if (kind === 'rect') return { rect: [coord(), coord(), rnd() * 60 + 1, rnd() * 60 + 1], ...rot, ...paint };
      if (kind === 'circle') return { circle: [coord(), coord(), rnd() * 40 + 1], ...paint };
      if (kind === 'ellipse') return { ellipse: [coord(), coord(), rnd() * 40 + 1, rnd() * 25 + 1], ...rot, ...paint };
      if (kind === 'poly') return { poly: Array.from({ length: 5 }, () => [coord(), coord()]), ...paint };
      return { line: Array.from({ length: 3 }, () => [coord(), coord()]), width: rnd() * 8 + 1, ...paint };
    });
    const W = pick([7, 20, 44]);
    const aspect = pick([1, 1.25]);
    assert.deepEqual(raster(shapes, W, aspect), brute(shapes, W, aspect), `case ${n}`);
  }
});

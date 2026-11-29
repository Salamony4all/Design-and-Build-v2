import { describe, expect, it } from 'vitest';
import type { MuVector, Vec2 } from '../src/vector-device';
import { wallsNotWalls, type CleanupWall } from '../src/wall-cleanup';

// 1 pt = 1 cm: a metre is 100 points.
const M = 100;
let nextId = 0;

function stroke(points: Vec2[]): MuVector {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  return {
    id: `c${++nextId}`, operation: 'stroke-path',
    commands: [{ op: 'M', ...points[0] }, ...points.slice(1).map((p) => ({ op: 'L', ...p }))],
    points, subpaths: [points], bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
  };
}

function fill(x: number, y: number, w: number, h: number, shade: number): MuVector {
  const ring = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  return {
    id: `c${++nextId}`, operation: 'fill-path', color: [shade],
    commands: [{ op: 'M', ...ring[0] }, ...ring.slice(1).map((p) => ({ op: 'L', ...p })), { op: 'Z' }],
    points: ring, subpaths: [ring], bounds: [x, y, x + w, y + h],
  };
}

/** 45° section hatch across each wall, every 15 cm. */
function hatch(walls: CleanupWall[]): MuVector[] {
  const out: MuVector[] = [];
  for (const w of walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L;
    for (let u = 15; u < L - 15; u += 15) {
      const c = { x: w.a.x + ux * u, y: w.a.y + uy * u };
      out.push(stroke([{ x: c.x - 7, y: c.y - 7 }, { x: c.x + 7, y: c.y + 7 }]));
    }
  }
  return out;
}

// a 12 x 6 m room in hatched 20 cm walls; its bottom wall has a 2 m bare stretch (glazing)
const room: CleanupWall[] = [
  { a: { x: 0, y: 0 }, b: { x: 12 * M, y: 0 }, t: 20 },
  { a: { x: 12 * M, y: 0 }, b: { x: 12 * M, y: 6 * M }, t: 20 },
  { a: { x: 12 * M, y: 6 * M }, b: { x: 7 * M, y: 6 * M }, t: 20 },
  { a: { x: 5 * M, y: 6 * M }, b: { x: 0, y: 6 * M }, t: 20 },
  { a: { x: 0, y: 6 * M }, b: { x: 0, y: 0 }, t: 20 },
];

describe('walls that are not walls', () => {
  it('drops a breakfast bar drawn bare in a hatched plan, and keeps glazing, linings, partitions and poché', () => {
    const glazing = { a: { x: 6.5 * M, y: 6 * M }, b: { x: 5.5 * M, y: 6 * M }, t: 20 }; // half a metre off each pier
    const bar = { a: { x: 300, y: 300 }, b: { x: 540, y: 300 }, t: 25 };
    const lining = { a: { x: 200, y: 22 }, b: { x: 500, y: 22 }, t: 24 }; // cladding along the top wall
    const partition = [{ a: { x: 800, y: 100 }, b: { x: 800, y: 300 }, t: 12 }, { a: { x: 800, y: 300 }, b: { x: 1000, y: 300 }, t: 12 }];
    const concrete = { a: { x: 300, y: 500 }, b: { x: 500, y: 500 }, t: 20 }; // a short wall in grey poché
    const walls = [...room, glazing, bar, lining, ...partition, concrete];
    // the plan's hatch, a slab tint under everything, and the grey poché of the short wall
    const vectors = [...hatch(room), fill(-100, -100, 12 * M + 200, 6 * M + 200, 0.9), fill(300, 490, 200, 20, 0.5)];
    const out = wallsNotWalls(walls, vectors, 0.01);
    expect([...out.keys()]).toEqual([walls.indexOf(bar)]);
    expect(out.get(walls.indexOf(bar))).toBe('unmarked');
    // where walls are not hatched, a bare wall is any wall
    expect(wallsNotWalls(walls, [], 0.01).size).toBe(0);
  });

  it('drops a tight box round a room tag, but not a wall with a dimension written in it', () => {
    const tagBox = { a: { x: 300, y: 450 }, b: { x: 400, y: 450 }, t: 30 };
    const short = { a: { x: 600, y: 200 }, b: { x: 800, y: 200 }, t: 20 };
    const walls = [...room, tagBox, short];
    const texts = [
      { text: 'G-03F', x: 305, y: 440, w: 90, h: 20 },
      { text: '810', x: 690, y: 193, w: 20, h: 14 },
      { text: '1200', x: 580, y: -7, w: 40, h: 14 },
    ];
    const out = wallsNotWalls(walls, [], 0.01, texts);
    expect([...out.entries()]).toEqual([[walls.indexOf(tagBox), 'tag']]);
    // a hatched wall is never taken for a tag
    const hatchedBox = { a: { x: 300, y: 450 }, b: { x: 400, y: 450 }, t: 30 };
    const walls2 = [...room, hatchedBox];
    expect(wallsNotWalls(walls2, hatch(walls2), 0.01, texts).size).toBe(0);
  });
});

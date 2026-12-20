import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { expect, it } from 'vitest';
import { analyzeRooms } from './room-analysis';

function wall(x: number, y: number, u: number, v: number, parentId = 'ground') {
  return { type: 'wall', parentId, start: [x, y], end: [u, v], thickness: 0.2 };
}
function shell(gap = 0) {
  return { a: wall(0, 0, 6, 0), b: wall(6, 0, 6, 4), c: wall(6, 4, 0, 4), d: wall(0, 4, 0, gap) };
}

it('nodes cross and T intersections without modifying source walls', () => {
  const nodes = { ...shell(), vertical: wall(3, 0, 3, 4), horizontal: wall(0, 2, 6, 2) };
  const before = structuredClone(nodes);
  const { rooms, levels } = analyzeRooms(nodes);
  expect(rooms.map((r) => r.area)).toEqual([6, 6, 6, 6]);
  expect(levels[0].ends).toEqual([]);
  expect(nodes).toEqual(before);
});

it('keeps short returns provisional up to half the host thickness and respects saved decisions', () => {
  const nodes = shell(0.1);
  const result = analyzeRooms(nodes);
  expect(result.rooms).toMatchObject([{ inferred: true, area: 24 }]);
  const [join] = result.levels[0].junctions;
  expect(join.choice).toBe('review');
  expect(join.gap).toBeCloseTo(0.1);
  const choices = { [join.key]: 'boundary' };
  Object.assign(nodes.a, { metadata: { roomJunctions: choices } });
  expect(analyzeRooms(nodes).rooms).toMatchObject([{ inferred: false }]);
  choices[join.key] = 'open';
  expect(analyzeRooms(nodes).rooms).toEqual([]);
  nodes.d.end[1] = 0.08;
  expect(analyzeRooms(nodes).rooms).toMatchObject([{ inferred: true }]);
  expect(analyzeRooms(shell(0.101)).rooms).toEqual([]);
});

it('invalidates cached junctions for moved openings and rejects malformed opening evidence', () => {
  const opening = { type: 'door', wallId: 'a', width: 0.9, position: [3, 1, 0] };
  const nodes = { ...shell(0.08), opening };
  const first = analyzeRooms(nodes);
  expect(first.rooms).toHaveLength(1);
  expect(analyzeRooms({ ...nodes, chair: { type: 'item' } })).toBe(first);
  opening.position[0] = 0.4;
  expect(analyzeRooms(nodes).levels[0].junctions).toEqual([]);
  for (const aperture of [
    { type: 'window', parentId: 'd', position: [3.8, 1, 0], width: 0.5 },
    { type: 'window', metadata: { runtimeWallId: 'a' }, width: 0.4 },
    { type: 'door', parentId: 'a', position: [3, 1, 0], width: 0 },
  ])
    expect(analyzeRooms({ ...shell(0.08), aperture }).rooms).toEqual([]);
});

it('deduplicates reversed collinear overlaps and prunes dangling chains', () => {
  const nodes = { ...shell(), overlap: wall(5, 0, 2, 0), stem: wall(3, 0, 3, 1), branch: wall(3, 1, 4, 1) };
  const { rooms, levels } = analyzeRooms(nodes);
  expect(rooms).toMatchObject([{ area: 24, inferred: false }]);
  expect(rooms[0].walls).not.toContain('stem');
  expect(levels[0].ends).toEqual([[4, 1]]);
});

it('keeps a room confirmed when an inferred spur is pruned', () => {
  const { rooms } = analyzeRooms({ ...shell(), partition: wall(3, 0.04, 3, 1) });
  expect(rooms).toMatchObject([{ area: 24, inferred: false }]);
});

it('subtracts an enclosed shaft once from the containing room', () => {
  const { rooms } = analyzeRooms({
    ...shell(),
    e: wall(2, 1, 4, 1),
    f: wall(4, 1, 4, 3),
    g: wall(4, 3, 2, 3),
    h: wall(2, 3, 2, 1),
  });
  expect(rooms.map((r) => r.area)).toEqual([20, 4]);
  expect(rooms[0].holes).toEqual([rooms[1].polygon]);
});

it('leaves a wide passage open and ignores partitions on another level', () => {
  const nodes = {
    ...shell(),
    left: wall(0, 2, 2, 2),
    right: wall(4, 2, 6, 2),
    upper: wall(0, 2, 6, 2, 'upper'),
  };
  expect(analyzeRooms(nodes).rooms).toMatchObject([{ levelId: 'ground', area: 24 }]);
  nodes.upper.parentId = 'ground';
  expect(analyzeRooms(nodes).rooms.map((r) => r.area)).toEqual([12, 12]);
});

it('uses viewer signed sagitta for the boundary and invalidates the curve cache', () => {
  const nodes = { ...shell(), a: { ...shell().a, curveOffset: 0.5 } };
  const outside = analyzeRooms(nodes).rooms[0];
  expect(Math.min(...outside.polygon.map((p) => p[1]))).toBeCloseTo(-0.5, 2);
  expect(outside.area).toBeGreaterThan(24);
  nodes.a.curveOffset = -0.5;
  expect(analyzeRooms(nodes).rooms[0].area).toBeCloseTo(48 - outside.area, 4);
});

it('finds bounded candidates on the finalized CODE_06 wall geometry', async () => {
  const { POST } = await import('../../app/api/extraction/mupdf/route');
  const pdf = readFileSync(new URL('../../../public/CODE_06.pdf', import.meta.url));
  const response = await POST(
    new NextRequest('http://localhost/api/extraction/mupdf?stream=false', {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: pdf,
    }),
  );
  expect(response.status).toBe(200);
  const data = await response.json();
  type Point = { x: number; y: number };
  function fromPoints(a: Point, b: Point, thickness: number, curveOffset = 0) {
    return { ...wall(a.x, a.y, b.x, b.y), thickness, curveOffset };
  }
  const walls = [
    ...data.result.walls.map((w: any) => fromPoints(w.startM, w.endM, w.thicknessM)),
    ...data.curvedWalls.map((w: any) => fromPoints(w.start, w.end, w.thicknessM, w.curveOffset)),
    ...data.completionWalls.map((w: any) =>
      fromPoints(w.centrelineStartPascal, w.centrelineEndPascal, w.thicknessM),
    ),
  ];
  expect(walls).toHaveLength(data.finalizedWallCount);
  const { rooms } = analyzeRooms(Object.fromEntries(walls.map((w, i) => ['wall' + i, w])));
  // Wall-only regression before installed opening vetoes. This is a candidate
  // count, not an annotated room count.
  expect(walls).toHaveLength(92);
  expect(rooms).toHaveLength(25);
  expect(rooms.every((r) => r.inferred)).toBe(true);
  expect(rooms.every((r) => Number.isFinite(r.area) && r.area > 0)).toBe(true);
}, 120000);

import { describe, expect, it } from 'vitest';
import type { FurniturePiece, FurnitureText, MuVector } from 'design-build-extraction-mupdf';
import { specialistFurniture } from './specialist-furniture';

const label = (text: string, x: number, y: number): FurnitureText => ({ text, x, y, w: 0, h: 0 });
function ink(id: string, coords: number[][], layer = 'I-FURN'): MuVector {
  const points = coords.map(([x, y]) => ({ x, y }));
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  return {
    id,
    layer,
    operation: 'stroke-path',
    points,
    subpaths: [points],
    commands: points.map((p, i) => ({ ...p, op: i ? 'L' : 'M' })),
    bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
  };
}
const chairs = Array.from(
  { length: 16 },
  (_, i) =>
    ({
      id: 'c' + i,
      kind: 'seat',
      subtype: 'chair',
      center: { x: (i % 8) * 0.54, y: Math.floor(i / 8) * 0.95 },
      widthM: 0.56,
      depthM: 0.51,
    }) as FurniturePiece,
);

describe('specialist furniture', () => {
  it('distinguishes double-sided cupboards from adjacent benches using depth and both end tags', () => {
    const run = {
      id: 'run',
      kind: 'desk',
      subtype: 'workstation',
      sourceMode: 'layer',
      center: { x: 2, y: 3 },
      angle: Math.PI / 2,
      widthM: 3,
      depthM: 0.82,
    } as FurniturePiece;
    const tags = [label('FF-CPL40-07', 1.75, 1), label('FF-CPL40-07', 2.25, 5)];
    expect(specialistFurniture([run], [], tags.slice(0, 1), 1)[0]).toBe(run);
    const result = specialistFurniture([run, { ...run, depthM: 1.6 }], [], tags, 1);
    expect(result.map((p) => p.subtype)).toEqual(['cabinet', 'workstation']);
  });

  it('does not turn isolated chairs or unlabelled grids into theatre seating', () => {
    const halls = [label('Auditorium', 2, 3)];
    expect(specialistFurniture(chairs, [], [], 1)).toBe(chairs);
    expect(
      specialistFurniture(chairs.slice(0, 8), [], halls, 1).some((p) => p.libraryModelId),
    ).toBe(false);
    const fixed = specialistFurniture(chairs, [], halls, 1);
    expect(
      fixed.every(
        (p) =>
          p.libraryModelId === 'auditorium-seat' && p.widthM < 0.54 && p.facing === Math.PI / 2,
      ),
    ).toBe(true);
    expect(fixed.map((p) => p.center)).toEqual(chairs.map((p) => p.center));
    const table = {
      id: 't',
      kind: 'table',
      layer: 'CHAIR-RING-RECOVERY',
      center: { x: 2, y: 0.5 },
      angle: 0,
      widthM: 4,
      depthM: 1.4,
    } as FurniturePiece;
    expect(specialistFurniture([...chairs, table], [], halls, 1)).toHaveLength(chairs.length);
    expect(
      specialistFurniture([...chairs, { ...table, layer: 'I-FURN' }], [], halls, 1),
    ).toHaveLength(chairs.length + 1);
  });

  it('requires an actual table footprint and reads chair strokes on its edge', () => {
    const tags = [label('FF-TB-04', 2, 0.6), label('FU-CH-29', 1, 1.8)];
    const box = [
      [0, 0],
      [4, 0],
      [4, 1.2],
      [0, 1.2],
      [0, 0],
    ];
    const edge = ink(
      'edge',
      [
        [0.8, 1.2],
        [0.8, 1.36],
        [1.2, 1.36],
        [1.2, 1.2],
      ],
      '7-DCR-FRN',
    );
    expect(specialistFurniture([], [ink('tag', box, 'I-FURN-IDEN')], tags, 1)).toEqual([]);
    const found = specialistFurniture([], [ink('table', box, '7-DCR-FRN'), edge], tags, 1);
    expect(found.map((p) => p.libraryModelId)).toEqual(['library-study-table', 'library-chair']);
    expect(found[1].center.y - found[1].depthM / 2).toBeGreaterThan(1.2);
    expect(found[1].facing).toBe(-Math.PI / 2);
  });

  it('keeps one takeoff item per measured row and requires a stage and matching edges', () => {
    const bank = [0, 1, 2].flatMap((y) =>
      [y, y + 0.26].map((b) =>
        ink(
          String(b),
          Array.from({ length: 17 }, (_, i) => [i / 2, b + 0.005 * (i - 8) ** 2]),
        ),
      ),
    );
    const tags = [label('PARTER', 4, 2), label('STAGE', 4, 6)];
    expect(specialistFurniture([], bank, tags.slice(0, 1), 1)).toEqual([]);
    expect(specialistFurniture([], bank.slice(0, 2), tags, 1)).toEqual([]);
    const rows = specialistFurniture([], bank, tags, 1);
    expect(rows).toHaveLength(3);
    expect(rows[0].rowPath).toHaveLength(17);
    const short = [0, 1, 2].flatMap((y) =>
      [y, y + 0.25].map((b) =>
        ink(
          String(b),
          Array.from({ length: 17 }, (_, i) => [i * 0.17, b + 0.002 * (i - 8) ** 2]),
        ),
      ),
    );
    expect(specialistFurniture([], short, tags, 1)).toHaveLength(3);
    expect(specialistFurniture([], short.slice(0, 2), tags, 1)).toEqual([]);
  });
});

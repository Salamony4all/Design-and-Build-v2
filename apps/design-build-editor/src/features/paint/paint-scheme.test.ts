import { describe, expect, it } from 'vitest';
import { ROOM_PALETTES, planPaintScheme, type PaintPiece, type PaintWall } from './paint-scheme';

// A 4 x 4 m room: walls along y=0 (south), y=4 (north), x=0 (west), x=4 (east).
const box = (dx = 0): PaintWall[] => [
  { id: `s${dx}`, start: [dx, 0], end: [dx + 4, 0] },
  { id: `n${dx}`, start: [dx, 4], end: [dx + 4, 4] },
  { id: `w${dx}`, start: [dx, 0], end: [dx, 4] },
  { id: `e${dx}`, start: [dx + 4, 0], end: [dx + 4, 4] },
];

describe('planPaintScheme', () => {
  it('puts the bedroom feature colour on the wall behind the bed head', () => {
    // Bed against the north wall, facing south (-y).
    const bed: PaintPiece = { kind: 'bed', room: 'bedroom', centerM: { x: 2, y: 3 }, facing: -Math.PI / 2, widthM: 1.8, depthM: 2 };
    const plan = planPaintScheme([bed], box());
    const north = plan.find((p) => p.wallId === 'n0');
    expect(north?.feature).toBe(true);
    expect(north?.colour.hex).toBe(ROOM_PALETTES.bedroom.feature!.hex);
    expect(plan.filter((p) => p.feature)).toHaveLength(1);
    expect(plan.find((p) => p.wallId === 's0')?.colour.hex).toBe(ROOM_PALETTES.bedroom.base.hex);
  });

  it('finds the wall behind a bed head as the plan reads beds (width = length, depth = width)', () => {
    // A single bed, 2 m long and 0.9 m wide, its head at the face of a 20 cm north wall; a 2 m
    // partition beside it.
    const bed: PaintPiece = { kind: 'bed', room: 'bedroom', centerM: { x: 2, y: 3 }, facing: -Math.PI / 2, widthM: 2, depthM: 0.9 };
    const walls: PaintWall[] = [
      { id: 'north', start: [0, 4.1], end: [4, 4.1] },
      { id: 'south', start: [0, 0], end: [4, 0] },
      { id: 'west', start: [0, 0], end: [0, 4.1] },
      { id: 'east', start: [4, 0], end: [4, 4.1] },
      { id: 'partition', start: [2.5, 4.1], end: [2.5, 2.1] },
    ];
    const plan = planPaintScheme([bed], walls);
    expect(plan.filter((p) => p.feature).map((p) => p.wallId)).toEqual(['north']);
  });

  it('puts no feature colour on the partitions between beds, nor on a wall with windows', () => {
    // A dormitory 11 m x 3.8 m: three beds with their heads to the north wall, which holds the
    // windows; a 2 m drywall partition beside each bed.
    const walls: PaintWall[] = [
      { id: 'north', start: [0, 3.8], end: [11, 3.8], windows: true },
      { id: 'south', start: [0, 0], end: [11, 0] },
      { id: 'west', start: [0, 0], end: [0, 3.8] },
      { id: 'east', start: [11, 0], end: [11, 3.8] },
      ...[1.0, 2.8, 4.6].map((x, i) => ({ id: `part${i}`, start: [x, 3.8], end: [x, 1.8] }) as PaintWall),
    ];
    const beds: PaintPiece[] = [1.5, 3.3, 5.1].map((x) => ({ kind: 'bed', room: 'bedroom', centerM: { x, y: 2.8 }, facing: -Math.PI / 2, widthM: 2, depthM: 0.9 }));
    const plan = planPaintScheme(beds, walls);
    expect(plan.some((p) => p.feature)).toBe(false);
    expect(plan.find((p) => p.wallId === 'part1')?.colour.hex).toBe(ROOM_PALETTES.bedroom.base.hex);
    // with a solid head wall, that wall (and only it) is the feature
    const solid = planPaintScheme(beds, walls.map((w) => (w.id === 'north' ? { ...w, windows: false } : w)));
    expect(solid.filter((p) => p.feature).map((p) => p.wallId)).toEqual(['north']);
  });

  it('gives a commercial kitchen washable satin white and no feature wall', () => {
    const range: PaintPiece = { kind: 'equipment', subtype: 'cooking-range', room: 'commercial-kitchen', centerM: { x: 2, y: 0.5 }, widthM: 1.2, depthM: 0.8 };
    const plan = planPaintScheme([range], box());
    expect(plan.length).toBeGreaterThan(0);
    expect(plan.every((p) => !p.feature && p.colour.sheen === 'satin')).toBe(true);
  });

  it('paints each wall for the room nearest to it and leaves glass and far walls alone', () => {
    const desk: PaintPiece = { kind: 'desk', subtype: 'workstation', room: 'office', centerM: { x: 1, y: 2 }, widthM: 1.4, depthM: 0.7 };
    const table: PaintPiece = { kind: 'table', subtype: 'dining-table', room: 'dining', centerM: { x: 11, y: 2 }, widthM: 1.6, depthM: 0.9 };
    const walls = [...box(0), ...box(9)];
    walls[0] = { ...walls[0], skip: true };
    const plan = planPaintScheme([desk, table], walls);
    expect(plan.find((p) => p.wallId === 'w0')?.room).toBe('office');
    expect(plan.find((p) => p.wallId === 'e9')?.room).toBe('dining');
    expect(plan.some((p) => p.wallId === 's0')).toBe(false);
    expect(plan.filter((p) => p.room === 'dining' && p.feature)).toHaveLength(1);
  });

  it('never puts the feature colour on a curved wall', () => {
    const table: PaintPiece = { kind: 'table', subtype: 'meeting-table', room: 'meeting', centerM: { x: 2, y: 2 }, widthM: 2.4, depthM: 1.2 };
    const walls = box().map((w) => ({ ...w, curved: true }));
    const plan = planPaintScheme([table], walls);
    expect(plan.length).toBe(4);
    expect(plan.some((p) => p.feature)).toBe(false);
  });

  it('does nothing without room evidence', () => {
    expect(planPaintScheme([{ kind: 'seat', centerM: { x: 1, y: 1 }, widthM: 0.5, depthM: 0.5 }], box())).toEqual([]);
  });
});

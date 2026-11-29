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

// Wash basins taken for WCs (furniture-sanitary.ts): a WC stands out from the wall about
// 0.6 m, its long side square to the wall; a basin is wider than deep, along the wall.
import { describe, expect, it } from 'vitest';
import { basinsTakenForWcs } from '../src/furniture-sanitary';

// 1 pt = 1 cm. A washroom's back wall along y = 0, 20 cm thick (its face at y = 10).
const walls = [{ a: { x: 0, y: 0 }, b: { x: 600, y: 0 }, t: 20 }];
const wc = (x: number, y: number, widthM: number, depthM: number, angle: number) => ({ kind: 'sanitary', subtype: 'wc', center: { x, y }, angle, widthM, depthM });

describe('wash basins taken for WCs', () => {
  it('turns a row of wall-hung basins read as WCs into basins', () => {
    // 0.50 m wide along the wall, 0.38 m out from it
    const pieces = [100, 160, 220].map((x) => wc(x, 10 + 19, 0.5, 0.38, 0));
    expect(basinsTakenForWcs(pieces, walls, 0.01)).toEqual([0, 1, 2]);
  });

  it('keeps a WC that stands square to the wall, wall-hung and short as it may be', () => {
    // a pan 0.38 m wide, 0.55 m out from the wall: its long side runs away from the wall
    expect(basinsTakenForWcs([wc(300, 10 + 27.5, 0.55, 0.38, Math.PI / 2)], walls, 0.01)).toEqual([]);
    // a close-coupled WC 0.74 m long is a WC however it stands
    expect(basinsTakenForWcs([wc(400, 10 + 22, 0.74, 0.44, 0)], walls, 0.01)).toEqual([]);
    // a wall-hung pan against a cubicle's side wall: its long side is along that wall, but its
    // end is at the back wall
    const cubicle = [...walls, { a: { x: 270, y: 0 }, b: { x: 270, y: 200 }, t: 10 }];
    expect(basinsTakenForWcs([wc(275 + 19, 10 + 27.5, 0.55, 0.38, Math.PI / 2)], cubicle, 0.01)).toEqual([]);
  });

  it('leaves a WC standing free of the walls, and anything that is no WC', () => {
    expect(basinsTakenForWcs([wc(300, 200, 0.5, 0.38, 0)], walls, 0.01)).toEqual([]);
    expect(basinsTakenForWcs([{ ...wc(300, 29, 0.5, 0.38, 0), subtype: 'basin' }], walls, 0.01)).toEqual([]);
  });
});

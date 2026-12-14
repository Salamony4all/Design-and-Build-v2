import { describe, expect, it } from 'vitest';
import {
  recoverMissingTablesFromSeatRings,
  type FurniturePiece,
} from '../src/furniture-blocks';
import {
  FURNITURE_CHECK_VERSION,
  emptySpaceRecoveryPrompt,
  findEmptyInkedSpaces,
  parseEmptySpaceRecovery,
  type SpaceRegionLike,
} from '../src/furniture-check';

const M_PER_PT = 0.01; // 100 pt = 1 m

function makeChair(id: string, xM: number, yM: number, room: FurniturePiece['room'] = 'meeting'): FurniturePiece {
  const cx = xM / M_PER_PT;
  const cy = yM / M_PER_PT;
  const r = 0.27 / M_PER_PT;
  return {
    id,
    typeId: 't_chair',
    layer: 'FURNITURE',
    family: 'furniture',
    kind: 'seat',
    subtype: 'task-chair',
    room,
    sourceMode: 'layer',
    confidence: 0.9,
    customModel: false,
    shape: 'rect',
    outline: [
      { x: cx - r, y: cy - r },
      { x: cx + r, y: cy - r },
      { x: cx + r, y: cy + r },
      { x: cx - r, y: cy + r },
    ],
    center: { x: cx, y: cy },
    widthM: 0.56,
    depthM: 0.56,
    angle: 0,
    areaM2: 0.31,
    heightM: 0.45,
    vectorIds: [],
    metrics: { busy: 1, fill: 0.9, solidity: 1, circularity: 0.75, corners: 4, bandM: 0.56 },
  };
}

function makeDesk(id: string, xM: number, yM: number, wM: number, dM: number): FurniturePiece {
  const cx = xM / M_PER_PT;
  const cy = yM / M_PER_PT;
  const hw = (wM / 2) / M_PER_PT;
  const hd = (dM / 2) / M_PER_PT;
  return {
    id,
    typeId: 't_desk',
    layer: 'FURNITURE',
    family: 'furniture',
    kind: 'desk',
    subtype: 'workstation',
    room: 'office',
    sourceMode: 'layer',
    confidence: 0.92,
    customModel: false,
    shape: 'rect',
    outline: [
      { x: cx - hw, y: cy - hd },
      { x: cx + hw, y: cy - hd },
      { x: cx + hw, y: cy + hd },
      { x: cx - hw, y: cy + hd },
    ],
    center: { x: cx, y: cy },
    widthM: wM,
    depthM: dM,
    angle: 0,
    areaM2: wM * dM,
    heightM: 0.75,
    vectorIds: [],
    metrics: { busy: 1, fill: 1, solidity: 1, circularity: 0.7, corners: 4, bandM: dM },
  };
}

describe('Deterministic chair-ring conference/dining table recovery', () => {
  it('recovers a rotated 20-pax conference table from opposing diagonal rows + end-cap chairs', () => {
    const theta = (82 * Math.PI) / 180; // diagonal meeting room like Oman Office MEETING ROOM-1
    const ux = Math.cos(theta);
    const uy = Math.sin(theta);
    const vx = -uy;
    const vy = ux;
    const ox = 10;
    const oy = 10;
    const chairs: FurniturePiece[] = [];
    // 9 chairs along each long side (spaced 0.65m along u, ±1.05m across v)
    for (let i = 0; i < 9; i++) {
      const u = (i - 4) * 0.65;
      chairs.push(makeChair(`c_l_${i}`, ox + ux * u - vx * 1.05, oy + uy * u - vy * 1.05, 'meeting'));
      chairs.push(makeChair(`c_r_${i}`, ox + ux * u + vx * 1.05, oy + uy * u + vy * 1.05, 'meeting'));
    }
    // Head + foot chairs
    chairs.push(makeChair('c_head', ox - ux * 3.3, oy - uy * 3.3, 'meeting'));
    chairs.push(makeChair('c_foot', ox + ux * 3.3, oy + uy * 3.3, 'meeting'));

    const tables = recoverMissingTablesFromSeatRings(chairs, [], M_PER_PT);
    expect(tables).toHaveLength(1);
    const tbl = tables[0]!;
    expect(tbl.kind).toBe('table');
    expect(tbl.subtype).toBe('meeting-table');
    expect(tbl.shape).toBe('rect');
    expect(tbl.widthM).toBeGreaterThan(5.2);
    expect(tbl.widthM).toBeLessThan(6.3);
    expect(tbl.depthM).toBeGreaterThan(1.2);
    expect(tbl.depthM).toBeLessThan(1.7);
    expect(Math.abs(tbl.center.x * M_PER_PT - ox)).toBeLessThan(0.12);
    expect(Math.abs(tbl.center.y * M_PER_PT - oy)).toBeLessThan(0.12);
    const angDeg = (tbl.angle * 180) / Math.PI;
    expect(Math.abs(angDeg - 82)).toBeLessThan(3);
  });

  it('recovers a round huddle table inside a circular ring of 4 chairs', () => {
    const chairs = [0, 1, 2, 3].map((k) => {
      const a = (k * Math.PI) / 2;
      return makeChair(`r_${k}`, 5 + Math.cos(a) * 0.95, 5 + Math.sin(a) * 0.95, 'meeting');
    });
    const tables = recoverMissingTablesFromSeatRings(chairs, [], M_PER_PT);
    expect(tables).toHaveLength(1);
    expect(tables[0]!.shape).toBe('round');
    expect(tables[0]!.subtype).toBe('meeting-table');
    expect(tables[0]!.widthM).toBeGreaterThan(1.0);
    expect(tables[0]!.widthM).toBeLessThan(1.4);
  });

  it('does NOT synthesize tables when chairs are already paired with existing desks or separated by a wall', () => {
    const desk = makeDesk('d1', 4, 4, 3.0, 1.5);
    const pairedChairs = [
      makeChair('o1', 3.0, 2.9, 'office'),
      makeChair('o2', 4.5, 2.9, 'office'),
      makeChair('o3', 3.0, 5.1, 'office'),
      makeChair('o4', 4.5, 5.1, 'office'),
    ];
    expect(recoverMissingTablesFromSeatRings([desk, ...pairedChairs], [], M_PER_PT)).toHaveLength(0);

    // Wall bisecting 2 chairs on the left and 2 chairs on the right
    const splitChairs = [
      makeChair('s1', 2, 2, 'office'),
      makeChair('s2', 2, 3, 'office'),
      makeChair('s3', 4, 2, 'office'),
      makeChair('s4', 4, 3, 'office'),
    ];
    const bisectWall = { a: { x: 3 / M_PER_PT, y: 0 }, b: { x: 3 / M_PER_PT, y: 6 / M_PER_PT } };
    expect(recoverMissingTablesFromSeatRings(splitChairs, [bisectWall], M_PER_PT)).toHaveLength(0);
  });
});

describe('Structural-gap AI Vision room recovery', () => {
  it('flags a meeting room with 12 chairs and 0 tables even when chair coverage exceeds 12%', () => {
    expect(FURNITURE_CHECK_VERSION).toBeGreaterThanOrEqual(8);
    const space: SpaceRegionLike = {
      id: 'sp_mr1',
      label: 'MEETING ROOM-1 (20 Pax)',
      room: 'meeting',
      bounds: [0, 0, 500, 600], // 5m x 6m = 30 m²
      areaM2: 30,
    };
    // 14 chairs cover ~4.3 m² (>14% of 30 m²) — previously skipped!
    const chairs = Array.from({ length: 14 }, (_, i) =>
      makeChair(`mc_${i}`, 1.2 + (i % 2) * 2.4, 0.8 + Math.floor(i / 2) * 0.7, 'meeting'),
    );
    const spaces = findEmptyInkedSpaces([space], chairs, [], M_PER_PT);
    expect(spaces).toHaveLength(1);
    expect(spaces[0]!.missingHint).toMatch(/NO central meeting\/dining table/i);
    expect(spaces[0]!.existingOutlines).toHaveLength(14);

    const prompt = emptySpaceRecoveryPrompt(spaces, M_PER_PT);
    expect(prompt).toContain('GREEN');
    expect(prompt).toContain('NO central meeting/dining table');
  });

  it('builds rotated polygon outlines when parseEmptySpaceRecovery receives non-zero angleDeg', () => {
    const spaces = [
      {
        id: 's1',
        spaceId: 'sp_1',
        label: 'MEETING ROOM-1',
        room: 'meeting' as const,
        bounds: [0, 0, 600, 600] as [number, number, number, number],
        cropRect: [0, 0, 600, 600] as [number, number, number, number],
        areaM2: 36,
        inkCount: 120,
      },
    ];
    const json = JSON.stringify({
      items: [{ spaceId: 's1', label: 'meeting-table', x: 0.25, y: 0.2, w: 0.5, h: 0.2, angleDeg: 45, confidence: 0.9 }],
    });
    const recovered = parseEmptySpaceRecovery(json, spaces, M_PER_PT, []);
    expect(recovered).toHaveLength(1);
    const ol = recovered[0]!.outline;
    expect(ol).toHaveLength(4);
    // Rotated rectangle must NOT be axis-aligned (edge 0->1 has both dx and dy != 0)
    expect(Math.abs(ol[1]!.x - ol[0]!.x)).toBeGreaterThan(10);
    expect(Math.abs(ol[1]!.y - ol[0]!.y)).toBeGreaterThan(10);
  });
});

import { describe, expect, it } from 'vitest';
import { computeSceneGeometricTakeoff, synthesizeStandaloneBoqFromTakeoff } from '../boq/geometric-takeoff';
import { planLayout } from './annotated-plan';

function scene() {
  const item = (id: string, x: number, z: number, meta: Record<string, unknown>, ry = 0) => ({
    id,
    type: 'item',
    position: [x, 0, z],
    rotation: [0, ry, 0],
    metadata: { source: 'plan-furniture', shape: 'rect', ...meta },
  });
  return {
    slab: { id: 'slab', type: 'slab', polygon: [[0, 0], [10, 0], [10, 5], [0, 5]] },
    w1: { id: 'w1', type: 'wall', start: [0, 0], end: [10, 0], thickness: 0.2 },
    w2: { id: 'w2', type: 'wall', start: [0, 0], end: [0, 5], thickness: 0.2 },
    w3: { id: 'w3', type: 'wall', start: [2, 5], end: [6, 5], thickness: 0.1, curveOffset: 1, material: { preset: 'glass' } },
    a1: item('a1', 2, 2, { typeId: 'arm', kind: 'seat', subtype: 'armchair', sizeM: [0.85, 0.8] }),
    a2: item('a2', 3, 2, { typeId: 'arm', kind: 'seat', subtype: 'armchair', sizeM: [0.85, 0.8] }, Math.PI / 2),
    t1: item('t1', 5, 2, { typeId: 'tbl', kind: 'table', subtype: 'dining-table', shape: 'round', sizeM: [1.2, 1.2] }),
    b1: item('b1', 8, 1, { typeId: 'bas', kind: 'sanitary', subtype: 'basin', sizeM: [0.5, 0.4] }),
    b2: item('b2', 8, 2, { typeId: 'bas', kind: 'sanitary', subtype: 'basin', sizeM: [0.5, 0.4] }),
  };
}

describe('planLayout', () => {
  const nodes = scene();
  const rows = synthesizeStandaloneBoqFromTakeoff(computeSceneGeometricTakeoff(nodes));
  const lay = planLayout(nodes, rows)!;
  const refFor = (model: RegExp) => rows.find((r) => model.test(r.model))!.sn;

  it('tags every piece with the BOQ line that counts it', () => {
    expect(lay.items).toHaveLength(5);
    const arm = refFor(/^Lounge Armchair$/);
    const table = refFor(/^Round Dining Table$/);
    const basin = refFor(/Wash Basins/);
    expect(lay.items.map((i) => i.ref)).toEqual([arm, arm, table, basin, basin]);
    expect(lay.items.every((i) => i.division)).toBe(true);
  });

  it('keys only the lines on the plan, without their codes, with the count drawn', () => {
    expect(lay.key.map((k) => k.label)).toEqual(['Lounge Armchair', 'Round Dining Table', 'Wash Basins & Chrome Mixers']);
    expect(lay.key.map((k) => k.onPlan)).toEqual([2, 1, 2]);
    expect(lay.key.every((k) => k.onPlan === k.qty)).toBe(true);
  });

  it('draws to scale from the top-left of the drawing area', () => {
    expect(lay.scale).toBe(140);
    const w1 = lay.walls[0];
    expect([w1.ax, w1.ay, w1.bx, w1.by]).toEqual([lay.originX, lay.originY, lay.originX + 1400, lay.originY]);
    const a1 = lay.items[0];
    expect([a1.x, a1.y]).toEqual([lay.originX + 2 * 140, lay.originY + 2 * 140]);
    expect(a1.wPx).toBeCloseTo(0.85 * 140);
    expect(lay.items[1].angle).toBeCloseTo(-Math.PI / 2);
    expect(lay.items[2].round).toBe(true);
  });

  it('bends a curved wall to the side Pascal draws it, through its apex', () => {
    const arc = lay.walls[2];
    expect(arc.curved && arc.glass).toBe(true);
    // Start (2,5) to end (6,5) with curveOffset 1: the apex is at (4,4), so the control point is at (4,3).
    expect(arc.cx).toBeCloseTo(lay.originX + 4 * 140);
    expect(arc.cy).toBeCloseTo(lay.originY + 3 * 140);
    expect(lay.walls[0].curved).toBe(false);
  });

  it('is tall enough for a long key and wide enough for the key beside the drawing', () => {
    const many = Array.from({ length: 50 }, (_, i) => ({ ...rows[0], sn: `1.${String(i + 1).padStart(2, '0')}`, tagKeys: [`type:t${i}`] }));
    const crowd: Record<string, unknown> = { w1: nodes.w1 };
    many.forEach((_, i) => {
      crowd[`i${i}`] = { id: `i${i}`, type: 'item', position: [i * 0.2, 0, 0.5], metadata: { source: 'plan-furniture', typeId: `t${i}`, sizeM: [0.1, 0.1] } };
    });
    const tall = planLayout(crowd, many)!;
    expect(tall.key).toHaveLength(50);
    expect(tall.height).toBeGreaterThanOrEqual(188 + 50 * 26);
    expect(tall.width).toBeGreaterThan(tall.originX + 10 * tall.scale + 760);
    // Without the key (a slide sets it as text) the plan is only as large as the drawing.
    const bare = planLayout(crowd, many, { keyWidthPx: 0, headerPx: 0 })!;
    expect(bare.width).toBe(tall.width - 760);
    expect(bare.height).toBeLessThan(tall.height);
  });

  it('turns a piece the way its model is built', () => {
    // A catalogue bed: measured 2.02 × 0.98 m, built with its long side along its depth.
    const bed = {
      id: 'bed', type: 'item', position: [5, 0, 2.5], rotation: [0, 0, 0],
      asset: { dimensions: [0.98, 0.5, 2.02] },
      metadata: { source: 'plan-furniture', typeId: 'bed', kind: 'bed', subtype: 'single-bed', shape: 'rect', sizeM: [2.02, 0.98] },
    };
    const sofa = { ...nodes.a1, id: 'sofa', asset: { dimensions: [0.85, 0.7, 0.8] } };
    const lay2 = planLayout({ w1: nodes.w1, w2: nodes.w2, bed, sofa }, rows)!;
    expect(lay2.items[0].wPx).toBeCloseTo(0.98 * lay2.scale);
    expect(lay2.items[0].dPx).toBeCloseTo(2.02 * lay2.scale);
    expect(lay2.items[1].wPx).toBeCloseTo(0.85 * lay2.scale);
  });

  it('draws a piece built from its outline as that outline, tagged inside it', () => {
    // An L-shaped sofa built from its outline around (5.3, 3.1), in the L's notch; since moved to (6, 2.5) and turned a quarter.
    const l = [[4, 2], [6, 2], [6, 2.6], [4.6, 2.6], [4.6, 3.6], [4, 3.6]].map(([x, y]) => ({ x, y }));
    const sofa = {
      id: 'l', type: 'item', position: [6, 0, 2.5], rotation: [0, Math.PI / 2, 0],
      metadata: {
        source: 'plan-furniture', typeId: 'lsofa', kind: 'sofa', subtype: 'l-sofa', shape: 'l-shape', customModel: true, sizeM: [2, 1.6],
        geometrySpec: { outlineM: l, centerM: { x: 5.3, y: 3.1 } },
      },
    };
    const lay3 = planLayout({ w1: nodes.w1, w2: nodes.w2, sofa }, rows)!;
    const it = lay3.items[0];
    expect(it.outline).toHaveLength(6);
    // The corner at (4, 2) is 1.3 m left of and 1.1 m above the centre; a quarter turn puts it 1.1 m left and 1.3 m below.
    const [cx, cy] = it.outline![0];
    expect((cx - it.x) / lay3.scale).toBeCloseTo(-1.1);
    expect((cy - it.y) / lay3.scale).toBeCloseTo(1.3);
    // The L's centre is outside the L; its tag is inside.
    const inside = (x: number, y: number, poly: [number, number][]) => {
      let c = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
      }
      return c;
    };
    expect(inside(it.x, it.y, it.outline!)).toBe(false);
    expect(inside(it.tagX, it.tagY, it.outline!)).toBe(true);
  });

  it('has nothing to draw without walls', () => {
    expect(planLayout({ a1: nodes.a1 }, rows)).toBeNull();
  });
});

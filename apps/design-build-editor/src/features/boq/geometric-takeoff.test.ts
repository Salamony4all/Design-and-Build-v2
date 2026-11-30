import { describe, expect, it } from 'vitest';
import { computeSceneGeometricTakeoff, displayInches, isJoineryPiece, synthesizeStandaloneBoqFromTakeoff } from './geometric-takeoff';

describe('computeSceneGeometricTakeoff', () => {
  it('measures straight + curved walls, deducts doors/windows, computes slab area, and excludes pilot windows', () => {
    const nodes = {
      slab_1: {
        id: 'slab_1',
        type: 'slab',
        polygon: [[0, 0], [10, 0], [10, 8], [0, 8]],
      },
      w_south: {
        id: 'w_south',
        type: 'wall',
        start: [0, 0],
        end: [10, 0],
        height: 3,
        thickness: 0.2,
        metadata: { wallClassification: 'EXTERIOR_WALL' },
      },
      w_int: {
        id: 'w_int',
        type: 'wall',
        start: [4, 0],
        end: [4, 8],
        height: 3,
        thickness: 0.15,
        metadata: { wallClassification: 'INTERNAL_PARTITION' },
      },
      w_glass_curved: {
        id: 'w_glass_curved',
        type: 'wall',
        start: [6, 2],
        end: [6, 6],
        curveOffset: 1.0,
        height: 3,
        thickness: 0.1,
        material: { preset: 'glass' },
        metadata: { wallClassification: 'GLASS_PARTITION' },
      },
      d_1: {
        id: 'd_1',
        type: 'door',
        width: 1.0,
        height: 2.1,
        doorType: 'SINGLE_SWING',
      },
      win_prod: {
        id: 'win_prod',
        type: 'window',
        width: 2.0,
        height: 1.5,
        status: 'AUTO_EXTRACTED_WINDOW',
        metadata: { openingRegionId: 'win1' },
      },
      win_pilot: {
        id: 'win_pilot',
        type: 'window',
        width: 2.0,
        height: 1.2,
        status: 'HUMAN_CONFIRMED_PILOT',
        metadata: { anonymousRegionId: 'AR-23', automaticPromotionAllowed: false },
      },
      item_1: {
        id: 'item_1',
        type: 'item',
        metadata: {
          source: 'plan-furniture',
          typeId: 't_desk',
          kind: 'desk',
          shape: 'rect',
          sizeM: [1.6, 0.8],
        },
      },
    };

    const t = computeSceneGeometricTakeoff(nodes);
    expect(t.netFloorAreaM2).toBe(80);
    expect(t.ceilingAreaM2).toBe(80);
    expect(t.solidWallLengthLm).toBe(18);
    expect(t.glassPartitionLengthLm).toBeGreaterThan(4.1);
    expect(t.doors.total).toBe(1);
    expect(t.windows.total).toBe(1); // HUMAN_CONFIRMED_PILOT excluded!
    expect(t.solidWallNetPaintAreaM2).toBeGreaterThan(0);
    expect(t.furnitureTotalCount).toBe(1);

    const boq = synthesizeStandaloneBoqFromTakeoff(t);
    expect(boq.some((r) => r.code === 'FL-POR-01' && r.qty === 80)).toBe(true);
    expect(boq.some((r) => r.code === 'PT-GLS-01')).toBe(true);
  });
});

/** Plan-furniture items as the model holds them. */
function items(specs: { typeId: string; kind: string; subtype?: string; shape?: string; size: [number, number]; n: number }[]) {
  const nodes: Record<string, unknown> = {
    slab: { id: 'slab', type: 'slab', polygon: [[0, 0], [20, 0], [20, 10], [0, 10]] },
  };
  let i = 0;
  for (const s of specs) {
    for (let k = 0; k < s.n; k++) {
      i++;
      nodes[`item_${i}`] = {
        id: `item_${i}`,
        type: 'item',
        position: [i * 0.1, 0, 1],
        metadata: { source: 'plan-furniture', typeId: s.typeId, kind: s.kind, ...(s.subtype ? { subtype: s.subtype } : {}), shape: s.shape ?? 'rect', sizeM: s.size },
      };
    }
  }
  return nodes;
}

describe('synthesizeStandaloneBoqFromTakeoff', () => {
  const t = computeSceneGeometricTakeoff(items([
    { typeId: 'arm_a', kind: 'seat', subtype: 'armchair', size: [0.88, 0.85], n: 17 },
    { typeId: 'arm_b', kind: 'seat', subtype: 'armchair', size: [0.91, 0.81], n: 10 },
    { typeId: 'arm_c', kind: 'seat', subtype: 'armchair', size: [0.7, 0.58], n: 5 },
    { typeId: 'tv', kind: 'screen', subtype: 'screen', size: [1.46, 0.36], n: 7 },
    { typeId: 'slats', kind: 'screen', subtype: 'slat-screen', size: [4.16, 0.14], n: 2 },
    { typeId: 'wide', kind: 'screen', subtype: 'screen', size: [3.19, 0.74], n: 1 },
    { typeId: 'bed_c', kind: 'bed', subtype: 'single-bed', shape: 'curved', size: [2.04, 0.94], n: 1 },
    { typeId: 'cred', kind: 'storage', subtype: 'credenza', size: [3.02, 0.62], n: 1 },
    { typeId: 'dine', kind: 'table', subtype: 'dining-table', shape: 'round', size: [1.58, 1.58], n: 6 },
    { typeId: 'wc', kind: 'sanitary', subtype: 'wc', size: [0.7, 0.4], n: 4 },
    { typeId: 'basin', kind: 'sanitary', subtype: 'basin', size: [0.5, 0.4], n: 7 },
    { typeId: 'bath', kind: 'sanitary', subtype: 'bathtub', size: [1.7, 0.75], n: 2 },
  ]));
  const boq = synthesizeStandaloneBoqFromTakeoff(t);
  const byModel = (m: string) => boq.filter((r) => r.model === m);

  it('counts bathtubs as bathtubs, not wash basins', () => {
    expect(t.sanitaryCounts).toMatchObject({ wc: 4, basin: 7, bathtub: 2, shower: 0, urinal: 0 });
    expect(boq.find((r) => r.code === 'MEP-SAN-03')?.qty).toBe(7);
    expect(boq.find((r) => r.code === 'MEP-SAN-05')?.qty).toBe(2);
    expect(boq.some((r) => r.code === 'MEP-SAN-04')).toBe(false);
  });

  it('puts pieces of one kind within 10% in size on one line', () => {
    const arm = byModel('Lounge Armchair');
    expect(arm.map((r) => r.qty).sort((a, b) => b - a)).toEqual([27, 5]);
    expect(arm.find((r) => r.qty === 27)?.description).toBe('Lounge Armchair, ~880–910 × 810–850 mm');
    expect(arm.find((r) => r.qty === 27)?.tagKeys?.sort()).toEqual(['type:arm_a', 'type:arm_b']);
  });

  it('prices a display as AV and a slat or wide screen as joinery', () => {
    expect(displayInches(1.46)).toBe(65);
    const tv = boq.find((r) => r.code === 'MEP-AV-01');
    expect(tv).toMatchObject({ division: 'fitout', qty: 7, model: 'Wall-Mounted Display, 65"' });
    expect(boq.find((r) => r.model === 'Decorative Slat Screen')).toMatchObject({ division: 'joinery', qty: 2 });
    expect(boq.find((r) => r.model === 'Feature Screen')).toMatchObject({ division: 'joinery', qty: 1 });
    expect(tv?.finishes.some((f) => /upholster/i.test(f.role))).toBe(false);
  });

  it('never makes a bed joinery; a 3 m credenza is a built-in run', () => {
    expect(isJoineryPiece('bed', 'single-bed', 'curved', 2.04)).toBe(false);
    expect(byModel('Single Bed')[0]?.division).toBe('furniture');
    expect(byModel('Built-in Credenza')[0]?.division).toBe('joinery');
  });

  it('names round tables and sizes them by diameter', () => {
    expect(byModel('Round Dining Table')[0]?.description).toBe('Round Dining Table, Ø 1580 mm');
  });

  it('numbers lines 1.01 … within each division, displays after the sanitary fittings', () => {
    const refs = boq.map((r) => r.sn);
    expect(refs[0]).toBe('1.01');
    expect(new Set(refs).size).toBe(refs.length);
    for (const r of boq) expect(r.sn.startsWith(`${{ furniture: 1, joinery: 2, fitout: 3 }[r.division]}.`)).toBe(true);
    const fit = boq.filter((r) => r.division === 'fitout').map((r) => r.code);
    expect(fit.indexOf('MEP-AV-01')).toBeGreaterThan(fit.indexOf('MEP-SAN-05'));
    expect(boq.every((r) => !/Extracted from 3D plan/.test(r.description))).toBe(true);
  });
});

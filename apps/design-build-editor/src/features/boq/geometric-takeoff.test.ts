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

  it('excludes exterior courtyards/notches and deducts solid wall footprints on enclosed concave H-shaped plans', () => {
    // H-shaped building inside a 26 x 14 m (364 m2) bounding slab with top & bottom open courtyards
    const segs: [number, number, number, number][] = [
      // Left wing (0..10 x 0..14)
      [0, 0, 10, 0], [0, 0, 0, 14], [0, 14, 10, 14], [10, 0, 10, 4], [10, 10, 10, 14],
      // Right wing (16..26 x 0..14)
      [16, 0, 26, 0], [26, 0, 26, 14], [16, 14, 26, 14], [16, 0, 16, 4], [16, 10, 16, 14],
      // Central bridge (10..16 x 4..10) leaving 6x4=24 m2 top & 6x4=24 m2 bottom exterior courtyards
      [10, 4, 16, 4], [10, 10, 16, 10],
      // Two wing-corridor dividing walls + two internal room partitions (5 distinct rooms!)
      [10, 4, 10, 10], [16, 4, 16, 10],
      [0, 7, 10, 7], [16, 7, 26, 7],
    ];
    const nodes: Record<string, unknown> = {
      slab_roi: { id: 'slab_roi', type: 'slab', polygon: [[0, 0], [26, 0], [26, 14], [0, 14]] },
    };
    segs.forEach(([ax, az, bx, bz], i) => {
      nodes[`w_${i}`] = { id: `w_${i}`, type: 'wall', start: [ax, az], end: [bx, bz], thickness: 0.2, height: 3.0 };
    });
    const t = computeSceneGeometricTakeoff(nodes);
    // Gross H-shape is 364 - 48 = 316 m2; minus ~24 m2 solid wall footprints => ~286-296 m2 net internal
    expect(t.measurementMethod).toBe('enclosed-rooms');
    expect(t.slabBoxAreaM2).toBe(364);
    expect(t.netFloorAreaM2).toBeGreaterThan(280);
    expect(t.netFloorAreaM2).toBeLessThan(302);
    expect(t.wallFootprintAreaM2).toBeGreaterThan(18);
    expect(t.roomCount).toBe(5);
    // Skirting & paint: 92 lm perimeter (1x) + 32 lm internal (2x) = 156 lm
    expect(t.skirtingLengthLm).toBeGreaterThan(145);
    expect(t.skirtingLengthLm).toBeLessThan(165);
  });

  it('seals realistic PDF extraction corner gaps & open corridor portals without enclosing exterior H-notches', () => {
    const nodes: Record<string, unknown> = {
      // Raw 26.35 x 14.16 m bounding rectangle slab (~373.0 m², matching MuPDF ROI slab)
      slab_roi: { id: 'slab_roi', type: 'slab', polygon: [[0, 0], [26.35, 0], [26.35, 14.16], [0, 14.16]] },
    };
    const addW = (id: string, x1: number, z1: number, x2: number, z2: number, th = 0.25) => {
      nodes[id] = { id, type: 'wall', start: [x1, z1], end: [x2, z2], height: 3.0, thickness: th };
    };
    // Exact replica of real 26.35 x 14.16 m twin-wing H-shaped dormitory:
    // Left wing (0..12.02) & Right wing (14.33..26.35) separated by 2.31 m open bottom notch
    // Top walls
    addW('w_tl', 0, 0, 12.02, 0);
    addW('w_tr', 14.33, 0, 26.35, 0);
    // Outer vertical walls
    addW('w_l', 0, 0, 0, 14.16);
    addW('w_r', 26.35, 0, 26.35, 14.16);
    // Bottom wing walls (leaving 2.31 m open exterior H-notch between x=12.02 and x=14.33!)
    addW('w_bl', 0, 14.16, 12.02, 14.16);
    addW('w_br', 14.33, 14.16, 26.35, 14.16);
    // Inner shaft vertical walls with 0.55 m corner gap at top (starts at z=0.55 instead of z=0)
    // and 1.70 m open un-doored corridor portal between z=8.10 and z=9.80
    addW('w_ml_top', 12.02, 0.55, 12.02, 8.10);
    addW('w_ml_bot', 12.02, 9.80, 12.02, 14.16);
    addW('w_mr_top', 14.33, 0.55, 14.33, 8.10);
    addW('w_mr_bot', 14.33, 9.80, 14.33, 14.16);
    // Central upper utility bridge
    addW('w_shaft_top', 12.02, 1.0, 14.33, 1.0);
    // Upper dorm horizontal partitions stopping 0.47 m short of the vertical shaft wall!
    addW('w_ud_l', 0, 3.85, 11.55, 3.85, 0.20);
    addW('w_ud_r', 14.80, 3.85, 26.35, 3.85, 0.20);
    // Lower dorm horizontal partitions
    addW('w_bd_l', 0, 9.80, 12.02, 9.80, 0.20);
    addW('w_bd_r', 14.33, 9.80, 26.35, 9.80, 0.20);
    // Middle living room partitions
    addW('w_liv_l_b', 6.5, 8.10, 12.02, 8.10, 0.18);
    addW('w_liv_l_v', 6.5, 3.85, 6.5, 8.10, 0.18);
    addW('w_liv_r_b', 14.33, 8.10, 19.85, 8.10, 0.18);
    addW('w_liv_r_v', 19.85, 3.85, 19.85, 8.10, 0.18);
    // Partial privacy stub dividers (2.0 m deep, 1.85 m walkway gap -> must NOT be falsely bridged!)
    for (let k = 1; k <= 5; k++) {
      addW(`div_tl_${k}`, k * 2.0, 0, k * 2.0, 2.0, 0.15);
      addW(`div_bl_${k}`, k * 2.0, 12.16, k * 2.0, 14.16, 0.15);
      addW(`div_tr_${k}`, 14.33 + k * 2.0, 0, 14.33 + k * 2.0, 2.0, 0.15);
      addW(`div_br_${k}`, 14.33 + k * 2.0, 12.16, 14.33 + k * 2.0, 14.16, 0.15);
    }

    const t = computeSceneGeometricTakeoff(nodes);
    expect(t.measurementMethod).toBe('enclosed-rooms');
    // All 4 dorms + 2 living rooms + 2 corridors should be enclosed (~295-315 m² net, NOT 373 m² raw bbox
    // and NOT ~150 m² from leaking through 0.55 m corner gaps or 1.70 m corridor portals!)
    expect(t.netFloorAreaM2).toBeGreaterThan(280);
    expect(t.netFloorAreaM2).toBeLessThan(325);
    // Gross enclosed excludes the 2.31 m wide open bottom exterior notch (~24 m²)
    expect(t.grossEnclosedAreaM2).toBeLessThan(355);
    expect(t.wallFootprintAreaM2).toBeGreaterThan(25);
  });

  it('never classifies a large open lounge with 1 stray sanitary fixture as a wet WC room', () => {
    const nodes: Record<string, unknown> = {
      slab: { id: 'slab', type: 'slab', polygon: [[0, 0], [20, 0], [20, 10], [0, 10]] },
      w1: { id: 'w1', type: 'wall', start: [0, 0], end: [20, 0], height: 3, thickness: 0.25 },
      w2: { id: 'w2', type: 'wall', start: [20, 0], end: [20, 10], height: 3, thickness: 0.25 },
      w3: { id: 'w3', type: 'wall', start: [20, 10], end: [0, 10], height: 3, thickness: 0.25 },
      w4: { id: 'w4', type: 'wall', start: [0, 10], end: [0, 0], height: 3, thickness: 0.25 },
      stray_wc: { id: 'stray_wc', type: 'item', position: [1, 0, 1], metadata: { kind: 'sanitary', subtype: 'wc' } },
      sofa1: { id: 'sofa1', type: 'item', position: [6, 0, 5], metadata: { kind: 'sofa', subtype: 'sofa' } },
      sofa2: { id: 'sofa2', type: 'item', position: [10, 0, 5], metadata: { kind: 'sofa', subtype: 'sofa' } },
      chair1: { id: 'chair1', type: 'item', position: [14, 0, 5], metadata: { kind: 'seat', subtype: 'armchair' } },
      chair2: { id: 'chair2', type: 'item', position: [15, 0, 6], metadata: { kind: 'seat', subtype: 'armchair' } },
    };
    const t = computeSceneGeometricTakeoff(nodes);
    expect(t.measurementMethod).toBe('enclosed-rooms');
    expect(t.wetFloorAreaM2).toBe(0);
    expect(t.dryFloorAreaM2).toBeGreaterThan(180);
  });

  it('subtracts slab holes, counts expanded/multi-slab areas, and adds custom built booth plinth flooring across the session', () => {
    const nodes: Record<string, unknown> = {
      // Main slab 20x15 m = 300 m² with a 4x5 m = 20 m² stairwell hole -> 280 m² net slab
      slab_main: {
        id: 'slab_main',
        type: 'slab',
        polygon: [[0, 0], [20, 0], [20, 15], [0, 15]],
        holes: [[[1, 1], [5, 1], [5, 6], [1, 6]]],
      },
      // Additional separate outdoor/expo terrace slab (6x5 m = 30 m²)
      slab_terrace: {
        id: 'slab_terrace',
        type: 'slab',
        polygon: [[22, 0], [28, 0], [28, 5], [22, 5]],
      },
      // Enclosed office room (10x10 m = 100 m² gross inside the larger 280 m² main slab)
      w1: { id: 'w1', type: 'wall', start: [0, 0], end: [10, 0], height: 3, thickness: 0.2 },
      w2: { id: 'w2', type: 'wall', start: [10, 0], end: [10, 10], height: 3, thickness: 0.2 },
      w3: { id: 'w3', type: 'wall', start: [10, 10], end: [0, 10], height: 3, thickness: 0.2 },
      w4: { id: 'w4', type: 'wall', start: [0, 10], end: [0, 0], height: 3, thickness: 0.2 },
      // Custom AI-sculpted Free-Sculta Exhibition Booth built in the session (6.6 x 5.4 m = 35.64 m² plinth!)
      booth_1: {
        id: 'booth_1',
        type: 'item',
        name: 'MODON Organic Pavilion',
        position: [15, 0, 10],
        metadata: {
          source: 'sculta-parametric',
          kind: 'booth',
          subtype: 'free-sculta-booth',
          boothGroupId: 'booth_abc',
          scultaAssembly: {
            engineVersion: 'sculta-0.4.6',
            sourceScript: 'floor_slab = box(6600, 5400, 120)',
            params: {},
            paramSchema: [],
            manifest: {
              assemblyId: 'booth_1',
              name: 'MODON Organic Pavilion',
              overallMm: [6600, 5400, 4200],
              clashCount: 0,
              verified: true,
              parts: [
                {
                  partTag: 'P01',
                  name: 'floor_slab',
                  materialCode: 'TRAVERTINE_STONE',
                  qty: 1,
                  cutMm: [6600, 5400, 120],
                  bboxMinMm: [-3300, -2700, 0],
                  bboxMaxMm: [3300, 2700, 120],
                  cncOps: [],
                },
                {
                  partTag: 'P02',
                  name: 'left_pier',
                  materialCode: 'VENETIAN_PLASTER',
                  qty: 1,
                  cutMm: [1200, 3200, 4000],
                  bboxMinMm: [-3100, -1600, 120],
                  bboxMaxMm: [-1900, 1600, 4120],
                  cncOps: [],
                },
              ],
            },
          },
        },
      },
    };

    const t = computeSceneGeometricTakeoff(nodes);
    // Total raw slab area = (300 - 20) + 30 = 310 m² (NOT truncated to only the 100 m² enclosed room!)
    expect(t.slabBoxAreaM2).toBeCloseTo(310, 1);
    expect(t.netFloorAreaM2).toBeGreaterThan(290);
    // Custom booth plinth flooring captured separately & accurately: 6.6 * 5.4 = 35.64 m²
    expect(t.boothFloorAreaM2).toBeCloseTo(35.64, 2);
    expect(t.customBoothBoq?.length).toBe(1);
    expect(t.customBoothBoq?.[0]?.description).toContain('MODON Organic Pavilion');

    const boq = synthesizeStandaloneBoqFromTakeoff(t);
    const mainFloor = boq.find((r) => r.code === 'FL-POR-01');
    const boothFloor = boq.find((r) => r.code === 'FL-BTH-01');
    const boothFab = boq.find((r) => r.code.startsWith('FAB-BTH'));
    expect(mainFloor).toBeDefined();
    expect(mainFloor!.qty).toBeGreaterThan(290);
    expect(boothFloor).toBeDefined();
    expect(boothFloor!.qty).toBeCloseTo(35.64, 1);
    expect(boothFab).toBeDefined();
    expect(boothFab!.division).toBe('joinery');
  });

  it('uses custom booth plinth flooring cleanly when building a standalone booth with no host Pascal slab', () => {
    const nodes: Record<string, unknown> = {
      booth_only: {
        id: 'booth_only',
        type: 'item',
        name: 'FTS Exhibition Booth',
        position: [0, 0, 0],
        metadata: {
          source: 'sculta-parametric',
          kind: 'booth',
          subtype: 'free-sculta-booth',
          scultaAssembly: {
            engineVersion: 'sculta-0.4.6',
            sourceScript: 'plinth = box(6000, 5000, 100)',
            params: {},
            paramSchema: [],
            manifest: {
              assemblyId: 'booth_only',
              name: 'FTS Exhibition Booth',
              overallMm: [6000, 5000, 4000],
              clashCount: 0,
              verified: true,
              parts: [
                {
                  partTag: 'P01',
                  name: 'plinth',
                  materialCode: 'CARPET_TILE',
                  qty: 1,
                  cutMm: [6000, 5000, 100],
                  bboxMinMm: [-3000, -2500, 0],
                  bboxMaxMm: [3000, 2500, 100],
                  cncOps: [],
                },
              ],
            },
          },
        },
      },
    };
    const t = computeSceneGeometricTakeoff(nodes);
    expect(t.boothFloorAreaM2).toBeCloseTo(30, 1);
    expect(t.netFloorAreaM2).toBeCloseTo(30, 1);
    const boq = synthesizeStandaloneBoqFromTakeoff(t);
    expect(boq.find((r) => r.code === 'FL-BTH-01')?.qty).toBeCloseTo(30, 1);
    // Avoid double-counting the same 30 m² as FL-POR-01 when there is no separate building slab!
    expect(boq.find((r) => r.code === 'FL-POR-01')).toBeUndefined();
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

  it('keeps measured corner desks separate from straight desk types of similar size', () => {
    const view = computeSceneGeometricTakeoff(items([
      { typeId: 'office-l', kind: 'desk', subtype: 'desk', shape: 'l-shape', size: [1.8, 1.63], n: 6 },
      { typeId: 'straight', kind: 'desk', subtype: 'desk', shape: 'rect', size: [1.8, 1.6], n: 2 },
    ]));
    const rows = synthesizeStandaloneBoqFromTakeoff(view);
    expect(rows.find(r => r.model === 'L-Shaped Office Desk')).toMatchObject({ qty: 6, tagKeys: ['type:office-l'] });
    expect(rows.find(r => r.model === 'Office Desk')).toMatchObject({ qty: 2, tagKeys: ['type:straight'] });
  });

  it('sizes an armchair with a curved back by width and depth', () => {
    const view = computeSceneGeometricTakeoff(items([
      { typeId: 'curved', kind: 'seat', subtype: 'armchair', shape: 'round', size: [0.72, 0.70], n: 8 },
    ]));
    const line = synthesizeStandaloneBoqFromTakeoff(view).find(r => r.model === 'Lounge Armchair');
    expect(line?.description).toMatch(/720.*700 mm/);
  });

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

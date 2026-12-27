import { describe, expect, it } from 'vitest';
import {
  buildWallElevationWithOpenings,
  compileStagedClayToSculta,
  runStagedClayCadPipeline,
  type StagedClayCad,
} from './staged-clay-booth';

const BASE_CLAY: StagedClayCad = {
  archetype: 'manhattan',
  dominantAngleDeg: 0,
  orthoFraction: 0.92,
  overallMm: { W: 6000, D: 4000, H: 3600 },
  stages: {
    slab: {
      polygonMm: [
        [-3000, -2000],
        [3000, -2000],
        [3000, 2000],
        [-3000, 2000],
      ],
      heightMm: 90,
    },
    walls: [
      {
        id: 'wall_back',
        role: 'wall',
        geometry: 'box',
        boxMm: [-3000, 1780, 3000, 2000],
        zBottomMm: 90,
        zTopMm: 3200,
      },
      {
        id: 'wall_left',
        role: 'wall',
        geometry: 'box',
        boxMm: [-3000, -1800, -2780, 1778],
        zBottomMm: 90,
        zTopMm: 3200,
      },
    ],
    openings: [
      {
        wallId: 'wall_back',
        kind: 'door',
        u0Mm: 600,
        u1Mm: 1600,
        zBotMm: 0,
        zTopMm: 2200,
        archRiseMm: 0,
      },
      {
        wallId: 'wall_back',
        kind: 'window',
        u0Mm: 2800,
        u1Mm: 4200,
        zBotMm: 950,
        zTopMm: 2250,
        archRiseMm: 0,
      },
      {
        wallId: 'wall_left',
        kind: 'arch',
        u0Mm: 900,
        u1Mm: 2300,
        zBotMm: 0,
        zTopMm: 2450,
        archRiseMm: 420,
      },
    ],
    overhead: [
      {
        id: 'canopy_1',
        role: 'canopy',
        geometry: 'box',
        boxMm: [-3000, 1450, 3000, 2000],
        zBottomMm: 3200,
        zTopMm: 3600,
      },
    ],
    items: [
      {
        id: 'counter_1',
        role: 'counter',
        geometry: 'polygon',
        polygonMm: [
          [-2200, -1400],
          [-600, -1400],
          [-600, -900],
          [-1650, -900],
          [-1650, -200],
          [-2200, -200],
        ],
        zBottomMm: 90,
        zTopMm: 1050,
      },
      {
        id: 'tv_1',
        role: 'tv_enclosure',
        geometry: 'box',
        boxMm: [600, -900, 1800, -680],
        zBottomMm: 1100,
        zTopMm: 2100,
      },
    ],
    furniture: [
      {
        id: 'furn_1',
        slug: 'meeting-table-round',
        xMm: 1200,
        yMm: 400,
        zMm: 90,
        yawDeg: 0,
        scale: 0.9,
      },
    ],
  },
};

describe('staged-clay-booth', () => {
  it('notches floor doors into CCW outer polygon and puts interior windows in holes=[]', () => {
    const built = buildWallElevationWithOpenings([-3000, 1780, 3000, 2000], 90, 3200, [
      BASE_CLAY.stages.openings[0]!,
      BASE_CLAY.stages.openings[1]!,
    ]);
    expect(built.usedOpenings).toBe(2);
    expect(built.outerUZ.length).toBe(8); // notched outer loop for door
    expect(built.holesUZ.length).toBe(1); // window strictly inside holes=[]
    expect(built.expr).toContain('holes=[');
    expect(built.expr).toContain('rot(90, 0, 0)');
  });

  it('builds smooth 7-point arch notch for floor-touching archways', () => {
    const built = buildWallElevationWithOpenings([-3000, -1800, -2780, 1778], 90, 3200, [
      BASE_CLAY.stages.openings[2]!,
    ]);
    expect(built.usedOpenings).toBe(1);
    expect(built.holesUZ.length).toBe(0);
    // 4 base corners + 2 jamb bottoms + 2 shoulders + 5 interior arc points = 13 vertices
    expect(built.outerUZ.length).toBe(13);
    expect(built.expr).toContain('rot(90, 0, 90)');
  });

  it('compiles polygon L-shaped counters cleanly in pure architectural clay', () => {
    const compiled = compileStagedClayToSculta(BASE_CLAY, { title: 'Test L-Counter' });
    expect(compiled.script).toContain('engine=staged-clay-cad');
    expect(compiled.script).toContain('counter_1_body');
    expect(compiled.script).toContain('counter_1_top');
    expect(compiled.script).toContain('(-1650, -900)');
    expect(compiled.openingsApplied).toBe(3);
  });

  it('executes all 5 stages sequentially in order and reverts only offending opening walls', async () => {
    const seenStages: string[] = [];
    const res = await runStagedClayCadPipeline(
      BASE_CLAY,
      async (script) => {
        seenStages.push(
          script.includes('counter_1_body')
            ? 'items'
            : script.includes('canopy_1')
              ? 'overhead'
              : script.includes('openings=')
                ? 'openings'
                : script.includes('wall_back')
                  ? 'walls'
                  : 'slab',
        );
        // Reject only wall_left's arch opening; accept wall_back's door + window
        if (script.includes('wall_left =') && script.includes('openings=1')) {
          return { ok: false, clashCount: 0, contacts: [], error: 'bad arch' };
        }
        return { ok: true, clashCount: 0, verified: true, contacts: [] };
      },
      { title: 'Revert Test' },
    );

    expect(res.stageLog.map((s) => s.stage)).toEqual([
      'slab',
      'walls',
      'openings',
      'overhead',
      'items',
    ]);
    expect(seenStages[0]).toBe('slab');
    expect(res.verified).toBe(true);
    expect(res.clashCount).toBe(0);
    expect(res.script).toContain('openings=2'); // wall_back kept
    expect(res.notes.some((n) => n.includes('Reverted wall_left'))).toBe(true);
  });

  it('drops colliding secondary items during Stage 5 repair', async () => {
    const res = await runStagedClayCadPipeline(
      BASE_CLAY,
      async (script) => {
        if (script.includes('tv_1_frame') || script.includes('tv_1 =')) {
          return {
            ok: true,
            clashCount: 1,
            verified: false,
            contacts: [{ a: 'tv_1_frame', b: 'wall_back', kind: 'Intersecting' }],
          };
        }
        return { ok: true, clashCount: 0, verified: true, contacts: [] };
      },
      { title: 'Clash Drop Test' },
    );

    expect(res.clashCount).toBe(0);
    expect(res.verified).toBe(true);
    expect(res.script).not.toContain('tv_1_frame');
    expect(res.script).toContain('counter_1_body');
  });

  it('preserves mid-height partition heights inside tall ring booths', () => {
    const ringBooth: StagedClayCad = {
      archetype: 'organic',
      dominantAngleDeg: 0,
      orthoFraction: 0.4,
      overallMm: { W: 7000, D: 7000, H: 6200 },
      stages: {
        slab: {
          polygonMm: [
            [-3500, -3500],
            [3500, -3500],
            [3500, 3500],
            [-3500, 3500],
          ],
          heightMm: 90,
        },
        walls: [
          {
            id: 'core_1',
            role: 'wall',
            geometry: 'box',
            boxMm: [-800, -600, 800, 600],
            zBottomMm: 90,
            zTopMm: 2700,
          },
        ],
        openings: [],
        overhead: [
          {
            id: 'ring_1',
            role: 'ring',
            geometry: 'ring',
            cxMm: 0,
            cyMm: 0,
            outerRadiusMm: 2400,
            thicknessMm: 180,
            zBottomMm: 5200,
            zTopMm: 5900,
          },
        ],
        items: [],
        furniture: [],
      },
    };
    const compiled = compileStagedClayToSculta(ringBooth, { title: 'Ring Core Test' });
    expect(compiled.script).toContain('core_1 = extrude2d([(-800, -600), (800, -600), (800, 600), (-800, 600)], 90, 2700)');
    expect(compiled.script).not.toContain(', 90, 5200)');
  });

  it('clamps stepped-canopy walls cleanly beneath overlapping canopy beams', () => {
    const stepped: StagedClayCad = {
      archetype: 'manhattan',
      dominantAngleDeg: 0,
      orthoFraction: 0.9,
      overallMm: { W: 6000, D: 5000, H: 5200 },
      stages: {
        slab: {
          polygonMm: [
            [-3000, -2500],
            [3000, -2500],
            [3000, 2500],
            [-3000, 2500],
          ],
          heightMm: 90,
        },
        walls: [
          {
            id: 'wall_low',
            role: 'wall',
            geometry: 'box',
            boxMm: [-2800, -1000, -2580, 1800],
            zBottomMm: 90,
            zTopMm: 4600,
          },
        ],
        openings: [],
        overhead: [
          {
            id: 'canopy_hi',
            role: 'canopy',
            geometry: 'box',
            boxMm: [0, 1000, 2800, 2200],
            zBottomMm: 4600,
            zTopMm: 5200,
          },
          {
            id: 'canopy_lo',
            role: 'canopy',
            geometry: 'box',
            boxMm: [-2900, -1200, -2400, 2000],
            zBottomMm: 3600,
            zTopMm: 4100,
          },
        ],
        items: [],
        furniture: [],
      },
    };
    const compiled = compileStagedClayToSculta(stepped, { title: 'Stepped Beam Clamp' });
    expect(compiled.script).toContain('wall_low = extrude2d([(-2800, -1000), (-2580, -1000), (-2580, 1800), (-2800, 1800)], 90, 3600)');
  });

  it('compiles organic polygon planters cleanly in Stage 5', () => {
    const withPlanter: StagedClayCad = {
      ...BASE_CLAY,
      stages: {
        ...BASE_CLAY.stages,
        items: [
          {
            id: 'planter_1',
            role: 'planter',
            geometry: 'polygon',
            polygonMm: [
              [0, -400],
              [400, -200],
              [300, 300],
              [-300, 300],
              [-400, -200],
            ],
            zBottomMm: 90,
            zTopMm: 520,
          },
        ],
      },
    };
    const compiled = compileStagedClayToSculta(withPlanter, { title: 'Polygon Planter Test' });
    expect(compiled.script).toContain('planter_1 = extrude2d(');
    expect(compiled.script).toContain('90, 520)');
  });
});

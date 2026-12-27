import { describe, expect, it, vi } from 'vitest';
import {
  CleanCadAssemblySchema,
  compileCleanCadAssemblyToSculta,
  verifyAndRepairCleanCadAssembly,
} from './clean-cad-booth';

const ARCHELO_FIXTURE = {
  archetype: 'manhattan' as const,
  dominantAngleDeg: 89,
  orthoFraction: 0.71,
  overallMm: { W: 6800, D: 5900, H: 3870 },
  floor: {
    polygonMm: [[-3400, -2950], [3400, -2950], [3400, 2950], [-3400, 2950]] as [number, number][],
    heightMm: 90,
    topColorRgb: [0.78, 0.71, 0.60] as [number, number, number],
    skirtColorRgb: [0.92, 0.91, 0.89] as [number, number, number],
  },
  parts: [
    {
      id: 'canopy_1',
      role: 'canopy' as const,
      geometry: 'box' as const,
      boxMm: [-3200, 1800, 3200, 2800] as [number, number, number, number],
      zBottomMm: 3350,
      zTopMm: 3870,
      colorRgb: [0.18, 0.19, 0.21] as [number, number, number],
    },
    {
      id: 'canopy_2',
      role: 'canopy' as const,
      geometry: 'box' as const,
      boxMm: [2200, -1800, 3200, 2800] as [number, number, number, number],
      zBottomMm: 3350,
      zTopMm: 3870,
      colorRgb: [0.18, 0.19, 0.21] as [number, number, number],
    },
    {
      id: 'wall_1',
      role: 'wall' as const,
      geometry: 'box' as const,
      boxMm: [-3200, 2600, 3200, 2800] as [number, number, number, number],
      zBottomMm: 90,
      zTopMm: 3350,
      colorRgb: [0.92, 0.91, 0.89] as [number, number, number],
    },
    {
      id: 'slat_screen_1',
      role: 'slat_screen' as const,
      geometry: 'slat_array' as const,
      boxMm: [-3200, 400, -2960, 2500] as [number, number, number, number],
      zBottomMm: 90,
      zTopMm: 3350,
      colorRgb: [0.72, 0.58, 0.42] as [number, number, number],
      slatCount: 10,
      slatAxis: 'y' as const,
    },
    {
      id: 'col_1',
      role: 'column' as const,
      geometry: 'box' as const,
      boxMm: [1400, -1600, 1580, -1420] as [number, number, number, number],
      zBottomMm: 90,
      zTopMm: 3350,
      colorRgb: [0.16, 0.17, 0.19] as [number, number, number],
    },
    {
      id: 'tv_enclosure_1',
      role: 'tv_enclosure' as const,
      geometry: 'box' as const,
      boxMm: [600, -1800, 2000, -1620] as [number, number, number, number],
      zBottomMm: 1100,
      zTopMm: 2200,
      colorRgb: [0.74, 0.64, 0.50] as [number, number, number],
      accentColorRgb: [0.09, 0.16, 0.28] as [number, number, number],
    },
    {
      id: 'counter_1',
      role: 'counter' as const,
      geometry: 'box' as const,
      boxMm: [-2800, -1800, -1600, -1000] as [number, number, number, number],
      zBottomMm: 90,
      zTopMm: 1100,
      colorRgb: [0.20, 0.21, 0.23] as [number, number, number],
    },
    {
      id: 'kiosk_1',
      role: 'kiosk' as const,
      geometry: 'box' as const,
      boxMm: [-600, -1900, -100, -1400] as [number, number, number, number],
      zBottomMm: 90,
      zTopMm: 1220,
      colorRgb: [0.92, 0.92, 0.92] as [number, number, number],
    },
    {
      id: 'planter_1',
      role: 'planter' as const,
      geometry: 'box' as const,
      boxMm: [1800, 1900, 3100, 2500] as [number, number, number, number],
      zBottomMm: 90,
      zTopMm: 520,
      colorRgb: [0.91, 0.91, 0.90] as [number, number, number],
    },
  ],
  furniture: [
    { id: 'furn_1', slug: 'meeting-table-round', xMm: 900, yMm: 800, zMm: 90, yawDeg: 0, scale: 0.85 },
    { id: 'furn_2', slug: 'hotel-dining-chair-shell', xMm: 4500, yMm: 800, zMm: 90, yawDeg: 180, scale: 1 },
  ],
  decals: [],
};

describe('clean-cad-booth', () => {
  it('validates Manhattan & organic assemblies and compiles editable Sculta-Pipe parts', () => {
    expect(CleanCadAssemblySchema.safeParse(ARCHELO_FIXTURE).success).toBe(true);
    const out = compileCleanCadAssemblyToSculta(ARCHELO_FIXTURE, { title: 'Archelo Booth' });
    expect(out.script).toContain('units("mm")');
    expect(out.script).toContain('floor_plinth =');
    expect(out.script).toContain('canopy_1 =');
    expect(out.script).toContain('canopy_2 =');
    expect(out.script).toContain('slat_screen_1_1 =');
    expect(out.script).toContain('tv_enclosure_1_frame =');
    expect(out.script).toContain('counter_1_body =');
    expect(out.script).toContain('kiosk_1_ped =');
    expect(out.script).toContain('planter_1 =');
    // Furniture X clamped cleanly inside floor bounds
    expect(out.furniture[1]!.xMm).toBeLessThanOrEqual(3160);

    const organic = CleanCadAssemblySchema.parse({
      archetype: 'organic',
      overallMm: { W: 7000, D: 7000, H: 4800 },
      floor: {
        polygonMm: [[-3000, -3000], [3000, -3000], [3000, 3000], [-3000, 3000]],
        heightMm: 90,
        topColorRgb: [0.8, 0.75, 0.68],
        skirtColorRgb: [0.2, 0.2, 0.22],
      },
      parts: [
        {
          id: 'ring_1',
          role: 'ring',
          geometry: 'ring',
          cxMm: 0,
          cyMm: 0,
          outerRadiusMm: 2200,
          thicknessMm: 140,
          zBottomMm: 3600,
          zTopMm: 4200,
          colorRgb: [0.15, 0.16, 0.18],
        },
      ],
      furniture: [],
    });
    const outOrg = compileCleanCadAssemblyToSculta(organic);
    expect(outOrg.script).toContain('pipe(2200, 2060, 600)');
  });

  it('drops lower-priority colliding part during repair loop until clash-free', async () => {
    const verify = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        clashCount: 1,
        contacts: [{ a: 'kiosk_1_ped', b: 'counter_1_body', kind: 'Intersecting' }],
      })
      .mockResolvedValueOnce({ ok: true, clashCount: 0, verified: true, contacts: [] });
    const res = await verifyAndRepairCleanCadAssembly(ARCHELO_FIXTURE, verify, { maxPasses: 2 });
    expect(res.clashCount).toBe(0);
    expect(res.verified).toBe(true);
    expect(res.repairsApplied).toBe(1);
    expect(res.compiled.script).not.toContain('kiosk_1_ped =');
    expect(res.compiled.script).toContain('counter_1_body =');
  });

  it('compiles wave canopy + sweeping ribs, stepped canopies, and decals cleanly', () => {
    const waveBooth = CleanCadAssemblySchema.parse({
      archetype: 'manhattan',
      orthoFraction: 0.8,
      overallMm: { W: 8000, D: 6000, H: 4600 },
      floor: {
        polygonMm: [[-4000, -3000], [4000, -3000], [4000, 3000], [-4000, 3000]],
        heightMm: 90,
        topColorRgb: [0.85, 0.84, 0.82],
        skirtColorRgb: [0.2, 0.2, 0.22],
      },
      parts: [
        {
          id: 'wave_canopy_1',
          role: 'wave_canopy',
          geometry: 'wave_sheet',
          grid3d: [
            [[-3500, -2500, 3600], [0, -2500, 4200], [3500, -2500, 3800]],
            [[-3500, 0, 3500], [0, 0, 4100], [3500, 0, 3700]],
            [[-3500, 2500, 3700], [0, 2500, 4300], [3500, 2500, 3900]],
          ],
          thicknessMm: 92,
          zBottomMm: 3450,
          zTopMm: 4350,
          colorRgb: [0.9, 0.89, 0.86],
        },
        {
          id: 'swept_rib_1',
          role: 'swept_rib',
          geometry: 'rib_profile',
          xMm: -1800,
          thicknessMm: 64,
          profileYZ: [[-2000, 0], [2000, 0], [2000, 3100], [-2000, 2700]],
          zBottomMm: 90,
          zTopMm: 3190,
          colorRgb: [0.72, 0.58, 0.42],
        },
      ],
      furniture: [],
      decals: [
        {
          targetPartId: 'wave_canopy_1',
          faceNormalSculta: [0, -1, 0],
          jpegBase64: 'A'.repeat(64),
          widthPx: 512,
          heightPx: 160,
        },
      ],
    });
    const out = compileCleanCadAssemblyToSculta(waveBooth);
    expect(out.script).toContain('sheet(');
    expect(out.script).toContain('swept_rib_1 =');
    expect(out.decals).toHaveLength(1);
  });
});

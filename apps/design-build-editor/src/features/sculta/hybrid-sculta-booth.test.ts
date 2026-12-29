import { describe, expect, it, vi } from 'vitest';
import {
  buildHybridScultaScript,
  HybridScultaCadSchema,
  runHybridScultaBoothPipeline,
  type HybridScultaCad,
} from './hybrid-sculta-booth';
import type { ScultaCompiledAssemblyResult } from './sculta-templates';

const baseCad: HybridScultaCad = {
  overallMm: { W: 6400, D: 5200, H: 4100 },
  slab: {
    polygonMm: [
      [-3200, -2600],
      [3200, -2600],
      [3200, 2600],
      [-3200, 2600],
    ],
    heightMm: 90,
  },
  parts: [
    {
      id: 'pavilion_shell_1',
      role: 'pavilion_shell',
      group: 'booth/structure',
      kind: 'sculpted_mesh',
      assetName: 'pavilion_shell_1.glb',
      floorSeated: true,
      voxelSizeMm: 48,
      decimateRatio: 0.18,
      bboxMm: [-3100, -2500, 0, 3100, 2500, 4100],
      zBottomMm: 0,
      zTopMm: 4100,
      planarity: 0.42,
      fillRatio: 0.55,
      faceCount: 18500,
    },
    {
      id: 'overhead_canopy_2',
      role: 'overhead_canopy',
      group: 'booth/overhead',
      kind: 'sculpted_mesh',
      assetName: 'overhead_canopy_2.glb',
      floorSeated: false,
      voxelSizeMm: 32,
      decimateRatio: 0.22,
      bboxMm: [-1800, -1400, 2800, 1800, 1400, 3500],
      zBottomMm: 2800,
      zTopMm: 3500,
      planarity: 0.35,
      fillRatio: 0.48,
      faceCount: 6200,
    },
    {
      id: 'counter_3',
      role: 'counter',
      group: 'booth/joinery',
      kind: 'planar_box',
      floorSeated: true,
      boxMm: [-1200, -1900, 400, -1200],
      zBottomMm: 91,
      zTopMm: 1050,
      planarity: 0.96,
      fillRatio: 0.93,
      faceCount: 410,
    },
  ],
  assets: {
    'pavilion_shell_1.glb': 'Z2xURgAAAA==',
    'overhead_canopy_2.glb': 'Z2xURgAAAA==',
  },
  furniture: [
    {
      id: 'swap_tree_1',
      slug: 'statement-plant-tropical',
      xMm: 200,
      yMm: -100,
      zMm: 520,
      yawDeg: 0,
      scale: 1.2,
    },
  ],
  strippedObjects: [
    {
      id: 'strip_1_tree',
      label: 'tree',
      removedFaces: 1420,
      bboxMm: [-350, -650, 520, 750, 450, 3200],
    },
  ],
  stats: {
    inputFaces: 29900,
    archFacesRemaining: 28480,
    strippedCount: 1,
    furnitureSwapCount: 1,
    planarPartCount: 1,
    sculptedPartCount: 2,
    detectedBoxes: 1,
  },
};

function makeFakeCompiled(clashContacts: Array<{ a: string; b: string; kind: string }> = []): ScultaCompiledAssemblyResult {
  return {
    ok: true,
    engine: 'sculta-worker',
    elapsedMs: 1200,
    script: '',
    params: { W: 6400, D: 5200, H: 4100 },
    paramSchema: [],
    glbBase64: 'Z2xURgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    stepBase64: null,
    previewPngBase64: null,
    manifest: {
      assemblyId: 'hyb_1',
      name: 'Hybrid Booth',
      category: 'booth',
      sourceEngine: 'sculta-worker',
      sourceScript: '',
      overallMm: [6400, 5200, 4100],
      clashCount: clashContacts.length,
      verified: clashContacts.length === 0,
      warnings: [],
      parts: [
        { name: 'floor_plinth' },
        { name: 'floor_top' },
        { name: 'pavilion_shell_1' },
        { name: 'overhead_canopy_2' },
        { name: 'counter_3' },
      ],
      contacts: clashContacts,
      projectedViews: { plan: [], front: [], side: [] } as any,
    } as any,
    projectedViews: { plan: [], front: [], side: [] } as any,
    warnings: [],
  };
}

describe('hybrid-sculta-booth', () => {
  it('reports validated photo labels separately from removed surfaces and counts the actual deck layers', async () => {
    const cad = HybridScultaCadSchema.parse({
      ...baseCad, slab: { ...baseCad.slab, heightMm: 55 }, strippedObjects: [],
      stats: { photoMasks: 3, photoLabels: ['chair', 'chair', 'counter'] },
    });
    const result = await runHybridScultaBoothPipeline(cad, async () => makeFakeCompiled());
    expect(result?.stageLog.find(row => row.stage === 'walls')?.note)
      .toBe('3 photo masks passed validation (chair, counter). No scan surfaces removed.');
    expect(result?.stageLog.find(row => row.stage === 'openings')?.partCount).toBe(1);
  });

  it('distinguishes an unavailable photo pass from an empty booth', async () => {
    const result = await runHybridScultaBoothPipeline(
      { ...baseCad, stats: { photoMasks: 0 }, strippedObjects: [] }, async () => makeFakeCompiled(),
    );
    expect(result?.stageLog.find(row => row.stage === 'walls')?.verified).toBe(false);
    expect(result?.notes.join(' ')).toContain('No photo masks passed validation');
  });

  it('reports blocked item placements without counting them as installed items', async () => {
    const cad = HybridScultaCadSchema.parse({ ...baseCad, furniture: [], stats: { blockedPlacements: 2 } });
    const result = await runHybridScultaBoothPipeline(cad, async () => makeFakeCompiled());
    const items = result?.stageLog.find(row => row.stage === 'items');
    expect(items).toMatchObject({ partCount: 0, verified: false });
    expect(items?.note).toContain('Skipped 2 inferred item placements');
  });

  it('keeps inferred geometry only if recompiling resolves a support path', async () => {
    const cad = HybridScultaCadSchema.parse(baseCad);
    cad.parts[1]!.bearingMm = [100, 200, 2775.12345678, 90];
    const unsupported = makeFakeCompiled();
    unsupported.manifest.unsupportedParts = ['overhead_canopy_2'];
    const rejected = await runHybridScultaBoothPipeline(cad, async () => unsupported);
    expect(rejected?.script).not.toContain('bearing_overhead_canopy_2 =');
    const result = await runHybridScultaBoothPipeline(cad, async script =>
      script.includes('bearing_overhead_canopy_2 =') ? makeFakeCompiled() : unsupported);
    expect(result?.script).toContain('2775.1234567800');
    expect(result?.notes.join(' ')).toContain('inferred support');
  });

  it('retains complementary sections only when the split passes geometry checks', async () => {
    const cad = HybridScultaCadSchema.parse(baseCad);
    cad.parts[0]!.preserveMesh = true;
    cad.parts[0]!.divisionMm = [1, -500];
    const attempt = (warnings: string[]) => runHybridScultaBoothPipeline(cad, async script => {
      const result = makeFakeCompiled();
      if (script.includes('pavilion_shell_1_section =')) {
        result.manifest.parts = [...result.manifest.parts, { ...result.manifest.parts[0]!, name: 'pavilion_shell_1_section' }];
        result.manifest.warnings = warnings;
      }
      return result;
    });
    const split = await attempt([]);
    expect(split?.script).toContain('bisect(normal=(0, 1, 0), offset=-500)');
    expect(split?.script).toContain('bisect(normal=(0, -1, 0), offset=500)');
    expect((await attempt(['self-intersecting surface']))?.script).not.toContain('pavilion_shell_1_section =');
  });

  it('retains the original split when a proposed return creates an unsupported solid', async () => {
    const cad = HybridScultaCadSchema.parse(baseCad);
    cad.parts[0]!.preserveMesh = true;
    cad.parts[0]!.divisionMm = [1, -500];
    cad.parts[0]!.returns = [{ upper: true, axis: 0, offset: 220, confidence: 0.8 }];
    const attempts: string[] = [];
    const result = await runHybridScultaBoothPipeline(cad, async script => {
      attempts.push(script);
      const compiled = makeFakeCompiled();
      for (const name of ['pavilion_shell_1_section', 'pavilion_shell_1_section_return']) {
        if (script.includes(name + ' =')) {
          compiled.manifest.parts = [...compiled.manifest.parts, { ...compiled.manifest.parts[0]!, name }];
          if (name.endsWith('_return')) compiled.manifest.unsupportedParts = [name];
        }
      }
      return compiled;
    });
    expect(attempts.at(-1)).toContain('pavilion_shell_1_section_return =');
    expect(result?.script).toContain('pavilion_shell_1_section =');
    expect(result?.script).not.toContain('_return =');
  });

  it('keeps a single measured deck when two layers would both be too thin', () => {
    const script = buildHybridScultaScript({ ...baseCad, slab: { ...baseCad.slab, heightMm: 55 } });
    expect(script).not.toContain('floor_plinth =');
    expect(script).toMatch(/floor_top = extrude2d\(.*?, 0, 55\)/);
    expect(script).toContain('offset=-55');
  });
  it('never references an omitted blocker or returns an uncompiled repair script', async () => {
    const script = buildHybridScultaScript(baseCad, {
      cutPairs: [['counter_3', 'pavilion_shell_1']], skipPartIds: new Set(['pavilion_shell_1']),
    });
    expect(script).not.toContain('cut(pavilion_shell_1)');
    const first = makeFakeCompiled([{ a: 'counter_3', b: 'pavilion_shell_1', kind: 'Intersecting' }]);
    const compile = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(null);
    const result = await runHybridScultaBoothPipeline(baseCad, compile);
    expect(result?.script).toBe(compile.mock.calls[0]![0]);
    expect(result?.verified).toBe(false);
    expect(result?.repairsApplied).toBe(0);
  });

  it('rejects a manual lock when the final compile still has incorrect extents', async () => {
    const first = makeFakeCompiled();
    first.manifest.parts = [];
    first.manifest.instances = [{
      instanceId: 'pavilion_shell_1', scriptTarget: 'pavilion_shell_1', baseName: 'pavilion_shell_1',
      partTag: 'wall', materialCode: 'clay', group: 'booth', supported: true, watertight: true,
      bboxMinMm: [0,0,0], bboxMaxMm: [6450,5200,4100], sizeMm: [6450,5200,4100],
    }];
    const fail = vi.fn();
    const compile = vi.fn().mockResolvedValue(first);
    const result = await runHybridScultaBoothPipeline(baseCad, compile, {
      lockedMm: { W: 6400, D: 5200, H: 4100 }, onLockFailure: fail,
    });
    expect(result).toBeNull();
    expect(compile).toHaveBeenCalledTimes(2);
    expect(fail).toHaveBeenCalledWith(expect.stringContaining('tolerance'));
  });

  it.each([true, false])('only adopts a refined shell when edges and openings agree, improvement %s', async improves => {
    const first = makeFakeCompiled();
    const second = { ...first, glbBase64: 'refined' };
    const compile = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const fit = { ok: true, score: 0.68, silhouetteIoU: 0.75, edgeErrorPx: 6, openingCount: 1,
      blockedOpeningFraction: 0.2, overallMm: baseCad.overallMm };
    const evaluateFit = vi.fn().mockResolvedValueOnce(fit).mockResolvedValueOnce({
      ...fit, score: 0.7, edgeErrorPx: 5, blockedOpeningFraction: improves ? 0.1 : 0.3,
    });
    const result = await runHybridScultaBoothPipeline(baseCad, compile, { evaluateFit, cameraYawDeg: 19 });
    expect(evaluateFit).toHaveBeenCalledTimes(2);
    expect(result?.compiled).toBe(improves ? second : first);
    expect(result?.sceneSpec.cameraYawDeg).toBe(19);
  });
  it('validates schema and emits exact floor bisect only on floor-seated sculpted parts', () => {
    const parsed = HybridScultaCadSchema.parse(baseCad);
    const script = buildHybridScultaScript(parsed);

    expect(script).toContain('floor_plinth = extrude2d(');
    expect(script).toContain('floor_top = extrude2d(');
    expect(script).toContain(
      'pavilion_shell_1 = load("pavilion_shell_1.glb") | remesh(voxel_size=48) | bisect(normal=(0, 0, -1), offset=-90) | smooth(angle=42) | decimate(ratio=0.18)',
    );
    expect(script).toContain(
      'overhead_canopy_2 = load("overhead_canopy_2.glb") | remesh(voxel_size=32) | smooth(angle=42) | decimate(ratio=0.22)',
    );
    expect(script).not.toContain('overhead_canopy_2 = load("overhead_canopy_2.glb") | remesh(voxel_size=32) | bisect(');
    expect(script).toContain('counter_3 = extrude2d(');
    expect(script).toContain(', 90, 1050)');
  });

  it('adds cut(larger) to smaller part when clash is reported', () => {
    const script = buildHybridScultaScript(baseCad, {
      cutPairs: [['counter_3', 'pavilion_shell_1']],
    });
    expect(script).toContain('counter_3 = extrude2d(');
    expect(script).toContain('| cut(pavilion_shell_1) |');
  });

  it('isolates a fully consumed cut target even when the worker lists successful solids', async () => {
    const compile = vi.fn()
      .mockResolvedValueOnce(makeFakeCompiled([{ a: 'counter_3', b: 'pavilion_shell_1', kind: 'Intersecting' }]))
      .mockResolvedValueOnce({ ok: false, workerError: "+pavilion_shell_1 (vol=1000) WARN: part 'counter_3' is empty: no geometry is left" })
      .mockResolvedValueOnce(makeFakeCompiled());
    const result = await runHybridScultaBoothPipeline(baseCad, compile, { maxPasses: 2 });
    expect(result?.omittedPartIds).toEqual(['counter_3']);
    expect(result?.script).not.toContain('counter_3 =');
    expect(result?.script).toContain('pavilion_shell_1 =');
  });

  it('auto-repairs a clash in runHybridScultaBoothPipeline and preserves Pascal furniture swaps', async () => {
    const compileMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeFakeCompiled([{ a: 'counter_3', b: 'pavilion_shell_1', kind: 'Intersecting' }]),
      )
      .mockResolvedValueOnce(makeFakeCompiled([]));

    const result = await runHybridScultaBoothPipeline(baseCad, compileMock, { maxPasses: 2 });
    expect(result).not.toBeNull();
    expect(compileMock).toHaveBeenCalledTimes(2);
    expect(compileMock.mock.calls[1]![0]).toContain('cut(pavilion_shell_1)');
    expect(result!.clashCount).toBe(0);
    expect(result!.verified).toBe(true);
    expect(result!.repairsApplied).toBe(1);
    expect(result!.furniture).toHaveLength(1);
    expect(result!.furniture[0]!.slug).toBe('statement-plant-tropical');
    expect(result!.furniture[0]!.zMm).toBe(520);
    expect(result!.stageLog).toHaveLength(5);
  });

  it('emits shared _src_* remesh once for stratum-split canopy and walls with 2 mm gap', () => {
    const sharedCad: HybridScultaCad = {
      ...baseCad,
      parts: [
        {
          id: 'overhead_canopy_1',
          role: 'overhead_canopy',
          group: 'booth/overhead',
          kind: 'sculpted_mesh',
          assetName: 'pavilion_shell_1.glb',
          sharedAsset: true,
          floorSeated: false,
          bisectMinZ: 3940,
          voxelSizeMm: 42,
          decimateRatio: 0.42,
          bboxMm: [-3100, -2500, 3940, 3100, 2500, 4800],
          zBottomMm: 3940,
          zTopMm: 4800,
        },
        {
          id: 'pavilion_walls_1',
          role: 'pavilion_shell',
          group: 'booth/structure',
          kind: 'sculpted_mesh',
          assetName: 'pavilion_shell_1.glb',
          sharedAsset: true,
          floorSeated: true,
          bisectMinZ: 92,
          bisectMaxZ: 3938,
          voxelSizeMm: 42,
          decimateRatio: 0.42,
          bboxMm: [-3100, -2500, 92, 3100, 2500, 3938],
          zBottomMm: 92,
          zTopMm: 3938,
        },
      ],
      assets: { 'pavilion_shell_1.glb': 'Z2xURgAAAA==' },
    };

    const script = buildHybridScultaScript(sharedCad);
    expect(script.match(/load\("pavilion_shell_1\.glb"\)/g)).toHaveLength(1);
    expect(script).toContain('_src_pavilion_shell_1 = load("pavilion_shell_1.glb") | remesh(voxel_size=42) | smooth(angle=42) | decimate(ratio=0.42)');
    expect(script).toContain('overhead_canopy_1 = _src_pavilion_shell_1 | bisect(normal=(0, 0, -1), offset=-3940)');
    expect(script).toContain('pavilion_walls_1 = _src_pavilion_shell_1 | bisect(normal=(0, 0, -1), offset=-92) | bisect(normal=(0, 0, 1), offset=3938)');
  });

  it('refines then skips a secondary WT=false sculpted part so healthy parts compile cleanly', async () => {
    const failedKiosk = {
      ...makeFakeCompiled([]),
      ok: false,
      glbBase64: '',
      workerError: "WARN: part 'overhead_canopy_2' invalid solid (WT=false CW=false NM=0 B=0)",
    } as unknown as ScultaCompiledAssemblyResult;
    const compileMock = vi
      .fn()
      .mockResolvedValueOnce(failedKiosk)
      .mockResolvedValueOnce(failedKiosk)
      .mockResolvedValueOnce(makeFakeCompiled([]));

    const result = await runHybridScultaBoothPipeline(baseCad, compileMock, { maxPasses: 3 });
    expect(result).not.toBeNull();
    expect(compileMock).toHaveBeenCalledTimes(3);
    expect(compileMock.mock.calls[1]![0]).toContain('overhead_canopy_2 = load("overhead_canopy_2.glb") | remesh(voxel_size=24)');
    expect(compileMock.mock.calls[2]![0]).not.toContain('overhead_canopy_2 =');
    expect(result!.verified).toBe(false);
    expect(result!.omittedPartIds).toEqual(['overhead_canopy_2']);
    expect(result!.repairsApplied).toBe(2);
  });

  it('emits fitted profile (with holes), cylinder, and preserveMesh solids, and wires evaluateFit', async () => {
    const fittedCad: HybridScultaCad = {
      ...baseCad,
      parts: [
        {
          id: 'arch_wall_1',
          role: 'wall_panel',
          group: 'booth/structure',
          kind: 'profile',
          profilePlane: 'vertical',
          originMm: [0, 1200],
          yawDeg: 0,
          thicknessMm: 220,
          profileMm: [
            [-1500, 90],
            [1500, 90],
            [1500, 3000],
            [-1500, 3000],
          ],
          holesMm: [
            [
              [-500, 90],
              [500, 90],
              [500, 2200],
              [-500, 2200],
            ],
          ],
          floorSeated: true,
          zBottomMm: 90,
          zTopMm: 3000,
        },
        {
          id: 'pillar_2',
          role: 'column',
          group: 'booth/structure',
          kind: 'cylinder',
          centerMm: [-1200, -1000],
          radiusMm: 140,
          floorSeated: true,
          zBottomMm: 90,
          zTopMm: 3000,
        },
        {
          id: 'sharp_canopy_3',
          role: 'overhead_canopy',
          group: 'booth/overhead',
          kind: 'sculpted_mesh',
          assetName: 'overhead_canopy_2.glb',
          preserveMesh: true,
          floorSeated: false,
          voxelSizeMm: 20,
          decimateRatio: 0.72,
          bboxMm: [-1800, -1400, 2800, 1800, 1400, 3500],
          zBottomMm: 2800,
          zTopMm: 3500,
        },
      ],
    };

    const parsed = HybridScultaCadSchema.parse(fittedCad);
    const script = buildHybridScultaScript(parsed);
    expect(script).toContain('arch_wall_1 = extrude2d(');
    expect(script).toContain('holes=[');
    expect(script).toContain('| rot(90, 0, 0) | move(0, 1200, 0)');
    const reveal = HybridScultaCadSchema.parse({
      ...fittedCad,
      parts: [{ ...fittedCad.parts[0], group: 'booth/arches', yawDeg: 29, originMm: [-608.273288, 1089.496908] }],
    });
    expect(buildHybridScultaScript(reveal)).toContain('| rot(90, 0, 29) | move(-608.27329, 1089.49691, 0)');
    expect(script).toContain('pillar_2 = cyl(140, 2910) | move(-1200, -1000, 0) | align(z, min, 90)');
    expect(script).toContain('sharp_canopy_3 = load("overhead_canopy_2.glb") | mat(');
    expect(script).not.toContain('remesh(');

    const fitMetric = {
      ok: true as const,
      score: 0.89,
      silhouetteIoU: 0.92,
      edgeErrorPx: 6.4,
      blockedOpeningFraction: 0.04,
      openingCount: 1,
      overallMm: { W: 6400, D: 5200, H: 4100 },
    };
    const compileMock = vi
      .fn()
      .mockResolvedValueOnce({
        ...makeFakeCompiled([]),
        ok: false,
        glbBase64: '',
        workerError: "WARN: part 'sharp_canopy_3' invalid solid (WT=false)",
      })
      .mockResolvedValueOnce(
        makeFakeCompiled([{ a: 'pillar_2', b: 'arch_wall_1', kind: 'Intersecting' }]),
      )
      .mockResolvedValueOnce(makeFakeCompiled([]));
    const evalFit = vi.fn().mockResolvedValue(fitMetric);

    const result = await runHybridScultaBoothPipeline(parsed, compileMock, {
      maxPasses: 3,
      evaluateFit: evalFit,
    });
    expect(result).not.toBeNull();
    // Pass 2 drops preserveMesh and falls back to watertight remesh
    expect(compileMock.mock.calls[1]![0]).toContain('sharp_canopy_3 = load("overhead_canopy_2.glb") | remesh(voxel_size=20)');
    // Pass 3 resolves cylinder clash with cut() instead of deleting the cylinder
    expect(compileMock.mock.calls[2]![0]).toContain('pillar_2 = cyl(140, 2910)');
    expect(compileMock.mock.calls[2]![0]).toContain('| cut(arch_wall_1) |');
    expect(evalFit).toHaveBeenCalledOnce();
    expect(result!.fit).toEqual(fitMetric);
    expect(result!.notes.join(' ')).toContain('Photo fit: 89%');
  });

  it('resolves line-numbered remesh empty-surface errors to the exact offending thin part and refines then skips it', async () => {
    const thinCad: HybridScultaCad = {
      ...baseCad,
      parts: [
        baseCad.parts[0]!,
        {
          id: 'thin_trim_4',
          role: 'wall_panel',
          group: 'booth/walls',
          kind: 'sculpted_mesh',
          assetName: 'overhead_canopy_2.glb',
          floorSeated: true,
          voxelSizeMm: 12,
          decimateRatio: 0.84,
          bboxMm: [100, 100, 90, 900, 160, 1200],
          zBottomMm: 90,
          zTopMm: 1200,
        },
      ],
    };

    const initialScript = buildHybridScultaScript(thinCad);
    const thinLineNo =
      initialScript.split('\n').findIndex((l) => l.startsWith('thin_trim_4 =')) + 1;
    expect(thinLineNo).toBeGreaterThan(0);

    const emptySurfaceErr = {
      ok: false as const,
      workerError: `line ${thinLineNo}: | remesh(): remesh produced empty surface (voxel_size may be too large)`,
    };
    const compileMock = vi
      .fn()
      .mockResolvedValueOnce(emptySurfaceErr)
      .mockResolvedValueOnce(emptySurfaceErr)
      .mockResolvedValueOnce(makeFakeCompiled([]));

    const result = await runHybridScultaBoothPipeline(thinCad, compileMock, { maxPasses: 4 });
    expect(result).not.toBeNull();
    expect(compileMock).toHaveBeenCalledTimes(3);
    // Pass 1 halves voxel_size on ONLY thin_trim_4 (12 -> 6) without bloating pavilion_shell_1 (stays 48)
    expect(compileMock.mock.calls[1]![0]).toContain('thin_trim_4 = load("overhead_canopy_2.glb") | remesh(voxel_size=6)');
    expect(compileMock.mock.calls[1]![0]).toContain('pavilion_shell_1 = load("pavilion_shell_1.glb") | remesh(voxel_size=48)');
    // Pass 2 skips thin_trim_4 when even 6 mm produces an empty surface
    expect(compileMock.mock.calls[2]![0]).not.toContain('thin_trim_4 =');
    expect(compileMock.mock.calls[2]![0]).toContain('pavilion_shell_1 =');
    expect(result!.verified).toBe(false);
    expect(result!.omittedPartIds).toEqual(['thin_trim_4']);
    expect(result!.repairsApplied).toBe(2);
  });
});

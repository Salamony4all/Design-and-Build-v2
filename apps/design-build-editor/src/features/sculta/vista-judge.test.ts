import { describe, expect, it } from 'vitest';
import type { FabricationAssemblyManifest } from 'design-build-export-services';
import type { PhotoSamples } from './photo-wall-fit';
import { buildMultiPartGlbBytes, uint8ToBase64 } from './glb-box-builder';
import {
  computeMaskEdgeScore,
  evaluateGlbAgainstPhoto,
  extractPhotoVisualTarget,
  passesVistaHardGate,
  runVistaAutoRefine,
  type VistaCompiledCandidate,
} from './vista-judge';
import type { StructureDesign } from './structure-cad';

function makeSyntheticPhoto(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number?],
): PhotoSamples {
  const rgb = new Uint8Array(3 * width * height);
  const depth = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const [r, g, b, d = 0] = pixel(x, y);
      rgb[3 * i] = r;
      rgb[3 * i + 1] = g;
      rgb[3 * i + 2] = b;
      depth[i] = d;
    }
  }
  return { width, height, rgb, depth };
}

function makeCleanManifest(overrides: Partial<FabricationAssemblyManifest> = {}): FabricationAssemblyManifest {
  return {
    assemblyId: 'vista_test',
    name: 'Vista Test Structure',
    category: 'joinery',
    overallMm: [4000, 1800, 2800],
    parts: [
      {
        partTag: 'P01',
        name: 'continuous_shell',
        group: 'shell/shell',
        role: 'decor',
        materialCode: 'SOLID_SURFACE_IVORY',
        materialName: 'Thermoformed Ivory Solid Surface',
        qty: 1,
        finishedMm: [4000, 2800, 1800],
        cutMm: [4000, 2800, 1800],
        edgeBanding: {},
        grainLock: false,
        volumeMm3: 1000000,
        surfaceAreaMm2: 1000000,
        bboxMinMm: [-2000, -1800, 0],
        bboxMaxMm: [2000, 0, 2800],
        cncOps: [],
        isCurved: true,
        watertight: true,
      },
    ],
    contacts: [{ a: 'continuous_shell', b: 'platform_deck', kind: 'FlushContact', minDistanceMm: 0 }],
    clashCount: 0,
    warnings: [],
    verified: true,
    sourceEngine: 'sculta-worker',
    ...overrides,
  };
}

function makeSimpleBoxGlbBase64(wMm: number, dMm: number, hMm: number): string {
  const bytes = buildMultiPartGlbBytes([
    {
      name: 'body',
      centerMm: [0, -dMm / 2, hMm / 2],
      sizeMm: [wMm, dMm, hMm],
      colorRgb: [0.9, 0.9, 0.9],
    },
  ]);
  return uint8ToBase64(bytes);
}

describe('VISTA-Sculta client-only visual judge & monotonic closed-loop refiner', () => {
  it('computes deterministic silhouetteIoU, edgeIoU, and visualScore from photo target and GLB', () => {
    // Photo of a bright centered rectangular canopy/shell on dark backdrop
    const photo = makeSyntheticPhoto(160, 120, (x, y) => {
      if (x >= 20 && x <= 140 && y >= 24 && y <= 108) return [225, 220, 210, 0.85];
      return [18, 20, 24, 0.1];
    });
    const target = extractPhotoVisualTarget(photo, 120);
    expect(target.usedDepth).toBe(true);

    // Exact mask self-match achieves silhouetteIoU = 1 and near-perfect edgeIoU / visualScore
    const perfect = computeMaskEdgeScore(target.mask, target, 0, 'software');
    expect(perfect.silhouetteIoU).toBe(1);
    expect(perfect.edgeIoU).toBeGreaterThanOrEqual(0.98);
    expect(perfect.visualScore).toBeGreaterThanOrEqual(99);

    // Empty mask scores 0%
    const empty = computeMaskEdgeScore(new Uint8Array(target.width * target.height), target, 0, 'software');
    expect(empty.visualScore).toBe(0);

    // Real GLB evaluation is 100% deterministic across repeated calls
    const wideGlb = makeSimpleBoxGlbBase64(4200, 1400, 2900);
    const tallSkinnyGlb = makeSimpleBoxGlbBase64(900, 900, 4800);
    const scoreA = evaluateGlbAgainstPhoto(wideGlb, target);
    const scoreB = evaluateGlbAgainstPhoto(wideGlb, target);
    const scoreMismatch = evaluateGlbAgainstPhoto(tallSkinnyGlb, target);

    expect(scoreA).toEqual(scoreB);
    expect(scoreA.visualScore).toBeGreaterThan(60);
    expect(scoreA.visualScore).toBeGreaterThan(scoreMismatch.visualScore);
  });

  it('enforces the Monotonic Hard Gate strictly on clashes, watertightness, booleanApproximate, NearGap, and GRAZING_GAP', () => {
    const clean: VistaCompiledCandidate = {
      glbBase64: makeSimpleBoxGlbBase64(3600, 1600, 2600),
      manifest: makeCleanManifest(),
      lintFindings: [],
      booleanApproximate: false,
    };
    expect(passesVistaHardGate(clean)).toBe(true);

    // Reject clashes
    expect(passesVistaHardGate({ ...clean, manifest: makeCleanManifest({ clashCount: 1 }) })).toBe(false);
    // Reject non-watertight part
    expect(
      passesVistaHardGate({
        ...clean,
        manifest: makeCleanManifest({
          parts: [{ ...clean.manifest.parts[0]!, watertight: false }],
        }),
      }),
    ).toBe(false);
    // Reject approximate boolean fallback
    expect(passesVistaHardGate({ ...clean, booleanApproximate: true })).toBe(false);
    // Reject NearGap contact
    expect(
      passesVistaHardGate({
        ...clean,
        manifest: makeCleanManifest({
          contacts: [{ a: 'cove_led', b: 'continuous_shell', kind: 'NearGap', minDistanceMm: 1.96 }],
        }),
      }),
    ).toBe(false);
    // Reject GRAZING_GAP lint finding
    expect(
      passesVistaHardGate({
        ...clean,
        lintFindings: [{ severity: 'warn', code: 'GRAZING_GAP', part: 'cove_led', message: '1.96 mm gap' }],
      }),
    ).toBe(false);
  });

  it('strictly accepts only higher visualScore passing hard gate and rejects lower scores or failed lint in runVistaAutoRefine', async () => {
    const photo = makeSyntheticPhoto(128, 96, (x, y) =>
      x >= 16 && x <= 112 && y >= 18 && y <= 84 ? [220, 215, 205, 0.8] : [20, 22, 26, 0.1],
    );
    const target = extractPhotoVisualTarget(photo, 96);
    const initialDesign: StructureDesign = {
      kind: 'shell',
      params: { W: 4000, D: 1800, H: 2800, T: 220, WAVE: 220, PEAK: 50, RADIUS: 400, LED: 1 },
    };

    const dummyGlb = makeSimpleBoxGlbBase64(4000, 1800, 2800);
    const scoreByWave = (wave: number, peak: number): number => {
      // Peak optimum near WAVE = 420, PEAK = 60, EXCEPT WAVE >= 460 triggers a simulated GRAZING_GAP failure!
      const waveScore = Math.max(0, 100 - Math.abs(wave - 480) * 0.18 - Math.abs(peak - 60) * 0.6);
      return Math.round(waveScore * 10) / 10;
    };

    const result = await runVistaAutoRefine({
      initialDesign,
      target,
      maxIterations: 3,
      compileCandidate: async (design) => {
        const wave = design.params.WAVE ?? 220;
        const hasGap = wave >= 460;
        return {
          glbBase64: `${wave}|${design.params.PEAK ?? 50}|${dummyGlb.slice(0, 16)}`,
          manifest: makeCleanManifest(
            hasGap
              ? { contacts: [{ a: 'cove_led', b: 'continuous_shell', kind: 'NearGap', minDistanceMm: 1.5 }] }
              : {},
          ),
          lintFindings: hasGap
            ? [{ severity: 'warn', code: 'GRAZING_GAP', part: 'cove_led', message: 'gap' }]
            : [],
          booleanApproximate: false,
        };
      },
      scoreCandidate: (encoded) => {
        const [wStr, pStr] = encoded.split('|');
        const vs = scoreByWave(Number(wStr), Number(pStr));
        return { silhouetteIoU: vs / 100, edgeIoU: vs / 100, visualScore: vs, matchedYawDeg: 0, backend: 'software' };
      },
    });

    // Strictly improved over baseline
    expect(result.acceptedUpdates).toBeGreaterThan(0);
    expect(result.bestScore.visualScore).toBeGreaterThan(result.baselineScore.visualScore);
    // Hard gate blocked the WAVE >= 460 candidates even though their visualScore was higher!
    expect(result.rejectedByHardGate).toBeGreaterThan(0);
    expect(result.bestDesign.params.WAVE).toBeLessThan(460);
    expect(result.bestDesign.params.PEAK).toBe(60);
    expect(passesVistaHardGate(result.bestCompiled)).toBe(true);

    // AbortSignal cancels refinement cleanly
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await expect(
      runVistaAutoRefine({
        initialDesign,
        target,
        signal: abortCtrl.signal,
        compileCandidate: async () => ({ glbBase64: dummyGlb, manifest: makeCleanManifest() }),
      }),
    ).rejects.toThrow();
  });
});

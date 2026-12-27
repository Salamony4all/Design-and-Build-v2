import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMultiPartGlbBytes, uint8ToBase64 } from './glb-box-builder';

const mocks = vi.hoisted(() => ({
  requestMeasured: vi.fn(),
  solveMeasured: vi.fn(),
  verifyMeasured: vi.fn(),
  requestNeural3d: vi.fn(),
  runHybrid: vi.fn(),
  runStagedClay: vi.fn(),
  verifyCleanCad: vi.fn(),
  requestSkin: vi.fn(),
  compileServer: vi.fn(),
  extractBlueprint: vi.fn(),
  tryDepth: vi.fn(),
}));

const MockScultaScriptRejected = vi.hoisted(() => class MockScultaScriptRejected extends Error {});

vi.mock('@/features/sculta/compile-sculta-server', () => ({
  compileScultaServerRequest: mocks.compileServer,
  ScultaScriptRejected: MockScultaScriptRejected,
  tryExtractDepthReliefHeightmap: mocks.tryDepth,
}));
vi.mock('@/features/sculta/measured-geometry-to-sculta', () => ({
  requestMeasuredGeometryExtraction: mocks.requestMeasured,
  solveMeasuredGeometryConnectivity: mocks.solveMeasured,
  verifyAndRepairMeasuredGeometry: mocks.verifyMeasured,
}));
vi.mock('@/features/sculta/reconstruct-3d-client', () => ({
  requestNeural3DBoothReconstruction: mocks.requestNeural3d,
  requestSkinCadGlb: mocks.requestSkin,
}));
vi.mock('@/features/sculta/hybrid-sculta-booth', () => ({
  runHybridScultaBoothPipeline: mocks.runHybrid,
}));
vi.mock('@/features/sculta/staged-clay-booth', () => ({
  runStagedClayCadPipeline: mocks.runStagedClay,
}));
vi.mock('@/features/sculta/clean-cad-booth', () => ({
  verifyAndRepairCleanCadAssembly: mocks.verifyCleanCad,
}));
vi.mock('@/features/sculta/cad-blueprint', () => ({
  extractCadBlueprintFromPhoto: mocks.extractBlueprint,
}));

import { POST } from '../../app/api/models/sculta/deterministic/route';

const sampleGlb = uint8ToBase64(
  buildMultiPartGlbBytes([
    { name: 'slab', centerMm: [0, 0, 45], sizeMm: [4000, 3000, 90], colorRgb: [0.8, 0.8, 0.8] },
  ]),
);

function makeRgbPayload() {
  const width = 48;
  const height = 48;
  const buf = Buffer.alloc(width * height * 3, 180);
  return { width, height, rgbBase64: buf.toString('base64') };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tryDepth.mockResolvedValue(null);
  mocks.requestMeasured.mockResolvedValue({
    overallMm: { W: 4000, D: 3000, H: 2800 },
    cudaName: 'RTX 4060',
    overhead: { kind: 'none' },
    structures: [],
    ledTubes: [],
  });
  mocks.requestNeural3d.mockResolvedValue({
    ok: true,
    engine: 'hunyuan3d-2.0-turbo',
    glbBase64: sampleGlb,
    overallMm: { W: 4000, D: 3000, H: 2800 },
    triangleCount: 1000,
    vertexCount: 500,
    hybridScultaCad: { stub: true },
    stagedClayCad: { stub: true },
    cadAssembly: { parts: [{}, {}] },
  });
  mocks.runHybrid.mockImplementation(async (_cad, _compile, opts) => {
    opts?.onProgress?.('Building hybrid shell…');
    return {
      script: 'HYBRID_SCRIPT_CANONICAL',
      params: { W: 4000, D: 3000, H: 2800 },
      sceneSpec: { topology: 'sculpted-shell', sizeMm: { W: 4000, D: 3000, H: 2800 } },
      compiled: {
        ok: true,
        engine: 'sculta-worker',
        glbBase64: sampleGlb,
        manifest: { parts: [], clashCount: 0, overallMm: [4000, 3000, 2800] },
      },
      furniture: [],
      stageLog: [],
      totalParts: 4,
      repairsApplied: 0,
      verified: true,
      clashCount: 0,
      notes: ['hybrid ok'],
    };
  });
  mocks.runStagedClay.mockResolvedValue({
    script: 'CLAY_SCRIPT',
    scriptWithoutOpenings: 'CLAY_NO_OPEN',
    params: { W: 4000, D: 3000, H: 2800 },
    sceneSpec: { topology: 'open-island', sizeMm: { W: 4000, D: 3000, H: 2800 } },
    furniture: [],
    stageLog: [],
    totalParts: 5,
    verified: true,
    clashCount: 0,
    notes: ['clay ok'],
  });
  mocks.verifyCleanCad.mockResolvedValue({
    compiled: {
      script: 'CLEAN_CAD_SCRIPT',
      scriptWithoutOpenings: 'CLEAN_CAD_NO_OPEN',
      params: { W: 4000, D: 3000, H: 2800 },
      sceneSpec: { topology: 'open-island', sizeMm: { W: 4000, D: 3000, H: 2800 } },
      furniture: [],
      decals: [],
      partOwners: new Map([
        ['a', 'wall'],
        ['b', 'slab'],
      ]),
      notes: ['clean ok'],
    },
    repairsApplied: 0,
    verified: true,
    clashCount: 0,
  });
  mocks.compileServer.mockResolvedValue({ ok: false, engine: 'parametric-ts' });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('deterministic route laziness, monotonic progress, and cloud fallback gating', () => {
  it.each(['hybrid-1to1', 'staged-clay', 'clean-cad'] as const)(
    'skips redundant MoGe-2 B-Rep verification compiles for %s when neural3d succeeds',
    async (fidelityMode) => {
      const res = await POST(
        new Request('http://local/api/models/sculta/deterministic', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: 'booth',
            engineMode: 'vision-cad',
            fidelityMode,
            stream: true,
            referenceImageDataUrl: 'data:image/jpeg;base64,AAAA',
            rgb: makeRgbPayload(),
            booth: { widthMm: 4000, depthMm: 3000, heightMm: 2800 },
          }),
        }),
      );
      const events = (await res.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { type: string; progressPct?: number; payload?: Record<string, any> });
      const result = events.find((e) => e.type === 'result');
      expect(result?.payload?.ok).toBe(true);
      expect(mocks.solveMeasured).not.toHaveBeenCalled();
      expect(mocks.verifyMeasured).not.toHaveBeenCalled();

      // Progress percentages must be monotonically non-decreasing.
      const pcts = events
        .filter((e) => e.type === 'status' && typeof e.progressPct === 'number')
        .map((e) => e.progressPct!);
      expect(pcts.length).toBeGreaterThan(0);
      for (let i = 1; i < pcts.length; i++) {
        expect(pcts[i]!).toBeGreaterThanOrEqual(pcts[i - 1]!);
      }

      if (fidelityMode === 'hybrid-1to1') {
        expect(result?.payload?.script).toBe('HYBRID_SCRIPT_CANONICAL');
        expect(result?.payload?.scriptWithoutOpenings).toBe('HYBRID_SCRIPT_CANONICAL');
      }
    },
  );

  it('defaults allowCloudFallback to false when local GPU workers are offline', async () => {
    mocks.requestMeasured.mockResolvedValueOnce(null);
    mocks.requestNeural3d.mockResolvedValueOnce(null);
    mocks.extractBlueprint.mockResolvedValueOnce({ ok: false, elapsedMs: 5, error: 'offline' });

    await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          engineMode: 'vision-cad',
          fidelityMode: 'hybrid-1to1',
          referenceImageDataUrl: 'data:image/jpeg;base64,AAAA',
          rgb: makeRgbPayload(),
          booth: { widthMm: 4000, depthMm: 3000, heightMm: 2800 },
        }),
      }),
    );

    expect(mocks.extractBlueprint).toHaveBeenCalledOnce();
    expect(mocks.extractBlueprint.mock.calls[0]![0]).toMatchObject({
      allowCloudFallback: false,
      cloudProvider: null,
    });
  });

  it('forwards allowCloudFallback=true only when explicitly requested', async () => {
    mocks.requestMeasured.mockResolvedValueOnce(null);
    mocks.requestNeural3d.mockResolvedValueOnce(null);
    mocks.extractBlueprint.mockResolvedValueOnce({ ok: false, elapsedMs: 5, error: 'offline' });

    await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          engineMode: 'vision-cad',
          fidelityMode: 'hybrid-1to1',
          allowCloudFallback: true,
          referenceImageDataUrl: 'data:image/jpeg;base64,AAAA',
          rgb: makeRgbPayload(),
          booth: { widthMm: 4000, depthMm: 3000, heightMm: 2800 },
        }),
      }),
    );

    expect(mocks.extractBlueprint).toHaveBeenCalledOnce();
    expect(mocks.extractBlueprint.mock.calls[0]![0]).toMatchObject({
      allowCloudFallback: true,
    });
  });

  it('runs compareModes in a single shared GPU pass and keeps unskinned clean-cad B-Rep editable when skinning fails', async () => {
    mocks.compileServer.mockResolvedValue({
      ok: true,
      engine: 'sculta-worker',
      glbBase64: sampleGlb,
      previewPngBase64: 'iVBORw0KGgoAAAANSUhEUg==',
      manifest: { parts: [], clashCount: 0, overallMm: [4000, 3000, 2800] },
    });
    mocks.requestSkin.mockResolvedValue(null);

    const res = await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          engineMode: 'vision-cad',
          compareModes: ['hybrid-1to1', 'staged-clay', 'clean-cad'],
          stream: true,
          referenceImageDataUrl: 'data:image/jpeg;base64,AAAA',
          rgb: makeRgbPayload(),
          booth: { widthMm: 4000, depthMm: 3000, heightMm: 2800 },
        }),
      }),
    );

    const events = (await res.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; progressPct?: number; payload?: Record<string, any> });
    const result = events.find((e) => e.type === 'result')?.payload;

    expect(result?.ok).toBe(true);
    expect(mocks.requestMeasured).toHaveBeenCalledOnce();
    expect(mocks.requestNeural3d).toHaveBeenCalledOnce();
    expect(mocks.solveMeasured).not.toHaveBeenCalled();
    expect(mocks.verifyMeasured).not.toHaveBeenCalled();

    const pcts = events
      .filter((e) => e.type === 'status' && typeof e.progressPct === 'number')
      .map((e) => e.progressPct!);
    for (let i = 1; i < pcts.length; i++) {
      expect(pcts[i]!).toBeGreaterThanOrEqual(pcts[i - 1]!);
    }

    const cards = result?.compareResults as Array<Record<string, any>>;
    expect(cards).toHaveLength(3);
    expect(cards.every((c) => c.ok)).toBe(true);

    const cleanCard = cards.find((c) => c.mode === 'clean-cad')!;
    expect(cleanCard.previewPngBase64).toBe('iVBORw0KGgoAAAANSUhEUg==');
    expect(cleanCard.payload.neural3dGlbBase64).toBeUndefined();
    expect((cleanCard.payload.notes as string[]).join(' ')).not.toMatch(/Applied studio wood-grain PBR/);
  });

  it('forwards ScultaScriptRejected diagnostics into hybrid-1to1 auto-repair instead of returning null', async () => {
    mocks.compileServer
      .mockRejectedValueOnce(
        new MockScultaScriptRejected(
          "WARN: part 'planter_plinth_3' invalid solid (WT=false CW=false NM=9 B=55)",
        ),
      )
      .mockRejectedValueOnce(new Error('Sculta worker unreachable'));

    let capturedRejected: unknown;
    let capturedTransportError: unknown;
    mocks.runHybrid.mockImplementationOnce(async (_cad, compileWithAssets) => {
      capturedRejected = await compileWithAssets('a = box(100,100,100)', {});
      capturedTransportError = await compileWithAssets('a = box(100,100,100)', {});
      return {
        script: 'HYBRID_REPAIRED',
        params: { W: 4000, D: 3000, H: 2800 },
        sceneSpec: { topology: 'sculpted-shell', sizeMm: { W: 4000, D: 3000, H: 2800 } },
        compiled: {
          ok: true,
          engine: 'sculta-worker',
          glbBase64: sampleGlb,
          manifest: { parts: [], clashCount: 0, overallMm: [4000, 3000, 2800] },
        },
        furniture: [],
        stageLog: [],
        totalParts: 5,
        repairsApplied: 1,
        verified: true,
        clashCount: 0,
        notes: ['repaired'],
      };
    });

    const res = await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          engineMode: 'vision-cad',
          fidelityMode: 'hybrid-1to1',
          referenceImageDataUrl: 'data:image/jpeg;base64,AAAA',
          rgb: makeRgbPayload(),
          booth: { widthMm: 4000, depthMm: 3000, heightMm: 2800 },
        }),
      }),
    );

    const payload = (await res.json()) as Record<string, unknown>;
    expect(payload.ok).toBe(true);
    expect(capturedRejected).toEqual({
      ok: false,
      workerError: "WARN: part 'planter_plinth_3' invalid solid (WT=false CW=false NM=9 B=55)",
    });
    expect(capturedTransportError).toBeNull();
  });
});

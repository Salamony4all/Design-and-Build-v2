import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import { POST } from '../../app/api/models/sculta/route';
import { compileScultaServerRequest } from './compile-sculta-server';
import { compileScultaViaApi, recompileScultaItemNode, rehydrateScultaItemNode } from './compile-sculta-client';
import { buildMultiPartGlbBytes, uint8ToBase64 } from './glb-box-builder';
import { cloneItemMetadataForDuplicate, computeScultaGeometryRevision, hasCurrentCadArtifacts } from './geometry-revision';
import { exportSelectedItem3D, resolveItemGlbBytesForExport } from './model-3d-export';

const nodes = vi.hoisted(() => ({} as Record<string, Record<string, any>>));
vi.mock('design-build-simplified-viewer-shell', () => ({
  getPascalStores: () => ({
    useScene: {
      getState: () => ({
        nodes,
        updateNode(id: string, patch: object) { nodes[id] = { ...nodes[id], ...patch }; },
      }),
    },
  }),
}));
vi.mock('@pascal-app/core', () => ({ ItemNode: {}, sceneRegistry: {} }));
vi.mock('@/harness/ai-scene-install/helpers', () => ({ uid: () => 'item' }));
vi.mock('../furniture/plan-furniture', () => ({ registerManagedGlbBlob: () => 'blob:current' }));
vi.mock('../furniture/architectural-features', () => ({ getActiveArchitecturalFeatures: () => [] }));
vi.mock('../providers/browser-provider-store', () => ({ providerRequestHeaders: () => ({}) }));
vi.mock('../window-pilot/install-pilot-windows', () => ({ isPilotCommercialExcluded: () => false }));

const custom = 'W = 7000\nbody = box(W, 5000, 4000)';
const params = { W: 7000 };
const geometryRevision = computeScultaGeometryRevision({ sourceScript: custom, params, engine: 'sculta-worker' });
const stepBase64 = Buffer.from('ISO-10303-21;').toString('base64');
const svg = '<svg/>';
const bytes = buildMultiPartGlbBytes([
  { name: 'body', centerMm: [0, 0, 2000], sizeMm: [7000, 5000, 4000], colorRgb: [1, 1, 1] },
]);
const glbBase64 = uint8ToBase64(bytes);
const manifest = {
  sourceEngine: 'sculta-worker', overallMm: [7000, 5000, 4000], parts: [{ name: 'body' }], clashCount: 0,
};
const exact = {
  ok: true, engine: 'sculta-worker', script: custom, params, geometryRevision, artifactRevision: geometryRevision,
  glbBase64, stepBase64, svg, manifest, paramSchema: [],
};
const worker = {
  ok: true, glbBase64, stepBase64, svg,
  parts: [{ name: 'body', invariants: {
    bbox_min: [-3500, -2500, 0], bbox_max: [3500, 2500, 4000], size: [7000, 5000, 4000],
    verts: 24, faces: 12, watertight: true, non_manifold_edges: 0, volume: 140e9, surface_area: 166e6,
  } }],
};
const click = vi.fn();
const api = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const metadata = () => nodes.item.metadata.scultaAssembly as ScultaAssemblyMetadata;

beforeEach(() => {
  vi.stubEnv('SCULTA_WORKER_URL', '');
  vi.stubEnv('SCULTA_CLI_PATH', '');
  vi.stubEnv('SCULTA_CLI_AUTO', '');
  vi.stubEnv('SCULTA_WORKER_TOKEN', '');
  vi.stubGlobal('fetch', api.mockReset());
  vi.stubGlobal('document', {
    createElement: () => ({ click: click.mockReset() }),
    body: { appendChild: vi.fn(), removeChild: vi.fn() },
  });
  vi.stubGlobal('window', { setTimeout: (cleanup: () => void) => cleanup() });
  click.mockClear();
  nodes.item = {
    type: 'item', id: 'item', name: 'Original', asset: {},
    metadata: { scultaAssembly: {
      engineVersion: 'sculta-0.4.6', sourceScript: custom, params: { ...params },
      manifest: { ...manifest }, geometryRevision, artifactRevision: geometryRevision, stepBase64, blueprintSvg: svg,
    } },
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Sculta export and recovery integrity', () => {
  it('refuses custom 7000 × 5000 × 4000 models when offline even with an obsolete template ID', async () => {
    for (const templateId of [undefined, 'reception-counter'] as const) {
      const payload = { assemblyId: 'item', script: custom, templateId };
      await expect(compileScultaServerRequest(payload)).rejects.toThrow('unavailable');
      const response = await POST(new NextRequest('http://localhost/api/models/sculta', {
        method: 'POST', body: JSON.stringify(payload),
      }));
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ ok: false });
      api.mockRejectedValueOnce(new Error('offline'));
      await expect(compileScultaViaApi(payload)).rejects.toThrow('offline');
    }
    const actual = await compileScultaServerRequest({ templateId: 'reception-counter', params: { W: 2600 } });
    expect(actual.engine).toBe('parametric-ts');
    expect(actual.manifest.overallMm[0]).toBe(2600);
  });

  it('never installs or downloads a 200 template response instead of the selected custom item', async () => {
    const original = nodes.item;
    api.mockImplementation(async () => Response.json({ ...exact, engine: 'parametric-ts', templateId: 'reception-counter' }));
    await expect(resolveItemGlbBytesForExport(original)).rejects.toThrow(/substitute/);
    await expect(rehydrateScultaItemNode('item', original)).rejects.toThrow(/substitute/);
    await expect(recompileScultaItemNode('item', { script: custom })).rejects.toThrow(/substitute/);
    expect(nodes.item).toBe(original);
    for (const [, request] of api.mock.calls) {
      expect(JSON.parse(String(request?.body))).toMatchObject({ requireSculta: true, script: custom });
    }
  });

  it.each(['step', 'svg'] as const)('uses valid %s offline, bypasses stale and unversioned caches', async (format) => {
    expect(hasCurrentCadArtifacts(metadata())).toBe(true);
    await expect(exportSelectedItem3D('item', format)).resolves.toMatchObject({ bytes: format === 'step' ? 13 : 6 });
    expect(api).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledOnce();
    click.mockClear();
    metadata().params.W = 8000;
    expect(hasCurrentCadArtifacts(metadata())).toBe(false);
    api.mockImplementation(async () => Response.json(exact));
    await expect(exportSelectedItem3D('item', format)).rejects.toThrow(/revision/);
    metadata().params.W = 7000;
    delete metadata().artifactRevision;
    api.mockResolvedValueOnce(Response.json({ ...exact, engine: 'parametric-ts' }));
    await expect(exportSelectedItem3D('item', format)).rejects.toThrow(/substitute/);
    expect(click).not.toHaveBeenCalled();
    await expect(exportSelectedItem3D('item', format)).resolves.toMatchObject({ bytes: format === 'step' ? 13 : 6 });
    expect(click).toHaveBeenCalledOnce();
  });

  it('invalidates GLB and CAD on source changes, and prevents a late result after deletion', async () => {
    nodes.item.asset.src = 'blob:stale';
    metadata().sourceScript += ' | move(0,0,90)';
    api.mockResolvedValueOnce(Response.json(exact));
    await expect(resolveItemGlbBytesForExport(nodes.item)).rejects.toThrow(/revision/);
    expect(api.mock.calls[0][0]).toBe('/api/models/sculta');
    metadata().sourceScript = custom;
    delete metadata().artifactRevision;
    api.mockImplementationOnce(async () => {
      delete nodes.item;
      return Response.json(exact);
    });
    await expect(exportSelectedItem3D('item', 'step')).rejects.toThrow(/changed/);
    expect(click).not.toHaveBeenCalled();
  });

  it.each([{ curvedWallRadiusMm: 2400 }, { basReliefSpec: { reliefDepthMm: 20 } }, { deformedMeshOnly: true }])(
    'blocks flat recovery after deformation %o and preserves the actual surface mesh', async (deformation) => {
      Object.assign(metadata(), deformation);
      // A saved mesh may have its own revision, while old STEP/SVG no longer match.
      metadata().geometryRevision = computeScultaGeometryRevision({ ...metadata(), engine: 'sculta-worker' });
      nodes.item.asset.src = 'blob:finish';
      api.mockResolvedValueOnce(new Response(new Uint8Array(bytes)));
      await expect(resolveItemGlbBytesForExport(nodes.item)).resolves.toEqual(bytes);
      api.mockResolvedValueOnce(new Response('expired', { status: 410 }));
      await expect(resolveItemGlbBytesForExport(nodes.item)).rejects.toThrow(/finished/);
      for (const fmt of ['step', 'svg'] as const) await expect(exportSelectedItem3D('item', fmt)).rejects.toThrow(/unavailable/);
      expect(api.mock.calls.map(([url]) => url)).toEqual(['blob:finish', 'blob:finish']);
      expect(click).not.toHaveBeenCalled();
    });

  it('does not bless cached artifacts when duplicating a stale model', () => {
    metadata().artifactRevision = 'old';
    const copy = cloneItemMetadataForDuplicate(nodes.item.metadata, 'item', 'copy');
    const cloned = copy.scultaAssembly as ScultaAssemblyMetadata;
    expect(cloned.stepBase64).toBeUndefined();
    expect(cloned.blueprintSvg).toBeUndefined();
    expect(cloned.manifest.assemblyId).toBe('copy');
    expect(metadata().stepBase64).toBe(stepBase64);
  });

  it('restores both export formats and does not overwrite an edit made while rehydrating', async () => {
    api.mockResolvedValueOnce(Response.json(exact));
    await expect(rehydrateScultaItemNode('item', nodes.item)).resolves.toBe(true);
    expect(JSON.parse(String(api.mock.calls[0][1]?.body))).toMatchObject({ includeSvg: true, includeStep: true });
    expect(hasCurrentCadArtifacts(metadata())).toBe(true);
    const saved = nodes.item;
    api.mockImplementationOnce(async () => {
      nodes.item = structuredClone(saved);
      metadata().params.W = 7500;
      return Response.json(exact);
    });
    await expect(rehydrateScultaItemNode('item', saved)).resolves.toBe(false);
    expect(metadata().params.W).toBe(7500);
  });
});

describe('Sculta compilation boundary', () => {
  it('compiles the edited width and keeps the expression for the next edit', async () => {
    vi.stubEnv('SCULTA_WORKER_URL', 'http://mock.worker');
    api.mockImplementation(async () => Response.json(worker));
    const source = 'W = 7000  # [1000..12000] mm: Width\npts = [(0,0),(W,0)] + [(W,300)]\nbody = extrude2d(pts, 50)';
    const a = await compileScultaServerRequest({ script: source, includeStep: true, includeSvg: true });
    const b = await compileScultaServerRequest({ script: a.script, params: { W: 8000 }, includeStep: true, includeSvg: true });
    expect(a.script).toBe(source);
    expect(b.script).toContain('[(0,0),(W,0)] + [(W,300)]');
    expect(JSON.parse(String(api.mock.calls[0][1]?.body)).code).toContain('[(0,0),(7000,0),(7000,300)]');
    expect(JSON.parse(String(api.mock.calls[1][1]?.body)).code).toContain('[(0,0),(8000,0),(8000,300)]');
    expect(a.geometryRevision).not.toBe(b.geometryRevision);
    expect(b.artifactRevision).toBe(b.geometryRevision);
    expect(b.manifest.designRevision).toBe(b.geometryRevision);
  });

  it('drops pre-bend artifacts at the server boundary, even when the worker produced them', async () => {
    vi.stubEnv('SCULTA_WORKER_URL', 'http://mock.worker');
    api.mockResolvedValueOnce(Response.json(worker));
    const result = await compileScultaServerRequest({
      script: custom, includeStep: true, includeSvg: true,
      hostWall: { wallId: 'wall', side: 'interior', wallLengthMm: 7600, wallHeightMm: 4000,
        wallThicknessMm: 200, curveOffsetMm: 300, openingsMm: [] },
    });
    expect(result.deformedMeshOnly).toBe(true);
    expect(result.stepBase64).toBeNull();
    expect(result.svg).toBeNull();
    expect(result.artifactRevision).toBeUndefined();
  });

  it('propagates caller cancellation through the worker without invoking fallback', async () => {
    vi.stubEnv('SCULTA_WORKER_URL', 'http://mock.worker');
    const controller = new AbortController();
    api.mockImplementationOnce(async (_, init) => {
      controller.abort(new Error('stage cancelled'));
      init?.signal?.throwIfAborted();
      return Response.json(worker);
    });
    await expect(compileScultaServerRequest({ templateId: 'reception-counter' }, { signal: controller.signal }))
      .rejects.toThrow('stage cancelled');
    expect(api).toHaveBeenCalledOnce();
    expect(api.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});

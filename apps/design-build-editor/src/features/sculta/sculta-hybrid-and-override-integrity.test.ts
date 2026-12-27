import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ScultaAssemblyMetadata } from 'design-build-export-services';
import {
  computeScultaGeometryRevision,
  currentGeometryRevision,
  hasExternalMeshLoad,
  hashGlbOverrideBase64,
  isDeformedMeshOnlySculta,
} from './geometry-revision';
import { tryEditBoothPartInScript } from './booth-geometry-edit';
import { compileScultaServerRequest } from './compile-sculta-server';
import {
  installScultaFloorAssembly,
  installBoothLibraryFurniture,
  recompileScultaItemNode,
  rehydrateScultaItemNode,
} from './compile-sculta-client';
import {
  runBoothDesignCheckAndDevelop,
  runProgressiveScultaPolish,
} from './booth-builder-client';
import { buildMultiPartGlbBytes, uint8ToBase64 } from './glb-box-builder';
import { exportSelectedItem3D, resolveItemGlbBytesForExport } from './model-3d-export';
import { setScultaGlbCacheAdapterForTest } from './sculta-glb-cache';

const nodes = vi.hoisted(() => ({} as Record<string, Record<string, any>>));
const memCache = new Map<string, Uint8Array>();

vi.mock('design-build-simplified-viewer-shell', () => ({
  getPascalStores: () => ({
    useScene: {
      getState: () => ({
        nodes,
        createNodes(ops: Array<{ node: Record<string, any> }>) {
          for (const op of ops) nodes[op.node.id] = op.node;
        },
        updateNode(id: string, patch: object) {
          nodes[id] = { ...nodes[id], ...patch };
        },
        deleteNodes(ids: string[]) {
          for (const id of ids) delete nodes[id];
        },
      }),
    },
  }),
}));

vi.mock('@pascal-app/core', async importOriginal => ({
  ...await importOriginal<typeof import('@pascal-app/core')>(),
  sceneRegistry: {},
}));
vi.mock('@/harness/ai-scene-install/helpers', () => ({ uid: (type:string) => type==='wall'?'wall_test':'hybrid_item' }));
vi.mock('@/harness/ai-scene-install', () => ({ uid: () => 'hybrid_item' }));
vi.mock('../viewer-interaction/scene-history', () => ({ notifySceneMutated: vi.fn() }));
vi.mock('../furniture/plan-furniture', () => ({ registerManagedGlbBlob: () => 'blob:restored' }));
vi.mock('../furniture/architectural-features', () => ({ getActiveArchitecturalFeatures: () => [] }));
vi.mock('../providers/browser-provider-store', () => ({
  PROVIDER_HEADER: 'x-db-provider',
  providerRequestHeaders: () => ({}),
  loadBrowserRegistry: () => ({ providers: [] }),
}));
vi.mock('../window-pilot/install-pilot-windows', () => ({ isPilotCommercialExcluded: () => false }));

const api = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const bytesA = buildMultiPartGlbBytes([
  { name: 'slab', centerMm: [0, 0, 50], sizeMm: [4000, 3000, 100], colorRgb: [0.8, 0.8, 0.8] },
]);
const bytesB = buildMultiPartGlbBytes([
  { name: 'canopy', centerMm: [0, 0, 3000], sizeMm: [4200, 3200, 200], colorRgb: [0.2, 0.2, 0.2] },
]);
const glbA = uint8ToBase64(bytesA);
const glbB = uint8ToBase64(bytesB);
const stepBase64 = Buffer.from('ISO-10303-21;').toString('base64');
const svg = '<svg/>';

const baseCompiled = (script: string, glbBase64 = glbA) => ({
  ok: true as const,
  engine: 'sculta-worker' as const,
  elapsedMs: 10,
  script,
  params: { W: 4000 },
  paramSchema: [],
  glbBase64,
  stepBase64,
  previewPngBase64: null,
  svg,
  projectedViews: { plan: [], front: [], side: [] },
  warnings: [],
  manifest: {
    assemblyId: 'hybrid_item',
    name: 'Test Booth',
    category: 'booth' as const,
    sourceEngine: 'sculta-worker' as const,
    sourceScript: script,
    overallMm: [4000, 3000, 3000] as [number, number, number],
    parts: [],
    contacts: [],
    clashCount: 0,
    warnings: [],
    verified: true,
    createdAt: new Date().toISOString(),
  },
});

beforeEach(() => {
  vi.stubEnv('SCULTA_WORKER_URL', '');
  vi.stubEnv('SCULTA_CLI_PATH', '');
  vi.stubEnv('SCULTA_CLI_AUTO', '');
  vi.stubGlobal('fetch', api.mockReset());
  memCache.clear();
  setScultaGlbCacheAdapterForTest({
    async save(rev, bytes) {
      memCache.set(rev, new Uint8Array(bytes));
      return true;
    },
    async load(rev) {
      const hit = memCache.get(rev);
      return hit ? new Uint8Array(hit) : null;
    },
  });
  for (const key of Object.keys(nodes)) delete nodes[key];
  nodes.lvl_1 = { id: 'lvl_1', type: 'level' };
});

afterEach(() => {
  setScultaGlbCacheAdapterForTest(null);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Hybrid load(...) and overrideGlbBase64 provenance, cache, export, and edit guards', () => {
  it('scales the catalog mesh and places it on the booth level after a rotation',()=>{
    nodes.lvl_second={id:'lvl_second',type:'level'};
    nodes.booth={parentId:'lvl_second'};
    const ids=installBoothLibraryFurniture({boothGroupId:'booth',boothPosition:[2,0,4],boothRotationY:Math.PI/2,
      items:[{id:'screen',slug:'tv-display-65',scale:.8,xMm:1000,yMm:500,zMm:1200,yawDeg:0}]});
    const tv=nodes[ids[0]!];
    expect(tv.parentId).toBe('lvl_second');
    expect(tv.position).toEqual([1.5,1.2,3]);
    expect(tv.asset.scale).toEqual([.8,.8,.8]);
    expect(tv.asset.dimensions[0]).toBeCloseTo(1.16);
  });

  it('converts an isolated part into a native, independently selectable curved glass wall',async()=>{
    const edited='base = box(4000,2000,90)';
    const original=edited+'\nwall = load("wall.glb")';
    await installScultaFloorAssembly({kind:'booth',position:[2,0,4],
      precompiled:{...baseCompiled(original),sourceAssets:{'wall.glb':glbA}}});
    api.mockResolvedValueOnce(Response.json(baseCompiled(edited)));
    await recompileScultaItemNode('hybrid_item',{script:edited,replacement:{
      sourceScript:original,part:{instanceId:'wall',scriptTarget:'wall',partTag:'wall',materialCode:'glass',
        bboxMinMm:[-2000,-300,90],bboxMaxMm:[2000,300,3100]},
      target:{wall:'curvedGlass',thickness:12,rise:440}}});
    expect(nodes.wall_test).toMatchObject({type:'wall',parentId:'lvl_1',material:{preset:'glass'},height:3.1,
      thickness:.012,metadata:{boothGroupId:'hybrid_item'}});
    expect(nodes.wall_test.curveOffset).toBeCloseTo(-.44,2);
    expect(nodes.hybrid_item.metadata.scultaAssembly.sourceScript).toBe(edited);
  });
  it('detects load(...) scripts and meshOverrideHash as deformedMeshOnly without shifting non-override revisions', () => {
    const plainScript = 'W = 4000\nbody = box(W, 3000, 2800)';
    const loadScript = 'W = 4000\nshell = load("canopy_mesh") | remesh(12)';
    expect(hasExternalMeshLoad(plainScript)).toBe(false);
    expect(hasExternalMeshLoad(loadScript)).toBe(true);
    expect(isDeformedMeshOnlySculta({ sourceScript: plainScript })).toBe(false);
    expect(isDeformedMeshOnlySculta({ sourceScript: loadScript })).toBe(true);
    expect(isDeformedMeshOnlySculta({ sourceScript: plainScript, meshOverrideHash: hashGlbOverrideBase64(glbB) })).toBe(true);

    const revPlain1 = computeScultaGeometryRevision({ sourceScript: plainScript, params: { W: 4000 }, engine: 'sculta-worker' });
    const revPlain2 = computeScultaGeometryRevision({
      sourceScript: plainScript,
      params: { W: 4000 },
      engine: 'sculta-worker',
      meshOverrideHash: undefined,
    });
    const revOverride = computeScultaGeometryRevision({
      sourceScript: plainScript,
      params: { W: 4000 },
      engine: 'sculta-worker',
      meshOverrideHash: hashGlbOverrideBase64(glbB),
    });
    expect(revPlain1).toBe(revPlain2);
    expect(revOverride).not.toBe(revPlain1);
  });

  it('marks server compiles carrying binary assets / load(...) as deformedMeshOnly and strips STEP/SVG', async () => {
    vi.stubEnv('SCULTA_WORKER_URL', 'http://mock.worker');
    api.mockResolvedValueOnce(
      Response.json({
        ok: true,
        glbBase64: glbA,
        stepBase64,
        svg,
        parts: [
          {
            name: 'shell',
            invariants: {
              bbox_min: [-2000, -1500, 0],
              bbox_max: [2000, 1500, 3000],
              size: [4000, 3000, 3000],
              verts: 24,
              faces: 12,
              watertight: true,
              non_manifold_edges: 0,
              volume: 1,
              surface_area: 1,
            },
          },
        ],
      }),
    );
    const result = await compileScultaServerRequest({
      script: 'shell = load("mesh_a") | remesh(12)',
      assets: { mesh_a: glbA },
      includeStep: true,
      includeSvg: true,
    });
    expect(result.deformedMeshOnly).toBe(true);
    expect(result.stepBase64).toBeNull();
    expect(result.svg).toBeNull();
    expect(result.artifactRevision).toBeUndefined();
  });

  it('persists hybrid-1to1 and overrideGlbBase64 GLBs in cache, blocks STEP/SVG/script edits, and rehydrates offline', async () => {
    const loadScript = 'W = 4000\nshell = load("canopy_mesh") | remesh(12)';
    const installed = await installScultaFloorAssembly({
      name: 'Hybrid Booth',
      kind: 'booth',
      precompiled: baseCompiled(loadScript, glbA),
    });
    expect(installed).not.toBeNull();
    const meta = nodes.hybrid_item.metadata.scultaAssembly as ScultaAssemblyMetadata;
    expect(meta.deformedMeshOnly).toBe(true);
    expect(meta.meshOverrideHash).toBe(hashGlbOverrideBase64(glbA));
    expect(meta.stepBase64).toBeUndefined();
    expect(meta.blueprintSvg).toBeUndefined();
    expect(meta.artifactRevision).toBeUndefined();

    // Wait one microtask for fire-and-forget cache save.
    await Promise.resolve();
    expect(memCache.has(meta.geometryRevision!)).toBe(true);

    // Rehydration restores cached blob without calling /api/models/sculta
    nodes.hybrid_item.asset.src = 'blob:expired';
    await expect(rehydrateScultaItemNode('hybrid_item', nodes.hybrid_item)).resolves.toBe(true);
    expect(nodes.hybrid_item.asset.src).toBe('blob:restored');
    expect(api).not.toHaveBeenCalled();

    // Expired blob export falls back to cached exact GLB bytes
    api.mockResolvedValueOnce(new Response('expired', { status: 410 }));
    await expect(resolveItemGlbBytesForExport(nodes.hybrid_item)).resolves.toEqual(bytesA);

    // STEP / SVG and script/AI recompilation are rejected honestly
    await expect(exportSelectedItem3D('hybrid_item', 'step')).rejects.toThrow(/unavailable/);
    await expect(exportSelectedItem3D('hybrid_item', 'svg')).rejects.toThrow(/unavailable/);
    await expect(recompileScultaItemNode('hybrid_item', { script: loadScript })).rejects.toThrow(/binary mesh assets/i);
    await expect(recompileScultaItemNode('hybrid_item', { prompt: 'make canopy wider' })).rejects.toThrow(/binary mesh assets/i);
    await expect(
      runProgressiveScultaPolish({
        existingNodeId: 'hybrid_item',
        boothGroupId: 'hybrid_item',
        title: 'Hybrid Booth',
        currentScript: loadScript,
        anchor: {
          mode: 'picked-point',
          label: 'Floor',
          existingWallCount: 0,
          hasSlab: true,
          ceilingHeightMm: 3600,
          availableFloorMm: [8000, 8000],
          centerM: [0, 0],
        },
      }),
    ).rejects.toThrow(/binary mesh assets/i);
    await expect(
      runBoothDesignCheckAndDevelop({ existingNodeId: 'hybrid_item' }),
    ).rejects.toThrow(/binary mesh assets/i);

    // Empty cache returns false cleanly without calling /api/models/sculta
    memCache.clear();
    api.mockClear();
    await expect(rehydrateScultaItemNode('hybrid_item', nodes.hybrid_item)).resolves.toBe(false);
    expect(api).not.toHaveBeenCalled();
  });

  it('repairs a swapped GLB cache entry without changing the saved booth revision or preview', async () => {
    const script = 'wall = load("wall.glb")';
    await installScultaFloorAssembly({
      kind: 'booth',
      stageLog: [{ stage: 'fit', label: 'Fit', partCount: 1, clashCount: 0, verified: false }],
      precompiled: { ...baseCompiled(script), sourceAssets: { 'wall.glb': glbA }, previewPngBase64: 'preview' },
    });
    const metadata = structuredClone(nodes.hybrid_item.metadata);
    expect(metadata.boothProcess.exportStatus).toBe('mesh-only');
    expect(metadata.boothProcess.editHistory[0].summary).not.toMatch(/verified CAD/);
    const revision = metadata.scultaAssembly.geometryRevision;
    memCache.set(revision, bytesB); // valid GLB, wrong model
    api.mockResolvedValueOnce(Response.json(baseCompiled(script)));
    await expect(rehydrateScultaItemNode('hybrid_item', nodes.hybrid_item)).resolves.toBe(true);
    expect(api).toHaveBeenCalledOnce();
    expect(memCache.get(revision)).toEqual(bytesA);
    expect(nodes.hybrid_item.metadata).toEqual(metadata);

    // The saved hash belongs to the old source, so its cached GLB must not be attached.
    nodes.hybrid_item.metadata.scultaAssembly.sourceScript += ' | move(10, 0, 0)';
    nodes.hybrid_item.asset.src = 'blob:expired';
    await expect(rehydrateScultaItemNode('hybrid_item', nodes.hybrid_item)).resolves.toBe(false);
    expect(nodes.hybrid_item.asset.src).toBe('blob:expired');
    expect(api).toHaveBeenCalledOnce();
  });

  it('recovers the exact mesh for export even with a wrong blob and an empty browser cache', async () => {
    const script = 'wall = load("wall.glb") | move(10, 0, 0)';
    const sources = { 'wall.glb': glbB };
    await installScultaFloorAssembly({
      kind: 'booth',
      precompiled: { ...baseCompiled(script), sourceAssets: sources },
    });
    const revision = nodes.hybrid_item.metadata.scultaAssembly.geometryRevision;
    memCache.clear();
    api.mockResolvedValueOnce(new Response(new Uint8Array(bytesB)));
    api.mockResolvedValueOnce(Response.json(baseCompiled(script)));
    await expect(resolveItemGlbBytesForExport(nodes.hybrid_item)).resolves.toEqual(bytesA);
    const request = JSON.parse(String(api.mock.calls[1]?.[1]?.body));
    expect(request).toMatchObject({
      script, assets: sources, requireSculta: true, includeStep: false, includeSvg: false, includePng: false,
    });
    expect(request.params).toBeUndefined();
    expect(memCache.get(revision)).toEqual(bytesA);

    memCache.clear();
    api.mockResolvedValueOnce(new Response('expired', { status: 410 }));
    api.mockResolvedValueOnce(Response.json(baseCompiled(script, glbB)));
    await expect(resolveItemGlbBytesForExport(nodes.hybrid_item)).rejects.toThrow(/revision/);
    expect(memCache.has(revision)).toBe(false);
  });

  it('replays original shared meshes on edit, undo and a cold project reload, and exports the edited GLB', async () => {
    const original = [
      '_shell = load("shared.glb") | remesh(voxel_size=20)',
      'roof = _shell | bisect(normal=(0,0,-1),offset=-2000)',
      'wall = _shell | bisect(normal=(0,0,1),offset=2000)',
    ].join('\n');
    const sources = { 'shared.glb': glbA };
    await installScultaFloorAssembly({
      kind: 'booth',
      precompiled: { ...baseCompiled(original), sourceAssets: { ...sources, 'unused.glb': glbB } },
    });
    const getMeta = () => nodes.hybrid_item.metadata.scultaAssembly as ScultaAssemblyMetadata;
    const first = getMeta();
    expect(first.sourceAssets).toEqual(sources);
    const edited = tryEditBoothPartInScript(original, 'roof', { moveMm: [100, 0, 0] }).script;
    api.mockResolvedValueOnce(Response.json(baseCompiled(edited, glbB)));
    await recompileScultaItemNode('hybrid_item', { script: edited });
    expect(JSON.parse(String(api.mock.calls[0]?.[1]?.body))).toMatchObject({
      script: edited, assets: sources, includeStep: false, includeSvg: false, requireSculta: true,
    });
    const next = getMeta();
    expect(next.sourceAssets).toEqual(sources);
    expect(next.meshOverrideHash).toBe(hashGlbOverrideBase64(glbB));
    expect(next.geometryRevision).toBe(currentGeometryRevision(next));
    expect(next.geometryRevision).not.toBe(first.geometryRevision);
    expect(next.stepBase64).toBeUndefined();
    expect(next.blueprintSvg).toBeUndefined();
    expect(memCache.get(next.geometryRevision!)).toEqual(bytesB);
    api.mockResolvedValueOnce(new Response('expired', { status: 410 }));
    await expect(resolveItemGlbBytesForExport(nodes.hybrid_item)).resolves.toEqual(bytesB);

    // Serialization and a cache miss must still retain the *pre*-remesh input.
    nodes.hybrid_item = JSON.parse(JSON.stringify(nodes.hybrid_item));
    memCache.clear();
    api.mockResolvedValueOnce(Response.json(baseCompiled(edited, glbB)));
    await expect(rehydrateScultaItemNode('hybrid_item', nodes.hybrid_item)).resolves.toBe(true);
    expect(JSON.parse(String(api.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ script: edited, assets: sources });
    expect(memCache.get(getMeta().geometryRevision!)).toEqual(bytesB);

    api.mockResolvedValueOnce(Response.json(baseCompiled(original)));
    await recompileScultaItemNode('hybrid_item', { script: original });
    expect(getMeta().geometryRevision).toBe(first.geometryRevision);
    expect(getMeta().sourceAssets).toEqual(sources);
    api.mockClear();
    await expect(recompileScultaItemNode('hybrid_item', { script: 'x = load("missing.glb")' })).rejects.toThrow(/original binary/);
    await expect(recompileScultaItemNode('hybrid_item', { prompt: 'new parts' })).rejects.toThrow(/original binary/);
    expect(api).not.toHaveBeenCalled();
  });

  it('binds overrideGlbBase64 to geometryRevision and restores overridden GLB instead of plain B-Rep', async () => {
    const plainScript = 'W = 4000\nfloor_plinth = box(W, 3000, 90)';
    await installScultaFloorAssembly({
      name: '1to1 Photo Booth',
      kind: 'booth',
      precompiled: baseCompiled(plainScript, glbA),
      overrideGlbBase64: glbB,
    });
    const meta = nodes.hybrid_item.metadata.scultaAssembly as ScultaAssemblyMetadata;
    const plainRev = computeScultaGeometryRevision({ sourceScript: plainScript, params: { W: 4000 }, engine: 'sculta-worker' });
    expect(meta.deformedMeshOnly).toBe(true);
    expect(meta.meshOverrideHash).toBe(hashGlbOverrideBase64(glbB));
    expect(meta.geometryRevision).not.toBe(plainRev);
    expect(meta.stepBase64).toBeUndefined();
    expect(meta.blueprintSvg).toBeUndefined();

    await Promise.resolve();
    nodes.hybrid_item.asset.src = 'blob:expired';
    api.mockResolvedValueOnce(new Response('expired', { status: 410 }));
    await expect(resolveItemGlbBytesForExport(nodes.hybrid_item)).resolves.toEqual(bytesB);
    expect(api.mock.calls.length).toBe(1);
    expect(api.mock.calls[0]![0]).toBe('blob:expired');
  });

  it('updates Composer copy and resets autoScale/fidelityMode/allowCloudFallback on booth reset', () => {
    const composerSrc = readFileSync(resolve(process.cwd(), 'src/features/conversation/Composer.tsx'), 'utf8');
    const studioSrc = readFileSync(resolve(process.cwd(), 'src/features/sculta/BoothDeterministicStudio.tsx'), 'utf8');
    const routeSrc = readFileSync(resolve(process.cwd(), 'src/app/api/models/sculta/deterministic/route.ts'), 'utf8');

    expect(composerSrc).not.toMatch(/no-AI/i);
    expect(studioSrc).toContain('setAutoScale(true)');
    expect(studioSrc).toContain("setFidelityMode('hybrid-1to1')");
    expect(studioSrc).toContain('setAllowCloudFallback(false)');
    expect(studioSrc).toContain('Allow cloud AI fallback if local GPU worker is offline');
    expect(studioSrc).toContain('abort.current?.abort()');

    const inspectorSrc = readFileSync(resolve(process.cwd(), 'src/features/sculta/BoothProcessInspector.tsx'), 'utf8');
    expect(inspectorSrc).toContain('hasExternalMeshLoad');
    expect(inspectorSrc).toContain('isDeformedMeshOnlySculta');

    expect(routeSrc).toContain('export const maxDuration = 180;');
    expect(routeSrc).toContain('allowCloudFallback: z.boolean().optional()');
    expect(routeSrc).toContain('scriptWithoutOpenings: hybrid.script');
    expect(routeSrc).toContain('const allowCloud = body.allowCloudFallback === true;');
  });
});

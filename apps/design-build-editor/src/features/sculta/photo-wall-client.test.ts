import { expect, it, vi } from 'vitest';
import {
  installScultaWallAddon,
  generateScultaViaApi,
  openSavedPhotoWall,
  recompileScultaItemNode,
  rehydrateScultaItemNode,
} from './compile-sculta-client';

const nodes = vi.hoisted(
  () =>
    ({
      wall: { type: 'wall', parentId: 'level', start: [0, 0], end: [4, 0] },
      level: { type: 'level' },
    }) as Record<string, Record<string, unknown>>,
);
vi.mock('@pascal-app/core', () => ({ ItemNode: { parse: (data: object) => ({ ...data, type: 'item' }) } }));
vi.mock('@/harness/ai-scene-install/helpers', () => ({ uid: () => 'item_test' }));
vi.mock('../furniture/plan-furniture', () => ({ registerManagedGlbBlob: () => 'blob:wall' }));
vi.mock('../furniture/architectural-features', () => ({ getActiveArchitecturalFeatures: () => [] }));
vi.mock('../providers/browser-provider-store', () => ({
  providerRequestHeaders: () => {
    throw new Error('AI provider should be unused');
  },
}));
vi.mock('design-build-simplified-viewer-shell', () => ({
  getPascalStores: () => ({
    useScene: {
      getState: () => ({
        nodes,
        createNodes: ([{ node }]: { node: { id: string } }[]) => {
          nodes[node.id] = node;
        },
        updateNode: (id: string, patch: object) => {
          nodes[id] = { ...nodes[id], ...patch };
        },
      }),
    },
  }),
}));

it('does not replace a failed depth carving with an unrelated template', async () => {
  const generate = () =>
    generateScultaViaApi({
      placement: 'wall-side',
      forceDepthRelief: true,
      referenceImageDataUrl: 'data:image/png;base64,AA==',
    });
  const api = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ok: true, glbBase64: 'AA==', manifest: {} }))
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', api);
  try {
    await expect(generate()).rejects.toThrow('Carving failed');
    await expect(generate()).rejects.toThrow('offline');
  } finally {
    vi.unstubAllGlobals();
  }
});
it('installs on the selected face, saves edits, reloads and replaces photos without calling AI Studio', async () => {
  const photoWall = { version: 1, panels: [], backing: [0, 0, 0] };
  const ref = 'data:image/jpeg;base64,AA==';
  const fetchApi = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('/api/models/sculta/photo-wall');
    const body = JSON.parse(String(init.body));
    expect(body.hostWall.side).toBe('exterior');
    expect(body.hostWall.wallLengthMm).toBe(4000);
    expect(body.prompt).toBeUndefined();
    return Response.json({
      ok: true,
      photoWall: body.photoWall ?? photoWall,
      glbBase64: 'AQ==',
      engine: 'sculta-worker',
      script: 'wall',
      params: body.params ?? { gap: 6 },
      paramSchema: [],
      manifest: { name: 'Wall', overallMm: [4000, 75, 3000] },
    });
  });
  vi.stubGlobal('fetch', fetchApi);
  const payload = (i: number) => JSON.parse(String(fetchApi.mock.calls[i][1].body));
  try {
    const wall = await installScultaWallAddon({
      wallId: 'wall',
      side: 'back',
      photoCad: true,
      referenceImageDataUrl: ref,
    });
    expect(wall?.nodeId).toBe('item_test');
    expect(payload(0).referenceImageDataUrl).toBe(ref);
    expect(nodes.item_test.metadata).toMatchObject({
      scultaAssembly: { photoWall, referenceImageDataUrl: ref },
    });
    await recompileScultaItemNode('item_test', { params: { gap: 12 } });
    expect(payload(1)).toMatchObject({ params: { gap: 12 }, photoWall });
    expect(payload(1).referenceImageDataUrl).toBeUndefined();
    await rehydrateScultaItemNode('item_test', JSON.parse(JSON.stringify(nodes.item_test)));
    expect(payload(2)).toMatchObject({ params: { gap: 12 }, photoWall });
    await recompileScultaItemNode('item_test', { referenceImageDataUrl: ref + 'A' });
    expect(payload(3).photoWall).toBeUndefined();
    expect(payload(3).referenceImageDataUrl).toBe(ref + 'A');
    const before = nodes.item_test;
    const opts = {
      wallId: 'wall',
      side: 'back' as const,
      photoWall,
      referenceImageDataUrl: ref,
      params: { slats1: 12 },
    };
    expect(await installScultaWallAddon({ ...opts, isCurrent: () => false })).toBeNull();
    expect(payload(4)).toMatchObject({ photoWall, params: { slats1: 12 } });
    expect(payload(4).referenceImageDataUrl).toBeUndefined();
    expect(nodes.item_test).toBe(before);
    const pending = installScultaWallAddon(opts);
    nodes.wall.end = [5, 0];
    await expect(pending).rejects.toThrow('Wall or openings changed');
    nodes.wall.end = [4, 0];
    expect(nodes.item_test).toBe(before);
    fetchApi.mockResolvedValueOnce(
      Response.json({ ok: false, error: 'Worker unavailable' }, { status: 503 }),
    );
    await expect(recompileScultaItemNode('item_test', { params: { gap: 8 } })).rejects.toThrow(
      'Worker unavailable',
    );
    expect(nodes.item_test).toBe(before);

    const session = openSavedPhotoWall('item_test');
    const edited = {
      ...photoWall,
      panels: [{ left: 0.1, right: 0.7, top: 0, bottom: 1, depth: 0.6, color: [1, 0, 0], slats: 0 }],
    };
    const changes = {
      expectedNode: session.node,
      expectedWall: session.revision,
      photoWall: edited,
      params: { slats1: 8 },
    };
    const index = fetchApi.mock.calls.length;
    await recompileScultaItemNode('item_test', changes);
    expect(payload(index).photoWall).toEqual(edited);
    expect(payload(index).params).toEqual(changes.params);
    expect(payload(index).referenceImageDataUrl).toBeUndefined();
    expect(nodes.item_test.metadata).toMatchObject({
      scultaAssembly: { photoWall: edited, referenceImageDataUrl: ref + 'A' },
    });
    await expect(recompileScultaItemNode('item_test', changes)).rejects.toThrow('reopen');
    const saving = recompileScultaItemNode('item_test', { photoWall: edited });
    const newer = { ...nodes.item_test, name: 'Newer edit' };
    nodes.item_test = newer;
    await expect(saving).rejects.toThrow('assembly changed');
    expect(nodes.item_test).toBe(newer);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps elevated GLB coordinates relative to the wall origin across installation, edits and reload', async () => {
  const photoWall = {
    version: 1,
    backing: [1, 1, 1],
    preservePaint: true,
    panels: [],
    shapes: [
      {
        points: [
          [0.2, 0.1],
          [0.4, 0.3],
          [0.2, 0.5],
        ],
        color: [1, 0, 0],
        depth: 1,
      },
    ],
  };
  vi.stubGlobal('fetch', async () =>
    Response.json({
      ok: true,
      photoWall,
      glbBase64: 'AQ==',
      engine: 'sculta-worker',
      script: 'wall',
      params: { MOUNT_Z: 1500 },
      paramSchema: [],
      wallMountBackOffsetMm: 0,
      manifest: { name: 'Art', overallMm: [800, 28, 1200] },
    }),
  );
  try {
    const check = () => expect(nodes.item_test.position).toEqual([2, 0, expect.any(Number)]);
    await installScultaWallAddon({ wallId: 'wall', photoWall });
    check();
    await recompileScultaItemNode('item_test', { photoWall });
    check();
    await rehydrateScultaItemNode('item_test', nodes.item_test);
    check();
  } finally {
    vi.unstubAllGlobals();
  }
});

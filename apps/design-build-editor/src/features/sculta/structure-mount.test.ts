import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { structureCad } from './structure-cad';
import { extractHostWallContext } from './wall-context';
import { previewStructureMount, structureHostSize, type StructureMount } from './structure-mount';
import {
  compileStructurePreview,
  getStructureAddon,
  recompileScultaItemNode,
  rehydrateScultaItemNode,
  saveStructureAddon,
} from './compile-sculta-client';

const nodes = vi.hoisted(() => ({} as Record<string, any>));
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
vi.mock('@/harness/ai-scene-install/helpers', () => ({ uid: () => 'item_structure' }));
vi.mock('../furniture/plan-furniture', () => ({ registerManagedGlbBlob: () => 'blob:structure' }));
vi.mock('../furniture/architectural-features', () => ({ getActiveArchitecturalFeatures: () => [] }));
vi.mock('../providers/browser-provider-store', () => ({ providerRequestHeaders: () => ({}) }));

const design = { kind: 'shell' as const, params: { W: 1600, H: 2000, D: 900 } };
const mount: StructureMount = { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 };
const options = { hostId: 'item_host', design, mount };
const success = () =>
  Response.json({
    ok: true,
    engine: 'sculta-worker',
    glbBase64: 'AA==',
    stepBase64: 'AQ==',
    manifest: { overallMm: [1600, 900, 2000], name: 'Shell', parts: [] },
  });
const api = vi.fn(async (_url: string, _request: RequestInit) => success());

beforeEach(() => {
  for (const id of Object.keys(nodes)) delete nodes[id];
  nodes.level = { type: 'level' };
  nodes.item_host = {
    type: 'item',
    parentId: 'level',
    position: [1, 0, 1],
    rotation: [0, Math.PI / 2, 0],
    asset: { dimensions: [1, 1, 1], surface: { height: 0.8 } },
    scale: [2, 1.5, 1],
  };
  nodes.wall = { type: 'wall', parentId: 'level', start: [0, 0], end: [4, 0], thickness: 0.2 };
  vi.stubGlobal('fetch', api);
  api.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

it('places against scaled host bounds in local axes and detects other rotated scene items', () => {
  expect(structureHostSize(nodes, 'item_host')).toEqual({ width: 2000, height: 1500, depth: 1000 });
  const preview = (face: StructureMount['face']) =>
    previewStructureMount(nodes, 'item_host', design, { ...mount, face });
  expect(preview('front').position).toEqual([0, 0, 0.5]);
  expect(preview('back').position[2]).toBe(-0.5);
  expect(preview('top').position[1]).toBeCloseTo(1.2);
  expect(preview('surround').position[2]).toBe(-0.45);
  nodes.obstacle = {
    type: 'item',
    parentId: 'level',
    name: 'Desk',
    position: [2, 0, 1],
    asset: { dimensions: [0.4, 1, 0.4] },
  };
  expect(preview('front').warnings.join(' ')).toContain('Desk');
  expect(preview('back').warnings.join(' ')).not.toContain('Desk');
});

it('mirrors back-face offsets for wall openings and uses the true back-plane pivot', async () => {
  nodes.door = { type: 'door', parentId: 'wall', position: [1, 1, 0], width: 0.8 };
  const back = { ...mount, face: 'back' as const, offsetXmm: 1000 };
  const view = previewStructureMount(nodes, 'wall', design, back);
  expect(view.position).toEqual([1, 0, -0.1]);
  expect(view.warnings.join(' ')).toContain('door');
  expect(previewStructureMount(nodes, 'wall', design, { ...back, face: 'front' }).warnings.join(' ')).not.toContain(
    'door',
  );
  const { nodeId } = await saveStructureAddon({ hostId: 'wall', design, mount: back });
  expect(nodes[nodeId]).toMatchObject({
    parentId: 'level',
    wallId: 'wall',
    wallT: 0.25,
    side: 'back',
    asset: { attachTo: 'wall-side' },
  });
});

it('applies the forward D/2 pivot shift to other structure add-ons during SAT overlap checks', () => {
  // Existing structure add-on mounted on the BACK face of the wall (projects from z = -0.1 to z = -1.0)
  nodes.other_back = {
    type: 'item',
    parentId: 'level',
    name: 'Back Shell',
    position: [2, 0, -0.1],
    rotation: [0, Math.PI, 0],
    asset: { dimensions: [1.6, 2, 0.9] },
    metadata: {
      structureAddon: {
        hostId: 'wall',
        design,
        mount: { face: 'back', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
      },
    },
  };
  // A front-face structure (z = +0.1 to +1.0) must NOT falsely overlap the back-face structure
  const frontView = previewStructureMount(nodes, 'wall', design, { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 });
  expect(frontView.warnings.join(' ')).not.toContain('Back Shell');

  // An adjacent structure add-on on the SAME front face projecting forward into our footprint MUST warn
  nodes.other_front = {
    type: 'item',
    parentId: 'level',
    name: 'Front Canopy',
    position: [2.6, 0, 0.1],
    rotation: [0, 0, 0],
    asset: { dimensions: [1.6, 2, 0.9] },
    metadata: {
      structureAddon: {
        hostId: 'wall',
        design: { kind: 'canopy', params: { W: 1600, H: 2000, D: 900 } },
        mount: { face: 'front', offsetXmm: 600, offsetYmm: 0, offsetZmm: 0 },
      },
    },
  };
  const overlapView = previewStructureMount(nodes, 'wall', design, { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 });
  expect(overlapView.warnings.join(' ')).toContain('Front Canopy');

  // Shifted clear along the wall (center at x = 0.8 vs x = 2.6, half-widths 0.8 + 0.8 = 1.6 < 1.8) must NOT warn
  const clearView = previewStructureMount(nodes, 'wall', design, { face: 'front', offsetXmm: -1200, offsetYmm: 0, offsetZmm: 0 });
  expect(clearView.warnings.join(' ')).not.toContain('Front Canopy');
});

it('uses the matching face arc length on curved walls and clamps wallT to [0, 1]', async () => {
  nodes.curved_wall = {
    type: 'wall',
    parentId: 'level',
    start: [0, 0],
    end: [4, 0],
    thickness: 0.4,
    curveOffset: 0.8,
  };
  const frontSize = structureHostSize(nodes, 'curved_wall', 'front')!;
  const backSize = structureHostSize(nodes, 'curved_wall', 'back')!;
  const backWall = extractHostWallContext('curved_wall', nodes, 'back')!;
  expect(backSize.width).toBe(backWall.context.wallLengthMm);
  expect(backSize.width).toBeGreaterThan(frontSize.width);

  // Back-face save uses back arc length for wallT
  const { nodeId } = await saveStructureAddon({
    hostId: 'curved_wall',
    design,
    mount: { face: 'back', offsetXmm: 1000, offsetYmm: 0, offsetZmm: 0 },
  });
  expect(nodes[nodeId].side).toBe('back');
  expect(nodes[nodeId].wallT).toBeCloseTo(0.5 - 1000 / backWall.context.wallLengthMm, 6);

  // Extreme positive / negative offsets clamp wallT strictly within [0, 1]
  await saveStructureAddon({
    hostId: 'curved_wall',
    itemId: nodeId,
    design,
    mount: { face: 'back', offsetXmm: 9000, offsetYmm: 0, offsetZmm: 0 },
  });
  expect(nodes[nodeId].wallT).toBe(0);

  await saveStructureAddon({
    hostId: 'curved_wall',
    itemId: nodeId,
    design,
    mount: { face: 'front', offsetXmm: 9000, offsetYmm: 0, offsetZmm: 0 },
  });
  expect(nodes[nodeId].wallT).toBe(1);
});

it('resolves CAD defaults for surround clearances on canopy (posts & rails) and shell (trough & shoulder)', () => {
  // item_host scaled size is { width: 2000, height: 1500, depth: 1000 }
  const surround = { face: 'surround' as const, offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 };

  // Canopy with default T=48, WAVE=320, RADIUS=480 -> post=96, rise=288, railClearance = H - 288 - 320 - 96 = H - 704
  // At H=2200, railClearance = 1496 < 1500 -> warns even though H - T = 2152 > 1500
  const tightCanopyHeight = previewStructureMount(
    nodes,
    'item_host',
    { kind: 'canopy', params: { W: 2400, D: 1200, H: 2200 } },
    surround,
  );
  expect(tightCanopyHeight.warnings.join(' ')).toContain('fit inside');

  // At H=2300, railClearance = 1596 >= 1500 and W - 2*post = 2400 - 192 = 2208 >= 2000 -> clears cleanly
  const clearCanopy = previewStructureMount(
    nodes,
    'item_host',
    { kind: 'canopy', params: { W: 2400, D: 1200, H: 2300 } },
    surround,
  );
  expect(clearCanopy.warnings.join(' ')).not.toContain('fit inside');

  // Narrowing width so 2*T posts (96mm each) clip the 2000mm host (W=2150 -> inner=1958 < 2000) -> warns
  const tightCanopyPosts = previewStructureMount(
    nodes,
    'item_host',
    { kind: 'canopy', params: { W: 2150, D: 1200, H: 2300 } },
    surround,
  );
  expect(tightCanopyPosts.warnings.join(' ')).toContain('fit inside');

  // Shell with default T=260, WAVE=220, RADIUS=480:
  // At W=2800, H=1950 -> trough = 1950 - 220 - 260 = 1470 < 1500 -> warns (even though H - T = 1690)
  const tightShellTrough = previewStructureMount(
    nodes,
    'item_host',
    { kind: 'shell', params: { W: 2800, D: 1200, H: 1950 } },
    surround,
  );
  expect(tightShellTrough.warnings.join(' ')).toContain('fit inside');

  // At W=2800, H=2050 -> trough=1570 >= 1500, but at host corner (x=1000 > a=660) shoulder drops by ~141mm -> 1429 < 1500 -> warns
  const tightShellShoulder = previewStructureMount(
    nodes,
    'item_host',
    { kind: 'shell', params: { W: 2800, D: 1200, H: 2050 } },
    surround,
  );
  expect(tightShellShoulder.warnings.join(' ')).toContain('fit inside');

  // At W=2800, H=2200 -> corner clearance ~1579 >= 1500 -> clears cleanly
  const clearShell = previewStructureMount(
    nodes,
    'item_host',
    { kind: 'shell', params: { W: 2800, D: 1200, H: 2200 } },
    surround,
  );
  expect(clearShell.warnings.join(' ')).not.toContain('fit inside');
});

it('creates an editable child, preserves the host, recompiles and rehydrates from the saved design', async () => {
  const original = structuredClone(nodes.item_host);
  const { nodeId } = await saveStructureAddon(options);
  expect(nodes.item_host).toEqual(original);
  expect(nodes[nodeId]).toMatchObject({
    parentId: 'item_host',
    asset: { dimensions: [1.6, 2, 0.9] },
    metadata: { scultaAssembly: { sourceScript: structureCad(design).script, stepBase64: 'AQ==' } },
  });
  expect(nodes[nodeId].asset.attachTo).toBeUndefined();
  await saveStructureAddon({ ...options, itemId: nodeId, mount: { ...mount, face: 'top' } });
  await recompileScultaItemNode(nodeId, { params: { W: 1900 } });
  expect(getStructureAddon(nodeId)?.design.params.W).toBe(1900);
  expect(getStructureAddon(nodeId)?.mount.face).toBe('top');
  nodes[nodeId] = JSON.parse(JSON.stringify(nodes[nodeId]));
  await rehydrateScultaItemNode(nodeId, nodes[nodeId]);
  expect(JSON.parse(String(api.mock.calls.at(-1)?.[1].body)).script).toBe(
    structureCad(getStructureAddon(nodeId)!.design).script,
  );
  await expect(recompileScultaItemNode(nodeId, { script: 'other' })).rejects.toThrow('structure controls');
  await expect(saveStructureAddon({ ...options, itemId: 'item_host' })).rejects.toThrow('original host');
});

it('blocks late writes on cancellation or host changes and supports AbortSignal on preview compiles', async () => {
  let active = true;
  const pending = saveStructureAddon({ ...options, isCurrent: () => active });
  active = false;
  await expect(pending).rejects.toThrow('cancelled');
  const stale = saveStructureAddon(options);
  nodes.item_host = { ...nodes.item_host, position: [5, 0, 0] };
  await expect(stale).rejects.toThrow('changed');
  expect(nodes.item_structure).toBeUndefined();

  // Pre-aborted signal rejects before making any network call
  const preAborted = new AbortController();
  preAborted.abort();
  api.mockClear();
  await expect(compileStructurePreview(design, { signal: preAborted.signal })).rejects.toThrow();
  expect(api).not.toHaveBeenCalled();

  // In-flight abort forwards AbortSignal to fetch and stops watertightness retries
  const controller = new AbortController();
  api.mockImplementationOnce(async (_url, req) => {
    expect(req.signal).toBe(controller.signal);
    controller.abort();
    return Response.json({ ok: true, engine: 'parametric-ts', workerError: 'WT=BAD' });
  });
  await expect(compileStructurePreview(design, { signal: controller.signal })).rejects.toThrow();
  expect(api).toHaveBeenCalledTimes(1);
});

it('rejects template fallback, retries shell tessellation and records the exact successful script', async () => {
  api.mockResolvedValueOnce(Response.json({ ok: true, engine: 'parametric-ts', manifest: {}, glbBase64: 'AA==' }));
  await expect(compileStructurePreview(design)).rejects.toThrow('CAD worker');
  api.mockResolvedValueOnce(Response.json({ ok: true, engine: 'parametric-ts', workerError: 'WT=BAD' }));
  const { nodeId } = await saveStructureAddon(options);
  expect(nodes[nodeId].metadata.scultaAssembly.sourceScript).toBe(structureCad(design, 11).script);
  await rehydrateScultaItemNode(nodeId, nodes[nodeId]);
  expect(JSON.parse(String(api.mock.calls.at(-1)?.[1].body)).script).toBe(structureCad(design, 11).script);
});

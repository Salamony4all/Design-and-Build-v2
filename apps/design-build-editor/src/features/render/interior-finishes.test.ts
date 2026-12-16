import * as THREE from 'three';
import { beforeEach, expect, it, vi } from 'vitest';
import { captureBeautyPass } from './capture-view';
import { contactShadowMap, stageFloor, type SurfaceNode } from './interior-finishes';

const registry = new Map<string, THREE.Object3D>();
const nodes: Record<string, SurfaceNode> = {};
vi.mock('design-build-simplified-viewer-shell', () => ({
  getPascalStores: () => ({ useScene: { getState: () => ({ nodes }) }, sceneRegistry: { nodes: registry } }),
}));
vi.mock('../furniture/architectural-features', () => ({
  getActiveArchitecturalFeatures: () => ({ ceilings: [], wallCladdings: [], glazingExecutions: [], slabFinishes: [] }),
}));
vi.mock('../furniture/product-cards', () => ({
  isProductCardMesh: () => false, hideProductCardsForCapture: () => () => {},
}));

beforeEach(() => {
  registry.clear();
  for (const key of Object.keys(nodes)) delete nodes[key];
});

function room() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(75, 2, 0.1, 200);
  camera.position.set(0, 1.6, 1);
  const wall = new THREE.Mesh(new THREE.BoxGeometry(6, 3, 0.1));
  wall.position.set(0, 1.5, -2);
  const slab = new THREE.Group();
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(6, 4).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial());
  surface.userData.slotId = 'surface';
  const side = new THREE.Mesh(new THREE.BoxGeometry(6, 0.1, 4));
  side.userData.slotId = 'side';
  slab.add(surface, side);
  scene.add(wall, slab);
  scene.updateMatrixWorld(true);
  registry.set('wall', wall);
  registry.set('slab', slab);
  nodes.wall = { id: 'wall', type: 'wall' };
  nodes.slab = { id: 'slab', type: 'slab', materialPreset: 'parquet' };
  const render = vi.fn();
  const gl = { render, domElement: { clientWidth: 1280, clientHeight: 640, toDataURL: () => 'x'.repeat(2200) } };
  const handle = { scene, camera, gl } as unknown as Parameters<typeof captureBeautyPass>[0];
  return { scene, surface, side, render, handle };
}

it.each(['oak', 'carpet', 'stone'] as const)('captures the %s floor and ceiling then restores the actual room', floor => {
  const { scene, surface, side, handle, render } = room();
  const original = surface.material;
  const geometry = surface.geometry;
  const trim = side.material;
  const disposed = vi.fn();
  render.mockImplementation(() => {
    const cap = scene.getObjectByName('db-capture-ceiling') as THREE.Mesh;
    expect(cap.position.y).toBeCloseTo(3, 2);
    expect(surface.material.map?.wrapS).toBe(THREE.RepeatWrapping);
    expect(surface.geometry.attributes.position.array).toEqual(geometry.attributes.position.array);
    expect(side.material).toBe(trim);
    surface.material.map!.addEventListener('dispose', disposed);
  });
  const capture = captureBeautyPass(handle, { frameBuilding: false, ceiling: true, floor, furniture: true });
  expect(render).toHaveBeenCalledOnce();
  expect(capture.ceilingInView).toBe(true);
  expect(capture.architectural?.slabFinishes?.[0].slabId).toBe('render-floor');
  expect(surface.material).toBe(original);
  expect(surface.geometry).toBe(geometry);
  expect(scene.children).toHaveLength(2);
  expect(disposed).toHaveBeenCalledOnce();
});

it('restores materials, guides and light rig even if the renderer throws', () => {
  const { scene, surface, handle, render } = room();
  const guide = new THREE.Group();
  nodes.guide = { id: 'guide', type: 'guide' };
  registry.set('guide', guide);
  scene.add(guide);
  const original = surface.material;
  render.mockImplementation(() => {
    expect(guide.visible).toBe(false);
    throw Error('test interruption');
  });
  expect(() => captureBeautyPass(handle, { frameBuilding: false, ceiling: true, floor: 'oak' })).toThrow('test interruption');
  expect(guide.visible).toBe(true);
  expect(surface.material).toBe(original);
  expect(scene.children).toHaveLength(3);
});

it('preserves assigned floors, painted slots, existing ceilings and the as-modelled option', () => {
  const { surface, handle } = room();
  const original = surface.material;
  nodes.ceiling = { id: 'ceiling', type: 'ceiling' };
  registry.set('ceiling', new THREE.Group());
  const result = captureBeautyPass(handle, { ceiling: true, frameBuilding: false, floor: 'model' });
  expect(result.ceilingInView).toBe(false);
  expect(stageFloor('oak', [nodes.slab], registry, new Set(['slab'])).preset).toBeUndefined();
  for (const changes of [{ slots: { surface: 'library:marble' } }, { materialPreset: 'concrete' },
    { material: { color: '#fff' } }, { metadata: { manualSlabTreatment: {} } }]) {
    expect(stageFloor('carpet', [{ ...nodes.slab, ...changes }], registry, new Set()).preset).toBeUndefined();
  }
  expect(surface.material).toBe(original);
});

it('softens contact shadows to zero at each edge', () => {
  const map = contactShadowMap();
  const { data, width } = map.image;
  if (!data) throw new Error('Missing texture data');
  const alpha = (x: number, y: number) => data[4 * (y * width + x) + 3];
  expect(alpha(32, 32)).toBeGreaterThan(250);
  for (const [x, y] of [[0,32], [32,0], [63,32], [32,63]]) expect(alpha(x, y)).toBe(0);
  map.dispose();
});

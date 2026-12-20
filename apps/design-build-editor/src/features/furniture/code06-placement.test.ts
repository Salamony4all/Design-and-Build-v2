import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { POST } from '@/app/api/extraction/mupdf/route';
import {
  disposePlanFurnitureAssets,
  installPlanFurniture,
  planFurnitureNodes,
  removePlanFurniture,
  type PlanFurniturePiece,
} from './plan-furniture';

const scene = vi.hoisted(() => {
  const nodes: Record<string, unknown> = { officeLevel: { type: 'level' } };
  return {
    nodes,
    createNodes(ops: { node: { id: string } }[]) {
      for (const { node } of ops) nodes[node.id] = node;
    },
    deleteNodes(ids: string[]) {
      for (const id of ids) delete nodes[id];
    },
    updateNode: vi.fn(),
    markDirty: vi.fn(),
  };
});

vi.mock('./product-cards', () => ({
  disposeProductCutouts: vi.fn(),
  loadProductCutouts: vi.fn(),
  hasProductPhoto: () => false,
}));
vi.mock('./custom-glb-store', () => ({ ensureCustomGlbModelsLoaded: async () => [] }));
vi.mock('@pascal-app/core', () => ({
  ItemNode: { parse: (value: object) => ({ ...value, type: 'item' }) },
}));
vi.mock('@/harness/ai-scene-install/helpers', () => {
  let seq = 0;
  return { uid: (prefix: string) => prefix + '_' + ++seq };
});
vi.mock('design-build-simplified-viewer-shell', () => ({
  getPascalStores: () => ({
    useScene: { getState: () => scene },
    sceneRegistry: { nodes: new Map() },
    useViewer: { getState: () => ({ bumpGeometryRevision: vi.fn() }) },
  }),
}));

async function verifyWardrobes(pieces: PlanFurniturePiece[]) {
  const installed = planFurnitureNodes();
  expect(installed.size).toBe(24);
  expect(Object.keys(scene.nodes)).toHaveLength(25); // level plus one item per bay
  const positions = new Set<string>();
  for (const piece of pieces) {
    const node = installed.get(piece.id)!.node;
    expect(node.metadata).toMatchObject({ geometrySpec: { subtype: 'wardrobe' }, facingBy: 'door-swing' });
    expect(node.position).toEqual([piece.centerM.x, 0, piece.centerM.y]);
    positions.add(JSON.stringify(node.position));

    const src = (node.asset as { src: string }).src;
    const glb = await new GLTFLoader().parseAsync(await (await fetch(src)).arrayBuffer(), '');
    glb.scene.rotation.fromArray(node.rotation as [number, number, number]);
    glb.scene.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(glb.scene);
    expect(bounds.max.x - bounds.min.x).toBeCloseTo(piece.widthM, 2);
    // Check the exported door panels themselves, independently of facing metadata.
    const front = piece.centerM.y < 13 ? -1 : 1;
    const leaves: THREE.Box3[] = [];
    glb.scene.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const box = new THREE.Box3().setFromObject(child);
      if (box.max.y - box.min.y > 1.8 && box.max.z - box.min.z < 0.04) leaves.push(box);
    });
    expect(leaves).toHaveLength(2);
    for (const box of leaves) expect(front * box.getCenter(new THREE.Vector3()).z).toBeGreaterThan(0.27);
  }
  expect(positions.size).toBe(24);
}

it('installs and reinstalls the 24 CODE_06 wardrobe bays with both leaves facing the room', async () => {
  const pdf = readFileSync(new URL('../../../public/CODE_06.pdf', import.meta.url));
  const response = await POST(
    new NextRequest('http://localhost/api/extraction/mupdf?furniture=on&stream=false', {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: pdf,
    }),
  );
  expect(response.status).toBe(200);
  const pieces: PlanFurniturePiece[] = (await response.json()).furniture.pieces;
  const wardrobes = pieces.filter((p) => p.subtype === 'wardrobe');
  expect(wardrobes).toHaveLength(24);
  expect(pieces.filter((p) => p.kind === 'desk' || p.subtype === 'dining-table')).toHaveLength(0);
  const serialized = JSON.stringify({ pieces: wardrobes });

  vi.stubGlobal(
    'FileReader',
    class {
      result?: ArrayBuffer;
      onloadend?: () => void;
      async readAsArrayBuffer(blob: Blob) {
        this.result = await blob.arrayBuffer();
        this.onloadend?.();
      }
    },
  );
  try {
    for (const plan of [{ pieces: wardrobes }, JSON.parse(serialized)]) {
      expect(await installPlanFurniture(plan)).toEqual({ installed: 24 });
      await verifyWardrobes(plan.pieces);
    }
  } finally {
    removePlanFurniture();
    disposePlanFurnitureAssets();
    vi.unstubAllGlobals();
  }
}, 60000);

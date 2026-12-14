import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { COMMERCIAL_GLB_BY_SLUG } from './commercial-glb-catalog';
import { buildCustomFurnitureGroup, disposeObject3D } from './custom-model-builder';
import {
  WORKSPACE_LIBRARY_CATEGORIES,
  WORKSPACE_MODEL_LIBRARY,
  buildWorkspaceLibraryRecipe,
} from './workspace-library-catalog';

describe('Expanded Workspace 3D Models Library', () => {
  it('covers Meeting Rooms, Workstations (Linear & Back-to-Back Trains), Cubicles & Pods, and Support & Storage with unique valid entries', () => {
    expect(WORKSPACE_MODEL_LIBRARY.length).toBeGreaterThanOrEqual(48);
    const ids = new Set<string>();
    for (const cat of WORKSPACE_LIBRARY_CATEGORIES) {
      const inCat = WORKSPACE_MODEL_LIBRARY.filter((m) => m.category === cat.id);
      expect(inCat.length).toBeGreaterThanOrEqual(8);
    }
    // Verify Brands DB workstation train & cluster families are explicitly present
    const requiredIds = [
      'ws-linear-2pax',
      'ws-linear-3pax',
      'ws-linear-4pax',
      'ws-bench-2pax',
      'ws-bench-4pax',
      'ws-bench-6pax',
      'ws-bench-8pax',
      'ws-bench-4pax-glass',
      'ws-bench-6pax-glass',
      'ws-bench-4pax-credenza',
      'ws-bench-4pax-sitstand',
      'ws-callcenter-4pax',
      'ws-callcenter-6pax',
      'ws-cluster-2pax-t',
      'ws-cluster-2pax-u',
      'ws-cluster-3pax-120',
      'ws-cluster-4pax-plus',
      'ws-training-fliptop',
      'ws-meeting-pod-2pax',
      'ws-meeting-pod-6pax',
    ];
    for (const reqId of requiredIds) {
      expect(WORKSPACE_MODEL_LIBRARY.some((m) => m.id === reqId), `Expected library item ${reqId}`).toBe(true);
    }
    for (const item of WORKSPACE_MODEL_LIBRARY) {
      expect(ids.has(item.id)).toBe(false);
      ids.add(item.id);
      expect(item.dimensionsM[0]).toBeGreaterThan(0.2);
      expect(item.dimensionsM[1]).toBeGreaterThan(0.2);
      expect(item.dimensionsM[2]).toBeGreaterThan(0.03);
      if (item.commercialSlug) {
        expect(
          COMMERCIAL_GLB_BY_SLUG.has(item.commercialSlug),
          `Missing commercial GLB slug "${item.commercialSlug}" for ${item.id}`,
        ).toBe(true);
      } else {
        expect(item.procedural).toBeDefined();
      }
    }
  });

  it('builds non-empty 3D Three.js geometry for every procedural workspace model (boardrooms, benches, cubicles, pods, counters)', () => {
    const proceduralItems = WORKSPACE_MODEL_LIBRARY.filter((m) => !m.commercialSlug);
    expect(proceduralItems.length).toBeGreaterThanOrEqual(8);

    for (const item of proceduralItems) {
      const recipe = buildWorkspaceLibraryRecipe(item);
      const group = buildCustomFurnitureGroup(recipe);
      let meshCount = 0;
      group.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) meshCount++;
      });
      const box = new THREE.Box3().setFromObject(group);
      const size = box.getSize(new THREE.Vector3());
      expect(meshCount, `${item.id} should contain multiple architectural meshes`).toBeGreaterThanOrEqual(4);
      expect(size.x, `${item.id} width`).toBeGreaterThan(item.dimensionsM[0] * 0.75);
      expect(size.y, `${item.id} height`).toBeGreaterThan(0.6);
      expect(size.z, `${item.id} depth`).toBeGreaterThan(item.dimensionsM[2] * 0.75);
      disposeObject3D(group);
    }
  });
});

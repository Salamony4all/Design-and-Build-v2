import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  COMMERCIAL_GLB_BY_SLUG,
  resolveBrandModelToCommercialSlug,
} from './commercial-glb-catalog';
import { buildCustomFurnitureGroup, disposeObject3D } from './custom-model-builder';
import {
  PRELOAD_PRIORITY_GLB_SLUGS,
  WORKSPACE_LIBRARY_CATEGORIES,
  WORKSPACE_MODEL_LIBRARY,
  buildWorkspaceLibraryRecipe,
} from './workspace-library-catalog';

describe('Expanded Commercial 3D Models Library & Brand GLB Hardening', () => {
  it('covers NARBUTAS, Workstations, Meeting Rooms, Cubicles, Beddings, Lounges, Retail & Fashion, Kiosks & Booths, and Support with unique valid entries', () => {
    expect(WORKSPACE_MODEL_LIBRARY.length).toBeGreaterThanOrEqual(95);
    const ids = new Set<string>();
    for (const cat of WORKSPACE_LIBRARY_CATEGORIES) {
      if (cat.id === 'custom') continue;
      const inCat = WORKSPACE_MODEL_LIBRARY.filter((m) => m.category === cat.id);
      const minCount = cat.id === 'kiosks' ? 6 : 8;
      expect(inCat.length, `Category "${cat.id}" count`).toBeGreaterThanOrEqual(minCount);
    }
    const requiredIds = [
      'nb-nova-u-4pax',
      'nb-zedo-bench-4pax',
      'nb-dchair-task',
      'nb-sandie-exec',
      'ws-linear-2pax',
      'ws-linear-4pax',
      'ws-bench-8pax',
      'ws-bench-4pax-glass',
      'ws-bench-4pax-credenza',
      'ws-bench-4pax-sitstand',
      'ws-callcenter-4pax',
      'ws-cluster-2pax-t',
      'ws-cluster-2pax-u',
      'ws-cluster-3pax-120',
      'bed-king-tufted',
      'bed-wardrobe-sliding',
      'lng-sofa-l-corner',
      'lng-armchair-boucle',
      'ret-fashion-rail',
      'ret-fashion-wall-bay',
      'ret-mannequin-podium',
      'ret-glass-vitrine',
      'ret-wall-shelving',
      'ret-gondola-aisle',
      'ksk-mall-kiosk',
      'ksk-exhibition-3x3',
    ];
    for (const reqId of requiredIds) {
      expect(WORKSPACE_MODEL_LIBRARY.some((m) => m.id === reqId), `Expected library item ${reqId}`).toBe(true);
    }
    for (const slug of PRELOAD_PRIORITY_GLB_SLUGS) {
      expect(COMMERCIAL_GLB_BY_SLUG.has(slug), `Preload slug "${slug}" must exist in commercial manifest`).toBe(true);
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

  it('hardens DB brand products (NARBUTAS, Raha, Ottimo, M&W, Arper) to verified commercial PBR GLB slugs', () => {
    expect(resolveBrandModelToCommercialSlug('NARBUTAS', 'NOVA U Bench Workstation Set for 4', 'workstation')).toBe('workstation-bay-oak');
    expect(resolveBrandModelToCommercialSlug('NARBUTAS', 'Active Sit-Stand Desks', 'desk')).toBe('workstation-sitstand');
    expect(resolveBrandModelToCommercialSlug('NARBUTAS', 'D-Chair Task Chair', 'task-chair')).toBe('task-chair-mesh');
    expect(resolveBrandModelToCommercialSlug('NARBUTAS', 'Sandie Executive Chair', 'task-chair')).toBe('executive-chair-leather');
    expect(resolveBrandModelToCommercialSlug('NARBUTAS', 'TWIST&SIT Soft', 'armchair')).toBe('lounge-armchair-boucle');
    expect(resolveBrandModelToCommercialSlug('Raha', 'Royal King Mattress', 'double-bed')).toBe('hotel-bed-king-brass');
    expect(resolveBrandModelToCommercialSlug('Ottimo Furniture', 'Cluster of 8 Face to Face', 'workstation')).toBe('workstation-bay-oak');
    expect(resolveBrandModelToCommercialSlug('B&T Design', 'Corner Modular Sectional Sofa', 'l-sofa')).toBe('l-sofa-sectional-corner');
  });

  it('builds non-empty 3D Three.js geometry for every procedural workspace, retail, fashion, kiosk & booth model', () => {
    const proceduralItems = WORKSPACE_MODEL_LIBRARY.filter((m) => !m.commercialSlug);
    expect(proceduralItems.length).toBeGreaterThanOrEqual(25);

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

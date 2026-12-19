import { existsSync } from 'node:fs';
import { publishedModelUrl } from './published-models';
import publishedPaths from './published-models.json';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  COMMERCIAL_GLB_BY_SLUG,
  resolveBrandModelToCommercialSlug,
} from './commercial-glb-catalog';
import { buildCustomFurnitureGroup, disposeObject3D } from './custom-model-builder';
import {
  workspaceCatalogue, filterWorkspaceCatalogue, getWorkspaceLibraryThumbnail,
  PRELOAD_PRIORITY_GLB_SLUGS,
  WORKSPACE_LIBRARY_CATEGORIES,
  WORKSPACE_MODEL_LIBRARY,
  buildWorkspaceLibraryRecipe,
  findMatchingSceneItemIds,
  resolveCustomGlbForPiece,
  resolveModernWorkstationSpec,
  type WorkspaceLibraryItem,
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
      } else if (item.directGlbUrl) {
        expect(item.directGlbUrl).toMatch(/\.glb($|\?)/);
        if (item.directGlbUrl.startsWith('/items/')) {
          expect(existsSync('public'+item.directGlbUrl),item.id).toBe(true);
          expect(existsSync('public'+getWorkspaceLibraryThumbnail(item)),item.id).toBe(true);
        }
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
    const proceduralItems = WORKSPACE_MODEL_LIBRARY.filter((m) => m.procedural);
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

  it('auto-upgrades extracted office workstations (linear train, back-to-back, glass, L-cubicle, single bay) with duplicate monitor guard', () => {
    const monPiece = { id: 'm1', kind: 'equipment', label: 'Desktop monitor & keyboard', centerM: { x: 1.0, y: 1.0 } };

    // Single bay with nearby CAD monitor -> workstation-bay-single + hideMonitors=true
    const single = resolveModernWorkstationSpec(
      { id: 'd1', kind: 'desk', subtype: 'desk', shape: 'rectangular', widthM: 1.5, depthM: 0.78, heightM: 0.75, room: 'office', centerM: { x: 1.0, y: 1.0 } },
      [monPiece],
    );
    expect(single?.subtype).toBe('workstation-bay-single');
    expect(single?.hideMonitors).toBe(true);

    const screenOnly = resolveModernWorkstationSpec(
      { id: 'd1', kind: 'desk', shape: 'rectangular', widthM: 1.5, depthM: 0.78, centerM: { x: 1, y: 1 } },
      [], { id: 'test', description: 'Workstation', qty: 1, finishes: [{ role: 'Acoustic screen', name: 'Plum', hex: '#813366' }] },
    );
    expect(screenOnly).toMatchObject({ tint: '#d4b895', accentTint: '#363b42', tertiaryTint: '#813366' });

    // Square L-shaped cubicle -> workstation-l-modern
    const corner = resolveModernWorkstationSpec(
      { id: 'd2', kind: 'desk', subtype: 'workstation', shape: 'rectangular', widthM: 1.55, depthM: 1.5, heightM: 0.75, room: 'office', centerM: { x: 5.0, y: 5.0 } },
      [monPiece],
    );
    expect(corner?.subtype).toBe('workstation-l-modern');
    expect(corner?.hideMonitors).toBe(false);

    // Linear 3-pax train (> 2.2m long, < 1.18m deep) -> workstation-linear
    const linear = resolveModernWorkstationSpec(
      { id: 'd3', kind: 'desk', subtype: 'workstation', shape: 'rectangular', widthM: 4.2, depthM: 0.8, heightM: 0.75, room: 'office', centerM: { x: 8, y: 2 } },
      [],
    );
    expect(linear?.subtype).toBe('workstation-linear');

    // Back-to-back 6-pax train (> 2.2m long, >= 1.18m deep) -> workstation (or workstation-glass for Zedo)
    const b2b = resolveModernWorkstationSpec(
      { id: 'd4', kind: 'desk', subtype: 'workstation', shape: 'rectangular', widthM: 4.25, depthM: 1.56, heightM: 0.75, room: 'office', centerM: { x: 8, y: 6 } },
      [],
    );
    expect(b2b?.subtype).toBe('workstation');
    const zedo = resolveModernWorkstationSpec(
      { id: 'd4', kind: 'desk', subtype: 'workstation', shape: 'rectangular', widthM: 2.85, depthM: 1.56, heightM: 0.75, room: 'office', centerM: { x: 8, y: 6 } },
      [],
      { id: 'p1', brand: 'NARBUTAS', model: 'Zedo Bench 4-Pax', description: 'NARBUTAS Zedo glass spine bench', qty: 2 },
    );
    expect(zedo?.subtype).toBe('workstation-glass');

    // Executive desk stays untouched so dedicated executive GLB handles it
    const exec = resolveModernWorkstationSpec(
      { id: 'd5', kind: 'desk', subtype: 'desk', shape: 'rectangular', widthM: 2.0, depthM: 0.9, heightM: 0.75, room: 'Executive Office', centerM: { x: 1, y: 9 } },
      [],
    );
    expect(exec).toBeNull();
  });

  it('gives uploaded custom_glb_models priority by linked catalogProductId, brand+subtype, and footprint guard', () => {
    const customPool: WorkspaceLibraryItem[] = [
      {
        id: 'db-glb-nb-nova',
        customModelId: 'uuid-1',
        catalogProductId: 'prod-narbutas-1',
        name: 'NARBUTAS NOVA U 4-Pax Real GLB',
        shortLabel: 'NOVA U 4-Pax',
        category: 'narbutas',
        brand: 'NARBUTAS',
        kind: 'desk',
        subtype: 'workstation',
        dimensionsM: [2.85, 1.24, 1.56],
        summary: 'Uploaded real NARBUTAS GLB',
        directGlbUrl: 'https://example.supabase.co/storage/v1/object/public/furniture-glb/models/nova.glb',
        tags: ['narbutas', 'workstation'],
      },
      {
        id: 'db-glb-single-ws',
        customModelId: 'uuid-2',
        name: 'Custom Single Workstation',
        shortLabel: 'Custom Single WS',
        category: 'workstations',
        brand: 'Custom',
        kind: 'desk',
        subtype: 'workstation',
        dimensionsM: [1.5, 1.05, 0.8],
        summary: 'Single workstation GLB',
        directGlbUrl: 'https://example.supabase.co/storage/v1/object/public/furniture-glb/models/single.glb',
        tags: ['workstation', 'desk'],
      },
    ];

    // Exact catalog_product_id link wins even regardless of size variance
    const linked = resolveCustomGlbForPiece(
      { kind: 'desk', subtype: 'workstation', shape: 'rectangular', widthM: 2.8, depthM: 1.55, angle: 0 },
      { id: 'prod-narbutas-1', brand: 'NARBUTAS', description: 'NOVA U 4-Pax', qty: 2 },
      customPool,
    );
    expect(linked?.id).toBe('db-glb-nb-nova');

    // Aspect-compatible single desk picks the 1.5x0.8m custom GLB (not the 2.85x1.56m 4-pax bench)
    const singleAuto = resolveCustomGlbForPiece(
      { kind: 'desk', subtype: 'desk', shape: 'rectangular', widthM: 1.55, depthM: 0.78, angle: 0 },
      undefined,
      customPool,
    );
    expect(singleAuto?.id).toBe('db-glb-single-ws');

    const shallow = { kind: 'desk', subtype:'workstation', shape:'rect', widthM:1.5, depthM:0.3, angle:0 };
    expect(resolveCustomGlbForPiece(shallow, undefined, customPool)).toBeNull();
    const standard = {...shallow, depthM:0.8};
    const nova = customPool[0]!;
    expect(resolveCustomGlbForPiece({ ...standard, widthM: 2.85, depthM: 1.56 },
      { id: 'other', description: 'Desk', brand: 'Narbutas', model: 'NOVA U', qty: 1 },
      [{ ...nova, id: 'wrong', name: 'NOVA UNO' }, nova])?.id).toBe(nova.id);
    const brandProduct = {id:'ve-id',brand:'Other brand',description:'Workstation',qty:1,
      modelGlbUrl:'https://manufacturer.example/models/exact.glb'};
    expect(resolveCustomGlbForPiece(standard, brandProduct, customPool)).toBeNull();
    expect(resolveCustomGlbForPiece(standard, {...brandProduct, id:'prod-narbutas-1'}, customPool)?.id).toBe('db-glb-nb-nova');
    expect(resolveCustomGlbForPiece({...standard,widthM:2.85,depthM:1.5},
      {...brandProduct, modelGlbUrl:undefined}, [customPool[0]])).toBeNull();

    // Non-compatible kind (sofa) never picks a workstation GLB
    const sofaAuto = resolveCustomGlbForPiece(
      { kind: 'sofa', subtype: 'sofa', shape: 'rectangular', widthM: 2.2, depthM: 0.9, angle: 0 },
      undefined,
      customPool,
    );
    expect(sofaAuto).toBeNull();
  });

  it('finds all matching sibling ItemNodes for 1-click batch Swap Model', () => {
    const nodes: Record<string, Record<string, unknown>> = {
      item_1: { type: 'item', metadata: { typeId: 'ws-a', kind: 'desk', subtype: 'workstation', sizeM: [1.5, 0.8] } },
      item_2: { type: 'item', metadata: { typeId: 'ws-a', kind: 'desk', subtype: 'workstation', sizeM: [1.5, 0.8] } },
      item_3: { type: 'item', metadata: { typeId: 'ws-b', kind: 'desk', subtype: 'workstation', sizeM: [1.55, 0.78] } },
      item_4: { type: 'item', metadata: { typeId: 'ws-big', kind: 'desk', subtype: 'workstation', sizeM: [4.2, 1.56] } },
      item_5: { type: 'item', metadata: { typeId: 'chr-1', kind: 'seat', subtype: 'task-chair', sizeM: [0.6, 0.6] } },
      wall_1: { type: 'wall', metadata: {} },
    };
    const matched = findMatchingSceneItemIds(nodes, 'item_1');
    expect(matched).toEqual(['item_1', 'item_2', 'item_3']);
  });
});

describe('shared placement and swap catalogue', () => {
  const uploads = Object.keys(publishedPaths).map((code): WorkspaceLibraryItem => ({
    id: 'upload-' + code, name: code, shortLabel: code, brand: 'NARBUTAS',
    kind: 'desk', category: 'narbutas', subtype: 'desk', dimensionsM: [1.6,.74,.8],
    family: code.startsWith('CAQ') ? 'ARQUS' : 'NOVA', summary: 'Imported model',
    tags: ['uploaded', 'pack:narbutas-v1', 'code:' + code], directGlbUrl: publishedModelUrl(code),
  }));
  const items = workspaceCatalogue(uploads);
  it('keeps the complete category and puts chairs above large packs', () => {
    const results = filterWorkspaceCatalogue(items, 'narbutas', '');
    expect(results.length).toBeGreaterThan(uploads.length);
    expect(results.slice(0, 5).map(m => m.id)).toEqual(expect.arrayContaining([
      'nb-dchair-task', 'nb-ofy-task', 'nb-sandie-exec', 'nb-wind-conference',
    ]));
    expect(filterWorkspaceCatalogue(items, 'custom', '')).toHaveLength(uploads.length);
    expect(filterWorkspaceCatalogue(items, 'all', 'Chair Narbutas').some(m => m.id === 'nb-ofy-task')).toBe(true);
    expect(filterWorkspaceCatalogue(items, 'all', 'CAQ240', 'ARQUS')).toHaveLength(1);
    expect(items.some(m => m.id === 'nova-set-O-6')).toBe(false);
    expect(items.some(m => m.id === 'upload-nova-set-O-6')).toBe(true);
  });
  it('serves model previews for all bundled and published items', () => {
    for (const item of items) {
      const url = getWorkspaceLibraryThumbnail(item, 'http://localhost');
      expect(url, item.id).not.toMatch(/^data:/);
      const file = new URL(url, 'http://localhost').pathname;
      expect(existsSync('public' + file), item.id + ' ' + file).toBe(true);
    }
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildShopDrawingDocument,
  buildStructureAddonBoqRows,
  buildStructureAddonProjectedViews,
  resolveStructureMetrics,
  writeShopDrawingsDxf,
  type StructureAddonMetadata,
} from '../src/index';

function buildTestSceneWithStructures(): Record<string, Record<string, unknown>> {
  const canopyAddon: StructureAddonMetadata = {
    hostId: 'wall_north',
    design: {
      kind: 'canopy',
      params: { W: 3600, D: 1600, H: 2800, T: 48, WAVE: 280, PEAK: 55, RADIUS: 420, RIBS: 10, SUPPORT: 2, LED: 1 },
    },
    mount: { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
  };
  const shellAddon: StructureAddonMetadata = {
    hostId: 'item_counter',
    design: {
      kind: 'shell',
      params: { W: 3200, D: 1600, H: 2700, T: 220, WAVE: 220, PEAK: 50, RADIUS: 380, OCULUS: 360, LED: 1 },
    },
    mount: { face: 'surround', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
  };

  return {
    level_0: { id: 'level_0', type: 'level', name: 'Ground Floor' },
    slab_0: {
      id: 'slab_0',
      type: 'slab',
      parentId: 'level_0',
      polygon: [
        [0, 0],
        [8, 0],
        [8, 6],
        [0, 6],
      ],
    },
    wall_north: { id: 'wall_north', type: 'wall', parentId: 'level_0', start: [0, 0], end: [8, 0], height: 3.2, thickness: 0.2 },
    wall_east: { id: 'wall_east', type: 'wall', parentId: 'level_0', start: [8, 0], end: [8, 6], height: 3.2, thickness: 0.2 },
    wall_south: { id: 'wall_south', type: 'wall', parentId: 'level_0', start: [8, 6], end: [0, 6], height: 3.2, thickness: 0.2 },
    wall_west: { id: 'wall_west', type: 'wall', parentId: 'level_0', start: [0, 6], end: [0, 0], height: 3.2, thickness: 0.2 },
    item_counter: {
      id: 'item_counter',
      type: 'item',
      parentId: 'level_0',
      name: 'Reception Counter',
      position: [4, 0, 3.5],
      rotation: [0, Math.PI / 2, 0],
      scale: [1, 1, 1],
      asset: { id: 'counter', category: 'furniture', name: 'Reception Counter', dimensions: [2.2, 1.05, 0.9] },
      metadata: { source: 'plan-furniture', typeId: 'counter_01', kind: 'joinery', subtype: 'reception-counter', sizeM: [2.2, 0.9] },
    },
    item_canopy: {
      id: 'item_canopy',
      type: 'item',
      parentId: 'level_0',
      wallId: 'wall_north',
      side: 'front',
      wallT: 0.5,
      name: 'Slatted Timber Canopy',
      position: [4, 0, 0.1],
      rotation: [0, 0, 0],
      asset: { id: 'sculta-canopy', category: 'decor', name: 'Slatted Timber Canopy', dimensions: [3.6, 2.8, 1.6], attachTo: 'wall-side' },
      metadata: {
        source: 'sculta-parametric',
        pieceId: 'item_canopy',
        kind: 'joinery',
        subtype: 'canopy',
        customModel: true,
        structureAddon: canopyAddon,
        scultaAssembly: {
          engineVersion: 'sculta-0.4.6',
          sourceScript: '# canopy',
          params: canopyAddon.design.params,
          paramSchema: [],
          manifest: {
            assemblyId: 'item_canopy',
            name: 'Slatted Timber Canopy',
            category: 'wall-addon',
            hostWallId: 'wall_north',
            overallMm: [3600, 1600, 2800],
            parts: [
              {
                partTag: 'P01',
                name: 'rail',
                group: 'canopy/rail',
                role: 'linear',
                materialCode: 'GLULAM_OAK',
                materialName: 'Glulam White Oak Structural Timber',
                qty: 2,
                finishedMm: [3600, 96, 48],
                cutMm: [3600, 96, 48],
                edgeBanding: {},
                grainLock: true,
                volumeMm3: 16588800,
                surfaceAreaMm2: 1046016,
                bboxMinMm: [-1800, -1600, 2170],
                bboxMaxMm: [1800, 0, 2218],
                cncOps: [],
                isCurved: false,
                watertight: true,
              },
              {
                partTag: 'P02',
                name: 'rib',
                group: 'canopy/rib',
                role: 'battens',
                materialCode: 'GLULAM_OAK',
                materialName: 'Glulam White Oak Structural Timber',
                qty: 10,
                finishedMm: [1600, 328, 48],
                cutMm: [1600, 328, 48],
                edgeBanding: {},
                grainLock: true,
                volumeMm3: 12000000,
                surfaceAreaMm2: 950000,
                bboxMinMm: [-1800, -1600, 2218],
                bboxMaxMm: [1800, 0, 2800],
                cncOps: [{ kind: 'curved', label: 'Curved / CNC-Template panel (verify radius)' }],
                isCurved: true,
                watertight: true,
              },
              {
                partTag: 'P03',
                name: 'led',
                group: 'canopy/hardware',
                role: 'hardware',
                materialCode: 'LED_WARM_2700K',
                materialName: '2700K Recessed Linear LED Strip & Diffuser',
                qty: 10,
                finishedMm: [760, 12, 7],
                cutMm: [760, 12, 7],
                edgeBanding: {},
                grainLock: false,
                volumeMm3: 63840,
                surfaceAreaMm2: 28880,
                bboxMinMm: [-1800, -1200, 2218],
                bboxMaxMm: [1800, -400, 2750],
                cncOps: [],
                isCurved: false,
                watertight: true,
              },
            ],
            contacts: [],
            clashCount: 0,
            warnings: [],
            verified: true,
            sourceEngine: 'sculta-worker',
            projectedViews: buildStructureAddonProjectedViews(canopyAddon),
          },
        },
      },
    },
    item_shell: {
      id: 'item_shell',
      type: 'item',
      parentId: 'item_counter',
      name: 'Biomorphic Monolithic Shell',
      position: [0, 0, -0.8],
      rotation: [0, 0, 0],
      asset: { id: 'sculta-shell', category: 'decor', name: 'Biomorphic Monolithic Shell', dimensions: [3.2, 2.7, 1.6] },
      metadata: {
        source: 'sculta-parametric',
        pieceId: 'item_shell',
        kind: 'joinery',
        subtype: 'shell',
        customModel: true,
        structureAddon: shellAddon,
        scultaAssembly: {
          engineVersion: 'sculta-0.4.6',
          sourceScript: '# shell',
          params: shellAddon.design.params,
          paramSchema: [],
          manifest: {
            assemblyId: 'item_shell',
            name: 'Biomorphic Monolithic Shell',
            category: 'joinery',
            overallMm: [3200, 1600, 2700],
            parts: [
              {
                partTag: 'P01',
                name: 'continuous_shell',
                group: 'shell/shell',
                role: 'decor',
                materialCode: 'SOLID_SURFACE_IVORY',
                materialName: 'Thermoformed Ivory Solid Surface',
                qty: 1,
                finishedMm: [3200, 2700, 1600],
                cutMm: [3200, 2700, 1600],
                edgeBanding: {},
                grainLock: false,
                volumeMm3: 2400000000,
                surfaceAreaMm2: 24500000,
                bboxMinMm: [-1600, -1600, 0],
                bboxMaxMm: [1600, 0, 2700],
                cncOps: [{ kind: 'curved', label: 'Curved / CNC-Template panel (verify radius)' }],
                isCurved: true,
                watertight: true,
              },
              {
                partTag: 'P02',
                name: 'cove_led',
                group: 'shell/hardware',
                role: 'hardware',
                materialCode: 'LED_WARM_2700K',
                materialName: '2700K Recessed Linear LED Strip & Diffuser',
                qty: 1,
                finishedMm: [3150, 16, 10],
                cutMm: [3150, 16, 10],
                edgeBanding: {},
                grainLock: false,
                volumeMm3: 504000,
                surfaceAreaMm2: 163800,
                bboxMinMm: [-1380, -1340, 1880],
                bboxMaxMm: [1380, -1324, 2480],
                cncOps: [],
                isCurved: true,
                watertight: true,
              },
            ],
            contacts: [],
            clashCount: 0,
            warnings: [],
            verified: true,
            sourceEngine: 'sculta-worker',
            projectedViews: buildStructureAddonProjectedViews(shellAddon),
          },
        },
      },
    },
  };
}

describe('packages/export-services -> Structure Add-on shop drawings, DXF & BOQ', () => {
  it('exports host-relative Plan, Elevation, Section, IE-10x, J-10x sheets and DXF with exact millimeter callouts', () => {
    const nodes = buildTestSceneWithStructures();
    const doc = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'Structure Add-on Export Check' } });

    const joinerySheets = doc.sheets.filter((s) => s.discipline === 'Joinery');
    const ieSheets = doc.sheets.filter((s) => s.discipline === 'InteriorElevations');
    expect(joinerySheets.length).toBeGreaterThanOrEqual(2);
    expect(ieSheets.length).toBeGreaterThanOrEqual(1);

    const dxf = writeShopDrawingsDxf(doc);
    expect(dxf).toContain('SECTION');
    expect(dxf).toContain('ENTITIES');
    expect(dxf).toContain('CANOPY SPEC: 3600x2800x1600 mm');
    expect(dxf).toContain('RIBS: 10 PCS GLULAM OAK (48mm THK');
    expect(dxf).toContain('SHELL SPEC: 3200x2700x1600 mm');
    expect(dxf).toContain('OCULUS: DIA 360mm');

    const ffeSheet = doc.sheets.find((s) => s.discipline === 'FF&E')!;
    const ffeOriginX = ffeSheet.modelBounds.minX;
    const planMillEntities = doc.modelEntities.filter(
      (e) =>
        (e.layer === 'A-MILL' || e.layer === 'A-MILL-DETL') &&
        e.kind === 'line' &&
        e.a.x >= ffeOriginX - 500 &&
        e.a.x <= ffeSheet.modelBounds.maxX + 500 &&
        e.a.y >= ffeSheet.modelBounds.minY - 500 &&
        e.a.y <= ffeSheet.modelBounds.maxY + 500,
    );
    expect(planMillEntities.length).toBeGreaterThan(20);

    expect(doc.cuttingList).toBeDefined();
    expect(doc.cuttingList!.linearNesting.some((l) => l.materialCode === 'GLULAM_OAK')).toBe(true);
    expect(doc.cuttingList!.surfaceTakeoffs.some((s) => s.materialCode === 'SOLID_SURFACE_IVORY')).toBe(true);
    expect(doc.cuttingList!.hardwareSchedule.some((h) => h.code === 'LED_WARM_2700K' && h.unit === 'lm' && h.qty > 1)).toBe(true);
    expect(doc.structureBoq?.length).toBe(5);
  });

  it('computes accurate BOQ quantities for Canopy & Shell without duplicating or stripping parent hosts', () => {
    const nodes = buildTestSceneWithStructures();
    const rows = buildStructureAddonBoqRows(nodes);

    const canopyRow = rows.find((r) => r.code === 'FAB-CNP')!;
    const canopyLedRow = rows.find((r) => r.id === 'std_FAB-LED_item_canopy')!;
    const shellRow = rows.find((r) => r.code === 'FAB-SHL')!;
    const oculusRow = rows.find((r) => r.code === 'FAB-OCL')!;
    const shellLedRow = rows.find((r) => r.id === 'std_FAB-LED_item_shell')!;

    expect(canopyRow).toBeDefined();
    expect(canopyRow.qty).toBe(1);
    expect(canopyRow.unit).toBe('Nos');
    expect(canopyRow.dimensionsMm).toBe('3600x1600x2800mm');
    expect(canopyRow.description).toContain('10 curved Glulam White Oak ribs');
    expect(canopyRow.description).toContain('4 posts');

    const canopyMeta = nodes.item_canopy.metadata as Record<string, unknown>;
    const canopyMetrics = resolveStructureMetrics(canopyMeta.structureAddon as StructureAddonMetadata);
    expect(canopyMetrics.kind).toBe('canopy');
    if (canopyMetrics.kind === 'canopy') {
      expect(canopyLedRow.qty).toBe(canopyMetrics.ledLinearM);
      expect(canopyLedRow.qty).toBeGreaterThan(5);
      expect(canopyLedRow.unit).toBe('Lm');
    }

    expect(shellRow).toBeDefined();
    expect(shellRow.unit).toBe('Sqm');
    expect(shellRow.qty).toBeCloseTo(24.5, 1);
    expect(shellRow.description).toContain('220 mm Ivory Solid Surface');
    expect(shellRow.description).toContain('Ø360 mm skylight oculus');

    expect(oculusRow).toBeDefined();
    expect(oculusRow.qty).toBe(1);
    expect(oculusRow.dimensionsMm).toBe('DIA 360mm');

    expect(shellLedRow).toBeDefined();
    expect(shellLedRow.unit).toBe('Lm');
    expect(shellLedRow.qty).toBeGreaterThan(2.5);
  });
});

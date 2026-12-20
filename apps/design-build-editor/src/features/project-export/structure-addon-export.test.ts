import { describe, expect, it } from 'vitest';
import {
  buildShopDrawingDocument,
  buildStructureAddonProjectedViews,
  writeShopDrawingsDxf,
  type StructureAddonMetadata,
} from 'design-build-export-services';
import {
  computeSceneGeometricTakeoff,
  synthesizeStandaloneBoqFromTakeoff,
} from '../boq/geometric-takeoff';
import { renderShopDrawingsVectorPdfBlob } from './shop-drawing-pdf';
import { makeCuttingListExcelBuffer } from './cutting-list-excel';

function buildFullExportTestScene() {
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

  const baseNodes: Record<string, Record<string, unknown>> = {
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
  };

  const withAddons: Record<string, Record<string, unknown>> = {
    ...baseNodes,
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

  return { baseNodes, withAddons };
}

describe('End-to-end Structure Add-on PDF, DXF, Cutting List Excel & BOQ export', () => {
  it('exports non-empty PDF, DXF, Excel, and non-duplicated BOQ preserving host walls and items', async () => {
    const { baseNodes, withAddons } = buildFullExportTestScene();

    // 1. BOQ takeoff before vs. after attaching Canopy & Shell
    const baseTakeoff = computeSceneGeometricTakeoff(baseNodes);
    const addonTakeoff = computeSceneGeometricTakeoff(withAddons);
    const baseBoq = synthesizeStandaloneBoqFromTakeoff(baseTakeoff);
    const addonBoq = synthesizeStandaloneBoqFromTakeoff(addonTakeoff);

    // Parent walls and parent Reception Counter are preserved identically (never stripped or double-counted!)
    expect(addonTakeoff.wallsTotalCount).toBe(baseTakeoff.wallsTotalCount);
    expect(addonTakeoff.solidWallNetPaintAreaM2).toBe(baseTakeoff.solidWallNetPaintAreaM2);
    expect(addonTakeoff.skirtingLengthLm).toBe(baseTakeoff.skirtingLengthLm);
    expect(addonTakeoff.furnitureTotalCount).toBe(baseTakeoff.furnitureTotalCount);

    const baseCounterRows = baseBoq.filter((r) => r.code === 'FAB-CTR');
    const addonCounterRows = addonBoq.filter((r) => r.code === 'FAB-CTR');
    expect(addonCounterRows).toHaveLength(baseCounterRows.length);
    expect(addonCounterRows[0]!.qty).toBe(baseCounterRows[0]!.qty);

    // New Canopy, Shell, Oculus, and LED BOQ rows appear cleanly in Division 2 (joinery)
    expect(addonBoq.some((r) => r.code === 'FAB-CNP' && r.division === 'joinery' && r.qty === 1)).toBe(true);
    expect(addonBoq.some((r) => r.code === 'FAB-SHL' && r.division === 'joinery' && r.unit === 'Sqm' && r.qty > 20)).toBe(true);
    expect(addonBoq.some((r) => r.code === 'FAB-OCL' && r.division === 'joinery' && r.qty === 1)).toBe(true);
    expect(addonBoq.filter((r) => r.code === 'FAB-LED' && r.unit === 'Lm')).toHaveLength(2);

    // 2. Shop Drawings Document, DXF, PDF & Cutting List Excel
    const doc = buildShopDrawingDocument(withAddons, {
      projectMeta: { projectName: 'Canopy & Shell Export Regression' },
      boqTags: addonBoq.map((r) => ({
        sn: r.sn,
        code: r.code,
        division: r.division,
        model: r.model,
        qty: r.qty,
        unit: r.unit,
        dimensionsMm: r.dimensionsMm,
        tagKeys: r.tagKeys,
      })),
    });

    const dxf = writeShopDrawingsDxf(doc);
    expect(dxf.length).toBeGreaterThan(20000);
    expect(dxf).toContain('CANOPY SPEC: 3600x2800x1600 mm');
    expect(dxf).toContain('SHELL SPEC: 3200x2700x1600 mm');

    const pdfBlob = renderShopDrawingsVectorPdfBlob(doc);
    const pdfBytes = Buffer.from(await pdfBlob.arrayBuffer());
    expect(pdfBytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(pdfBytes.byteLength).toBeGreaterThan(15000);
    const pdfLatin = pdfBytes.toString('latin1');
    expect(pdfLatin).toContain('CANOPY SPEC: 3600x2800x1600 mm');
    expect(pdfLatin).toContain('SHELL SPEC: 3200x2700x1600 mm');

    expect(doc.cuttingList).toBeDefined();
    const xlsxBuf = await makeCuttingListExcelBuffer(doc.cuttingList!, doc.meta);
    expect(xlsxBuf.byteLength).toBeGreaterThan(5000);
    expect(xlsxBuf[0]).toBe(0x50); // 'P'
    expect(xlsxBuf[1]).toBe(0x4b); // 'K' (ZIP / XLSX magic)
  });
});

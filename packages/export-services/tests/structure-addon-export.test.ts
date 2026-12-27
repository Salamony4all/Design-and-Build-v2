import { describe, expect, it } from 'vitest';
import {
  buildProjectCuttingList,
  buildShopDrawingDocument,
  buildStructureAddonBoqRows,
  buildStructureAddonProjectedViews,
  extractFabricationManifestFromSculta,
  resolveStructureMetrics,
  writeShopDrawingsDxf,
  type FabricationAssemblyManifest,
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
  it('sums LED quantities for copies on one drawing and isolates conflicting legacy assembly IDs', () => {
    const { item_canopy } = buildTestSceneWithStructures();
    const a = item_canopy.metadata as { scultaAssembly: { geometryRevision: string; manifest: FabricationAssemblyManifest } };
    a.scultaAssembly.geometryRevision = 'canopy-original';
    const led = a.scultaAssembly.manifest.parts.find((p) => p.name === 'led')!;
    const each = buildStructureAddonBoqRows({ item_canopy }).find((r) => r.code === 'FAB-LED')!.qty;
    led.linearLengthMm = each * 1000 / led.qty;
    const copy = structuredClone(item_canopy);
    copy.id = 'second_canopy';
    copy.position = [10, 0, 0];
    const b = copy.metadata as typeof a;
    b.scultaAssembly.manifest.assemblyId = 'second_canopy';
    const scene = { item_canopy, second_canopy: copy };
    const shared = buildShopDrawingDocument(scene);
    expect(shared.summary.joineryDetails).toBe(1);
    expect(shared.structureBoq?.filter((r) => r.code === 'FAB-LED')).toHaveLength(2);
    expect(shared.cuttingList?.hardwareSchedule.find((r) => r.code === 'LED_WARM_2700K')?.qty).toBeCloseTo(2 * each, 2);
    expect(shared.fabricationAssemblies?.[0]?.warnings.join(' ')).not.toContain('BOQ vs Excel LED mismatch');

    b.scultaAssembly.manifest.assemblyId = 'item_canopy';
    b.scultaAssembly.geometryRevision = 'canopy-edited';
    b.scultaAssembly.manifest.parts[0]!.cutMm[0] = 3100;
    const split = buildShopDrawingDocument(scene);
    expect(split.summary.joineryDetails).toBe(2);
    for (const m of split.fabricationAssemblies!) {
      expect(m.verified).toBe(false);
      expect(m.warnings.join(' ')).toContain('Conflicting designs');
      expect(m.warnings.join(' ')).not.toContain('BOQ vs Excel LED mismatch');
    }
  });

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

  it('flags oversize linear stock, mismatched/oversize sheet nesting, floating botanical parts, low canopy headroom, and BOQ LED mismatch honestly', () => {
    // 1. Oversize 9,447 mm canopy with low clear headroom (1,697 mm < 2,100 mm)
    const largeCanopy: StructureAddonMetadata = {
      hostId: 'wall_north',
      design: {
        kind: 'canopy',
        params: { W: 9447, D: 1800, H: 3000, T: 109, WAVE: 748, PEAK: 50, RADIUS: 562, RIBS: 13, SUPPORT: 2, LED: 1 },
      },
      mount: { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
    };
    const nodes = buildTestSceneWithStructures();
    const canopyNode = nodes.item_canopy as Record<string, unknown>;
    const canopyMeta = canopyNode.metadata as Record<string, unknown>;
    canopyMeta.structureAddon = largeCanopy;
    const sculta = canopyMeta.scultaAssembly as { manifest: FabricationAssemblyManifest };
    sculta.manifest.overallMm = [9447, 1800, 3000];
    sculta.manifest.parts[0]!.cutMm = [9447, 218, 109];
    sculta.manifest.parts[0]!.finishedMm = [9447, 218, 109];
    sculta.manifest.parts.push({
      partTag: 'P04',
      name: 'left_post_0',
      group: 'canopy/post',
      role: 'linear',
      materialCode: 'GLULAM_OAK',
      materialName: 'Glulam White Oak Structural Timber',
      qty: 4,
      finishedMm: [1697, 218, 218],
      cutMm: [1697, 218, 218],
      edgeBanding: {},
      grainLock: true,
      volumeMm3: 80648228,
      surfaceAreaMm2: 1574824,
      bboxMinMm: [-4723.5, -1800, 0],
      bboxMaxMm: [4723.5, 0, 1697],
      cncOps: [],
      isCurved: false,
      watertight: true,
    });
    // Intentionally supply a short LED cut (1.0 m) vs BOQ (~13.07 m) to verify >1% parity check
    sculta.manifest.parts[2]!.qty = 1;
    sculta.manifest.parts[2]!.cutMm = [1000, 12, 7];
    sculta.manifest.parts[2]!.linearLengthMm = 1000;

    // 2. Add a photo-wall item with a medallion & botanical silhouette + oversize disc (1294 > 1220) + 3mm ALU_BRONZE_PVD
    nodes.item_photowall = {
      id: 'item_photowall',
      type: 'item',
      parentId: 'level_0',
      wallId: 'wall_east',
      side: 'front',
      wallT: 0.5,
      name: 'Photo wall',
      position: [7.9, 0, 3.0],
      rotation: [0, -Math.PI / 2, 0],
      asset: { id: 'sculta-photo', category: 'decor', name: 'Photo wall', dimensions: [4.0, 3.0, 0.04], attachTo: 'wall-side' },
      metadata: {
        source: 'sculta-parametric',
        kind: 'joinery',
        subtype: 'wall-addon',
        scultaAssembly: {
          engineVersion: 'sculta-0.4.6',
          sourceScript: '# photo wall',
          params: { diameter: 1294, discDepth: 22, motifDepth: 3 },
          paramSchema: [],
          hostWallContext: {
            wallId: 'wall_east',
            side: 'interior',
            wallLengthMm: 6000,
            wallHeightMm: 3200,
            wallThicknessMm: 200,
            openingsMm: [],
          },
          photoWall: {
            version: 1,
            preservePaint: true,
            backing: [0.92, 0.9, 0.86],
            panels: [],
            circle: { x: 0.5, y: 0.5, rx: 0.14, ry: 0.2, color: [0.9, 0.88, 0.84], depth: 0.5 },
            shapes: [
              {
                kind: 'branch',
                motif: 0,
                points: [[0.49, 0.65], [0.51, 0.65], [0.505, 0.38], [0.495, 0.38]],
                color: [0.5, 0.38, 0.22],
                depth: 0.6,
              },
            ],
          },
          manifest: extractFabricationManifestFromSculta({
            assemblyId: 'item_photowall',
            name: 'Photo wall',
            category: 'wall-addon',
            hostWallId: 'wall_east',
            sourceScript: '# photo wall\nunits("mm")',
            sourceEngine: 'sculta-worker',
            contacts: [
              // leaf_0 has NO contact with medallion_disk or wall -> floating botanical part!
            ],
            parts: [
              {
                name: 'medallion_disk',
                group: 'wall/medallion',
                materialCode: 'PLASTER_MEDALLION',
                invariants: {
                  verts: 64,
                  faces: 124,
                  watertight: true,
                  non_manifold_edges: 0,
                  volume: 28900000,
                  surface_area: 2700000,
                  bbox_min: [-647, -22, 953],
                  bbox_max: [647, 0, 2247],
                  size: [1294, 22, 1294],
                },
              },
              {
                name: 'leaf_0',
                group: 'wall/leaf',
                materialCode: 'ALU_BRONZE_PVD',
                invariants: {
                  verts: 24,
                  faces: 44,
                  watertight: true,
                  non_manifold_edges: 0,
                  volume: 15000,
                  surface_area: 11000,
                  bbox_min: [-120, -28, 1500],
                  bbox_max: [-40, -25, 1590],
                  size: [80, 3, 90],
                },
              },
            ],
          }),
        },
      },
    };

    const doc = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'Honest Review Gate Test' } });
    const dxf = writeShopDrawingsDxf(doc);

    // Explicit rail depth x vertical height + height stack + low headroom callout in DXF
    expect(dxf).toContain('2 RAILS (9447mm L x 218mm D x 109mm H)');
    expect(dxf).toContain('HEIGHT STACK: 1697mm CLR + 109mm RAIL H + 1194mm RIB CROWN = 3000mm');
    expect(dxf).toContain('WARNING: CLEAR HEADROOM 1697mm IS BELOW 2100mm MINIMUM');
    // Honest J-10x status banner: REVIEW REQUIRED instead of WORKSHOP VERIFIED
    expect(dxf).toContain('REVIEW REQUIRED');

    // Linear Stock Plan groups by section: rails (218x109) flag 9,447 mm oversize with stockLinearM=0 & wastePct=null;
    // posts (218x218) allocate 1-based stock bars (#1..) with stockLinearM > totalLinearM.
    const glulamRows = doc.cuttingList!.linearNesting.filter((l) => l.materialCode === 'GLULAM_OAK');
    const railRow = glulamRows.find((l) => l.oversizeCuts.some((o) => o.lengthMm >= 9447));
    const postRow = glulamRows.find((l) => l.bars.length > 0);
    expect(railRow).toBeDefined();
    expect(railRow!.stockLinearM).toBe(0);
    expect(railRow!.totalLinearM).toBeCloseTo(18.89, 1);
    expect(railRow!.wastePct).toBeNull();
    expect(postRow).toBeDefined();
    expect(postRow!.bars[0]!.barIndex).toBe(1);
    expect(postRow!.stockLinearM).toBeGreaterThan(postRow!.totalLinearM);
    // 4-post canopy does NOT get French cleats
    expect(
      doc.cuttingList!.hardwareSchedule.some(
        (h) => h.code === 'HW-ZCLIP-ALU' && h.assemblyName === 'Slatted Timber Canopy',
      ),
    ).toBe(false);

    // Sheet Nesting Plan: oversize 1,294 mm medallion & 3 mm ALU_BRONZE_PVD go to unnestedSheetParts (never packed into 18 mm sheets!)
    expect(doc.cuttingList!.sheetNesting.some((s) => s.materialCode === 'PLASTER_MEDALLION' || s.materialCode === 'ALU_BRONZE_PVD')).toBe(false);
    expect(doc.cuttingList!.unnestedSheetParts.some((u) => u.partName === 'medallion_disk' && /1220|oversize|sheet|thick/i.test(u.reason))).toBe(true);
    expect(doc.cuttingList!.unnestedSheetParts.some((u) => u.materialCode === 'ALU_BRONZE_PVD')).toBe(true);

    // Floating leaf_0 & BOQ-vs-Excel LED mismatch both downgrade verified=false with explicit review warnings
    const photoAsm = doc.cuttingList!.assemblies.find((a) => a.assemblyId === 'item_photowall')!;
    expect(photoAsm.verified).toBe(false);
    expect(photoAsm.warnings.some((w) => /floating|unsupported|contact/i.test(w))).toBe(true);
    expect(photoAsm.parts.find((p) => p.name.startsWith('leaf'))!.cncOps.some((op) => op.kind === 'miter')).toBe(false);

    const canopyAsm = doc.cuttingList!.assemblies.find((a) => a.assemblyId === 'item_canopy')!;
    expect(canopyAsm.verified).toBe(false);
    expect(canopyAsm.warnings.some((w) => /headroom/i.test(w))).toBe(true);
    expect(canopyAsm.warnings.some((w) => /LED mismatch/i.test(w))).toBe(true);

    // Photo wall renders real silhouette detail lines on IE-101 (not a blank rectangle!)
    const ieSheet = doc.sheets.find((s) => s.discipline === 'InteriorElevations')!;
    const ieDetailLines = doc.modelEntities.filter(
      (e) =>
        e.layer === 'A-MILL-DETL' &&
        e.kind === 'line' &&
        e.a.x >= ieSheet.modelBounds.minX - 100 &&
        e.a.x <= ieSheet.modelBounds.maxX + 100 &&
        e.a.y >= ieSheet.modelBounds.minY - 100 &&
        e.a.y <= ieSheet.modelBounds.maxY + 100,
    );
    expect(ieDetailLines.length).toBeGreaterThan(20);

    // Direct parity check helper on buildProjectCuttingList
    const cleanCanopyManifest: FabricationAssemblyManifest = {
      ...sculta.manifest,
      assemblyId: 'parity_test',
      warnings: [],
      verified: true,
    };
    const report = buildProjectCuttingList([cleanCanopyManifest], undefined, {
      expectedBoqLedLmByAssembly: new Map([['parity_test', 13.07]]),
    });
    expect(report.assemblies[0]!.verified).toBe(false);
    expect(report.assemblies[0]!.warnings.some((w) => /LED mismatch/i.test(w))).toBe(true);
  });

  it('exports sweeping-rib canopy and raised +100 mm platform with toe-kick LED across DXF, cutting list, and Division 2 BOQ', () => {
    const nodes = buildTestSceneWithStructures();
    const sweepingAddon: StructureAddonMetadata = {
      hostId: 'wall_north',
      design: {
        kind: 'canopy',
        supportStyle: 'sweeping_ribs',
        platformHeightMm: 100,
        platformLed: true,
        params: {
          W: 4200,
          D: 1800,
          H: 3000,
          T: 48,
          WAVE: 260,
          PEAK: 55,
          RADIUS: 420,
          RIBS: 8,
          LED: 1,
          SWEEPING_RIBS: 1,
          PLATFORM_H: 100,
          PLATFORM_LED: 1,
        },
      },
      mount: { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
    };
    const m = resolveStructureMetrics(sweepingAddon);
    expect(m.kind).toBe('canopy');
    if (m.kind !== 'canopy') throw new Error('Expected canopy');
    expect(m.supportStyle).toBe('sweeping_ribs');
    expect(m.platformHeightMm).toBe(100);
    expect(m.platformLed).toBe(true);
    expect(m.platformAreaM2).toBeCloseTo(7.56, 2);
    expect(m.platformLedLinearM).toBeGreaterThan(7.5);
    expect(m.totalLedLinearM).toBeGreaterThan(m.ledLinearM);

    const canopyNode = nodes.item_canopy as Record<string, unknown>;
    const canopyMeta = canopyNode.metadata as Record<string, unknown>;
    canopyMeta.structureAddon = sweepingAddon;
    const sculta = canopyMeta.scultaAssembly as { manifest: FabricationAssemblyManifest };
    sculta.manifest.overallMm = [4200, 1800, 3000];
    sculta.manifest.projectedViews = buildStructureAddonProjectedViews(sweepingAddon, sculta.manifest);
    sculta.manifest.parts = [
      {
        partTag: 'P01',
        name: 'platform_deck',
        group: 'canopy/decor',
        role: 'decor',
        materialCode: 'BOOTH_PLATFORM_DECK',
        materialName: 'Raised Modular Booth Platform Deck',
        qty: 1,
        finishedMm: [4200, 1800, 36],
        cutMm: [4200, 1800, 36],
        edgeBanding: {},
        grainLock: false,
        volumeMm3: 272160000,
        surfaceAreaMm2: 15552000,
        bboxMinMm: [-2100, -1800, 64],
        bboxMaxMm: [2100, 0, 100],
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
        qty: 8,
        finishedMm: [2900, 1800, 48],
        cutMm: [2900, 1800, 48],
        edgeBanding: {},
        grainLock: true,
        volumeMm3: 18000000,
        surfaceAreaMm2: 1200000,
        bboxMinMm: [-2100, -1800, 100],
        bboxMaxMm: [2100, 0, 3000],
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
        qty: 8,
        finishedMm: [Math.round((m.ledLinearM * 1000) / 8), 12, 7],
        cutMm: [Math.round((m.ledLinearM * 1000) / 8), 12, 7],
        linearLengthMm: (m.ledLinearM * 1000) / 8,
        edgeBanding: {},
        grainLock: false,
        volumeMm3: 80000,
        surfaceAreaMm2: 35000,
        bboxMinMm: [-2100, -1600, 2300],
        bboxMaxMm: [2100, -400, 2900],
        cncOps: [],
        isCurved: true,
        watertight: true,
      },
      {
        partTag: 'P04',
        name: 'platform_led',
        group: 'canopy/hardware',
        role: 'hardware',
        materialCode: 'LED_WARM_2700K',
        materialName: '2700K Recessed Linear LED Strip & Diffuser',
        qty: 1,
        finishedMm: [m.platformLedLinearM * 1000, 14, 12],
        cutMm: [m.platformLedLinearM * 1000, 14, 12],
        linearLengthMm: m.platformLedLinearM * 1000,
        edgeBanding: {},
        grainLock: false,
        volumeMm3: 1200000,
        surfaceAreaMm2: 390000,
        bboxMinMm: [-2080, -1780, 52],
        bboxMaxMm: [2080, 0, 64],
        cncOps: [],
        isCurved: false,
        watertight: true,
      },
    ];

    const boq = buildStructureAddonBoqRows(nodes);
    const platRow = boq.find((r) => r.code === 'FAB-PLT' && r.nodeId === 'item_canopy');
    const ledRow = boq.find((r) => r.code === 'FAB-LED' && r.nodeId === 'item_canopy');
    const cnpRow = boq.find((r) => r.code === 'FAB-CNP' && r.nodeId === 'item_canopy');
    expect(platRow).toBeDefined();
    expect(platRow!.unit).toBe('Sqm');
    expect(platRow!.qty).toBeCloseTo(7.56, 2);
    expect(ledRow).toBeDefined();
    expect(ledRow!.qty).toBe(m.totalLedLinearM);
    expect(cnpRow!.description).toContain('continuous sweeping Glulam White Oak ribs');

    const doc = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'Sweeping Rib Platform Export' } });
    const dxf = writeShopDrawingsDxf(doc);
    expect(dxf).toContain('STYLE: CONTINUOUS SWEEPING RIBS');
    expect(dxf).toContain('PLATFORM: +100mm PLINTH');
    expect(
      doc.cuttingList!.surfaceTakeoffs.some((s) => s.materialCode === 'BOOTH_PLATFORM_DECK' && s.netAreaM2 > 7),
    ).toBe(true);
    expect(
      doc.cuttingList!.hardwareSchedule.some((h) => h.code === 'HW-ZCLIP-ALU' && h.assemblyName === 'Slatted Timber Canopy'),
    ).toBe(false);
    // Exact BOQ <-> Excel LED parity passes with ZERO LED mismatch warning!
    const canopyAsm = doc.cuttingList!.assemblies.find((a) => a.assemblyId === 'item_canopy')!;
    expect(canopyAsm.warnings.some((w) => /LED mismatch/i.test(w))).toBe(false);
  });
});

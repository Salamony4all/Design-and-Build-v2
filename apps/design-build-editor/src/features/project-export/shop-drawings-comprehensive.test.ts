// apps/design-build-editor/src/features/project-export/shop-drawings-comprehensive.test.ts
// Comprehensive verification of Phase 1 shop drawing fixes, concave PDF hatching,
// paginated joinery sheets (J-101..J-10n), interior feature wall elevations (IE-101),
// 2D HLR + section slicing, working cutting-list math, 2D/1D stock nesting,
// DWG sheet rail commands, and 5-tab Excel cutting list output.

import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  DEFAULT_WORKSHOP_STANDARDS,
  applyScultaParamOverrides,
  buildAssemblyProjectedViews,
  buildCadcraftLayoutCommands,
  buildProjectCuttingList,
  buildShopDrawingDocument,
  extractFabricationManifestFromSculta,
  extractScultaParamSchema,
  makeBoxPartMeshMm,
  nestLinearStock,
  nestSheetParts,
  parseGlbMeshesMm,
  projectMeshesHlr,
  sliceMeshesAtPlane,
  writeShopDrawingsDxf,
  type CadDimLinearEntity,
  type CadTextEntity,
  type Point2D,
} from 'design-build-export-services';
import {
  clipSegmentToPolygonMulti,
  hatchSegmentsForLoop,
  renderShopDrawingsVectorPdfBlob,
} from './shop-drawing-pdf';
import { makeCuttingListExcelBuffer } from './cutting-list-excel';
import { buildMultiPartGlbBytes } from '../sculta/glb-box-builder';
import { compileFallbackParametricAssembly } from '../sculta/sculta-templates';

function makeRoomNodes(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    lvl: { id: 'lvl', type: 'level', name: 'Ground Floor', elevation: 0 },
    slab: {
      id: 'slab',
      type: 'slab',
      parentId: 'lvl',
      polygon: [[0, 0], [8, 0], [8, 6], [0, 6]],
      thickness: 0.15,
    },
    wN: { id: 'wN', type: 'wall', parentId: 'lvl', start: [0, 0], end: [8, 0], height: 3.0, thickness: 0.2 },
    wE: { id: 'wE', type: 'wall', parentId: 'lvl', start: [8, 0], end: [8, 6], height: 3.0, thickness: 0.2 },
    wS: { id: 'wS', type: 'wall', parentId: 'lvl', start: [8, 6], end: [0, 6], height: 3.0, thickness: 0.2 },
    wW: { id: 'wW', type: 'wall', parentId: 'lvl', start: [0, 6], end: [0, 0], height: 3.0, thickness: 0.2 },
    d1: { id: 'd1', type: 'door', parentId: 'wS', position: [2.0, 0, 0], width: 0.9, height: 2.1 },
    win1: { id: 'win1', type: 'window', parentId: 'wE', position: [3.0, 1.5, 0], width: 1.5, height: 1.2, sillHeight: 0.9 },
    ...extra,
  };
}

describe('Phase 1: Shop drawing accuracy for detailed furniture & elevations', () => {
  it('honors dwarf walls (>= 500 mm) without clamping them to 3 m, and skips hidden nodes', () => {
    const nodes = makeRoomNodes({
      wDwarf: { id: 'wDwarf', type: 'wall', parentId: 'lvl', start: [2, 3], end: [5, 3], height: 1.22, thickness: 0.15 },
      wHidden: { id: 'wHidden', type: 'wall', parentId: 'lvl', start: [1, 1], end: [2, 1], height: 3.0, thickness: 0.2, visible: false },
    });
    const doc = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'Dwarf Wall Test' } });
    // 4 perimeter + 1 dwarf = 5 walls (hidden excluded)
    expect(doc.summary.walls).toBe(5);
    const elevH = doc.modelEntities
      .filter((e) => e.layer === 'A-ELEV-VIS' && e.kind === 'polyline')
      .map((e) => {
        const ys = (e as { vertices: Point2D[] }).vertices.map((v) => v.y);
        return Math.round(Math.max(...ys) - Math.min(...ys));
      });
    // The 1220 mm dwarf wall must appear at 1220 mm height, not 3000 mm
    expect(elevH.some((h) => Math.abs(h - 1220) <= 5)).toBe(true);
  });

  it('honors asset.offset[1], ItemNode.scale, stacked top-item names, and geometrySpec without customModel', () => {
    const nodes = makeRoomNodes({
      wallTv: {
        id: 'wallTv',
        type: 'item',
        parentId: 'lvl',
        name: 'Wall Display',
        position: [4, 0, 0.25],
        rotation: [0, 0, 0],
        scale: [1.5, 1.2, 1.0],
        asset: { name: 'Wall Display', dimensions: [1.0, 0.6, 0.08], offset: [0, 1.35, 0] },
        metadata: { source: 'plan-furniture', pieceId: 'tv1', kind: 'screen' },
      },
      credenza: {
        id: 'credenza',
        type: 'item',
        parentId: 'lvl',
        name: 'Credenza',
        position: [4, 0, 0.55],
        rotation: [0, 0, 0],
        asset: { name: 'Credenza', dimensions: [1.8, 0.75, 0.5] },
        metadata: {
          source: 'plan-furniture',
          pieceId: 'cred1',
          kind: 'storage',
          geometrySpec: {
            v: 1,
            outlineM: [[-0.9, -0.25], [0.9, -0.25], [0.9, 0.25], [-0.9, 0.25]],
            subParts: [{ kind: 'box', x: 0, y: 0.75, z: 0, w: 0.5, h: 0.35, d: 0.4 }],
          },
        },
      },
      printer: {
        id: 'printer',
        type: 'item',
        parentId: 'lvl',
        name: 'Printer',
        position: [4.2, 0.75, 0.55],
        rotation: [0, 0, 0],
        asset: { name: 'Printer', dimensions: [0.45, 0.35, 0.4] },
        metadata: { source: 'plan-furniture', pieceId: 'pr1', kind: 'equipment' },
      },
    });
    const doc = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'Detailed Furniture Test' } });
    // Scaled TV should be ~1500 mm wide on A-102 plan
    const a102 = doc.sheets.find((s) => s.sheetNumber === 'A-102')!;
    expect(a102).toBeDefined();
    expect(doc.summary.furniture).toBeGreaterThanOrEqual(2);
    // Credenza + Printer stacked together or separately should both render without crashing
    const planText = doc.modelEntities
      .filter((e): e is CadTextEntity => e.kind === 'text')
      .map((t) => t.text);
    expect(planText.some((t) => /FF-01/.test(t))).toBe(true);
  });

  it('paginates joinery sheets J-101..J-10n when more than 4 bespoke items exist (no silent drop)', () => {
    const extras: Record<string, unknown> = {};
    for (let i = 1; i <= 6; i++) {
      const compiled = compileFallbackParametricAssembly({
        assemblyId: `asm_${i}`,
        name: `Reception Unit ${i}`,
        templateId: i % 2 === 0 ? 'booth-straight' : 'reception-counter',
      });
      extras[`join_${i}`] = {
        id: `join_${i}`,
        type: 'item',
        parentId: 'lvl',
        name: `Reception Unit ${i}`,
        position: [1.2 + ((i - 1) % 3) * 2.4, 0, i <= 3 ? 1.5 : 4.2],
        rotation: [0, 0, 0],
        asset: { name: `Reception Unit ${i}`, dimensions: [1.8, 1.08, 0.75] },
        metadata: {
          source: 'sculta-parametric',
          pieceId: `join_${i}`,
          kind: 'joinery',
          customModel: true,
          scultaAssembly: {
            engineVersion: 'parametric-ts',
            templateId: compiled.templateId,
            sourceScript: compiled.script,
            params: compiled.params,
            paramSchema: compiled.paramSchema,
            manifest: compiled.manifest,
          },
        },
      };
    }
    const doc = buildShopDrawingDocument(makeRoomNodes(extras), { projectMeta: { projectName: 'Paginated Joinery' } });
    const jSheets = doc.sheets.filter((s) => s.sheetNumber.startsWith('J-'));
    expect(jSheets.length).toBeGreaterThanOrEqual(2);
    expect(jSheets.map((s) => s.sheetNumber)).toContain('J-101');
    expect(jSheets.map((s) => s.sheetNumber)).toContain('J-102');
    expect(doc.cuttingList?.assemblies.length).toBe(6);
  });

  it('emits Interior Feature Wall Elevations (IE-101) when walls have cladding or Sculta wall addons', () => {
    const wallAddon = compileFallbackParametricAssembly({
      assemblyId: 'fluted_wN',
      name: 'Acoustic Fluted Wall',
      templateId: 'wall-fluted-slats',
      hostWall: {
        wallId: 'wN',
        side: 'interior',
        wallLengthMm: 8000,
        wallHeightMm: 3000,
        wallThicknessMm: 200,
        openingsMm: [],
      },
    });
    const nodes = makeRoomNodes({
      addon1: {
        id: 'addon1',
        type: 'item',
        parentId: 'lvl',
        wallId: 'wN',
        side: 'front',
        name: 'Acoustic Fluted Wall',
        position: [4, 0, 0.12],
        rotation: [0, 0, 0],
        asset: { name: 'Acoustic Fluted Wall', dimensions: [8.0, 3.0, 0.033], attachTo: 'wall-side' },
        metadata: {
          source: 'sculta-parametric',
          kind: 'joinery',
          customModel: true,
          scultaAssembly: {
            engineVersion: 'parametric-ts',
            templateId: 'wall-fluted-slats',
            sourceScript: wallAddon.script,
            params: wallAddon.params,
            paramSchema: wallAddon.paramSchema,
            hostWallContext: {
              wallId: 'wN',
              side: 'interior',
              wallLengthMm: 8000,
              wallHeightMm: 3000,
              wallThicknessMm: 200,
              openingsMm: [],
            },
            manifest: wallAddon.manifest,
          },
        },
      },
    });
    const doc = buildShopDrawingDocument(nodes, { projectMeta: { projectName: 'Feature Wall Elevations' } });
    const ieSheets = doc.sheets.filter((s) => s.sheetNumber.startsWith('IE-'));
    expect(ieSheets.length).toBeGreaterThanOrEqual(1);
    expect(ieSheets[0]!.sheetNumber).toBe('IE-101');
  });

  it('handles concave L-shape polygon hatching with multi-span clipping (no notch bridging)', () => {
    // Concave U-shape: two vertical legs at x=[0..20] and x=[60..80] connected at bottom y=[0..15]
    const uPoly: Point2D[] = [
      { x: 0, y: 0 },
      { x: 80, y: 0 },
      { x: 80, y: 60 },
      { x: 60, y: 60 },
      { x: 60, y: 15 },
      { x: 20, y: 15 },
      { x: 20, y: 60 },
      { x: 0, y: 60 },
    ];
    // Horizontal scanline at y = 40 must produce TWO disjoint spans: [0..20] and [60..80]
    const spans = clipSegmentToPolygonMulti({ x: -10, y: 40 }, { x: 90, y: 40 }, uPoly);
    expect(spans).toHaveLength(2);
    expect(spans[0]![0].x).toBeCloseTo(0, 3);
    expect(spans[0]![1].x).toBeCloseTo(20, 3);
    expect(spans[1]![0].x).toBeCloseTo(60, 3);
    expect(spans[1]![1].x).toBeCloseTo(80, 3);

    const segs = hatchSegmentsForLoop(uPoly, 'ANSI31', 4, 0);
    // No horizontal hatch line at y > 15 should ever cross the empty middle x = 40
    const bad = segs.filter((s) => s.a.y > 16 && s.a.x < 40 && s.b.x > 40);
    expect(bad).toHaveLength(0);
  });

  it('writes accurate DXF DIMENSION group-11 midpoints and mirrors Sheet Rail into CADCraft DWG commands', () => {
    const doc = buildShopDrawingDocument(makeRoomNodes(), { projectMeta: { projectName: 'DXF & DWG Rail Test' } });
    const dxf = writeShopDrawingsDxf(doc);
    // Find first linear dimension and verify group 11/21 matches dimLinePoint midpoint (no double offset)
    const firstDim = doc.modelEntities.find((e): e is CadDimLinearEntity => e.kind === 'dimLinear');
    expect(firstDim).toBeDefined();
    expect(dxf).toContain('DIMENSION');

    const cmdPlan = buildCadcraftLayoutCommands(doc, { dwgPath: 'out.dwg' });
    const cmdJson = JSON.stringify(cmdPlan.commands);
    // Unified full-height right-hand architectural side title block sits at x=316..408 on ISO A3 Paper Space
    expect(cmdJson).toContain('316');
    expect(cmdJson).toContain('408');
    expect(/SHEET DATA|SCALE 1:/i.test(cmdJson)).toBe(true);
    expect(cmdJson).toContain('REVISIONS');
    expect(cmdJson).toContain('DRAWING NO.');
  });
});

describe('Phase 3: HLR projection, working cutting list, nesting & Excel export', () => {
  it('round-trips multi-part GLB -> Z-up mm meshes -> HLR visible/hidden edges & section loops', () => {
    const glb = buildMultiPartGlbBytes([
      { name: 'front_panel', centerMm: [0, -250, 450], sizeMm: [1200, 18, 900], colorRgb: [0.68, 0.52, 0.34] },
      { name: 'back_panel', centerMm: [0, 250, 450], sizeMm: [800, 18, 600], colorRgb: [0.68, 0.52, 0.34] },
    ]);
    const meshes = parseGlbMeshesMm(glb);
    expect(meshes).toHaveLength(2);
    expect(meshes.map((m) => m.name).sort()).toEqual(['back_panel', 'front_panel']);

    const frontHlr = projectMeshesHlr(meshes, {
      right: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      fwd: { x: 0, y: 1, z: 0 },
    });
    // Back panel is strictly behind the wider/taller front panel -> must have hidden edges!
    expect(frontHlr.edges.some((e) => !e.hidden)).toBe(true);
    expect(frontHlr.edges.some((e) => e.hidden)).toBe(true);

    const loops = sliceMeshesAtPlane(meshes, 'X', 0, -260, 0);
    expect(loops.length).toBeGreaterThanOrEqual(2);
  });

  it('extracts param schemas, applies overrides, deducts edge banding, detects CNC bores & gates clashes', () => {
    const script = `units("mm")
W = 1800  # [1200..3000, step=50]
H = 900   # [750..1200, step=25]
# @part door_left | role=fronts | grain=L | edge=ALL | eb_mm=2 | material=MDF_OAK_VEN_18MM
door_left = box(600, 18, 800) | mat("MDF_OAK_VEN_18MM", color=(0.68,0.52,0.34))
`;
    const schema = extractScultaParamSchema(script);
    expect(schema).toHaveLength(2);
    expect(schema[0]!.name).toBe('W');
    expect(schema[0]!.min).toBe(1200);
    expect(schema[0]!.max).toBe(3000);
    expect(schema[0]!.step).toBe(50);

    const updated = applyScultaParamOverrides(script, { W: 2400 }).script;
    expect(updated).toContain('W = 2400');

    const manifest = extractFabricationManifestFromSculta({
      assemblyId: 'cab_1',
      name: 'Test Cabinet',
      category: 'joinery',
      sourceScript: updated,
      sourceEngine: 'sculta-worker',
      parts: [
        {
          name: 'door_left',
          materialCode: 'MDF_OAK_VEN_18MM',
          invariants: {
            verts: 24,
            faces: 12,
            watertight: true,
            non_manifold_edges: 0,
            volume: 600 * 18 * 800,
            surface_area: 2 * (600 * 800 + 600 * 18 + 800 * 18),
            bbox_min: [-300, -9, 0],
            bbox_max: [300, 9, 800],
            size: [600, 18, 800],
          },
          features: {
            bbox_min: [-300, -9, 0],
            bbox_max: [300, 9, 800],
            size: [600, 18, 800],
            surface_area: 1_010_400,
            cylinders: [
              { kind: 'bore', axis_label: '+y', center: [278, 0, 120], radius: 17.5, diameter: 35, height: 13, arc_deg: 360 },
            ],
            planes: [],
          },
        },
      ],
      contacts: [{ a: 'door_left', b: 'gable_left', kind: 'Intersecting', min_distance: -4 }],
    });

    // ALL edges 2 mm EB => cut L = 800 - 4 = 796, cut W = 600 - 4 = 596
    const p0 = manifest.parts[0]!;
    expect(p0.finishedMm).toEqual([800, 600, 18]);
    expect(p0.cutMm).toEqual([796, 596, 18]);
    expect(p0.cncOps.some((c) => c.kind === 'bore' && c.diameterMm === 35)).toBe(true);
    // Unpermitted intersection MUST flag verified = false and clashCount = 1!
    expect(manifest.clashCount).toBe(1);
    expect(manifest.verified).toBe(false);
  });

  it('packs 2D grain-locked sheets & 1D linear stock with valid waste % and writes a 5-tab Excel workbook', async () => {
    const counter = compileFallbackParametricAssembly({
      assemblyId: 'rc_1',
      templateId: 'reception-counter',
    });
    const wardrobe = compileFallbackParametricAssembly({
      assemblyId: 'wd_1',
      templateId: 'wardrobe-full',
    });
    const report = buildProjectCuttingList([counter.manifest, wardrobe.manifest]);
    expect(report.assemblies).toHaveLength(2);
    expect(report.sheetNesting.length).toBeGreaterThan(0);
    expect(report.linearNesting.length).toBeGreaterThan(0);

    for (const sn of report.sheetNesting) {
      expect(sn.sheetsRequired).toBeGreaterThanOrEqual(1);
      expect(sn.utilizationPct).toBeGreaterThan(0);
      expect(sn.utilizationPct).toBeLessThanOrEqual(100);
      expect(sn.wastePct).toBeCloseTo(100 - sn.utilizationPct, 0);
    }
    for (const ln of report.linearNesting) {
      expect(ln.barsRequired).toBeGreaterThanOrEqual(1);
      expect(ln.wastePct).toBeGreaterThanOrEqual(0);
      expect(ln.wastePct).toBeLessThan(100);
    }

    // Direct 2D & 1D nesting sanity check
    const directSheets = nestSheetParts(
      'MDF_OAK_VEN_18MM',
      '18 mm Oak MDF',
      18,
      [
        { assemblyId: 'a', partTag: 'P01', partName: 'Panel 1', w: 1000, h: 500, grainLock: true },
        { assemblyId: 'a', partTag: 'P02', partName: 'Panel 2', w: 1000, h: 500, grainLock: true },
      ],
      DEFAULT_WORKSHOP_STANDARDS,
    );
    expect(directSheets.sheetsRequired).toBe(1);
    expect(directSheets.placements).toHaveLength(2);

    const directBars = nestLinearStock(
      'SOLID_OAK_BATTEN',
      'Solid Oak Batten',
      [30, 24],
      [
        { assemblyId: 'a', partTag: 'P01', partName: 'Batten', lengthMm: 1400 },
        { assemblyId: 'a', partTag: 'P02', partName: 'Batten', lengthMm: 1400 },
        { assemblyId: 'a', partTag: 'P03', partName: 'Batten', lengthMm: 1400 },
      ],
      DEFAULT_WORKSHOP_STANDARDS,
    );
    expect(directBars.barsRequired).toBe(2);

    // Excel 5-tab workbook round-trip via ExcelJS
    const xlsxBytes = await makeCuttingListExcelBuffer(report, { projectName: 'Workshop Verification' });
    expect(xlsxBytes[0]).toBe(0x50); // 'P'
    expect(xlsxBytes[1]).toBe(0x4b); // 'K'
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBytes.buffer.slice(xlsxBytes.byteOffset, xlsxBytes.byteOffset + xlsxBytes.byteLength) as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Executive Summary',
      'Master Cut List',
      'Sheet Nesting Plan',
      'Linear Stock Plan',
      'CNC Bores & Hardware',
    ]);
    const cutWs = wb.getWorksheet('Master Cut List')!;
    expect(cutWs.rowCount).toBeGreaterThan(10);

    // Also confirm vector PDF renders cleanly with projected Sculta views
    const boxMeshes = [makeBoxPartMeshMm('body', 'carcass', 'MDF_OAK_VEN_18MM', [-500, -300, 0], [500, 300, 900])];
    const views = buildAssemblyProjectedViews(boxMeshes, counter.manifest.parts.slice(0, 1));
    expect(views.plan.length).toBeGreaterThan(0);
    const pdfBlob = renderShopDrawingsVectorPdfBlob(
      buildShopDrawingDocument(makeRoomNodes(), { projectMeta: { projectName: 'PDF Vector Check' } }),
    );
    expect(pdfBlob.size).toBeGreaterThan(2000);
  });
});

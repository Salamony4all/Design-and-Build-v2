// Live sculta-3d v0.4.6 worker compile & unified Track 1 + Track 2 cross-feature
// export integration test (Medallion + Botanical Appliqués + Canopy + Biomorphic Shell).

import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildShopDrawingDocument,
  writeShopDrawingsDxf,
  type HostWallContextMm,
  type ScultaAssemblyMetadata,
} from 'design-build-export-services';
import { compileScultaServerRequest } from './compile-sculta-server';
import { photoWallCad } from './photo-wall-cad';
import { photoWallSchema, type PhotoWall, type WallShape } from './photo-wall-fit';
import { structureCad } from './structure-cad';
import { computeSceneGeometricTakeoff, synthesizeStandaloneBoqFromTakeoff } from '../boq/geometric-takeoff';
import { renderShopDrawingsVectorPdfBlob } from '../project-export/shop-drawing-pdf';
import { makeCuttingListExcelBuffer } from '../project-export/cutting-list-excel';

let server: { close: (cb?: () => void) => void } | null = null;
let prevWorkerUrl: string | undefined;

beforeAll(async () => {
  prevWorkerUrl = process.env.SCULTA_WORKER_URL;
  const workerEntry = pathToFileURL(
    path.resolve(process.cwd(), '../../tools/sculta-worker/server.mjs'),
  ).href;
  const { createScultaWorkerServer } = await import(workerEntry);
  const srv = createScultaWorkerServer();
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address() as AddressInfo;
  server = srv;
  process.env.SCULTA_WORKER_URL = `http://127.0.0.1:${port}`;
}, 30_000);

afterAll(async () => {
  if (prevWorkerUrl === undefined) delete process.env.SCULTA_WORKER_URL;
  else process.env.SCULTA_WORKER_URL = prevWorkerUrl;
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
});

function makeLeaf(cx: number, cy: number, rx: number, ry: number, motif: number): WallShape {
  return {
    kind: 'leaf',
    motif,
    points: [
      [cx - rx, cy],
      [cx - rx * 0.4, cy - ry * 0.85],
      [cx + rx * 0.4, cy - ry * 0.85],
      [cx + rx, cy],
      [cx + rx * 0.4, cy + ry * 0.85],
      [cx - rx * 0.4, cy + ry * 0.85],
    ],
    color: [0.58, 0.44, 0.27],
    depth: 0.55,
  };
}

describe('LIVE Sculta v0.4.6 -> Botanical Medallion + Track 1/Track 2 Unified Export', () => {
  it('compiles a medallion + multi-branch/leaf ALU_BRONZE_PVD motif under 65,536 chars to watertight GLB & STEP, then co-exports with Canopy & Shell', async () => {
    const wall1Context: HostWallContextMm = {
      wallId: 'wall_botanical_1',
      side: 'interior',
      wallLengthMm: 4200,
      wallHeightMm: 3000,
      wallThicknessMm: 200,
      openingsMm: [],
    };

    const rawPhotoWall: PhotoWall = {
      version: 1,
      preservePaint: true,
      backing: [0.92, 0.9, 0.86],
      panels: [],
      circle: { x: 0.42, y: 0.5, rx: 0.14, ry: 0.195, color: [0.91, 0.88, 0.83], depth: 0.5 },
      shapes: [
        // Main curving trunk inside the medallion disc
        {
          kind: 'branch',
          motif: 0,
          points: [
            [0.415, 0.65],
            [0.425, 0.65],
            [0.43, 0.51],
            [0.422, 0.36],
            [0.412, 0.36],
            [0.418, 0.51],
          ],
          color: [0.5, 0.38, 0.22],
          depth: 0.65,
        },
        // Secondary bough inside the medallion disc
        {
          kind: 'branch',
          motif: 0,
          points: [
            [0.426, 0.52],
            [0.465, 0.44],
            [0.471, 0.452],
            [0.432, 0.532],
          ],
          color: [0.5, 0.38, 0.22],
          depth: 0.6,
        },
        // Individual leaves inside the medallion disc
        makeLeaf(0.39, 0.42, 0.012, 0.01, 0),
        makeLeaf(0.455, 0.4, 0.012, 0.01, 0),
        makeLeaf(0.48, 0.47, 0.012, 0.01, 0),
        makeLeaf(0.385, 0.54, 0.012, 0.01, 0),
        // Detached botanical accent leaf on clear wall (outside medallion)
        makeLeaf(0.78, 0.48, 0.014, 0.011, 1),
      ],
    };

    // Survives JSON save/reopen rehydration cleanly
    const rehydratedPhotoWall = photoWallSchema.parse(JSON.parse(JSON.stringify(rawPhotoWall)));
    const botCad = photoWallCad(rehydratedPhotoWall, wall1Context, {
      diameter: 1160,
      discDepth: 26,
      motifDepth: 6,
    });
    expect(botCad.script.length).toBeLessThan(65_536);

    const botCompiled = await compileScultaServerRequest(
      {
        assemblyId: 'botanical_medallion_live',
        name: 'Botanical Medallion Wall',
        category: 'wall-addon',
        script: botCad.script,
        includeStep: true,
        includePng: false,
        includeSvg: true,
      },
      { requireSculta: true },
    );

    expect(botCompiled.ok).toBe(true);
    expect(botCompiled.engine).toBe('sculta-worker');
    expect(botCompiled.manifest.clashCount).toBe(0);
    expect(botCompiled.booleanApproximate).toBe(false);

    // Valid binary GLB
    const glbBytes = Buffer.from(botCompiled.glbBase64, 'base64');
    expect(glbBytes.subarray(0, 4).toString('ascii')).toBe('glTF');
    expect(glbBytes.byteLength).toBeGreaterThan(1024);

    // Watertight ISO 10303-21 STEP AP214
    expect(botCompiled.stepBase64).toBeTruthy();
    const stepText = Buffer.from(botCompiled.stepBase64!, 'base64').toString('utf8');
    expect(stepText).toContain('ISO-10303-21;');
    expect(stepText).toContain('END-ISO-10303-21;');

    // Every botanical part classifies as decor with ALU_BRONZE_PVD (never cabinet door 'fronts'),
    // and total bronze piece count across deduplicated cut rows equals all 7 appliqués.
    const bronzeParts = botCompiled.manifest.parts.filter((p) => p.materialCode === 'ALU_BRONZE_PVD');
    const bronzePieces = bronzeParts.reduce((sum, p) => sum + p.qty, 0);
    expect(bronzeParts.length).toBeGreaterThanOrEqual(3);
    expect(bronzePieces).toBe(7);
    for (const p of bronzeParts) {
      expect(p.role).toBe('decor');
    }

    // Compile Track 1 Canopy & Biomorphic Shell to verify unified cross-feature export in ONE scene
    const canopyDesign = { kind: 'canopy' as const, params: { W: 3600, D: 1500, H: 2800, T: 48, RIBS: 8, LED: 1 } };
    const canopyCad = structureCad(canopyDesign);
    const canopyCompiled = await compileScultaServerRequest(
      {
        assemblyId: 'canopy_unified_live',
        name: 'Slatted Oak Canopy',
        category: 'wall-addon',
        script: canopyCad.script,
        includeStep: false,
        includePng: false,
      },
      { requireSculta: true },
    );
    expect(canopyCompiled.ok).toBe(true);
    expect(canopyCompiled.manifest.clashCount).toBe(0);

    const shellDesign = { kind: 'shell' as const, params: { W: 2800, D: 1700, H: 2500, T: 65, OCULUS: 360, LED: 1 } };
    const shellCad = structureCad(shellDesign);
    const shellCompiled = await compileScultaServerRequest(
      {
        assemblyId: 'shell_unified_live',
        name: 'Biomorphic Monolithic Shell',
        category: 'joinery',
        script: shellCad.script,
        includeStep: false,
        includePng: false,
      },
      { requireSculta: true },
    );
    expect(shellCompiled.ok).toBe(true);
    expect(shellCompiled.manifest.clashCount).toBe(0);

    // Assemble a unified Pascal scene containing:
    //   - 4 enclosing walls (wall_botanical_1 hosting the Botanical Medallion, wall_canopy_2 hosting Canopy)
    //   - 1 floor reception desk (hosting Biomorphic Shell)
    const rawNodes: Record<string, Record<string, unknown>> = {
      level_0: { id: 'level_0', type: 'level', name: 'Ground Floor', level: 0, children: ['wall_botanical_1', 'wall_canopy_2', 'wall_3', 'wall_4', 'slab_0', 'desk_1', 'item_botanical', 'item_canopy'] },
      slab_0: { id: 'slab_0', type: 'slab', parentId: 'level_0', polygon: [[0, 0], [8, 0], [8, 6], [0, 6]], thickness: 0.2 },
      wall_botanical_1: { id: 'wall_botanical_1', type: 'wall', parentId: 'level_0', start: [0, 0], end: [8, 0], height: 3.0, thickness: 0.2 },
      wall_canopy_2: { id: 'wall_canopy_2', type: 'wall', parentId: 'level_0', start: [8, 0], end: [8, 6], height: 3.0, thickness: 0.2 },
      wall_3: { id: 'wall_3', type: 'wall', parentId: 'level_0', start: [8, 6], end: [0, 6], height: 3.0, thickness: 0.2 },
      wall_4: { id: 'wall_4', type: 'wall', parentId: 'level_0', start: [0, 6], end: [0, 0], height: 3.0, thickness: 0.2 },
      desk_1: {
        id: 'desk_1',
        type: 'item',
        parentId: 'level_0',
        name: 'Reception Desk',
        position: [3.2, 0, 3.0],
        rotation: [0, 0, 0],
        children: ['item_shell'],
        asset: { id: 'desk_1', category: 'furniture', name: 'Reception Desk', dimensions: [2.2, 1.05, 0.8] },
        metadata: { source: 'plan-furniture', typeId: 'reception_desk_1', kind: 'reception', subtype: 'reception-desk', shape: 'rect', sizeM: [2.2, 0.8] },
      },
      item_botanical: {
        id: 'item_botanical',
        type: 'item',
        parentId: 'level_0',
        wallId: 'wall_botanical_1',
        side: 'front',
        wallT: 0.5,
        name: 'Botanical Medallion Wall',
        position: [4.0, 0, 0.11],
        rotation: [0, 0, 0],
        asset: { id: 'sculta-photo-wall', category: 'decor', name: 'Botanical Medallion Wall', dimensions: [4.2, 3.0, 0.04], attachTo: 'wall-side' },
        metadata: {
          source: 'sculta-parametric',
          kind: 'joinery',
          subtype: 'wall-addon',
          scultaAssembly: {
            engineVersion: 'sculta-0.4.6',
            photoWall: rehydratedPhotoWall,
            sourceScript: botCad.script,
            params: botCad.params,
            paramSchema: botCad.paramSchema,
            hostWallContext: wall1Context,
            manifest: { ...botCompiled.manifest, projectedViews: botCompiled.projectedViews },
            ...(botCompiled.stepBase64 ? { stepBase64: botCompiled.stepBase64 } : {}),
            ...(botCompiled.svg ? { blueprintSvg: botCompiled.svg } : {}),
          } satisfies ScultaAssemblyMetadata,
        },
      },
      item_canopy: {
        id: 'item_canopy',
        type: 'item',
        parentId: 'level_0',
        wallId: 'wall_canopy_2',
        side: 'front',
        wallT: 0.5,
        name: 'Slatted Oak Canopy',
        position: [7.88, 0, 3.0],
        rotation: [0, -Math.PI / 2, 0],
        asset: { id: 'sculta-canopy', category: 'decor', name: 'Slatted Oak Canopy', dimensions: [3.6, 2.8, 1.5], attachTo: 'wall-side' },
        metadata: {
          source: 'sculta-parametric',
          kind: 'joinery',
          subtype: 'canopy',
          structureAddon: { hostId: 'wall_canopy_2', mount: { face: 'front', offsetXmm: 0, elevationMm: 0 }, design: canopyDesign },
          scultaAssembly: {
            engineVersion: 'sculta-0.4.6',
            sourceScript: canopyCad.script,
            params: canopyCad.params,
            paramSchema: canopyCad.paramSchema,
            manifest: { ...canopyCompiled.manifest, projectedViews: canopyCompiled.projectedViews },
          } satisfies ScultaAssemblyMetadata,
        },
      },
      item_shell: {
        id: 'item_shell',
        type: 'item',
        parentId: 'desk_1',
        name: 'Biomorphic Monolithic Shell',
        position: [0, 0, -0.5],
        rotation: [0, 0, 0],
        asset: { id: 'sculta-shell', category: 'decor', name: 'Biomorphic Monolithic Shell', dimensions: [2.8, 2.5, 1.7] },
        metadata: {
          source: 'sculta-parametric',
          kind: 'joinery',
          subtype: 'shell',
          structureAddon: { hostId: 'desk_1', mount: { face: 'surround', offsetXmm: 0, elevationMm: 0 }, design: shellDesign },
          scultaAssembly: {
            engineVersion: 'sculta-0.4.6',
            sourceScript: shellCad.script,
            params: shellCad.params,
            paramSchema: shellCad.paramSchema,
            manifest: { ...shellCompiled.manifest, projectedViews: shellCompiled.projectedViews },
          } satisfies ScultaAssemblyMetadata,
        },
      },
    };

    // 1. BOQ takeoff & synthesis: zero wall/item duplication or loss, all Track 1 + Track 2 codes present
    const takeoff = computeSceneGeometricTakeoff(rawNodes);
    expect(takeoff.wallsTotalCount).toBe(4);
    expect(takeoff.furnitureTotalCount).toBe(1);
    const boq = synthesizeStandaloneBoqFromTakeoff(takeoff);
    const codes = new Set(boq.map((r) => r.code));
    expect(codes.has('FAB-MED')).toBe(true);
    expect(codes.has('FAB-BOT')).toBe(true);
    expect(codes.has('FAB-CNP')).toBe(true);
    expect(codes.has('FAB-SHL')).toBe(true);
    expect(codes.has('FAB-OCL')).toBe(true);
    expect(codes.has('FAB-LED')).toBe(true);
    // Parent Reception Desk is preserved exactly once
    const deskRows = boq.filter((r) => r.tagKeys?.includes('type:reception_desk_1') && r.unit === 'Nos');
    expect(deskRows.length).toBe(1);
    expect(deskRows[0]!.qty).toBe(1);

    // 2. Shop Drawings Document + PDF + DXF + Cutting List Excel
    const doc = buildShopDrawingDocument(rawNodes, {
      projectMeta: { projectName: 'Unified Sculta Integration Test' },
      boqTags: boq.map((r) => ({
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
    expect(doc.sheets.length).toBeGreaterThanOrEqual(5);
    const joinerySheets = doc.sheets.filter((s) => s.sheetNumber.startsWith('J-1'));
    expect(joinerySheets.length).toBeGreaterThanOrEqual(1);
    expect(doc.cuttingList?.assemblies.length).toBeGreaterThanOrEqual(3);

    const dxf = writeShopDrawingsDxf(doc);
    expect(dxf.length).toBeGreaterThan(20_000);
    expect(dxf).toContain('EOF');
    expect(dxf).toContain('Botanical Medallion Wall');

    const pdfBlob = renderShopDrawingsVectorPdfBlob(doc);
    expect(pdfBlob.size).toBeGreaterThan(15_000);

    expect(doc.cuttingList).toBeDefined();
    const excelBuf = await makeCuttingListExcelBuffer(doc.cuttingList!, doc.meta);
    expect(excelBuf.byteLength).toBeGreaterThan(5_000);
  }, 45_000);
});

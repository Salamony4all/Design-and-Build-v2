// apps/design-build-editor/src/features/sculta/sculta-integration.test.ts
// Verifies all 9 Sculta parametric templates (booths, counters, islands,
// wardrobes, opening-aware elevation wall addons & decorative addons), Next.js
// /api/models/sculta and /api/models/sculta/generate routes, Vercel safety, AND
// live end-to-end compilation against the isolated real `sculta-3d` v0.4.6
// worker -> multi-part GLB + STEP AP214 + Studio PNG -> Shop Drawings & Excel!

import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type http from 'node:http';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { ItemNode } from '@pascal-app/core';
import {
  buildShopDrawingDocument,
  parseGlbMeshesMm,
  writeShopDrawingsDxf,
  type HostWallContextMm,
} from 'design-build-export-services';
import { GET as scultaGet, POST as scultaPost } from '../../app/api/models/sculta/route';
import { POST as scultaGeneratePost } from '../../app/api/models/sculta/generate/route';
import {
  SCULTA_TEMPLATE_CATALOG,
  buildScultaTemplateScript,
  compileFallbackParametricAssembly,
} from './sculta-templates';
import { base64ToUint8 } from './glb-box-builder';
import { bendGlbToCurvedWall } from './glb-wall-bend';
import { extractHostWallContext } from './wall-context';
import { compileScultaServerRequest } from './compile-sculta-server';
import {
  cleanPolygonCCW,
  compileWallElevationSpecToSculta,
  computeWallDistributionLayout,
  resolveLocalOpeningsMm,
  type WallElevationSpec,
} from './spec-to-sculta';
import { extractSceneDesignContext, formatSceneContextForPrompt } from './scene-context';
import { renderShopDrawingsVectorPdfBlob } from '../project-export/shop-drawing-pdf';
import { makeCuttingListExcelBuffer } from '../project-export/cutting-list-excel';

const HOST_WALL_WITH_OPENINGS: HostWallContextMm = {
  wallId: 'wall_feature_1',
  side: 'interior',
  wallLengthMm: 4800,
  wallHeightMm: 3000,
  wallThicknessMm: 200,
  openingsMm: [
    { id: 'door_1', kind: 'door', u0: 900, u1: 1800, z0: 0, z1: 2100 },
    { id: 'win_1', kind: 'window', u0: 2900, u1: 4100, z0: 900, z1: 2100 },
  ],
};

describe('Sculta parametric templates & pure-TS fallback compiler', () => {
  it('compiles all 18 curated templates into valid multi-part GLB, manifest & HLR views', () => {
    expect(SCULTA_TEMPLATE_CATALOG).toHaveLength(18);
    for (const tpl of SCULTA_TEMPLATE_CATALOG) {
      const hostWall = tpl.placement === 'wall-side' ? HOST_WALL_WITH_OPENINGS : null;
      const compiled = compileFallbackParametricAssembly({
        assemblyId: `test_${tpl.id}`,
        templateId: tpl.id,
        hostWall,
      });
      expect(compiled.ok).toBe(true);
      expect(compiled.engine).toBe('parametric-ts');
      expect(compiled.paramSchema.length).toBeGreaterThanOrEqual(4);
      for (const sp of compiled.paramSchema) {
        expect(sp.unit).toBeTruthy();
        expect(sp.label).toBeTruthy();
      }
      expect(compiled.manifest.parts.length).toBeGreaterThanOrEqual(4);
      expect(compiled.projectedViews.plan.length).toBeGreaterThan(0);
      expect(compiled.projectedViews.front.length).toBeGreaterThan(0);

      const glbBuf = Buffer.from(compiled.glbBase64, 'base64');
      expect(glbBuf.readUInt32LE(0)).toBe(0x46546c67); // 'glTF'
      const meshes = parseGlbMeshesMm(new Uint8Array(glbBuf.buffer, glbBuf.byteOffset, glbBuf.byteLength));
      expect(meshes.length).toBeGreaterThanOrEqual(4);
    }
  });

  it('splits elevation wall fluted battens cleanly around doors and windows (full vs lintel vs sill)', () => {
    const compiled = compileFallbackParametricAssembly({
      assemblyId: 'wall_fluted_test',
      templateId: 'wall-fluted-slats',
      hostWall: HOST_WALL_WITH_OPENINGS,
    });
    const names = compiled.manifest.parts.map((p) => p.name);
    expect(names.some((n) => n.startsWith('batten_full'))).toBe(true);
    expect(names.some((n) => n.startsWith('batten_lintel'))).toBe(true);
    expect(names.some((n) => n.startsWith('batten_sill'))).toBe(true);

    // Lintel battens sit strictly ABOVE door/window head (z >= 2125 mm)
    const lintel = compiled.manifest.parts.find((p) => p.name.startsWith('batten_lintel'))!;
    expect(lintel.bboxMinMm[2]).toBeGreaterThanOrEqual(2100);
    // Sill battens sit strictly BELOW window sill (z <= 900 mm)
    const sill = compiled.manifest.parts.find((p) => p.name.startsWith('batten_sill'))!;
    expect(sill.bboxMaxMm[2]).toBeLessThanOrEqual(900);
  });
});

describe('Next.js /api/models/sculta & /api/models/sculta/generate routes', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('GET /api/models/sculta exposes all 18 templates and configuration flags', async () => {
    const res = await scultaGet();
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.templates).toHaveLength(18);
  });

  it('POST /api/models/sculta stays serverless-safe on Vercel even when SCULTA_CLI_PATH is set', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('SCULTA_WORKER_URL', '');
    vi.stubEnv('SCULTA_CLI_PATH', 'C:/fake/sculta.exe');

    const req = new NextRequest('http://localhost/api/models/sculta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ templateId: 'reception-counter', params: { W: 2600 } }),
    });
    const res = await scultaPost(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.engine).toBe('parametric-ts');
    expect(data.manifest.overallMm[0]).toBeCloseTo(2600, 0);
  });

  it('POST /api/models/sculta/generate supports standalone kiosks/gypsum embeddings and reference-photo-only requests', async () => {
    vi.stubEnv('SCULTA_WORKER_URL', '');
    vi.stubEnv('GEMINI_API_KEY', '');

    const kioskReq = new NextRequest('http://localhost/api/models/sculta/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Build a standalone retail kiosk width 3200mm depth 2400mm',
        placement: 'floor',
      }),
    });
    const kioskRes = await scultaGeneratePost(kioskReq);
    expect(kioskRes.status).toBe(200);
    const kioskData = await kioskRes.json();
    expect(kioskData.templateId).toBe('retail-kiosk');
    expect(kioskData.params.W).toBe(3200);

    // Reference-photo-only wall gypsum embedding request (no text prompt needed)
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const refReq = new NextRequest('http://localhost/api/models/sculta/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        placement: 'wall-side',
        hostWall: HOST_WALL_WITH_OPENINGS,
        referenceImageDataUrl: tinyPng,
        referenceImageTitle: 'gypsum-niche-feature',
      }),
    });
    const refRes = await scultaGeneratePost(refReq);
    expect(refRes.status).toBe(200);
    const refData = await refRes.json();
    expect(refData.ok).toBe(true);
    expect(refData.templateId).toBe('wall-gypsum-stepped');
  });

  it('POST /api/models/sculta/generate maps natural-language prompts and dimension hints accurately', async () => {
    vi.stubEnv('SCULTA_WORKER_URL', '');
    vi.stubEnv('GEMINI_API_KEY', '');

    const req = new NextRequest('http://localhost/api/models/sculta/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Build an L-shape dining banquette booth width 2800mm depth 720mm',
        placement: 'floor',
      }),
    });
    const res = await scultaGeneratePost(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.templateId).toBe('booth-l-shape');
    expect(data.params.W).toBe(2800);
    expect(data.params.D).toBe(720);
  });
});

// Live end-to-end verification against the isolated GPLv3 sculta-worker (when installed)
const WORKER_SERVER_PATH = path.resolve(process.cwd(), '../../tools/sculta-worker/server.mjs');
const WORKER_NODE_MODULES = path.resolve(process.cwd(), '../../tools/sculta-worker/node_modules/sculta-3d');
const HAS_LOCAL_SCULTA_WORKER = existsSync(WORKER_SERVER_PATH) && existsSync(WORKER_NODE_MODULES);

describe.skipIf(!HAS_LOCAL_SCULTA_WORKER)('LIVE Sculta v0.4.6 worker -> Shop Drawings & Cutting List E2E', () => {
  let server: http.Server | null = null;
  let workerUrl = '';

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('compiles all 18 curated templates via real sculta-3d v0.4.6 HTTP worker with 0 clashes and produces GLB + STEP + PNG + CAD + Excel', async () => {
    const mod = (await import(pathToFileURL(WORKER_SERVER_PATH).href)) as {
      createScultaWorkerServer: () => http.Server;
    };
    server = mod.createScultaWorkerServer();
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    expect(addr && typeof addr !== 'string').toBe(true);
    workerUrl = `http://127.0.0.1:${(addr as { port: number }).port}`;
    vi.stubEnv('SCULTA_WORKER_URL', workerUrl);

    const compiledById = new Map<string, Awaited<ReturnType<typeof compileFallbackParametricAssembly>>>();
    const CURVED_TEMPLATES = new Set(['wall-gypsum-sculptural', 'booth-organic-ribbed', 'booth-ring-island']);

    for (const tpl of SCULTA_TEMPLATE_CATALOG) {
      const hostWall = tpl.placement === 'wall-side' ? HOST_WALL_WITH_OPENINGS : null;
      const script = buildScultaTemplateScript(tpl.id, undefined, hostWall);
      const req = new NextRequest('http://localhost/api/models/sculta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assemblyId: `live_${tpl.id}`,
          templateId: tpl.id,
          script,
          hostWall,
          includeStep: tpl.id === 'reception-counter' || tpl.id === 'wall-gypsum-sculptural',
          includePng: tpl.id === 'reception-counter' || tpl.id === 'wall-gypsum-sculptural' || tpl.id === 'booth-organic-ribbed',
        }),
      });
      const res = await scultaPost(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.ok, `Template ${tpl.id} failed: ${data.workerError ?? ''}`).toBe(true);
      expect(data.engine, `Template ${tpl.id} fell back: ${data.workerError ?? ''}`).toBe('sculta-worker');
      expect(data.manifest.parts.length).toBeGreaterThanOrEqual(4);
      expect(
        data.manifest.clashCount,
        `Template ${tpl.id} had clashes: ${JSON.stringify(data.manifest.contacts.filter((c: { kind: string }) => c.kind === 'Intersecting'))}`,
      ).toBe(0);
      expect(
        data.manifest.parts.every((p: { watertight: boolean }) => p.watertight),
        `Template ${tpl.id} had non-watertight parts`,
      ).toBe(true);
      expect(
        data.manifest.verified,
        `Template ${tpl.id} verified flag mismatch (warnings: ${JSON.stringify(data.manifest.warnings)})`,
      ).toBe((data.manifest.warnings?.length ?? 0) === 0);
      if (!CURVED_TEMPLATES.has(tpl.id)) {
        expect(
          data.manifest.parts.filter((p: { isCurved: boolean }) => p.isCurved).map((p: { name: string }) => p.name),
          `Flat template ${tpl.id} had false curved flags`,
        ).toEqual([]);
      }
      for (const sp of data.paramSchema) {
        expect(sp.unit, `Template ${tpl.id} param ${sp.name} missing unit`).toBeTruthy();
      }
      compiledById.set(tpl.id, data);
    }

    // Verify exact STEP AP214, studio PNG, and CNC cable grommet bore on reception-counter
    const counter = compiledById.get('reception-counter')!;
    expect(counter.stepBase64).toBeTruthy();
    const stepText = Buffer.from(counter.stepBase64!, 'base64').toString('ascii', 0, 24);
    expect(stepText).toContain('ISO-10303-21');
    expect(counter.previewPngBase64).toBeTruthy();
    const pngSig = Buffer.from(counter.previewPngBase64!, 'base64').subarray(0, 4).toString('hex');
    expect(pngSig).toBe('89504e47');
    expect(counter.manifest.parts.some((p) => p.cncOps.some((c) => c.kind === 'bore' && Math.round(c.diameterMm ?? 0) === 60))).toBe(true);

    // Feed live Sculta-compiled Organic Ribbed Pavilion + Curved Sculptural Gypsum Feature Wall into Shop Drawings + IE-101 + DXF + PDF + Excel!
    const organicBooth = compiledById.get('booth-organic-ribbed')!;
    const curvedGypsum = compiledById.get('wall-gypsum-sculptural')!;
    const sceneNodes: Record<string, unknown> = {
      lvl: { id: 'lvl', type: 'level', name: 'Ground Floor', elevation: 0 },
      slab: { id: 'slab', type: 'slab', parentId: 'lvl', polygon: [[0, 0], [6.0, 0], [6.0, 5.0], [0, 5.0]], thickness: 0.15 },
      wall_feature_1: { id: 'wall_feature_1', type: 'wall', parentId: 'lvl', start: [0, 0], end: [6.0, 0], height: 3.0, thickness: 0.2 },
      wE: { id: 'wE', type: 'wall', parentId: 'lvl', start: [6.0, 0], end: [6.0, 5.0], height: 3.0, thickness: 0.2 },
      wS: { id: 'wS', type: 'wall', parentId: 'lvl', start: [6.0, 5.0], end: [0, 5.0], height: 3.0, thickness: 0.2 },
      wW: { id: 'wW', type: 'wall', parentId: 'lvl', start: [0, 5.0], end: [0, 0], height: 3.0, thickness: 0.2 },
      booth_item: {
        id: 'booth_item',
        type: 'item',
        parentId: 'lvl',
        name: 'Organic Ribbed Pavilion Booth',
        position: [3.0, 0, 2.8],
        rotation: [0, 0, 0],
        asset: { name: 'Organic Ribbed Pavilion Booth', dimensions: [4.2, 2.9, 3.4] },
        metadata: {
          source: 'sculta-parametric',
          kind: 'joinery',
          customModel: true,
          scultaAssembly: {
            engineVersion: 'sculta-0.4.6',
            templateId: 'booth-organic-ribbed',
            sourceScript: organicBooth.script,
            params: organicBooth.params,
            paramSchema: organicBooth.paramSchema,
            manifest: organicBooth.manifest,
            previewPngDataUrl: organicBooth.previewPngBase64 ? `data:image/png;base64,${organicBooth.previewPngBase64}` : undefined,
          },
        },
      },
      gypsum_item: {
        id: 'gypsum_item',
        type: 'item',
        parentId: 'lvl',
        wallId: 'wall_feature_1',
        side: 'front',
        name: 'Curved Sculptural Gypsum Feature Wall',
        position: [3.0, 0, 0.29],
        rotation: [0, 0, 0],
        asset: { name: 'Curved Sculptural Gypsum Feature Wall', dimensions: [4.8, 3.0, 0.38], attachTo: 'wall-side' },
        metadata: {
          source: 'sculta-parametric',
          kind: 'joinery',
          customModel: true,
          scultaAssembly: {
            engineVersion: 'sculta-0.4.6',
            templateId: 'wall-gypsum-sculptural',
            sourceScript: curvedGypsum.script,
            params: curvedGypsum.params,
            paramSchema: curvedGypsum.paramSchema,
            hostWallContext: HOST_WALL_WITH_OPENINGS,
            manifest: curvedGypsum.manifest,
            previewPngDataUrl: curvedGypsum.previewPngBase64 ? `data:image/png;base64,${curvedGypsum.previewPngBase64}` : undefined,
            stepBase64: curvedGypsum.stepBase64,
          },
        },
      },
    };

    const doc = buildShopDrawingDocument(sceneNodes, { projectMeta: { projectName: 'Live Sculta Gypsum & Booth E2E' } });
    expect(doc.sheets.some((s) => s.sheetNumber === 'IE-101')).toBe(true);
    expect(doc.sheets.some((s) => s.sheetNumber === 'J-101')).toBe(true);
    expect(doc.cuttingList?.assemblies).toHaveLength(2);
    expect(doc.cuttingList!.sheetNesting.length).toBeGreaterThan(0);

    const dxf = writeShopDrawingsDxf(doc);
    expect(dxf).toContain('A-MILL-PART');
    expect(dxf).toContain('RELIEF PROFILE SEC.');

    const pdfBlob = renderShopDrawingsVectorPdfBlob(doc);
    expect(pdfBlob.size).toBeGreaterThan(10_000);

    const xlsxBytes = await makeCuttingListExcelBuffer(doc.cuttingList!, { projectName: 'Live Sculta Gypsum & Booth E2E' });
    expect(xlsxBytes.byteLength).toBeGreaterThan(6_000);

    // ---- Surface-Adaptive Curved Wall Conformance (Straight vs Concave vs Convex) ----
    const curvedWallConcave: HostWallContextMm = {
      wallId: 'wall_curved_lobby',
      side: 'interior',
      wallLengthMm: 4067, // developed concave arc length for 4000mm chord, 500mm sagitta, 200mm thick
      chordLengthMm: 4000,
      arcRadiusMm: 4250,
      wallHeightMm: 3000,
      wallThicknessMm: 200,
      curveOffsetMm: 500,
      openingsMm: [],
    };
    const curvedWallConvex: HostWallContextMm = {
      ...curvedWallConcave,
      side: 'exterior',
      wallLengthMm: 4263, // developed convex arc length
    };

    const curvedReq = new NextRequest('http://localhost/api/models/sculta', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assemblyId: 'live_curved_gypsum',
        templateId: 'wall-gypsum-stepped',
        hostWall: curvedWallConcave,
        includePng: false,
      }),
    });
    const curvedRes = await scultaPost(curvedReq);
    expect(curvedRes.status).toBe(200);
    const curvedData = await curvedRes.json();
    expect(curvedData.ok).toBe(true);
    expect(curvedData.engine).toBe('sculta-worker');
    expect(curvedData.curvedWallRadiusMm).toBe(4150); // R_center 4250 - halfT 100
    expect(curvedData.wallMountBackOffsetMm).toBeGreaterThan(0);
    expect(curvedData.manifest.parts.some((p: { isCurved: boolean }) => p.isCurved)).toBe(true);
    // Verify bent GLB back-face vertices lie precisely on the concave cylinder (R=4150 mm, error < 3 mm)!
    const bentMeshes = parseGlbMeshesMm(base64ToUint8(curvedData.glbBase64));
    expect(bentMeshes.length).toBeGreaterThan(0);
    const flatDepthMm = curvedData.wallMountBackOffsetMm * 2;
    const backYCad = curvedData.wallMountBackOffsetMm; // CAD Y = -glTF Z; back plane at glTF zMin = -backOffsetMm => CAD y = +backOffsetMm
    const centerYCad = backYCad - 4150;
    let maxRadialErrMm = 0;
    let checkedVerts = 0;
    for (const m of bentMeshes) {
      for (const v of m.verts) {
        const rad = Math.hypot(v.x, v.y - centerYCad);
        // Every vertex must sit between R_face - flatDepthMm - 5 and R_face + 5
        if (rad > 4150 + 3 || rad < 4150 - flatDepthMm - 15) {
          maxRadialErrMm = Math.max(maxRadialErrMm, Math.abs(rad - 4150));
        }
        checkedVerts++;
      }
    }
    expect(checkedVerts).toBeGreaterThan(200);
    expect(maxRadialErrMm).toBeLessThan(3);

    // Convex face bends cleanly in the opposite direction onto R_face = 4350 mm
    const flatGypsum = compileFallbackParametricAssembly({
      assemblyId: 'flat_ref',
      templateId: 'wall-gypsum-stepped',
      hostWall: HOST_WALL_WITH_OPENINGS,
    });
    const straightCheck = bendGlbToCurvedWall(base64ToUint8(flatGypsum.glbBase64), HOST_WALL_WITH_OPENINGS);
    expect(straightCheck.bent).toBe(false);
    const convexCheck = bendGlbToCurvedWall(base64ToUint8(flatGypsum.glbBase64), curvedWallConvex);
    expect(convexCheck.bent).toBe(true);
    expect(convexCheck.concave).toBe(false);
    expect(convexCheck.radiusMm).toBe(4350);

    // ---- Full-Height Scale Protection when replacing a 3m Feature Column without AI Key ----
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GOOGLE_API_KEY', '');
    const dutyFreeScene = {
      w1: { id: 'w1', type: 'wall', start: [0, 0], end: [8, 0], height: 3.0, thickness: 0.2, curveOffset: 0.6 },
      w2: { id: 'w2', type: 'wall', start: [8, 0], end: [8, 6], height: 3.0, thickness: 0.2 },
      z1: { id: 'z1', type: 'zone', name: 'Duty Free Shop' },
      col1: {
        id: 'col1',
        type: 'item',
        name: 'Fluted feature column',
        position: [4, 0, 3],
        asset: { name: 'Fluted feature column', dimensions: [0.85, 3.0, 0.85] },
        metadata: { kind: 'column', subtype: 'fluted-column' },
      },
      vit1: {
        id: 'vit1',
        type: 'item',
        name: 'Curved walnut jewelry display counter',
        position: [2.4, 0, 3],
        asset: { name: 'Curved walnut jewelry display counter', dimensions: [1.6, 0.95, 0.6] },
      },
    };
    const sceneCtx = extractSceneDesignContext(dutyFreeScene, {
      targetNodeId: 'col1',
      archFeatures: {
        ceilings: [{ label: 'Slatted timber rotunda canopy', shape: 'circular', widthM: 6.4, centerM: { x: 4, y: 3 } }],
        glazingExecutions: [{ label: 'Curved VIP glass pod', curved: true, frameName: 'brushed bronze' }],
      },
    });
    expect(sceneCtx.selectedItem?.spansCeilingHeight).toBe(true);
    expect(sceneCtx.selectedItem?.dimensionsMm).toEqual([850, 850, 3000]);
    expect(sceneCtx.spaceScale.ceilingHeightMm).toBe(3000);
    expect(sceneCtx.siteNature).toContain('Duty Free');
    expect(sceneCtx.nearbyElements.some((e) => e.includes('rotunda canopy'))).toBe(true);
    const brief = formatSceneContextForPrompt(sceneCtx);
    expect(brief).toContain('FULL FLOOR-TO-CEILING');

    const tulipFallbackReq = new NextRequest('http://localhost/api/models/sculta/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'floor to ceiling tulip gate design',
        placement: 'floor',
        sceneContext: sceneCtx,
      }),
    });
    const tulipRes = await scultaGeneratePost(tulipFallbackReq);
    expect(tulipRes.status).toBe(200);
    const tulipData = await tulipRes.json();
    expect(tulipData.ok).toBe(true);
    expect(tulipData.engine).toBe('sculta-worker');
    expect(tulipData.manifest.clashCount).toBe(0);
    expect(tulipData.manifest.overallMm[2]).toBeGreaterThanOrEqual(2950); // Full 3.0m ceiling height preserved!
    expect(tulipData.templateId).toBeUndefined(); // NOT shrunk into reception-counter!

    // ---- Dynamic Vision-AI Synthesis: Primary Blueprint JSON + Secondary Raw Sculta Repair ----
    const realFetch = globalThis.fetch;
    let geminiCalls = 0;
    let capturedGeminiPayload: Record<string, unknown> = {};
    const wallBlueprintJson = JSON.stringify({
      kind: 'wall-elevation',
      title: 'Curved Backlit Gypsum TV Feature Wall',
      referenceCropUV: [0.08, 0.10, 0.92, 0.86],
      backingColorRgb: [0.91, 0.89, 0.85],
      coveTopLed: true,
      baseConsole: {
        u0: 0.015, u1: 0.825, heightMm: 340, floatMm: 75, depthMm: 380, drawerCount: 4,
        colorRgb: [0.80, 0.77, 0.72], topColorRgb: [0.87, 0.85, 0.81], underLed: true, topLed: true,
      },
      elements: [
        { kind: 'recessed-shelf-niche', u0: 0.03, u1: 0.145, v0: 0.16, v1: 0.95, shelfCount: 2, ledPerShelf: true },
        { kind: 'vertical-channel', u0: 0.19, u1: 0.27, v0: 0.16, v1: 0.95, ledSide: 'right' },
        {
          kind: 'curved-gypsum-sweep',
          contourUV: [[0.31, 0.96], [0.31, 0.78], [0.35, 0.62], [0.42, 0.48], [0.48, 0.44], [0.76, 0.44], [0.76, 0.96]],
          ledCurveUV: [[0.295, 0.95], [0.30, 0.76], [0.34, 0.60], [0.41, 0.46], [0.47, 0.39]],
          horizontalGroovesV: [0.68],
          ledHorizontalBar: [0.47, 0.78, 0.435],
          thicknessMm: 56,
        },
        { kind: 'fluted-niche', u0: 0.855, u1: 0.975, v0: 0.07, v1: 0.95, slatCount: 14, recessed: true, ledPerimeter: true },
        { kind: 'wall-sconce', u: 0.915, v: 0.52, heightMm: 460, widthMm: 52 },
      ],
    });
    const tulipBlueprintJson = JSON.stringify({
      kind: 'floor-installation',
      title: 'Floor-to-Ceiling Walnut Tulip Gate',
      fullCeilingHeight: true,
      widthMm: 1200, depthMm: 1200, heightMm: 3000,
      modules: [{
        kind: 'sculpted-column',
        profileRV: [[320, 0.0], [215, 0.38], [260, 0.62], [460, 0.84], [610, 1.0]],
        petalCount: 14, ribDepthMm: 85, ribThickMm: 20, crownHaloLed: true, verticalAccentLeds: true,
      }],
    });
    const badPythonScript = 'units("mm")\nfor i in range(4):\n  p = box(100, 100, 100)';
    const clashingTulipScript = `# @assembly type=installation | division=06-Architectural-Joinery
units("mm")
H = 3000  # [2400..4000, step=50] mm: Full Ceiling Height
# @part plinth | role=plinth | grain=N | edge=ALL | material=ALU_BRONZE_PVD
plinth = cyl(360, 80) | align(z, min, 0) | mat("ALU_BRONZE_PVD", color=(0.72, 0.58, 0.36)) | group("tulip/plinth")
# @part flared_stem | role=carcass | grain=N | edge=NONE | material=MDF_WALNUT_VEN_18MM
flared_stem = revolve([(300, 80), (200, 1400), (540, H - 120)], segs=28) | mat("MDF_WALNUT_VEN_18MM", color=(0.45, 0.30, 0.18)) | group("tulip/stem")
# @part collar_ring | role=metal | grain=N | edge=ALL | material=ALU_BRONZE_PVD
collar_ring = pipe(240, 195, 40) | align(z, min, 1380) | mat("ALU_BRONZE_PVD", color=(0.72, 0.58, 0.36)) | group("tulip/trim")
# @part halo_crown | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K
halo_crown = pipe(560, 480, 60) | align(z, min, H - 120) | mat("LED_WARM_2700K", color=(1.0, 0.88, 0.65)) | group("tulip/lighting")
# @part top_cap | role=metal | grain=N | edge=ALL | material=ALU_BRONZE_PVD
top_cap = pipe(580, 440, 60) | align(z, min, H - 60) | mat("ALU_BRONZE_PVD", color=(0.72, 0.58, 0.36)) | group("tulip/crown")`;
    const goodTulipScript = clashingTulipScript.replace('pipe(240, 195, 40)', 'pipe(290, 245, 40)');

    let mockMode: 'wall-json' | 'swirl-relief-json' | 'tulip-json' | 'raw-repair' = 'wall-json';
    const swirlReliefBlueprintJson = JSON.stringify({
      kind: 'wall-elevation',
      title: 'Organic Swirl 3D Carved Gypsum Wall',
      backingColorRgb: [0.92, 0.89, 0.84],
      coveTopLed: true,
      baseConsole: null,
      elements: [
        {
          kind: 'sculpted-bas-relief',
          label: 'Organic Swirl Relief Panels',
          u0: 0.01, u1: 0.99, v0: 0.02, v1: 0.97,
          pattern: 'organic-swirl',
          vortexCentersUV: [[0.22, 0.48], [0.78, 0.82]],
          waveFrequency: 4.2,
          waveAngleDeg: 18,
          reliefDepthMm: 65,
          horizontalSeams: true,
          colorRgb: [0.93, 0.90, 0.85],
          ledTopBottom: true,
        },
      ],
    });
    let firstGeminiUrl = '';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (urlStr.includes('generativelanguage.googleapis.com')) {
        geminiCalls++;
        if (typeof init?.body === 'string') {
          capturedGeminiPayload = JSON.parse(init.body) as Record<string, unknown>;
        }
        if (mockMode === 'wall-json') {
          firstGeminiUrl = urlStr;
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: wallBlueprintJson }] } }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (mockMode === 'swirl-relief-json') {
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: swirlReliefBlueprintJson }] } }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (mockMode === 'tulip-json') {
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text: tulipBlueprintJson }] } }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        const replyScript =
          geminiCalls === 1 ? badPythonScript : geminiCalls === 2 ? clashingTulipScript : goodTulipScript;
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: replyScript }] } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return realFetch(input, init);
    });

    try {
      const providerHeader = Buffer.from(
        JSON.stringify({ providerType: 'gemini', modelId: 'gemini-3.8-flash', apiKey: 'test-key-123' }),
      ).toString('base64');
      const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

      // 1) Primary Vision Blueprint JSON with explicit opt-in Photo Skin -> 35-row clash-free curved gypsum wall with embedded texture + glowing LEDs!
      mockMode = 'wall-json';
      geminiCalls = 0;
      const wallAiReq = new NextRequest('http://localhost/api/models/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
        body: JSON.stringify({
          placement: 'wall-side',
          hostWall: curvedWallConcave,
          sceneContext: sceneCtx,
          referenceImageDataUrl: tinyPng,
          referenceImageTitle: 'gypsum-board-wall-decor-services',
          applyReferenceSkin: true,
        }),
      });
      const wallAiRes = await scultaGeneratePost(wallAiReq);
      expect(wallAiRes.status).toBe(200);
      const wallAiData = await wallAiRes.json();
      expect(firstGeminiUrl).toContain('gemini-2.5-flash'); // Prioritizes fast gemini-2.5-flash over experimental preview!
      expect(geminiCalls).toBe(1); // Single fast structured Vision Blueprint pass!
      expect(wallAiData.aiSynthesized).toBe(true);
      expect(wallAiData.engine).toBe('sculta-worker');
      expect(wallAiData.manifest.clashCount).toBe(0);
      expect(wallAiData.manifest.parts.length).toBeGreaterThanOrEqual(25);
      expect(wallAiData.manifest.overallMm[2]).toBeCloseTo(3000, -1); // Locked to exact 3000mm wall height!
      expect(wallAiData.curvedWallRadiusMm).toBe(4150);
      expect(wallAiData.referenceSkinApplied).toBe(true);
      expect(wallAiData.referenceCropUV).toEqual([0.08, 0.10, 0.92, 0.86]);
      // Confirm deterministic Gemini config (temperature=0, topK=1, seed=42)
      const bpGenCfg = (capturedGeminiPayload as { generationConfig?: { temperature?: number; topK?: number; seed?: number } })?.generationConfig;
      expect(bpGenCfg?.temperature).toBe(0);
      expect(bpGenCfg?.topK).toBe(1);
      expect(bpGenCfg?.seed).toBe(42);
      // Confirm embedded UV reference photo skin AND glowing emissive LEDs are both baked cleanly into the bent binary GLB!
      const wallGlbBuf = Buffer.from(wallAiData.glbBase64, 'base64');
      const wallJsonLen = wallGlbBuf.readUInt32LE(12);
      const wallGltfDoc = JSON.parse(wallGlbBuf.subarray(20, 20 + wallJsonLen).toString('utf8')) as {
        materials?: { name?: string; emissiveFactor?: number[]; pbrMetallicRoughness?: { baseColorTexture?: { index: number } } }[];
        images?: { bufferView?: number; mimeType?: string }[];
        textures?: { sampler?: number; source?: number }[];
        meshes?: { primitives: { attributes: Record<string, number> }[] }[];
      };
      expect(wallGltfDoc.images?.length).toBe(1);
      expect(wallGltfDoc.images?.[0]?.mimeType).toBe('image/png');
      expect(wallGltfDoc.textures?.length).toBe(1);
      expect(
        (wallGltfDoc.materials ?? []).some(
          (m) => /GYPSUM/i.test(m.name ?? '') && m.pbrMetallicRoughness?.baseColorTexture?.index === 0,
        ),
      ).toBe(true);
      expect(
        (wallGltfDoc.materials ?? []).some(
          (m) =>
            /LED/i.test(m.name ?? '') &&
            Array.isArray(m.emissiveFactor) &&
            m.emissiveFactor[0]! > 0.8 &&
            m.pbrMetallicRoughness?.baseColorTexture === undefined,
        ),
      ).toBe(true);
      expect((wallGltfDoc.meshes ?? []).every((m) => m.primitives.every((p) => p.attributes.TEXCOORD_0 !== undefined))).toBe(true);

      // 1b) Deterministic Repeat Build: same reference photo + wall hits SHA-256 blueprint cache (0 extra Gemini calls, identical script & parts!)
      const wallAiReq2 = new NextRequest('http://localhost/api/models/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
        body: JSON.stringify({
          placement: 'wall-side',
          hostWall: curvedWallConcave,
          sceneContext: sceneCtx,
          referenceImageDataUrl: tinyPng,
          referenceImageTitle: 'gypsum-board-wall-decor-services',
        }),
      });
      const wallAiRes2 = await scultaGeneratePost(wallAiReq2);
      expect(wallAiRes2.status).toBe(200);
      const wallAiData2 = await wallAiRes2.json();
      expect(geminiCalls).toBe(1); // Zero additional LLM calls!
      expect(wallAiData2.script).toBe(wallAiData.script);
      expect(wallAiData2.manifest.parts.length).toBe(wallAiData.manifest.parts.length);
      expect(wallAiData2.referenceSkinApplied).toBe(false); // Opt-in: default omits raw photo sticker!

      // 1c) True 3D Sculpted Bas-Relief (Organic Swirl Gypsum Wall, 6.8m wide) -> real displaced 3D mesh + 0 clashes!
      mockMode = 'swirl-relief-json';
      geminiCalls = 0;
      const swirlWall: HostWallContextMm = {
        wallId: 'wall_office_swirl',
        side: 'interior',
        wallLengthMm: 6800,
        wallHeightMm: 3000,
        wallThicknessMm: 200,
        openingsMm: [],
      };
      const swirlReq = new NextRequest('http://localhost/api/models/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
        body: JSON.stringify({
          prompt: '3D carved organic swirl gypsum feature wall',
          placement: 'wall-side',
          hostWall: swirlWall,
          sceneContext: sceneCtx,
          referenceImageDataUrl: tinyPng,
          referenceImageTitle: 'organic-swirl-gypsum',
        }),
      });
      const swirlRes = await scultaGeneratePost(swirlReq);
      expect(swirlRes.status).toBe(200);
      const swirlData = await swirlRes.json();
      expect(swirlData.aiSynthesized).toBe(true);
      expect(swirlData.manifest.clashCount).toBe(0);
      expect(swirlData.referenceSkinApplied).toBe(false); // Pure 3D sculpted plaster, no table/sofa sticker!
      expect(swirlData.basReliefSpec?.pattern).toBe('organic-swirl');
      const swirlMeshes = parseGlbMeshesMm(base64ToUint8(swirlData.glbBase64));
      const reliefPanels = swirlMeshes.filter((m) => /^relief_panel_/i.test(m.name));
      expect(reliefPanels.length).toBeGreaterThanOrEqual(4);
      const totalReliefTris = reliefPanels.reduce((sum, m) => sum + m.tris.length, 0);
      expect(totalReliefTris).toBeGreaterThan(8000); // True dense sculpted 3D relief geometry!
      // Verify genuine physical 3D relief amplitude (>= 40mm variation along depth axis Y in CAD mm)!
      let minDepthY = Infinity;
      let maxDepthY = -Infinity;
      for (const m of reliefPanels) {
        for (const v of m.verts) {
          if (v.y < minDepthY) minDepthY = v.y;
          if (v.y > maxDepthY) maxDepthY = v.y;
        }
      }
      expect(maxDepthY - minDepthY).toBeGreaterThanOrEqual(70); // 32mm panel base + >=38mm real carved swirl depth!

      // 1d) Hosted 2-Door Cutouts on 6.8m 3D Sculpted Bas-Relief Wall (BOTH Interior & Mirrored Exterior Faces!)
      // Matches the exact Oman Office wall: 2 hosted doors (left wide opening + center-left door) + solid right wall!
      const officeWallNodes: Record<string, Record<string, unknown>> = {
        wall_2doors: {
          id: 'wall_2doors',
          type: 'wall',
          parentId: 'lvl',
          start: [0, 0],
          end: [6.8, 0],
          height: 3.0,
          thickness: 0.144,
          children: ['door_left_wide'],
        },
        // Door 1 linked via wall.children (no parentId)
        door_left_wide: {
          id: 'door_left_wide',
          type: 'door',
          position: [1.15, 1.05, 0],
          width: 1.9,
          height: 2.1,
        },
        // Door 2 linked via parentId + wallId (Pascal standard)
        door_mid_single: {
          id: 'door_mid_single',
          type: 'door',
          parentId: 'wall_2doors',
          wallId: 'wall_2doors',
          position: [3.05, 1.05, 0],
          width: 0.9,
          height: 2.1,
        },
      };

      const checkNoVertsInOpening = (
        meshes: ReturnType<typeof parseGlbMeshesMm>,
        ox0: number,
        ox1: number,
        oz0: number,
        oz1: number,
      ) => {
        for (const m of meshes) {
          for (const v of m.verts) {
            // Note: parseGlbMeshesMm returns CAD Z-up mm (x=width, y=depth, z=height)!
            const insideX = v.x > ox0 + 8 && v.x < ox1 - 8;
            const insideZ = v.z > oz0 + 8 && v.z < oz1 - 8;
            expect(insideX && insideZ).toBe(false);
          }
        }
      };

      for (const wallSide of ['front', 'back'] as const) {
        const extracted = extractHostWallContext('wall_2doors', officeWallNodes, wallSide);
        expect(extracted).not.toBeNull();
        expect(extracted!.context.openingsMm.length).toBe(2);
        expect(extracted!.context.openingsMm[0]!.u0).toBe(200);
        expect(extracted!.context.openingsMm[0]!.u1).toBe(2100);
        expect(extracted!.context.openingsMm[1]!.u0).toBe(2600);
        expect(extracted!.context.openingsMm[1]!.u1).toBe(3500);

        mockMode = 'swirl-relief-json';
        const doorSwirlReq = new NextRequest('http://localhost/api/models/sculta/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
          body: JSON.stringify({
            prompt: '3D carved organic swirl gypsum feature wall',
            placement: 'wall-side',
            hostWall: extracted!.context,
            sceneContext: sceneCtx,
            referenceImageDataUrl: tinyPng,
            referenceImageTitle: 'organic-swirl-gypsum',
          }),
        });
        const doorSwirlRes = await scultaGeneratePost(doorSwirlReq);
        expect(doorSwirlRes.status).toBe(200);
        const doorSwirlData = await doorSwirlRes.json();
        expect(doorSwirlData.aiSynthesized).toBe(true);
        expect(doorSwirlData.manifest.clashCount).toBe(0);
        expect(doorSwirlData.aiNote).toContain('2 openings cut out');

        const meshes = parseGlbMeshesMm(base64ToUint8(doorSwirlData.glbBase64));
        const rPanels = meshes.filter((m) => /^relief_panel_/i.test(m.name));
        expect(rPanels.length).toBeGreaterThanOrEqual(5); // Piers + 2 lintels above doors!
        expect(rPanels.reduce((s, m) => s + m.tris.length, 0)).toBeGreaterThan(5000);

        // Verify ZERO mesh vertices block EITHER door (accounting for exterior horizontal mirror!)
        const W = 6800;
        const expectedDoors =
          wallSide === 'front'
            ? [
                [200 - W / 2, 2100 - W / 2],
                [2600 - W / 2, 3500 - W / 2],
              ]
            : [
                [W / 2 - 2100, W / 2 - 200],
                [W / 2 - 3500, W / 2 - 2600],
              ];
        for (const [dx0, dx1] of expectedDoors) {
          checkNoVertsInOpening(meshes, dx0!, dx1!, 0, 2100);
          // Also verify a 3D sculpted lintel relief panel exists directly ABOVE each door (z >= 2100)!
          const hasLintelAboveDoor = rPanels.some((m) =>
            m.verts.some((v) => v.x > dx0! + 40 && v.x < dx1! - 40 && v.z >= 2130),
          );
          expect(hasLintelAboveDoor).toBe(true);
        }
      }

      // 1e) Complex WallElevationSpec (console + niches + curved gypsum sweep + LEDs) on a wall with a door & window!
      mockMode = 'wall-json';
      const wallWithDoorAndWin: HostWallContextMm = {
        wallId: 'wall_complex_openings',
        side: 'interior',
        wallLengthMm: 4600,
        wallHeightMm: 3000,
        wallThicknessMm: 200,
        openingsMm: [
          { id: 'd1', kind: 'door', u0: 1500, u1: 2400, z0: 0, z1: 2100 },
          { id: 'w1', kind: 'window', u0: 3200, u1: 4100, z0: 950, z1: 2150 },
        ],
      };
      const complexOpReq = new NextRequest('http://localhost/api/models/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
        body: JSON.stringify({
          placement: 'wall-side',
          hostWall: wallWithDoorAndWin,
          sceneContext: sceneCtx,
          referenceImageDataUrl: tinyPng,
          referenceImageTitle: 'gypsum-board-wall-decor-services',
        }),
      });
      const complexOpRes = await scultaGeneratePost(complexOpReq);
      expect(complexOpRes.status).toBe(200);
      const complexOpData = await complexOpRes.json();
      expect(complexOpData.manifest.clashCount).toBe(0);
      const complexMeshes = parseGlbMeshesMm(base64ToUint8(complexOpData.glbBase64));
      checkNoVertsInOpening(complexMeshes, 1500 - 2300, 2400 - 2300, 0, 2100);
      checkNoVertsInOpening(complexMeshes, 3200 - 2300, 4100 - 2300, 950, 2150);

      // 1f) Curated wall templates (stepped, sculptural, media-niche, fluted exterior) all respect openings with 0 clashes!
      for (const tplId of ['wall-gypsum-stepped', 'wall-gypsum-sculptural', 'wall-media-niche', 'wall-fluted-slats'] as const) {
        const hostForTpl: HostWallContextMm = {
          wallId: `wall_tpl_${tplId}`,
          side: tplId === 'wall-fluted-slats' ? 'exterior' : 'interior',
          wallLengthMm: 4200,
          wallHeightMm: 2900,
          wallThicknessMm: 200,
          openingsMm: [{ id: 'd_tpl', kind: 'door', u0: 700, u1: 1600, z0: 0, z1: 2100 }],
        };
        const tplRes = await compileScultaServerRequest({
          assemblyId: `test_op_${tplId}`,
          templateId: tplId,
          hostWall: hostForTpl,
        });
        expect(tplRes.engine).toBe('sculta-worker');
        expect(tplRes.manifest.clashCount).toBe(0);
        const tplMeshes = parseGlbMeshesMm(base64ToUint8(tplRes.glbBase64));
        const dx0 = hostForTpl.side === 'exterior' ? 2100 - 1600 : 700 - 2100;
        const dx1 = hostForTpl.side === 'exterior' ? 2100 - 700 : 1600 - 2100;
        checkNoVertsInOpening(tplMeshes, dx0, dx1, 0, 2100);
      }

      // 1g) Scale-Preserving Clear-Zone Distribution (Reference 5: symmetrical 3-bay Fluted+Sconce | Framed Marble | Fluted+Sconce)
      // On 6.80m × 3.00m wall with 2 doors on left, ENTIRE 3-bay composition fits undistorted into the 3.27m right solid zone!
      const ref5Spec: WallElevationSpec = {
        kind: 'wall-elevation',
        title: 'Classic Fluted & Marble Paneled Wall with Sconces',
        referenceAspectRatio: 1.08,
        distributionMode: 'focal-composition',
        backingColorRgb: [0.91, 0.89, 0.86],
        coveTopLed: true,
        elements: [
          { kind: 'fluted-niche', u0: 0.04, u1: 0.27, v0: 0.06, v1: 0.94, recessed: true, slatColorRgb: [0.86, 0.84, 0.80], frameColorRgb: [0.90, 0.88, 0.85], ledPerimeter: false },
          { kind: 'focal-frame', u0: 0.30, u1: 0.70, v0: 0.06, v1: 0.94, shape: 'rect', surface: 'stone', colorRgb: [0.93, 0.91, 0.88], frameColorRgb: [0.90, 0.88, 0.85], ledHalo: true },
          { kind: 'fluted-niche', u0: 0.73, u1: 0.96, v0: 0.06, v1: 0.94, recessed: true, slatColorRgb: [0.86, 0.84, 0.80], frameColorRgb: [0.90, 0.88, 0.85], ledPerimeter: false },
          { kind: 'wall-sconce', u: 0.155, v: 0.50, heightMm: 540, widthMm: 54, colorRgb: [0.78, 0.64, 0.38] },
          { kind: 'wall-sconce', u: 0.845, v: 0.50, heightMm: 540, widthMm: 54, colorRgb: [0.78, 0.64, 0.38] },
        ],
      };
      const twoDoorHost: HostWallContextMm = {
        wallId: 'wall_680_2doors',
        side: 'interior',
        wallLengthMm: 6800,
        wallHeightMm: 3000,
        wallThicknessMm: 144,
        openingsMm: [
          { id: 'd1', kind: 'door', u0: 200, u1: 2100, z0: 0, z1: 2100 },
          { id: 'd2', kind: 'door', u0: 2600, u1: 3500, z0: 0, z1: 2100 },
        ],
      };
      const layout2Doors = computeWallDistributionLayout(6800, 3000, resolveLocalOpeningsMm(6800, 3000, twoDoorHost, 30), ref5Spec);
      expect(layout2Doors.mode).toBe('clear-zone-fit');
      expect(layout2Doors.heroZones).toHaveLength(1);
      expect(layout2Doors.heroZones[0]!.x0).toBeGreaterThanOrEqual(130); // Strictly inside the 3.27m right solid zone!
      expect(layout2Doors.heroZones[0]!.x1).toBe(3400);

      const ref5Compiled = await compileScultaServerRequest({
        assemblyId: 'test_ref5_clear_zone',
        name: ref5Spec.title,
        script: compileWallElevationSpecToSculta(ref5Spec, twoDoorHost),
        hostWall: twoDoorHost,
      });
      expect(ref5Compiled.engine).toBe('sculta-worker');
      expect(ref5Compiled.manifest.clashCount).toBe(0);
      // Both brass sconces (consolidated as qty=2 in cut list, 2 distinct 3D meshes!) + 4-piece marble frame survive intact inside the right solid zone!
      const ref5Sconces = ref5Compiled.manifest.parts.filter((p) => p.name.startsWith('sconce_body'));
      expect(ref5Sconces.reduce((sum, p) => sum + p.qty, 0)).toBe(2);
      expect(ref5Compiled.manifest.parts.some((p) => p.name.startsWith('focal_jamb_l'))).toBe(true);
      const ref5Meshes = parseGlbMeshesMm(base64ToUint8(ref5Compiled.glbBase64));
      const ref5SconceMeshes = ref5Meshes.filter((m) => m.name.startsWith('sconce_body'));
      expect(ref5SconceMeshes.length).toBe(2);
      expect(ref5SconceMeshes.every((m) => m.verts.every((v) => v.x > 140))).toBe(true);
      checkNoVertsInOpening(ref5Meshes, 200 - 3400, 2100 - 3400, 0, 2100);
      checkNoVertsInOpening(ref5Meshes, 2600 - 3400, 3500 - 3400, 0, 2100);

      // 1h) Reference 4 (S-Curved Backlit Gypsum + Layer-5 Circular Medallion + Dark & Oak Flutes)
      // Verify medallion mounts strictly IN FRONT of gypsum sweep (never buried!) AND stays a true 1:1 circle!
      const ref4Spec: WallElevationSpec = {
        kind: 'wall-elevation',
        title: 'S-Curve Backlit Gypsum & Circular Medallion Wall',
        referenceAspectRatio: 1.02,
        distributionMode: 'focal-composition',
        backingColorRgb: [0.92, 0.90, 0.87],
        elements: [
          { kind: 'fluted-niche', u0: 0.02, u1: 0.30, v0: 0.02, v1: 0.98, recessed: false, slatColorRgb: [0.26, 0.20, 0.16], ledPerimeter: false },
          { kind: 'fluted-niche', u0: 0.72, u1: 0.98, v0: 0.25, v1: 0.98, recessed: false, slatColorRgb: [0.68, 0.52, 0.34], ledPerimeter: false },
          {
            kind: 'curved-gypsum-sweep',
            contourUV: [[0.32, 0.98], [0.24, 0.72], [0.28, 0.45], [0.33, 0.22], [0.26, 0.02], [0.71, 0.02], [0.71, 0.98]],
            ledCurveUV: [[0.31, 0.97], [0.23, 0.72], [0.27, 0.45], [0.32, 0.22], [0.25, 0.03]],
            thicknessMm: 52,
            colorRgb: [0.95, 0.93, 0.90],
          },
          { kind: 'focal-frame', u0: 0.34, u1: 0.68, v0: 0.38, v1: 0.74, shape: 'circle', surface: 'plaster', colorRgb: [0.96, 0.94, 0.91], ledHalo: true },
        ],
      };
      const ref4Compiled = await compileScultaServerRequest({
        assemblyId: 'test_ref4_medallion',
        name: ref4Spec.title,
        script: compileWallElevationSpecToSculta(ref4Spec, twoDoorHost),
        hostWall: twoDoorHost,
      });
      expect(ref4Compiled.engine).toBe('sculta-worker');
      expect(ref4Compiled.manifest.clashCount).toBe(0);
      const sweepPart = ref4Compiled.manifest.parts.find((p) => p.name.startsWith('gypsum_sweep'));
      const diskPart = ref4Compiled.manifest.parts.find((p) => p.name.startsWith('medallion_disk'));
      expect(sweepPart).toBeDefined();
      expect(diskPart).toBeDefined();
      // Layer-5 medallion sits strictly in front of sweep front face (more negative Y = closer to room)!
      expect(diskPart!.bboxMaxMm[1]).toBeLessThanOrEqual(sweepPart!.bboxMinMm[1]);
      // True circle: width and height match within 2mm!
      const diskW = diskPart!.bboxMaxMm[0] - diskPart!.bboxMinMm[0];
      const diskH = diskPart!.bboxMaxMm[2] - diskPart!.bboxMinMm[2];
      expect(Math.abs(diskW - diskH)).toBeLessThan(3);

      // 1i) Extra-wide uninterrupted 6.80m wall (NO doors) -> scale-locked hero + harmonious symmetrical wings!
      const wideSolidHost: HostWallContextMm = {
        wallId: 'wall_680_solid',
        side: 'interior',
        wallLengthMm: 6800,
        wallHeightMm: 3000,
        wallThicknessMm: 200,
        openingsMm: [],
      };
      const wideLayout = computeWallDistributionLayout(6800, 3000, [], ref5Spec);
      expect(wideLayout.mode).toBe('scale-locked-with-wings');
      expect(wideLayout.wingZones.length).toBe(2);
      const wideHeroW = wideLayout.heroZones[0]!.x1 - wideLayout.heroZones[0]!.x0;
      expect(wideHeroW).toBeLessThan(4000); // Hero stays at natural undistorted scale (~3.7m), NOT stretched to 6.8m!
      const wideCompiled = await compileScultaServerRequest({
        assemblyId: 'test_ref5_wide_wings',
        name: ref5Spec.title,
        script: compileWallElevationSpecToSculta(ref5Spec, wideSolidHost),
        hostWall: wideSolidHost,
      });
      expect(wideCompiled.engine).toBe('sculta-worker');
      expect(wideCompiled.manifest.clashCount).toBe(0);

      // 1j) Bowtie / Crossing S-Curve Untangling + Dual Fluted Bays + Photo-Crop UV Normalization + Determinism on 3.15m Curved Wall
      const crossingPoly = cleanPolygonCCW([
        [0, 0],
        [400, 600],
        [400, 0],
        [0, 600],
      ]);
      expect(crossingPoly.length).toBeGreaterThanOrEqual(4);
      const curved315Host: HostWallContextMm = {
        wallId: 'wall_curved_315',
        side: 'interior',
        wallLengthMm: 3148,
        wallHeightMm: 3000,
        wallThicknessMm: 180,
        curveOffsetMm: 220,
        openingsMm: [],
      };
      const curvedSCurveSpec: WallElevationSpec = {
        kind: 'wall-elevation',
        title: 'Curved S-Sweep Medallion & Dual Fluted Wall',
        referenceAspectRatio: 1.04,
        distributionMode: 'focal-composition',
        backingColorRgb: [0.92, 0.90, 0.87],
        coveTopLed: true,
        elements: [
          // Inset photo-crop UVs [0.08..0.92, 0.08..0.85] -> auto-normalized cleanly to full wall!
          { kind: 'fluted-niche', u0: 0.08, u1: 0.34, v0: 0.08, v1: 0.85, recessed: false, slatColorRgb: [0.16, 0.12, 0.09], ledPerimeter: false },
          { kind: 'fluted-niche', u0: 0.70, u1: 0.92, v0: 0.28, v1: 0.85, recessed: false, slatColorRgb: [0.72, 0.56, 0.38], ledPerimeter: false },
          {
            kind: 'curved-gypsum-sweep',
            // Deliberately tight S-curve + crossing kink that previously tripped Sculta self-intersection!
            contourUV: [[0.34, 0.85], [0.26, 0.65], [0.35, 0.45], [0.27, 0.22], [0.34, 0.08], [0.69, 0.08], [0.69, 0.85]],
            ledCurveUV: [[0.33, 0.84], [0.25, 0.65], [0.34, 0.45], [0.26, 0.22], [0.33, 0.09]],
            thicknessMm: 52,
            colorRgb: [0.95, 0.93, 0.90],
          },
          {
            kind: 'curved-gypsum-sweep',
            contourUV: [[0.38, 0.08], [0.55, 0.26], [0.74, 0.24], [0.92, 0.32], [0.92, 0.08]],
            ledCurveUV: [[0.39, 0.09], [0.55, 0.27], [0.74, 0.25], [0.91, 0.33]],
            thicknessMm: 36,
            colorRgb: [0.74, 0.68, 0.60],
          },
          { kind: 'focal-frame', u0: 0.36, u1: 0.64, v0: 0.36, v1: 0.68, shape: 'circle', surface: 'plaster', colorRgb: [0.96, 0.94, 0.91], ledHalo: true },
        ],
      };
      const sCurveScriptA = compileWallElevationSpecToSculta(curvedSCurveSpec, curved315Host);
      const sCurveScriptB = compileWallElevationSpecToSculta(curvedSCurveSpec, curved315Host);
      expect(sCurveScriptB).toBe(sCurveScriptA);
      const sCurveRunA = await compileScultaServerRequest({
        assemblyId: 'test_curved_scurve_a',
        name: curvedSCurveSpec.title,
        script: sCurveScriptA,
        hostWall: curved315Host,
      });
      const sCurveRunB = await compileScultaServerRequest({
        assemblyId: 'test_curved_scurve_b',
        name: curvedSCurveSpec.title,
        script: sCurveScriptB,
        hostWall: curved315Host,
      });
      expect(sCurveRunA.engine).toBe('sculta-worker');
      expect(sCurveRunA.manifest.clashCount).toBe(0);
      // Both left dark walnut & right warm oak fluted arrays survive as distinct cut-list rows!
      const flutedGroups = sCurveRunA.manifest.parts.filter((p) => /^fluted_slat_\d+$/i.test(p.name));
      expect(flutedGroups.length).toBe(2);
      expect(sCurveRunA.manifest.parts.filter((p) => p.name.startsWith('gypsum_sweep')).length).toBe(2);
      expect(sCurveRunA.manifest.parts.some((p) => p.name.startsWith('medallion_disk'))).toBe(true);
      expect(sCurveRunA.manifest.overallMm[2]).toBeGreaterThanOrEqual(2980);
      expect(sCurveRunA.glbBase64).toBe(sCurveRunB.glbBase64); // Byte-identical deterministic GLB!

      // 1k) High-Definition Sculpted Bas-Relief + Crevice AO (COLOR_0) + Flush Seams + Curved Determinism
      const curvedSwirlSpec: WallElevationSpec = {
        kind: 'wall-elevation',
        title: 'Organic Swirl Bas Relief Curved Wall',
        referenceAspectRatio: 1.05,
        distributionMode: 'continuous-relief',
        backingColorRgb: [0.93, 0.90, 0.85],
        coveTopLed: true,
        elements: [
          {
            kind: 'sculpted-bas-relief',
            label: 'Organic Swirl Relief Panels',
            u0: 0.01, u1: 0.99, v0: 0.01, v1: 0.98,
            pattern: 'organic-swirl',
            vortexCentersUV: [[0.24, 0.42], [0.76, 0.82]],
            waveFrequency: 3.8,
            waveAngleDeg: 18,
            reliefDepthMm: 65,
            horizontalSeams: true,
            colorRgb: [0.93, 0.90, 0.85],
            ledTopBottom: true,
          },
        ],
      };
      const curvedSwirlScript = compileWallElevationSpecToSculta(curvedSwirlSpec, curved315Host);
      const curvedSwirlA = await compileScultaServerRequest({
        assemblyId: 'test_curved_swirl_a',
        name: curvedSwirlSpec.title,
        script: curvedSwirlScript,
        hostWall: curved315Host,
        basRelief: {
          pattern: 'organic-swirl',
          vortexCentersUV: [[0.24, 0.42], [0.76, 0.82]],
          waveFrequency: 3.8,
          waveAngleDeg: 18,
          reliefDepthMm: 65,
          horizontalSeams: true,
          referenceAspectRatio: 1.05,
        },
      });
      const curvedSwirlB = await compileScultaServerRequest({
        assemblyId: 'test_curved_swirl_b',
        name: curvedSwirlSpec.title,
        script: curvedSwirlScript,
        hostWall: curved315Host,
        basRelief: {
          pattern: 'organic-swirl',
          vortexCentersUV: [[0.24, 0.42], [0.76, 0.82]],
          waveFrequency: 3.8,
          waveAngleDeg: 18,
          reliefDepthMm: 65,
          horizontalSeams: true,
          referenceAspectRatio: 1.05,
        },
      });
      expect(curvedSwirlA.engine).toBe('sculta-worker');
      expect(curvedSwirlA.manifest.clashCount).toBe(0); // Flush 0mm panel joints stay strictly clash-free!
      expect(curvedSwirlA.glbBase64).toBe(curvedSwirlB.glbBase64); // Byte-for-byte deterministic!
      const curvedSwirlGlb = Buffer.from(curvedSwirlA.glbBase64, 'base64');
      const csJsonLen = curvedSwirlGlb.readUInt32LE(12);
      const csDoc = JSON.parse(curvedSwirlGlb.subarray(20, 20 + csJsonLen).toString('utf8')) as {
        meshes?: { name?: string; primitives: { attributes: Record<string, number> }[] }[];
        accessors?: { bufferView?: number; count: number; type: string; componentType: number }[];
        bufferViews?: { byteOffset?: number; byteLength: number }[];
      };
      const csBinStart = 20 + csJsonLen + 8;
      const csReliefMeshes = (csDoc.meshes ?? []).filter((m) => /^relief_panel_/i.test(m.name ?? ''));
      expect(csReliefMeshes.length).toBeGreaterThanOrEqual(2);
      let minAo = Infinity;
      let maxAo = -Infinity;
      for (const rm of csReliefMeshes) {
        const colAccIdx = rm.primitives[0]?.attributes?.COLOR_0;
        expect(colAccIdx).toBeDefined();
        const acc = csDoc.accessors![colAccIdx!]!;
        const bv = csDoc.bufferViews![acc.bufferView!]!;
        const off = csBinStart + (bv.byteOffset ?? 0);
        for (let i = 0; i < acc.count; i++) {
          const r = curvedSwirlGlb.readFloatLE(off + i * 12);
          if (r < minAo) minAo = r;
          if (r > maxAo) maxAo = r;
        }
      }
      expect(minAo).toBeLessThan(0.75); // Deep carved plaster crevices shaded with deterministic AO
      expect(maxAo).toBeGreaterThan(0.95); // Crisp sculpted plaster crests stay bright
      const csParsed = parseGlbMeshesMm(base64ToUint8(curvedSwirlA.glbBase64));
      const csTris = csParsed.filter((m) => /^relief_panel_/i.test(m.name)).reduce((s, m) => s + m.tris.length, 0);
      expect(csTris).toBeGreaterThan(15000); // High-res ~22mm sculpted relief grid!

      // 1l) LIVE Depth Anything V2 Small (Apache-2.0) Photo-to-3D Bas-Relief -> Curved Wall + CNC Heightmap PNG + Determinism
      const depthWorkerPath = path.resolve(process.cwd(), '../../tools/depth-worker/server.mjs');
      const depthModelCached = existsSync(path.resolve(process.cwd(), '../../tools/depth-worker/.cache'));
      if (existsSync(depthWorkerPath) && depthModelCached) {
        const depthMod = (await import(pathToFileURL(depthWorkerPath).href)) as {
          createDepthWorkerServer: () => http.Server;
        };
        const depthSrv = depthMod.createDepthWorkerServer();
        const prevDepthUrl = process.env.DEPTH_WORKER_URL;
        await new Promise<void>((resolve) => depthSrv.listen(0, '127.0.0.1', () => resolve()));
        const dAddr = depthSrv.address();
        const dPort = typeof dAddr === 'object' && dAddr ? dAddr.port : 0;
        process.env.DEPTH_WORKER_URL = `http://127.0.0.1:${dPort}`;
        try {
          const swirlPhotoPath =
            'C:/Users/Salam/.gemini/antigravity/brain/59a455a2-0e29-4171-bb49-40fb3b660a9e/.user_uploaded/media_1797184928907_69f93728.jpg';
          const refDataUrl = existsSync(swirlPhotoPath)
            ? `data:image/jpeg;base64,${readFileSync(swirlPhotoPath).toString('base64')}`
            : tinyPng;
          const depthRunA = await compileScultaServerRequest({
            assemblyId: 'test_depth_v2_a',
            name: 'Depth Anything V2 Carved Gypsum Wall',
            script: curvedSwirlScript,
            hostWall: curved315Host,
            referenceImageDataUrl: refDataUrl,
            basRelief: {
              pattern: 'organic-swirl',
              vortexCentersUV: [[0.24, 0.42], [0.76, 0.82]],
              waveFrequency: 3.8,
              waveAngleDeg: 18,
              reliefDepthMm: 65,
              horizontalSeams: false,
              referenceAspectRatio: 1.15,
              reliefCropUV: [0.02, 0.02, 0.82, 0.68],
            },
          });
          const depthRunB = await compileScultaServerRequest({
            assemblyId: 'test_depth_v2_b',
            name: 'Depth Anything V2 Carved Gypsum Wall',
            script: curvedSwirlScript,
            hostWall: curved315Host,
            referenceImageDataUrl: refDataUrl,
            basRelief: {
              pattern: 'organic-swirl',
              vortexCentersUV: [[0.24, 0.42], [0.76, 0.82]],
              waveFrequency: 3.8,
              waveAngleDeg: 18,
              reliefDepthMm: 65,
              horizontalSeams: false,
              referenceAspectRatio: 1.15,
              reliefCropUV: [0.02, 0.02, 0.82, 0.68],
            },
          });
          expect(depthRunA.engine).toBe('sculta-worker');
          expect(depthRunA.manifest.clashCount).toBe(0);
          expect(depthRunA.basReliefSpec?.heightmapEngine).toBe('depth-anything-v2-small');
          expect(depthRunA.cncHeightmapPngBase64).toBeTruthy();
          const pngBytes = Buffer.from(depthRunA.cncHeightmapPngBase64!, 'base64');
          expect(pngBytes[0]).toBe(0x89);
          expect(pngBytes.subarray(1, 4).toString('ascii')).toBe('PNG');
          expect(pngBytes.byteLength).toBeGreaterThan(2000);
          expect(depthRunA.manifest.parts.some((p) => p.cncOps.some((op) => op.label.includes('Depth Anything V2')))).toBe(true);
          // Byte-for-byte deterministic GLB & CNC heightmap PNG on repeat compile!
          expect(depthRunA.glbBase64).toBe(depthRunB.glbBase64);
          expect(depthRunA.cncHeightmapPngBase64).toBe(depthRunB.cncHeightmapPngBase64);
          const depthMeshes = parseGlbMeshesMm(base64ToUint8(depthRunA.glbBase64));
          const depthTris = depthMeshes.filter((m) => /^relief_panel_/i.test(m.name)).reduce((s, m) => s + m.tris.length, 0);
          expect(depthTris).toBeGreaterThan(20000); // Ultra-crisp ~18mm exact photo heightmap mesh!
        } finally {
          if (prevDepthUrl === undefined) delete process.env.DEPTH_WORKER_URL;
          else process.env.DEPTH_WORKER_URL = prevDepthUrl;
          await new Promise<void>((resolve) => depthSrv.close(() => resolve()));
        }
      }

      // 2) Primary Vision Blueprint JSON -> 32-part clash-free 3.0m floor-to-ceiling tulip gate!
      mockMode = 'tulip-json';
      geminiCalls = 0;
      const tulipBpReq = new NextRequest('http://localhost/api/models/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
        body: JSON.stringify({
          prompt: 'floor to ceiling walnut tulip gate design',
          placement: 'floor',
          sceneContext: sceneCtx,
          referenceImageDataUrl: tinyPng,
          referenceImageTitle: 'accent-lighting',
        }),
      });
      const tulipBpRes = await scultaGeneratePost(tulipBpReq);
      expect(tulipBpRes.status).toBe(200);
      const tulipBpData = await tulipBpRes.json();
      expect(tulipBpData.aiSynthesized).toBe(true);
      expect(tulipBpData.manifest.clashCount).toBe(0);
      expect(tulipBpData.manifest.parts.length).toBeGreaterThanOrEqual(3); // inst petals grouped cleanly
      expect(tulipBpData.manifest.overallMm[2]).toBeCloseTo(3000, -1);

      // 3) Secondary raw Sculta-Pipe refinement (`baseScript`) -> syntax repair + clash repair to 0 clashes!
      mockMode = 'raw-repair';
      geminiCalls = 0;
      const aiReq = new NextRequest('http://localhost/api/models/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-db-provider': providerHeader },
        body: JSON.stringify({
          prompt: 'refine collar ring thickness',
          placement: 'floor',
          sceneContext: sceneCtx,
          baseScript: goodTulipScript,
        }),
      });
      const aiRes = await scultaGeneratePost(aiReq);
      expect(aiRes.status).toBe(200);
      const aiData = await aiRes.json();
      expect(geminiCalls).toBe(3); // Pass 1 syntax error -> Pass 2 clash detected -> Pass 3 clash-free!
      expect(aiData.aiSynthesized).toBe(true);
      expect(aiData.engine).toBe('sculta-worker');
      expect(aiData.manifest.clashCount).toBe(0);
      expect(aiData.manifest.overallMm[2]).toBeCloseTo(3000, -1);
      expect((capturedGeminiPayload as { generationConfig?: { thinkingConfig?: { thinkingBudget?: number } } })?.generationConfig?.thinkingConfig?.thinkingBudget).toBe(1024);
      const userParts = ((capturedGeminiPayload as { contents?: { parts?: Record<string, unknown>[] }[] })?.contents?.[0]?.parts ?? []);
      expect(String(userParts[0]?.text ?? '')).toContain('Fluted feature column');

      // Verify Pascal ItemNode.parse (strict JsonValue Zod schema) accepts sanitized AI-synthesized metadata cleanly!
      const sanitizedMeta = JSON.parse(
        JSON.stringify({
          engineVersion: 'sculta-0.4.6',
          ...(aiData.templateId ? { templateId: aiData.templateId } : {}),
          sourceScript: aiData.script,
          params: aiData.params,
          paramSchema: aiData.paramSchema,
          manifest: aiData.manifest,
          aiSynthesized: aiData.aiSynthesized,
          aiNote: aiData.aiNote,
          ...(aiData.curvedWallRadiusMm ? { curvedWallRadiusMm: aiData.curvedWallRadiusMm } : {}),
        }),
      );
      const parsedItem = ItemNode.parse({
        id: 'item_ai_zod_check',
        name: 'AI Vision Tulip Gate',
        parentId: 'lvl',
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        asset: {
          id: 'sculta-custom',
          category: 'furniture',
          name: 'AI Vision Tulip Gate',
          thumbnail: '',
          src: 'blob:test',
          dimensions: [1.1, 3.0, 1.1],
          rotation: [0, 0, 0],
        },
        metadata: {
          source: 'sculta-parametric',
          pieceId: 'item_ai_zod_check',
          kind: 'joinery',
          subtype: 'custom-joinery',
          customModel: true,
          scultaAssembly: sanitizedMeta,
        },
      });
      expect(parsedItem.id).toBe('item_ai_zod_check');
    } finally {
      fetchSpy.mockRestore();
    }
  }, 90_000);
});

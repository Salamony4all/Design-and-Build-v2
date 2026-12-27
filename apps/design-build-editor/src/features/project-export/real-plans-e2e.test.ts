// apps/design-build-editor/src/features/project-export/real-plans-e2e.test.ts
// Real-world End-to-End integration & export verification across production
// architectural floor plans (Muscat Airport FBO Lounge w/ curved pods + Saipem
// Oman Office w/ double doors & 2-door walls):
//   PDF extraction -> Pascal Scene (curved walls, native double doors, FF&E)
//   -> Sculta v0.4.6 + Depth Anything V2 Small custom wall addons & booths
//   -> Full Export Suite: CADCraft v0.21.0 binary AC1032 .dwg + Paper-Space .dxf
//      + Vector PDF + ExcelJS Cutting List & Nesting + STEP AP214 + CNC Heightmap PNG.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { DoorNode, ItemNode, WallNode } from '@pascal-app/core';
import {
  buildShopDrawingDocument,
  parseGlbMeshesMm,
  writeShopDrawingsDxf,
  type ScultaAssemblyMetadata,
} from 'design-build-export-services';
import { resolvePascalDoorRenderConfig } from '../door-pilot/door-type-map';
import { extractHostWallContext } from '../sculta/wall-context';
import { compileScultaServerRequest } from '../sculta/compile-sculta-server';
import { base64ToUint8 } from '../sculta/glb-box-builder';
import {
  compileFloorInstallationSpecToSculta,
  compileWallElevationSpecToSculta,
  extractBasReliefDisplacement,
  type FloorInstallationSpec,
  type WallElevationSpec,
} from '../sculta/spec-to-sculta';
import { renderShopDrawingsVectorPdfBlob } from './shop-drawing-pdf';
import { makeCuttingListExcelBuffer } from './cutting-list-excel';

const SCRATCH_E2E_DIR =
  'C:/Users/Salam/.gemini/antigravity/brain/59a455a2-0e29-4171-bb49-40fb3b660a9e/scratch/e2e';
const SWIRL_PHOTO_PATH =
  'C:/Users/Salam/.gemini/antigravity/brain/59a455a2-0e29-4171-bb49-40fb3b660a9e/.user_uploaded/media_1797184928907_69f93728.jpg';

const HAS_REAL_FIXTURES =
  existsSync(path.join(SCRATCH_E2E_DIR, 'fbo_lounge_extracted.json')) &&
  existsSync(path.join(SCRATCH_E2E_DIR, 'oman_office_extracted.json'));

interface ExtractedPlanJson {
  result?: { walls?: Record<string, unknown>[] };
  completionWalls?: Record<string, unknown>[];
  curvedWalls?: Record<string, unknown>[];
  acceptedDoors?: Record<string, unknown>[];
  windowSpecs?: Record<string, unknown>[];
  columnContracts?: Record<string, unknown>[];
  furniture?: { pieces?: Record<string, unknown>[] };
}

function buildPascalNodesFromExtraction(data: ExtractedPlanJson): {
  nodes: Record<string, Record<string, unknown>>;
  semanticToRuntimeWall: Map<string, string>;
  curvedWallIds: string[];
  doubleDoorIds: string[];
} {
  const nodes: Record<string, Record<string, unknown>> = {
    lvl_0: { id: 'lvl_0', type: 'level', name: 'Ground Floor', elevation: 0, children: [] as string[] },
  };
  const levelChildren = nodes.lvl_0!.children as string[];
  const semanticToRuntimeWall = new Map<string, string>();
  const wallLengths = new Map<string, number>();
  const curvedWallIds: string[] = [];
  const doubleDoorIds: string[] = [];

  // 1. Straight walls
  let wallSeq = 0;
  for (const w of data.result?.walls ?? []) {
    const startM = w.startM as { x: number; y: number } | undefined;
    const endM = w.endM as { x: number; y: number } | undefined;
    if (!startM || !endM) continue;
    const len = Math.hypot(endM.x - startM.x, endM.y - startM.y);
    if (len < 0.05) continue;
    const id = `wall_${++wallSeq}`;
    const isGlassWall = w.glass === true || (typeof w.metadata === 'object' && (w.metadata as Record<string, unknown>)?.glass === true);
    const parsed = WallNode.parse({
      id,
      name: isGlassWall ? `Glass Partition ${String(w.id ?? wallSeq)}` : `Wall ${String(w.id ?? wallSeq)}`,
      parentId: 'lvl_0',
      start: [startM.x, startM.y],
      end: [endM.x, endM.y],
      thickness: Math.max(isGlassWall ? 0.04 : 0.06, Number(w.thicknessM) || (isGlassWall ? 0.06 : 0.2)),
      height: Math.max(2.4, Number(w.heightM) || 3.0),
      frontSide: 'interior',
      backSide: 'exterior',
      ...(isGlassWall ? { material: { preset: 'glass' } } : {}),
      metadata: {
        physicalWallId: String(w.id ?? id),
        source: 'mupdf-pure',
        ...(isGlassWall ? { glass: true, kind: 'glass', wallClassification: 'GLASS_PARTITION' } : {}),
      },
    } as never) as unknown as Record<string, unknown>;
    nodes[id] = parsed;
    levelChildren.push(id);
    if (typeof w.id === 'string') semanticToRuntimeWall.set(w.id, id);
    wallLengths.set(id, len);
  }

  // 2. Completion walls
  for (const cw of data.completionWalls ?? []) {
    const a = cw.centrelineStartPascal as { x: number; y: number } | undefined;
    const b = cw.centrelineEndPascal as { x: number; y: number } | undefined;
    if (!a || !b) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 0.05) continue;
    const id = `wall_${++wallSeq}`;
    const parsed = WallNode.parse({
      id,
      name: `Completion Wall ${wallSeq}`,
      parentId: 'lvl_0',
      start: [a.x, a.y],
      end: [b.x, b.y],
      thickness: Math.max(0.06, Number(cw.thicknessM) || 0.2),
      height: 3.0,
      frontSide: 'interior',
      backSide: 'exterior',
      metadata: { source: 'wall-completion' },
    } as never) as unknown as Record<string, unknown>;
    nodes[id] = parsed;
    levelChildren.push(id);
    wallLengths.set(id, len);
  }

  // 3. Curved walls (preserve curveOffset!)
  for (const cw of data.curvedWalls ?? []) {
    const a = cw.start as { x: number; y: number } | undefined;
    const b = cw.end as { x: number; y: number } | undefined;
    if (!a || !b) continue;
    const chord = Math.hypot(b.x - a.x, b.y - a.y);
    if (chord < 0.1) continue;
    const id = `cwall_${String(cw.id ?? ++wallSeq)}`;
    const curveOffset = Number(cw.curveOffset) || 0;
    const isGlassCurved = String(cw.kind ?? '') === 'glass';
    const parsed = WallNode.parse({
      id,
      name: isGlassCurved ? `Curved Glass Partition ${String(cw.id ?? wallSeq)}` : `Curved Wall ${String(cw.id ?? wallSeq)}`,
      parentId: 'lvl_0',
      start: [a.x, a.y],
      end: [b.x, b.y],
      thickness: Math.max(isGlassCurved ? 0.04 : 0.06, Number(cw.thicknessM) || (isGlassCurved ? 0.08 : 0.12)),
      height: 3.0,
      frontSide: 'interior',
      backSide: 'exterior',
      ...(isGlassCurved ? { material: { preset: 'glass' } } : {}),
      ...(Math.abs(curveOffset) > 0.005 ? { curveOffset } : {}),
      metadata: {
        physicalWallId: String(cw.id ?? id),
        kind: String(cw.kind ?? 'solid'),
        ...(isGlassCurved ? { glass: true, wallClassification: 'GLASS_PARTITION' } : {}),
        podId: cw.podId ? String(cw.podId) : undefined,
      },
    } as never) as unknown as Record<string, unknown>;
    // Ensure curveOffset stays attached even if WallNode schema strips unknown props
    if (Math.abs(curveOffset) > 0.005) parsed.curveOffset = curveOffset;
    nodes[id] = parsed;
    levelChildren.push(id);
    if (typeof cw.id === 'string') semanticToRuntimeWall.set(cw.id, id);
    if (cw.kind === 'solid' && Math.abs(curveOffset) >= 0.05) curvedWallIds.push(id);
    wallLengths.set(id, Number(cw.lengthM) || chord);
  }

  // 4. Doors (using our real mapDoorTypeToPascal double-door renderer!)
  let doorSeq = 0;
  for (const dr of data.acceptedDoors ?? []) {
    const runtimeWallId = typeof dr.wallId === 'string' ? semanticToRuntimeWall.get(dr.wallId) : undefined;
    if (!runtimeWallId || !nodes[runtimeWallId]) continue;
    const wLen = wallLengths.get(runtimeWallId) ?? 3.0;
    const i0 = Number(dr.intervalStartM) || 0;
    const i1 = Number(dr.intervalEndM) || i0 + (Number(dr.widthM) || 0.9);
    const widthM = Math.max(0.55, Math.min(3.2, Number(dr.widthM) || Math.abs(i1 - i0) || 0.9));
    const heightM = 2.1;
    const localCenterX = Math.max(widthM / 2, Math.min(wLen - widthM / 2, (i0 + i1) / 2));
    const mapped = resolvePascalDoorRenderConfig({
      rawDoorType: String(dr.doorType ?? 'SINGLE_SWING'),
      widthM,
    });
    const id = `door_${String(dr.id ?? ++doorSeq)}`;
    const parsed = DoorNode.parse({
      id,
      name: mapped.doorType === 'double' ? `Double Door ${++doorSeq}` : `Door ${++doorSeq}`,
      parentId: runtimeWallId,
      wallId: runtimeWallId,
      position: [localCenterX, heightM / 2, 0],
      width: widthM,
      height: heightM,
      doorType: mapped.doorType,
      segments: mapped.segments,
      contentPadding: mapped.contentPadding,
      hingesSide: dr.hingeSide === 'right' ? 'right' : 'left',
      swingDirection: dr.swingDirection === 'inward' ? 'inward' : 'outward',
      metadata: {
        source: 'mupdf-pure-door',
        extractedDoorType: String(dr.doorType ?? 'SINGLE_SWING'),
        leafCount: mapped.leafCount,
        runtimeWallId,
      },
    } as never) as unknown as Record<string, unknown>;
    nodes[id] = parsed;
    const wallChildren = Array.isArray(nodes[runtimeWallId]!.children)
      ? (nodes[runtimeWallId]!.children as string[])
      : ((nodes[runtimeWallId]!.children = []), nodes[runtimeWallId]!.children as string[]);
    wallChildren.push(id);
    if (mapped.doorType === 'double' || mapped.doorType === 'french') doubleDoorIds.push(id);
  }

  // 5. Windows
  let winSeq = 0;
  for (const wn of data.windowSpecs ?? []) {
    const runtimeWallId = typeof wn.wallId === 'string' ? semanticToRuntimeWall.get(wn.wallId) : undefined;
    if (!runtimeWallId || !nodes[runtimeWallId]) continue;
    const i0 = Number(wn.intervalStartM) || 0;
    const i1 = Number(wn.intervalEndM) || i0 + (Number(wn.widthM) || 1.2);
    const widthM = Math.max(0.4, Number(wn.widthM) || Math.abs(i1 - i0) || 1.2);
    const sillM = Number(wn.sillM) || 0.9;
    const headM = Number(wn.headM) || 2.1;
    const heightM = Math.max(0.4, headM - sillM);
    const id = `win_${++winSeq}`;
    nodes[id] = {
      id,
      type: 'window',
      name: `Window ${winSeq}`,
      parentId: runtimeWallId,
      wallId: runtimeWallId,
      position: [(i0 + i1) / 2, sillM + heightM / 2, 0],
      width: widthM,
      height: heightM,
      sillHeight: sillM,
    };
    const wallChildren = Array.isArray(nodes[runtimeWallId]!.children)
      ? (nodes[runtimeWallId]!.children as string[])
      : ((nodes[runtimeWallId]!.children = []), nodes[runtimeWallId]!.children as string[]);
    wallChildren.push(id);
  }

  // 6. Columns
  let colSeq = 0;
  for (const col of data.columnContracts ?? []) {
    const c = col.centreProjectM as { x: number; y: number } | undefined;
    if (!c) continue;
    const id = `col_${++colSeq}`;
    nodes[id] = {
      id,
      type: 'column',
      name: `Column ${colSeq}`,
      parentId: 'lvl_0',
      position: [c.x, 0, c.y],
      width: Number(col.widthM) || 0.45,
      depth: Number(col.depthM) || 0.45,
      height: Number(col.heightM) || 3.0,
    };
    levelChildren.push(id);
  }

  // 7. Furniture pieces
  let furnSeq = 0;
  for (const fp of data.furniture?.pieces ?? []) {
    const c = fp.centerM as { x: number; y: number } | undefined;
    if (!c) continue;
    const id = `furn_${String(fp.id ?? ++furnSeq)}`;
    const w = Math.max(0.25, Number(fp.widthM) || 0.8);
    const d = Math.max(0.25, Number(fp.depthM) || 0.8);
    const h = Math.max(0.3, Number(fp.heightM) || 0.78);
    nodes[id] = {
      id,
      type: 'item',
      name: `${String(fp.subtype ?? fp.kind ?? 'Furniture')} ${++furnSeq}`,
      parentId: 'lvl_0',
      position: [c.x, 0, c.y],
      rotation: [0, Number(fp.angle) || 0, 0],
      asset: {
        id: String(fp.typeId ?? 'plan-furn'),
        category: 'furniture',
        name: String(fp.subtype ?? 'Furniture'),
        thumbnail: '',
        src: '',
        dimensions: [w, h, d],
        rotation: [0, 0, 0],
      },
      metadata: {
        source: 'plan-furniture',
        kind: String(fp.kind ?? 'furniture'),
        subtype: String(fp.subtype ?? 'furniture'),
        typeId: String(fp.typeId ?? 'F'),
        sizeM: [w, d],
      },
    };
    levelChildren.push(id);
  }

  return { nodes, semanticToRuntimeWall, curvedWallIds, doubleDoorIds };
}

function attachCompiledScultaItem(
  nodes: Record<string, Record<string, unknown>>,
  id: string,
  name: string,
  compiled: Awaited<ReturnType<typeof compileScultaServerRequest>>,
  opts: { wallId?: string; position: [number, number, number]; hostWallContext?: Record<string, unknown> },
): void {
  const [wMm, dMm, hMm] = compiled.manifest.overallMm;
  const scultaMeta: ScultaAssemblyMetadata = JSON.parse(
    JSON.stringify({
      engineVersion: 'sculta-0.4.6',
      sourceScript: compiled.script,
      params: compiled.params,
      paramSchema: compiled.paramSchema,
      ...(opts.hostWallContext ? { hostWallContext: opts.hostWallContext } : {}),
      manifest: {
        ...compiled.manifest,
        projectedViews: compiled.projectedViews ?? compiled.manifest.projectedViews,
      },
      ...(compiled.basReliefSpec ? { basReliefSpec: compiled.basReliefSpec } : {}),
      ...(compiled.cncHeightmapPngBase64 ? { cncHeightmapPngBase64: compiled.cncHeightmapPngBase64 } : {}),
      ...(compiled.curvedWallRadiusMm ? { curvedWallRadiusMm: compiled.curvedWallRadiusMm } : {}),
      ...(compiled.stepBase64 ? { stepBase64: compiled.stepBase64 } : {}),
      aiSynthesized: true,
    }),
  );
  const parsed = ItemNode.parse({
    id,
    name,
    parentId: 'lvl_0',
    position: opts.position,
    rotation: [0, 0, 0],
    ...(opts.wallId ? { wallId: opts.wallId, wallT: 0.5, side: 'front' } : {}),
    asset: {
      id: 'sculta-custom',
      category: opts.wallId ? 'decor' : 'furniture',
      name,
      thumbnail: '',
      src: 'blob:e2e',
      dimensions: [wMm / 1000, hMm / 1000, dMm / 1000],
      attachTo: opts.wallId ? 'wall-side' : undefined,
      rotation: [0, 0, 0],
    },
    metadata: {
      source: 'sculta-parametric',
      pieceId: id,
      kind: 'joinery',
      subtype: opts.wallId ? 'wall-addon' : 'custom-joinery',
      customModel: true,
      scultaAssembly: scultaMeta,
    },
  } as never) as unknown as Record<string, unknown>;
  nodes[id] = parsed;
  (nodes.lvl_0!.children as string[]).push(id);
}

describe.skipIf(!HAS_REAL_FIXTURES)('Real Production Floor Plans E2E (FBO Airport Lounge + Oman Saipem Office)', () => {
  it('runs full extraction -> curved/2-door Sculta + Depth Anything V2 -> full Export Suite (DWG, DXF, PDF, XLSX, STEP, CNC PNG)', async () => {
    // Ensure live worker URLs are active
    process.env.SCULTA_WORKER_URL = process.env.SCULTA_WORKER_URL || 'http://127.0.0.1:8788';
    process.env.CADCRAFT_WORKER_URL = process.env.CADCRAFT_WORKER_URL || 'http://127.0.0.1:8789';
    process.env.DEPTH_WORKER_URL = process.env.DEPTH_WORKER_URL || 'http://127.0.0.1:8790';

    const swirlPhotoDataUrl = existsSync(SWIRL_PHOTO_PATH)
      ? `data:image/jpeg;base64,${readFileSync(SWIRL_PHOTO_PATH).toString('base64')}`
      : undefined;

    const sCurveSpec: WallElevationSpec = {
      kind: 'wall-elevation',
      title: 'Curved S-Sweep Medallion & Dual Fluted Wall',
      referenceAspectRatio: 1.04,
      distributionMode: 'focal-composition',
      backingColorRgb: [0.92, 0.90, 0.87],
      coveTopLed: true,
      elements: [
        { kind: 'fluted-niche', u0: 0.08, u1: 0.34, v0: 0.08, v1: 0.85, recessed: false, slatColorRgb: [0.18, 0.14, 0.11], ledPerimeter: false },
        { kind: 'fluted-niche', u0: 0.70, u1: 0.92, v0: 0.28, v1: 0.85, recessed: false, slatColorRgb: [0.72, 0.56, 0.38], ledPerimeter: false },
        {
          kind: 'curved-gypsum-sweep',
          contourUV: [[0.34, 0.85], [0.26, 0.65], [0.35, 0.45], [0.27, 0.22], [0.34, 0.08], [0.69, 0.08], [0.69, 0.85]],
          ledCurveUV: [[0.33, 0.84], [0.25, 0.65], [0.34, 0.45], [0.26, 0.22], [0.33, 0.09]],
          thicknessMm: 52,
          colorRgb: [0.95, 0.93, 0.90],
        },
        { kind: 'focal-frame', u0: 0.36, u1: 0.64, v0: 0.36, v1: 0.68, shape: 'circle', surface: 'plaster', colorRgb: [0.96, 0.94, 0.91], ledHalo: true },
      ],
    };

    const swirlSpec: WallElevationSpec = {
      kind: 'wall-elevation',
      title: 'Organic Swirl 3D Carved Gypsum Wall',
      referenceAspectRatio: 1.15,
      distributionMode: 'continuous-relief',
      backingColorRgb: [0.93, 0.90, 0.85],
      coveTopLed: true,
      elements: [
        {
          kind: 'sculpted-bas-relief',
          label: 'Organic Swirl Relief Panels',
          u0: 0.01, u1: 0.99, v0: 0.01, v1: 0.98,
          pattern: 'organic-swirl',
          reliefCropUV: [0.02, 0.02, 0.82, 0.68],
          vortexCentersUV: [[0.24, 0.42], [0.76, 0.82]],
          waveFrequency: 3.8,
          waveAngleDeg: 18,
          reliefDepthMm: 65,
          horizontalSeams: false,
          colorRgb: [0.93, 0.90, 0.85],
          ledTopBottom: true,
        },
      ],
    };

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

    const tulipSpec: FloorInstallationSpec = {
      kind: 'floor-installation',
      title: 'Duty Free Rotunda Walnut Tulip Feature',
      fullCeilingHeight: true,
      widthMm: 1200,
      depthMm: 1200,
      heightMm: 3000,
      modules: [
        {
          kind: 'sculpted-column',
          profileRV: [[320, 0.0], [215, 0.38], [260, 0.62], [460, 0.84], [610, 1.0]],
          petalCount: 14,
          ribDepthMm: 85,
          ribThickMm: 20,
          crownHaloLed: true,
          verticalAccentLeds: true,
        },
      ],
    };

    // ==================== PROJECT 1: MUSCAT AIRPORT FBO LOUNGE ====================
    const fboRaw = JSON.parse(readFileSync(path.join(SCRATCH_E2E_DIR, 'fbo_lounge_extracted.json'), 'utf8')) as ExtractedPlanJson;
    const fboScene = buildPascalNodesFromExtraction(fboRaw);
    expect(fboScene.curvedWallIds.length).toBeGreaterThanOrEqual(5);

    const fboCurved1Id = fboScene.curvedWallIds[0]!;
    const fboCurved2Id = fboScene.curvedWallIds[1] ?? fboCurved1Id;
    const fboHost1 = extractHostWallContext(fboCurved1Id, fboScene.nodes, 'front');
    const fboHost2 = extractHostWallContext(fboCurved2Id, fboScene.nodes, 'front');
    expect(fboHost1).not.toBeNull();
    expect(fboHost1!.isCurved).toBe(true);
    expect(Math.abs(fboHost1!.context.curveOffsetMm ?? 0)).toBeGreaterThanOrEqual(50);

    // 1A: Exact Photo Depth Anything V2 Carved Gypsum Swirl on real curved pod wall cw_1
    const fboSwirlCompiled = await compileScultaServerRequest({
      assemblyId: 'fbo_swirl_pod1',
      name: 'Pod 1 Curved Swirl Gypsum Feature',
      category: 'wall-addon',
      script: compileWallElevationSpecToSculta(swirlSpec, fboHost1!.context),
      hostWall: fboHost1!.context,
      basRelief: extractBasReliefDisplacement(swirlSpec),
      referenceImageDataUrl: swirlPhotoDataUrl,
      includeStep: true,
    });
    expect(fboSwirlCompiled.engine).toBe('sculta-worker');
    expect(fboSwirlCompiled.manifest.clashCount).toBe(0);
    expect(fboSwirlCompiled.curvedWallRadiusMm).toBeGreaterThan(500);
    expect(fboSwirlCompiled.basReliefSpec?.heightmapEngine).toBe('depth-anything-v2-small');
    expect(fboSwirlCompiled.cncHeightmapPngBase64).toBeTruthy();
    expect(fboSwirlCompiled.deformedMeshOnly).toBe(true);
    expect(fboSwirlCompiled.stepBase64).toBeNull();
    attachCompiledScultaItem(fboScene.nodes, 'item_fbo_swirl', 'Pod 1 Curved Swirl Gypsum Feature', fboSwirlCompiled, {
      wallId: fboCurved1Id,
      position: [fboHost1!.midX, 0, fboHost1!.midZ],
      hostWallContext: fboHost1!.context as unknown as Record<string, unknown>,
    });

    // 1B: S-Curve + Medallion + Dual Flutes on second real curved pod wall
    const fboSCurveCompiled = await compileScultaServerRequest({
      assemblyId: 'fbo_scurve_pod2',
      name: 'Pod 2 Curved S-Sweep & Medallion Wall',
      category: 'wall-addon',
      script: compileWallElevationSpecToSculta(sCurveSpec, fboHost2!.context),
      hostWall: fboHost2!.context,
      includeStep: true,
    });
    expect(fboSCurveCompiled.engine).toBe('sculta-worker');
    expect(fboSCurveCompiled.manifest.clashCount).toBe(0);
    expect(fboSCurveCompiled.deformedMeshOnly).toBe(true);
    expect(fboSCurveCompiled.stepBase64).toBeNull();
    expect(fboSCurveCompiled.manifest.parts.filter((p) => /^fluted_slat_\d+$/i.test(p.name)).length).toBe(2);
    attachCompiledScultaItem(fboScene.nodes, 'item_fbo_scurve', 'Pod 2 Curved S-Sweep & Medallion Wall', fboSCurveCompiled, {
      wallId: fboCurved2Id,
      position: [fboHost2!.midX, 0, fboHost2!.midZ],
      hostWallContext: fboHost2!.context as unknown as Record<string, unknown>,
    });

    // 1C: Standalone Floor-to-Ceiling Tulip Feature inside Duty Free rotunda
    const fboTulipCompiled = await compileScultaServerRequest({
      assemblyId: 'fbo_tulip_rotunda',
      name: 'Duty Free Rotunda Walnut Tulip Feature',
      category: 'installation',
      script: compileFloorInstallationSpecToSculta(tulipSpec, null),
      includeStep: true,
    });
    expect(fboTulipCompiled.engine).toBe('sculta-worker');
    expect(fboTulipCompiled.manifest.clashCount).toBe(0);
    expect(fboTulipCompiled.stepBase64).toBeTruthy();
    expect(fboTulipCompiled.manifest.overallMm[2]).toBeGreaterThanOrEqual(2980);
    attachCompiledScultaItem(fboScene.nodes, 'item_fbo_tulip', 'Duty Free Rotunda Walnut Tulip Feature', fboTulipCompiled, {
      position: [26, 0, 18],
    });

    // ==================== PROJECT 2: OMAN SAIPEM OFFICE (517 SQM) ====================
    const omanRaw = JSON.parse(readFileSync(path.join(SCRATCH_E2E_DIR, 'oman_office_extracted.json'), 'utf8')) as ExtractedPlanJson;
    const omanScene = buildPascalNodesFromExtraction(omanRaw);
    expect(omanScene.doubleDoorIds.length).toBeGreaterThanOrEqual(3);

    const wall2DoorsId = omanScene.semanticToRuntimeWall.get('gw_4e3ee909')!;
    const wall2DoubleId = omanScene.semanticToRuntimeWall.get('gw_6ef6f9bf')!;
    expect(wall2DoorsId).toBeTruthy();
    expect(wall2DoubleId).toBeTruthy();

    const omanHost2Doors = extractHostWallContext(wall2DoorsId, omanScene.nodes, 'front');
    expect(omanHost2Doors).not.toBeNull();
    expect(omanHost2Doors!.context.openingsMm.length).toBe(2);

    // 2A: Scale-preserving 3-bay fluted + marble + twin brass sconces on real 2-door wall (6.80m)
    const omanRef5Compiled = await compileScultaServerRequest({
      assemblyId: 'oman_ref5_2doors',
      name: 'Executive Corridor Fluted & Marble Wall',
      category: 'wall-addon',
      script: compileWallElevationSpecToSculta(ref5Spec, omanHost2Doors!.context),
      hostWall: omanHost2Doors!.context,
      includeStep: true,
    });
    expect(omanRef5Compiled.engine).toBe('sculta-worker');
    expect(omanRef5Compiled.manifest.clashCount).toBe(0);
    expect(omanRef5Compiled.stepBase64).toBeTruthy();
    const omanRef5Meshes = parseGlbMeshesMm(base64ToUint8(omanRef5Compiled.glbBase64));
    const W68 = omanHost2Doors!.context.wallLengthMm;
    for (const op of omanHost2Doors!.context.openingsMm) {
      const ox0 = op.u0 - W68 / 2;
      const ox1 = op.u1 - W68 / 2;
      for (const m of omanRef5Meshes) {
        for (const v of m.verts) {
          expect(v.x > ox0 + 12 && v.x < ox1 - 12 && v.z > op.z0 + 12 && v.z < op.z1 - 12).toBe(false);
        }
      }
    }
    attachCompiledScultaItem(omanScene.nodes, 'item_oman_ref5', 'Executive Corridor Fluted & Marble Wall', omanRef5Compiled, {
      wallId: wall2DoorsId,
      position: [omanHost2Doors!.midX, 0, omanHost2Doors!.midZ],
      hostWallContext: omanHost2Doors!.context as unknown as Record<string, unknown>,
    });

    // 2B: Depth Anything V2 Carved Gypsum Relief on real double-double-door wall gw_6ef6f9bf
    const omanHost2Double = extractHostWallContext(wall2DoubleId, omanScene.nodes, 'front');
    expect(omanHost2Double).not.toBeNull();
    expect(omanHost2Double!.context.openingsMm.length).toBe(2);
    const omanSwirlCompiled = await compileScultaServerRequest({
      assemblyId: 'oman_swirl_double_doors',
      name: 'Main Lobby Carved Gypsum Relief Wall',
      category: 'wall-addon',
      script: compileWallElevationSpecToSculta(swirlSpec, omanHost2Double!.context),
      hostWall: omanHost2Double!.context,
      basRelief: extractBasReliefDisplacement(swirlSpec),
      referenceImageDataUrl: swirlPhotoDataUrl,
      includeStep: true,
    });
    expect(omanSwirlCompiled.engine).toBe('sculta-worker');
    expect(omanSwirlCompiled.manifest.clashCount).toBe(0);
    expect(omanSwirlCompiled.deformedMeshOnly).toBe(true);
    expect(omanSwirlCompiled.stepBase64).toBeNull();
    expect(omanSwirlCompiled.basReliefSpec?.heightmapEngine).toBe('depth-anything-v2-small');
    attachCompiledScultaItem(omanScene.nodes, 'item_oman_swirl', 'Main Lobby Carved Gypsum Relief Wall', omanSwirlCompiled, {
      wallId: wall2DoubleId,
      position: [omanHost2Double!.midX, 0, omanHost2Double!.midZ],
      hostWallContext: omanHost2Double!.context as unknown as Record<string, unknown>,
    });

    // ==================== FULL PRODUCTION EXPORT SUITE ON BOTH REAL PROJECTS ====================
    const projects = [
      {
        slug: 'fbo_lounge',
        meta: { projectName: 'Muscat Airport FBO Lounge', clientName: 'Transom Airport', company: 'Alshaya Enterprises' },
        nodes: fboScene.nodes,
        expectedJoinery: 3,
      },
      {
        slug: 'oman_office',
        meta: { projectName: 'Oman Project Office Plan (517 Sqm)', clientName: 'Saipem Saudi Arabia', company: 'Design & Build' },
        nodes: omanScene.nodes,
        expectedJoinery: 2,
      },
    ];

    for (const proj of projects) {
      const outDir = path.join(process.env.SCULTA_E2E_OUTPUT_DIR || path.join(SCRATCH_E2E_DIR, 'exports'), proj.slug);
      const cncDir = path.join(outDir, 'CNC');
      mkdirSync(cncDir, { recursive: true });

      // 1. Shop Drawing Document (Plans, Elevations, Sections, Joinery Details, Cutting List)
      const doc = buildShopDrawingDocument(proj.nodes, { projectMeta: proj.meta });
      expect(doc.sheets.length).toBeGreaterThanOrEqual(6 + proj.expectedJoinery);
      expect(doc.cuttingList).toBeDefined();
      expect(doc.cuttingList!.assemblies.length).toBeGreaterThanOrEqual(proj.expectedJoinery);
      expect(doc.cuttingList!.totalClashes).toBe(0);

      // Verify zero NaN / Infinity coordinates across the entire CAD entity graph
      const badCoords = doc.modelEntities.filter((e) => JSON.stringify(e).includes('null'));
      expect(badCoords.length).toBe(0);

      // 2. Live CADCraft v0.21.0 API -> Binary AC1032 .dwg + Paper-Space .dxf + Multi-Page Vector PDF
      const apiRes = await fetch('http://localhost:3003/api/export/shop-drawings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodes: proj.nodes,
          projectMeta: proj.meta,
          useCadcraftPdf: true,
        }),
      });
      expect(apiRes.status).toBe(200);
      const apiData = (await apiRes.json()) as {
        engine: string;
        dwgHeader?: string | null;
        dwgBase64?: string | null;
        dxfText?: string;
        pdfBase64?: string | null;
        cadcraftInfo?: { layouts: string[]; entityCount: number; layerCount: number; skippedCount: number } | null;
      };
      expect(apiData.engine).toBe('cadcraft-worker');
      expect(apiData.dwgHeader).toBe('AC1032');
      expect(apiData.dwgBase64).toBeTruthy();
      expect(apiData.cadcraftInfo?.skippedCount).toBe(0);
      expect(apiData.cadcraftInfo?.layouts).not.toContain('Layout1');
      expect(apiData.cadcraftInfo?.layouts).not.toContain('Layout2');
      for (const s of doc.sheets) {
        expect(apiData.cadcraftInfo!.layouts).toContain(s.sheetNumber);
      }

      const dwgPath = path.join(outDir, 'Shop_Drawings_Model.dwg');
      const dxfPath = path.join(outDir, 'Shop_Drawings_Model.dxf');
      const dwgBuf = Buffer.from(apiData.dwgBase64!, 'base64');
      expect(dwgBuf.subarray(0, 6).toString('latin1')).toBe('AC1032');
      writeFileSync(dwgPath, dwgBuf);
      writeFileSync(dxfPath, apiData.dxfText || writeShopDrawingsDxf(doc), 'utf8');

      if (apiData.pdfBase64) {
        const cadPdfBuf = Buffer.from(apiData.pdfBase64, 'base64');
        expect(cadPdfBuf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
        writeFileSync(path.join(outDir, 'Shop_Drawings_CadCraft.pdf'), cadPdfBuf);
      }

      // Render A-101 (Plan), A-201 (Elevation), and J-101/J-102 (Joinery Details) directly from the binary .dwg via cadcraft-cli for visual QA!
      const previewSheets = ['A-101', 'A-201', 'J-101', 'J-102'].filter((sh) =>
        doc.sheets.some((s) => s.sheetNumber.toUpperCase() === sh),
      );
      for (const shName of previewSheets) {
        const pngOut = path.join(outDir, `preview_${shName}.png`);
        execFileSync(
          'cadcraft-cli',
          [
            'run',
            dwgPath,
            '--cmd',
            `layout.set ${JSON.stringify({ name: shName })}`,
            '--cmd',
            `plot ${JSON.stringify({ path: pngOut, layout: shName, device: 'CADCraft PNG' })}`,
          ],
          { timeout: 30_000 },
        );
        expect(existsSync(pngOut)).toBe(true);
      }

      // 3. Built-in Vector PDF Plotter
      const vecPdfBlob = renderShopDrawingsVectorPdfBlob(doc);
      const vecPdfBuf = Buffer.from(await vecPdfBlob.arrayBuffer());
      expect(vecPdfBuf.subarray(0, 8).toString('latin1')).toBe('%PDF-1.3');
      writeFileSync(path.join(outDir, 'Shop_Drawings_Vector.pdf'), vecPdfBuf);

      // 4. Cutting List & Sheet Nesting Excel (.xlsx) -> re-parse with ExcelJS!
      const xlsxBuf = await makeCuttingListExcelBuffer(doc.cuttingList!, proj.meta);
      const xlsxPath = path.join(outDir, 'Cutting_List_&_Nesting.xlsx');
      writeFileSync(xlsxPath, xlsxBuf);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(xlsxPath);
      const sheetNames = wb.worksheets.map((ws) => ws.name);
      expect(sheetNames.length).toBeGreaterThanOrEqual(4);
      let foundDepthV2InExcel = false;
      for (const ws of wb.worksheets) {
        expect(ws.rowCount).toBeGreaterThan(2);
        ws.eachRow((row) => {
          const text = JSON.stringify(row.values);
          if (text.includes('Depth Anything V2')) foundDepthV2InExcel = true;
        });
      }
      expect(foundDepthV2InExcel).toBe(true);

      // 5. CNC Fabrication Pack (.step + Depth Anything V2 Relief Heightmap PNG)
      let stepCount = 0;
      let hmPngCount = 0;
      for (const [nid, rawNode] of Object.entries(proj.nodes)) {
        const sculta = (rawNode.metadata as Record<string, unknown> | undefined)?.scultaAssembly as ScultaAssemblyMetadata | undefined;
        if (!sculta) continue;
        if (sculta.stepBase64) {
          const stepBuf = Buffer.from(sculta.stepBase64, 'base64');
          expect(stepBuf.subarray(0, 12).toString('ascii')).toContain('ISO-10303-21');
          writeFileSync(path.join(cncDir, `${nid}.step`), stepBuf);
          stepCount++;
        }
        if (sculta.cncHeightmapPngBase64) {
          const pngBuf = Buffer.from(sculta.cncHeightmapPngBase64, 'base64');
          expect(pngBuf[0]).toBe(0x89);
          expect(pngBuf.subarray(1, 4).toString('ascii')).toBe('PNG');
          writeFileSync(path.join(cncDir, `${nid}_Relief_Heightmap.png`), pngBuf);
          hmPngCount++;
        }
      }
      // Each project has one unmodified CAD assembly. The remaining walls were bent or displaced.
      expect(stepCount).toBe(1);
      expect(hmPngCount).toBeGreaterThanOrEqual(1);

      console.info(
        `[REAL-E2E ${proj.slug}] sheets=${doc.sheets.length} dwg=${(dwgBuf.byteLength / 1024).toFixed(1)}KB layouts=${apiData.cadcraftInfo!.layouts.join(',')} xlsxSheets=${sheetNames.join('|')} step=${stepCount} cncHeightmaps=${hmPngCount}`,
      );
    }
  }, 180_000);
});

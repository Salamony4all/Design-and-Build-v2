// apps/design-build-editor/src/features/cad-import/cad-semantic-fusion.ts
// Broad-use native CAD BLOCK / INSERT semantic fusion for Design & Build extraction.
//
// When the user uploads a native AutoCAD `.dwg` or `.dxf`, `dxf-import-analyzer.mjs`
// (and `cad-import.ts` serverless fallback) extracts semantic Model-Space `INSERT` blocks
// (sanitary fixtures, beds, sofas, desks, wardrobes, tables, chairs, columns) projected
// into exact plotted PDF point coordinates.
//
// This module fuses those authoritative CAD block semantics into the MuPDF-extracted
// furniture and column outputs:
//   1. Re-labels generic/ambiguous MuPDF pieces with exact CAD block semantics
//      (e.g., `fixture` -> `sanitary/wc` or `bed/single-bed`) without needing Vision AI.
//   2. Recovers missed CAD sanitary/furniture/column blocks strictly inside the building
//      envelope without duplicating pieces already detected geometrically.

import type { CadSemanticBlock } from './cad-import';

export interface PascalBounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CadFusionStats {
  totalCadBlocks: number;
  relabelledCount: number;
  recoveredCount: number;
  recoveredColumns: number;
}

const DEFAULT_HEIGHT_BY_KIND: Record<string, number> = {
  sanitary: 0.85,
  bed: 0.55,
  sofa: 0.82,
  seat: 0.82,
  desk: 0.75,
  table: 0.74,
  storage: 2.1,
  screen: 0.85,
  fixture: 0.9,
};

function familyForKind(kind: string): string {
  switch (kind) {
    case 'sanitary':
      return 'sanitary';
    case 'bed':
      return 'bedroom';
    case 'sofa':
    case 'seat':
      return 'seating';
    case 'desk':
    case 'table':
      return 'tables';
    case 'storage':
      return 'storage';
    case 'screen':
      return 'av';
    default:
      return 'fixtures';
  }
}

function makeRotatedOutline(cx: number, cy: number, w: number, d: number, angleRad: number): Array<{ x: number; y: number }> {
  const hw = w * 0.5;
  const hd = d * 0.5;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const corners: [number, number][] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  return corners.map(([lx, ly]) => ({
    x: Math.round((cx + lx * cos - ly * sin) * 1000) / 1000,
    y: Math.round((cy + lx * sin + ly * cos) * 1000) / 1000,
  }));
}

function isInsideBounds(x: number, y: number, bounds?: PascalBounds2D, pad = 0.45): boolean {
  if (!bounds) return true;
  return x >= bounds.minX - pad && x <= bounds.maxX + pad && y >= bounds.minY - pad && y <= bounds.maxY + pad;
}

/**
 * Computes the Pascal-space building envelope from accepted MuPDF walls.
 */
export function buildingBoundsFromPureWalls(
  walls: ReadonlyArray<{ centerline?: { a: { x: number; y: number }; b: { x: number; y: number } } }>,
  toPascal: (x: number, y: number) => [number, number],
): PascalBounds2D | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;
  for (const w of walls) {
    if (!w?.centerline?.a || !w?.centerline?.b) continue;
    for (const pt of [w.centerline.a, w.centerline.b]) {
      const [px, py] = toPascal(pt.x, pt.y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      count++;
    }
  }
  return count >= 4 ? { minX, minY, maxX, maxY } : undefined;
}

/**
 * Fuses native CAD `INSERT` sanitary & furniture blocks into serialized furniture output:
 *  - Upgrades generic/ambiguous overlapping MuPDF detections with authoritative CAD names
 *  - Recovers genuinely missed sanitary/furniture blocks strictly inside the building
 */
export function fuseCadBlocksIntoFurniture(input: {
  pieces: any[];
  types: any[];
  layers: string[];
  cadBlocks: readonly CadSemanticBlock[];
  toPascal: (x: number, y: number) => [number, number];
  buildingBounds?: PascalBounds2D;
}): { pieces: any[]; types: any[]; layers: string[]; stats: { relabelledCount: number; recoveredCount: number } } {
  const relevant = input.cadBlocks.filter((b) => b.category === 'sanitary' || b.category === 'furniture');
  if (!relevant.length) {
    return {
      pieces: input.pieces,
      types: input.types,
      layers: input.layers,
      stats: { relabelledCount: 0, recoveredCount: 0 },
    };
  }

  const pieces = input.pieces.map((p) => ({ ...p }));
  const types = Array.isArray(input.types) ? input.types.map((t) => ({ ...t })) : [];
  const layerSet = new Set<string>(input.layers ?? []);
  const matchedPieceIndices = new Set<number>();

  let relabelledCount = 0;
  let recoveredCount = 0;
  let seq = 0;

  const typeIndex = new Map<string, any>();
  for (const t of types) {
    if (t?.typeId) typeIndex.set(String(t.typeId), t);
  }

  for (const blk of relevant) {
    const [px, py] = input.toPascal(blk.cx, blk.cy);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    if (!isInsideBounds(px, py, input.buildingBounds, 0.45)) continue;

    // 1. Find nearest existing MuPDF piece within matching footprint tolerance
    const matchRadius = Math.max(0.45, Math.min(0.95, Math.max(blk.widthM, blk.depthM) * 0.55));
    let bestIdx = -1;
    let bestDist = matchRadius;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (!p?.centerM) continue;
      const d = Math.hypot(p.centerM.x - px, p.centerM.y - py);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      const existing = pieces[bestIdx];
      // Do not override a Vision-AI-verified piece or already-matched piece
      if (!matchedPieceIndices.has(bestIdx) && !existing.aiCheck) {
        matchedPieceIndices.add(bestIdx);
        const isGeneric =
          !existing.subtype ||
          existing.kind === 'fixture' ||
          existing.kind === 'unknown' ||
          existing.subtype === 'rect' ||
          existing.subtype === 'generic' ||
          (blk.category === 'sanitary' && existing.kind !== 'sanitary') ||
          (blk.kind === 'bed' && existing.kind !== 'bed') ||
          (blk.kind === 'desk' && existing.kind === 'table');
        if (isGeneric) {
          existing.kind = blk.kind;
          existing.subtype = blk.subtype;
          existing.family = familyForKind(blk.kind);
          existing.label = blk.label;
          existing.cadBlockName = blk.blockName;
          relabelledCount++;
        }
      }
      continue;
    }

    // 2. Recover genuinely missed CAD block (strict physical size & non-duplicate check)
    const w = Math.max(0.22, Math.min(5.5, blk.widthM));
    const d = Math.max(0.22, Math.min(5.5, blk.depthM));
    if (blk.widthM < 0.18 || blk.depthM < 0.18 || blk.widthM > 5.8 || blk.depthM > 5.8) continue;

    // Dedup against already-recovered blocks too
    const dedupRadius = Math.max(0.32, Math.min(0.65, Math.min(w, d) * 0.5));
    const dup = pieces.some((p) => p?.centerM && Math.hypot(p.centerM.x - px, p.centerM.y - py) < dedupRadius);
    if (dup) continue;

    seq++;
    // Negate CAD CCW angle because Pascal Z points downward from top-down PDF Y
    const angle = -blk.angleRad;
    const typeId = `cadblk_${blk.subtype}_${Math.round(w * 10)}x${Math.round(d * 10)}`;
    const family = familyForKind(blk.kind);
    const heightM = DEFAULT_HEIGHT_BY_KIND[blk.kind] ?? 0.8;
    const areaM2 = Math.round(w * d * 1000) / 1000;
    const layer = blk.layer || 'CAD-BLOCKS';
    layerSet.add(layer);

    const newPiece = {
      id: `cad_blk_${seq}`,
      typeId,
      layer,
      family,
      kind: blk.kind,
      subtype: blk.subtype,
      sourceMode: 'cad-block',
      confidence: blk.hasExtents ? 0.95 : 0.88,
      shape: 'rect',
      widthM: Math.round(w * 1000) / 1000,
      depthM: Math.round(d * 1000) / 1000,
      heightM,
      areaM2,
      angle: Math.round(angle * 1000) / 1000,
      label: blk.label,
      cadBlockName: blk.blockName,
      centerM: { x: Math.round(px * 1000) / 1000, y: Math.round(py * 1000) / 1000 },
      outlineM: makeRotatedOutline(px, py, w, d, angle),
    };
    pieces.push(newPiece);
    recoveredCount++;

    const existingType = typeIndex.get(typeId);
    if (existingType) {
      existingType.count = (existingType.count ?? 1) + 1;
    } else {
      const tEntry = {
        typeId,
        family,
        kind: blk.kind,
        subtype: blk.subtype,
        label: blk.label,
        shape: 'rect',
        widthM: newPiece.widthM,
        depthM: newPiece.depthM,
        heightM,
        count: 1,
        sourceMode: 'cad-block',
      };
      types.push(tEntry);
      typeIndex.set(typeId, tEntry);
    }
  }

  return {
    pieces,
    types,
    layers: [...layerSet],
    stats: { relabelledCount, recoveredCount },
  };
}

/**
 * Recovers missed structural column CAD blocks (`COL_*`, `PILLAR_*`) inside the building
 * envelope without duplicating columns already extracted geometrically.
 */
export function fuseCadBlocksIntoColumns(input: {
  columns: any[];
  cadBlocks: readonly CadSemanticBlock[];
  toPascal: (x: number, y: number) => [number, number];
  buildingBounds?: PascalBounds2D;
  scaleMmPerPt: number;
  sourceHash: string;
}): { columns: any[]; recoveredColumns: number } {
  const colBlocks = input.cadBlocks.filter((b) => b.category === 'column');
  if (!colBlocks.length) return { columns: input.columns, recoveredColumns: 0 };

  const out = [...input.columns];
  const mPerPt = Math.max(1e-4, input.scaleMmPerPt / 1000);
  let recoveredColumns = 0;

  for (const blk of colBlocks) {
    if (blk.widthM < 0.16 || blk.widthM > 1.8 || blk.depthM < 0.16 || blk.depthM > 1.8) continue;
    const [px, py] = input.toPascal(blk.cx, blk.cy);
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
    if (!isInsideBounds(px, py, input.buildingBounds, 0.35)) continue;

    // Check against existing columns (both PDF-point center and metre center formats)
    const dup = out.some((c) => {
      if (c?.centerPdf && Array.isArray(c.centerPdf)) {
        const dM = Math.hypot(c.centerPdf[0] - blk.cx, c.centerPdf[1] - blk.cy) * mPerPt;
        if (dM < 0.48) return true;
      }
      if (c?.centrePdf && typeof c.centrePdf.x === 'number') {
        const dM = Math.hypot(c.centrePdf.x - blk.cx, c.centrePdf.y - blk.cy) * mPerPt;
        if (dM < 0.48) return true;
      }
      if (c?.centreM && typeof c.centreM.x === 'number') {
        if (Math.hypot(c.centreM.x - px, c.centreM.y - py) < 0.48) return true;
      }
      return false;
    });
    if (dup) continue;

    recoveredColumns++;
    const wPt = blk.widthM / mPerPt;
    const dPt = blk.depthM / mPerPt;
    out.push({
      columnId: `cad-col-${String(recoveredColumns).padStart(3, '0')}`,
      verdict: 'ACCEPT',
      footprintType: 'RECTANGULAR',
      centrePdf: { x: blk.cx, y: blk.cy },
      widthPt: wPt,
      depthPt: dPt,
      widthM: blk.widthM,
      depthM: blk.depthM,
      rotationRad: -blk.angleRad,
      heightM: 3.0,
      sourceHash: input.sourceHash,
      sourceOperationIds: [`cad-insert:${blk.blockName}`],
      evidence: ['cad-native-column-block', `block:${blk.blockName}`],
    });
  }

  return { columns: out, recoveredColumns };
}

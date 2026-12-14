// packages/extraction-mupdf/src/cad-layer-filter.ts
// Broad-use multilingual CAD / PDF Optional Content Group (OCG) layer classifier &
// safe structural-vector filter.
//
// Why this exists:
//   Architectural PDFs plotted from AutoCAD, Revit, ArchiCAD, and BricsCAD routinely
//   preserve their CAD layer names as PDF Optional Content Groups (`v.layer` via MuPDF
//   `beginLayer`/`endLayer`). Filtering pure Title-Block, MEP, and RCP OCG layers before
//   wall/door/window extraction eliminates false walls from HVAC ducts, title-block frames,
//   and ceiling grids, while glazing OCG layers (`A-WALL-GLAZ`, `GLAZING`, `CURTAIN`, ...)
//   directly confirm glazed partitions with zero lossy PDF->DWG conversion.
//
// Broad-use safety guarantees:
//   - Flattened PDFs (0 or 1 distinct OCG layer) pass through 100% untouched.
//   - Protected architectural keywords (`wall`, `door`, `window`, `glaz`, `furn`, `col`, ...)
//     are NEVER hidden as MEP even if combined with an MEP prefix.
//   - Any candidate noise layer representing >= 35% of page vectors is never dropped
//     (protects against whole plans accidentally drafted on a misnamed layer).
//   - If filtering would retain < 45% of vectors or < 40 vectors, filtering aborts safely.

import type { MuVector, Vec2 } from './vector-device';
import type { PurePhysicalWall } from './mupdf-pure';

export type ArchitecturalLayerCategory =
  | 'titleBlock'
  | 'mep'
  | 'rcp'
  | 'glazing'
  | 'wall'
  | 'generic';

// 1) Pure non-architectural / title-block / border / viewport / non-plot layers
export const OCG_TITLE_BLOCK_RE =
  /^(?:[A-Z0-9]{1,4}[-_.])?(?:TTLB|TBLOCK|TITLE(?:[-_ ]?BLOCK)?|TITLEBLOCK|BORDER|SHEET[-_ ]?(?:BORDER|FRAME|NOTES|DATA|TITLE)|FRAME|TB(?:[-_.]|$)|CARTOUCHE|VIEWPORT|VPORT|PS_VIEWPORT|DEFPOINTS|NPLT|NOPLOT|NONPLOT|XREF[-_ ]?TB|STAMP|LOGO|REV(?:ISION)?(?:[-_ ]?(?:TBL|TABLE|CLOUD))?|KEY[-_ ]?PLAN|LEGEND[-_ ]?(?:BOX|FRAME|BORDER)|NOTES[-_ ]?(?:BOX|FRAME)|VHSOFT_(?:BOUNDARY|BARCODE))$/i;

const OCG_TITLE_BLOCK_SUB_RE =
  /(?:^|[-_. ])(?:ttlb|tblock|title[-_ ]?block|titleblock|cartouche|defpoints|viewport|vport|noplot|nplt|sheet[-_ ]?border|sheet[-_ ]?frame|rev[-_ ]?table|key[-_ ]?plan|vhsoft_boundary|vhsoft_barcode)(?:$|[-_. ])|图签|图框|标题栏|边框|cartucho|cajetin|schriftfeld/i;

// 2) MEP service layers (HVAC, electrical wiring/conduits, gas/water/drainage pipes, fire-fighting)
const OCG_MEP_RE =
  /^(?:[MEPF]|FP|MEP|HVAC)[-_ .](?:DUCT|HVAC|PIPE|PLUMB|ELEC|POWR|POWER|LTG|LIGHT|FIRE|SPRK|SPRINK|COMM|DATA|ALARM|GAS|WATER|DRAIN|SEWER|CABLE|COND|CONDUIT|VENT|MECH|EQPM)|(?:^|[-_. ])(?:hvac|duct(?:work)?|supply[-_ ]?pipe|water[-_ ]?supply|hot[-_ ]?water|cold[-_ ]?water|gas[-_ ]?line|gas[-_ ]?main|water[-_ ]?main|sui[-_ ]?gas|plumb(?:ing)?|piping|vpipe|ae-pipe|conduit|cable[-_ ]?tray|elec(?:trical)?[-_ ]?wir|fire[-_ ]?rating|fire[-_ ]?fight|sprinkler|sewer|drainage|diffuser)(?:$|[-_. ])|给水|排水|污水|废水|雨水|通气|凝结|消防|暖通|风管|桥架|电气/i;

// 3) Reflected Ceiling Plan / ceiling grid layers (avoid false double-walls from RCP overlays)
const OCG_RCP_RE =
  /(?:^|[-_. ])(?:reflected[-_ ]?ceiling|rcp|a-clng|a-ceil|ceil(?:ing)?[-_ ]?(?:grid|plan|patt|wall|panel|outline)|clg[-_ ]?grid)(?:$|[-_. ])|吊顶|天花/i;

// 4) Glazing / Glass Partition / Curtain Wall layers
const OCG_GLAZING_RE =
  /(?:^|[-_. ])(?:a-wall-glaz|glaz(?:ing|ed)?|glass|curtain[-_ ]?wall|storefront|vitr(?:age|ine)?|mullion)(?:$|[-_. ])|玻璃|幕墙/i;

// 5) Architectural Wall layers
const OCG_WALL_RE =
  /(?:^|[-_. ])(?:wall|walls|partition|part|mur|concwall|masonry|curve[-_ ]?wall)(?:$|[-_. ])|剪力墙|坡道墙|墙/i;

// Protected architectural keywords — never hidden as MEP even if combined
const PROTECTED_ARCH_RE =
  /(?:wall|door|wind(?:ow)?|glaz|glass|furn|wc\b|sink|shower|bath|sanit|stair|col(?:umn)?|room|floor|slab)/i;

export function classifyArchitecturalLayer(name: string | undefined | null): ArchitecturalLayerCategory {
  const s = String(name || '').trim();
  if (!s || s === '0') return 'generic';
  if (OCG_TITLE_BLOCK_RE.test(s) || OCG_TITLE_BLOCK_SUB_RE.test(s)) return 'titleBlock';
  if (OCG_RCP_RE.test(s)) return 'rcp';
  if (OCG_GLAZING_RE.test(s)) return 'glazing';
  if (OCG_MEP_RE.test(s) && !PROTECTED_ARCH_RE.test(s)) return 'mep';
  if (OCG_WALL_RE.test(s)) return 'wall';
  return 'generic';
}

export interface StructuralLayerFilterResult {
  vectors: MuVector[];
  filteredLayers: string[];
  glazingLayers: string[];
  filteredVectorCount: number;
  totalDistinctLayers: number;
}

/**
 * Safely filters pure Title-Block, MEP, and RCP OCG layers from MuPDF vectors before
 * structural wall/door/window extraction. Flattened PDFs (<= 1 distinct layer) or
 * misnamed single-layer sheets pass through untouched.
 */
export function filterVectorsForStructuralExtraction(vectors: readonly MuVector[]): StructuralLayerFilterResult {
  const rootCounts = new Map<string, number>();
  let totalRoots = 0;

  for (const v of vectors) {
    if (v.sourceRootId) continue;
    totalRoots++;
    const lay = (v.layer || '').trim();
    if (lay && lay !== '0') {
      rootCounts.set(lay, (rootCounts.get(lay) ?? 0) + 1);
    }
  }

  const totalDistinctLayers = rootCounts.size;
  if (totalDistinctLayers < 2 || totalRoots < 20) {
    return {
      vectors: vectors as MuVector[],
      filteredLayers: [],
      glazingLayers: [],
      filteredVectorCount: 0,
      totalDistinctLayers,
    };
  }

  const filteredSet = new Set<string>();
  const filteredLayers: string[] = [];
  const glazingLayers: string[] = [];
  let glazingRootCount = 0;

  for (const [lay, cnt] of rootCounts.entries()) {
    const share = cnt / totalRoots;
    const cat = classifyArchitecturalLayer(lay);
    if (cat === 'titleBlock' || cat === 'mep' || cat === 'rcp') {
      if (share < 0.35) {
        filteredSet.add(lay);
        filteredLayers.push(lay);
      }
    } else if (cat === 'glazing') {
      glazingLayers.push(lay);
      glazingRootCount += cnt;
    }
  }

  // Only treat glazing layers as authoritative when they don't dominate the whole drawing
  const safeGlazingLayers = glazingRootCount / totalRoots < 0.3 ? glazingLayers : [];

  if (filteredSet.size === 0) {
    return {
      vectors: vectors as MuVector[],
      filteredLayers: [],
      glazingLayers: safeGlazingLayers,
      filteredVectorCount: 0,
      totalDistinctLayers,
    };
  }

  const kept: MuVector[] = [];
  for (const v of vectors) {
    const lay = (v.layer || '').trim();
    if (lay && filteredSet.has(lay)) continue;
    kept.push(v);
  }

  // Broad-use retention safety guard: never strip more than 55% of a page or drop below 40 vectors
  if (kept.length < 40 || kept.length < vectors.length * 0.45) {
    return {
      vectors: vectors as MuVector[],
      filteredLayers: [],
      glazingLayers: safeGlazingLayers,
      filteredVectorCount: 0,
      totalDistinctLayers,
    };
  }

  return {
    vectors: kept,
    filteredLayers,
    glazingLayers: safeGlazingLayers,
    filteredVectorCount: vectors.length - kept.length,
    totalDistinctLayers,
  };
}

export interface OcgGlazingSegment {
  a: Vec2;
  b: Vec2;
  layer: string;
}

/**
 * Extracts straight line segments from PDF vectors belonging to recognized OCG glazing layers.
 */
export function extractOcgGlazingSegments(
  vectors: readonly MuVector[],
  glazingLayers: readonly string[],
): OcgGlazingSegment[] {
  if (!glazingLayers.length) return [];
  const glazSet = new Set(glazingLayers.map((l) => l.trim()));
  const out: OcgGlazingSegment[] = [];

  for (const v of vectors) {
    if (v.sourceRootId) continue;
    const lay = (v.layer || '').trim();
    if (!lay || !glazSet.has(lay)) continue;
    const paths = v.subpaths && v.subpaths.length > 0 ? v.subpaths : v.points && v.points.length >= 2 ? [v.points] : [];
    for (const pts of paths) {
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len >= 2 && Number.isFinite(len)) {
          out.push({ a, b, layer: lay });
          if (out.length >= 3000) return out;
        }
      }
    }
  }
  return out;
}

function pointSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Tags accepted MuPDF walls aligned along PDF OCG glazing-layer segments as glazed partitions,
 * bringing CAD-native glass tagging accuracy to layered AutoCAD/Revit PDFs without DWG conversion.
 */
export function tagWallsFromOcgGlazing(
  walls: PurePhysicalWall[],
  glazingSegments: readonly OcgGlazingSegment[],
  scaleMmPerPt: number,
): number {
  if (!walls.length || !glazingSegments.length || !(scaleMmPerPt > 0)) return 0;
  const tolPt = Math.max(3, 180 / scaleMmPerPt);
  const maxGlazingWallThicknessPt = 200 / scaleMmPerPt;
  let marked = 0;

  for (const w of walls) {
    if (w.glass || !w.centerline?.a || !w.centerline?.b) continue;
    // Protect thick solid-poché masonry walls from accidental glazing tagging by adjacent storefront frames
    const isSolidFilled = w.evidenceType === 'filled-rect' || w.evidenceType === 'filled-polygon';
    if (isSolidFilled && w.thickness > maxGlazingWallThicknessPt) continue;

    const wa = w.centerline.a;
    const wb = w.centerline.b;
    const wdx = wb.x - wa.x;
    const wdy = wb.y - wa.y;
    const wLen = Math.hypot(wdx, wdy);
    if (wLen < 2) continue;
    const wux = wdx / wLen;
    const wuy = wdy / wLen;
    const wMidX = (wa.x + wb.x) * 0.5;
    const wMidY = (wa.y + wb.y) * 0.5;
    const hitTol = Math.max(tolPt, (w.thickness || 4) * 1.15);

    let coveredLen = 0;
    for (const g of glazingSegments) {
      const gdx = g.b.x - g.a.x;
      const gdy = g.b.y - g.a.y;
      const gLen = Math.hypot(gdx, gdy);
      if (gLen < 2) continue;
      const dot = Math.abs((wux * gdx + wuy * gdy) / gLen);
      if (dot < 0.92) continue;
      const gMidX = (g.a.x + g.b.x) * 0.5;
      const gMidY = (g.a.y + g.b.y) * 0.5;
      const dMid = pointSegDist(gMidX, gMidY, wa.x, wa.y, wb.x, wb.y);
      const dA = pointSegDist(g.a.x, g.a.y, wa.x, wa.y, wb.x, wb.y);
      const dB = pointSegDist(g.b.x, g.b.y, wa.x, wa.y, wb.x, wb.y);
      if (dMid <= hitTol && Math.min(dA, dB) <= hitTol * 1.4) {
        coveredLen += Math.min(gLen, wLen);
      } else if (pointSegDist(wMidX, wMidY, g.a.x, g.a.y, g.b.x, g.b.y) <= hitTol) {
        coveredLen += wLen;
      }
      if (coveredLen >= wLen * 0.45) break;
    }

    if (coveredLen >= wLen * 0.45) {
      w.glass = true;
      w.glassSource = 'cad-layer';
      w.positiveEvidence = [...w.positiveEvidence, 'ocg-glazing-layer'];
      marked++;
    }
  }

  return marked;
}

// packages/export-services/src/shop-drawings/pascal-to-shop-drawings.ts
// Generates a complete architectural, interior-elevation, and workshop fabrication
// shop-drawing CAD database (in mm) directly from @pascal-app/core 3D scene nodes,
// Sculta parametric assemblies, architectural wall/ceiling features, and BOQ rows:
//   - A-101: Dimensioned Architectural Floor & Partition Plan
//   - A-102: FF&E & Equipment Layout Plan (detailed symbols, subParts, concave-safe tags)
//   - A-103: Reflected Ceiling Plan (RCP + suspended ceiling canopies)
//   - A-201..A-202: Building Exterior / Interior Orthographic Elevations (HLR)
//   - IE-101..: Interior Feature Wall Elevations (wall cladding, mouldings, wall addons)
//   - A-301: Longitudinal & Transverse Cross-Sections (A-A & B-B with ANSI31 poche)
//   - J-101..J-10n: Paginated Custom Joinery & Sculta Fabrication Sheets + Cutting List

import {
  buildProjectCuttingList,
  extractSchematicManifestFromItem,
} from './cutting-list';
import {
  buildPhotoWallProjectedViews,
  buildStructureAddonBoqRows,
  buildStructureAddonProjectedViews,
  buildStructureAddonSpecLines,
  extractStructureAddonMetadata,
  resolveStructureMetrics,
} from './structure-addon-export';
import { analyzeEnclosedFloorGeometry, type DetectedRoom } from './enclosed-area';
import { buildProjectedViewsFromParts } from './hlr-projection';
import type {
  ArchitecturalFeatureSnapshot,
  AssemblyProjectedViews,
  FabricationAssemblyManifest,
  FabricationEdgeBanding,
  ScultaAssemblyMetadata,
  StructureAddonMetadata,
  WorkshopStandards,
} from './fabrication-types';
import type {
  BoundingBox2D,
  CadBlockDef,
  CadEntity,
  CadLayerDef,
  CadSheetSpec,
  Point2D,
  ShopDrawingBoqTag,
  ShopDrawingDocument,
  ShopDrawingProjectMeta,
  ShopDrawingResolvedMeta,
} from './types';

type AnyNode = Record<string, unknown>;

const MM = 1000;
const STANDARD_SCALES = [10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500];
const ISO_A3 = { widthMm: 420, heightMm: 297 } as const;
// Left drawing viewport inside ISO A3 inner frame (12..408 x 12..285),
// paired with the full-height architectural right-hand side title block (316..408 x 12..285).
const VP_BOX = { x0: 14, y0: 14, x1: 312, y1: 283 } as const;

export const SHOP_DRAWING_LAYERS: CadLayerDef[] = [
  { name: '0', colorIndex: 7, lineweightMm100: 18 },
  { name: 'A-WALL', colorIndex: 7, lineweightMm100: 35 },
  { name: 'A-WALL-PATT', colorIndex: 8, lineweightMm100: 13 },
  { name: 'A-WALL-GLAZ', colorIndex: 4, lineweightMm100: 18 },
  { name: 'A-WALL-CLAD', colorIndex: 32, lineweightMm100: 18 },
  { name: 'A-WALL-DECOR', colorIndex: 6, lineweightMm100: 18 },
  { name: 'A-DOOR', colorIndex: 3, lineweightMm100: 18 },
  { name: 'A-WIND', colorIndex: 5, lineweightMm100: 18 },
  { name: 'A-COLS', colorIndex: 1, lineweightMm100: 35 },
  { name: 'A-SLAB', colorIndex: 8, lineweightMm100: 25 },
  { name: 'A-CEIL', colorIndex: 6, lineweightMm100: 18, lineType: 'DASHED' },
  { name: 'A-FURN', colorIndex: 2, lineweightMm100: 18 },
  { name: 'A-MILL', colorIndex: 30, lineweightMm100: 25 },
  { name: 'A-MILL-DETL', colorIndex: 30, lineweightMm100: 15 },
  { name: 'A-MILL-HID', colorIndex: 8, lineweightMm100: 13, lineType: 'DASHED' },
  { name: 'A-MILL-CUT', colorIndex: 7, lineweightMm100: 40 },
  { name: 'A-MILL-PART', colorIndex: 4, lineweightMm100: 15 },
  { name: 'A-ELEV-VIS', colorIndex: 7, lineweightMm100: 25 },
  { name: 'A-ELEV-HID', colorIndex: 8, lineweightMm100: 13, lineType: 'DASHED' },
  { name: 'A-SECT-CUT', colorIndex: 7, lineweightMm100: 50 },
  { name: 'A-SECT-PATT', colorIndex: 8, lineweightMm100: 13 },
  { name: 'A-ANNO-DIMS', colorIndex: 1, lineweightMm100: 13 },
  { name: 'A-ANNO-TAGS', colorIndex: 4, lineweightMm100: 15 },
  { name: 'A-ANNO-SYMB', colorIndex: 3, lineweightMm100: 18, lineType: 'CENTER' },
  { name: 'A-VIEWPORT', colorIndex: 8, lineweightMm100: 0, plot: false },
  { name: 'A-TTLB', colorIndex: 7, lineweightMm100: 25 },
];

interface ParsedWallTreatment {
  surfaceMode?: string;
  claddingPreset?: string;
  side?: string;
  skirting?: boolean;
  crown?: boolean;
  chairRail?: boolean;
  ledCove?: boolean;
  decorKind?: string;
  decorTitle?: string;
  archRole?: string;
  archStyle?: string;
  archCode?: string;
}

interface ParsedWall {
  id: string;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  sagittaMm: number;
  thicknessMm: number;
  heightMm: number;
  glass: boolean;
  treatment?: ParsedWallTreatment;
}

interface ParsedDoor {
  id: string;
  wallId: string | null;
  cx: number;
  cy: number;
  angleRad: number;
  widthMm: number;
  heightMm: number;
  doubleLeaf: boolean;
  podGlass: boolean;
  swingSign: number;
}

interface ParsedWindow {
  id: string;
  wallId: string | null;
  cx: number;
  cy: number;
  angleRad: number;
  widthMm: number;
  sillMm: number;
  heightMm: number;
}

interface ParsedColumn {
  id: string;
  cx: number;
  cy: number;
  wMm: number;
  dMm: number;
  heightMm: number;
  angleRad: number;
}

interface ParsedSlab {
  id: string;
  poly: Point2D[];
  elevationMm: number;
  thicknessMm: number;
}

interface ParsedCeiling {
  id: string;
  cx: number;
  cy: number;
  wMm: number;
  dMm: number;
  heightMm: number;
  dropMm?: number;
  radiusMm?: number;
  style?: string;
  label: string;
  poly?: Point2D[];
}

interface ParsedSubPart {
  role: string;
  dashed: boolean;
  outlineMm: Point2D[];
}

interface ParsedItem {
  id: string;
  kind: string;
  subtype: string;
  label: string;
  cx: number;
  cy: number;
  wMm: number;
  dMm: number;
  hMm: number;
  elevationMm: number;
  angleRad: number;
  facingRad?: number;
  round: boolean;
  isJoinery: boolean;
  outlineMm?: Point2D[];
  subParts?: ParsedSubPart[];
  tagKeys: string[];
  tiledBayIndex?: number;
  wallId?: string;
  wallT?: number;
  attachTo?: string;
  side?: string;
  refSn?: string;
  code?: string;
  finishes?: { role: string; code: string; name: string; hex: string }[];
  scultaAssembly?: ScultaAssemblyMetadata;
  structureAddon?: StructureAddonMetadata;
  provisionalBooth?: boolean;
}

interface SceneGeometry {
  walls: ParsedWall[];
  doors: ParsedDoor[];
  windows: ParsedWindow[];
  columns: ParsedColumn[];
  slabs: ParsedSlab[];
  ceilings: ParsedCeiling[];
  items: ParsedItem[];
  bounds: BoundingBox2D;
  maxHeightMm: number;
}

const DEFAULT_HEIGHT_BY_KIND: Record<string, number> = {
  seat: 850,
  sofa: 800,
  table: 750,
  'side-table': 500,
  desk: 750,
  bed: 1000,
  storage: 1800,
  plant: 1600,
  screen: 1400,
  sanitary: 850,
  equipment: 1400,
  joinery: 2100,
};

function num(v: unknown, fb = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

/** In CAD plan coordinates, X is right (+east) and Y = -Z (+north = up on sheet). */
const cadX = (worldXM: number) => worldXM * MM;
const cadY = (worldZM: number) => -worldZM * MM;

function rotatePt(x: number, y: number, angRad: number): Point2D {
  const c = Math.cos(angRad);
  const s = Math.sin(angRad);
  return { x: x * c - y * s, y: x * s + y * c };
}

function emptyBox(): BoundingBox2D {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

function growBox(box: BoundingBox2D, p: Point2D, pad = 0): void {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  box.minX = Math.min(box.minX, p.x - pad);
  box.minY = Math.min(box.minY, p.y - pad);
  box.maxX = Math.max(box.maxX, p.x + pad);
  box.maxY = Math.max(box.maxY, p.y + pad);
}

function normalizeBox(box: BoundingBox2D, fallback: BoundingBox2D): BoundingBox2D {
  if (!Number.isFinite(box.minX) || box.maxX <= box.minX || box.maxY <= box.minY) {
    return { ...fallback };
  }
  return box;
}

function pickNiceScale(modelW: number, modelH: number, vpW = VP_BOX.x1 - VP_BOX.x0 - 16, vpH = VP_BOX.y1 - VP_BOX.y0 - 20): number {
  const raw = Math.max(modelW / Math.max(1, vpW), modelH / Math.max(1, vpH));
  return STANDARD_SCALES.find((s) => s >= raw * 1.05) ?? Math.max(500, Math.ceil(raw / 50) * 50);
}

function parseItemKeys(meta: AnyNode): string[] {
  const keys: string[] = [];
  if (meta.typeId) keys.push(`type:${String(meta.typeId)}`);
  const sub = typeof meta.subtype === 'string' ? meta.subtype : '';
  if (meta.kind === 'sanitary' || ['wc', 'basin', 'shower', 'bathtub', 'urinal'].includes(sub)) {
    keys.push(`sub:${sub || 'basin'}`);
  }
  return keys;
}

/** Point-in-polygon + interior clearance helper so tags on L-shaped / curved booths sit INSIDE the outline. */
function insidePoly(p: Point2D, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i]!.x, yi = poly[i]!.y;
    const xj = poly[j]!.x, yj = poly[j]!.y;
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi || 1e-9) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function polyEdgeDist(p: Point2D, poly: readonly Point2D[]): number {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]!, b = poly[i]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1e-9)));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

function interiorLabelPoint(poly: readonly Point2D[], fallback: Point2D): Point2D {
  let best = fallback;
  let room = insidePoly(fallback, poly) ? polyEdgeDist(fallback, poly) : -1;
  const maxCheck = Math.min(poly.length, 32);
  const step = Math.max(1, Math.floor(poly.length / maxCheck));
  for (let i = 0; i < poly.length; i += step) {
    for (let j = i + step; j < poly.length; j += step) {
      const cand = { x: (poly[i]!.x + poly[j]!.x) * 0.5, y: (poly[i]!.y + poly[j]!.y) * 0.5 };
      if (!insidePoly(cand, poly)) continue;
      const r = polyEdgeDist(cand, poly);
      if (r > room) {
        room = r;
        best = cand;
      }
    }
  }
  return best;
}

/**
 * Joins the modular bays of one drawn piece into a single item: the union of the bays in the
 * piece's own frame. Sorts deterministically by `tiledBayIndex` (not random id), honors
 * stacked elevations (`elevationMm` including `asset.offset[1]`), and names a mixed stack
 * (e.g. a printer on its credenza) after the top-most item rather than the base cabinet.
 */
function mergeTiledBays(parentId: string, bays: ParsedItem[]): ParsedItem {
  const ordered = [...bays].sort(
    (a, b) => (a.tiledBayIndex ?? 999) - (b.tiledBayIndex ?? 999) || a.id.localeCompare(b.id),
  );
  const first = ordered[0]!;
  const ang = first.angleRad;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let top = 0;
  let base = Infinity;
  for (const b of ordered) {
    const local = rotatePt(b.cx - first.cx, b.cy - first.cy, -ang);
    const relAng = b.angleRad - ang;
    const hw = (Math.abs(Math.cos(relAng)) * b.wMm + Math.abs(Math.sin(relAng)) * b.dMm) * 0.5;
    const hd = (Math.abs(Math.sin(relAng)) * b.wMm + Math.abs(Math.cos(relAng)) * b.dMm) * 0.5;
    minU = Math.min(minU, local.x - hw);
    maxU = Math.max(maxU, local.x + hw);
    minV = Math.min(minV, local.y - hd);
    maxV = Math.max(maxV, local.y + hd);
    base = Math.min(base, b.elevationMm);
    top = Math.max(top, b.elevationMm + b.hMm);
  }
  const mid = rotatePt((minU + maxU) / 2, (minV + maxV) / 2, ang);
  const mixed = new Set(ordered.map((b) => `${b.kind}/${b.subtype}`)).size > 1;
  // For a mixed stack (e.g., printer seated on credenza), pick the item whose elevation is highest
  // (or highest top Z when elevations differ, falling back to non-storage equipment item if both sit at z=0).
  const named = mixed
    ? ordered.reduce((hi, b) => {
        if (b.elevationMm > hi.elevationMm + 10) return b;
        if (hi.elevationMm > b.elevationMm + 10) return hi;
        if (b.kind === 'equipment' && hi.kind !== 'equipment') return b;
        return b.elevationMm + b.hMm > hi.elevationMm + hi.hMm ? b : hi;
      }, first)
    : first;
  const tagKeys = [...new Set(ordered.flatMap((b) => b.tagKeys))];
  const withRef = ordered.find((b) => b.refSn);
  return {
    ...first,
    id: parentId,
    kind: named.kind,
    subtype: named.subtype,
    label: named.label,
    cx: first.cx + mid.x,
    cy: first.cy + mid.y,
    wMm: maxU - minU,
    dMm: maxV - minV,
    elevationMm: Number.isFinite(base) ? base : 0,
    hMm: top - (Number.isFinite(base) ? base : 0),
    isJoinery: mixed ? false : first.isJoinery,
    tagKeys,
    ...(withRef ? { refSn: withRef.refSn } : {}),
  };
}

function sampleArcPoints(ax: number, ay: number, bx: number, by: number, sagittaMm: number, segs = 12): Point2D[] {
  const dx = bx - ax;
  const dy = by - ay;
  const chord = Math.hypot(dx, dy);
  if (chord < 1 || Math.abs(sagittaMm) < 2) return [{ x: ax, y: ay }, { x: bx, y: by }];
  const bulge = (2 * sagittaMm) / chord;
  const theta = 4 * Math.atan(bulge);
  const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (ax + bx) * 0.5;
  const my = (ay + by) * 0.5;
  const ux = dx / chord;
  const uy = dy / chord;
  const h = radius * Math.cos(theta / 2) * (bulge >= 0 ? 1 : -1);
  const cx = mx - uy * h;
  const cy = my + ux * h;
  const a0 = Math.atan2(ay - cy, ax - cx);
  const pts: Point2D[] = [];
  for (let i = 0; i <= segs; i++) {
    const ang = a0 + (theta * i) / segs;
    pts.push(i === 0 ? { x: ax, y: ay } : i === segs ? { x: bx, y: by } : { x: cx + Math.cos(ang) * radius, y: cy + Math.sin(ang) * radius });
  }
  return pts;
}

function parseWallTreatment(n: AnyNode, meta: AnyNode): ParsedWallTreatment | undefined {
  const manual = meta.manualWallTreatment && typeof meta.manualWallTreatment === 'object'
    ? (meta.manualWallTreatment as AnyNode)
    : null;
  const arch = meta.architecturalTreatment && typeof meta.architecturalTreatment === 'object'
    ? (meta.architecturalTreatment as AnyNode)
    : null;
  const skirtingObj = n.skirting && typeof n.skirting === 'object' ? (n.skirting as AnyNode) : null;
  const crownObj = n.crown && typeof n.crown === 'object' ? (n.crown as AnyNode) : null;
  const chairObj = n.chairRail && typeof n.chairRail === 'object' ? (n.chairRail as AnyNode) : null;

  const hasAny =
    Boolean(manual) ||
    Boolean(arch) ||
    skirtingObj?.enabled === true ||
    crownObj?.enabled === true ||
    chairObj?.enabled === true;
  if (!hasAny) return undefined;

  return {
    ...(typeof manual?.surfaceMode === 'string' ? { surfaceMode: manual.surfaceMode } : {}),
    ...(typeof manual?.claddingPreset === 'string' && manual.claddingPreset !== 'none' ? { claddingPreset: manual.claddingPreset } : {}),
    ...(typeof manual?.side === 'string' ? { side: manual.side } : {}),
    skirting: Boolean(manual?.skirting || skirtingObj?.enabled === true),
    crown: Boolean(manual?.crown || crownObj?.enabled === true),
    chairRail: Boolean(manual?.chairRail || chairObj?.enabled === true),
    ledCove: Boolean(manual?.ledCove),
    ...(typeof manual?.decorKind === 'string' && manual.decorKind !== 'none' ? { decorKind: manual.decorKind } : {}),
    ...(typeof manual?.decorTitle === 'string' ? { decorTitle: manual.decorTitle } : {}),
    ...(typeof arch?.role === 'string' ? { archRole: arch.role } : {}),
    ...(typeof arch?.style === 'string' ? { archStyle: arch.style } : {}),
    ...(typeof arch?.code === 'string' ? { archCode: arch.code } : {}),
  };
}

function parseSceneGeometry(
  rawNodes: Record<string, unknown>,
  boqTags: readonly ShopDrawingBoqTag[],
  archFeatures?: ArchitecturalFeatureSnapshot,
): SceneGeometry {
  const list = Object.values(rawNodes ?? {}).filter((n): n is AnyNode => Boolean(n && typeof n === 'object'));
  const nodeById = new Map<string, AnyNode>();
  for (const [key, raw] of Object.entries(rawNodes ?? {})) {
    if (raw && typeof raw === 'object') {
      const rec = raw as AnyNode;
      nodeById.set(key, rec);
      if (typeof rec.id === 'string' && rec.id) nodeById.set(rec.id, rec);
    }
  }
  const wallById = new Map<string, ParsedWall>();
  const walls: ParsedWall[] = [];
  const doors: ParsedDoor[] = [];
  const windows: ParsedWindow[] = [];
  const columns: ParsedColumn[] = [];
  const slabs: ParsedSlab[] = [];
  const ceilings: ParsedCeiling[] = [];
  const items: ParsedItem[] = [];
  const tiledGroups = new Map<string, ParsedItem[]>();
  const bounds = emptyBox();
  let maxHeightMm = 3000;

  for (const n of list) {
    if (n.type === 'wall' && Array.isArray(n.start) && Array.isArray(n.end)) {
      if (n.visible === false) continue;
      const s = n.start as unknown[];
      const e = n.end as unknown[];
      const ax = cadX(num(s[0]));
      const ay = cadY(num(s[1]));
      const bx = cadX(num(e[0]));
      const by = cadY(num(e[1]));
      if (Math.hypot(bx - ax, by - ay) < 20) continue;
      const mat = n.material && typeof n.material === 'object' ? (n.material as AnyNode) : null;
      const meta = n.metadata && typeof n.metadata === 'object' ? (n.metadata as AnyNode) : {};
      // Honor half-height cubicle dividers (1.22 m) and dwarf/pony walls (>= 0.5 m) instead of clamping at 2.0 m.
      const heightMm = Math.max(500, num(n.height, 3.0) * MM);
      const thicknessMm = Math.max(24, num(n.thickness, 0.15) * MM);
      const sagittaMm = -num(n.curveOffset, 0) * MM;
      const treatment = parseWallTreatment(n, meta);
      const isGlass =
        n.glass === true ||
        meta.glass === true ||
        String(meta.kind || '').toLowerCase() === 'glass' ||
        mat?.preset === 'glass' ||
        mat?.type === 'glass' ||
        (typeof n.materialPreset === 'string' && /glass|glaz/i.test(n.materialPreset)) ||
        String(meta.wallClassification || '') === 'GLASS_PARTITION' ||
        treatment?.surfaceMode === 'clear-glass' ||
        treatment?.surfaceMode === 'fluted-glass';
      const wall: ParsedWall = {
        id: String(n.id ?? `w_${walls.length}`),
        ax, ay, bx, by,
        sagittaMm,
        thicknessMm,
        heightMm,
        glass: isGlass,
        ...(treatment ? { treatment } : {}),
      };
      walls.push(wall);
      wallById.set(wall.id, wall);
      maxHeightMm = Math.max(maxHeightMm, heightMm);
      if (Math.abs(sagittaMm) > 2) {
        for (const p of sampleArcPoints(ax, ay, bx, by, sagittaMm, 8)) growBox(bounds, p, thicknessMm);
      } else {
        growBox(bounds, { x: ax, y: ay }, thicknessMm);
        growBox(bounds, { x: bx, y: by }, thicknessMm);
      }
    }
  }

  // Merge client-side architectural ceiling canopies into RCP & sections
  for (const c of archFeatures?.ceilings ?? []) {
    const heightMm = Math.max(2200, num(c.wallTopM, 3.0) * MM);
    maxHeightMm = Math.max(maxHeightMm, heightMm);
    ceilings.push({
      id: c.id,
      cx: cadX(num(c.centerM?.x)),
      cy: cadY(num(c.centerM?.y)),
      wMm: Math.max(600, num(c.widthM, 3.0) * MM),
      dMm: Math.max(600, num(c.depthM, 3.0) * MM),
      heightMm,
      dropMm: Math.max(100, num(c.dropM, 0.28) * MM),
      ...(typeof c.radiusM === 'number' ? { radiusMm: c.radiusM * MM } : {}),
      style: c.style,
      label: c.label || `CANOPY CH +${Math.round(heightMm - num(c.dropM, 0.28) * MM)}`,
    });
  }
  // Attach client-side wall cladding/artwork snapshot onto matching walls if not already on metadata
  for (const wc of archFeatures?.wallCladdings ?? []) {
    for (const wid of wc.wallIds ?? []) {
      const w = wallById.get(wid);
      if (w && !w.treatment?.claddingPreset && !w.treatment?.archStyle) {
        w.treatment = {
          ...(w.treatment ?? {}),
          archRole: 'wall-cladding',
          archStyle: wc.style,
          archCode: wc.code,
        };
      }
    }
  }
  for (const wa of archFeatures?.wallArtworks ?? []) {
    for (const wid of wa.wallIds ?? []) {
      const w = wallById.get(wid);
      if (w && !w.treatment?.decorKind) {
        w.treatment = {
          ...(w.treatment ?? {}),
          decorKind: wa.style,
          decorTitle: wa.label,
        };
      }
    }
  }

  for (const n of list) {
    if (n.type === 'slab' && Array.isArray(n.polygon)) {
      if (n.visible === false) continue;
      const poly = (n.polygon as unknown[])
        .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2)
        .map((p) => ({ x: cadX(num(p[0])), y: cadY(num(p[1])) }));
      if (poly.length >= 3) {
        slabs.push({
          id: String(n.id ?? `slab_${slabs.length}`),
          poly,
          elevationMm: num(n.elevation, 0) * MM,
          thicknessMm: Math.max(100, num(n.thickness, 0.2) * MM),
        });
        poly.forEach((p) => growBox(bounds, p));
      }
      continue;
    }

    if (n.type === 'ceiling') {
      const pos = Array.isArray(n.position) ? (n.position as unknown[]) : [0, 3, 0];
      const size = Array.isArray(n.size) ? (n.size as unknown[]) : [2, 0.15, 2];
      const meta = (n.metadata && typeof n.metadata === 'object' ? n.metadata : {}) as AnyNode;
      const poly = Array.isArray(n.polygon)
        ? (n.polygon as unknown[])
            .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2)
            .map((p) => ({ x: cadX(num(p[0])), y: cadY(num(p[1])) }))
        : undefined;
      const heightMm = Math.max(2200, num(pos[1], num(n.elevation, 3.0)) * MM);
      maxHeightMm = Math.max(maxHeightMm, heightMm);
      ceilings.push({
        id: String(n.id ?? `ceil_${ceilings.length}`),
        cx: cadX(num(pos[0])),
        cy: cadY(num(pos[2])),
        wMm: Math.max(400, num(size[0], 2.0) * MM),
        dMm: Math.max(400, num(size[2] ?? size[1], 2.0) * MM),
        heightMm,
        label: String(meta.label ?? n.name ?? 'CH +3000 AFFL'),
        ...(poly && poly.length >= 3 ? { poly } : {}),
      });
      continue;
    }

    if (n.type === 'column') {
      if (n.visible === false) continue;
      const pos = Array.isArray(n.position) ? (n.position as unknown[]) : [0, 0, 0];
      const size = Array.isArray(n.size) ? (n.size as unknown[]) : [0.4, 3.0, 0.4];
      const rot = Array.isArray(n.rotation) ? num(n.rotation[1]) : num(n.rotation);
      const col: ParsedColumn = {
        id: String(n.id ?? `col_${columns.length}`),
        cx: cadX(num(pos[0])),
        cy: cadY(num(pos[2])),
        wMm: Math.max(150, num(size[0], 0.4) * MM),
        dMm: Math.max(150, num(size[2] ?? size[1], 0.4) * MM),
        heightMm: Math.max(2000, num(size[1], 3.0) * MM),
        angleRad: rot,
      };
      columns.push(col);
      growBox(bounds, { x: col.cx, y: col.cy }, Math.max(col.wMm, col.dMm) / 2);
      continue;
    }

    if (n.type === 'door' || n.type === 'window') {
      const meta = (n.metadata && typeof n.metadata === 'object' ? n.metadata : {}) as AnyNode;
      const parentId =
        typeof n.parentId === 'string'
          ? n.parentId
          : typeof n.wallId === 'string'
            ? n.wallId
            : typeof meta.wallId === 'string'
              ? meta.wallId
              : null;
      const host = parentId ? wallById.get(parentId) : undefined;
      let cx = 0;
      let cy = 0;
      let angleRad = 0;
      if (Array.isArray(n.position) && n.position.length >= 3) {
        const px = num(n.position[0]);
        const py = num(n.position[1]);
        const pz = num(n.position[2]);
        if (host) {
          angleRad = Math.atan2(host.by - host.ay, host.bx - host.ax);
          const wallLenMm = Math.hypot(host.bx - host.ax, host.by - host.ay);
          const wx = cadX(px);
          const wy = cadY(pz);
          const ux = wallLenMm > 1 ? (host.bx - host.ax) / wallLenMm : 1;
          const uy = wallLenMm > 1 ? (host.by - host.ay) / wallLenMm : 0;
          const projT = (wx - host.ax) * ux + (wy - host.ay) * uy;
          const perpDist = Math.abs((wx - host.ax) * -uy + (wy - host.ay) * ux);
          const looksWorldOnWall = Math.abs(pz) > 0.05 && perpDist < 300 && projT >= -200 && projT <= wallLenMm + 200;
          if (looksWorldOnWall) {
            cx = wx;
            cy = wy;
          } else {
            let localXMm = px * MM;
            if (Math.abs(localXMm) < 1e-3 && typeof n.t === 'number') {
              localXMm = wallLenMm * num(n.t, 0.5);
            } else if (Math.abs(localXMm) < 1e-3) {
              localXMm = wallLenMm * 0.5;
            }
            cx = host.ax + ux * localXMm;
            cy = host.ay + uy * localXMm;
          }
          void py;
        } else {
          cx = cadX(px);
          cy = cadY(pz);
          angleRad = Array.isArray(n.rotation) ? num(n.rotation[1]) : num(n.rotation);
        }
      } else if (host) {
        const t = num(n.t ?? meta.t, 0.5);
        cx = host.ax + (host.bx - host.ax) * t;
        cy = host.ay + (host.by - host.ay) * t;
        angleRad = Math.atan2(host.by - host.ay, host.bx - host.ax);
      } else {
        continue;
      }

      if (n.type === 'door') {
        const wMm = Math.max(600, num(n.width ?? (Array.isArray(n.size) ? n.size[0] : undefined) ?? meta.widthM, 0.9) * MM);
        const hMm = Math.max(1900, num(n.height ?? (Array.isArray(n.size) ? n.size[1] : undefined), 2.1) * MM);
        const dType = String(n.doorType ?? meta.doorType ?? '');
        doors.push({
          id: String(n.id ?? `dr_${doors.length}`),
          wallId: parentId,
          cx,
          cy,
          angleRad,
          widthMm: wMm,
          heightMm: hMm,
          doubleLeaf: wMm >= 1320 || /double|french/i.test(dType),
          podGlass: /pod|glass/i.test(dType) || meta.glazed === true,
          swingSign: num(meta.swingSign ?? meta.swingNormalSign, 1) >= 0 ? 1 : -1,
        });
      } else {
        const wMm = Math.max(400, num(n.width ?? (Array.isArray(n.size) ? n.size[0] : undefined) ?? meta.widthM, 1.2) * MM);
        const hMm = Math.max(400, num(n.height ?? (Array.isArray(n.size) ? n.size[1] : undefined), 1.2) * MM);
        const sillMm = Math.max(0, num(n.sillHeight ?? meta.sillHeightM, 0.9) * MM);
        windows.push({
          id: String(n.id ?? `wn_${windows.length}`),
          wallId: parentId,
          cx,
          cy,
          angleRad,
          widthMm: wMm,
          sillMm,
          heightMm: hMm,
        });
      }
      continue;
    }

    if (n.type === 'item' && Array.isArray(n.position)) {
      if (n.visible === false) continue;
      const meta = (n.metadata && typeof n.metadata === 'object' ? n.metadata : {}) as AnyNode;
      if (meta.hidden === true || meta.isGuide === true) continue;
      const scultaAssembly =
        meta.scultaAssembly && typeof meta.scultaAssembly === 'object'
          ? (meta.scultaAssembly as ScultaAssemblyMetadata)
          : undefined;
      const structureAddon = extractStructureAddonMetadata(n);
      const hasSemantic =
        Boolean(scultaAssembly) ||
        Boolean(structureAddon) ||
        meta.source === 'plan-furniture' ||
        meta.source === 'sculta-custom' ||
        meta.source === 'sculta-parametric' ||
        meta.architecturalRole !== undefined ||
        typeof n.category === 'string' ||
        Array.isArray(meta.sizeM) ||
        Array.isArray(n.size);
      if (!hasSemantic) continue;

      const pos = n.position as unknown[];
      const assetObj = n.asset && typeof n.asset === 'object' ? (n.asset as AnyNode) : null;
      const nodeScale = Array.isArray(n.scale) ? (n.scale as unknown[]) : [1, 1, 1];
      const sx = Math.max(0.1, num(nodeScale[0], 1));
      const sy = Math.max(0.1, num(nodeScale[1], 1));
      const sz = Math.max(0.1, num(nodeScale[2], 1));

      const sizeArr = Array.isArray(meta.sizeM)
        ? (meta.sizeM as unknown[])
        : Array.isArray(n.size)
          ? [n.size[0], (n.size as unknown[])[2] ?? (n.size as unknown[])[1]]
          : scultaAssembly?.manifest?.overallMm
            ? [scultaAssembly.manifest.overallMm[0] / MM, scultaAssembly.manifest.overallMm[1] / MM]
            : structureAddon
              ? [num(structureAddon.design.params.W, 2400) / MM, num(structureAddon.design.params.D, 1400) / MM]
              : [0.6, 0.6];
      let wMm = Math.max(40, num(sizeArr[0], 0.6) * MM * sx);
      let dMm = Math.max(40, num(sizeArr[1], 0.6) * MM * sz);
      const dims = Array.isArray(assetObj?.dimensions) ? (assetObj!.dimensions as unknown[]) : null;
      const kind = String(meta.kind ?? n.category ?? (scultaAssembly || structureAddon ? 'joinery' : 'furniture'));
      let hMm =
        (scultaAssembly?.manifest?.overallMm?.[2] ? scultaAssembly.manifest.overallMm[2] * sy : undefined) ??
        (structureAddon ? num(structureAddon.design.params.H, 2400) * sy : undefined) ??
        DEFAULT_HEIGHT_BY_KIND[kind] ??
        (Array.isArray(n.size) && num((n.size as unknown[])[1]) > 0.05 ? num((n.size as unknown[])[1]) * MM * sy : 850);

      if (!structureAddon && Array.isArray(dims) && num(dims[0]) > 0 && num(dims[2]) > 0) {
        const dx = num(dims[0]) * MM * sx;
        const dy = num(dims[1]) * MM * sy;
        const dz = num(dims[2]) * MM * sz;
        if (Math.abs(dx - dMm) + Math.abs(dz - wMm) < Math.abs(dx - wMm) + Math.abs(dz - dMm)) {
          [wMm, dMm] = [dMm, wMm];
        }
        if (dy > 50 && dy < 6000) hMm = dy;
      }

      // Resolve parent-item local transforms (position + yaw) into level space so
      // item-mounted Structure Add-ons render at their true host-relative coordinates.
      let worldX = num(pos[0]);
      let worldY = num(pos[1]);
      let worldZ = num(pos[2]);
      let worldYaw = Array.isArray(n.rotation) ? num(n.rotation[1]) : num(n.rotation);
      let parentCursor = typeof n.parentId === 'string' ? n.parentId : undefined;
      const visitedParents = new Set<string>();
      while (parentCursor && !visitedParents.has(parentCursor)) {
        visitedParents.add(parentCursor);
        const parentNode = nodeById.get(parentCursor);
        if (!parentNode || parentNode.type !== 'item') break;
        const pPos = Array.isArray(parentNode.position) ? (parentNode.position as unknown[]) : [0, 0, 0];
        const pYaw = Array.isArray(parentNode.rotation) ? num(parentNode.rotation[1]) : num(parentNode.rotation);
        const c = Math.cos(pYaw);
        const s = Math.sin(pYaw);
        const nx = num(pPos[0]) + c * worldX + s * worldZ;
        const nz = num(pPos[2]) - s * worldX + c * worldZ;
        worldX = nx;
        worldY += num(pPos[1]);
        worldZ = nz;
        worldYaw += pYaw;
        parentCursor = typeof parentNode.parentId === 'string' ? parentNode.parentId : undefined;
      }

      // Structure Add-on GLBs project forward from their back-plane pivot Z=0 to +D,
      // so shift the bounding-box center forward by D/2 along the resolved yaw axis.
      const centerWorldX = worldX + (structureAddon ? (Math.sin(worldYaw) * (dMm / MM)) / 2 : 0);
      const centerWorldZ = worldZ + (structureAddon ? (Math.cos(worldYaw) * (dMm / MM)) / 2 : 0);

      const rotY = worldYaw;
      const spec = meta.geometrySpec && typeof meta.geometrySpec === 'object' ? (meta.geometrySpec as AnyNode) : null;
      let outlineMm: Point2D[] | undefined;
      let subParts: ParsedSubPart[] | undefined;
      let effectiveAngleRad = rotY;

      // Read geometrySpec.outlineM whenever present (NOT only when meta.customModel === true!)
      // because custom-model-builder bakes world orientation into outlineM with node.rotation = [0,0,0].
      if (spec && Array.isArray(spec.outlineM) && spec.outlineM.length >= 3) {
        const cObj = spec.centerM && typeof spec.centerM === 'object' ? (spec.centerM as AnyNode) : null;
        const scx = num(cObj?.x);
        const scy = num(cObj?.y);
        const mapOutline = (rawPts: AnyNode[]): Point2D[] =>
          rawPts
            .map((p) => {
              const dx = (num(p?.x) - scx) * MM * sx;
              const dy = (num(p?.y) - scy) * MM * sz;
              const rot = rotatePt(dx, -dy, rotY);
              return { x: cadX(centerWorldX) + rot.x, y: cadY(centerWorldZ) + rot.y };
            })
            .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));

        const pts = mapOutline(spec.outlineM as AnyNode[]);
        if (pts.length >= 3) outlineMm = pts;

        if (Array.isArray(spec.subParts)) {
          const parsedSubs: ParsedSubPart[] = [];
          for (const sp of spec.subParts as AnyNode[]) {
            if (!sp || !Array.isArray(sp.outlineM)) continue;
            const sPts = mapOutline(sp.outlineM as AnyNode[]);
            if (sPts.length >= 3) {
              parsedSubs.push({
                role: String(sp.role ?? 'detail'),
                dashed: sp.dashed === true || sp.role === 'overhead',
                outlineMm: sPts,
              });
            }
          }
          if (parsedSubs.length) subParts = parsedSubs;
        }
      } else if (spec && typeof spec.angle === 'number' && Math.abs(rotY) < 1e-4) {
        effectiveAngleRad = -num(spec.angle);
      }

      const product = meta.product && typeof meta.product === 'object' ? (meta.product as AnyNode) : null;
      const productHeight = num(product?.heightM) * MM;
      if (productHeight > 150 && productHeight < 5000 && !scultaAssembly) hMm = productHeight;

      // Include asset.offset[1] so wall-mounted TVs/mirrors/art, chandeliers, and stacked printers
      // sit at their true elevation above FFL on elevations, sections, and tiled-bay merges!
      const assetOffset = Array.isArray(assetObj?.offset) ? (assetObj!.offset as unknown[]) : null;
      const subtype = String(meta.subtype ?? structureAddon?.design.kind ?? '');
      const bakedMountY =
        subtype === 'wall-art' && worldY === 0 && num(assetOffset?.[1], 0) === 0 && Boolean(spec) ? 0.92 : 0;
      const elevationMm = Math.max(0, (worldY + num(assetOffset?.[1], 0) + bakedMountY) * MM);

      const attachTo =
        typeof assetObj?.attachTo === 'string'
          ? assetObj.attachTo
          : typeof meta.attachTo === 'string'
            ? meta.attachTo
            : undefined;
      const wallId =
        typeof n.wallId === 'string'
          ? n.wallId
          : typeof meta.wallId === 'string'
            ? meta.wallId
            : scultaAssembly?.hostWallContext?.wallId ??
              (structureAddon && wallById.has(structureAddon.hostId) ? structureAddon.hostId : undefined);
      const wallT = typeof n.wallT === 'number' ? n.wallT : undefined;
      const side = typeof n.side === 'string' ? n.side : scultaAssembly?.hostWallContext?.side;

      const isNonJoineryEquipment =
        !scultaAssembly &&
        !structureAddon &&
        (kind === 'screen' ||
          kind === 'equipment' ||
          kind === 'appliance' ||
          kind === 'plant' ||
          kind === 'sanitary' ||
          subtype === 'screen' ||
          /\btv\b|\bdisplay\b|\bmonitor\b|\bprinter\b|\bprojector\b|\bappliance\b/i.test(
            `${kind} ${subtype} ${String(n.name ?? '')}`,
          )) &&
        Math.max(wMm, dMm) <= 2300;

      const isJoinery =
        !isNonJoineryEquipment &&
        (Boolean(scultaAssembly) ||
          Boolean(structureAddon) ||
          kind === 'joinery' ||
          meta.customModel === true ||
          /credenza|counter|reception|millwork|kitchen|vanity|cabinet|banquette|booth|wardrobe|canopy|shell|island|kiosk|slat-screen|feature-column/i.test(
            `${kind} ${subtype} ${String(n.name ?? '')}`,
          ));

      const facingRad =
        typeof meta.facing === 'number' && Number.isFinite(meta.facing)
          ? -meta.facing
          : typeof spec?.facing === 'number' && Number.isFinite(spec.facing)
            ? -num(spec.facing)
            : undefined;

      const processStatus = (meta.boothProcess as { status?: string } | undefined)?.status;
      const item: ParsedItem = {
        id: String(n.id ?? `it_${items.length}`),
        kind,
        subtype,
        label: String(scultaAssembly?.manifest?.name ?? product?.model ?? n.name ?? (subtype || kind)),
        cx: cadX(centerWorldX),
        cy: cadY(centerWorldZ),
        wMm,
        dMm,
        hMm,
        elevationMm,
        angleRad: effectiveAngleRad,
        ...(facingRad !== undefined ? { facingRad } : {}),
        round: meta.shape === 'round' || meta.shape === 'circle' || subtype === 'feature-column',
        isJoinery,
        ...(outlineMm ? { outlineMm } : {}),
        ...(subParts ? { subParts } : {}),
        tagKeys: parseItemKeys(meta),
        ...(typeof meta.tiledBayIndex === 'number' ? { tiledBayIndex: meta.tiledBayIndex } : {}),
        ...(wallId ? { wallId } : {}),
        ...(wallT !== undefined ? { wallT } : {}),
        ...(attachTo ? { attachTo } : {}),
        ...(side ? { side } : {}),
        ...(Array.isArray(product?.finishes) ? { finishes: product.finishes as ParsedItem['finishes'] } : {}),
        ...(scultaAssembly ? { scultaAssembly } : {}),
        ...(structureAddon ? { structureAddon } : {}),
        provisionalBooth: processStatus === 'building' || processStatus === 'paused',
      };

      const parentPieceId = typeof meta.parentPieceId === 'string' ? meta.parentPieceId : '';
      if (parentPieceId && num(meta.tiledBayCount) > 1) {
        const group = tiledGroups.get(parentPieceId) ?? [];
        group.push(item);
        tiledGroups.set(parentPieceId, group);
      } else {
        items.push(item);
      }
      growBox(bounds, { x: item.cx, y: item.cy }, Math.max(wMm, dMm) / 2);
    }
  }

  for (const [parentId, bays] of tiledGroups) items.push(mergeTiledBays(parentId, bays));

  const tagByKey = new Map<string, ShopDrawingBoqTag>();
  for (const row of boqTags) {
    for (const k of row.tagKeys ?? []) {
      if (!tagByKey.has(k)) tagByKey.set(k, row);
    }
  }
  for (const item of items) {
    const hit = item.tagKeys.map((k) => tagByKey.get(k)).find(Boolean);
    if (hit) {
      item.refSn = hit.sn;
      item.code = hit.code;
      if (hit.finishes?.length && !item.finishes?.length) item.finishes = hit.finishes;
    }
  }

  const finalBounds = normalizeBox(bounds, { minX: 0, minY: 0, maxX: 10000, maxY: 8000 });
  return { walls, doors, windows, columns, slabs, ceilings, items, bounds: finalBounds, maxHeightMm };
}

function offsetEntities(entities: CadEntity[], dx: number, dy: number): CadEntity[] {
  const tr = (p: Point2D): Point2D => ({ x: p.x + dx, y: p.y + dy });
  return entities.map((e): CadEntity => {
    switch (e.kind) {
      case 'line':
        return { ...e, a: tr(e.a), b: tr(e.b) };
      case 'polyline':
        return { ...e, vertices: e.vertices.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy })) };
      case 'arc':
      case 'circle':
        return { ...e, center: tr(e.center) };
      case 'text':
        return { ...e, position: tr(e.position) };
      case 'hatch':
        return { ...e, loops: e.loops.map((loop) => loop.map(tr)) };
      case 'dimLinear':
        return { ...e, p1: tr(e.p1), p2: tr(e.p2), dimLinePoint: tr(e.dimLinePoint) };
      case 'insert':
        return { ...e, position: tr(e.position) };
    }
  });
}

function computeEntitiesBounds(entities: readonly CadEntity[], fallback: BoundingBox2D): BoundingBox2D {
  const b = emptyBox();
  for (const e of entities) {
    if (e.kind === 'line') {
      growBox(b, e.a);
      growBox(b, e.b);
    } else if (e.kind === 'polyline') {
      for (const v of e.vertices) growBox(b, v);
    } else if (e.kind === 'arc' || e.kind === 'circle') {
      growBox(b, e.center, e.radius);
    } else if (e.kind === 'text') {
      growBox(b, e.position, e.height * 2);
    } else if (e.kind === 'hatch') {
      for (const loop of e.loops) for (const p of loop) growBox(b, p);
    } else if (e.kind === 'dimLinear') {
      growBox(b, e.p1);
      growBox(b, e.p2);
      growBox(b, e.dimLinePoint, 200);
    } else if (e.kind === 'insert') {
      growBox(b, e.position, 200);
    }
  }
  return normalizeBox(b, fallback);
}

function makeRectVerts(cx: number, cy: number, w: number, d: number, angleRad = 0): Point2D[] {
  const hw = w / 2;
  const hd = d / 2;
  return [
    { x: -hw, y: -hd },
    { x: hw, y: -hd },
    { x: hw, y: hd },
    { x: -hw, y: hd },
  ].map((p) => {
    const r = rotatePt(p.x, p.y, angleRad);
    return { x: cx + r.x, y: cy + r.y };
  });
}

function emitWallPlanEntities(walls: readonly ParsedWall[], opts: { includeHatch: boolean; dashed?: boolean }): CadEntity[] {
  const out: CadEntity[] = [];
  for (const w of walls) {
    const dx = w.bx - w.ax;
    const dy = w.by - w.ay;
    const len = Math.hypot(dx, dy);
    if (len < 10) continue;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy * (w.thicknessMm / 2);
    const ny = ux * (w.thicknessMm / 2);
    const layer = opts.dashed ? 'A-CEIL' : w.glass ? 'A-WALL-GLAZ' : 'A-WALL';

    if (Math.abs(w.sagittaMm) > 2) {
      const chord = len;
      const bulge = (2 * w.sagittaMm) / chord;
      const spine = sampleArcPoints(w.ax, w.ay, w.bx, w.by, w.sagittaMm, 12);
      out.push({
        kind: 'polyline',
        layer,
        closed: true,
        vertices: [
          { x: w.ax + nx, y: w.ay + ny, bulge },
          { x: w.bx + nx, y: w.by + ny, bulge: 0 },
          { x: w.bx - nx, y: w.by - ny, bulge: -bulge },
          { x: w.ax - nx, y: w.ay - ny, bulge: 0 },
        ],
      });
      if (w.glass) {
        // Curved glazing: centerline glass pane arc + radial mullion posts every ~1100 mm along the arc
        out.push({
          kind: 'polyline',
          layer,
          closed: false,
          vertices: [
            { x: w.ax, y: w.ay, bulge },
            { x: w.bx, y: w.by, bulge: 0 },
          ],
        });
        let arcLen = 0;
        for (let i = 1; i < spine.length; i++) {
          arcLen += Math.hypot(spine[i]!.x - spine[i - 1]!.x, spine[i]!.y - spine[i - 1]!.y);
        }
        const mullionCount = Math.max(2, Math.min(24, Math.round(arcLen / 1100)));
        const dense = sampleArcPoints(w.ax, w.ay, w.bx, w.by, w.sagittaMm, mullionCount * 2);
        for (let m = 1; m < mullionCount; m++) {
          const idx = Math.min(dense.length - 2, Math.max(1, m * 2));
          const prev = dense[idx - 1]!;
          const cur = dense[idx]!;
          const next = dense[idx + 1]!;
          const tdx = next.x - prev.x;
          const tdy = next.y - prev.y;
          const tl = Math.hypot(tdx, tdy) || 1;
          const lnx = (-tdy / tl) * (w.thicknessMm / 2);
          const lny = (tdx / tl) * (w.thicknessMm / 2);
          out.push({
            kind: 'line',
            layer,
            a: { x: cur.x - lnx, y: cur.y - lny },
            b: { x: cur.x + lnx, y: cur.y + lny },
          });
        }
      } else if (opts.includeHatch) {
        // Polygonalize curved wall band so ANSI31 poché hatches curved walls as cleanly as straight walls
        const topEdge: Point2D[] = [];
        const botEdge: Point2D[] = [];
        for (let i = 0; i < spine.length; i++) {
          const prev = spine[Math.max(0, i - 1)]!;
          const next = spine[Math.min(spine.length - 1, i + 1)]!;
          const tdx = next.x - prev.x;
          const tdy = next.y - prev.y;
          const tl = Math.hypot(tdx, tdy) || 1;
          const lnx = (-tdy / tl) * (w.thicknessMm / 2);
          const lny = (tdx / tl) * (w.thicknessMm / 2);
          topEdge.push({ x: spine[i]!.x + lnx, y: spine[i]!.y + lny });
          botEdge.push({ x: spine[i]!.x - lnx, y: spine[i]!.y - lny });
        }
        const hatchLoop = [...topEdge, ...botEdge.reverse()];
        out.push({ kind: 'hatch', layer: 'A-WALL-PATT', pattern: 'ANSI31', loops: [hatchLoop], patternScale: 12 });
      }
    } else {
      const loop = [
        { x: w.ax + nx, y: w.ay + ny },
        { x: w.bx + nx, y: w.by + ny },
        { x: w.bx - nx, y: w.by - ny },
        { x: w.ax - nx, y: w.ay - ny },
      ];
      out.push({ kind: 'polyline', layer, closed: true, vertices: loop });
      if (opts.includeHatch && !w.glass) {
        out.push({ kind: 'hatch', layer: 'A-WALL-PATT', pattern: 'ANSI31', loops: [loop], patternScale: 12 });
      }
      if (w.glass) {
        // Straight glazing: centerline glass pane + cross mullions every ~1100 mm
        out.push({ kind: 'line', layer, a: { x: w.ax, y: w.ay }, b: { x: w.bx, y: w.by } });
        const mullionCount = Math.max(2, Math.min(32, Math.round(len / 1100)));
        for (let m = 1; m < mullionCount; m++) {
          const t = m / mullionCount;
          const mx = w.ax + dx * t;
          const my = w.ay + dy * t;
          out.push({
            kind: 'line',
            layer,
            a: { x: mx - nx, y: my - ny },
            b: { x: mx + nx, y: my + ny },
          });
        }
      }
      // Wall cladding plan indicator offset line on clad walls
      if (!opts.dashed && (w.treatment?.claddingPreset || w.treatment?.archRole === 'wall-cladding')) {
        const cladOff = w.thicknessMm / 2 + 28;
        const cnx = -uy * cladOff;
        const cny = ux * cladOff;
        out.push({
          kind: 'line',
          layer: 'A-WALL-CLAD',
          a: { x: w.ax + cnx, y: w.ay + cny },
          b: { x: w.bx + cnx, y: w.by + cny },
        });
      }
    }
  }
  return out;
}

function emitOpeningsPlanEntities(scene: SceneGeometry, opts: { tags: boolean }): CadEntity[] {
  const out: CadEntity[] = [];
  const wallThick = (id: string | null) => (id && scene.walls.find((w) => w.id === id)?.thicknessMm) || 150;

  for (const d of scene.doors) {
    const ux = Math.cos(d.angleRad);
    const uy = Math.sin(d.angleRad);
    const nx = -uy;
    const ny = ux;
    const t = wallThick(d.wallId) * 0.55;
    const hw = d.widthMm / 2;
    const jambA = { x: d.cx - ux * hw, y: d.cy - uy * hw };
    const jambB = { x: d.cx + ux * hw, y: d.cy + uy * hw };

    out.push(
      { kind: 'line', layer: 'A-DOOR', a: { x: jambA.x - nx * t, y: jambA.y - ny * t }, b: { x: jambA.x + nx * t, y: jambA.y + ny * t } },
      { kind: 'line', layer: 'A-DOOR', a: { x: jambB.x - nx * t, y: jambB.y - ny * t }, b: { x: jambB.x + nx * t, y: jambB.y + ny * t } },
    );
    const baseDeg = (d.angleRad * 180) / Math.PI;
    if (d.doubleLeaf) {
      const leafL = hw;
      out.push(
        { kind: 'line', layer: 'A-DOOR', a: jambA, b: { x: jambA.x + nx * d.swingSign * leafL, y: jambA.y + ny * d.swingSign * leafL } },
        { kind: 'line', layer: 'A-DOOR', a: jambB, b: { x: jambB.x + nx * d.swingSign * leafL, y: jambB.y + ny * d.swingSign * leafL } },
        {
          kind: 'arc',
          layer: 'A-DOOR',
          center: jambA,
          radius: leafL,
          startAngleDeg: d.swingSign > 0 ? baseDeg : baseDeg - 90,
          endAngleDeg: d.swingSign > 0 ? baseDeg + 90 : baseDeg,
        },
        {
          kind: 'arc',
          layer: 'A-DOOR',
          center: jambB,
          radius: leafL,
          startAngleDeg: d.swingSign > 0 ? baseDeg + 90 : baseDeg + 180,
          endAngleDeg: d.swingSign > 0 ? baseDeg + 180 : baseDeg + 270,
        },
      );
    } else {
      const tip = { x: jambA.x + nx * d.swingSign * d.widthMm, y: jambA.y + ny * d.swingSign * d.widthMm };
      out.push(
        { kind: 'line', layer: 'A-DOOR', a: jambA, b: tip },
        {
          kind: 'arc',
          layer: 'A-DOOR',
          center: jambA,
          radius: d.widthMm,
          startAngleDeg: d.swingSign > 0 ? baseDeg : baseDeg - 90,
          endAngleDeg: d.swingSign > 0 ? baseDeg + 90 : baseDeg,
        },
      );
    }
    if (opts.tags) {
      out.push({
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: d.cx + nx * d.swingSign * 260, y: d.cy + ny * d.swingSign * 260 },
        height: 120,
        text: `D-${Math.round(d.widthMm / 100)}`,
        hAlign: 'center',
        vAlign: 'middle',
      });
    }
  }

  for (const win of scene.windows) {
    const ux = Math.cos(win.angleRad);
    const uy = Math.sin(win.angleRad);
    const nx = -uy;
    const ny = ux;
    const t = wallThick(win.wallId) * 0.48;
    const hw = win.widthMm / 2;
    const p1 = { x: win.cx - ux * hw, y: win.cy - uy * hw };
    const p2 = { x: win.cx + ux * hw, y: win.cy + uy * hw };
    out.push(
      { kind: 'line', layer: 'A-WIND', a: { x: p1.x - nx * t, y: p1.y - ny * t }, b: { x: p2.x - nx * t, y: p2.y - ny * t } },
      { kind: 'line', layer: 'A-WIND', a: { x: p1.x + nx * t, y: p1.y + ny * t }, b: { x: p2.x + nx * t, y: p2.y + ny * t } },
      { kind: 'line', layer: 'A-WIND', a: p1, b: p2 },
    );
    if (opts.tags) {
      out.push({
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: win.cx + nx * (t + 240), y: win.cy + ny * (t + 240) },
        height: 110,
        text: `W-${Math.round(win.widthMm / 100)}`,
        hAlign: 'center',
        vAlign: 'middle',
      });
    }
  }

  for (const col of scene.columns) {
    const loop = makeRectVerts(col.cx, col.cy, col.wMm, col.dMm, col.angleRad);
    out.push(
      { kind: 'polyline', layer: 'A-COLS', closed: true, vertices: loop },
      { kind: 'line', layer: 'A-COLS', a: loop[0]!, b: loop[2]! },
      { kind: 'line', layer: 'A-COLS', a: loop[1]!, b: loop[3]! },
      { kind: 'hatch', layer: 'A-COLS', pattern: 'SOLID', loops: [loop] },
    );
  }
  return out;
}

/** Emits architectural internal plan linework for detailed furniture (backrests, arms, pillows, doors, slats). */
function emitDetailedFurniturePlanInterior(it: ParsedItem): CadEntity[] {
  const out: CadEntity[] = [];
  const detLayer = it.isJoinery ? 'A-MILL-DETL' : 'A-FURN';

  // Tier 1: Project exact Sculta 2D HLR plan lines (or deterministic Structure Add-on paths) when available
  const scultaPlan =
    it.scultaAssembly?.manifest?.projectedViews?.plan?.length
      ? it.scultaAssembly.manifest.projectedViews.plan
      : it.structureAddon
        ? buildStructureAddonProjectedViews(it.structureAddon, it.scultaAssembly?.manifest).plan
        : undefined;
  if (scultaPlan && scultaPlan.length > 0) {
    const [ow, od] = it.scultaAssembly?.manifest?.overallMm ?? [it.wMm, it.dMm];
    const hw = ow * 0.5;
    const hd = od * 0.5;
    for (const e of scultaPlan) {
      const a = rotatePt(e.ax - hw, e.ay - hd, it.angleRad);
      const b = rotatePt(e.bx - hw, e.by - hd, it.angleRad);
      out.push({
        kind: 'line',
        layer: e.hidden ? 'A-MILL-HID' : 'A-MILL-DETL',
        a: { x: it.cx + a.x, y: it.cy + a.y },
        b: { x: it.cx + b.x, y: it.cy + b.y },
      });
    }
    return out;
  }

  // Tier 2: Emit subParts from custom-model-builder (overhead dashed cabinets, sink cutouts, cushions, pillows, cisterns)
  if (it.subParts?.length) {
    for (const sp of it.subParts) {
      out.push({
        kind: 'polyline',
        layer: sp.dashed ? 'A-MILL-HID' : detLayer,
        closed: true,
        vertices: sp.outlineMm,
      });
    }
  }

  // Architectural schematic detail lines inside rectangular footprints
  if (!it.round && !it.outlineMm) {
    const localLine = (x1: number, y1: number, x2: number, y2: number, layer = detLayer) => {
      const p1 = rotatePt(x1, y1, it.angleRad);
      const p2 = rotatePt(x2, y2, it.angleRad);
      out.push({ kind: 'line', layer, a: { x: it.cx + p1.x, y: it.cy + p1.y }, b: { x: it.cx + p2.x, y: it.cy + p2.y } });
    };
    const hw = it.wMm / 2;
    const hd = it.dMm / 2;
    const sub = it.subtype.toLowerCase();

    if (it.kind === 'bed' || sub.includes('bed')) {
      // Headboard line + twin pillows + duvet fold
      localLine(-hw, hd - 90, hw, hd - 90);
      localLine(-hw, -hd * 0.15, hw, -hd * 0.15);
      const pilCount = it.wMm >= 1300 ? 2 : 1;
      const pilW = Math.min(600, (it.wMm - 240) / pilCount);
      for (let i = 0; i < pilCount; i++) {
        const px = pilCount === 1 ? 0 : (i === 0 ? -1 : 1) * (it.wMm * 0.24);
        const pilVerts = makeRectVerts(0, 0, pilW, 340, 0).map((p) => {
          const r = rotatePt(px + p.x, hd - 290 + p.y, it.angleRad);
          return { x: it.cx + r.x, y: it.cy + r.y };
        });
        out.push({ kind: 'polyline', layer: detLayer, closed: true, vertices: pilVerts });
      }
    } else if (sub === 'booth' || sub === 'banquette' || it.kind === 'sofa' || sub.includes('sofa')) {
      // Backrest depth line + side arm/wing lines + cushion divisions
      const backT = Math.min(200, it.dMm * 0.24);
      const armT = Math.min(150, it.wMm * 0.1);
      localLine(-hw + armT, hd - backT, hw - armT, hd - backT);
      if (it.wMm >= 1100) {
        localLine(-hw + armT, -hd, -hw + armT, hd);
        localLine(hw - armT, -hd, hw - armT, hd);
        const seats = Math.max(2, Math.min(5, Math.round((it.wMm - 2 * armT) / 620)));
        for (let s = 1; s < seats; s++) {
          const sx = -hw + armT + (s * (it.wMm - 2 * armT)) / seats;
          localLine(sx, -hd, sx, hd - backT);
        }
      }
    } else if (it.kind === 'seat' || sub.includes('chair')) {
      // Chair backrest strip
      const backT = Math.min(110, it.dMm * 0.22);
      localLine(-hw, hd - backT, hw, hd - backT);
    } else if (sub === 'wardrobe' || sub === 'credenza' || sub === 'cabinet') {
      // Front door leaf division ticks & shelving centerline
      localLine(-hw, -hd + 35, hw, -hd + 35);
      const doors = Math.max(2, Math.min(8, Math.round(it.wMm / 550)));
      for (let d = 1; d < doors; d++) {
        const dx = -hw + (d * it.wMm) / doors;
        localLine(dx, -hd, dx, -hd + 55);
      }
    } else if (sub === 'slat-screen') {
      const count = Math.max(4, Math.min(36, Math.round(it.wMm / 100)));
      for (let i = 1; i < count; i++) {
        const sx = -hw + (i * it.wMm) / count;
        localLine(sx, -hd, sx, hd);
      }
    } else if (sub === 'reception-counter' || sub === 'bar-counter' || sub === 'island') {
      // Transaction counter / waterfall overhang dashed line
      localLine(-hw, hd - Math.min(260, it.dMm * 0.3), hw, hd - Math.min(260, it.dMm * 0.3), 'A-MILL-HID');
    }
  } else if (it.round && it.subtype === 'feature-column') {
    const r = Math.max(it.wMm, it.dMm) / 2;
    out.push({ kind: 'circle', layer: 'A-MILL-DETL', center: { x: it.cx, y: it.cy }, radius: Math.max(60, r - 35) });
  }

  return out;
}

interface LabelBox2D {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function boxesOverlap(a: LabelBox2D, b: LabelBox2D, pad = 20): boolean {
  return !(a.x1 + pad < b.x0 || a.x0 - pad > b.x1 || a.y1 + pad < b.y0 || a.y0 - pad > b.y1);
}

/** Draws an architectural elevation datum triangle + short horizontal tick & label. */
function emitDatumMarker(x: number, y: number, label: string, alignRight = true): CadEntity[] {
  const dir = alignRight ? -1 : 1;
  const s = 120;
  return [
    { kind: 'line', layer: 'A-ANNO-SYMB', a: { x: x - 180, y }, b: { x: x + 180, y } },
    {
      kind: 'polyline',
      layer: 'A-ANNO-SYMB',
      closed: true,
      vertices: [
        { x, y },
        { x: x - s * 0.75, y: y + s * 1.15 },
        { x: x + s * 0.75, y: y + s * 1.15 },
      ],
    },
    {
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: x + dir * 130, y: y + 85 },
      height: 95,
      text: label,
      hAlign: alignRight ? 'right' : 'left',
      vAlign: 'middle',
    },
  ];
}

function emitItemsPlanEntities(items: readonly ParsedItem[], opts: { tags: boolean }): CadEntity[] {
  const out: CadEntity[] = [];
  const placedBoxes: LabelBox2D[] = [];
  let ffIndex = 0;
  const densePlan = items.length > 24;

  // Pass 1: Draw all item footprints/interiors and place ALL de-collided tag bubbles first,
  // so Pass 2 size callouts check against BOTH past and future tag bubbles (zero overlaps).
  const pendingSizes: { it: ParsedItem; anchor: Point2D }[] = [];

  for (const it of items) {
    const layer = it.isJoinery ? 'A-MILL' : 'A-FURN';
    if (it.outlineMm && it.outlineMm.length >= 3) {
      out.push({ kind: 'polyline', layer, closed: true, vertices: it.outlineMm });
    } else if (it.round) {
      out.push({ kind: 'circle', layer, center: { x: it.cx, y: it.cy }, radius: Math.max(it.wMm, it.dMm) / 2 });
    } else {
      const rect = makeRectVerts(it.cx, it.cy, it.wMm, it.dMm, it.angleRad);
      out.push({ kind: 'polyline', layer, closed: true, vertices: rect });
    }

    // Internal architectural furniture & joinery linework
    out.push(...emitDetailedFurniturePlanInterior(it));

    if (opts.tags) {
      const tag = it.refSn ? `#${it.refSn}` : `FF-${String((ffIndex += 1)).padStart(2, '0')}`;
      const tagR = Math.max(115, Math.min(densePlan ? 160 : 200, Math.min(it.wMm, it.dMm) * 0.3));
      const anchor = it.outlineMm && it.outlineMm.length >= 3
        ? interiorLabelPoint(it.outlineMm, { x: it.cx, y: it.cy })
        : { x: it.cx, y: it.cy };

      const tagBoxAt = (x: number, y: number): LabelBox2D => ({
        x0: x - tagR,
        y0: y - tagR,
        x1: x + tagR,
        y1: y + tagR,
      });

      // Multi-ring collision avoider so FF&E tag bubbles NEVER overlap each other
      let tx = anchor.x;
      let ty = anchor.y;
      if (placedBoxes.some((b) => boxesOverlap(b, tagBoxAt(tx, ty), 45))) {
        const s1 = tagR * 2.35;
        const s2 = tagR * 4.3;
        const candidates: [number, number][] = [
          [0, s1], [0, -s1], [s1, 0], [-s1, 0],
          [s1, s1], [-s1, s1], [s1, -s1], [-s1, -s1],
          [0, s2], [0, -s2], [s2, 0], [-s2, 0],
        ];
        for (const [ox, oy] of candidates) {
          if (!placedBoxes.some((b) => boxesOverlap(b, tagBoxAt(anchor.x + ox, anchor.y + oy), 45))) {
            tx = anchor.x + ox;
            ty = anchor.y + oy;
            break;
          }
        }
      }
      placedBoxes.push(tagBoxAt(tx, ty));
      if (Math.hypot(tx - anchor.x, ty - anchor.y) > tagR * 1.1) {
        out.push({ kind: 'line', layer: 'A-ANNO-TAGS', a: anchor, b: { x: tx, y: ty } });
      }
      out.push(
        { kind: 'circle', layer: 'A-ANNO-TAGS', center: { x: tx, y: ty }, radius: tagR },
        {
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: tx, y: ty },
          height: densePlan ? 82 : 95,
          text: tag,
          hAlign: 'center',
          vAlign: 'middle',
        },
      );

      pendingSizes.push({ it, anchor });
    }
  }

  // Pass 2: Collision-checked size callouts placed ONLY in genuinely clear slots against ALL tag bubbles
  for (const { it, anchor } of pendingSizes) {
    const minSizeThreshold = densePlan && !it.isJoinery ? 1200 : 600;
    if (Math.max(it.wMm, it.dMm) < minSizeThreshold) continue;
    const sizeStr = `${Math.round(it.wMm)}x${Math.round(it.dMm)}`;
    const textH = densePlan ? 68 : 80;
    // Account for PDF minimum legible font clamp (~4.2pt ≈ 140 mm at 1:100) so text never touches adjacent bubbles
    const effH = Math.max(textH, densePlan ? 140 : 95);
    const halfW = sizeStr.length * effH * 0.38;
    const halfH = effH * 0.65;
    const off = Math.min(it.wMm, it.dMm) / 2 + 260;
    const rotCandidates = [
      rotatePt(0, off, it.angleRad),
      rotatePt(0, -off, it.angleRad),
      rotatePt(off, 0, it.angleRad),
      rotatePt(-off, 0, it.angleRad),
    ];
    for (const rc of rotCandidates) {
      const sx = anchor.x + rc.x;
      const sy = anchor.y + rc.y;
      const sBox: LabelBox2D = { x0: sx - halfW, y0: sy - halfH, x1: sx + halfW, y1: sy + halfH };
      if (!placedBoxes.some((b) => boxesOverlap(b, sBox, 55))) {
        placedBoxes.push(sBox);
        out.push({
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: sx, y: sy },
          height: textH,
          text: sizeStr,
          hAlign: 'center',
          vAlign: 'middle',
        });
        break;
      }
    }
  }
  return out;
}

function emitPlanDimensionChains(scene: SceneGeometry): CadEntity[] {
  const out: CadEntity[] = [];
  const { minX, minY, maxX, maxY } = scene.bounds;
  const spanX = Math.max(1000, maxX - minX);
  const spanY = Math.max(1000, maxY - minY);

  out.push(
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: minX, y: maxY },
      p2: { x: maxX, y: maxY },
      dimLinePoint: { x: (minX + maxX) / 2, y: maxY + 1350 },
      textOverride: `${Math.round(spanX)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: minX, y: minY },
      p2: { x: maxX, y: minY },
      dimLinePoint: { x: (minX + maxX) / 2, y: minY - 1350 },
      textOverride: `${Math.round(spanX)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: minX, y: minY },
      p2: { x: minX, y: maxY },
      dimLinePoint: { x: minX - 1350, y: (minY + maxY) / 2 },
      textOverride: `${Math.round(spanY)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: maxX, y: minY },
      p2: { x: maxX, y: maxY },
      dimLinePoint: { x: maxX + 1350, y: (minY + maxY) / 2 },
      textOverride: `${Math.round(spanY)}`,
    },
  );

  const sortedWalls = [...scene.walls]
    .map((w) => ({ w, len: Math.hypot(w.bx - w.ax, w.by - w.ay) }))
    .filter(({ len }) => len >= 2000)
    .sort((a, b) => b.len - a.len);

  const placedDimMidpoints: { x: number; y: number }[] = [];
  const minSepMm = Math.max(1600, Math.min(spanX, spanY) * 0.08);
  for (const { w, len } of sortedWalls) {
    if (placedDimMidpoints.length >= 10) break;
    const ux = (w.bx - w.ax) / len;
    const uy = (w.by - w.ay) / len;
    const nx = -uy * 620;
    const ny = ux * 620;
    const mx = (w.ax + w.bx) / 2 + nx;
    const my = (w.ay + w.by) / 2 + ny;
    if (placedDimMidpoints.some((p) => Math.hypot(p.x - mx, p.y - my) < minSepMm)) continue;
    placedDimMidpoints.push({ x: mx, y: my });
    out.push({
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: w.ax, y: w.ay },
      p2: { x: w.bx, y: w.by },
      dimLinePoint: { x: mx, y: my },
      textOverride: `${Math.round(len)}`,
    });
  }

  // Offset section cut axes slightly off-center so cut lines & A/B bubbles never cross centered overall dim text
  const secY = minY + spanY * 0.41;
  const secX = minX + spanX * 0.39;
  out.push(
    { kind: 'line', layer: 'A-ANNO-SYMB', a: { x: minX - 2350, y: secY }, b: { x: maxX + 2350, y: secY } },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: minX - 2350, y: secY }, rotationDeg: 0 },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: maxX + 2350, y: secY }, rotationDeg: 180 },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: minX - 2850, y: secY }, height: 220, text: 'A', hAlign: 'center', vAlign: 'middle' },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: maxX + 2850, y: secY }, height: 220, text: 'A', hAlign: 'center', vAlign: 'middle' },
    { kind: 'line', layer: 'A-ANNO-SYMB', a: { x: secX, y: minY - 2350 }, b: { x: secX, y: maxY + 2350 } },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: secX, y: minY - 2350 }, rotationDeg: 90 },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: secX, y: maxY + 2350 }, rotationDeg: 270 },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: secX, y: minY - 2850 }, height: 220, text: 'B', hAlign: 'center', vAlign: 'middle' },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: secX, y: maxY + 2850 }, height: 220, text: 'B', hAlign: 'center', vAlign: 'middle' },
  );
  return out;
}

interface ProjectedBox3D {
  u0: number;
  u1: number;
  z0: number;
  z1: number;
  depth: number;
  kind: 'wall' | 'opening' | 'item' | 'col';
  glass?: boolean;
  isJoinery?: boolean;
  item?: ParsedItem;
  wall?: ParsedWall;
  label?: string;
}

/** Emits interior architectural elevation lines for a detailed furniture/joinery box (plinth, seat, doors, HLR). */
function emitItemElevationDetails(
  it: ParsedItem,
  u0: number,
  u1: number,
  z0: number,
  z1: number,
  hidden: boolean,
): CadEntity[] {
  const out: CadEntity[] = [];
  const layer = hidden ? 'A-ELEV-HID' : it.isJoinery ? 'A-MILL-DETL' : 'A-FURN';
  const span = u1 - u0;
  const h = z1 - z0;
  if (span < 80 || h < 80) return out;

  // Tier 1: Project Photo wall silhouette (medallion/botanical/panels), Sculta HLR front edges,
  // deterministic Structure Add-on paths, or part-AABB fallback scaled into [u0..u1, z0..z1].
  const photoWallViews =
    it.scultaAssembly?.photoWall
      ? buildPhotoWallProjectedViews(
          it.scultaAssembly.photoWall,
          it.scultaAssembly.hostWallContext,
          it.scultaAssembly.manifest,
          it.scultaAssembly.params,
        )
      : undefined;
  const scultaFront =
    photoWallViews?.front?.length
      ? photoWallViews.front
      : it.scultaAssembly?.manifest?.projectedViews?.front?.length
        ? it.scultaAssembly.manifest.projectedViews.front
        : it.structureAddon
          ? buildStructureAddonProjectedViews(it.structureAddon, it.scultaAssembly?.manifest).front
          : it.scultaAssembly?.manifest?.parts?.length
            ? buildProjectedViewsFromParts(it.scultaAssembly.manifest.parts).front
            : undefined;
  if (scultaFront && scultaFront.length > 0 && !hidden) {
    const [ow, , oh] = it.scultaAssembly?.manifest?.overallMm ?? [it.wMm, it.dMm, it.hMm];
    const sx = ow > 1 ? span / ow : 1;
    const sz = oh > 1 ? h / oh : 1;
    for (const e of scultaFront) {
      out.push({
        kind: 'line',
        layer: e.hidden ? 'A-MILL-HID' : 'A-MILL-DETL',
        a: { x: u0 + e.ax * sx, y: z0 + e.ay * sz },
        b: { x: u0 + e.bx * sx, y: z0 + e.by * sz },
      });
    }
    return out;
  }

  const sub = it.subtype.toLowerCase();
  if (sub === 'booth' || sub === 'banquette' || it.kind === 'sofa' || sub.includes('sofa')) {
    const plinthZ = z0 + Math.min(100, h * 0.12);
    const seatZ = z0 + Math.min(450, h * 0.45);
    out.push(
      { kind: 'line', layer, a: { x: u0, y: plinthZ }, b: { x: u1, y: plinthZ } },
      { kind: 'line', layer, a: { x: u0, y: seatZ }, b: { x: u1, y: seatZ } },
    );
    if (sub === 'booth' || sub === 'banquette') {
      const ribs = Math.max(3, Math.min(18, Math.round(span / 180)));
      for (let i = 1; i < ribs; i++) {
        const rx = u0 + (i * span) / ribs;
        out.push({ kind: 'line', layer, a: { x: rx, y: seatZ }, b: { x: rx, y: z1 - 30 } });
      }
    }
  } else if (sub === 'wardrobe' || sub === 'credenza' || sub === 'cabinet') {
    const plinthZ = z0 + Math.min(90, h * 0.08);
    out.push({ kind: 'line', layer, a: { x: u0, y: plinthZ }, b: { x: u1, y: plinthZ } });
    const doors = Math.max(2, Math.min(8, Math.round(span / 550)));
    for (let i = 1; i < doors; i++) {
      const dx = u0 + (i * span) / doors;
      out.push({ kind: 'line', layer, a: { x: dx, y: plinthZ }, b: { x: dx, y: z1 } });
    }
  } else if (it.kind === 'table' || it.kind === 'desk' || sub.includes('table')) {
    const topZ = Math.max(z0 + 40, z1 - 40);
    out.push(
      { kind: 'line', layer, a: { x: u0, y: topZ }, b: { x: u1, y: topZ } },
      { kind: 'line', layer, a: { x: u0 + Math.min(90, span * 0.12), y: z0 }, b: { x: u0 + Math.min(90, span * 0.12), y: topZ } },
      { kind: 'line', layer, a: { x: u1 - Math.min(90, span * 0.12), y: z0 }, b: { x: u1 - Math.min(90, span * 0.12), y: topZ } },
    );
  } else if (sub === 'reception-counter' || sub === 'island' || sub === 'kitchen-counter' || sub === 'bar-counter') {
    const plinthZ = z0 + 90;
    const topZ = Math.max(plinthZ + 40, z1 - 40);
    out.push(
      { kind: 'line', layer, a: { x: u0, y: plinthZ }, b: { x: u1, y: plinthZ } },
      { kind: 'line', layer, a: { x: u0, y: topZ }, b: { x: u1, y: topZ } },
    );
  } else if (sub === 'slat-screen') {
    const slats = Math.max(4, Math.min(28, Math.round(span / 100)));
    for (let i = 1; i < slats; i++) {
      const sx = u0 + (i * span) / slats;
      out.push({ kind: 'line', layer, a: { x: sx, y: z0 }, b: { x: sx, y: z1 } });
    }
  }
  return out;
}

/** Emits wall cladding flutes, mouldings, LED coves, and wall-mounted decor onto a wall elevation box. */
function emitWallTreatmentElevation(
  w: ParsedWall,
  u0: number,
  u1: number,
  openings: readonly { u0: number; u1: number; z0: number; z1: number }[],
): CadEntity[] {
  const t = w.treatment;
  if (!t) return [];
  const out: CadEntity[] = [];
  const span = u1 - u0;
  if (span < 200) return out;
  const h = w.heightMm;

  const hitsOpening = (u: number, z: number) =>
    openings.some((op) => u > op.u0 + 10 && u < op.u1 - 10 && z > op.z0 + 10 && z < op.z1 - 10);

  if (t.skirting) {
    out.push({ kind: 'line', layer: 'A-WALL-CLAD', a: { x: u0, y: 120 }, b: { x: u1, y: 120 } });
  }
  if (t.chairRail && h > 1300) {
    out.push(
      { kind: 'line', layer: 'A-WALL-CLAD', a: { x: u0, y: 1050 }, b: { x: u1, y: 1050 } },
      { kind: 'line', layer: 'A-WALL-CLAD', a: { x: u0, y: 1105 }, b: { x: u1, y: 1105 } },
    );
  }
  if (t.crown && h > 1600) {
    out.push({ kind: 'line', layer: 'A-WALL-CLAD', a: { x: u0, y: h - 100 }, b: { x: u1, y: h - 100 } });
  }
  if (t.ledCove && h > 1800) {
    out.push({ kind: 'line', layer: 'A-CEIL', a: { x: u0, y: h - 140 }, b: { x: u1, y: h - 140 } });
  }

  const style = t.archStyle ?? t.claddingPreset ?? '';
  if (/flut|slat/i.test(style)) {
    const step = Math.max(90, Math.min(220, span / 26));
    for (let u = u0 + step; u < u1 - 20; u += step) {
      const topZ = h - (t.crown ? 100 : 40);
      const botZ = t.skirting ? 120 : 20;
      if (!hitsOpening(u, (botZ + topZ) * 0.5)) {
        out.push({ kind: 'line', layer: 'A-WALL-CLAD', a: { x: u, y: botZ }, b: { x: u, y: topZ } });
      }
    }
  } else if (/veneer|brass|metal|inlay/i.test(style)) {
    out.push(
      { kind: 'line', layer: 'A-WALL-CLAD', a: { x: u0, y: 950 }, b: { x: u1, y: 950 } },
      { kind: 'line', layer: 'A-WALL-CLAD', a: { x: u0, y: Math.max(1200, h - 380) }, b: { x: u1, y: Math.max(1200, h - 380) } },
    );
    const bays = Math.max(2, Math.min(8, Math.round(span / 900)));
    for (let i = 1; i < bays; i++) {
      const u = u0 + (i * span) / bays;
      if (!hitsOpening(u, h * 0.5)) {
        out.push({ kind: 'line', layer: 'A-WALL-CLAD', a: { x: u, y: 100 }, b: { x: u, y: h - 100 } });
      }
    }
  }

  if (t.decorKind && t.decorKind !== 'none') {
    const midU = (u0 + u1) * 0.5;
    const artW = Math.min(span - 300, Math.min(2200, Math.max(800, span * 0.45)));
    const artH = t.decorKind === 'backlit-mirror' ? 1550 : 1150;
    const cy = Math.min(h - artH * 0.55 - 150, 1520);
    if (artW > 300 && !hitsOpening(midU, cy)) {
      if (t.decorKind === 'triptych-gallery') {
        const pw = (artW - 240) / 3;
        for (const k of [-1, 0, 1]) {
          const cx = midU + k * (pw + 120);
          out.push({ kind: 'polyline', layer: 'A-WALL-DECOR', closed: true, vertices: makeRectVerts(cx, cy, pw, artH) });
        }
      } else if (t.decorKind === 'wall-sconces') {
        const sp = Math.min(span * 0.28, 900);
        for (const sgn of [-1, 1]) {
          out.push({ kind: 'polyline', layer: 'A-WALL-DECOR', closed: true, vertices: makeRectVerts(midU + sgn * sp, 1680, 110, 340) });
        }
      } else {
        out.push(
          { kind: 'polyline', layer: 'A-WALL-DECOR', closed: true, vertices: makeRectVerts(midU, cy, artW, artH) },
          { kind: 'polyline', layer: 'A-WALL-DECOR', closed: true, vertices: makeRectVerts(midU, cy, Math.max(120, artW - 80), Math.max(120, artH - 80)) },
        );
      }
      out.push({
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: midU, y: cy + artH * 0.5 + 120 },
        height: 95,
        text: (t.decorTitle || t.decorKind.toUpperCase()).slice(0, 26),
        hAlign: 'center',
        vAlign: 'middle',
      });
    }
  }
  return out;
}

/**
 * Orthographic 3D -> 2D projection with opening-aware HLR occlusion.
 * Projects walls (including curved arcs, wall treatments, and door/window cutouts),
 * columns, and detailed furniture/joinery at their true `elevationMm`.
 */
function buildElevationView(
  scene: SceneGeometry,
  dir: 'NORTH' | 'SOUTH' | 'EAST' | 'WEST',
): CadEntity[] {
  const out: CadEntity[] = [];
  const proj = (x: number, y: number): { u: number; depth: number } => {
    switch (dir) {
      case 'SOUTH':
        return { u: x, depth: y };
      case 'NORTH':
        return { u: -x, depth: -y };
      case 'EAST':
        return { u: -y, depth: -x };
      case 'WEST':
        return { u: y, depth: x };
    }
  };

  const boxes: ProjectedBox3D[] = [];
  const openingsByWall = new Map<string, { u0: number; u1: number; z0: number; z1: number }[]>();

  for (const w of scene.walls) {
    const pts = Math.abs(w.sagittaMm) > 2
      ? sampleArcPoints(w.ax, w.ay, w.bx, w.by, w.sagittaMm, 10)
      : [{ x: w.ax, y: w.ay }, { x: w.bx, y: w.by }];
    const pr = pts.map((p) => proj(p.x, p.y));
    const u0 = Math.min(...pr.map((p) => p.u));
    const u1 = Math.max(...pr.map((p) => p.u));
    if (u1 - u0 < 60) continue;
    const depth = (pr[0]!.depth + pr[pr.length - 1]!.depth) * 0.5;
    boxes.push({ u0, u1, z0: 0, z1: w.heightMm, depth, kind: 'wall', glass: w.glass, wall: w });

    const wallOps: { u0: number; u1: number; z0: number; z1: number }[] = [];
    for (const d of scene.doors) {
      if (d.wallId && d.wallId !== w.id) continue;
      const ux = Math.cos(d.angleRad) * (d.widthMm / 2);
      const uy = Math.sin(d.angleRad) * (d.widthMm / 2);
      const p1 = proj(d.cx - ux, d.cy - uy);
      const p2 = proj(d.cx + ux, d.cy + uy);
      const ou0 = Math.min(p1.u, p2.u);
      const ou1 = Math.max(p1.u, p2.u);
      if (ou1 > u0 && ou0 < u1 && (!d.wallId ? Math.abs(p1.depth - depth) < 400 : true)) {
        const clamped = { u0: Math.max(u0, ou0), u1: Math.min(u1, ou1), z0: 0, z1: d.heightMm };
        wallOps.push(clamped);
        boxes.push({ ...clamped, depth: depth - 5, kind: 'opening', label: 'DR' });
      }
    }
    for (const win of scene.windows) {
      if (win.wallId && win.wallId !== w.id) continue;
      const ux = Math.cos(win.angleRad) * (win.widthMm / 2);
      const uy = Math.sin(win.angleRad) * (win.widthMm / 2);
      const p1 = proj(win.cx - ux, win.cy - uy);
      const p2 = proj(win.cx + ux, win.cy + uy);
      const ou0 = Math.min(p1.u, p2.u);
      const ou1 = Math.max(p1.u, p2.u);
      if (ou1 > u0 && ou0 < u1 && (!win.wallId ? Math.abs(p1.depth - depth) < 400 : true)) {
        const clamped = { u0: Math.max(u0, ou0), u1: Math.min(u1, ou1), z0: win.sillMm, z1: win.sillMm + win.heightMm };
        wallOps.push(clamped);
        boxes.push({ ...clamped, depth: depth - 5, kind: 'opening', label: 'WN' });
      }
    }
    openingsByWall.set(w.id, wallOps);
  }

  for (const col of scene.columns) {
    const corners = makeRectVerts(col.cx, col.cy, col.wMm, col.dMm, col.angleRad).map((p) => proj(p.x, p.y));
    const u0 = Math.min(...corners.map((c) => c.u));
    const u1 = Math.max(...corners.map((c) => c.u));
    const depth = Math.min(...corners.map((c) => c.depth));
    boxes.push({ u0, u1, z0: 0, z1: col.heightMm, depth, kind: 'col' });
  }

  let ffSeq = 0;
  for (const it of scene.items) {
    const pts = it.outlineMm && it.outlineMm.length >= 3
      ? it.outlineMm
      : makeRectVerts(it.cx, it.cy, it.wMm, it.dMm, it.angleRad);
    const pr = pts.map((p) => proj(p.x, p.y));
    const u0 = Math.min(...pr.map((c) => c.u));
    const u1 = Math.max(...pr.map((c) => c.u));
    const depth = Math.min(...pr.map((c) => c.depth));
    const refTag = it.refSn ? `#${it.refSn}` : `FF-${String((ffSeq += 1)).padStart(2, '0')}`;
    boxes.push({
      u0,
      u1,
      z0: it.elevationMm,
      z1: it.elevationMm + it.hMm,
      depth,
      kind: 'item',
      isJoinery: it.isJoinery,
      item: it,
      label: `${refTag} H${Math.round(it.hMm)}`,
    });
  }

  boxes.sort((a, b) => a.depth - b.depth);
  const opaqueWalls: { u0: number; u1: number; z1: number; openings: { u0: number; u1: number; z0: number; z1: number }[] }[] = [];
  const allU0 = boxes.length ? Math.min(...boxes.map((b) => b.u0)) : 0;
  const allU1 = boxes.length ? Math.max(...boxes.map((b) => b.u1)) : 10000;

  out.push(
    { kind: 'line', layer: 'A-SLAB', a: { x: allU0 - 600, y: 0 }, b: { x: allU1 + 600, y: 0 } },
    { kind: 'line', layer: 'A-SLAB', a: { x: allU0 - 600, y: -200 }, b: { x: allU1 + 600, y: -200 } },
    {
      kind: 'hatch',
      layer: 'A-SECT-PATT',
      pattern: 'ANSI31',
      patternScale: 15,
      loops: [[
        { x: allU0 - 300, y: -200 },
        { x: allU1 + 300, y: -200 },
        { x: allU1 + 300, y: 0 },
        { x: allU0 - 300, y: 0 },
      ]],
    },
    { kind: 'line', layer: 'A-CEIL', a: { x: allU0 - 400, y: scene.maxHeightMm }, b: { x: allU1 + 400, y: scene.maxHeightMm } },
  );

  const placedElevLabels: LabelBox2D[] = [];
  const tryPlaceElevLabel = (cx: number, baseY: number, text: string, height: number, maxTiers = 4): boolean => {
    // Account for PDF minimum font-size clamp (~4.2pt ≈ 150-185 mm at 1:100-1:125)
    const effH = Math.max(height, 155);
    const halfW = text.length * effH * 0.42;
    const halfH = effH * 0.65;
    const tierStep = effH * 1.65;
    for (let tier = 0; tier < maxTiers; tier++) {
      const y = baseY + tier * tierStep;
      const box: LabelBox2D = { x0: cx - halfW, y0: y - halfH, x1: cx + halfW, y1: y + halfH };
      if (!placedElevLabels.some((b) => boxesOverlap(b, box, 55))) {
        placedElevLabels.push(box);
        if (tier > 0) {
          out.push({ kind: 'line', layer: 'A-ANNO-TAGS', a: { x: cx, y: baseY - 60 }, b: { x: cx, y: y - halfH } });
        }
        out.push({
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: cx, y },
          height,
          text,
          hAlign: 'center',
          vAlign: 'middle',
        });
        return true;
      }
    }
    return false;
  };

  for (const b of boxes) {
    const fullyOccluded =
      b.kind === 'item' &&
      opaqueWalls.some((w) => {
        if (!(w.u0 <= b.u0 + 40 && w.u1 >= b.u1 - 40 && w.z1 >= b.z1)) return false;
        const midU = (b.u0 + b.u1) * 0.5;
        const midZ = (b.z0 + b.z1) * 0.5;
        const seenThroughAperture = w.openings.some((op) => midU >= op.u0 && midU <= op.u1 && midZ >= op.z0 && midZ <= op.z1);
        return !seenThroughAperture;
      });
    const layer =
      b.kind === 'opening'
        ? (b.label === 'DR' ? 'A-DOOR' : 'A-WIND')
        : fullyOccluded
          ? 'A-ELEV-HID'
          : b.kind === 'item'
            ? (b.isJoinery ? 'A-MILL' : 'A-FURN')
            : b.glass
              ? 'A-WALL-GLAZ'
              : 'A-ELEV-VIS';

    const rect: Point2D[] = [
      { x: b.u0, y: b.z0 },
      { x: b.u1, y: b.z0 },
      { x: b.u1, y: b.z1 },
      { x: b.u0, y: b.z1 },
    ];
    out.push({ kind: 'polyline', layer, closed: true, vertices: rect });

    if (b.kind === 'wall' && b.wall) {
      out.push(...emitWallTreatmentElevation(b.wall, b.u0, b.u1, openingsByWall.get(b.wall.id) ?? []));
      if (!b.glass) {
        opaqueWalls.push({ u0: b.u0, u1: b.u1, z1: b.z1, openings: openingsByWall.get(b.wall.id) ?? [] });
      }
    }
    if (b.kind === 'opening') {
      tryPlaceElevLabel((b.u0 + b.u1) / 2, b.z1 + 170, `${b.label}-${Math.round(b.u1 - b.u0)}`, 110, 4);
    }
    if (b.kind === 'item' && b.item) {
      out.push(...emitItemElevationDetails(b.item, b.u0, b.u1, b.z0, b.z1, fullyOccluded));
      if (!fullyOccluded && b.label && b.u1 - b.u0 >= 550) {
        tryPlaceElevLabel((b.u0 + b.u1) * 0.5, b.z1 + 125, b.label, 78, 3);
      }
    }
    if (b.kind === 'opening' && b.label === 'WN') {
      const midU = (b.u0 + b.u1) * 0.5;
      out.push(
        { kind: 'line', layer: 'A-WIND', a: { x: midU, y: b.z0 }, b: { x: midU, y: b.z1 } },
        { kind: 'line', layer: 'A-WIND', a: { x: b.u0 + 45, y: b.z0 + 45 }, b: { x: b.u1 - 45, y: b.z0 + 45 } },
      );
    }
  }

  // Architectural datum lines & triangular level markers (FFL, Door Head +2.100, CLG)
  out.push(
    ...emitDatumMarker(allU0 - 380, 0, 'FFL +0.000', true),
    ...emitDatumMarker(allU0 - 380, Math.min(2100, scene.maxHeightMm - 350), 'HEAD +2.100', true),
    ...emitDatumMarker(allU0 - 380, scene.maxHeightMm, `CLG +${(scene.maxHeightMm / 1000).toFixed(3)}`, true),
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: allU1 + 350, y: 0 },
      p2: { x: allU1 + 350, y: scene.maxHeightMm },
      dimLinePoint: { x: allU1 + 800, y: scene.maxHeightMm * 0.5 },
      textOverride: `${Math.round(scene.maxHeightMm)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: allU0, y: -380 },
      p2: { x: allU1, y: -380 },
      dimLinePoint: { x: (allU0 + allU1) * 0.5, y: -620 },
      textOverride: `${Math.round(allU1 - allU0)}`,
    },
    {
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: allU0, y: -980 },
      height: 180,
      text: `${dir} ELEVATION`,
    },
  );
  return out;
}

/**
 * Unrolls individual feature/treated elevation walls (`IE-101..IE-10n`) showing
 * host openings, cladding flutes/inlays, mouldings, LED coves, mounted Sculta
 * wall addons (HLR front projection + part balloons), and full datum dimensions.
 */
function buildInteriorWallElevations(scene: SceneGeometry): { title: string; entities: CadEntity[] }[] {
  const wallAddonsByWall = new Map<string, ParsedItem[]>();
  for (const it of scene.items) {
    if (it.wallId) {
      const list = wallAddonsByWall.get(it.wallId) ?? [];
      list.push(it);
      wallAddonsByWall.set(it.wallId, list);
    }
  }

  const featureWalls = scene.walls.filter((w) => {
    if (wallAddonsByWall.has(w.id)) return true;
    const t = w.treatment;
    if (!t) return false;
    return Boolean(
      t.claddingPreset ||
      t.decorKind ||
      t.ledCove ||
      t.crown ||
      t.chairRail ||
      (t.archRole && t.archRole !== 'gypsum-partition' && t.archStyle !== 'painted-plaster'),
    );
  });

  if (!featureWalls.length) return [];

  const views: { title: string; entities: CadEntity[] }[] = [];
  for (const w of featureWalls) {
    const out: CadEntity[] = [];
    const wallLen = Math.hypot(w.bx - w.ax, w.by - w.ay);
    if (wallLen < 300) continue;
    const ux = (w.bx - w.ax) / wallLen;
    const uy = (w.by - w.ay) / wallLen;
    const h = w.heightMm;

    // Ground datum + wall outline
    out.push(
      { kind: 'line', layer: 'A-SLAB', a: { x: -300, y: 0 }, b: { x: wallLen + 300, y: 0 } },
      { kind: 'line', layer: 'A-SLAB', a: { x: -300, y: -160 }, b: { x: wallLen + 300, y: -160 } },
      {
        kind: 'polyline',
        layer: w.glass ? 'A-WALL-GLAZ' : 'A-ELEV-VIS',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: wallLen, y: 0 },
          { x: wallLen, y: h },
          { x: 0, y: h },
        ],
      },
    );

    const ops: { u0: number; u1: number; z0: number; z1: number }[] = [];
    for (const d of scene.doors) {
      if (d.wallId !== w.id) continue;
      const uMid = (d.cx - w.ax) * ux + (d.cy - w.ay) * uy;
      const u0 = Math.max(0, uMid - d.widthMm / 2);
      const u1 = Math.min(wallLen, uMid + d.widthMm / 2);
      ops.push({ u0, u1, z0: 0, z1: d.heightMm });
      out.push(
        { kind: 'polyline', layer: 'A-DOOR', closed: true, vertices: [{ x: u0, y: 0 }, { x: u1, y: 0 }, { x: u1, y: d.heightMm }, { x: u0, y: d.heightMm }] },
        { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: (u0 + u1) / 2, y: d.heightMm + 140 }, height: 105, text: `DR-${Math.round(d.widthMm)}`, hAlign: 'center', vAlign: 'middle' },
      );
    }
    for (const win of scene.windows) {
      if (win.wallId !== w.id) continue;
      const uMid = (win.cx - w.ax) * ux + (win.cy - w.ay) * uy;
      const u0 = Math.max(0, uMid - win.widthMm / 2);
      const u1 = Math.min(wallLen, uMid + win.widthMm / 2);
      ops.push({ u0, u1, z0: win.sillMm, z1: win.sillMm + win.heightMm });
      out.push(
        { kind: 'polyline', layer: 'A-WIND', closed: true, vertices: [{ x: u0, y: win.sillMm }, { x: u1, y: win.sillMm }, { x: u1, y: win.sillMm + win.heightMm }, { x: u0, y: win.sillMm + win.heightMm }] },
        { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: (u0 + u1) / 2, y: win.sillMm + win.heightMm + 140 }, height: 105, text: `WN-${Math.round(win.widthMm)}`, hAlign: 'center', vAlign: 'middle' },
      );
    }

    // Wall treatments & mouldings
    out.push(...emitWallTreatmentElevation(w, 0, wallLen, ops));

    // Mounted Sculta wall addons & decorative elements bound to this wall
    for (const addon of wallAddonsByWall.get(w.id) ?? []) {
      const uMid = addon.wallT !== undefined ? addon.wallT * wallLen : (addon.cx - w.ax) * ux + (addon.cy - w.ay) * uy;
      const aW = Math.min(wallLen, addon.scultaAssembly?.manifest?.overallMm?.[0] ?? addon.wMm);
      const aH = addon.scultaAssembly?.manifest?.overallMm?.[2] ?? addon.hMm;
      const au0 = Math.max(0, uMid - aW / 2);
      const au1 = Math.min(wallLen, au0 + aW);
      const az0 = addon.elevationMm;
      const az1 = az0 + aH;
      out.push(
        {
          kind: 'polyline',
          layer: 'A-MILL',
          closed: true,
          vertices: [
            { x: au0, y: az0 },
            { x: au1, y: az0 },
            { x: au1, y: az1 },
            { x: au0, y: az1 },
          ],
        },
        ...emitItemElevationDetails(addon, au0, au1, az0, az1, false),
        {
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: (au0 + au1) / 2, y: az1 + 140 },
          height: 100,
          text: `${addon.refSn ? `[#${addon.refSn}] ` : ''}${addon.label.slice(0, 32)} (${Math.round(aW)}x${Math.round(aH)})`,
          hAlign: 'center',
          vAlign: 'middle',
        },
      );
      // Part balloon tags (P01..P10) directly on IE-10x elevation with collision spacing
      const pv =
        (addon.scultaAssembly?.photoWall
          ? buildPhotoWallProjectedViews(
              addon.scultaAssembly.photoWall,
              addon.scultaAssembly.hostWallContext,
              addon.scultaAssembly.manifest,
              addon.scultaAssembly.params,
            )
          : undefined) ??
        addon.scultaAssembly?.manifest?.projectedViews ??
        (addon.structureAddon ? buildStructureAddonProjectedViews(addon.structureAddon, addon.scultaAssembly?.manifest) : undefined);
      const [ow, od, oh] = addon.scultaAssembly?.manifest?.overallMm ?? [aW, addon.dMm, aH];
      if (pv?.anchors?.length) {
        const sx = ow > 1 ? (au1 - au0) / ow : 1;
        const sz = oh > 1 ? (az1 - az0) / oh : 1;
        const placedBalloons: Point2D[] = [];
        for (const anc of pv.anchors.slice(0, addon.scultaAssembly?.photoWall ? 6 : 10)) {
          if (!anc.front) continue;
          const px = au0 + anc.front.x * sx;
          let py = az0 + anc.front.y * sz;
          if (px < au0 - 20 || px > au1 + 20 || py < az0 - 20 || py > az1 + 20) continue;
          let tries = 0;
          while (tries < 4 && placedBalloons.some((p) => Math.hypot(p.x - px, p.y - py) < 160)) {
            py = Math.min(az1 - 80, py + 170);
            tries++;
          }
          placedBalloons.push({ x: px, y: py });
          out.push(
            { kind: 'circle', layer: 'A-MILL-PART', center: { x: px, y: py }, radius: 70 },
            { kind: 'text', layer: 'A-MILL-PART', position: { x: px, y: py }, height: 55, text: anc.partTag, hAlign: 'center', vAlign: 'middle' },
          );
        }
      }
      if (addon.structureAddon) {
        const specLines = buildStructureAddonSpecLines(addon.structureAddon, addon.scultaAssembly?.manifest);
        const warningLine = specLines.find((l) => l.startsWith('WARNING:'));
        if (specLines[1]) {
          out.push({
            kind: 'text',
            layer: 'A-ANNO-TAGS',
            position: { x: (au0 + au1) / 2, y: az1 + 290 },
            height: 78,
            text: specLines[1],
            hAlign: 'center',
            vAlign: 'middle',
          });
        }
        if (warningLine) {
          out.push({
            kind: 'text',
            layer: 'A-ANNO-TAGS',
            position: { x: (au0 + au1) / 2, y: az1 + 430 },
            height: 82,
            text: warningLine,
            hAlign: 'center',
            vAlign: 'middle',
          });
        }
      }

      // Horizontal + vertical dimensions for mounted addon
      if (az0 > 50) {
        out.push({
          kind: 'dimLinear',
          layer: 'A-ANNO-DIMS',
          p1: { x: au0, y: 0 },
          p2: { x: au0, y: az0 },
          dimLinePoint: { x: au0 - 260, y: az0 * 0.5 },
          textOverride: `${Math.round(az0)}`,
        });
      }

      // Companion vertical relief depth section strip right beside the elevation wall
      if (pv && (pv.side.length > 0 || (pv.sectionLoops?.length ?? 0) > 0)) {
        const secWallX = wallLen + 920;
        const wallT = Math.max(100, w.thicknessMm);
        const reliefD = Math.max(20, od);
        // Host wall cut poché
        out.push(
          {
            kind: 'polyline',
            layer: 'A-SECT-CUT',
            closed: true,
            vertices: [
              { x: secWallX, y: 0 },
              { x: secWallX + wallT, y: 0 },
              { x: secWallX + wallT, y: h },
              { x: secWallX, y: h },
            ],
          },
          {
            kind: 'hatch',
            layer: 'A-SECT-PATT',
            pattern: 'ANSI31',
            patternAngleDeg: 45,
            loops: [[
              { x: secWallX, y: 0 },
              { x: secWallX + wallT, y: 0 },
              { x: secWallX + wallT, y: h },
              { x: secWallX, y: h },
            ]],
          },
        );
        // Project Sculta side/section profile attached to front face of host wall
        const profX0 = secWallX + wallT;
        for (const e of pv.side.slice(0, 600)) {
          out.push({
            kind: 'line',
            layer: e.hidden ? 'A-MILL-HID' : 'A-MILL-CUT',
            a: { x: profX0 + (reliefD - e.ax), y: az0 + e.ay },
            b: { x: profX0 + (reliefD - e.bx), y: az0 + e.by },
          });
        }
        for (const loop of (pv.sectionLoops ?? []).slice(0, 40)) {
          if (loop.points.length < 3) continue;
          const verts = loop.points.map((pt) => ({ x: profX0 + (reliefD - pt.x), y: az0 + pt.y }));
          out.push({ kind: 'polyline', layer: 'A-MILL-CUT', closed: true, vertices: verts });
        }
        out.push(
          {
            kind: 'dimLinear',
            layer: 'A-ANNO-DIMS',
            p1: { x: profX0, y: az1 },
            p2: { x: profX0 + reliefD, y: az1 },
            dimLinePoint: { x: profX0 + reliefD * 0.5, y: az1 + 260 },
            textOverride: `${Math.round(reliefD)} PROJ.`,
          },
          {
            kind: 'text',
            layer: 'A-ANNO-TAGS',
            position: { x: secWallX + (wallT + reliefD) * 0.5, y: -260 },
            height: 95,
            text: 'RELIEF PROFILE SEC.',
            hAlign: 'center',
            vAlign: 'middle',
          },
        );
      }
    }

    // Overall wall length & height dimensions + title
    const finishDesc = [
      w.treatment?.claddingPreset,
      w.treatment?.archStyle,
      w.treatment?.decorKind,
      w.treatment?.ledCove ? 'LED COVE' : undefined,
      ...(wallAddonsByWall.get(w.id) ?? []).map((a) => a.label),
    ]
      .filter(Boolean)
      .join(' | ');
    out.push(
      {
        kind: 'dimLinear',
        layer: 'A-ANNO-DIMS',
        p1: { x: 0, y: h },
        p2: { x: wallLen, y: h },
        dimLinePoint: { x: wallLen * 0.5, y: h + 420 },
        textOverride: `${Math.round(wallLen)}`,
      },
      {
        kind: 'dimLinear',
        layer: 'A-ANNO-DIMS',
        p1: { x: wallLen, y: 0 },
        p2: { x: wallLen, y: h },
        dimLinePoint: { x: wallLen + 420, y: h * 0.5 },
        textOverride: `${Math.round(h)}`,
      },
      {
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: 0, y: -480 },
        height: 150,
        text: `INTERIOR WALL ELEVATION — ${w.id.toUpperCase()}${finishDesc ? ` (${finishDesc.slice(0, 48)})` : ''}`,
      },
    );
    views.push({ title: w.id, entities: out });
  }
  return views;
}

/**
 * Slices an orthogonal cross-section across `cutVal` along `axis`:
 * - `'X'` slices horizontally at Y = cutVal looking +Y (North) -> Section A-A
 * - `'Y'` slices vertically at X = cutVal looking +X (East) -> Section B-B
 */
function buildCrossSectionView(scene: SceneGeometry, axis: 'X' | 'Y'): CadEntity[] {
  const out: CadEntity[] = [];
  const { minX, minY, maxX, maxY } = scene.bounds;
  const cutCoord = axis === 'X' ? (minY + maxY) * 0.5 : (minX + maxX) * 0.5;
  const uMin = axis === 'X' ? minX : minY;
  const uMax = axis === 'X' ? maxX : maxY;

  out.push(
    {
      kind: 'polyline',
      layer: 'A-SECT-CUT',
      closed: true,
      vertices: [
        { x: uMin - 400, y: -220 },
        { x: uMax + 400, y: -220 },
        { x: uMax + 400, y: 0 },
        { x: uMin - 400, y: 0 },
      ],
    },
    {
      kind: 'hatch',
      layer: 'A-SECT-PATT',
      pattern: 'ANSI31',
      patternScale: 14,
      loops: [[
        { x: uMin - 400, y: -220 },
        { x: uMax + 400, y: -220 },
        { x: uMax + 400, y: 0 },
        { x: uMin - 400, y: 0 },
      ]],
    },
  );

  for (const w of scene.walls) {
    const aOrtho = axis === 'X' ? w.ay : w.ax;
    const bOrtho = axis === 'X' ? w.by : w.bx;
    const aPara = axis === 'X' ? w.ax : w.ay;
    const bPara = axis === 'X' ? w.bx : w.by;

    const minO = Math.min(aOrtho, bOrtho) - w.thicknessMm * 0.5;
    const maxO = Math.max(aOrtho, bOrtho) + w.thicknessMm * 0.5;
    if (cutCoord >= minO && cutCoord <= maxO) {
      let u0 = Math.min(aPara, bPara);
      let u1 = Math.max(aPara, bPara);
      if (u1 - u0 < w.thicknessMm * 1.2) {
        const midU = (u0 + u1) * 0.5;
        u0 = midU - w.thicknessMm * 0.5;
        u1 = midU + w.thicknessMm * 0.5;
      }
      const cutPoly = [
        { x: u0, y: 0 },
        { x: u1, y: 0 },
        { x: u1, y: w.heightMm },
        { x: u0, y: w.heightMm },
      ];
      out.push(
        { kind: 'polyline', layer: 'A-SECT-CUT', closed: true, vertices: cutPoly },
        { kind: 'hatch', layer: 'A-SECT-PATT', pattern: w.glass ? 'ANSI37' : 'ANSI31', patternScale: 10, loops: [cutPoly] },
      );
    } else if ((aOrtho + bOrtho) * 0.5 > cutCoord) {
      const u0 = Math.min(aPara, bPara);
      const u1 = Math.max(aPara, bPara);
      if (u1 - u0 > 50) {
        out.push({
          kind: 'polyline',
          layer: w.glass ? 'A-WALL-GLAZ' : 'A-ELEV-VIS',
          closed: true,
          vertices: [
            { x: u0, y: 0 },
            { x: u1, y: 0 },
            { x: u1, y: w.heightMm },
            { x: u0, y: w.heightMm },
          ],
        });
      }
    }
  }

  // Background doors & windows beyond cut plane
  for (const d of scene.doors) {
    const ortho = axis === 'X' ? d.cy : d.cx;
    if (ortho <= cutCoord - 100) continue;
    const ux = Math.cos(d.angleRad) * (d.widthMm / 2);
    const uy = Math.sin(d.angleRad) * (d.widthMm / 2);
    const uA = axis === 'X' ? d.cx - ux : d.cy - uy;
    const uB = axis === 'X' ? d.cx + ux : d.cy + uy;
    const u0 = Math.min(uA, uB);
    const u1 = Math.max(uA, uB);
    if (u1 - u0 < 60) continue;
    out.push({
      kind: 'polyline',
      layer: 'A-DOOR',
      closed: true,
      vertices: [{ x: u0, y: 0 }, { x: u1, y: 0 }, { x: u1, y: d.heightMm }, { x: u0, y: d.heightMm }],
    });
  }
  for (const win of scene.windows) {
    const ortho = axis === 'X' ? win.cy : win.cx;
    if (ortho <= cutCoord - 100) continue;
    const ux = Math.cos(win.angleRad) * (win.widthMm / 2);
    const uy = Math.sin(win.angleRad) * (win.widthMm / 2);
    const uA = axis === 'X' ? win.cx - ux : win.cy - uy;
    const uB = axis === 'X' ? win.cx + ux : win.cy + uy;
    const u0 = Math.min(uA, uB);
    const u1 = Math.max(uA, uB);
    if (u1 - u0 < 60) continue;
    out.push({
      kind: 'polyline',
      layer: 'A-WIND',
      closed: true,
      vertices: [
        { x: u0, y: win.sillMm },
        { x: u1, y: win.sillMm },
        { x: u1, y: win.sillMm + win.heightMm },
        { x: u0, y: win.sillMm + win.heightMm },
      ],
    });
  }

  // Suspended ceiling canopies / dropped ceilings in section
  for (const c of scene.ceilings) {
    const ortho = axis === 'X' ? c.cy : c.cx;
    const span = axis === 'X' ? c.wMm : c.dMm;
    const uC = axis === 'X' ? c.cx : c.cy;
    const drop = c.dropMm ?? 240;
    if (ortho >= cutCoord - span * 0.5) {
      out.push({
        kind: 'polyline',
        layer: 'A-CEIL',
        closed: true,
        vertices: [
          { x: uC - span * 0.5, y: c.heightMm - drop },
          { x: uC + span * 0.5, y: c.heightMm - drop },
          { x: uC + span * 0.5, y: c.heightMm },
          { x: uC - span * 0.5, y: c.heightMm },
        ],
      });
    }
  }

  // Furniture & joinery projected accurately with real rotated outline bounds + details
  for (const it of scene.items) {
    const pts = it.outlineMm && it.outlineMm.length >= 3
      ? it.outlineMm
      : makeRectVerts(it.cx, it.cy, it.wMm, it.dMm, it.angleRad);
    const maxOrtho = Math.max(...pts.map((p) => (axis === 'X' ? p.y : p.x)));
    if (maxOrtho < cutCoord - 800) continue;
    const us = pts.map((p) => (axis === 'X' ? p.x : p.y));
    const u0 = Math.min(...us);
    const u1 = Math.max(...us);
    const layer = it.isJoinery ? 'A-MILL' : 'A-FURN';
    out.push(
      {
        kind: 'polyline',
        layer,
        closed: true,
        vertices: [
          { x: u0, y: it.elevationMm },
          { x: u1, y: it.elevationMm },
          { x: u1, y: it.elevationMm + it.hMm },
          { x: u0, y: it.elevationMm + it.hMm },
        ],
      },
      ...emitItemElevationDetails(it, u0, u1, it.elevationMm, it.elevationMm + it.hMm, false),
    );
  }

  const capLoop: Point2D[] = [
    { x: uMin - 400, y: scene.maxHeightMm },
    { x: uMax + 400, y: scene.maxHeightMm },
    { x: uMax + 400, y: scene.maxHeightMm + 160 },
    { x: uMin - 400, y: scene.maxHeightMm + 160 },
  ];
  out.push(
    { kind: 'polyline', layer: 'A-SECT-CUT', closed: true, vertices: capLoop },
    { kind: 'hatch', layer: 'A-SECT-PATT', pattern: 'ANSI31', patternScale: 10, loops: [capLoop] },
    ...emitDatumMarker(uMin - 520, 0, 'FFL +0.000', true),
    ...emitDatumMarker(uMin - 520, scene.maxHeightMm, `CLG +${(scene.maxHeightMm / 1000).toFixed(3)}`, true),
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: uMax + 350, y: 0 },
      p2: { x: uMax + 350, y: scene.maxHeightMm },
      dimLinePoint: { x: uMax + 800, y: scene.maxHeightMm * 0.5 },
      textOverride: `${Math.round(scene.maxHeightMm)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: uMin, y: -380 },
      p2: { x: uMax, y: -380 },
      dimLinePoint: { x: (uMin + uMax) * 0.5, y: -620 },
      textOverride: `${Math.round(uMax - uMin)}`,
    },
    {
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: uMin, y: -960 },
      height: 180,
      text: axis === 'X' ? 'SECTION A-A (LONGITUDINAL)' : 'SECTION B-B (TRANSVERSE)',
    },
  );
  return out;
}

function formatEdgeCode(eb: FabricationEdgeBanding): string {
  const flags: string[] = [];
  if (eb.L1) flags.push('L1');
  if (eb.L2) flags.push('L2');
  if (eb.W1) flags.push('W1');
  if (eb.W2) flags.push('W2');
  return flags.length ? flags.join(',') : '-';
}

interface JoinerySheetEntry {
  item: ParsedItem;
  manifest: FabricationAssemblyManifest;
  previewPngDataUrl?: string;
}

/**
 * Builds paginated Joinery & Custom Fabrication sheets (`J-101..J-10n`) — no 4-item cap!
 * Each assembly renders:
 *   1) Plan View (Tier-1 HLR or exact footprint + subParts)
 *   2) Front Elevation (Tier-1 HLR or tiered joinery lines)
 *   3) Side Cross-Section A-A (true board section slices + ANSI31/ANSI37 poché + D/H dims)
 *   4) Balloon part tags (`P01..Pn`) keyed 1:1 to the embedded Cutting List schedule!
 */
function buildJoinerySheets(
  items: readonly ParsedItem[],
  workshopStandards?: Partial<WorkshopStandards>,
  expectedBoqLedLmByNode?: ReadonlyMap<string, number>,
): {
  entries: JoinerySheetEntry[];
  pages: { title: string; entities: CadEntity[]; meta?: CadSheetSpec['sheetMeta'] }[];
  cuttingList?: ReturnType<typeof buildProjectCuttingList>;
} {
  // Preserve paused geometry in the plan, but never release it as a production cut.
  const joinery = items.filter((it) => !it.provisionalBooth && (it.isJoinery || it.scultaAssembly));
  if (!joinery.length) return { entries: [], pages: [] };

  interface GroupedJoinery {
    item: ParsedItem;
    count: number;
    designRevision?: string;
    nodeIds: string[];
    ambiguous?: boolean;
  }
  // Legacy placements may share an assembly ID even after one copy was edited.
  // Compare fabrication inputs before reusing a drawing. A newly stamped copy
  // can inherit its original's sheet only when the geometry is unambiguous.
  const keys = new Map<ParsedItem, string>();
  const revisions = new Map<string, Set<string>>();
  for (const item of joinery) {
    const sc = item.scultaAssembly;
    if (!sc?.manifest) continue;
    const m = sc.manifest;
    const key = JSON.stringify([
      sc.engineVersion, sc.sourceScript?.trim(), Object.entries(sc.params ?? {}).sort(),
      sc.curvedWallRadiusMm, sc.basReliefSpec, item.structureAddon?.design,
      m.category, m.overallMm, m.parts, m.instances, m.clashCount, m.warnings, m.verified, m.unsupportedParts,
    ]);
    keys.set(item, key);
    const rev = sc.geometryRevision || m.designRevision;
    if (rev) {
      const candidates = revisions.get(key) ?? new Set<string>();
      candidates.add(rev);
      revisions.set(key, candidates);
    }
  }
  const seen = new Map<string, GroupedJoinery>();
  const byAssembly = new Map<string, GroupedJoinery>();
  for (const j of joinery) {
    const sc = j.scultaAssembly;
    const signature = keys.get(j);
    const candidates = signature ? revisions.get(signature) : undefined;
    const designRev = sc?.geometryRevision || sc?.manifest?.designRevision ||
      (candidates?.size === 1 ? candidates.values().next().value : undefined);
    const asmId = sc?.manifest?.assemblyId || j.id;
    const key = signature
      ? `sculta:${designRev ?? asmId}:${signature}`
      : JSON.stringify([j.label, j.wMm, j.dMm, j.hMm, j.structureAddon?.design]);
    let grp = seen.get(key);
    if (!grp) {
      grp = { item: j, count: 0, designRevision: designRev, nodeIds: [] };
      seen.set(key, grp);
    }
    grp.count++;
    grp.nodeIds.push(j.id);
    const previous = byAssembly.get(asmId);
    if (previous && previous !== grp) previous.ambiguous = grp.ambiguous = true;
    byAssembly.set(asmId, grp);
  }
  const uniqueGroups = [...seen.values()];

  // Aggregate expected BOQ LED totals across all placements that share one design key
  const aggregatedExpectedBoqLed = expectedBoqLedLmByNode ? new Map<string, number>() : undefined;

  const rawEntries: JoinerySheetEntry[] = uniqueGroups
    .map((grp) => {
      const it = grp.item;
      const repAsmId = grp.ambiguous ? it.id : it.scultaAssembly?.manifest?.assemblyId || it.id;
      if (aggregatedExpectedBoqLed && expectedBoqLedLmByNode) {
        let sumLed = 0;
        let found = false;
        for (const id of grp.nodeIds) {
          const val = expectedBoqLedLmByNode.get(id);
          if (val !== undefined) {
            sumLed += val;
            found = true;
          }
        }
        if (found) aggregatedExpectedBoqLed.set(repAsmId, sumLed);
      }

      if (it.scultaAssembly?.manifest) {
        const rawViews = it.scultaAssembly.manifest.projectedViews;
        const hasViews = Boolean(rawViews && (rawViews.plan.length > 0 || rawViews.front.length > 0));
        const photoSilhouette =
          it.scultaAssembly.photoWall
            ? buildPhotoWallProjectedViews(
                it.scultaAssembly.photoWall,
                it.scultaAssembly.hostWallContext,
                it.scultaAssembly.manifest,
                it.scultaAssembly.params,
              )
            : undefined;
        const resolvedViews = hasViews
          ? rawViews
          : photoSilhouette
            ? photoSilhouette
            : it.structureAddon
              ? buildStructureAddonProjectedViews(it.structureAddon, it.scultaAssembly.manifest)
              : buildProjectedViewsFromParts(it.scultaAssembly.manifest.parts);
        const saved = it.scultaAssembly.manifest;
        const existingWarnings = [...(saved.warnings ?? [])];
        let verified = saved.verified;
        if ((saved.category === 'booth' || it.kind === 'booth' || it.subtype === 'free-sculta-booth') &&
            !saved.instances?.length && saved.parts.some((p) => p.qty > 1)) {
          existingWarnings.push('Grouped booth parts lack individual positions. Recompile to verify support for every piece.');
          verified = false;
        }
        if (grp.ambiguous) {
          existingWarnings.push('Conflicting designs share a saved assembly ID. Review each placement before fabrication.');
          verified = false;
        }
        if (it.structureAddon?.design.kind === 'canopy') {
          const metrics = resolveStructureMetrics(it.structureAddon);
          if (metrics.kind === 'canopy' && metrics.upright < 2100) {
            const msg = `Canopy clear headroom ${Math.round(metrics.upright)} mm is below 2100 mm minimum`;
            if (!existingWarnings.includes(msg)) existingWarnings.push(msg);
            verified = false;
          }
        }
        const m: FabricationAssemblyManifest = {
          ...it.scultaAssembly.manifest,
          assemblyId: repAsmId,
          nodeId: it.id,
          placementCount: grp.count,
          ...(grp.designRevision ? { designRevision: grp.designRevision } : {}),
          verified,
          warnings: existingWarnings,
          ...(it.refSn ? { boqRef: it.refSn } : {}),
          projectedViews: resolvedViews,
        };
        return { item: it, manifest: m, previewPngDataUrl: it.scultaAssembly.previewPngDataUrl };
      }
      if (it.structureAddon) {
        const m = extractSchematicManifestFromItem(it);
        m.placementCount = grp.count;
        m.projectedViews = buildStructureAddonProjectedViews(it.structureAddon, m);
        if (it.structureAddon.design.kind === 'canopy') {
          const metrics = resolveStructureMetrics(it.structureAddon);
          if (metrics.kind === 'canopy' && metrics.upright < 2100) {
            m.warnings = [
              ...(m.warnings ?? []),
              `Canopy clear headroom ${Math.round(metrics.upright)} mm is below 2100 mm minimum`,
            ];
            m.verified = false;
          }
        }
        return { item: it, manifest: m };
      }
      const m = extractSchematicManifestFromItem(it);
      m.placementCount = grp.count;
      return {
        item: it,
        manifest: m,
      };
    })
    // Prioritize engineered Tier-1 Sculta / B-Rep assemblies on J-101..J-10n ahead of schematic items
    .sort((a, b) => {
      const aTier = a.manifest.sourceEngine !== 'schematic' ? 0 : 1;
      const bTier = b.manifest.sourceEngine !== 'schematic' ? 0 : 1;
      return aTier - bTier;
    });

  // Run the full cutting-list, stock-nesting, and BOQ parity review BEFORE laying
  // out J-10x pages so every sheet banner & title block reflects honest verification.
  const cuttingList = rawEntries.length > 0
    ? buildProjectCuttingList(
        rawEntries.map((e) => e.manifest),
        workshopStandards,
        aggregatedExpectedBoqLed ? { expectedBoqLedLmByAssembly: aggregatedExpectedBoqLed } : undefined,
      )
    : undefined;
  const reviewedById = new Map(cuttingList?.assemblies.map((a) => [a.assemblyId, a]) ?? []);
  const entries: JoinerySheetEntry[] = rawEntries.map((e) => ({
    ...e,
    manifest: reviewedById.get(e.manifest.assemblyId) ?? e.manifest,
  }));

  // Paginate cleanly: 1 complex Sculta assembly per sheet, or up to 2 schematic assemblies per sheet.
  const pageGroups: JoinerySheetEntry[][] = [];
  let pendingSchematic: JoinerySheetEntry[] = [];
  for (const ent of entries) {
    if (ent.manifest.sourceEngine !== 'schematic') {
      if (pendingSchematic.length) {
        pageGroups.push(pendingSchematic);
        pendingSchematic = [];
      }
      pageGroups.push([ent]);
    } else {
      pendingSchematic.push(ent);
      if (pendingSchematic.length === 2) {
        pageGroups.push(pendingSchematic);
        pendingSchematic = [];
      }
    }
  }
  if (pendingSchematic.length) pageGroups.push(pendingSchematic);

  const pages = pageGroups.map((group) => {
    const out: CadEntity[] = [];
    let cursorX = 0;

    for (const { item: j, manifest } of group) {
      const w = Math.max(300, manifest.overallMm[0] || j.wMm);
      const d = Math.max(120, manifest.overallMm[1] || j.dMm);
      const h = Math.max(300, manifest.overallMm[2] || j.hMm);
      const pv: AssemblyProjectedViews | undefined = manifest.projectedViews;

      // Measure true projected plan/side envelopes so curved walls (bowed sagitta) never collide with dims
      let planMinY = 0;
      let planMaxY = d;
      let planMaxX = w;
      if (pv?.plan?.length) {
        let pMinY = Infinity;
        let pMaxY = -Infinity;
        let pMaxX = -Infinity;
        for (const e of pv.plan) {
          if (e.ay < pMinY) pMinY = e.ay;
          if (e.by < pMinY) pMinY = e.by;
          if (e.ay > pMaxY) pMaxY = e.ay;
          if (e.by > pMaxY) pMaxY = e.by;
          if (e.ax > pMaxX) pMaxX = e.ax;
          if (e.bx > pMaxX) pMaxX = e.bx;
        }
        if (Number.isFinite(pMinY)) planMinY = Math.min(0, pMinY);
        if (Number.isFinite(pMaxY)) planMaxY = Math.max(d, pMaxY);
        if (Number.isFinite(pMaxX)) planMaxX = Math.max(w, pMaxX);
      }
      const planShiftY = planMinY < 0 ? -planMinY : 0;
      const planSpanY = planMaxY + planShiftY;

      let sideSpanD = d;
      if (pv?.side?.length) {
        let sMaxX = -Infinity;
        for (const e of pv.side) {
          if (e.ax > sMaxX) sMaxX = e.ax;
          if (e.bx > sMaxX) sMaxX = e.bx;
        }
        if (Number.isFinite(sMaxX)) sideSpanD = Math.max(d, sMaxX);
      }

      // 1) Top Plan View
      if (pv?.plan?.length) {
        for (const e of pv.plan) {
          out.push({
            kind: 'line',
            layer: e.hidden ? 'A-MILL-HID' : 'A-MILL',
            a: { x: cursorX + e.ax, y: e.ay + planShiftY },
            b: { x: cursorX + e.bx, y: e.by + planShiftY },
          });
        }
      } else {
        out.push({ kind: 'polyline', layer: 'A-MILL', closed: true, vertices: makeRectVerts(cursorX + w / 2, d / 2, w, d) });
      }
      const planDepthLabel = planSpanY > d + 25 ? `${Math.round(planSpanY)}` : `${Math.round(d)}`;
      out.push(
        { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: cursorX, y: -220 }, height: 95, text: 'PLAN VIEW' },
        { kind: 'dimLinear', layer: 'A-ANNO-DIMS', p1: { x: cursorX, y: planSpanY }, p2: { x: cursorX + planMaxX, y: planSpanY }, dimLinePoint: { x: cursorX + planMaxX / 2, y: planSpanY + 300 }, textOverride: `${Math.round(w)}` },
        { kind: 'dimLinear', layer: 'A-ANNO-DIMS', p1: { x: cursorX + planMaxX, y: 0 }, p2: { x: cursorX + planMaxX, y: planSpanY }, dimLinePoint: { x: cursorX + planMaxX + 280, y: planSpanY / 2 }, textOverride: planDepthLabel },
      );

      // 2) Front Elevation View
      const ey = planSpanY + 950;
      if (pv?.front?.length) {
        for (const e of pv.front) {
          out.push({
            kind: 'line',
            layer: e.hidden ? 'A-MILL-HID' : 'A-MILL',
            a: { x: cursorX + e.ax, y: ey + e.ay },
            b: { x: cursorX + e.bx, y: ey + e.by },
          });
        }
      } else {
        out.push(
          { kind: 'polyline', layer: 'A-MILL', closed: true, vertices: makeRectVerts(cursorX + w / 2, ey + h / 2, w, h) },
          ...emitItemElevationDetails(j, cursorX, cursorX + w, ey, ey + h, false),
        );
      }
      out.push(
        { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: cursorX, y: ey - 220 }, height: 95, text: 'FRONT ELEVATION' },
        { kind: 'dimLinear', layer: 'A-ANNO-DIMS', p1: { x: cursorX + w, y: ey }, p2: { x: cursorX + w, y: ey + h }, dimLinePoint: { x: cursorX + w + 280, y: ey + h / 2 }, textOverride: `${Math.round(h)}` },
      );

      // Balloon part callouts (P01..Pn) on Front Elevation with perimeter leader layout
      // for dense multi-part assemblies (e.g. botanical medallions) so callouts never stack
      // on top of the artwork silhouette.
      if (pv?.anchors?.length) {
        const frontAnchors = pv.anchors.filter((a) => Boolean(a.front));
        const dense = manifest.parts.length > 12 || frontAnchors.length > 8;
        if (dense) {
          const shownAnchors = frontAnchors.slice(0, 10);
          const leftSide: typeof shownAnchors = [];
          const rightSide: typeof shownAnchors = [];
          for (const anc of shownAnchors) {
            if (anc.front!.x <= w * 0.5) leftSide.push(anc);
            else rightSide.push(anc);
          }
          const emitPerimeterSide = (list: typeof shownAnchors, isLeft: boolean) => {
            list.sort((a, b) => b.front!.y - a.front!.y);
            const n = list.length;
            const slotGap = Math.max(165, h / Math.max(n + 1, 2));
            const topY = ey + h - 80;
            const bx = isLeft ? cursorX - 210 : cursorX + w + 210;
            list.forEach((anc, idx) => {
              const ax = cursorX + anc.front!.x;
              const ay = ey + anc.front!.y;
              const by = Math.max(ey + 60, topY - idx * slotGap);
              const edgeX = isLeft ? bx + 55 : bx - 55;
              out.push(
                { kind: 'line', layer: 'A-MILL-PART', a: { x: edgeX, y: by }, b: { x: ax, y: ay } },
                { kind: 'circle', layer: 'A-MILL-PART', center: { x: bx, y: by }, radius: 52 },
                { kind: 'text', layer: 'A-MILL-PART', position: { x: bx, y: by }, height: 44, text: anc.partTag, hAlign: 'center', vAlign: 'middle' },
              );
            });
          };
          emitPerimeterSide(leftSide, true);
          emitPerimeterSide(rightSide, false);
          if (manifest.parts.length > shownAnchors.length) {
            out.push({
              kind: 'text',
              layer: 'A-ANNO-TAGS',
              position: { x: cursorX, y: ey - 335 },
              height: 52,
              text: `CALLOUTS: ${shownAnchors.length} KEY OF ${manifest.parts.length} PARTS (SEE CUT LIST BELOW / XLSX)`,
            });
          }
        } else {
          const placedBalloons: Point2D[] = [];
          for (const anc of frontAnchors.slice(0, 12)) {
            const bx = cursorX + anc.front!.x;
            let by = ey + anc.front!.y;
            let tries = 0;
            while (tries < 4 && placedBalloons.some((p) => Math.hypot(p.x - bx, p.y - by) < 135)) {
              by += 145;
              tries++;
            }
            placedBalloons.push({ x: bx, y: by });
            out.push(
              { kind: 'circle', layer: 'A-MILL-PART', center: { x: bx, y: by }, radius: 55 },
              { kind: 'text', layer: 'A-MILL-PART', position: { x: bx, y: by }, height: 48, text: anc.partTag, hAlign: 'center', vAlign: 'middle' },
            );
          }
        }
      }

      // 3) Side Cross-Section A-A (true board section cut loops + ANSI31/ANSI37 poché + D & H dims)
      const sx = cursorX + Math.max(w, planMaxX) + 900;
      if (pv?.sectionLoops?.length) {
        for (const loop of pv.sectionLoops) {
          const shifted = loop.points.map((p) => ({ x: sx + p.x, y: ey + p.y }));
          out.push(
            { kind: 'polyline', layer: 'A-MILL-CUT', closed: true, vertices: shifted },
            { kind: 'hatch', layer: 'A-SECT-PATT', pattern: loop.hatchPattern ?? 'ANSI31', patternScale: 6, loops: [shifted] },
          );
        }
      }
      if (pv?.side?.length) {
        for (const e of pv.side) {
          out.push({
            kind: 'line',
            layer: e.hidden ? 'A-MILL-HID' : 'A-MILL',
            a: { x: sx + e.ax, y: ey + e.ay },
            b: { x: sx + e.bx, y: ey + e.by },
          });
        }
      } else {
        out.push({ kind: 'polyline', layer: 'A-MILL', closed: true, vertices: makeRectVerts(sx + d / 2, ey + h / 2, d, h) });
      }
      out.push(
        { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: sx, y: ey - 220 }, height: 95, text: 'SIDE SECTION A-A' },
        { kind: 'dimLinear', layer: 'A-ANNO-DIMS', p1: { x: sx, y: ey + h }, p2: { x: sx + sideSpanD, y: ey + h }, dimLinePoint: { x: sx + sideSpanD / 2, y: ey + h + 260 }, textOverride: `${Math.round(d)}` },
      );

      // Dedicated Structure Add-on Specification Callout & Review Warnings block
      // placed cleanly in the open zone below Side Section A-A.
      const calloutLines: string[] = [];
      if (j.structureAddon) {
        calloutLines.push(...buildStructureAddonSpecLines(j.structureAddon, manifest));
      }
      if (!manifest.verified && manifest.warnings.length > 0) {
        const existingSet = new Set(calloutLines);
        for (const wMsg of manifest.warnings.slice(0, 3)) {
          const formatted = `REVIEW: ${wMsg.slice(0, 88)}`;
          if (!existingSet.has(formatted)) calloutLines.push(formatted);
        }
      }
      if (calloutLines.length > 0) {
        const specTopY = Math.max(planSpanY, 560);
        const lineStep = 120;
        calloutLines.forEach((line, idx) => {
          out.push({
            kind: 'text',
            layer: 'A-ANNO-TAGS',
            position: { x: sx, y: specTopY - idx * lineStep },
            height: 52,
            text: line,
          });
        });
      }

      // 4) Embedded Working Cutting List Schedule below Plan View (generous CAD column widths — zero text overflow!)
      const tableTopY = -560;
      const rowH = 155;
      const colWidths = [220, 880, 1020, 220, 740, 440];
      const tableW = colWidths.reduce((s, c) => s + c, 0);
      const headers = ['TAG', 'PART', 'MATERIAL', 'QTY', 'CUT LxWxT', 'EDGE'];
      const fitCol = (txt: string, maxChars: number) =>
        txt.length <= maxChars ? txt : `${txt.slice(0, Math.max(1, maxChars - 1))}~`;

      const statusLabel = manifest.verified
        ? 'WORKSHOP VERIFIED - 0 CLASHES'
        : manifest.clashCount > 0
          ? `WARNING: ${manifest.clashCount} CLASHES`
          : manifest.sourceEngine === 'schematic'
            ? 'SCHEMATIC ESTIMATE'
            : `REVIEW REQUIRED (${manifest.warnings.length} ${manifest.warnings.length === 1 ? 'WARNING' : 'WARNINGS'})`;

      const emitCutTable = (originX: number, rows: typeof manifest.parts, titleText: string) => {
        const totalRows = 1 + rows.length;
        const tableBotY = tableTopY - totalRows * rowH;
        out.push(
          { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: originX, y: tableTopY + 85 }, height: 62, text: titleText },
          { kind: 'polyline', layer: 'A-MILL-DETL', closed: true, vertices: [{ x: originX, y: tableTopY }, { x: originX + tableW, y: tableTopY }, { x: originX + tableW, y: tableBotY }, { x: originX, y: tableBotY }] },
        );
        let cxCol = originX;
        for (let c = 0; c < headers.length; c++) {
          out.push({ kind: 'text', layer: 'A-ANNO-TAGS', position: { x: cxCol + 26, y: tableTopY - rowH * 0.62 }, height: 54, text: headers[c]! });
          cxCol += colWidths[c]!;
          if (c < headers.length - 1) {
            out.push({ kind: 'line', layer: 'A-MILL-DETL', a: { x: cxCol, y: tableTopY }, b: { x: cxCol, y: tableBotY } });
          }
        }
        out.push({ kind: 'line', layer: 'A-MILL-DETL', a: { x: originX, y: tableTopY - rowH }, b: { x: originX + tableW, y: tableTopY - rowH } });

        rows.forEach((p, idx) => {
          const ry = tableTopY - (idx + 1) * rowH;
          const cells = [
            p.partTag,
            fitCol(p.name, 19),
            fitCol(p.materialCode, 22),
            String(p.qty),
            `${Math.round(p.cutMm[0])}x${Math.round(p.cutMm[1])}x${Math.round(p.cutMm[2])}`,
            fitCol(formatEdgeCode(p.edgeBanding), 11),
          ];
          let rx = originX;
          for (let c = 0; c < cells.length; c++) {
            out.push({ kind: 'text', layer: 'A-ANNO-TAGS', position: { x: rx + 26, y: ry - rowH * 0.62 }, height: 48, text: cells[c]! });
            rx += colWidths[c]!;
          }
          if (idx < rows.length - 1) {
            out.push({ kind: 'line', layer: 'A-MILL-DETL', a: { x: originX, y: ry - rowH }, b: { x: originX + tableW, y: ry - rowH } });
          }
        });
        return tableBotY;
      };

      const useTwoColTable = group.length === 1 && manifest.parts.length > 14;
      const twoColGap = 420;
      const firstBatch = manifest.parts.slice(0, useTwoColTable ? 20 : (group.length === 1 ? 20 : 14));
      const secondBatch = useTwoColTable ? manifest.parts.slice(20, 40) : [];
      const multBadge = (manifest.placementCount ?? 1) > 1 ? ` · ×${manifest.placementCount} PLACEMENTS` : '';
      const firstBotY = emitCutTable(
        cursorX,
        firstBatch,
        `CUTTING LIST (${manifest.parts.length} ROWS${multBadge} | ${statusLabel})`,
      );
      if (secondBatch.length > 0) {
        emitCutTable(
          cursorX + tableW + twoColGap,
          secondBatch,
          `CUTTING LIST CONT. (${firstBatch.length + 1}-${firstBatch.length + secondBatch.length} OF ${manifest.parts.length})`,
        );
      }
      const shownCount = firstBatch.length + secondBatch.length;
      if (manifest.parts.length > shownCount) {
        out.push({
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: cursorX, y: firstBotY - 120 },
          height: 58,
          text: `TRUNCATED: SHOWING ${shownCount} OF ${manifest.parts.length} PARTS — FULL SCHEDULE IN CUTTING LIST XLSX`,
        });
      }

      // Header label + finish summary
      const finishText = (j.finishes ?? []).slice(0, 2).map((f) => `${f.role}:${f.name}`).join(' | ');
      const placementTag = (manifest.placementCount ?? 1) > 1 ? ` [×${manifest.placementCount}]` : '';
      out.push({
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: cursorX, y: ey + h + 420 },
        height: 120,
        text: `${j.refSn ? `[#${j.refSn}] ` : ''}${j.label}${placementTag}${finishText ? ` — ${finishText}` : ''}`,
      });
      const blockTableSpan = secondBatch.length > 0 ? tableW * 2 + twoColGap : tableW;
      cursorX += Math.max(Math.max(w, planMaxX) + sideSpanD + 2200, blockTableSpan + 1300);
    }

    const first = group[0]!;
    const title = group.length === 1
      ? `CUSTOM JOINERY & CUTTING LIST — ${first.item.label.toUpperCase().slice(0, 42)}`
      : 'CUSTOM JOINERY & CASEWORK SHOP DETAILS';
    return {
      title,
      entities: out,
      meta: {
        assemblyId: first.manifest.assemblyId,
        previewPngDataUrl: first.previewPngDataUrl,
        clashCount: group.reduce((s, g) => s + g.manifest.clashCount, 0),
        warningCount: group.reduce((s, g) => s + g.manifest.warnings.length, 0),
        verified: group.every((g) => g.manifest.verified),
      },
    };
  });

  return { entries, pages, cuttingList };
}

function buildSheetSpec(
  sheetNumber: string,
  title: string,
  discipline: CadSheetSpec['discipline'],
  modelBounds: BoundingBox2D,
  visibleLayers: string[],
  sheetMeta?: CadSheetSpec['sheetMeta'],
): CadSheetSpec {
  const modelW = Math.max(1000, modelBounds.maxX - modelBounds.minX);
  const modelH = Math.max(1000, modelBounds.maxY - modelBounds.minY);
  const scaleDenominator = pickNiceScale(modelW, modelH);
  const allLayerNames = SHOP_DRAWING_LAYERS.map((l) => l.name);
  const visSet = new Set(visibleLayers);
  const frozenLayers = allLayerNames.filter((name) => !visSet.has(name));

  return {
    sheetNumber,
    title,
    discipline,
    paper: 'A3',
    widthMm: ISO_A3.widthMm,
    heightMm: ISO_A3.heightMm,
    modelBounds,
    scaleDenominator,
    visibleLayers,
    ...(sheetMeta ? { sheetMeta } : {}),
    viewport: {
      paperCenter: { x: (VP_BOX.x0 + VP_BOX.x1) / 2, y: (VP_BOX.y0 + VP_BOX.y1) / 2 },
      paperWidth: VP_BOX.x1 - VP_BOX.x0,
      paperHeight: VP_BOX.y1 - VP_BOX.y0,
      modelCenter: {
        x: (modelBounds.minX + modelBounds.maxX) / 2,
        y: (modelBounds.minY + modelBounds.maxY) / 2,
      },
      scaleDenominator,
      frozenLayers,
    },
  };
}

/** Builds the complete multi-sheet Shop-Drawing CAD database & Cutting List from a live Pascal scene. */
export function buildShopDrawingDocument(
  rawNodes: Record<string, unknown>,
  opts: {
    projectMeta?: ShopDrawingProjectMeta;
    boqTags?: readonly ShopDrawingBoqTag[];
    architecturalFeatures?: ArchitecturalFeatureSnapshot;
    workshopStandards?: Partial<WorkshopStandards>;
  } = {},
): ShopDrawingDocument {
  const boqTags = opts.boqTags ?? [];
  const pm = opts.projectMeta;
  const meta: ShopDrawingResolvedMeta = {
    projectName: pm?.projectName?.trim() || 'Design & Build Project',
    clientName: pm?.clientName?.trim() || 'Client',
    company: pm?.company?.trim() || 'Design & Build Studio',
    consultant: pm?.consultant?.trim() || 'Lead Consultant',
    revision: pm?.revision?.trim() || 'R0',
    date: pm?.date?.trim() || new Date().toISOString().slice(0, 10),
    drawingPrefix: pm?.drawingPrefix?.trim() || 'A',
    ...(pm?.projectNumber?.trim() ? { projectNumber: pm.projectNumber.trim() } : {}),
    ...(pm?.companyWebsite?.trim() ? { companyWebsite: pm.companyWebsite.trim() } : {}),
    ...(pm?.contractor?.trim() ? { contractor: pm.contractor.trim() } : {}),
    ...(typeof pm?.includeContractor === 'boolean' ? { includeContractor: pm.includeContractor } : {}),
    ...(typeof pm?.includeConsultant === 'boolean' ? { includeConsultant: pm.includeConsultant } : {}),
    ...(pm?.locationZone?.trim() ? { locationZone: pm.locationZone.trim() } : {}),
    ...(pm?.projectManager?.trim() ? { projectManager: pm.projectManager.trim() } : {}),
    ...(pm?.siteEngineer?.trim() ? { siteEngineer: pm.siteEngineer.trim() } : {}),
    ...(pm?.originatorName?.trim() ? { originatorName: pm.originatorName.trim() } : {}),
    ...(pm?.originatorDesignation?.trim() ? { originatorDesignation: pm.originatorDesignation.trim() } : {}),
    ...(pm?.clientRepName?.trim() ? { clientRepName: pm.clientRepName.trim() } : {}),
    ...(pm?.clientRepDesignation?.trim() ? { clientRepDesignation: pm.clientRepDesignation.trim() } : {}),
    ...(pm?.issueStatus?.trim() ? { issueStatus: pm.issueStatus.trim() } : {}),
    ...(pm?.companyLogo?.trim() ? { companyLogo: pm.companyLogo.trim() } : {}),
    ...(pm?.companyLogoWhite?.trim() ? { companyLogoWhite: pm.companyLogoWhite.trim() } : {}),
    ...(typeof pm?.companyLogoIsLight === 'boolean' ? { companyLogoIsLight: pm.companyLogoIsLight } : {}),
    ...(typeof pm?.companyLogoWidth === 'number' ? { companyLogoWidth: pm.companyLogoWidth } : {}),
    ...(typeof pm?.companyLogoHeight === 'number' ? { companyLogoHeight: pm.companyLogoHeight } : {}),
    ...(pm?.clientLogo?.trim() ? { clientLogo: pm.clientLogo.trim() } : {}),
    ...(typeof pm?.clientLogoWidth === 'number' ? { clientLogoWidth: pm.clientLogoWidth } : {}),
    ...(typeof pm?.clientLogoHeight === 'number' ? { clientLogoHeight: pm.clientLogoHeight } : {}),
    ...(pm?.accentColor?.trim() ? { accentColor: pm.accentColor.trim() } : {}),
  };

  const scene = parseSceneGeometry(rawNodes, boqTags, opts.architecturalFeatures);
  const b = scene.bounds;
  const planSpanX = Math.max(6000, b.maxX - b.minX);
  const planSpanY = Math.max(6000, b.maxY - b.minY);
  const stepX = Math.max(90000, planSpanX * 5 + 35000);
  const stepY = Math.max(65000, Math.max(planSpanY, scene.maxHeightMm) * 5 + 25000);

  const normalizeX0 = (ents: CadEntity[]): CadEntity[] => {
    const eb = computeEntitiesBounds(ents, { minX: 0, minY: 0, maxX: 1000, maxY: 1000 });
    return offsetEntities(ents, -eb.minX, 0);
  };

  const modelEntities: CadEntity[] = [];
  const sheets: CadSheetSpec[] = [];

  const registerRegion = (
    sheetNumber: string,
    title: string,
    discipline: CadSheetSpec['discipline'],
    rawEnts: CadEntity[],
    originDx: number,
    originDy: number,
    visibleLayers: string[],
    sheetMeta?: CadSheetSpec['sheetMeta'],
  ) => {
    const rawBounds = computeEntitiesBounds(rawEnts, b);
    const shifted = offsetEntities(rawEnts, originDx - rawBounds.minX, originDy - rawBounds.minY);
    modelEntities.push(...shifted);
    const sheetBounds = computeEntitiesBounds(shifted, b);
    sheets.push(buildSheetSpec(sheetNumber, title, discipline, sheetBounds, visibleLayers, sheetMeta));
  };

  // Run shared enclosed-room analysis (in metres) so A-101 gets room area tags and A-103 RCP gets ceiling grid & downlights
  const enclosedAnalysis = analyzeEnclosedFloorGeometry({
    walls: scene.walls.map((w) => ({
      id: w.id,
      ax: w.ax / MM,
      az: -w.ay / MM,
      bx: w.bx / MM,
      bz: -w.by / MM,
      thickness: w.thicknessMm / MM,
      sagitta: -w.sagittaMm / MM,
      glass: w.glass,
    })),
    doors: scene.doors.map((d) => ({
      cx: d.cx / MM,
      cz: -d.cy / MM,
      angleRad: -d.angleRad,
      width: d.widthMm / MM,
    })),
    columns: scene.columns.map((c) => ({
      cx: c.cx / MM,
      cz: -c.cy / MM,
      w: c.wMm / MM,
      d: c.dMm / MM,
    })),
    items: scene.items.map((it) => ({
      x: it.cx / MM,
      z: -it.cy / MM,
      kind: it.kind,
      subtype: it.subtype,
    })),
  });

  const emitRoomAreaTags = (rooms: readonly DetectedRoom[]): CadEntity[] => {
    const out: CadEntity[] = [];
    const placed: LabelBox2D[] = [];
    for (const rm of rooms) {
      if (rm.areaM2 < 3.5) continue;
      const rx = rm.labelX * MM;
      const ry = -rm.labelZ * MM;
      const box: LabelBox2D = { x0: rx - 750, y0: ry - 260, x1: rx + 750, y1: ry + 260 };
      if (placed.some((p) => boxesOverlap(p, box, 120))) continue;
      placed.push(box);
      out.push(
        {
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: rx, y: ry + 115 },
          height: 115,
          text: rm.name,
          hAlign: 'center',
          vAlign: 'middle',
        },
        {
          kind: 'text',
          layer: 'A-ANNO-SYMB',
          position: { x: rx, y: ry - 95 },
          height: 100,
          text: `${rm.areaM2.toFixed(1)} m2`,
          hAlign: 'center',
          vAlign: 'middle',
        },
      );
    }
    return out;
  };

  // Row 0: Plans (A-101, A-102, A-103)
  const planWallsWithHatch = emitWallPlanEntities(scene.walls, { includeHatch: true });
  const openingsTagged = emitOpeningsPlanEntities(scene, { tags: true });
  const openingsClean = emitOpeningsPlanEntities(scene, { tags: false });
  const planDims = emitPlanDimensionChains(scene);
  const roomTags = enclosedAnalysis.hasEnclosedSpace ? emitRoomAreaTags(enclosedAnalysis.rooms) : [];
  registerRegion(
    `${meta.drawingPrefix}-101`,
    'DIMENSIONED PARTITION & SETTING-OUT PLAN',
    'Architectural',
    [...planWallsWithHatch, ...openingsTagged, ...roomTags, ...planDims],
    0,
    0,
    ['A-WALL', 'A-WALL-PATT', 'A-WALL-GLAZ', 'A-WALL-CLAD', 'A-DOOR', 'A-WIND', 'A-COLS', 'A-ANNO-DIMS', 'A-ANNO-TAGS', 'A-ANNO-SYMB'],
    {
      ffePieceCount: 0,
      ...(enclosedAnalysis.hasEnclosedSpace
        ? { netFloorAreaM2: enclosedAnalysis.netInternalFloorAreaM2, roomCount: enclosedAnalysis.rooms.length }
        : {}),
    },
  );

  const itemsTagged = emitItemsPlanEntities(scene.items, { tags: true });
  registerRegion(
    `${meta.drawingPrefix}-102`,
    'FF&E, SANITARY & EQUIPMENT LAYOUT PLAN',
    'FF&E',
    [...emitWallPlanEntities(scene.walls, { includeHatch: false }), ...openingsClean, ...itemsTagged, ...planDims.slice(0, 4)],
    stepX,
    0,
    ['A-WALL', 'A-WALL-GLAZ', 'A-WALL-CLAD', 'A-DOOR', 'A-WIND', 'A-COLS', 'A-FURN', 'A-MILL', 'A-MILL-DETL', 'A-MILL-HID', 'A-ANNO-DIMS', 'A-ANNO-TAGS'],
    {
      ffePieceCount: scene.items.length,
      ...(enclosedAnalysis.hasEnclosedSpace
        ? { netFloorAreaM2: enclosedAnalysis.netInternalFloorAreaM2, roomCount: enclosedAnalysis.rooms.length }
        : {}),
    },
  );

  const rcpEnts: CadEntity[] = [...emitWallPlanEntities(scene.walls, { includeHatch: false, dashed: true })];
  for (const s of scene.slabs) {
    rcpEnts.push({ kind: 'polyline', layer: 'A-SLAB', closed: true, vertices: s.poly });
  }
  for (const c of scene.ceilings) {
    if (c.style === 'slatted-ring' && c.radiusMm) {
      const r = c.radiusMm;
      const ir = Math.max(400, r * 0.34);
      rcpEnts.push(
        { kind: 'circle', layer: 'A-CEIL', center: { x: c.cx, y: c.cy }, radius: r },
        { kind: 'circle', layer: 'A-CEIL', center: { x: c.cx, y: c.cy }, radius: ir },
      );
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        rcpEnts.push({
          kind: 'line',
          layer: 'A-CEIL',
          a: { x: c.cx + Math.cos(a) * ir, y: c.cy + Math.sin(a) * ir },
          b: { x: c.cx + Math.cos(a) * r, y: c.cy + Math.sin(a) * r },
        });
      }
    } else if (c.style === 'baffle-cloud') {
      rcpEnts.push({ kind: 'polyline', layer: 'A-CEIL', closed: true, vertices: makeRectVerts(c.cx, c.cy, c.wMm, c.dMm) });
      const fins = Math.max(4, Math.min(18, Math.round(c.wMm / 240)));
      for (let i = 1; i < fins; i++) {
        const x = c.cx - c.wMm / 2 + (i * c.wMm) / fins;
        rcpEnts.push({ kind: 'line', layer: 'A-CEIL', a: { x, y: c.cy - c.dMm / 2 }, b: { x, y: c.cy + c.dMm / 2 } });
      }
    } else {
      const poly = c.poly ?? makeRectVerts(c.cx, c.cy, c.wMm, c.dMm);
      rcpEnts.push({ kind: 'polyline', layer: 'A-CEIL', closed: true, vertices: poly });
    }
    rcpEnts.push({ kind: 'text', layer: 'A-ANNO-TAGS', position: { x: c.cx, y: c.cy }, height: 130, text: c.label, hAlign: 'center', vAlign: 'middle' });
  }

  // Enrich RCP with schematic recessed LED downlight grid & soffit datum callouts per enclosed room
  let rcpLightPoints = 0;
  if (enclosedAnalysis.hasEnclosedSpace) {
    const soffitLabel = `GYP +${Math.round(scene.maxHeightMm)}`;
    const placedRcpTags: LabelBox2D[] = [];
    for (const rm of enclosedAnalysis.rooms) {
      if (rm.areaM2 < 2.2) continue;
      const rw = (rm.bounds.maxX - rm.bounds.minX) * MM;
      const rd = (rm.bounds.maxZ - rm.bounds.minZ) * MM;
      const x0 = rm.bounds.minX * MM;
      const x1 = rm.bounds.maxX * MM;
      const y0 = -rm.bounds.maxZ * MM;
      const y1 = -rm.bounds.minZ * MM;
      const nx = Math.max(1, Math.min(5, Math.round(rw / 2600)));
      const ny = Math.max(1, Math.min(5, Math.round(rd / 2600)));
      const insetX = Math.min(650, rw * 0.22);
      const insetY = Math.min(650, rd * 0.22);
      // Recessed cove / bulkhead outline inside larger rooms (>= 10 m2)
      if (rm.areaM2 >= 10 && rw > 2200 && rd > 2200) {
        const m = 350;
        rcpEnts.push({
          kind: 'polyline',
          layer: 'A-CEIL',
          closed: true,
          vertices: [
            { x: x0 + m, y: y0 + m },
            { x: x1 - m, y: y0 + m },
            { x: x1 - m, y: y1 - m },
            { x: x0 + m, y: y1 - m },
          ],
        });
      }
      for (let ix = 0; ix < nx; ix++) {
        for (let iy = 0; iy < ny; iy++) {
          const lx = nx === 1 ? (x0 + x1) * 0.5 : x0 + insetX + ((x1 - x0 - 2 * insetX) * ix) / (nx - 1);
          const ly = ny === 1 ? (y0 + y1) * 0.5 : y0 + insetY + ((y1 - y0 - 2 * insetY) * iy) / (ny - 1);
          const r = 95;
          rcpEnts.push(
            { kind: 'circle', layer: 'A-ANNO-SYMB', center: { x: lx, y: ly }, radius: r },
            { kind: 'line', layer: 'A-ANNO-SYMB', a: { x: lx - r * 1.4, y: ly }, b: { x: lx + r * 1.4, y: ly } },
            { kind: 'line', layer: 'A-ANNO-SYMB', a: { x: lx, y: ly - r * 1.4 }, b: { x: lx, y: ly + r * 1.4 } },
          );
          rcpLightPoints++;
        }
      }
      if (rm.areaM2 >= 8) {
        const tx = rm.labelX * MM;
        const ty = -rm.labelZ * MM;
        const box: LabelBox2D = { x0: tx - 650, y0: ty - 160, x1: tx + 650, y1: ty + 160 };
        if (!placedRcpTags.some((p) => boxesOverlap(p, box, 120))) {
          placedRcpTags.push(box);
          rcpEnts.push({
            kind: 'text',
            layer: 'A-ANNO-TAGS',
            position: { x: tx, y: ty },
            height: 105,
            text: `${rm.isWet ? 'MR-' : ''}${soffitLabel} AFFL`,
            hAlign: 'center',
            vAlign: 'middle',
          });
        }
      }
    }
  } else if (scene.ceilings.length === 0) {
    rcpEnts.push({
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 },
      height: 160,
      text: `SOFFIT LEVEL +${Math.round(scene.maxHeightMm)}mm AFFL`,
      hAlign: 'center',
      vAlign: 'middle',
    });
  }
  registerRegion(
    `${meta.drawingPrefix}-103`,
    'REFLECTED CEILING PLAN (RCP)',
    'RCP',
    rcpEnts,
    stepX * 2,
    0,
    ['A-CEIL', 'A-SLAB', 'A-COLS', 'A-ANNO-TAGS', 'A-ANNO-SYMB'],
    {
      ffePieceCount: 0,
      soffitMm: Math.round(scene.maxHeightMm),
      lightPointCount: rcpLightPoints,
      ...(enclosedAnalysis.hasEnclosedSpace
        ? { netFloorAreaM2: enclosedAnalysis.netInternalFloorAreaM2, roomCount: enclosedAnalysis.rooms.length }
        : {}),
    },
  );

  // Row 1: Orthographic Building Elevations (North/South, East/West)
  const elevVisibleLayers = [
    'A-ELEV-VIS', 'A-ELEV-HID', 'A-WALL-GLAZ', 'A-WALL-CLAD', 'A-WALL-DECOR',
    'A-DOOR', 'A-WIND', 'A-SLAB', 'A-CEIL', 'A-FURN', 'A-MILL', 'A-MILL-DETL', 'A-MILL-HID',
    'A-SECT-PATT', 'A-ANNO-DIMS', 'A-ANNO-TAGS',
  ];
  const elevSouth = normalizeX0(buildElevationView(scene, 'SOUTH'));
  const elevNorth = normalizeX0(buildElevationView(scene, 'NORTH'));
  const elevNS = [...elevSouth, ...offsetEntities(elevNorth, 0, scene.maxHeightMm + 3000)];
  registerRegion(
    `${meta.drawingPrefix}-201`,
    'INTERIOR / BUILDING ELEVATIONS — SOUTH & NORTH',
    'Elevations',
    elevNS,
    0,
    -stepY,
    elevVisibleLayers,
  );

  const elevEast = normalizeX0(buildElevationView(scene, 'EAST'));
  const elevWest = normalizeX0(buildElevationView(scene, 'WEST'));
  const elevEW = [...elevEast, ...offsetEntities(elevWest, 0, scene.maxHeightMm + 3000)];
  registerRegion(
    `${meta.drawingPrefix}-202`,
    'INTERIOR / BUILDING ELEVATIONS — EAST & WEST',
    'Elevations',
    elevEW,
    stepX,
    -stepY,
    elevVisibleLayers,
  );

  // Row 2: Building Cross-Sections (A-A and B-B)
  const secA = normalizeX0(buildCrossSectionView(scene, 'X'));
  const secB = normalizeX0(buildCrossSectionView(scene, 'Y'));
  const secBoth = [...secA, ...offsetEntities(secB, 0, scene.maxHeightMm + 3000)];
  registerRegion(
    `${meta.drawingPrefix}-301`,
    'BUILDING CROSS SECTIONS — SECTION A-A & SECTION B-B',
    'Sections',
    secBoth,
    0,
    -stepY * 2,
    ['A-SECT-CUT', 'A-SECT-PATT', 'A-ELEV-VIS', 'A-WALL-GLAZ', 'A-DOOR', 'A-WIND', 'A-CEIL', 'A-FURN', 'A-MILL', 'A-MILL-DETL', 'A-ANNO-DIMS', 'A-ANNO-TAGS'],
  );

  // Row 2 right: Interior Wall Elevations (IE-101..IE-10n) when feature/treated walls or wall addons exist
  const interiorElevViews = buildInteriorWallElevations(scene);
  for (let i = 0; i < interiorElevViews.length; i += 2) {
    const first = normalizeX0(interiorElevViews[i]!.entities);
    const second = interiorElevViews[i + 1] ? normalizeX0(interiorElevViews[i + 1]!.entities) : null;
    const combined = second ? [...first, ...offsetEntities(second, 0, scene.maxHeightMm + 2600)] : first;
    const sheetIdx = Math.floor(i / 2) + 1;
    registerRegion(
      `IE-${100 + sheetIdx}`,
      `INTERIOR FEATURE WALL ELEVATIONS (${sheetIdx})`,
      'InteriorElevations',
      combined,
      stepX * (1 + sheetIdx),
      -stepY * 2,
      elevVisibleLayers,
    );
  }

  // Build Structure Add-on BOQ first so LED quantities can be cross-checked
  // against the cutting-list hardware schedule (>1% mismatch triggers review).
  const structureBoq = buildStructureAddonBoqRows(rawNodes);
  const expectedBoqLedLmByNode = new Map<string, number>();
  for (const row of structureBoq) {
    if (row.code !== 'FAB-LED') continue;
    expectedBoqLedLmByNode.set(row.nodeId, (expectedBoqLedLmByNode.get(row.nodeId) ?? 0) + row.qty);
  }

  // Row 3: Paginated Joinery & Custom Fabrication Sheets (J-101..J-10n)
  const joineryBuilt = buildJoinerySheets(scene.items, opts.workshopStandards, expectedBoqLedLmByNode);
  const joineryLayers = ['A-MILL', 'A-MILL-DETL', 'A-MILL-HID', 'A-MILL-CUT', 'A-MILL-PART', 'A-SECT-PATT', 'A-ANNO-DIMS', 'A-ANNO-TAGS'];
  joineryBuilt.pages.forEach((page, idx) => {
    registerRegion(
      `J-${101 + idx}`,
      page.title,
      'Joinery',
      page.entities,
      idx * stepX,
      -stepY * 3,
      joineryLayers,
      page.meta,
    );
  });

  const fabricationAssemblies = joineryBuilt.entries.map((e) => e.manifest);
  const cuttingList = joineryBuilt.cuttingList;

  const blocks: CadBlockDef[] = [
    {
      name: 'SECT_ARROW',
      basePoint: { x: 0, y: 0 },
      entities: [
        { kind: 'circle', layer: 'A-ANNO-SYMB', center: { x: 0, y: 0 }, radius: 180 },
        {
          kind: 'polyline',
          layer: 'A-ANNO-SYMB',
          closed: true,
          vertices: [
            { x: 0, y: 220 },
            { x: -120, y: 0 },
            { x: 120, y: 0 },
          ],
        },
      ],
    },
  ];

  return {
    meta,
    layers: SHOP_DRAWING_LAYERS,
    blocks,
    modelEntities,
    sheets,
    summary: {
      walls: scene.walls.length,
      doors: scene.doors.length,
      windows: scene.windows.length,
      columns: scene.columns.length,
      furniture: scene.items.length,
      joineryDetails: fabricationAssemblies.length,
      interiorElevations: interiorElevViews.length,
      fabricationParts: cuttingList?.totalParts ?? 0,
      sheetCount: sheets.length,
    },
    ...(fabricationAssemblies.length ? { fabricationAssemblies } : {}),
    ...(cuttingList ? { cuttingList } : {}),
    ...(structureBoq.length ? { structureBoq } : {}),
  };
}

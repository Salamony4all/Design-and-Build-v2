/**
 * Loose furniture, fittings and fixtures read from the drawing's own linework
 * (no raster, no AI). CAD exports keep the drawing layers, and furniture sits on
 * layers named for it (FURNITURE, Aménagement, A57 Furniture, F_C-FURNITURE…).
 *
 *  1. Strokes on furniture-type layers inside the building are taken.
 *  2. Big closed outlines (rugs, zone circles, area outlines) are set aside: every
 *     piece standing on them would otherwise join into one.
 *  3. Strokes that touch (within 3 cm) on the same layer form one piece.
 *  4. A piece holding a round table top that only joins the rest through that top
 *     (chairs pulled up to a table) is split into the table and the chairs.
 *  5. Each piece's footprint is traced (strokes rasterised at 2 cm, small holes
 *     filled, outer edge followed) and its kind guessed from its layer, nearby
 *     text, size, shape and how densely it is drawn.
 *  6. Each piece that has a front is turned the way the drawing shows it facing
 *     (furniture-facing.ts): seats to their table, desks to their chair, backs to
 *     walls, seats and bowls drawn to one side.
 *
 * Identical pieces (same kind and size) form a type with a count: the drawing's
 * own furniture schedule, used to check a BOQ and to match products.
 *
 * Drawings that keep no furniture layers are read broadly instead: the linework no
 * other stage explains (furniture-residual.ts) is traced the same way, and each piece
 * is kept as a known kind, kept as an unknown custom item or dropped, on the word of
 * plain rules, a small trained model and the symbol grammar
 * (furniture-symbol-reader.ts, furniture-symbols.ts).
 *
 * Coordinates are MuPDF page points (y down).
 */
import type { Bounds, MuVector, Vec2 } from './vector-device';
import { labelledShowerTrays } from './shower-trays';
import { pairedBenchRuns } from './paired-bench-runs';
import { closedCornerLinework, pairedCornerPanels, readCornerTop } from './corner-desk';
import { fitCircle } from './curved-walls';
import { pieceFacings, type FacingCue, type FacingWall } from './furniture-facing';
import {
  acceptBroadCandidate,
  classifySymbol,
  clusterSymbols,
  collectBroadCandidateVectors,
  computeSymbolFingerprint,
  extractSymbolSubParts,
  findRectTableTops,
  inferRoomContext,
  inferSpecializedZoneLabel,
  type FurnitureSubtype,
  type PieceSubPart,
  type RoomContext,
} from './furniture-symbols';
import { residualScene, RESIDUAL_DEFAULTS, type ResidualScene, type ResidualVector } from './furniture-residual';
import {
  decideBroadPiece,
  endLines,
  readSymbols,
  FURNITURE_WORD_RE,
  SYMBOL_READER_DEFAULTS,
  type SymbolPiece,
  type SymbolReaderConfig,
  type SymbolVerdict,
} from './furniture-symbol-reader';
import { SYMBOL_MODEL } from './furniture-symbol-model';
import { closedFurnitureRooms, openFurnitureZones, readSpaceFurniture, type ReadSpace } from './furniture-spaces';
import { cupboardFixes, cupboardsWithDoors } from './furniture-cupboards';
import { basinsTakenForWcs } from './furniture-sanitary';

export type FurnitureFamily = 'furniture' | 'plant' | 'sanitary' | 'equipment' | 'joinery' | 'fixture';
export type FurnitureKind =
  | 'seat'
  | 'sofa'
  | 'table'
  | 'side-table'
  | 'desk'
  | 'bed'
  | 'storage'
  | 'plant'
  | 'screen'
  | 'sanitary'
  | 'equipment'
  | 'joinery'
  | 'unknown';
export type FurnitureShape = 'round' | 'rect' | 'curved' | 'l-shape' | 'free';

export interface FurnitureText { text: string; x: number; y: number; w: number; h: number }

/** Lines of text from MuPDF structured text JSON (page.toStructuredText().asJSON()). */
export function furnitureTextsFromStructuredText(json: string): FurnitureText[] {
  const out: FurnitureText[] = [];
  try {
    const sj = JSON.parse(json) as { blocks?: { lines?: { text?: string; bbox?: { x: number; y: number; w: number; h: number } }[] }[] };
    for (const b of sj.blocks ?? []) {
      for (const l of b.lines ?? []) {
        const t = l.text?.trim();
        if (t && l.bbox) out.push({ text: t, x: l.bbox.x, y: l.bbox.y, w: l.bbox.w, h: l.bbox.h });
      }
    }
  } catch {
    // no text layer: pieces simply get no labels
  }
  return out;
}

export interface FurniturePiece {
  id: string;
  typeId: string;
  layer: string;
  family: FurnitureFamily;
  kind: FurnitureKind;
  shape: FurnitureShape;
  /** Traced footprint, page points, closed (first point not repeated). */
  outline: Vec2[];
  /** Centre of the footprint, page points. */
  center: Vec2;
  /** Long and short side of the smallest box around the footprint, metres. */
  widthM: number;
  depthM: number;
  /** Direction of the long side in page space, radians. */
  angle: number;
  areaM2: number;
  /** Suggested height for a 3D stand-in, metres. */
  heightM: number;
  /** Text written on or next to the piece (for example "TV 65\""). */
  label?: string;
  /**
   * Which way the piece faces, page-space radians (y down), from its back to its front:
   * the open side of a seat or sofa, the user's side of a desk, the foot of a bed, the
   * open side of a cabinet, basin or WC. Absent for pieces without a front (tables,
   * plants) and where the drawing does not tell.
   */
  facing?: number;
  /** What told the front (see furniture-facing.ts). */
  facingBy?: FacingCue;
  /** Subtype inferred from internal symbol grammar & room context. */
  subtype?: FurnitureSubtype;
  /** Room label context near this piece (e.g. 'wc', 'lounge', 'office'). */
  room?: string;
  /** Whether the piece was read from an explicit CAD furniture layer or layerless broad detection. */
  sourceMode?: 'layer' | 'broad';
  /** Classification confidence (0..1). */
  confidence?: number;
  /** Broad reading only: the trained model's probability that the piece is furniture at all (0..1). */
  furnitureP?: number;
  /** Number of recurring instances sharing this CAD block fingerprint on the sheet. */
  clusterCount?: number;
  /** True when bespoke geometry / sub-parts warrant a custom procedural 3D model. */
  customModel?: boolean;
  /**
   * What the AI check said, where it named, renamed or added the piece
   * (furniture-check.ts): its label and confidence, and the reader's name before.
   */
  aiCheck?: { label: string; confidence: number; was?: string; added?: boolean };
  /** Internal geometric sub-parts (overhead cabinets, sink/bowl cutouts, cistern, pillows, cushions, X-brace). */
  subParts?: PieceSubPart[];
  vectorIds: string[];
  /** Shape measures behind the guess (ink per outline length, box fill, solidity, band thickness in m). */
  metrics: { busy: number; fill: number; solidity: number; circularity: number; corners: number; bandM: number };
}

export interface FurnitureType {
  id: string;
  family: FurnitureFamily;
  kind: FurnitureKind;
  subtype?: FurnitureSubtype;
  room?: string;
  sourceMode?: 'layer' | 'broad';
  customModel?: boolean;
  shape: FurnitureShape;
  layer: string;
  widthM: number;
  depthM: number;
  count: number;
  pieceIds: string[];
}

export interface ArchitecturalZone {
  id: string;
  kind: 'rotunda-canopy' | 'ceiling-bulkhead' | 'feature-zone';
  shape: 'round' | 'oval' | 'polygon';
  center: Vec2;
  widthM: number;
  depthM: number;
  radiusM?: number;
  innerRadiiM?: number[];
  outline: Vec2[];
  label?: string;
  roomContext?: RoomContext;
  layer?: string;
}

export interface FurnitureResult {
  pieces: FurniturePiece[];
  types: FurnitureType[];
  /** Extracted overhead canopies, rotunda rings & feature ceiling/floor zones. */
  zones?: ArchitecturalZone[];
  /** Named architectural room regions detected by space-first reading (used for AI empty-room recovery). */
  spaces?: ReadSpace[];
  visionRooms?: Array<{
    bounds: Bounds;
    label: string;
    pieceIds: string[];
    /** Measured symbols reserved before classification, never placed without agreement. */
    reserves?: MeasuredSymbol[];
  }>;
  /** Furniture-type layers found in the drawing. */
  layers: string[];
  diagnostics: {
    strokes: number;
    zones: number;
    tableTops: number;
    splitSets: number;
    dropped: number;
    ms: number;
    /** Broad reading: pieces traced from the residual linework, and what became of them. */
    broad?: { candidates: number; known: number; custom: number; model: string; /** Why nothing was read, if so. */ skipped?: 'scale' };
    /** 12 cm cells too full of separate strokes to be symbols (hatching, stipple); they join nothing. */
    textureCells?: number;
    /** Space-first reading: named spaces found, pieces added, names corrected. */
    spaces?: { found: number; added: number; fixed: number; replaced?: number; ms: number };
    /** Pieces found to be cupboards drawn with their doors (5a). */
    cupboards?: number;
  };
}

/** Only measured page geometry can become a new piece. An unused path has no classifier score. */
export type MeasuredSymbol = Pick<BroadPieceRow,
  'center' | 'outline' | 'widthM' | 'depthM' | 'shape' | 'angle' | 'pen' | 'vectorIds' | 'label'
> & { verdict?: Pick<SymbolVerdict, 'p'> };

/** One piece traced in broad mode, with the evidence for and against it (training data, audits). */
export interface BroadPieceRow {
  center: Vec2;
  outline: Vec2[];
  widthM: number;
  depthM: number;
  angle: number;
  shape: FurnitureShape;
  /** Page vectors it is drawn with, and the length each gives it (points). */
  vectorIds: string[];
  vectorInk: number[];
  /** The pen (colour and weight) its linework is drawn in. */
  pen: string;
  label?: string;
  verdict: SymbolVerdict;
  /** The kind the symbol grammar gives it under each family (null: none fits). */
  kindByFamily: Record<string, { kind: FurnitureKind; subtype?: FurnitureSubtype } | null>;
  /** The grammar is sure of it from its parts; a label names furniture. */
  grammar: boolean;
  named: boolean;
  /** Too thin to stand as a piece of its own. */
  thin: boolean;
  decision: 'known' | 'custom' | null;
}

export interface FurnitureProbe {
  /** Called once with every piece traced in broad mode. */
  broadPieces?: (rows: BroadPieceRow[]) => void;
}

export interface FurnitureConfig {
  touchM: number;
  rasterM: number;
  minPieceM: number;
  maxPieceM: number;
  zoneCircleM: number;
  zoneLoopM2: number;
  tableMinM: number;
  tableMaxM: number;
  holeMaxM2: number;
  labelM: number;
}

export const FURNITURE_DEFAULTS: FurnitureConfig = {
  touchM: 0.03,
  rasterM: 0.02,
  minPieceM: 0.2,
  maxPieceM: 8,
  zoneCircleM: 1.7,
  zoneLoopM2: 2.5,
  tableMinM: 0.4,
  tableMaxM: 1.7,
  holeMaxM2: 3,
  labelM: 0.6,
};

/** Layers that hold furniture, fittings or fixtures. */
export const FURNITURE_LAYER_RE = /furn|mobil|am[eé]nag|seat|chair|sofa|ff&?e|\bffe\b|ffande|planter|plant|verdure|v[eé]g[eé]t|eq(ui)?p|eqmp|appliance|casework|millwork|joinery|sanit|plumb|toilet|lavatory|sink|shower|bath\b|kitch|cuisine|culinar|wardrobe|cabinet|cupboard|workstation|loose|fixture|fixt/i;
/** Layers that are something else even when their name mentions furniture. */
// IDEN layers hold boxed identifiers and leaders. Their text is still available
// for labelling, but tracing the boxes produces hundreds of false desks.
// SPS-RCN is a structural concrete layer. Its grid of columns resembles seats.
export const NOT_FURNITURE_LAYER_RE = /menuis|door|porte|window|fen[eê]tre|glaz|vitr|\bwall|mur\b|dim|cotat|text|txt|anno|(?:^|[-_ ])(?:iden|sps[-_]rcn)(?:$|[-_ ])|axe|axis|grid|hatch|hach|ceil|plafond|floor|\bsol\b|stair|escalier|tblock|title|cartouche/i;

export function furnitureFamily(layer: string): FurnitureFamily {
  if (/sanit|plumb|toilet|wc\b/i.test(layer)) return 'sanitary';
  if (/plant|verdure|v[eé]g[eé]t|tree|arbre|landscap/i.test(layer)) return 'plant';
  if (/eq(ui)?p|eqmp|appliance/i.test(layer)) return 'equipment';
  if (/joinery|casework|millwork|kitch|cuisine|culinar/i.test(layer)) return 'joinery';
  if (/fixt/i.test(layer) && !/furn|mobil|am[eé]nag/i.test(layer)) return 'fixture';
  return 'furniture';
}

export function isFurnitureLayer(layer: string | undefined): boolean {
  return !!layer && FURNITURE_LAYER_RE.test(layer) && !NOT_FURNITURE_LAYER_RE.test(layer);
}

// ── geometry helpers ────────────────────────────────────────────────────────

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const r2 = (v: number) => Math.round(v * 100) / 100;

function bez(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

function segDist2(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l = dx * dx + dy * dy;
  let t = l > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const x = a.x + t * dx - p.x, y = a.y + t * dy - p.y;
  return x * x + y * y;
}

function segsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Closest distance between two segments, squared. */
function segSeg2(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  if (segsIntersect(a, b, c, d)) return 0;
  return Math.min(segDist2(a, c, d), segDist2(b, c, d), segDist2(c, a, b), segDist2(d, a, b));
}

function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function polygonArea(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  return Math.abs(s) / 2;
}

function polygonCentroid(pts: Vec2[]): Vec2 {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const f = pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    a += f;
    cx += (pts[j].x + pts[i].x) * f;
    cy += (pts[j].y + pts[i].y) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = pts.length || 1;
    return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

function convexHull(points: Vec2[]): Vec2[] {
  const pts = [...points].sort((p, q) => p.x - q.x || p.y - q.y);
  if (pts.length < 3) return pts;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** Smallest-area box around a convex hull: long side, short side, long-side angle. */
export function minAreaRect(hull: Vec2[]): { w: number; d: number; angle: number } {
  if (hull.length < 2) return { w: 0, d: 0, angle: 0 };
  let best = { area: Infinity, w: 0, d: 0, angle: 0 };
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const c = Math.cos(ang), s = Math.sin(ang);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hull) {
      const u = p.x * c + p.y * s, v = -p.x * s + p.y * c;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const w = maxU - minU, d = maxV - minV;
    if (w * d < best.area) best = w >= d ? { area: w * d, w, d, angle: ang } : { area: w * d, w: d, d: w, angle: ang + Math.PI / 2 };
  }
  let angle = best.angle % Math.PI;
  if (angle < 0) angle += Math.PI;
  return { w: best.w, d: best.d, angle };
}

/** Search only independent, solid-line closed paths. Unlabelled sheets need a
 * matching measured block elsewhere on the page before vision sees a candidate. */
export function* unusedFurnitureOutlines(
  vectors: readonly MuVector[], excluded: ReadonlySet<string>,
  pieces: readonly Pick<FurniturePiece, 'widthM' | 'depthM' | 'kind'>[],
  mPerPt: number, within?: Bounds,
): Generator<MeasuredSymbol> {
  const sizes = pieces.filter(p => ['seat', 'sofa', 'desk', 'table', 'side-table', 'bed', 'storage'].includes(p.kind));
  for (const v of vectors) {
    if (v.sourceRootId || excluded.has(v.id.split(':')[0]) || v.operation !== 'stroke-path' ||
        v.subpaths?.length !== 1 || v.dashes?.length || (v.alpha ?? 1) < 0.5 ||
        NOT_FURNITURE_LAYER_RE.test(v.layer ?? '')) continue;
    const explicit = isFurnitureLayer(v.layer);
    const points = v.subpaths[0];
    if (points.length < 4 || points.length > 160 || (!explicit && points.length < 6)) continue;
    const closed = dist(points[0], points[points.length - 1]) * mPerPt < 0.002;
    if (!closed && v.commands?.[v.commands.length - 1]?.op !== 'Z') continue;
    const outline = closed ? points.slice(0, -1) : points.slice();
    if (outline.length < 4 || !outline.every(p => Number.isFinite(p.x) && Number.isFinite(p.y))) continue;
    const [x,y,r,b] = v.bounds;
    if (Math.min(r-x,b-y) * mPerPt < 0.24 || Math.max(r-x,b-y) * mPerPt > 4.5 ||
        (within && (x < within[0] || y < within[1] || r > within[2] || b > within[3]))) continue;
    const { w, d, angle } = minAreaRect(convexHull(outline));
    const widthM = w * mPerPt, depthM = d * mPerPt;
    const fill = polygonArea(outline) / (w * d);
    if (!(depthM >= 0.24 && widthM >= 0.32 && widthM <= 4.5 && depthM <= 2.5 && fill >= 0.65 && fill <= 1.01)) continue;
    if (!explicit && !sizes.some(p => Math.abs(p.widthM - widthM) < 0.018 && Math.abs(p.depthM - depthM) < 0.018)) continue;
    const center = polygonCentroid(outline);
    if (!pointInPolygon(center, outline)) continue;
    yield { center, outline, widthM, depthM, angle, pen: v.layer || 'CAD',
      vectorIds: [v.id], shape: fill > 0.95 ? 'rect' : 'free' };
  }
}

function simplify(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let worst = -1, wd = 0;
    for (let k = i + 1; k < j; k++) {
      const d2 = segDist2(pts[k], pts[i], pts[j]);
      if (d2 > wd) { wd = d2; worst = k; }
    }
    if (worst > 0 && wd > t2) {
      keep[worst] = 1;
      stack.push([i, worst], [worst, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

// ── strokes ────────────────────────────────────────────────────────────────

interface Stroke {
  v: MuVector;
  /** Strokes join into pieces within one layer (broad reading: one pen). */
  layer: string;
  /** The layer name to report, where `layer` is a pen. */
  cadLayer?: string;
  family: FurnitureFamily;
  sourceMode: 'layer' | 'broad';
  lines: Vec2[][];
  closed: Vec2[][];
  curves: { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 }[];
  bb: Bounds;
  len: number;
}

/**
 * The normal 30 mm join bridges the narrow gaps between adjacent seats.
 * Split only along real breaks in the ink, and only when the independent
 * components have repeated seat-sized, detailed, curved outlines. An outer
 * frame across cushions (a sofa) prevents the split.
 */
function separateSeatRun(group: number[], strokes: Stroke[], mPerPt: number): number[][] | null {
  if (group.length < 24 || group.length > 3000) return null;
  const bounds = (ids: number[]) => {
    const b: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (const id of ids) {
      const box = strokes[id].bb;
      for (const k of [0, 1]) {
        b[k] = Math.min(b[k], box[k]);
        b[k+2] = Math.max(b[k+2], box[k+2]);
      }
    }
    return b;
  };
  const b = bounds(group);
  const axis = b[2]-b[0] > b[3]-b[1] ? 0 : 1;
  const across = 1-axis;
  const depth = (b[across+2]-b[across])*mPerPt;
  if (depth < 0.38 || depth > 0.98 || (b[axis+2]-b[axis])*mPerPt < 0.76) return null;
  const parts: number[][] = [];
  let end = -Infinity;
  for (const i of [...group].sort((i,j) => strokes[i].bb[axis]-strokes[j].bb[axis])) {
    const box = strokes[i].bb;
    if ((box[axis]-end)*mPerPt > 0.003) parts.push([]);
    parts[parts.length-1].push(i);
    end = Math.max(end, box[axis+2]);
  }
  if (parts.length < 2) return null;
  const pitch = (end-b[axis])*mPerPt / parts.length;
  if (pitch < 0.38 || pitch > 0.98 || Math.max(depth/pitch,pitch/depth) > 1.4) return null;
  const avg = group.length / parts.length;
  for (const ids of parts) {
    if (ids.length < 12 || Math.abs(ids.length-avg) > avg*0.18) return null;
    const box = bounds(ids);
    if (Math.abs((box[axis+2]-box[axis])*mPerPt-pitch) > 0.04 ||
        (box[across]-b[across])*mPerPt > 0.04 || (b[across+2]-box[across+2])*mPerPt > 0.04) return null;
    const slopes = new Set<number>();
    for (const id of ids) for (const line of strokes[id].lines) {
      for (let j=1; j<line.length; j++) {
        const dx = line[j].x-line[j-1].x, dy = line[j].y-line[j-1].y;
        if (Math.hypot(dx,dy)*mPerPt > 0.015) slopes.add(Math.round(Math.atan2(Math.abs(dy), Math.abs(dx))*8));
      }
    }
    if (slopes.size < 5) return null;
  }
  return parts;
}

interface Arc { s: number; c: Vec2; r: number; from: number; sweep: number }

function flatten(v: MuVector, curveSteps = 8): { lines: Vec2[][]; curves: { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 }[]; closed: Vec2[][] } {
  const lines: Vec2[][] = [];
  const curves: { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2 }[] = [];
  const closed: Vec2[][] = [];
  let cur: Vec2[] = [];
  let first: Vec2 | null = null;
  let last: Vec2 | null = null;
  const pushOpen = () => {
    if (cur.length >= 4 && first && last && dist(first, last) <= 0.05) {
      closed.push(cur);
    }
    if (cur.length > 1) lines.push(cur);
  };
  for (const c of v.commands as Array<Record<string, any>>) {
    if (c.op === 'M') {
      pushOpen();
      first = last = { x: c.x, y: c.y };
      cur = [first];
    } else if (c.op === 'L') {
      last = { x: c.x, y: c.y };
      cur.push(last);
    } else if (c.op === 'C' && last) {
      const p0 = last;
      curves.push({ p0, p1: c.p1, p2: c.p2, p3: c.p3 });
      for (let k = 1; k <= curveSteps; k++) cur.push(bez(p0, c.p1, c.p2, c.p3, k / curveSteps));
      last = c.p3;
    } else if (c.op === 'Z') {
      if (first && last && dist(first, last) > 1e-6) cur.push(first);
      if (cur.length > 2) closed.push(cur);
      if (cur.length > 1) lines.push(cur);
      cur = first ? [first] : [];
      last = first;
    }
  }
  pushOpen();
  return { lines, curves, closed };
}

class UnionFind {
  p: Int32Array;
  constructor(n: number) {
    this.p = new Int32Array(n);
    for (let i = 0; i < n; i++) this.p[i] = i;
  }
  find(i: number): number {
    const p = this.p;
    while (p[i] !== i) { p[i] = p[p[i]]; i = p[i]; }
    return i;
  }
  union(a: number, b: number): boolean {
    const x = this.find(a), y = this.find(b);
    if (x === y) return false;
    this.p[x] = y;
    return true;
  }
}

/** Angular union of arcs on one circle, radians covered. */
function arcCoverage(arcs: Arc[]): number {
  const iv: [number, number][] = [];
  for (const a of arcs) {
    let s = a.from % (2 * Math.PI);
    if (s < 0) s += 2 * Math.PI;
    const e = s + a.sweep;
    if (e > 2 * Math.PI) { iv.push([s, 2 * Math.PI], [0, e - 2 * Math.PI]); } else iv.push([s, e]);
  }
  iv.sort((p, q) => p[0] - q[0]);
  let total = 0, cs = -1, ce = -1;
  for (const [s, e] of iv) {
    if (s > ce) { if (ce > cs) total += ce - cs; cs = s; ce = e; } else if (e > ce) ce = e;
  }
  if (ce > cs) total += ce - cs;
  return total;
}

// ── footprint tracing ───────────────────────────────────────────────────────

interface Footprint { outline: Vec2[]; areaPt2: number }

/** Part of segment ab inside the box (Liang–Barsky), or null. */
function clipSegment(a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): Vec2[] | null {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  const edges: [number, number][] = [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]];
  for (const [p, q] of edges) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  if (t1 - t0 <= 1e-9) return null;
  return [{ x: a.x + t0 * dx, y: a.y + t0 * dy }, { x: a.x + t1 * dx, y: a.y + t1 * dy }];
}

/**
 * Rasterise the strokes, fill holes smaller than `holeMaxPt2` (allowing up to 1.85×
 * for compact rectangular furniture spans <= `compactShortSpanPt` such as kitchen
 * islands or dining booths while keeping circular rotunda rings hollow), and follow
 * the outer edge of the largest solid. Returns the outline in page points.
 * `closers` are lines that close a piece drawn open against them (wall faces: the
 * back edge of a piece standing at a wall is often the wall's own face).
 */
function traceFootprint(strokes: Stroke[], res: number, holeMaxPt2: number, compactShortSpanPt = 0, closers: { a: Vec2; b: Vec2 }[] = []): Footprint | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) {
    x0 = Math.min(x0, s.bb[0]); y0 = Math.min(y0, s.bb[1]);
    x1 = Math.max(x1, s.bb[2]); y1 = Math.max(y1, s.bb[3]);
  }
  const pad = 3;
  const W = Math.ceil((x1 - x0) / res) + 2 * pad + 1;
  const H = Math.ceil((y1 - y0) / res) + 2 * pad + 1;
  if (W * H > 4_000_000) return null;
  const grid = new Uint8Array(W * H); // 1 = ink/solid, 2 = outside
  const gx = (x: number) => Math.floor((x - x0) / res) + pad;
  const gy = (y: number) => Math.floor((y - y0) / res) + pad;
  const mark = (cx: number, cy: number) => {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const X = cx + dx, Y = cy + dy;
      if (X >= 0 && Y >= 0 && X < W && Y < H) grid[Y * W + X] = 1;
    }
  };
  for (const s of strokes) {
    for (const line of s.lines) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        const n = Math.max(1, Math.ceil(dist(a, b) / (res * 0.5)));
        for (let k = 0; k <= n; k++) mark(gx(a.x + ((b.x - a.x) * k) / n), gy(a.y + ((b.y - a.y) * k) / n));
      }
    }
  }
  for (const c of closers) {
    const cl = clipSegment(c.a, c.b, x0 - res, y0 - res, x1 + res, y1 + res);
    if (!cl) continue;
    const n = Math.max(1, Math.ceil(dist(cl[0], cl[1]) / (res * 0.5)));
    for (let k = 0; k <= n; k++) mark(gx(cl[0].x + ((cl[1].x - cl[0].x) * k) / n), gy(cl[0].y + ((cl[1].y - cl[0].y) * k) / n));
  }
  // Outside: flood from the border through empty cells.
  const q = new Int32Array(W * H);
  let qh = 0, qt = 0;
  for (let x = 0; x < W; x++) { q[qt++] = x; q[qt++] = (H - 1) * W + x; }
  for (let y = 0; y < H; y++) { q[qt++] = y * W; q[qt++] = y * W + W - 1; }
  for (let i = 0; i < qt; i++) grid[q[i]] = grid[q[i]] === 0 ? 2 : grid[q[i]];
  qt = 0;
  for (let i = 0; i < W * H; i++) if (grid[i] === 2) q[qt++] = i;
  while (qh < qt) {
    const i = q[qh++];
    const x = i % W, y = (i / W) | 0;
    if (x > 0 && grid[i - 1] === 0) { grid[i - 1] = 2; q[qt++] = i - 1; }
    if (x < W - 1 && grid[i + 1] === 0) { grid[i + 1] = 2; q[qt++] = i + 1; }
    if (y > 0 && grid[i - W] === 0) { grid[i - W] = 2; q[qt++] = i - W; }
    if (y < H - 1 && grid[i + W] === 0) { grid[i + W] = 2; q[qt++] = i + W; }
  }
  // Holes: small ones become solid; large ones (rings drawn around nothing) stay open.
  const holeMaxCells = holeMaxPt2 / (res * res);
  for (let i = 0; i < W * H; i++) {
    if (grid[i] !== 0) continue;
    qh = 0; qt = 0;
    q[qt++] = i;
    grid[i] = 3;
    let hxMin = i % W;
    let hxMax = hxMin;
    let hyMin = (i / W) | 0;
    let hyMax = hyMin;
    while (qh < qt) {
      const j = q[qh++];
      const x = j % W, y = (j / W) | 0;
      if (x < hxMin) hxMin = x;
      if (x > hxMax) hxMax = x;
      if (y < hyMin) hyMin = y;
      if (y > hyMax) hyMax = y;
      if (x > 0 && grid[j - 1] === 0) { grid[j - 1] = 3; q[qt++] = j - 1; }
      if (x < W - 1 && grid[j + 1] === 0) { grid[j + 1] = 3; q[qt++] = j + 1; }
      if (y > 0 && grid[j - W] === 0) { grid[j - W] = 3; q[qt++] = j - W; }
      if (y < H - 1 && grid[j + W] === 0) { grid[j + W] = 3; q[qt++] = j + W; }
    }
    const shortSpanPt = Math.min(hxMax - hxMin + 1, hyMax - hyMin + 1) * res;
    const effectiveMaxCells =
      compactShortSpanPt > 0 && shortSpanPt <= compactShortSpanPt ? holeMaxCells * 1.85 : holeMaxCells;
    const fill = qt <= effectiveMaxCells ? 1 : 4;
    for (let k = 0; k < qt; k++) grid[q[k]] = fill;
  }
  // Largest solid component (4-connected over 1s).
  const comp = new Int32Array(W * H).fill(-1);
  let bestId = -1, bestSize = 0, id = 0, solidCells = 0;
  for (let i = 0; i < W * H; i++) {
    if (grid[i] !== 1 || comp[i] >= 0) continue;
    qh = 0; qt = 0;
    q[qt++] = i;
    comp[i] = id;
    while (qh < qt) {
      const j = q[qh++];
      const x = j % W, y = (j / W) | 0;
      const nb = [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, y > 0 ? j - W : -1, y < H - 1 ? j + W : -1];
      for (const k of nb) if (k >= 0 && grid[k] === 1 && comp[k] < 0) { comp[k] = id; q[qt++] = k; }
    }
    solidCells += qt;
    if (qt > bestSize) { bestSize = qt; bestId = id; }
    id++;
  }
  if (bestId < 0) return null;
  // Follow the outer edge of the best component (Moore neighbourhood, clockwise).
  let start = -1;
  for (let i = 0; i < W * H; i++) if (comp[i] === bestId) { start = i; break; }
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H && comp[y * W + x] === bestId;
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const sx = start % W, sy = (start / W) | 0;
  const path: Vec2[] = [];
  let cx = sx, cy = sy, dir = 7;
  for (let steps = 0; steps < 4 * (W + H) * 8; steps++) {
    path.push({ x: x0 + (cx - pad + 0.5) * res, y: y0 + (cy - pad + 0.5) * res });
    let found = false;
    for (let k = 0; k < 8; k++) {
      const d = (dir + 6 + k) % 8; // start looking back-left of the last move
      const nx = cx + dirs[d][0], ny = cy + dirs[d][1];
      if (inside(nx, ny)) { cx = nx; cy = ny; dir = d; found = true; break; }
    }
    if (!found || (cx === sx && cy === sy)) break;
  }
  if (path.length < 3) return null;
  const outline = simplify([...path, path[0]], res * 0.75).slice(0, -1);
  if (outline.length < 3) return null;
  return { outline, areaPt2: solidCells * res * res };
}

// ── kinds ──────────────────────────────────────────────────────────────────

const SCREEN_LABEL = /\btv\b|screen|[eé]cran|monitor|display|advert|signage/i;

/**
 * What a piece most likely is, from its layer family, label, size and drawing.
 * `busy` is ink per outline length: about 1–2 for a plain outline (tables,
 * counters), more where cushions, arms and seams are drawn (chairs, sofas).
 * Returns null for marks that are not furniture (lines, thin arcs).
 */
export function classifyPiece(
  p: { family: FurnitureFamily; shape: FurnitureShape; widthM: number; depthM: number; busy: number; circularity: number; bandM: number; fill: number; solidity?: number; label?: string; endLines?: number },
  cfg: FurnitureConfig = FURNITURE_DEFAULTS,
): FurnitureKind | null {
  const { family, shape, widthM: w, depthM: d, busy, circularity, bandM, fill, label } = p;
  const solidity = p.solidity ?? 1;
  const thin = d < 0.15 || bandM < 0.12;
  if (family === 'plant') return 'plant';
  if (family === 'sanitary') return thin && d < 0.06 ? null : 'sanitary';
  if (family === 'equipment') return 'equipment';
  if (family === 'joinery') return thin ? null : 'joinery';
  if (family === 'fixture') return null;
  if (label && SCREEN_LABEL.test(label)) return 'screen';
  if (thin) return null; // single lines and thin arcs: floor marks, barriers, outlines
  if (shape === 'round') {
    if (busy > 3 || circularity < 0.95) return w <= 1.2 ? 'seat' : 'sofa';
    if (w < 0.6) return 'side-table';
    return w <= cfg.tableMaxM ? 'table' : null;
  }
  if (w <= 1.1) return busy >= 2.2 ? 'seat' : w <= 0.7 ? 'side-table' : 'table';
  if (shape === 'free' && solidity >= 0.92 && busy < 2.2) return w <= 1.8 ? 'table' : 'desk'; // overlapping round tops, rounded tables
  if (shape === 'curved' || shape === 'l-shape' || (shape === 'free' && fill < 0.78)) {
    // Long bands and L shapes: sofas and benches, unless drawn as a bare outline wider than a seat.
    if (busy >= 1.2 && bandM >= 0.35 && bandM <= 1.2) return 'sofa';
    return bandM <= 0.9 ? 'desk' : 'table';
  }
  // Beds wider than a sofa is deep; at sofa depth (up to 1.05 m) a cushioned piece reads as a sofa.
  if (w >= 1.85 && w <= 2.3 && d > 1.05 && d <= 2.1 && busy >= 1.6 && fill >= 0.75) return 'bed';
  // A bed-sized rectangle with a line across one end (pillows, a folded cover) is a bed,
  // single ones included; sofas carry their back along the long side, tables nothing.
  if (w >= 1.85 && w <= 2.3 && d >= 0.8 && d <= 2.1 && (p.endLines ?? 0) >= 1 && fill >= 0.8 && busy < 2.2) return 'bed';
  if (d >= 0.6 && d <= 1.25 && busy >= 2.2) return 'sofa';
  if (w > 4.2) return d >= 0.4 && d <= 1.2 && w <= 8 ? 'desk' : null;
  return d <= 0.9 ? 'desk' : 'table';
}

// ── main ────────────────────────────────────────────────────────────────────

/** The layer reported for pieces read from a drawing without layers. */
const BROAD_LAYER = '__broad__';
/** Separate strokes in one 12 cm cell beyond which the cell is texture (hatching, stipple), not a symbol. */
const DENSE_CELL_STROKES = 300;
/** A floor plan is at least a room across: below this (metres, at the scale given) the sheet is not read layer-free. */
const MIN_PLAN_EXTENT_M = 4;

/** Suggested height of a 3D stand-in by kind, metres. */
export const KIND_HEIGHT: Record<FurnitureKind, number> = {
  seat: 0.45,
  sofa: 0.45,
  table: 0.74,
  'side-table': 0.5,
  desk: 0.75,
  bed: 0.5,
  storage: 1.2,
  plant: 1.2,
  screen: 0.7,
  sanitary: 0.45,
  equipment: 1.2,
  joinery: 0.9,
  unknown: 0.6,
};

/**
 * Identical pieces as types with a count: same family, kind, subtype and shape, sizes
 * within 6 cm. Sets each piece's typeId.
 */
export function groupFurnitureTypes(pieces: FurniturePiece[]): FurnitureType[] {
  const types: FurnitureType[] = [];
  const sorted = [...pieces].sort((p, q) => p.family.localeCompare(q.family) || p.kind.localeCompare(q.kind) || (p.subtype ?? '').localeCompare(q.subtype ?? '') || p.shape.localeCompare(q.shape) || p.widthM - q.widthM || p.depthM - q.depthM);
  for (const p of sorted) {
    const t = types.find((ty) => ty.family === p.family && ty.kind === p.kind && ty.subtype === p.subtype && ty.shape === p.shape && Math.abs(ty.widthM - p.widthM) <= 0.06 && Math.abs(ty.depthM - p.depthM) <= 0.06);
    if (t) {
      t.pieceIds.push(p.id);
      t.count++;
      p.typeId = t.id;
    } else {
      const id = `ft_${types.length + 1}`;
      types.push({
        id,
        family: p.family,
        kind: p.kind,
        ...(p.subtype ? { subtype: p.subtype } : {}),
        ...(p.room ? { room: p.room } : {}),
        ...(p.sourceMode ? { sourceMode: p.sourceMode } : {}),
        ...(p.customModel ? { customModel: true } : {}),
        shape: p.shape,
        layer: p.layer,
        widthM: p.widthM,
        depthM: p.depthM,
        count: 1,
        pieceIds: [p.id],
      });
      p.typeId = id;
    }
  }
  return types;
}

export function detectFurniture(
  input: {
    vectors: MuVector[];
    /** Dense plots can omit chair detail from the general symbol reader. */
    benchVectors?: readonly MuVector[];
    scaleMmPerPt: number;
    within?: Bounds | null;
    texts?: FurnitureText[];
    walls?: FacingWall[];
    claimedVectorIds?: ReadonlySet<string> | readonly string[];
    mode?: 'auto' | 'layered' | 'broad';
    /**
     * How a drawing without furniture layers is read. 'reader' (default): residual
     * linework, plain rules, the trained model and the symbol grammar
     * (furniture-residual.ts, furniture-symbol-reader.ts). 'rules': the symbol grammar
     * alone, on unclaimed vectors (collectBroadCandidateVectors, acceptBroadCandidate).
     */
    broad?: 'reader' | 'rules';
    /** Doors, where known (hinge and leaf length in points): their swing arcs are set aside. */
    doors?: { hinge?: Vec2; leafPt?: number }[];
    reader?: Partial<SymbolReaderConfig>;
    /**
     * Space-first reading (furniture-spaces.ts): each named space's own furniture, traced
     * from any layer. On by default when the mode is 'auto'; the explicit 'layered' and
     * 'broad' modes (training data, audits) read as before.
     */
    spaces?: boolean;
    roomVision?: boolean;
  },
  cfg: FurnitureConfig = FURNITURE_DEFAULTS,
  probe?: FurnitureProbe,
): FurnitureResult {
  const t0 = Date.now();
  const mPerPt = input.scaleMmPerPt / 1000;
  const pt = (m: number) => m / mPerPt;
  const within = input.within ?? null;
  const layers = new Set<string>();
  const mode = input.mode ?? 'auto';
  const claimedSet = input.claimedVectorIds
    ? input.claimedVectorIds instanceof Set
      ? input.claimedVectorIds
      : new Set(input.claimedVectorIds)
    : undefined;

  // Precompute structural wall centerlines for wall-crossing / multi-stall isolation guards.
  const rawWalls = (input.walls ?? [])
    .filter((w) => dist(w.a, w.b) >= pt(0.35))
    .map((w) => ({ a: w.a, b: w.b, x0: Math.min(w.a.x, w.b.x), y0: Math.min(w.a.y, w.b.y), x1: Math.max(w.a.x, w.b.x), y1: Math.max(w.a.y, w.b.y) }));
  const segMid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const segCrossesWall = (a: Vec2, b: Vec2): boolean => {
    const clearPt = pt(0.08);
    const sx0 = Math.min(a.x, b.x), sx1 = Math.max(a.x, b.x), sy0 = Math.min(a.y, b.y), sy1 = Math.max(a.y, b.y);
    for (const w of rawWalls) {
      if (w.x1 < sx0 || w.x0 > sx1 || w.y1 < sy0 || w.y0 > sy1) continue; // boxes apart: cannot cross
      if (!segsIntersect(a, b, w.a, w.b)) continue;
      if (segDist2(a, w.a, w.b) > clearPt * clearPt && segDist2(b, w.a, w.b) > clearPt * clearPt) {
        return true;
      }
    }
    return false;
  };
  const distinctWallsCrossed = (loops: Vec2[][]): number => {
    const clearPt = pt(0.08);
    let count = 0;
    let lx0 = Infinity, ly0 = Infinity, lx1 = -Infinity, ly1 = -Infinity;
    for (const l of loops) for (const q of l) { if (q.x < lx0) lx0 = q.x; if (q.x > lx1) lx1 = q.x; if (q.y < ly0) ly0 = q.y; if (q.y > ly1) ly1 = q.y; }
    for (const w of rawWalls) {
      if (w.x1 < lx0 || w.x0 > lx1 || w.y1 < ly0 || w.y0 > ly1) continue; // boxes apart: cannot cross
      let sidePos = false;
      let sideNeg = false;
      let crosses = false;
      for (const l of loops) {
        for (let i = 1; i < l.length; i++) {
          const p = l[i - 1], q = l[i];
          if (segsIntersect(p, q, w.a, w.b)) crosses = true;
          const cross = (w.b.x - w.a.x) * (p.y - w.a.y) - (w.b.y - w.a.y) * (p.x - w.a.x);
          const d2 = segDist2(p, w.a, w.b);
          if (d2 > clearPt * clearPt) {
            if (cross > 0) sidePos = true;
            else if (cross < 0) sideNeg = true;
          }
        }
      }
      if (crosses && sidePos && sideNeg) {
        count++;
        if (count >= 2) return count;
      }
    }
    return count;
  };

  // 1. Strokes on furniture layers (unless forced to broad-only).
  const strokes: Stroke[] = [];
  const arcs: Arc[] = [];
  const zoneStrokes = new Set<number>();
  const ingestVector = (v: MuVector, layer: string, family: FurnitureFamily, sourceMode: 'layer' | 'broad') => {
    const b = v.bounds;
    if (within && (b[2] < within[0] || b[0] > within[2] || b[3] < within[1] || b[1] > within[3])) return;
    const spanPt = Math.max(b[2] - b[0], b[3] - b[1]);
    if (spanPt > pt(cfg.maxPieceM)) return;
    // Sanitary / plumbing single vectors larger than a full bathtub are shared piping runs, never one fixture.
    if (family === 'sanitary' && spanPt > pt(2.2)) return;
    const f = flatten(v);
    if (!f.lines.length) return;
    // a residual stroke's `layer` is its pen: report the CAD layer it came from, if any
    const residual = typeof (v as Partial<ResidualVector>).sourceVectorId === 'string';
    const cadLayer = residual ? (v as ResidualVector).sourceLayer : v.layer;
    if (cadLayer) layers.add(cadLayer);
    let len = 0;
    for (const l of f.lines) for (let i = 1; i < l.length; i++) len += dist(l[i - 1], l[i]);
    const s = strokes.length;
    strokes.push({ v, layer, ...(residual ? { cadLayer: cadLayer ?? BROAD_LAYER } : {}), family, sourceMode, lines: f.lines, closed: f.closed, curves: f.curves, bb: b, len });
    if (rawWalls.length && distinctWallsCrossed(f.lines) >= 2) {
      zoneStrokes.add(s);
    }
    // circle arcs (table tops, rugs and zone circles)
    for (const c of f.curves) {
      const samples = [0, 0.25, 0.5, 0.75, 1].map((t) => bez(c.p0, c.p1, c.p2, c.p3, t));
      const fit = fitCircle(samples);
      if (!fit || fit.r < pt(0.15) || fit.r > pt(4) || fit.err > fit.r * 0.02 + pt(0.003)) continue;
      const a0 = Math.atan2(c.p0.y - fit.c.y, c.p0.x - fit.c.x);
      const a1 = Math.atan2(c.p3.y - fit.c.y, c.p3.x - fit.c.x);
      const am = Math.atan2(samples[2].y - fit.c.y, samples[2].x - fit.c.x);
      const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      let sweep = norm(a1 - a0);
      const mid = norm(am - a0);
      let from = a0;
      if (mid > sweep) { from = a1; sweep = norm(a0 - a1); }
      if (sweep > 1e-3) arcs.push({ s, c: fit.c, r: fit.r, from, sweep });
    }
    // big closed outlines with few corners: rugs and zone outlines (never drop beds or conference tables)
    for (const loop of f.closed) {
      if (loop.length <= 25 && f.lines.length === 1) {
        const areaM2 = polygonArea(loop) * mPerPt * mPerPt;
        if (areaM2 >= cfg.zoneLoopM2) {
          const box = minAreaRect(convexHull(loop));
          const wM = box.w * mPerPt;
          const dM = box.d * mPerPt;
          const isBedSized = wM <= 2.35 && dM <= 2.25;
          const isTableSized = dM <= 2.15 && wM <= 9.5;
          const isBoardroomTable = dM <= 2.15 && wM >= 2.4 && wM <= 9.5 && wM / Math.max(dM, 0.1) >= 2.0;
          if ((areaM2 >= 6.0 && !isBoardroomTable) || (!isBedSized && !isTableSized)) zoneStrokes.add(s);
        }
      }
    }
  };

  if (mode !== 'broad') {
    for (const v of input.vectors) {
      if (v.sourceRootId || !isFurnitureLayer(v.layer)) continue;
      const layer = v.layer as string;
      ingestVector(v, layer, furnitureFamily(layer), 'layer');
    }
  }

  // A few isolated marks on a furniture layer need not describe the whole
  // sheet. Keep their explicit interpretation and read only the other pens.
  const sparseLayers = mode === 'auto' && strokes.length > 0 && strokes.length <= 8 && input.broad !== 'rules'
    && input.vectors.some(v => !v.sourceRootId && (!v.layer || v.layer === '0'));
  let scene: ResidualScene | null = null;
  let readable = true;
  const overhead: Stroke[] = [];
  if (sparseLayers || mode === 'broad' || (mode !== 'layered' && strokes.length === 0)) {
    if (input.broad === 'rules') {
      const broadVectors = collectBroadCandidateVectors({
        vectors: input.vectors,
        scaleMmPerPt: input.scaleMmPerPt,
        within,
        walls: input.walls,
        claimedVectorIds: claimedSet,
        maxPieceM: cfg.maxPieceM,
        excludedLayerRe: NOT_FURNITURE_LAYER_RE,
      });
      for (const v of broadVectors) {
        ingestVector(v, v.layer ?? BROAD_LAYER, 'furniture', 'broad');
      }
    } else {
      // The linework no other stage explains, one stroke per subpath, its pen as its layer.
      let claimedRoots: Set<string> | undefined;
      if (claimedSet) {
        claimedRoots = new Set<string>();
        for (const id of claimedSet) claimedRoots.add(String(id).split(':')[0]);
      }
      // A sheet whose whole drawing is smaller than a room, at the scale given, is no floor
      // plan at that scale (a detail, a view, or a scale read wrong): nothing to read.
      let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
      if (within) [sx0, sy0, sx1, sy1] = within;
      else for (const v of input.vectors) {
        const b = v.bounds;
        if (b[0] < sx0) sx0 = b[0]; if (b[1] < sy0) sy0 = b[1]; if (b[2] > sx1) sx1 = b[2]; if (b[3] > sy1) sy1 = b[3];
      }
      readable = Math.max(sx1 - sx0, sy1 - sy0) * mPerPt >= MIN_PLAN_EXTENT_M;
      if (readable) scene = residualScene(
        {
          vectors: input.vectors,
          scaleMmPerPt: input.scaleMmPerPt,
          within,
          texts: input.texts,
          walls: input.walls,
          claimedVectorIds: claimedRoots,
          doors: input.doors,
          skipLayer: (layer) => NOT_FURNITURE_LAYER_RE.test(layer) || (sparseLayers && isFurnitureLayer(layer)),
        },
        { ...RESIDUAL_DEFAULTS, maxPieceM: cfg.maxPieceM },
      );
      for (const v of scene?.strokes ?? []) ingestVector(v, v.layer ?? BROAD_LAYER, 'furniture', 'broad');
      // Dashed outlines join no piece; one drawn inside a piece is its overhead part, and
      // a big dashed ring is an overhead feature of its own (a canopy, a bulkhead): a zone.
      for (const v of scene?.dashed ?? []) {
        const f = flatten(v);
        if (f.closed.length) overhead.push({ v, layer: v.layer ?? BROAD_LAYER, family: 'furniture', sourceMode: 'broad', lines: f.lines, closed: f.closed, curves: f.curves, bb: v.bounds, len: 0 });
        const bw = v.bounds[2] - v.bounds[0], bh = v.bounds[3] - v.bounds[1];
        if (f.curves.length >= 2 && Math.min(bw, bh) >= pt(cfg.zoneCircleM) && Math.max(bw, bh) <= Math.min(bw, bh) * 1.25) {
          const at = strokes.length;
          ingestVector(v, v.layer ?? BROAD_LAYER, 'furniture', 'broad');
          if (strokes.length > at) zoneStrokes.add(at);
        }
      }
    }
  }

  // 2. Circles from arcs: zones (rugs, platforms) are set aside; table tops are kept for step 4.
  const tolC = pt(0.03), tolR = pt(0.02);
  const circles: { c: Vec2; r: number; arcs: Arc[] }[] = [];
  const cellKey = (p: Vec2) => `${Math.round(p.x / tolC)},${Math.round(p.y / tolC)}`;
  const byCell = new Map<string, number[]>();
  for (const a of [...arcs].sort((p, q) => p.r - q.r)) {
    const kx = Math.round(a.c.x / tolC), ky = Math.round(a.c.y / tolC);
    let hit = -1;
    for (let dx = -1; dx <= 1 && hit < 0; dx++) for (let dy = -1; dy <= 1 && hit < 0; dy++) {
      for (const ci of byCell.get(`${kx + dx},${ky + dy}`) ?? []) {
        const c = circles[ci];
        if (Math.abs(c.r - a.r) <= tolR && dist(c.c, a.c) <= tolC) { hit = ci; break; }
      }
    }
    if (hit < 0) {
      hit = circles.length;
      circles.push({ c: a.c, r: a.r, arcs: [] });
      const k = cellKey(a.c);
      byCell.set(k, [...(byCell.get(k) ?? []), hit]);
    }
    circles[hit].arcs.push(a);
  }
  const strokeOnlyArcsOf = (c: { arcs: Arc[] }) => {
    const ids = new Set(c.arcs.map((a) => a.s));
    // a stroke counts as part of the circle only when all its curves lie on it
    return [...ids].filter((s) => arcs.filter((a) => a.s === s).every((a) => c.arcs.includes(a)));
  };
  const tableTops: { c: Vec2; r: number; strokes: number[] }[] = [];
  for (const c of circles) {
    const cover = arcCoverage(c.arcs);
    const d = 2 * c.r * mPerPt;
    const own = strokeOnlyArcsOf(c);
    // Zones must be (nearly) whole circles; a table top may be trimmed where chairs are drawn over it.
    if (d >= cfg.zoneCircleM && cover >= (300 * Math.PI) / 180) own.forEach((s) => zoneStrokes.add(s));
    else if (d >= cfg.tableMinM && d <= cfg.tableMaxM && cover >= (240 * Math.PI) / 180) tableTops.push({ c: c.c, r: c.r, strokes: own });
  }

  // 3. Touching strokes on the same layer form pieces.
  const n = strokes.length;
  const uf = new UnionFind(n);
  const touch = pt(cfg.touchM), touch2 = touch * touch;
  const cell = Math.max(pt(0.12), touch * 3);
  const segIndex = new Map<string, { s: number; a: Vec2; b: Vec2 }[]>();
  for (let s = 0; s < n; s++) {
    if (zoneStrokes.has(s)) continue;
    for (const line of strokes[s].lines) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        const xa = Math.floor((Math.min(a.x, b.x) - touch) / cell), xb = Math.floor((Math.max(a.x, b.x) + touch) / cell);
        const ya = Math.floor((Math.min(a.y, b.y) - touch) / cell), yb = Math.floor((Math.max(a.y, b.y) + touch) / cell);
        if ((xb - xa + 1) * (yb - ya + 1) > 400) continue;
        for (let x = xa; x <= xb; x++) for (let y = ya; y <= yb; y++) {
          const k = `${x},${y}`;
          let arr = segIndex.get(k);
          if (!arr) segIndex.set(k, (arr = []));
          arr.push({ s, a, b });
        }
      }
    }
  }
  const edges = new Set<number>();
  let textureCells = 0;
  for (const arr of segIndex.values()) {
    if (arr.length < 2) continue;
    // a cell's segments come stroke by stroke: pair the strokes, not every two segments
    const runs: { s: number; from: number; to: number }[] = [];
    for (let i = 0; i < arr.length; ) {
      let j = i + 1;
      while (j < arr.length && arr[j].s === arr[i].s) j++;
      runs.push({ s: arr[i].s, from: i, to: j });
      i = j;
    }
    if (runs.length < 2) continue;
    // More separate strokes than any symbol packs into a hand's width: hatching, stipple
    // or a sheet read at the wrong scale. It joins nothing.
    if (runs.length > DENSE_CELL_STROKES) { textureCells++; continue; }
    for (let g = 0; g < runs.length; g++) {
      const P = runs[g];
      // Fixtures in adjoining stalls stay apart: no join across a wall. Only sanitary layers and
      // layer-free linework need it; on furniture and equipment layers it split whole pieces
      // (a conveyor's 60 slats) wherever the wall reader took their own long lines for a wall.
      const guarded = strokes[P.s].family === 'sanitary' || strokes[P.s].sourceMode === 'broad';
      for (let h = g + 1; h < runs.length; h++) {
        const O = runs[h];
        if (strokes[O.s].layer !== strokes[P.s].layer) continue;
        const key = P.s < O.s ? P.s * n + O.s : O.s * n + P.s;
        if (edges.has(key)) continue;
        let joined = false;
        for (let i = P.from; i < P.to && !joined; i++) {
          const p = arr[i];
          for (let j = O.from; j < O.to; j++) {
            const o = arr[j];
            if (segSeg2(p.a, p.b, o.a, o.b) <= touch2 && !(guarded && segCrossesWall(segMid(p.a, p.b), segMid(o.a, o.b)))) { joined = true; break; }
          }
        }
        if (joined) {
          edges.add(key);
          uf.union(P.s, O.s);
        }
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let s = 0; s < n; s++) {
    if (zoneStrokes.has(s)) continue;
    const r = uf.find(s);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = []));
    g.push(s);
  }

  // 4. Split chairs from round or rectangular table tops they are pulled up to.
  let splitSets = 0;
  const pieces: number[][] = [];
  const splitTopSet = new Set<number[]>();
  const splitTopPoly = new Map<number[], Vec2[]>();
  const splitChairSet = new Set<number[]>();
  const repeatedSeats = new Set<number[]>();
  const topsByStroke = new Map<number, number>();
  tableTops.forEach((t, i) => t.strokes.forEach((s) => topsByStroke.set(s, i)));
  for (const g of groups.values()) {
    const seats = separateSeatRun(g, strokes, mPerPt);
    if (seats) {
      splitSets++;
      for (const ids of seats) repeatedSeats.add(ids);
      pieces.push(...seats);
      continue;
    }
    const tops = [...new Set(g.map((s) => topsByStroke.get(s)).filter((t): t is number => t !== undefined))];
    if (!tops.length || g.length < 3) {
      const rectSplit = findRectTableTops(g, strokes, edges, n, mPerPt);
      if (rectSplit) {
        splitSets++;
        splitTopSet.add(rectSplit.tableParts);
        splitTopPoly.set(rectSplit.tableParts, rectSplit.tablePoly);
        for (const ch of rectSplit.chairParts) splitChairSet.add(ch);
        pieces.push(rectSplit.tableParts, ...rectSplit.chairParts);
      } else {
        pieces.push(g);
      }
      continue;
    }
    const topStrokes = new Set(tops.flatMap((t) => tableTops[t].strokes));
    const rest = g.filter((s) => !topStrokes.has(s));
    const local = new UnionFind(n);
    const inRest = new Set(rest);
    for (const key of edges) {
      const a = Math.floor(key / n), b = key % n;
      if (inRest.has(a) && inRest.has(b)) local.union(a, b);
    }
    const parts = new Map<number, number[]>();
    for (const s of rest) {
      const r = local.find(s);
      let arr = parts.get(r);
      if (!arr) parts.set(r, (arr = []));
      arr.push(s);
    }
    const extentM = (ids: number[]) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const s of ids) { const b = strokes[s].bb; x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
      return { m: Math.max(x1 - x0, y1 - y0) * mPerPt, c: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } };
    };
    const big: number[][] = [];
    const tableParts: number[] = [...topStrokes];
    for (const ids of parts.values()) {
      const e = extentM(ids);
      const insideTop = tops.some((t) => dist(e.c, tableTops[t].c) < tableTops[t].r * 0.8);
      if (insideTop || e.m < cfg.minPieceM) tableParts.push(...ids); // centrepieces and marks stay with the table
      else big.push(ids);
    }
    if (big.length >= 1) {
      splitSets++;
      splitTopSet.add(tableParts);
      for (const ch of big) splitChairSet.add(ch);
      pieces.push(tableParts, ...big);
    } else pieces.push(g);
  }

  // Pieces lying inside a table top (an inner ring, a centrepiece) belong to that table.
  const pieceBox = (ids: number[]) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of ids) { const b = strokes[s].bb; x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1]); x1 = Math.max(x1, b[2]); y1 = Math.max(y1, b[3]); }
    return { c: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, size: Math.max(x1 - x0, y1 - y0) };
  };
  for (const top of tableTops) {
    const host = pieces.findIndex((ids) => ids.includes(top.strokes[0]));
    if (host < 0) continue;
    for (let i = pieces.length - 1; i >= 0; i--) {
      if (i === host || !pieces[i].length) continue;
      const b = pieceBox(pieces[i]);
      if (dist(b.c, top.c) < top.r * 0.8 && b.size < top.r * 1.8) {
        pieces[host].push(...pieces[i]);
        pieces[i] = [];
      }
    }
  }

  // 5. Footprints, sub-parts, kinds and types.
  const closers = scene ? scene.wallFaces : [];
  const closersNear = (x0: number, y0: number, x1: number, y1: number) => {
    const m = pt(cfg.rasterM) * 2;
    return closers.filter((c) => Math.max(c.a.x, c.b.x) >= x0 - m && Math.min(c.a.x, c.b.x) <= x1 + m && Math.max(c.a.y, c.b.y) >= y0 - m && Math.min(c.a.y, c.b.y) <= y1 + m);
  };
  const res = pt(cfg.rasterM);
  const holeMax = pt(1) * pt(1) * cfg.holeMaxM2;
  const texts = input.texts ?? [];
  const wallFaces = (input.walls ?? []).map((w) => ({ a: w.a, b: w.b, half: (w.t && w.t > 0 ? w.t : pt(0.15)) / 2 }));
  const nearWall = (c: Vec2, wM: number, dM: number) => {
    const tol = pt(Math.max(wM, dM) / 2 + 0.35);
    return wallFaces.some((w) => segDist2(c, w.a, w.b) <= (w.half + tol) ** 2);
  };
  let dropped = 0;
  interface Measured {
    ids: number[];
    layer: string;
    cadLayer?: string;
    family: FurnitureFamily;
    sourceMode: 'layer' | 'broad';
    outline: Vec2[];
    isTop: boolean;
    hasSplitChairs: boolean;
    wasSplitChair: boolean;
    areaM2: number;
    perimM: number;
    inkM: number;
  }
  const measured: Measured[] = [];
  for (const ids of pieces) {
    if (!ids.length) continue;
    const ss = ids.map((s) => strokes[s]);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const s of ss) { x0 = Math.min(x0, s.bb[0]); y0 = Math.min(y0, s.bb[1]); x1 = Math.max(x1, s.bb[2]); y1 = Math.max(y1, s.bb[3]); }
    const extent = Math.max(x1 - x0, y1 - y0) * mPerPt;
    if (extent < cfg.minPieceM || extent > (splitTopSet.has(ids) ? 9.5 : cfg.maxPieceM)) { dropped++; continue; }
    // A table top (often trimmed where chairs are drawn over it) is its own circle.
    const idSet = new Set(ids);
    const top = tableTops.find((t) => t.strokes.length && t.strokes.every((s) => idSet.has(s)) && Math.max(x1 - x0, y1 - y0) <= t.r * 2 * 1.15);
    const rectTopPoly = splitTopPoly.get(ids);
    const fp = top
      ? { outline: Array.from({ length: 40 }, (_, k) => ({ x: top.c.x + top.r * Math.cos((k / 40) * 2 * Math.PI), y: top.c.y + top.r * Math.sin((k / 40) * 2 * Math.PI) })), areaPt2: Math.PI * top.r * top.r }
      : rectTopPoly
        ? { outline: rectTopPoly, areaPt2: polygonArea(rectTopPoly) }
        : traceFootprint(ss, res, holeMax, pt(2.15), closers.length ? closersNear(x0, y0, x1, y1) : []);
    if (!fp) { dropped++; continue; }
    let perim = 0;
    for (let i = 0; i < fp.outline.length; i++) perim += dist(fp.outline[i], fp.outline[(i + 1) % fp.outline.length]);
    measured.push({
      ids,
      layer: ss[0].layer,
      ...(ss[0].cadLayer ? { cadLayer: ss[0].cadLayer } : {}),
      family: ss[0].family,
      sourceMode: ss[0].sourceMode,
      outline: fp.outline,
      isTop: !!top || splitTopSet.has(ids),
      hasSplitChairs: splitTopSet.has(ids),
      wasSplitChair: splitChairSet.has(ids),
      areaM2: fp.areaPt2 * mPerPt * mPerPt,
      perimM: perim * mPerPt,
      inkM: ss.reduce((sum, st) => sum + st.len, 0) * mPerPt,
    });
  }

  // A piece drawn wholly inside another (loose cushions inside a sofa outline, a
  // drawer front inside a cabinet) is part of it.
  for (let i = measured.length - 1; i >= 0; i--) {
    const a = measured[i];
    const host = measured.find((b) => b !== a && b.layer === a.layer && b.areaM2 > a.areaM2 && a.outline.every((q) => pointInPolygon(q, b.outline)));
    if (!host) continue;
    host.ids.push(...a.ids);
    host.inkM += a.inkM;
    measured.splice(i, 1);
  }

  // Measure every traced piece.
  interface Geo {
    m: Measured;
    hull: Vec2[];
    angle: number;
    widthM: number;
    depthM: number;
    fill: number;
    solidity: number;
    circularity: number;
    corners: number;
    shape: FurnitureShape;
    center: Vec2;
    label?: string;
    busy: number;
    bandM: number;
    memberStrokes: Stroke[];
    memberLines: Vec2[][];
    subParts: PieceSubPart[];
    room: RoomContext;
    segmentCount: number;
    ends: number;
  }
  // Broad reading: a room's name only counts when no wall stands between it and the piece.
  const textsInRoom = (c: Vec2) => {
    const reach = pt(8);
    return texts.filter((t) => {
      const tc = { x: t.x + t.w / 2, y: t.y + t.h / 2 };
      return Math.abs(tc.x - c.x) <= reach && Math.abs(tc.y - c.y) <= reach && !segCrossesWall(c, tc);
    });
  };
  const geos: Geo[] = [];
  for (const m of measured) {
    const hull = convexHull(m.outline);
    const box = minAreaRect(hull);
    const widthM = box.w * mPerPt, depthM = box.d * mPerPt;
    const { areaM2, perimM, inkM } = m;
    if (widthM < cfg.minPieceM || areaM2 < 0.02) { dropped++; continue; }
    const hullArea = polygonArea(hull) * mPerPt * mPerPt;
    const fill = areaM2 / Math.max(1e-6, widthM * depthM);
    const solidity = areaM2 / Math.max(1e-6, hullArea);
    const circularity = (4 * Math.PI * areaM2) / Math.max(1e-6, perimM * perimM);
    let corners = 0;
    const ol = m.outline;
    for (let i = 0; i < ol.length; i++) {
      const a = ol[(i + ol.length - 1) % ol.length], b = ol[i], c = ol[(i + 1) % ol.length];
      const t = Math.abs(Math.atan2((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x), (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)));
      if (t > (50 * Math.PI) / 180 && dist(a, b) * mPerPt > 0.08 && dist(b, c) * mPerPt > 0.08) corners++;
    }
    const shape: FurnitureShape =
      circularity >= 0.8 && widthM / Math.max(depthM, 1e-6) <= 1.2 ? 'round'
        : fill >= 0.82 ? 'rect'
          : solidity < 0.75 && corners >= 5 ? 'l-shape'
            : solidity < 0.75 ? 'curved'
              : 'free';
    const center = polygonCentroid(ol);
    const labelReachM = Math.max(cfg.labelM, widthM / 2 + 0.3);
    const nearLabels = texts
      .filter((t) => dist({ x: t.x + t.w / 2, y: t.y + t.h / 2 }, center) * mPerPt <= labelReachM)
      .sort((p, q) => dist({ x: p.x + p.w / 2, y: p.y + p.h / 2 }, center) - dist({ x: q.x + q.w / 2, y: q.y + q.h / 2 }, center));
    // Prefer text labels in the same room (no wall between piece center and text) so adjacent
    // rooms like PRINTER AREA / DOCUMENT ROOM / PANTRY never bleed labels through solid partitions.
    const sameRoomLabel = nearLabels.find((t) => !segCrossesWall(center, { x: t.x + t.w / 2, y: t.y + t.h / 2 }))?.text;
    const zoneLabel = inferSpecializedZoneLabel(center, texts, mPerPt, input.walls);
    const label = sameRoomLabel ?? zoneLabel ?? (rawWalls.length === 0 ? nearLabels[0]?.text : undefined);
    const busy = inkM / Math.max(perimM, 1e-6); // outline only ≈ 1–2; cushions, arms, seams > 2
    const bandM = (2 * areaM2) / Math.max(perimM, 1e-6); // thickness of a long band (curved sofas)
    const memberStrokes = m.ids.map((s) => strokes[s]);
    // Broad reading: dashed outlines drawn over the piece are its overhead parts.
    let partStrokes = memberStrokes;
    if (m.sourceMode === 'broad' && overhead.length) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const q of ol) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; }
      const over = overhead.filter((st) => st.bb[2] >= x0 && st.bb[0] <= x1 && st.bb[3] >= y0 && st.bb[1] <= y1);
      if (over.length) partStrokes = [...memberStrokes, ...over];
    }
    const subParts = extractSymbolSubParts({
      strokes: partStrokes,
      outline: ol,
      center,
      widthM,
      depthM,
      angle: box.angle,
      mPerPt,
    });
    const room = scene && m.sourceMode === 'broad'
      ? inferRoomContext(center, textsInRoom(center), mPerPt, 7.5)
      : inferRoomContext(center, texts, mPerPt, 4.0, input.walls);
    // Reject merged blobs whose footprint spans across multiple walls (e.g. adjoining toilet stalls).
    if (widthM > 1.4 && distinctWallsCrossed([[...ol, ol[0]]]) >= 2) {
      dropped++;
      continue;
    }
    const memberLines = memberStrokes.flatMap((st) => st.lines);
    const segmentCount = memberStrokes.reduce(
      (sum, st) => sum + st.lines.reduce((acc, ln) => acc + Math.max(0, ln.length - 1), 0),
      0,
    );
    geos.push({
      m, hull, angle: box.angle, widthM, depthM, fill, solidity, circularity, corners, shape, center,
      ...(label ? { label } : {}),
      busy, bandM, memberStrokes, memberLines, subParts, room, segmentCount,
      ends: endLines(memberLines, box.angle, hull, depthM, mPerPt),
    });
  }

  // Broad reading: plain rules and the trained model say which pieces are furniture at
  // all, and of which family (furniture-symbol-reader.ts). Copies of one block share one answer.
  const verdicts = new Map<Geo, SymbolVerdict>();
  if (scene) {
    const broad = geos.filter((g) => g.m.sourceMode === 'broad');
    const symbols: SymbolPiece[] = broad.map((g) => ({
      repeatedSeat: repeatedSeats.has(g.m.ids),
      outline: g.m.outline, hull: g.hull, center: g.center, widthM: g.widthM, depthM: g.depthM, angle: g.angle,
      areaM2: g.m.areaM2, perimM: g.m.perimM, inkM: g.m.inkM, fill: g.fill, solidity: g.solidity, circularity: g.circularity,
      corners: g.corners, busy: g.busy, bandM: g.bandM, shape: g.shape, isTop: g.m.isTop,
      lines: g.memberLines, vectors: g.memberStrokes.map((st) => st.v), pen: g.m.layer,
    }));
    readSymbols(symbols, scene, broad.map((g) => g.label)).forEach((v, i) => verdicts.set(broad[i], v));
  }
  const readerCfg: SymbolReaderConfig = { ...SYMBOL_READER_DEFAULTS, ...(input.reader ?? {}) };

  // The kind the symbol grammar gives a piece, taking it to be of a family.
  const nameOf = (g: Geo, family: FurnitureFamily) => {
    const { m, shape, widthM, depthM, busy, circularity, bandM, fill, solidity, corners, label, room, subParts } = g;
    const baseKind = m.isTop && family === 'furniture'
      ? (widthM < 0.6 ? 'side-table' : 'table')
      : classifyPiece({ family, shape, widthM, depthM, busy, circularity, bandM, fill, solidity, label, endLines: g.ends }, cfg);
    return classifySymbol({
      family,
      shape,
      widthM,
      depthM,
      busy,
      circularity,
      bandM,
      fill,
      solidity,
      corners,
      label,
      room,
      subParts,
      baseKind,
      hasWallBehind: wallFaces.length > 0 && nearWall(g.center, widthM, depthM),
      wasSplitFromTable: m.wasSplitChair,
      isTableTop: m.isTop,
      hasSplitChairs: m.hasSplitChairs,
      segmentCount: g.segmentCount,
    });
  };

  const rawOut: FurniturePiece[] = [];
  const rawLines: Vec2[][][] = [];
  const fingerprints: ReturnType<typeof computeSymbolFingerprint>[] = [];
  const broadRows: BroadPieceRow[] = [];
  let broadKnown = 0, broadCustom = 0;
  for (const g of geos) {
    const { m, shape, widthM, depthM, busy, bandM, fill, solidity, circularity, corners, label, room, subParts, center } = g;
    const ol = m.outline;
    const vectorIds = [...new Set(g.memberStrokes.map((st) => (st.v as Partial<ResidualVector>).sourceVectorId ?? st.v.id))];
    const verdict = verdicts.get(g);
    let family = m.family;
    let named: { kind: FurnitureKind; subtype?: FurnitureSubtype; heightM: number; confidence: number; customModel: boolean } | null;
    if (verdict) {
      // The model's family where it is sure; otherwise the grammar speaks for a plain furniture piece.
      family = verdict.p >= readerCfg.minFamilyP ? verdict.family : 'furniture';
      const cls = verdict.rejected ? null : nameOf(g, family);
      const sureParts = subParts.some((sp) => sp.role === 'cistern' || sp.role === 'pillow' || sp.role === 'x-brace' || sp.role === 'overhead');
      const grammar = !!cls && cls.confidence >= 0.9 && sureParts;
      const labelled = !!label && FURNITURE_WORD_RE.test(label);
      const thin = depthM < 0.15 || bandM < 0.12;
      const decision = decideBroadPiece({ verdict, classified: !!cls, grammar, named: labelled, thin }, readerCfg);
      if (input.roomVision || probe?.broadPieces) {
        const kindByFamily: BroadPieceRow['kindByFamily'] = {};
        for (const fam of ['furniture', 'plant', 'sanitary', 'equipment', 'joinery'] as const) {
          const k = verdict.rejected ? null : nameOf(g, fam);
          kindByFamily[fam] = k ? { kind: k.kind, subtype: k.subtype } : null;
        }
        const ink = new Map<string, number>();
        for (const st of g.memberStrokes) {
          const id = (st.v as Partial<ResidualVector>).sourceVectorId ?? st.v.id;
          ink.set(id, (ink.get(id) ?? 0) + st.len);
        }
        broadRows.push({ center, outline: ol, widthM, depthM, angle: g.angle, shape, vectorIds, vectorInk: vectorIds.map((id) => ink.get(id) ?? 0), pen: m.layer, ...(label ? { label } : {}), verdict, kindByFamily, grammar, named: labelled, thin, decision });
      }
      if (!decision) { dropped++; continue; }
      if (decision === 'custom') {
        // Furniture by the model, but no kind fits: an unknown custom item, built from its own outline.
        named = { kind: 'unknown', heightM: KIND_HEIGHT.unknown, confidence: verdict.p, customModel: true };
        broadCustom++;
      } else {
        named = cls;
        broadKnown++;
      }
    } else {
      named = nameOf(g, family);
    }
    if (!named) { dropped++; continue; }
    const hasArcs = g.memberStrokes.some((st) => st.curves.length > 0);
    fingerprints.push(computeSymbolFingerprint({ lines: g.memberLines, center, widthM, depthM, shape, hasArcs, mPerPt }));
    rawOut.push({
      id: '',
      typeId: '',
      layer: m.cadLayer ?? m.layer,
      family,
      kind: named.kind,
      ...(named.subtype ? { subtype: named.subtype } : {}),
      ...(room ? { room } : {}),
      sourceMode: m.sourceMode,
      confidence: Math.round(named.confidence * 100) / 100,
      ...(verdict ? { furnitureP: Math.round(verdict.p * 100) / 100 } : {}),
      customModel: named.customModel,
      ...(subParts.length ? { subParts } : {}),
      shape,
      outline: ol,
      center,
      widthM: Math.round(widthM * 1000) / 1000,
      depthM: Math.round(depthM * 1000) / 1000,
      angle: g.angle,
      areaM2: Math.round(m.areaM2 * 1000) / 1000,
      heightM: named.heightM,
      ...(label ? { label } : {}),
      vectorIds,
      metrics: { busy: r2(busy), fill: r2(fill), solidity: r2(solidity), circularity: r2(circularity), corners, bandM: r2(bandM) },
    });
    rawLines.push(g.memberLines);
  }
  if (probe?.broadPieces && scene) probe.broadPieces(broadRows);

  // Cluster recurring CAD blocks, propagate strong labels/subtypes, and filter broad noise.
  const clusters = clusterSymbols(fingerprints);
  const clusterBest = new Map<string, FurniturePiece>();
  rawOut.forEach((p, i) => {
    p.clusterCount = clusters[i].clusterCount;
    const cid = clusters[i].clusterId;
    const prev = clusterBest.get(cid);
    if (!prev || (p.confidence ?? 0) > (prev.confidence ?? 0) || (!prev.label && p.label)) {
      clusterBest.set(cid, p);
    }
  });

  const out: FurniturePiece[] = [];
  const outLines: Vec2[][][] = [];
  rawOut.forEach((p, i) => {
    const cid = clusters[i].clusterId;
    const best = clusterBest.get(cid);
    if (best && best !== p && (best.confidence ?? 0) >= 0.8 && (p.confidence ?? 0) < (best.confidence ?? 0)) {
      const sameKindDiffRoom = best.kind === p.kind && !!p.subtype && !!p.room && !!best.room && p.room !== best.room;
      if (!sameKindDiffRoom) {
        p.kind = best.kind;
        p.subtype = best.subtype;
        p.heightM = best.heightM;
        p.confidence = best.confidence;
        p.customModel = best.customModel;
      }
    }
    if (p.sourceMode === 'broad' && !scene && !acceptBroadCandidate({ confidence: p.confidence ?? 0, clusterCount: p.clusterCount ?? 1, label: p.label })) {
      dropped++;
      return;
    }
    p.id = `fp_${out.length + 1}`;
    out.push(p);
    outLines.push(rawLines[i]);
  });

  let roots: Set<string> | undefined;
  if (claimedSet) {
    roots = new Set<string>();
    for (const id of claimedSet) roots.add(String(id).split(':')[0]);
  }

  // 5a. Cupboards drawn with their doors (a box against a wall, its leaves hinged on its
  // front with their swings): whatever a reader took one for (a table, a basin, a chair),
  // it is a wardrobe in a bedroom or by beds, a cupboard elsewhere — and only its box, not
  // the swing in front of it.
  const settled = new Set<number>();
  let cupboardsFixed = 0;
  if (mode === 'auto' && readable) {
    try {
      const cupboards = cupboardsWithDoors({ vectors: input.vectors, mPerPt, within, claimed: roots, walls: input.walls ?? [] });
      if (cupboards.length) {
        const beds = out.filter((p) => p.kind === 'bed').map((p) => p.center);
        for (const f of cupboardFixes(out, cupboards, mPerPt)) {
          const p = out[f.index]!;
          const bedroom = beds.some((b) => Math.hypot(b.x - f.center.x, b.y - f.center.y) <= pt(4))
            || inferRoomContext(f.center, texts, mPerPt) === 'bedroom';
          p.family = 'furniture';
          p.kind = 'storage';
          p.subtype = bedroom ? 'wardrobe' : 'cabinet';
          p.heightM = bedroom ? 2.1 : 1.8;
          p.customModel = true;
          p.confidence = Math.max(p.confidence ?? 0, 0.86);
          p.shape = 'rect';
          p.outline = f.outline;
          p.center = f.center;
          p.widthM = Math.round(f.widthM * 1000) / 1000;
          p.depthM = Math.round(f.depthM * 1000) / 1000;
          p.angle = f.angle;
          // The hinge line gives the actual front, even beside a return wall.
          p.facing = Math.atan2(-f.cupboard.inward.y, -f.cupboard.inward.x);
          p.facingBy = 'door-swing';
          p.areaM2 = Math.round(f.widthM * f.depthM * 1000) / 1000;
          settled.add(f.index);
          cupboardsFixed++;
        }
      }
    } catch {
      // the pieces above stand as they were read
    }
  }

  // 5b. Space-first reading: what each named space should hold, from any layer — desks and
  // task chairs in a workspace, a table with chairs in a meeting room, a counter along a
  // kitchen's wall — where the readers above missed it, and names the arrangement corrects.
  let spaceDiag: FurnitureResult['diagnostics']['spaces'];
  let detectedSpaces: ReadSpace[] | undefined;
  if (mode === 'auto' && input.spaces !== false && readable && texts.length) {
    try {
      const read = readSpaceFurniture({
        vectors: input.vectors,
        texts,
        walls: input.walls ?? [],
        mPerPt,
        within,
        claimed: roots,
        skipLayer: (layer) => NOT_FURNITURE_LAYER_RE.test(layer),
        existing: out.map((p, i) => ({ kind: p.kind, subtype: p.subtype, outline: p.outline, center: p.center, widthM: p.widthM, depthM: p.depthM, broad: p.sourceMode === 'broad' && !settled.has(i), vectorIds: p.vectorIds, ...(settled.has(i) ? { settled: true } : {}) })),
      });
      if (read.spaces.length) detectedSpaces = read.spaces;
      for (const f of read.fixes) {
        const p = out[f.index];
        if (!p) continue;
        p.kind = f.kind;
        if (f.subtype) p.subtype = f.subtype; else delete p.subtype;
        p.heightM = f.heightM;
        if (f.room) p.room = f.room;
        if (f.family) p.family = f.family;
        if (f.customModel !== undefined) p.customModel = f.customModel;
      }
      if (read.removes.length) {
        const gone = new Set(read.removes);
        for (let i = out.length - 1; i >= 0; i--) if (gone.has(i)) { out.splice(i, 1); outLines.splice(i, 1); }
        out.forEach((p, i) => { p.id = `fp_${i + 1}`; });
      }
      for (const sp of read.pieces) {
        out.push({
          id: `fp_${out.length + 1}`,
          typeId: '',
          layer: sp.layer || BROAD_LAYER,
          family: sp.family,
          kind: sp.kind,
          ...(sp.subtype ? { subtype: sp.subtype } : {}),
          room: sp.room,
          sourceMode: 'broad',
          confidence: sp.confidence,
          // (read by the rules of its space, not the model: its trust is the reading's own)
          furnitureP: sp.confidence,
          customModel: sp.customModel,
          ...(sp.subParts?.length ? { subParts: sp.subParts } : {}),
          shape: sp.shape,
          outline: sp.outline,
          center: sp.center,
          widthM: sp.widthM,
          depthM: sp.depthM,
          angle: sp.angle,
          areaM2: sp.areaM2,
          heightM: sp.heightM,
          vectorIds: sp.vectorIds,
          metrics: { busy: 1, fill: sp.shape === 'rect' ? 1 : 0.8, solidity: 1, circularity: sp.shape === 'round' ? 0.9 : 0.6, corners: sp.shape === 'rect' ? 4 : 0, bandM: r2(sp.depthM) },
        });
        outLines.push(sp.lines);
      }
      spaceDiag = { found: read.spaces.length, added: read.pieces.length, fixed: read.fixes.length, ms: read.ms, ...(read.removes.length ? { replaced: read.removes.length } : {}) };
    } catch {
      // the space reading only adds; without it the pieces above stand
    }
  }

  // 5c. A wash basin taken for a WC: no longer than a WC can be, its long side along a wall.
  for (const i of basinsTakenForWcs(out, input.walls ?? [], mPerPt)) {
    const p = out[i]!;
    p.subtype = 'basin';
    p.heightM = 0.85;
    p.customModel = true;
  }

  // A piece drawn exactly like a labelled thin screen (same layer and size) is a screen too.
  // Keep depth <= 0.22m so 0.30-0.45m office side credenzas/returns are never turned into vertical screens.
  for (const p of out) {
    if (p.kind === 'screen' || p.family !== 'furniture' || p.depthM > 0.22 || p.shape === 'round') continue;
    if (out.some((q) => q.kind === 'screen' && q.label && q.depthM <= 0.22 && q.shape !== 'round' && q.layer === p.layer && Math.abs(q.widthM - p.widthM) <= 0.03 && Math.abs(q.depthM - p.depthM) <= 0.03)) {
      p.kind = 'screen';
      p.subtype = 'screen';
      p.heightM = KIND_HEIGHT.screen;
    }
  }

  // 5d. Office workstation cubicles, storage/archive/LAN rooms, desktop monitors, task chairs, printer areas & pantry counters.
  //     1) Reclassify sofa/bed misreads in Document/Store/LAN rooms to storage shelving / server racks,
  //        and promote square/L-shaped cubicle desks (1.35..2.05m) & numbered cubicle clusters (2.4..4.2 x 1.25..1.9m)
  //        to `desk/workstation` so modular tiling / corner L-desk models fit cleanly without sofa misreads.
  const isCubicleNum = (lbl?: string) => !!lbl && /^\s*0?\d{1,2}\s*$/.test(lbl);
  const STORAGE_ROOM_TEXT_RE = /\b(document|archive|filing|store|storage|record|lan\s*room|server\s*room|it\s*room|mdf|idf|elec(?:trical)?\s*room)\b/i;
  const SERVER_ROOM_TEXT_RE = /\b(lan\s*room|server\s*room|it\s*room|data\s*room|mdf|idf)\b/i;
  const nearestTextFor = (c: Vec2): string => {
    let bestTxt = '';
    let bestD = pt(3.2);
    for (const t of texts) {
      const tc = { x: t.x + t.w / 2, y: t.y + t.h / 2 };
      const dd = dist(c, tc);
      if (dd < bestD) {
        bestD = dd;
        bestTxt = t.text;
      }
    }
    return bestTxt;
  };
  for (const p of out) {
    if (p.label && /\bPRINTER\s*AREA\b/i.test(p.label) && Math.max(p.widthM, p.depthM) <= 1.45 && p.kind !== 'joinery') {
      p.kind = 'equipment';
      p.subtype = 'equipment';
      p.label = `Office Printer (${p.label.trim()})`;
      p.heightM = 0.78;
      p.customModel = false;
      continue;
    }
    const nearRoomText = `${p.label ?? ''} ${nearestTextFor(p.center)}`;
    const isStorageSpace = p.room === 'storage' || STORAGE_ROOM_TEXT_RE.test(nearRoomText);
    if (isStorageSpace && (p.kind === 'sofa' || p.kind === 'bed' || p.kind === 'unknown')) {
      const isServer = SERVER_ROOM_TEXT_RE.test(nearRoomText);
      p.kind = 'storage';
      p.subtype = 'shelving';
      p.room = 'storage';
      p.label = isServer ? 'Server Rack (LAN)' : 'Archive Storage Rack';
      p.heightM = isServer ? 2.05 : 1.95;
      p.customModel = false;
      continue;
    }
    if (p.room === 'kitchen' && p.kind === 'sofa' && p.widthM >= 1.5 && p.depthM >= 0.45 && p.depthM <= 0.85) {
      p.kind = 'joinery';
      p.subtype = 'kitchen-counter';
      p.heightM = 0.9;
      p.customModel = true;
      continue;
    }
    if (p.kind === 'desk' && p.subtype !== 'reception-counter' && p.subtype !== 'retail-kiosk') {
      if ((p.widthM >= 1.35 && p.widthM <= 2.05 && p.depthM >= 1.35 && p.depthM <= 2.05) || (p.room === 'office' && p.widthM > 2.2)) {
        p.subtype = 'workstation';
        if (!p.room) p.room = 'office';
        p.heightM = 0.75;
      }
    } else if (
      (p.kind === 'table' || p.kind === 'sofa' || p.kind === 'unknown') &&
      !isStorageSpace &&
      isCubicleNum(p.label) &&
      p.shape !== 'round' &&
      p.widthM >= 1.3 &&
      p.widthM <= 2.15 &&
      p.depthM >= 1.25 &&
      p.depthM <= 2.15
    ) {
      // Numbered office cubicle L-bays ("01".."99") near a refreshment/pantry label stay workstations, never dining tables
      p.kind = 'desk';
      p.subtype = 'workstation';
      p.room = 'office';
      p.heightM = 0.75;
    } else if (
      p.kind === 'sofa' &&
      !isStorageSpace &&
      p.widthM >= 2.4 &&
      p.widthM <= 4.2 &&
      p.depthM >= 1.25 &&
      p.depthM <= 1.9 &&
      (p.room === 'office' || isCubicleNum(p.label))
    ) {
      p.kind = 'desk';
      p.subtype = 'workstation';
      p.room = 'office';
      p.heightM = 0.75;
      p.customModel = true;
    } else if (
      p.room === 'office' &&
      p.kind === 'table' &&
      p.shape === 'round' &&
      p.widthM <= 0.66 &&
      p.depthM <= 0.66
    ) {
      // Round 0.60-0.65m symbols inside single offices are swivel office chairs / visitor chairs, not dining tables
      p.kind = 'seat';
      p.subtype = 'task-chair';
      p.heightM = 0.45;
    }
  }

  //     2) Separate desktop monitor/keyboard consoles drawn INSIDE workstation desks (0.65..0.92 x 0.28..0.46m)
  //        from real swivel task chairs sitting behind desks, and convert desk-adjacent office seats to task-chair.
  const deskPieces = out.filter((p) => p.kind === 'desk' && p.subtype !== 'reception-counter' && p.subtype !== 'retail-kiosk');
  for (const p of out) {
    if (p.kind !== 'seat') continue;
    const w = Math.max(p.widthM, p.depthM);
    const d = Math.min(p.widthM, p.depthM);
    const nearDesk = deskPieces
      .map((dk) => ({ dk, distM: dist(dk.center, p.center) * mPerPt }))
      .sort((a, b) => a.distM - b.distM)[0];
    if (!nearDesk || nearDesk.distM > Math.max(nearDesk.dk.widthM, nearDesk.dk.depthM) * 0.65 + 0.55) continue;
    if (
      w >= 0.65 &&
      w <= 0.92 &&
      d >= 0.28 &&
      d <= 0.46 &&
      w / Math.max(d, 0.01) >= 1.65 &&
      nearDesk.distM <= Math.max(nearDesk.dk.widthM, nearDesk.dk.depthM) * 0.68
    ) {
      p.kind = 'equipment';
      p.subtype = 'equipment';
      p.label = 'Desktop monitor & keyboard';
      p.heightM = 0.42;
      p.customModel = false;
      continue;
    }
    if ((p.subtype === 'armchair' || p.subtype === 'chair') && w <= 0.88 && d <= 0.88) {
      p.subtype = 'task-chair';
      if (!p.room) p.room = 'office';
    }
  }

  // A repeated desk run can be split between the symbol and room readers.
  // Only correct a matching adjacent bay in an explicitly labelled workspace.
  for (const sp of detectedSpaces ?? []) {
    if (!sp.workstations) continue;
    const [x,y,r,b] = sp.bounds;
    const local = out.filter(({center:c}) => c.x >= x && c.x <= r && c.y >= y && c.y <= b);
    const desks = local.filter(q => q.subtype === 'workstation');
    for (const p of local) {
      if (p.sourceMode !== 'broad' || p.subtype !== 'dining-table' || p.shape === 'round') continue;
      if (!local.some(q => q.subtype === 'task-chair' && dist(q.center,p.center)*mPerPt < 1.1)) continue;
      const peer = desks.some(q => {
        const dx = Math.abs(q.center.x-p.center.x)*mPerPt;
        const dy = Math.abs(q.center.y-p.center.y)*mPerPt;
        return Math.abs(p.widthM-q.widthM) < 0.06 && Math.abs(p.depthM-q.depthM) < 0.06 &&
          Math.min(dx,dy) < 0.08 && Math.abs(Math.max(dx,dy)-Math.max(p.widthM,p.depthM)) < 0.12;
      });
      if (peer) {
        p.kind = 'desk';
        p.subtype = 'workstation';
        p.room = 'office';
      }
    }
  }
  // A shallow L can lose its concavity when the raster reader joins it to a
  // chair, return pedestal, or nearby partition. Read the closed worktop itself.
  if (readable) {
    const deskWords = /\b(?:desk|workstation|work station|cubicle)\b/i;
    const recovered: FurniturePiece[] = [];
    const addCornerTop = (points: readonly Vec2[], vectorIds: string[], layer?: string, paired = false) => {
      if (NOT_FURNITURE_LAYER_RE.test(layer ?? '') || vectorIds.some(id => roots?.has(id.split(':')[0]))) return;
      const top = readCornerTop(points, mPerPt);
      if (!top || distinctWallsCrossed([[...top.outline, top.outline[0]]])) return;
      const { outline, angle, areaM2, widthM, depthM } = top;
      const center = polygonCentroid(outline);
      if (within && !outline.every(p => p.x >= within[0] && p.x <= within[2] && p.y >= within[1] && p.y <= within[3])) return;
      if (recovered.some(p => dist(p.center, center) * mPerPt < 0.2)) return;
      const local = textsInRoom(center);
      const room = inferRoomContext(center, local, mPerPt, 4, input.walls);
      // A cubicle has similar panels, but its workstation model carries the
      // divider screens. Do not convert open-plan bays into private desks.
      if (paired && (detectedSpaces?.some(sp => sp.workstations &&
        center.x >= sp.bounds[0] && center.x <= sp.bounds[2] && center.y >= sp.bounds[1] && center.y <= sp.bounds[3]) ||
        out.some(p => p.subtype === 'workstation' && p.vectorIds.some(id => vectorIds.includes(id))))) return;
      const deskLabel = local.find(t => deskWords.test(t.text) && dist(center,{x:t.x+t.w/2,y:t.y+t.h/2}) * mPerPt <= 1.3);
      const explicit = deskWords.test(layer ?? '') || !!deskLabel;
      const inReturn = (p: FurniturePiece) => top.hasChairInReturn(p.center) && !segCrossesWall(center, p.center);
      const chair = out.find(p => p.kind === 'seat' && inReturn(p));
      // A dense keyboard and screen block on the worktop can be classified
      // as a chair, while the actual swivel chair in the cutout reads as a table.
      const consoleBlock = paired && room === 'office' ? out.find(p =>
        (p.kind === 'seat' || p.kind === 'equipment') && p.widthM >= 0.65 && p.widthM <= 0.92 &&
        p.depthM >= 0.28 && p.depthM <= 0.46 && p.metrics.busy >= 3 &&
        p.outline.every(q => pointInPolygon(q, outline))) : undefined;
      const swivel = consoleBlock && !chair ? out.find(p =>
        p.subtype === 'dining-table' && p.shape === 'free' && p.widthM <= 0.88 && p.depthM >= 0.5 &&
        p.metrics.busy >= 1.8 && p.vectorIds.length >= 20 && inReturn(p)) : undefined;
      if (!explicit && !(room === 'office' && (chair || swivel))) return;
      if (swivel) Object.assign(swivel, { kind: 'seat', subtype: 'task-chair', heightM: 0.45, customModel: false });
      if (consoleBlock) Object.assign(consoleBlock, {
        family: 'equipment', kind: 'equipment', subtype: 'equipment', label: 'Desktop monitor & keyboard',
        heightM: 0.42, customModel: false,
      });
      const ids = new Set(vectorIds);
      const isSameDesk = (p: FurniturePiece) => {
        if (!['desk','sofa','table','unknown','storage'].includes(p.kind)) return false;
        const inside = p.outline.filter(q => pointInPolygon(q, outline) || outline.some(v => dist(v,q)*mPerPt < 0.05)).length;
        return p.vectorIds.some(id => ids.has(id)) || (p.kind !== 'storage' && inside >= p.outline.length * 0.75);
      };
      for (let i = out.length-1; i >= 0; i--) {
        if (!isSameDesk(out[i])) continue;
        out.splice(i, 1);
        outLines.splice(i, 1);
      }
      const p: FurniturePiece = {
        id: '', typeId: '', layer: layer || BROAD_LAYER, family: 'furniture', kind: 'desk', subtype: 'desk',
        room: 'office', shape: 'l-shape', outline, center, angle,
        widthM: Math.round(widthM * 1000) / 1000, depthM: Math.round(depthM * 1000) / 1000,
        areaM2: Math.round(areaM2 * 1000) / 1000, heightM: 0.75, customModel: true, vectorIds,
        ...(deskLabel ? { label: deskLabel.text } : {}),
        sourceMode: isFurnitureLayer(layer) ? 'layer' : 'broad',
        confidence: 0.93, furnitureP: 0.93,
        metrics: { busy: 1, fill: r2(areaM2/(widthM*depthM)), solidity: 0.8, circularity: 0.5, corners: 6, bandM: 0.5 },
      };
      if (paired && (chair || swivel)) {
        // On a paired top, the first edge runs from the user's side to
        // the visitor side. A visitor chair must not flip the desktop PC.
        const facing = Math.atan2(outline[0].y - outline[1].y, outline[0].x - outline[1].x);
        p.facing = facing;
        p.facingBy = 'chair';
        if (consoleBlock) {
          consoleBlock.facing = facing;
          consoleBlock.facingBy = 'chair';
        }
        // In a single office a second plain rectangle may be storage. Require
        // the cabinet door diagonal across a closed panel, not just proximity.
        const singleOffice = local.find(t => /\bsingle\s+office\b/i.test(t.text));
        if (singleOffice) {
          out.forEach((other, index) => {
            if (other.subtype !== 'desk' || other.shape !== 'rect' || other.label ||
                other.widthM > 1.6 || other.depthM > 0.7 || other.vectorIds.length > 12 ||
                dist(other.center, center) * mPerPt > 4 || segCrossesWall(center, other.center) ||
                !textsInRoom(other.center).includes(singleOffice)) return;
            const lines = outLines[index];
            const near = (a: Vec2, b: Vec2) => dist(a, b) * mPerPt < 0.015;
            const panel = lines.some(q => q.length === 5 && near(q[0], q[4]) &&
              lines.some(l => l.length === 2 && dist(l[0], l[1]) * mPerPt > 0.6 &&
                q.slice(0, 4).some((v, j) => near(v, l[0]) && near(q[(j + 2) % 4], l[1]))));
            if (panel) Object.assign(other, { kind: 'storage', subtype: 'credenza', heightM: 0.75 });
          });
        }
      }
      recovered.push(p);
      out.push(p);
      outLines.push([[...outline, outline[0]]]);
    };
    for (const v of input.vectors) {
      if (v.sourceRootId || v.operation !== 'stroke-path' || v.dashes?.length || v.subpaths?.length !== 1) continue;
      const points = v.subpaths[0];
      if (points.length < 6 || (v.commands.at(-1)?.op !== 'Z' && dist(points[0], points[points.length - 1]) * mPerPt > 0.012)) continue;
      if (v.commands.some(c => c.op === 'C')) continue;
      addCornerTop(points, [v.id], v.layer);
    }
    const freeVectors = input.vectors.filter(v => !v.sourceRootId &&
      !NOT_FURNITURE_LAYER_RE.test(v.layer ?? '') && !roots?.has(v.id.split(':')[0]));
    for (const top of pairedCornerPanels(freeVectors, mPerPt)) {
      addCornerTop(top.points, top.vectorIds, top.layer, true);
    }
    for (const top of closedCornerLinework(freeVectors, mPerPt)) {
      addCornerTop(top.points, top.vectorIds, top.layer);
    }
    // A group traced from several separate CAD strokes can still retain the
    // real return. Apply the same worktop check to its measured outline.
    for (const g of geos) {
      if (g.widthM < 1.25 || g.widthM > 3.2 || g.depthM < 0.95 || g.corners < 5) continue;
      const vectorIds = [...new Set(g.memberStrokes.map(st => (st.v as Partial<ResidualVector>).sourceVectorId ?? st.v.id))];
      addCornerTop(g.m.outline, vectorIds, g.m.cadLayer ?? g.m.layer);
    }
    if (recovered.length) out.forEach((p,i) => { p.id = 'fp_' + (i + 1); });
  }

  // 5e. Prune redundant overlapping desks/workstations/sofas/storage footprints so stacked CAD sub-blocks
  //     (e.g. a cubicle desk outline plus an interior return rectangle) never spawn two colliding 3D desks.
  {
    const overlapableKind = (k: FurnitureKind) => k === 'desk' || k === 'table' || k === 'sofa' || k === 'storage';
    const compatibleOverlap = (a: FurniturePiece, b: FurniturePiece) => {
      if (a.kind === b.kind && overlapableKind(a.kind)) return true;
      if ((a.kind === 'desk' && b.kind === 'sofa') || (a.kind === 'sofa' && b.kind === 'desk')) return true;
      return false;
    };
    const polyOverlapFrac = (small: FurniturePiece, big: FurniturePiece): number => {
      if (small.outline.length < 3 || big.outline.length < 3) return 0;
      let sx0 = Infinity, sy0 = Infinity, sx1 = -Infinity, sy1 = -Infinity;
      for (const q of small.outline) {
        if (q.x < sx0) sx0 = q.x;
        if (q.y < sy0) sy0 = q.y;
        if (q.x > sx1) sx1 = q.x;
        if (q.y > sy1) sy1 = q.y;
      }
      let insideSmall = 0;
      let insideBoth = 0;
      const steps = 5;
      for (let ix = 0; ix < steps; ix++) {
        const fx = (ix + 0.5) / steps;
        const x = sx0 + (sx1 - sx0) * fx;
        for (let iy = 0; iy < steps; iy++) {
          const fy = (iy + 0.5) / steps;
          const y = sy0 + (sy1 - sy0) * fy;
          const q = { x, y };
          if (!pointInPolygon(q, small.outline)) continue;
          insideSmall++;
          if (pointInPolygon(q, big.outline)) insideBoth++;
        }
      }
      if (insideSmall === 0) return pointInPolygon(small.center, big.outline) ? 1 : 0;
      return insideBoth / insideSmall;
    };
    const dropIdx = new Set<number>();
    for (let i = 0; i < out.length; i++) {
      if (dropIdx.has(i)) continue;
      const a = out[i]!;
      if (!overlapableKind(a.kind)) continue;
      for (let j = i + 1; j < out.length; j++) {
        if (dropIdx.has(j)) continue;
        const b = out[j]!;
        if (!compatibleOverlap(a, b)) continue;
        const maxSpanPt = pt(Math.max(a.widthM, a.depthM, b.widthM, b.depthM) + 0.25);
        if (dist(a.center, b.center) > maxSpanPt) continue;
        const aArea = a.areaM2 || a.widthM * a.depthM;
        const bArea = b.areaM2 || b.widthM * b.depthM;
        const small = aArea <= bArea ? a : b;
        const big = aArea <= bArea ? b : a;
        const frac = polyOverlapFrac(small, big);
        if (frac < 0.45) continue;
        // Prefer desk over sofa, higher confidence, or larger complete footprint (e.g. full L-desk over sub-panel)
        const scoreOf = (p: FurniturePiece) =>
          (p.kind === 'desk' ? 0.25 : 0) +
          (p.shape === 'l-shape' ? 0.12 : 0) +
          (p.confidence ?? 0.5) +
          Math.min(0.2, (p.areaM2 || p.widthM * p.depthM) * 0.06);
        if (scoreOf(a) >= scoreOf(b)) dropIdx.add(j);
        else {
          dropIdx.add(i);
          break;
        }
      }
    }
    if (dropIdx.size > 0) {
      for (let i = out.length - 1; i >= 0; i--) {
        if (dropIdx.has(i)) {
          out.splice(i, 1);
          outLines.splice(i, 1);
        }
      }
      out.forEach((p, idx) => { p.id = `fp_${idx + 1}`; });
    }
  }

  if (mode === 'auto' && readable) {
    const used = new Set(out.flatMap(p=>p.vectorIds));
    for (const tray of labelledShowerTrays(input.vectors, texts, mPerPt, roots, within)) {
      if (tray.vectorIds.some(id=>used.has(id)) ||
          out.some(p=>pointInPolygon(p.center,tray.outline) || pointInPolygon(tray.center,p.outline)) ||
          distinctWallsCrossed([[...tray.outline,tray.outline[0]]])) continue;
      tray.id = 'fp_' + (out.length+1);
      out.push(tray);
      outLines.push([tray.outline]);
      tray.vectorIds.forEach(id=>used.add(id));
    }
    // A detailed fixture in a labelled housekeeping / janitor cubicle in
    // a washroom is a service basin. The abbreviation alone is ambiguous.
    for (const p of out) {
      if (p.kind !== 'seat' || p.sourceMode !== 'broad' || !/^(HSK|JR|JANITOR|HOUSEKEEPING)$/i.test(p.label?.trim()??'') ||
          p.widthM < 0.45 || p.widthM > 0.9 || p.depthM < 0.3 || p.metrics.busy < 2 ||
          !out.some(q=>q.subtype==='shower' && dist(q.center,p.center)*mPerPt<2.2) ||
          !out.some(q=>q.subtype==='basin' && dist(q.center,p.center)*mPerPt<3)) continue;
      Object.assign(p, { kind:'sanitary', subtype:'basin', family:'sanitary', room:'wc', heightM:0.85, customModel:true });
    }
  }
  for (const p of out) {
    // Raster area can exceed the fitted rectangle and make a square score
    // as circular. Check the measured outline itself for straight tables.
    if ((p.kind==='table' || p.kind==='side-table') && p.shape==='round' &&
        polygonArea(p.outline)*mPerPt*mPerPt > 0.93*p.widthM*p.depthM) p.shape='rect';
    // An open bed frame with a pillow has its ink centroid near the head.
    // Use the midpoint of the two measured axes for its 3D anchor.
    if (p.kind==='bed' && p.outline.length>=4 && p.metrics.fill<0.75) {
      const c=Math.cos(p.angle), s=Math.sin(p.angle);
      const u=p.outline.map(q=>c*q.x+s*q.y), v=p.outline.map(q=>-s*q.x+c*q.y);
      const a=(Math.min(...u)+Math.max(...u))/2, b=(Math.min(...v)+Math.max(...v))/2;
      p.center={x:c*a-s*b, y:s*a+c*b};
    }
  }

  // Restore interrupted benches before the opposed seats can suggest a meeting table.
  if (mode === 'auto' && readable && !scene) {
    const benchVectors = input.benchVectors ?? strokes
      .filter(s => s.family === 'furniture' && s.sourceMode === 'layer')
      .map(s => s.v);
    const restored = new Set<FurniturePiece>();
    for (const run of pairedBenchRuns(benchVectors, mPerPt)) {
      const [desk, ...seats] = run;
      if (within && desk.outline.some(p => p.x < within[0] || p.x > within[2] ||
        p.y < within[1] || p.y > within[3])) continue;
      if (distinctWallsCrossed([[...desk.outline, desk.outline[0]]]) ||
          seats.some(s => segCrossesWall(s.center, desk.center))) continue;
      const ids = new Set(run.flatMap(p => p.vectorIds));
      const displaced = new Set<number>();
      let conflict = false;
      for (const [i, p] of out.entries()) {
        // Adjacent kits share the side edge at their joint.
        if (!restored.has(p) && p.vectorIds.some(id => ids.has(id))) displaced.add(i);
        else if (run.some(q => pointInPolygon(p.center, q.outline) || pointInPolygon(q.center, p.outline))) {
          conflict = true;
          break;
        }
      }
      if (conflict) continue;
      for (const i of [...displaced].reverse()) {
        out.splice(i, 1);
        outLines.splice(i, 1);
      }
      out.push(...run);
      for (const p of run) restored.add(p);
      outLines.push(...run.map(p => [p.outline]));
      out.forEach((p, i) => { p.id = `fp_${i + 1}`; });
    }
  }

  // 5f. Deterministic Chair-Ring Table Recovery:
  //     When >= 4 chairs form opposing parallel rows or a circular huddle ring enclosing an empty
  //     table-sized interior with no existing table/desk (e.g. a 20-pax diagonal boardroom where the
  //     conference table outline was fragmented or on a skipped layer), recover the exact rotated
  //     meeting-table / dining-table tucked cleanly inside the chair ring BEFORE facing runs.
  if (readable) {
    const recoveredTables = recoverMissingTablesFromSeatRings(out, input.walls ?? [], mPerPt);
    for (const tbl of recoveredTables) {
      tbl.id = `fp_${out.length + 1}`;
      out.push(tbl);
      outLines.push([tbl.outline]);
    }
  }

  // Which way each piece faces (seats to their table, desks to their chair, backs to walls…).
  const facings = pieceFacings(
    out.map((p, i) => ({ kind: p.kind, shape: p.shape, outline: p.outline, center: p.center, angle: p.angle, widthM: p.widthM, depthM: p.depthM, lines: outLines[i] })),
    input.walls ?? [],
    mPerPt,
  );
  out.forEach((p, i) => {
    const f = facings[i];
    if (f && p.facingBy !== 'chair' && p.facingBy !== 'door-swing') {
      p.facing = Math.round(f.angle * 1000) / 1000;
      p.facingBy = f.by;
    }
  });

  // Types: same family, kind, subtype and shape, sizes within 6 cm.
  const types = groupFurnitureTypes(out);

  // 6. Architectural overhead / rotunda / ceiling zone rings & canopies
  const CEILING_LAYER_RE = /(ceil|rcp|soffit|bulkhead|canopy|plafond|cove)/i;
  const buildingW = within ? (within[2] - within[0]) * mPerPt : Infinity;
  const buildingD = within ? (within[3] - within[1]) * mPerPt : Infinity;
  const rawZones: {
    shape: 'round' | 'oval' | 'polygon';
    center: Vec2;
    widthM: number;
    depthM: number;
    radiusM?: number;
    outline: Vec2[];
    layer?: string;
    fromCeilingLayer: boolean;
  }[] = [];

  const pushCandidateLoop = (loop: Vec2[], layer: string | undefined, fromCeilingLayer: boolean) => {
    if (loop.length < 4) return;
    const areaM2 = polygonArea(loop) * mPerPt * mPerPt;
    if (areaM2 < 3.8 || areaM2 > 250) return;
    const hull = convexHull(loop);
    const box = minAreaRect(hull);
    const wM = box.w * mPerPt;
    const dM = box.d * mPerPt;
    if (wM < 2.2 || dM < 2.2 || wM > 18.0 || dM > 18.0) return;
    if (Number.isFinite(buildingW) && wM > buildingW * 0.75 && dM > buildingD * 0.75) return;
    const center = polygonCentroid(loop);
    if (within && (center.x < within[0] || center.x > within[2] || center.y < within[1] || center.y > within[3])) return;
    let perim = 0;
    for (let i = 0; i < loop.length; i++) perim += dist(loop[i], loop[(i + 1) % loop.length]);
    const perimM = perim * mPerPt;
    const circularity = (4 * Math.PI * areaM2) / Math.max(1e-6, perimM * perimM);
    const shape: 'round' | 'oval' | 'polygon' =
      circularity >= 0.78 && wM / Math.max(dM, 1e-6) <= 1.2
        ? 'round'
        : circularity >= 0.68
          ? 'oval'
          : 'polygon';
    rawZones.push({
      shape,
      center,
      widthM: r2(wM),
      depthM: r2(dM),
      ...(shape === 'round' ? { radiusM: r2((wM + dM) / 4) } : {}),
      outline: simplify([...loop, loop[0]], pt(0.08)).slice(0, -1),
      layer,
      fromCeilingLayer,
    });
  };

  for (const s of zoneStrokes) {
    const st = strokes[s];
    const zoneLayer = st.cadLayer ?? st.layer;
    for (const loop of st.closed) pushCandidateLoop(loop, zoneLayer, CEILING_LAYER_RE.test(zoneLayer));
  }
  for (const c of circles) {
    const dM = 2 * c.r * mPerPt;
    if (dM < Math.max(2.2, cfg.zoneCircleM) || dM > 18.0) continue;
    if (arcCoverage(c.arcs) < (290 * Math.PI) / 180) continue;
    if (within && (c.c.x < within[0] || c.c.x > within[2] || c.c.y < within[1] || c.c.y > within[3])) continue;
    const outline = Array.from({ length: 36 }, (_, k) => ({
      x: c.c.x + c.r * Math.cos((k / 36) * 2 * Math.PI),
      y: c.c.y + c.r * Math.sin((k / 36) * 2 * Math.PI),
    }));
    const firstStroke = c.arcs.length ? strokes[c.arcs[0].s] : undefined;
    const firstLayer = firstStroke ? firstStroke.cadLayer ?? firstStroke.layer : undefined;
    rawZones.push({
      shape: 'round',
      center: c.c,
      widthM: r2(dM),
      depthM: r2(dM),
      radiusM: r2(c.r * mPerPt),
      outline,
      layer: firstLayer,
      fromCeilingLayer: !!firstLayer && CEILING_LAYER_RE.test(firstLayer),
    });
  }
  for (const v of input.vectors) {
    if (v.sourceRootId || !v.layer || !CEILING_LAYER_RE.test(v.layer)) continue;
    const f = flatten(v);
    for (const loop of f.closed) pushCandidateLoop(loop, v.layer, true);
  }

  // Cluster concentric rings into unified rotunda / bulkhead zones
  const zoneClusters: typeof rawZones[] = [];
  const mergeDistPt = pt(0.8);
  for (const z of rawZones) {
    const hit = zoneClusters.find((cl) => dist(cl[0].center, z.center) <= mergeDistPt);
    if (hit) hit.push(z);
    else zoneClusters.push([z]);
  }
  const zones: ArchitecturalZone[] = [];
  for (const cl of zoneClusters) {
    cl.sort((a, b) => b.widthM * b.depthM - a.widthM * a.depthM);
    const outer = cl[0];
    const innerRadii = cl
      .slice(1)
      .map((z) => z.radiusM ?? r2((z.widthM + z.depthM) / 4))
      .filter((rad) => rad > 0.3 && rad < (outer.radiusM ?? outer.widthM / 2) - 0.15);
    const insideJoinery = out.filter(
      (p) =>
        (p.kind === 'joinery' || p.shape === 'curved') &&
        dist(p.center, outer.center) * mPerPt <= Math.max(outer.widthM, outer.depthM) * 0.65,
    );
    const roomCtx = inferRoomContext(outer.center, texts, mPerPt);
    const nearLabel = texts
      .filter((t) => dist({ x: t.x + t.w / 2, y: t.y + t.h / 2 }, outer.center) * mPerPt <= Math.max(outer.widthM, outer.depthM) * 0.6)
      .sort((a, b) => dist({ x: a.x, y: a.y }, outer.center) - dist({ x: b.x, y: b.y }, outer.center))[0]?.text;
    const kind: ArchitecturalZone['kind'] =
      (outer.shape === 'round' || outer.shape === 'oval') &&
      (roomCtx === 'retail' || insideJoinery.length >= 2 || outer.fromCeilingLayer || cl.length >= 2)
        ? 'rotunda-canopy'
        : outer.fromCeilingLayer
          ? 'ceiling-bulkhead'
          : 'feature-zone';
    zones.push({
      id: `az_${zones.length + 1}`,
      kind,
      shape: outer.shape,
      center: outer.center,
      widthM: outer.widthM,
      depthM: outer.depthM,
      ...(outer.radiusM ? { radiusM: outer.radiusM } : {}),
      ...(innerRadii.length ? { innerRadiiM: [...new Set(innerRadii)].sort((a, b) => a - b) } : {}),
      outline: outer.outline,
      ...(nearLabel ? { label: nearLabel } : {}),
      ...(roomCtx ? { roomContext: roomCtx } : {}),
      ...(outer.layer ? { layer: outer.layer } : {}),
    });
  }

  // Kiosk-ring fallback: if >= 3 curved kiosks/counters ring a hub with no canopy zone yet, synthesize one
  const kioskRingPieces = out.filter(
    (p) => (p.subtype === 'retail-kiosk' || p.subtype === 'reception-counter') && (p.shape === 'curved' || p.shape === 'free'),
  );
  if (kioskRingPieces.length >= 3) {
    const hub = {
      x: kioskRingPieces.reduce((s, p) => s + p.center.x, 0) / kioskRingPieces.length,
      y: kioskRingPieces.reduce((s, p) => s + p.center.y, 0) / kioskRingPieces.length,
    };
    const maxEdgeM = Math.max(
      ...kioskRingPieces.flatMap((p) => p.outline.map((pt0) => dist(pt0, hub) * mPerPt)),
    );
    const alreadyCovered = zones.some(
      (z) => z.kind === 'rotunda-canopy' && dist(z.center, hub) * mPerPt <= 2.5,
    );
    if (!alreadyCovered && maxEdgeM >= 1.8 && maxEdgeM <= 8.5) {
      const rM = r2(maxEdgeM + 0.35);
      const rPt = pt(rM);
      zones.push({
        id: `az_${zones.length + 1}`,
        kind: 'rotunda-canopy',
        shape: 'round',
        center: hub,
        widthM: r2(rM * 2),
        depthM: r2(rM * 2),
        radiusM: rM,
        outline: Array.from({ length: 36 }, (_, k) => ({
          x: hub.x + rPt * Math.cos((k / 36) * 2 * Math.PI),
          y: hub.y + rPt * Math.sin((k / 36) * 2 * Math.PI),
        })),
        label: kioskRingPieces.find((p) => p.label)?.label ?? 'Rotunda Canopy',
        roomContext: 'retail',
      });
    }
  }

  let visionRooms: FurnitureResult['visionRooms'];
  if (input.roomVision && mPerPt > 0) {
    try {
      // Keep a separate set of unused symbols, including ones pruned after the
      // initial read. A room with only these symbols still gets a vision pass.
      const occupied = new Set(out.flatMap(p => p.vectorIds));
      const reserves = new Map<string, MeasuredSymbol>();
      for (const row of broadRows) {
        const { center, outline, widthM, depthM, vectorIds } = row;
        if (row.thin || row.verdict.rejected || !vectorIds.length || outline.length < 3 ||
            Math.min(widthM, depthM) < 0.2 || Math.max(widthM, depthM) < 0.3 ||
            Math.max(widthM, depthM) > 9.5 || vectorIds.some(id => occupied.has(id) || roots?.has(id.split(':')[0]))) continue;
        if (within && (center.x < within[0] || center.x > within[2] || center.y < within[1] || center.y > within[3])) continue;
        if (out.some(p => dist(p.center, center) * mPerPt < 0.18) ||
            distinctWallsCrossed([[...outline, outline[0]]]) > 0) continue;
        reserves.set('reserve_' + reserves.size, row);
      }
      // A symbol can disappear before the broad classifier, e.g. a single block
      // adjacent to a run of chairs. Keep its actual closed path for BOTH reads.
      const excluded = new Set([...occupied, ...broadRows.flatMap(row => row.vectorIds)]
        .map(id => id.split(':')[0]));
      for (const root of roots ?? []) excluded.add(root);
      const existing = [...out, ...reserves.values()];
      for (const row of unusedFurnitureOutlines(input.vectors, excluded, out, mPerPt, within ?? undefined)) {
        if (distinctWallsCrossed([[...row.outline, row.outline[0]]]) ||
            existing.some(p => dist(p.center, row.center) * mPerPt < 0.18 ||
              pointInPolygon(row.center, p.outline) || pointInPolygon(p.center, row.outline))) continue;
        reserves.set('reserve_' + reserves.size, row);
      }
      const anchors = [...out, ...Array.from(reserves, ([id, row]) => ({ id, center: row.center, outline: row.outline }))];
      const regions = within && input.walls?.length
        ? closedFurnitureRooms(input.walls, within, mPerPt, anchors, detectedSpaces ?? []) : [];
      const covered = new Set(regions.flatMap(r => r.pieceIds));
      for (const sp of detectedSpaces ?? []) {
        const [x,y,r,b] = sp.bounds;
        const pieceIds = anchors.filter(p => !covered.has(p.id) && p.center.x >= x && p.center.x <= r &&
          p.center.y >= y && p.center.y <= b).map(p=>p.id);
        if (!pieceIds.length) continue;
        regions.push({bounds:sp.bounds, label:sp.label, pieceIds});
        pieceIds.forEach(id=>covered.add(id));
      }
      const open = openFurnitureZones(anchors, covered, mPerPt);
      regions.push(...open);
      for (const zone of open) for (const id of zone.pieceIds) covered.add(id);
      // A single symbol on an open plan still needs neighboring linework for context.
      for (const p of out) {
        if (covered.has(p.id)) continue;
        const radius = pt(Math.max(3, Math.max(p.widthM, p.depthM) / 2 + 1));
        regions.push({ bounds: [p.center.x - radius, p.center.y - radius, p.center.x + radius, p.center.y + radius],
          label: 'Local context', pieceIds: [p.id] });
      }
      // Give enclosed rooms and known pieces priority over isolated spare ink.
      visionRooms = regions.map(region => ({
        ...region,
        pieceIds: region.pieceIds.filter(id => !reserves.has(id)),
        reserves: region.pieceIds.flatMap(id => reserves.get(id) ?? []),
      })).sort((x, y) => Number(!x.pieceIds.length) - Number(!y.pieceIds.length));
    } catch {
      // Context generation may fail independently of the measured drawing.
      visionRooms = undefined;
    }
  }
  return {
    pieces: out,
    types,
    ...(zones.length ? { zones } : {}),
    ...(visionRooms ? { visionRooms } : {}),
    ...(detectedSpaces?.length ? { spaces: detectedSpaces } : {}),
    layers: [...layers],
    diagnostics: {
      strokes: n,
      zones: Math.max(zoneStrokes.size, zones.length),
      tableTops: tableTops.length,
      splitSets,
      dropped,
      ms: Date.now() - t0,
      ...(scene ? { broad: { candidates: verdicts.size, known: broadKnown, custom: broadCustom, model: SYMBOL_MODEL.version } } : {}),
      ...(!readable ? { broad: { candidates: 0, known: 0, custom: 0, model: SYMBOL_MODEL.version, skipped: 'scale' as const } } : {}),
      ...(textureCells ? { textureCells } : {}),
      ...(spaceDiag ? { spaces: spaceDiag } : {}),
      ...(cupboardsFixed ? { cupboards: cupboardsFixed } : {}),
    },
  };
}

/**
 * Deterministic Chair-Ring Table Recovery:
 * Finds clusters of >= 4 orphan chairs (not already paired with an existing desk or table)
 * arranged in opposing parallel rows or a circular huddle ring around an empty table-sized
 * interior, and synthesizes the exact rotated `meeting-table` / `dining-table` tucked inside.
 */
export function recoverMissingTablesFromSeatRings(
  pieces: readonly FurniturePiece[],
  walls: readonly FacingWall[],
  mPerPt: number,
): FurniturePiece[] {
  if (!Number.isFinite(mPerPt) || mPerPt <= 0) return [];
  const pt = (m: number) => m / mPerPt;
  const r3 = (v: number) => Math.round(v * 1000) / 1000;

  const existingTablesOrDesks = pieces.filter((p) => p.kind === 'table' || p.kind === 'desk');
  const distToPolyEdgeM = (c: Vec2, poly: Vec2[]): number => {
    if (poly.length < 3) return Infinity;
    if (pointInPolygon(c, poly)) return 0;
    let best2 = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const d2 = segDist2(c, poly[i]!, poly[(i + 1) % poly.length]!);
      if (d2 < best2) best2 = d2;
    }
    return Math.sqrt(best2) * mPerPt;
  };

  // Only consider compact orphan seats that do NOT already sit next to an extracted table or desk
  const seats = pieces.filter((p) => {
    if (p.kind !== 'seat') return false;
    if (p.subtype === 'bench' || p.subtype === 'stool') return false;
    if (Math.max(p.widthM, p.depthM) > 0.95) return false;
    for (const td of existingTablesOrDesks) {
      if (distToPolyEdgeM(p.center, td.outline) <= 0.58) return false;
    }
    return true;
  });
  if (seats.length < 4) return [];

  const crossesWall = (a: Vec2, b: Vec2): boolean => {
    for (const w of walls) {
      if (segsIntersect(a, b, w.a, w.b)) return true;
    }
    return false;
  };

  // Connected-components clustering of nearby orphan chairs in the same room (never crossing walls)
  const n = seats.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r]!;
    while (x !== r) {
      const nxt = parent[x]!;
      parent[x] = r;
      x = nxt;
    }
    return r;
  };
  const maxLinkPt = pt(2.45);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = seats[i]!;
      const b = seats[j]!;
      if (a.room && b.room && a.room !== b.room) continue;
      if (dist(a.center, b.center) > maxLinkPt) continue;
      if (crossesWall(a.center, b.center)) continue;
      const ra = find(i);
      const rb = find(j);
      if (ra !== rb) parent[ra] = rb;
    }
  }

  const clusters = new Map<number, FurniturePiece[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let arr = clusters.get(r);
    if (!arr) clusters.set(r, (arr = []));
    arr.push(seats[i]!);
  }

  const out: FurniturePiece[] = [];
  for (const cl of clusters.values()) {
    if (cl.length < 4) continue;
    const cx = cl.reduce((s, p) => s + p.center.x, 0) / cl.length;
    const cy = cl.reduce((s, p) => s + p.center.y, 0) / cl.length;
    const C: Vec2 = { x: cx, y: cy };

    // Room consensus
    const roomCounts = new Map<string, number>();
    for (const p of cl) {
      if (p.room) roomCounts.set(p.room, (roomCounts.get(p.room) ?? 0) + 1);
    }
    let commonRoom: Exclude<RoomContext, null> | undefined;
    let bestRoomCnt = 0;
    for (const [rm, cnt] of roomCounts) {
      if (cnt > bestRoomCnt) {
        bestRoomCnt = cnt;
        commonRoom = rm as Exclude<RoomContext, null>;
      }
    }

    // 2D covariance PCA of seat centers (in metres)
    let cxx = 0;
    let cxy = 0;
    let cyy = 0;
    for (const p of cl) {
      const dx = (p.center.x - cx) * mPerPt;
      const dy = (p.center.y - cy) * mPerPt;
      cxx += dx * dx;
      cxy += dx * dy;
      cyy += dy * dy;
    }
    cxx /= cl.length;
    cxy /= cl.length;
    cyy /= cl.length;
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const ux = Math.cos(theta);
    const uy = Math.sin(theta);
    const vx = -uy;
    const vy = ux;
    const tr = cxx + cyy;
    const disc = Math.sqrt(Math.max(0, (cxx - cyy) * (cxx - cyy) + 4 * cxy * cxy));
    const eig1 = (tr + disc) / 2;
    const eig2 = Math.max(1e-6, (tr - disc) / 2);

    const projected = cl.map((p) => {
      const dx = (p.center.x - cx) * mPerPt;
      const dy = (p.center.y - cy) * mPerPt;
      const u = dx * ux + dy * uy;
      const v = dx * vx + dy * vy;
      const rad = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      const halfSpan = Math.min(0.36, Math.max(0.22, Math.min(p.widthM, p.depthM) * 0.5));
      return { p, u, v, rad, ang, halfSpan };
    });

    const isMeeting = cl.length >= 6 || commonRoom === 'meeting' || commonRoom === 'office';
    const subtype: FurnitureSubtype = isMeeting ? 'meeting-table' : 'dining-table';

    // Case A: Circular huddle / round dining chair ring
    const meanR = projected.reduce((s, q) => s + q.rad, 0) / projected.length;
    const stdR = Math.sqrt(projected.reduce((s, q) => s + (q.rad - meanR) ** 2, 0) / projected.length);
    const sortedAng = projected.map((q) => q.ang).sort((a, b) => a - b);
    let maxGap = 0;
    for (let i = 0; i < sortedAng.length; i++) {
      const nxt = i + 1 < sortedAng.length ? sortedAng[i + 1]! : sortedAng[0]! + Math.PI * 2;
      const g = nxt - sortedAng[i]!;
      if (g > maxGap) maxGap = g;
    }
    if (
      eig1 / eig2 <= 1.55 &&
      meanR >= 0.65 &&
      meanR <= 1.65 &&
      stdR / Math.max(1e-4, meanR) <= 0.24 &&
      maxGap <= (145 * Math.PI) / 180
    ) {
      const diamM = Math.max(0.7, Math.min(2.4, 2 * (meanR - 0.34)));
      const rPt = pt(diamM / 2);
      const wallTooClose = walls.some((w) => Math.sqrt(segDist2(C, w.a, w.b)) * mPerPt < diamM * 0.42);
      const hasTableInside = existingTablesOrDesks.some((td) => dist(td.center, C) * mPerPt < diamM * 0.55);
      if (!wallTooClose && !hasTableInside) {
        const outline = Array.from({ length: 24 }, (_, k) => ({
          x: C.x + rPt * Math.cos((k / 24) * Math.PI * 2),
          y: C.y + rPt * Math.sin((k / 24) * Math.PI * 2),
        }));
        out.push({
          id: '',
          typeId: '',
          layer: 'CHAIR-RING-RECOVERY',
          family: 'furniture',
          kind: 'table',
          subtype,
          room: commonRoom ?? (isMeeting ? 'meeting' : 'dining'),
          sourceMode: 'broad',
          confidence: 0.88,
          customModel: false,
          shape: 'round',
          outline,
          center: C,
          widthM: r3(diamM),
          depthM: r3(diamM),
          angle: 0,
          areaM2: r3(Math.PI * (diamM / 2) ** 2),
          heightM: 0.75,
          label: isMeeting ? 'Round Meeting Table' : 'Round Dining Table',
          vectorIds: [],
          metrics: { busy: 1, fill: 0.79, solidity: 1, circularity: 0.96, corners: 0, bandM: r3(diamM) },
        });
        continue;
      }
    }

    // Case B: Rectangular / boat conference or dining table enclosed by opposing chair rows
    const left = projected.filter((q) => q.v < -0.32);
    const right = projected.filter((q) => q.v > 0.32);
    if (left.length < 2 || right.length < 2) continue;

    const leftInners = left.map((q) => q.v + q.halfSpan).sort((a, b) => a - b);
    const rightInners = right.map((q) => q.v - q.halfSpan).sort((a, b) => a - b);
    const vLeft = leftInners[Math.min(leftInners.length - 1, Math.floor(leftInners.length * 0.75))]!;
    const vRight = rightInners[Math.max(0, Math.floor(rightInners.length * 0.25))]!;
    const clearShortM = vRight - vLeft;
    if (clearShortM < 0.62 || clearShortM > 2.45) continue;

    const sideSeats = [...left, ...right];
    const uMinSide = Math.min(...sideSeats.map((q) => q.u));
    const uMaxSide = Math.max(...sideSeats.map((q) => q.u));
    let uStart = uMinSide - 0.22;
    let uEnd = uMaxSide + 0.22;

    const endCapBand = Math.max(0.32, clearShortM * 0.48);
    const headSeats = projected.filter((q) => Math.abs(q.v) <= endCapBand && q.u < uMinSide - 0.05);
    const footSeats = projected.filter((q) => Math.abs(q.v) <= endCapBand && q.u > uMaxSide + 0.05);
    if (headSeats.length > 0) {
      const headInner = Math.max(...headSeats.map((q) => q.u + q.halfSpan));
      if (headInner < uMinSide + 0.15) uStart = headInner + 0.04;
    }
    if (footSeats.length > 0) {
      const footInner = Math.min(...footSeats.map((q) => q.u - q.halfSpan));
      if (footInner > uMaxSide - 0.15) uEnd = footInner - 0.04;
    }

    const tableLongM = uEnd - uStart;
    const tableShortM = Math.max(0.72, clearShortM - 0.06);
    if (tableLongM < 1.05 || tableLongM > 11.5 || tableLongM < tableShortM * 0.9) continue;

    const uMid = (uStart + uEnd) / 2;
    const vMid = (vLeft + vRight) / 2;
    const center: Vec2 = {
      x: cx + pt(ux * uMid + vx * vMid),
      y: cy + pt(uy * uMid + vy * vMid),
    };
    const endA: Vec2 = {
      x: cx + pt(ux * (uStart + 0.12) + vx * vMid),
      y: cy + pt(uy * (uStart + 0.12) + vy * vMid),
    };
    const endB: Vec2 = {
      x: cx + pt(ux * (uEnd - 0.12) + vx * vMid),
      y: cy + pt(uy * (uEnd - 0.12) + vy * vMid),
    };
    if (crossesWall(endA, endB)) continue;

    const hlPt = pt(tableLongM / 2);
    const hsPt = pt(tableShortM / 2);
    const outline: Vec2[] = [
      { x: center.x - ux * hlPt - vx * hsPt, y: center.y - uy * hlPt - vy * hsPt },
      { x: center.x + ux * hlPt - vx * hsPt, y: center.y + uy * hlPt - vy * hsPt },
      { x: center.x + ux * hlPt + vx * hsPt, y: center.y + uy * hlPt + vy * hsPt },
      { x: center.x - ux * hlPt + vx * hsPt, y: center.y - uy * hlPt + vy * hsPt },
    ];
    if (existingTablesOrDesks.some((td) => pointInPolygon(td.center, outline) || pointInPolygon(center, td.outline))) {
      continue;
    }

    let normAngle = theta % Math.PI;
    if (normAngle < 0) normAngle += Math.PI;
    out.push({
      id: '',
      typeId: '',
      layer: 'CHAIR-RING-RECOVERY',
      family: 'furniture',
      kind: 'table',
      subtype,
      room: commonRoom ?? (isMeeting ? 'meeting' : 'dining'),
      sourceMode: 'broad',
      confidence: 0.9,
      customModel: false,
      shape: 'rect',
      outline,
      center,
      widthM: r3(tableLongM),
      depthM: r3(tableShortM),
      angle: Math.round(normAngle * 1000) / 1000,
      areaM2: r3(tableLongM * tableShortM),
      heightM: 0.75,
      label: isMeeting ? `Conference Table (${cl.length} Pax)` : `Dining Table (${cl.length} Seat)`,
      vectorIds: [],
      metrics: { busy: 1, fill: 1, solidity: 1, circularity: 0.74, corners: 4, bandM: r3(tableShortM) },
    });
  }
  return out;
}

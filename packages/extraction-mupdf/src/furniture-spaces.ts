/**
 * Space-first furniture reading.
 *
 * What an architect reads first on a plan is the name of each space. A space called
 * WORKSTATIONS holds desks with task chairs, MEETING ROOM a table with chairs round it,
 * KITCHENETTE a counter along a wall with a sink in it, a private OFFICE a desk with a
 * chair behind it and visitors' chairs in front. This stage:
 *
 * 1. finds the named spaces: each label (lines of one name joined, "MEETING" / "AREA")
 *    is taken to the region of the plan it stands in, bounded by the walls (door
 *    openings closed), and spaces sharing an open region split it by walking distance;
 * 2. traces, inside each space, the drawing's own linework on any layer that is not a
 *    wall, door, window, dimension, text or hatch layer, minus what the wall, door,
 *    window and column readers claimed, and minus regular grids (ceiling tiles, stair
 *    treads, hatch). Rectangles are found from the lines that draw their four sides,
 *    so a desk stays a desk where a chair or a return is drawn over its edge; other
 *    symbols are the connected strokes left over (chairs, round tables, sinks);
 * 3. keeps what the space's own furniture would make, in the arrangement it would
 *    have: desks in a run or bench with chairs at them, a table with chairs round it,
 *    a counter along a wall, storage against a wall, a coffee table among seats.
 *
 * It adds only what the other readers missed, and it corrects names the arrangement
 * contradicts: a chair-sized "table" standing round a meeting table is a chair.
 */
import type { Bounds, MuVector, Vec2 } from './vector-device';
import { roomOfLabel, type FurnitureSubtype, type PieceSubPart, type RoomContext } from './furniture-symbols';

type Room = Exclude<RoomContext, null>;
type Kind = 'seat' | 'sofa' | 'table' | 'side-table' | 'desk' | 'bed' | 'storage' | 'equipment' | 'joinery';
type Family = 'furniture' | 'equipment' | 'joinery';
type Shape = 'round' | 'rect' | 'curved' | 'l-shape' | 'free';

export interface SpaceText { text: string; x: number; y: number; w: number; h: number }
export interface SpaceWall { a: Vec2; b: Vec2; t?: number }
/** A piece another reader already found (page points). */
export interface SpaceExisting {
  kind: string;
  subtype?: string;
  outline: Vec2[];
  center: Vec2;
  widthM: number;
  depthM: number;
  /** Read from layer-free linework (not a furniture layer): a merger of several pieces may be undone. */
  broad?: boolean;
  /** The page vectors it is drawn with. */
  vectorIds?: readonly string[];
  /** What it is was settled from its drawing (a cupboard's doors): no name or arrangement changes it. */
  settled?: boolean;
}

export interface ReadSpace {
  id: string;
  label: string;
  room: Room;
  /** An open workspace (WORKSTATIONS, OPEN OFFICE, WORK AREA…) rather than a private office. */
  workstations: boolean;
  at: Vec2;
  areaM2: number;
  bounds: Bounds;
}

export interface SpacePiece {
  spaceId: string;
  room: Room;
  family: Family;
  kind: Kind;
  subtype?: FurnitureSubtype;
  shape: Shape;
  outline: Vec2[];
  center: Vec2;
  widthM: number;
  depthM: number;
  /** Direction of the long side, page radians. */
  angle: number;
  areaM2: number;
  heightM: number;
  confidence: number;
  customModel: boolean;
  vectorIds: string[];
  /** Its linework (for facing). */
  lines: Vec2[][];
  subParts?: PieceSubPart[];
  /** The layer most of its ink is on. */
  layer: string;
}

/** A correction to a piece another reader found (index into `existing`). */
export interface SpaceFix {
  index: number;
  kind: Kind;
  subtype?: FurnitureSubtype;
  heightM: number;
  /** The room it stands in, when this stage named it from the room. */
  room?: Room;
  family?: Family;
  /** Built to its own outline (or not: a catalogue piece). */
  customModel?: boolean;
}

export interface SpaceReadResult {
  spaces: ReadSpace[];
  pieces: SpacePiece[];
  fixes: SpaceFix[];
  /** Pieces another reader found that were several pieces traced as one (indexes into `existing`): replaced by the pieces read here. */
  removes: number[];
  ms: number;
}

export interface SpaceInput {
  vectors: readonly MuVector[];
  texts: readonly SpaceText[];
  walls: readonly SpaceWall[];
  mPerPt: number;
  within?: Bounds | null;
  /** Root ids of vectors other readers explain (walls, doors, windows, columns). */
  claimed?: ReadonlySet<string>;
  /** Layers that never hold furniture (dimensions, text, hatch, walls…). */
  skipLayer?: (layer: string) => boolean;
  existing?: readonly SpaceExisting[];
  /** Audit hook: every rectangle and symbol traced in a space. */
  debug?: (space: ReadSpace, rects: { wM: number; dM: number; center: Vec2; wallShare: number; detailM: number; seats: number; run?: boolean; claimedFront?: boolean }[], symbols: { wM: number; dM: number; center: Vec2; curveShare: number; bendShare: number; n: number }[]) => void;
}

export const SPACE_DEFAULTS = {
  /** Raster cell for finding the spaces. */
  cellM: 0.1,
  /** Openings up to twice this wide (doors) are closed while a space is flooded. */
  closeM: 0.5,
  /** Furthest walking distance from a label that still belongs to its space. */
  reachM: 12,
  /** Ends of lines this close meet. */
  snapM: 0.015,
  /** A side of a rectangle counts as drawn when lines cover this share of it. */
  sideCover: 0.75,
};

const WORKSTATION_RE = /\b(work\s*stations?|open\s*(?:plan|office)|work\s*(?:area|space|zone)|workspace|hot[\s-]*desk(?:ing)?|co[\s-]*working|staff\s*area|desking|cubicles?)\b/i;
/** Rooms whose furniture this stage reads. */
const READ_ROOMS = new Set<Room>(['office', 'meeting', 'kitchen', 'commercial-kitchen', 'dining', 'reception', 'lounge', 'bedroom', 'wc']);

// ---------------------------------------------------------------- geometry helpers

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

function segDist2(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = a.x + t * dx - p.x, qy = a.y + t * dy - p.y;
  return qx * qx + qy * qy;
}

function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function polygonArea(pts: readonly Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

function convexHull(points: readonly Vec2[]): Vec2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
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

/** Smallest box round a convex hull: long side, short side, direction of the long side, centre. */
function minBox(hull: readonly Vec2[]): { w: number; d: number; angle: number; c: Vec2 } {
  if (hull.length < 3) {
    const xs = hull.map((p) => p.x), ys = hull.map((p) => p.y);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    return { w: Math.max(w, h), d: Math.min(w, h), angle: w >= h ? 0 : Math.PI / 2, c: { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 } };
  }
  let best = { area: Infinity, w: 0, d: 0, angle: 0, c: { x: 0, y: 0 } };
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const cos = Math.cos(ang), sin = Math.sin(ang);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of hull) {
      const u = p.x * cos + p.y * sin, v = -p.x * sin + p.y * cos;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area < best.area) {
      const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
      const c = { x: uc * cos - vc * sin, y: uc * sin + vc * cos };
      const long = u1 - u0 >= v1 - v0;
      best = { area, w: long ? u1 - u0 : v1 - v0, d: long ? v1 - v0 : u1 - u0, angle: long ? ang : ang + Math.PI / 2, c };
    }
  }
  return { w: best.w, d: best.d, angle: best.angle, c: best.c };
}

function bez(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

/** A vector's linework as straight pieces; curves are cut into short chords and marked. */
function vectorSegments(v: MuVector, steps = 6): { a: Vec2; b: Vec2; curve: boolean }[] {
  const out: { a: Vec2; b: Vec2; curve: boolean }[] = [];
  let first: Vec2 | null = null;
  let last: Vec2 | null = null;
  for (const c of v.commands as Array<Record<string, any>>) {
    if (c.op === 'M') {
      first = last = { x: c.x, y: c.y };
    } else if (c.op === 'L' && last) {
      const p = { x: c.x, y: c.y };
      out.push({ a: last, b: p, curve: false });
      last = p;
    } else if (c.op === 'C' && last) {
      let prev = last;
      for (let k = 1; k <= steps; k++) {
        const p = bez(last, c.p1, c.p2, c.p3, k / steps);
        out.push({ a: prev, b: p, curve: true });
        prev = p;
      }
      last = c.p3;
    } else if (c.op === 'Z' && first && last) {
      if (dist(first, last) > 1e-6) out.push({ a: last, b: first, curve: false });
      last = first;
    }
  }
  return out;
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
  union(a: number, b: number) {
    const x = this.find(a), y = this.find(b);
    if (x !== y) this.p[x] = y;
  }
}

// ---------------------------------------------------------------- 1. spaces

/**
 * Walls with no section marks where the drawing marks its walls: when most walls are
 * hatched or filled in section, a short one drawn as two bare lines is a piece of furniture
 * the wall reader took for a wall (a breakfast bar, a counter's end panel).
 */
export function unmarkedWalls(walls: readonly SpaceWall[], vectors: readonly MuVector[], mPerPt: number): Set<SpaceWall> {
  const out = new Set<SpaceWall>();
  const pt = (m: number) => m / mPerPt;
  const thick = walls.filter((w) => (w.t ?? 0) * mPerPt >= 0.12 && dist(w.a, w.b) * mPerPt >= 0.2);
  if (thick.length < 6) return out;
  // section marks: hatch strokes across the page's axes (long enough to cross a wall), and solid fills
  const cell = pt(1);
  const grid = new Map<string, { p: Vec2; len: number }[]>();
  const put = (p: Vec2, len: number) => { const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`; (grid.get(k) ?? grid.set(k, []).get(k)!).push({ p, len }); };
  for (const v of vectors) {
    if (v.sourceRootId) continue;
    const b = v.bounds;
    if (Math.max(b[2] - b[0], b[3] - b[1]) > pt(1.5)) continue;
    if (v.operation === 'fill-path') { put({ x: (b[0] + b[2]) / 2, y: (b[1] + b[3]) / 2 }, Infinity); continue; }
    if (v.operation !== 'stroke-path') continue;
    let last: Vec2 | null = null;
    for (const c of v.commands as Array<Record<string, any>>) {
      if (c.op === 'M') last = { x: c.x, y: c.y };
      else if (c.op === 'L' && last) {
        const dx = c.x - last.x, dy = c.y - last.y, L = Math.hypot(dx, dy);
        if (L > 0 && L <= pt(0.6) && Math.abs(Math.abs(dx) - Math.abs(dy)) <= L * 0.45) put({ x: (c.x + last.x) / 2, y: (c.y + last.y) / 2 }, L);
        last = { x: c.x, y: c.y };
      } else if (c.op === 'C') last = { x: c.p3.x, y: c.p3.y };
    }
  }
  const marks = (w: SpaceWall) => {
    const L = dist(w.a, w.b);
    const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L, half = (w.t ?? 0) / 2;
    // a long wall is judged away from its ends (another wall's hatch reaches into them)
    const end = L >= 8 * half ? 2 * half : 0;
    const x0 = Math.min(w.a.x, w.b.x) - half, x1 = Math.max(w.a.x, w.b.x) + half, y0 = Math.min(w.a.y, w.b.y) - half, y1 = Math.max(w.a.y, w.b.y) + half;
    let n = 0;
    for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++) for (let gy = Math.floor(y0 / cell); gy <= Math.floor(y1 / cell); gy++) {
      for (const { p, len } of grid.get(`${gx},${gy}`) ?? []) {
        if (len < Math.max(pt(0.05), half)) continue; // a hatch line crosses the wall; a burner's polygon does not
        const u = (p.x - w.a.x) * ux + (p.y - w.a.y) * uy, v = (p.x - w.a.x) * -uy + (p.y - w.a.y) * ux;
        if (u >= end && u <= L - end && Math.abs(v) <= half * 0.9) n++;
      }
    }
    return n;
  };
  const marked = thick.map((w) => marks(w));
  // (by length: the drawing's walls are long, what was taken for walls is short)
  let all = 0, withMarks = 0;
  thick.forEach((w, k) => { const L = dist(w.a, w.b); all += L; if (marked[k] > 0) withMarks += L; });
  if (withMarks < all * 0.7) return out;
  // (a stretch of glazing in a wall's line is no furniture: it continues a marked wall)
  const markedWalls = thick.filter((w, k) => marked[k] > 0 && dist(w.a, w.b) * mPerPt >= 0.6);
  const continuesWall = (w: SpaceWall) => {
    const L = dist(w.a, w.b), ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L;
    return markedWalls.some((o) => {
      const Lo = dist(o.a, o.b), ox = (o.b.x - o.a.x) / Lo, oy = (o.b.y - o.a.y) / Lo;
      if (Math.abs(ux * oy - uy * ox) > 0.05) return false;
      if (Math.abs((o.a.x - w.a.x) * -uy + (o.a.y - w.a.y) * ux) > Math.max(w.t ?? 0, o.t ?? 0) / 2) return false;
      const along = [o.a, o.b].map((q) => (q.x - w.a.x) * ux + (q.y - w.a.y) * uy);
      const gap = Math.max(Math.min(...along) - L, -Math.max(...along), 0);
      return gap * mPerPt <= 1.5;
    });
  };
  thick.forEach((w, k) => { if (marked[k] === 0 && dist(w.a, w.b) * mPerPt <= 4 && !continuesWall(w)) out.add(w); });
  return out;
}

/** A space's room: its name's, or a guest room's when the name is just ROOM (G-001 ROOM, ROOM 12). */
export function roomOfSpace(text: string): RoomContext {
  const room = roomOfLabel(text);
  if (room) return room;
  const core = text
    .replace(/\b\d{3,5}\s*[x\u00d7]\s*\d{3,5}\b/gi, ' ')
    .replace(/\b[a-z]{0,3}[-.]?\d{1,4}[a-z]?\b/gi, ' ')
    .replace(/[^a-z ]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /^(?:guest |hotel )?room$/i.test(core) ? 'bedroom' : null;
}

/**
 * Walls the wall reader made from furniture: a short run of two close lines (a sink's, a
 * fridge's or a counter end's double line, under 7.5 cm apart), and a short thick block
 * that continues no wall of its thickness (a hob's burner grid). Spaces are found without
 * them, so the furniture they stand on stays in its space.
 */
export function furnitureMadeWalls(walls: readonly SpaceWall[], mPerPt: number): Set<SpaceWall> {
  const out = new Set<SpaceWall>();
  const len = (w: SpaceWall) => dist(w.a, w.b);
  for (const w of walls) {
    const L = len(w) * mPerPt, t = (w.t ?? 0) * mPerPt;
    if (!(t > 0)) continue;
    if (t < 0.075 && L < 1.6) { out.add(w); continue; }
    if (!(t >= 0.15 && L < 1.0 && L < 2.2 * t)) continue;
    // a nib of a wall lies on the line of a longer wall as thick (a row of such blocks, as a
    // dashed boundary line beside a wall face makes, protects none of them)
    const ux = (w.b.x - w.a.x) / (len(w) || 1), uy = (w.b.y - w.a.y) / (len(w) || 1);
    const nib = walls.some((o) => {
      if (o === w || !o.t || Math.abs(o.t - (w.t ?? 0)) > 0.3 * (w.t ?? 0) || len(o) * mPerPt < 1.0) return false;
      const ox = (o.b.x - o.a.x) / (len(o) || 1), oy = (o.b.y - o.a.y) / (len(o) || 1);
      if (Math.abs(ux * oy - uy * ox) > 0.05) return false;
      const off = Math.abs((o.a.x - w.a.x) * -uy + (o.a.y - w.a.y) * ux);
      if (off > (w.t ?? 0) / 2) return false;
      const along = [o.a, o.b].map((p) => (p.x - w.a.x) * ux + (p.y - w.a.y) * uy);
      const lo = Math.min(...along), hi = Math.max(...along);
      const gap = Math.max(lo - len(w), -hi, 0);
      return gap * mPerPt <= 2.5;
    });
    if (!nib) out.add(w);
  }
  return out;
}

interface Phrase { text: string; at: Vec2; h: number }

/** Space names: lines of text stacked as one name are joined ("MEETING" over "AREA"). */
export function spaceLabels(texts: readonly SpaceText[], within: Bounds | null | undefined): Phrase[] {
  const lines = texts
    .map((t) => ({ text: t.text.replace(/\s+/g, ' ').trim(), x: t.x, y: t.y, w: t.w, h: t.h, cx: t.x + t.w / 2 }))
    .filter((t) => /[a-z]/i.test(t.text) && t.text.length <= 40 && t.h > 0)
    .filter((t) => !within || (t.cx >= within[0] && t.cx <= within[2] && t.y + t.h / 2 >= within[1] && t.y + t.h / 2 <= within[3]))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const used = new Set<number>();
  const out: Phrase[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i)) continue;
    const group = [lines[i]];
    used.add(i);
    let last = lines[i];
    for (let j = i + 1; j < lines.length && group.length < 4; j++) {
      if (used.has(j)) continue;
      const t = lines[j];
      const gap = t.y - (last.y + last.h);
      if (gap > last.h * 1.2) break;
      if (gap < -last.h * 0.3) continue;
      const sameSize = t.h >= last.h * 0.7 && t.h <= last.h * 1.4;
      const aligned = Math.abs(t.cx - last.cx) <= Math.max(t.w, last.w) / 2 + last.h;
      if (sameSize && aligned) { group.push(t); used.add(j); last = t; }
    }
    const text = group.map((g) => g.text).join(' ');
    if (text.split(' ').length > 6) continue;
    const x0 = Math.min(...group.map((g) => g.x)), x1 = Math.max(...group.map((g) => g.x + g.w));
    const y0 = group[0].y, y1 = group[group.length - 1].y + group[group.length - 1].h;
    out.push({ text, at: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, h: group[0].h });
  }
  return out;
}

interface Raster {
  x0: number; y0: number; cell: number; W: number; H: number;
  owner: Int16Array;
}

function ownerAt(r: Raster, p: Vec2): number {
  const i = Math.floor((p.x - r.x0) / r.cell), j = Math.floor((p.y - r.y0) / r.cell);
  if (i < 0 || j < 0 || i >= r.W || j >= r.H) return -1;
  return r.owner[j * r.W + i];
}

/** Each named space as the plan region its label stands in. */
function mapSpaces(phrases: readonly { text: string; at: Vec2; room: Room; workstations: boolean }[], walls: readonly SpaceWall[], within: Bounds, pt: (m: number) => number, cfg: typeof SPACE_DEFAULTS, closed?: Bounds[]): { spaces: ReadSpace[]; raster: Raster } {
  const pad = pt(1);
  const x0 = within[0] - pad, y0 = within[1] - pad, x1 = within[2] + pad, y1 = within[3] + pad;
  const areaPt2 = (x1 - x0) * (y1 - y0);
  const cell = Math.max(pt(cfg.cellM), Math.sqrt(areaPt2 / 1.2e6));
  const W = Math.max(1, Math.ceil((x1 - x0) / cell)), H = Math.max(1, Math.ceil((y1 - y0) / cell));
  const N = W * H;
  const obst = new Uint8Array(N);
  for (const w of walls) {
    const half = Math.max((w.t && w.t > 0 ? w.t : pt(0.12)) / 2, pt(0.04)) + cell * 0.5;
    const bx0 = Math.max(0, Math.floor((Math.min(w.a.x, w.b.x) - half - x0) / cell));
    const bx1 = Math.min(W - 1, Math.floor((Math.max(w.a.x, w.b.x) + half - x0) / cell));
    const by0 = Math.max(0, Math.floor((Math.min(w.a.y, w.b.y) - half - y0) / cell));
    const by1 = Math.min(H - 1, Math.floor((Math.max(w.a.y, w.b.y) + half - y0) / cell));
    for (let j = by0; j <= by1; j++) for (let i = bx0; i <= bx1; i++) {
      const c = { x: x0 + (i + 0.5) * cell, y: y0 + (j + 0.5) * cell };
      if (segDist2(c, w.a, w.b) <= half * half) obst[j * W + i] = 1;
    }
  }
  // Chamfer distance to the nearest wall cell (3 per straight step, 4 per diagonal).
  const BIG = 1 << 28;
  const dw = new Int32Array(N).fill(BIG);
  for (let k = 0; k < N; k++) if (obst[k]) dw[k] = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const k = j * W + i;
    let v = dw[k];
    if (i > 0) v = Math.min(v, dw[k - 1] + 3);
    if (j > 0) {
      v = Math.min(v, dw[k - W] + 3);
      if (i > 0) v = Math.min(v, dw[k - W - 1] + 4);
      if (i < W - 1) v = Math.min(v, dw[k - W + 1] + 4);
    }
    dw[k] = v;
  }
  for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
    const k = j * W + i;
    let v = dw[k];
    if (i < W - 1) v = Math.min(v, dw[k + 1] + 3);
    if (j < H - 1) {
      v = Math.min(v, dw[k + W] + 3);
      if (i < W - 1) v = Math.min(v, dw[k + W + 1] + 4);
      if (i > 0) v = Math.min(v, dw[k + W - 1] + 4);
    }
    dw[k] = v;
  }
  const closeC = Math.round((pt(cfg.closeM) / cell) * 3);
  const core = (k: number) => dw[k] >= closeC;
  // Seeds: the label's cell, or the nearest open cell within 2 m.
  const owner = new Int16Array(N).fill(-1);
  const gd = new Float32Array(N).fill(Infinity);
  const heap: number[][] = []; // bucket queue by integer walking cost
  const push = (k: number, cost: number, o: number) => {
    if (cost >= gd[k]) return;
    gd[k] = cost;
    owner[k] = o;
    (heap[cost] ??= []).push(k);
  };
  const reachC = Math.round((pt(cfg.reachM) / cell) * 3);
  phrases.forEach((ph, o) => {
    const ci = Math.floor((ph.at.x - x0) / cell), cj = Math.floor((ph.at.y - y0) / cell);
    let seed = -1;
    const maxR = Math.ceil(pt(2) / cell);
    for (let r = 0; r <= maxR && seed < 0; r++) {
      for (let dj = -r; dj <= r && seed < 0; dj++) for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const i = ci + di, j = cj + dj;
        if (i < 0 || j < 0 || i >= W || j >= H) continue;
        if (core(j * W + i)) { seed = j * W + i; break; }
      }
    }
    if (seed >= 0) push(seed, 0, o);
  });
  // Walking distance over the open cells: each cell goes to the nearest label.
  for (let cost = 0; cost < heap.length; cost++) {
    const b = heap[cost];
    if (!b) continue;
    for (const k of b) {
      if (gd[k] !== cost) continue;
      const i = k % W, j = (k / W) | 0, o = owner[k];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nk = nj * W + ni;
        if (!core(nk)) continue;
        const nc = cost + (di && dj ? 4 : 3);
        if (nc <= reachC) push(nk, nc, o);
      }
    }
    heap[cost] = undefined as never;
  }
  // Optional AI-only pass. Use the same door closing and wall raster as the
  // deterministic reader, even on sheets with no room text. Reject the exterior.
  if (closed) {
    const seen = new Uint8Array(N);
    const queue = new Int32Array(N);
    for (let start = 0; start < N && closed.length < 4096; start++) {
      if (seen[start] || !core(start)) continue;
      let end = 1, exterior = false;
      seen[start] = 1;
      queue[0] = start;
      for (let head = 0; head < end; head++) {
        const k = queue[head], i = k % W;
        if (!i || i === W - 1 || k < W || k >= N - W) exterior = true;
        for (const n of [k - W, k + W, k - 1, k + 1]) {
          if (n < 0 || n >= N || seen[n] || !core(n) || Math.abs(n % W - i) > 1) continue;
          seen[n] = 1;
          queue[end++] = n;
        }
      }
      if (exterior || end < 4) continue;
      for (let i = 0; i < end; i++) owner[queue[i]] = closed.length;
      closed.push([Infinity, Infinity, -Infinity, -Infinity]);
    }
  }
  // Grow each space back to its walls (the closing took a band off every wall face), into
  // the corners too (diagonal steps).
  let frontier: number[] = [];
  for (let k = 0; k < N; k++) if (owner[k] >= 0) frontier.push(k);
  const growSteps = Math.ceil(pt(cfg.closeM) / cell) + 1;
  for (let s = 0; s < growSteps && frontier.length; s++) {
    const next: number[] = [];
    for (const k of frontier) {
      const i = k % W, j = (k / W) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= W || nj >= H) continue;
        const nk = nj * W + ni;
        if (obst[nk] || owner[nk] >= 0) continue;
        owner[nk] = owner[k];
        next.push(nk);
      }
    }
    frontier = next;
  }
  const spaces: ReadSpace[] = phrases.map((ph, o) => ({ id: `sp_${o + 1}`, label: ph.text, room: ph.room, workstations: ph.workstations, at: ph.at, areaM2: 0, bounds: [Infinity, Infinity, -Infinity, -Infinity] as Bounds }));
  const cellM2 = (cell * cell) / (pt(1) * pt(1));
  for (let k = 0; k < N; k++) {
    const o = owner[k];
    if (o < 0) continue;
    const s = spaces[o];
    if (closed) {
      const b = closed[o], x = x0 + (k % W) * cell, y = y0 + Math.floor(k / W) * cell;
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y);
      b[2] = Math.max(b[2], x + cell); b[3] = Math.max(b[3], y + cell);
      continue;
    }
    s.areaM2 += cellM2;
    const i = k % W, j = (k / W) | 0;
    const bx = x0 + i * cell, by = y0 + j * cell;
    if (bx < s.bounds[0]) s.bounds[0] = bx;
    if (by < s.bounds[1]) s.bounds[1] = by;
    if (bx + cell > s.bounds[2]) s.bounds[2] = bx + cell;
    if (by + cell > s.bounds[3]) s.bounds[3] = by + cell;
  }
  for (const s of spaces) s.areaM2 = Math.round(s.areaM2 * 10) / 10;
  return { spaces, raster: { x0, y0, cell, W, H, owner } };
}

// ---------------------------------------------------------------- 2. linework in a space

interface Ink { a: Vec2; b: Vec2; len: number; curve: boolean; wall: boolean; vid: string; layer: string; /** Wall faces: length of their wall. */ wallLen?: number; /** Wall faces: their wall is short and far thicker than the drawing's walls (a desk or a rug and sofa the wall reader joined). */ odd?: boolean; dashed?: boolean; /** Claimed by another reader (a column, a window): only a sink or hob is looked for in it. */ claimed?: boolean }

/**
 * Lines drawn as a regular grid (ceiling tiles, treads, louvres, hatch): six or more
 * parallel lines of about one extent at one even spacing. Pieces of one line (a grid
 * drawn as dashes between its crossings) are joined first.
 */
function textureLines(ink: readonly Ink[], pt: (m: number) => number): Set<number> {
  const out = new Set<number>();
  type L = { off: number; lo: number; hi: number; ids: number[] };
  const byDir = new Map<number, { ux: number; uy: number; segs: { i: number; off: number; lo: number; hi: number }[] }>();
  ink.forEach((s, i) => {
    if (s.curve || s.wall || s.len < pt(0.03)) return;
    let a = (Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI;
    a = ((a % 180) + 180) % 180;
    const k = Math.round(a / 2) % 90;
    let g = byDir.get(k);
    if (!g) {
      const th = (k * 2 * Math.PI) / 180;
      g = { ux: Math.cos(th), uy: Math.sin(th), segs: [] };
      byDir.set(k, g);
    }
    const nx = -g.uy, ny = g.ux;
    const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
    const pa = s.a.x * g.ux + s.a.y * g.uy, pb = s.b.x * g.ux + s.b.y * g.uy;
    g.segs.push({ i, off: m.x * nx + m.y * ny, lo: Math.min(pa, pb), hi: Math.max(pa, pb) });
  });
  const tolOff = pt(0.006);
  for (const g of byDir.values()) {
    if (g.segs.length < 6) continue;
    g.segs.sort((a, b) => a.off - b.off);
    const lines: L[] = [];
    for (const sg of g.segs) {
      const l = lines[lines.length - 1];
      if (l && sg.off - l.off <= tolOff) { l.lo = Math.min(l.lo, sg.lo); l.hi = Math.max(l.hi, sg.hi); l.ids.push(sg.i); }
      else lines.push({ off: sg.off, lo: sg.lo, hi: sg.hi, ids: [sg.i] });
    }
    if (lines.length < 6) continue;
    // runs of evenly spaced lines of about one extent, side by side
    let start = 0;
    const flush = (from: number, to: number) => {
      if (to - from + 1 >= 6) for (let k = from; k <= to; k++) for (const id of lines[k].ids) out.add(id);
    };
    for (let k = 1; k <= lines.length; k++) {
      let ok = k < lines.length;
      if (ok) {
        const a = lines[k - 1], b = lines[k];
        const gap = b.off - a.off;
        const ext = Math.max(a.hi - a.lo, b.hi - b.lo);
        ok = gap >= pt(0.02) && gap <= pt(0.45)
          && Math.abs(a.lo - b.lo) <= ext * 0.25 && Math.abs(a.hi - b.hi) <= ext * 0.25;
        if (ok && k - start >= 2) {
          const prevGap = a.off - lines[k - 2].off;
          ok = Math.abs(gap - prevGap) <= Math.max(prevGap * 0.2, pt(0.01));
        }
      }
      if (!ok) { flush(start, k - 1); start = k; }
    }
  }
  return out;
}

/**
 * A counter or a run of cabinets is often drawn as one line along a wall, its ends left
 * to the walls it runs into: the strip between that line and the wall face.
 */
function wallRuns(ink: readonly Ink[], usable: (i: number) => boolean, pt: (m: number) => number, minDepthM: number, maxDepthM: number): { quad: Vec2[]; front: number; ids: number[]; face: number }[] {
  const out: { quad: Vec2[]; front: number; ids: number[]; face: number }[] = [];
  const faces = ink.map((s, i) => ({ s, i })).filter((x) => x.s.wall && (x.s.wallLen ?? 0) >= pt(1.2));
  // the pieces of one line drawn in parts (a counter's front broken round a hob or a sink) join first
  type Line = { a: Vec2; b: Vec2; len: number; ids: number[]; claimed: boolean; dashed: boolean };
  const segs: { i: number; key: number; off: number; lo: number; hi: number; ux: number; uy: number }[] = [];
  ink.forEach((s, i) => {
    if (!usable(i) || s.wall || s.curve || s.len < pt(0.05)) return;
    let a = (Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI;
    a = ((a % 180) + 180) % 180;
    const key = Math.round(a) % 180;
    const th = (key * Math.PI) / 180, ux = Math.cos(th), uy = Math.sin(th);
    const pa = s.a.x * ux + s.a.y * uy, pb = s.b.x * ux + s.b.y * uy;
    segs.push({ i, key, off: ((s.a.x + s.b.x) / 2) * -uy + ((s.a.y + s.b.y) / 2) * ux, lo: Math.min(pa, pb), hi: Math.max(pa, pb), ux, uy });
  });
  segs.sort((p, q) => p.key - q.key || p.off - q.off || p.lo - q.lo);
  const lines: Line[] = [];
  let cur: (typeof segs)[number][] = [];
  const flush = () => {
    if (!cur.length) return;
    // runs along the line, joined across gaps up to 3 cm
    const byLo = [...cur].sort((p, q) => p.lo - q.lo);
    let g = [byLo[0]], hi = byLo[0].hi;
    const emit = () => {
      const lo = Math.min(...g.map((x) => x.lo)), off = g.reduce((t, x) => t + x.off, 0) / g.length, { ux, uy } = g[0];
      const P = (t: number): Vec2 => ({ x: t * ux - off * uy, y: t * uy + off * ux });
      lines.push({ a: P(lo), b: P(hi), len: hi - lo, ids: g.map((x) => x.i), claimed: g.some((x) => ink[x.i].claimed), dashed: g.every((x) => ink[x.i].dashed) });
    };
    for (const x of byLo.slice(1)) {
      if (x.lo <= hi + pt(0.03)) { g.push(x); hi = Math.max(hi, x.hi); } else { emit(); g = [x]; hi = x.hi; }
    }
    emit();
    cur = [];
  };
  for (const x of segs) {
    const last = cur[cur.length - 1];
    if (last && (x.key !== last.key || x.off - cur[0].off > pt(0.01))) flush();
    cur.push(x);
  }
  flush();
  // a hatch line (many lines side by side, close together) is no counter's front
  const hatch = (s: Line) => {
    const ux = (s.b.x - s.a.x) / s.len, uy = (s.b.y - s.a.y) / s.len;
    const off = (p: Vec2) => p.x * -uy + p.y * ux, along = (p: Vec2) => p.x * ux + p.y * uy;
    const o = off(s.a), lo = Math.min(along(s.a), along(s.b)), hi = Math.max(along(s.a), along(s.b));
    let n = 0;
    for (const t of lines) {
      if (t === s || t.len < pt(0.2)) continue;
      const tx = (t.b.x - t.a.x) / t.len, ty = (t.b.y - t.a.y) / t.len;
      if (Math.abs(ux * ty - uy * tx) > 0.02 || Math.abs(off(t.a) - o) > pt(0.4) || Math.abs(off(t.a) - o) < pt(0.01)) continue;
      const tl = Math.min(along(t.a), along(t.b)), th = Math.max(along(t.a), along(t.b));
      if (Math.min(hi, th) - Math.max(lo, tl) >= (hi - lo) * 0.3) n++;
      if (n >= 4) return true;
    }
    return false;
  };
  lines.forEach((s, li) => {
    if (s.len < pt(0.6) || hatch(s)) return;
    const ux = (s.b.x - s.a.x) / s.len, uy = (s.b.y - s.a.y) / s.len;
    for (const { s: f, i: fi } of faces) {
      const fx = (f.b.x - f.a.x) / f.len, fy = (f.b.y - f.a.y) / f.len;
      if (Math.abs(ux * fy - uy * fx) > 0.05) continue; // not parallel (3°)
      // distance of the line from the face's line
      const nx = -fy, ny = fx;
      const da = (s.a.x - f.a.x) * nx + (s.a.y - f.a.y) * ny;
      const db = (s.b.x - f.a.x) * nx + (s.b.y - f.a.y) * ny;
      if (Math.sign(da) !== Math.sign(db)) continue;
      const d = (Math.abs(da) + Math.abs(db)) / 2;
      if (d < pt(minDepthM) || d > pt(maxDepthM)) continue;
      // the face must run along most of the line
      const ta = (s.a.x - f.a.x) * fx + (s.a.y - f.a.y) * fy, tb = (s.b.x - f.a.x) * fx + (s.b.y - f.a.y) * fy;
      const lo = Math.max(Math.min(ta, tb), 0), hi = Math.min(Math.max(ta, tb), f.len);
      if (hi - lo < s.len * 0.25) continue;
      const pa = { x: s.a.x - da * nx, y: s.a.y - da * ny };
      const pb = { x: s.b.x - db * nx, y: s.b.y - db * ny };
      out.push({ quad: [s.a, s.b, pb, pa], front: li, ids: s.ids, face: fi });
    }
  });
  return out;
}

// ---------------------------------------------------------------- 3. rectangles and symbols

interface Rect {
  corners: Vec2[];
  center: Vec2;
  w: number; // long side, pt
  d: number; // short side, pt
  angle: number;
  /** Share of its outline drawn by wall faces. */
  wallShare: number;
  /** Ink ids drawing its sides. */
  sideInk: Set<number>;
  /** How much of its least drawn side is drawn. */
  minCover: number;
}

/** Rectangles whose four sides are drawn, in each main direction of the space's lines. */
function findRects(ink: readonly Ink[], usable: (i: number) => boolean, pt: (m: number) => number, cfg: typeof SPACE_DEFAULTS): Rect[] {
  const tol = pt(0.025);
  // main directions, by length of straight ink
  const hist = new Float64Array(180);
  ink.forEach((s, i) => {
    if (!usable(i) || s.curve || s.wall) return;
    let a = (Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI;
    a = ((a % 90) + 90) % 90;
    hist[Math.round(a) % 90] += s.len;
  });
  const dirs: number[] = [];
  for (let k = 0; k < 3; k++) {
    let best = -1, bv = 0;
    for (let a = 0; a < 90; a++) if (hist[a] > bv && dirs.every((d) => Math.min(Math.abs(a - d), 90 - Math.abs(a - d)) > 3)) { bv = hist[a]; best = a; }
    if (best < 0 || bv < pt(3)) break;
    dirs.push(best);
  }
  const out: Rect[] = [];
  const minS = pt(0.3), maxS = pt(4.2);
  for (const deg of dirs) {
    const th = (deg * Math.PI) / 180;
    const cos = Math.cos(th), sin = Math.sin(th);
    const U = (p: Vec2) => p.x * cos + p.y * sin;
    const V = (p: Vec2) => -p.x * sin + p.y * cos;
    type Line = { c: number; iv: [number, number][]; ids: number[] };
    const hs: { c: number; lo: number; hi: number; i: number }[] = [];
    const vs: { c: number; lo: number; hi: number; i: number }[] = [];
    ink.forEach((s, i) => {
      if (!usable(i) || s.curve || s.len < pt(0.05)) return;
      const ua = U(s.a), ub = U(s.b), va = V(s.a), vb = V(s.b);
      if (Math.abs(va - vb) <= Math.max(tol * 0.5, Math.abs(ua - ub) * 0.03)) hs.push({ c: (va + vb) / 2, lo: Math.min(ua, ub), hi: Math.max(ua, ub), i });
      else if (Math.abs(ua - ub) <= Math.max(tol * 0.5, Math.abs(va - vb) * 0.03)) vs.push({ c: (ua + ub) / 2, lo: Math.min(va, vb), hi: Math.max(va, vb), i });
    });
    const merge = (arr: typeof hs): Line[] => {
      arr.sort((a, b) => a.c - b.c);
      const lines: Line[] = [];
      for (const s of arr) {
        let l = lines.length ? lines[lines.length - 1] : null;
        if (!l || s.c - l.c > tol * 0.6) { l = { c: s.c, iv: [], ids: [] }; lines.push(l); }
        l.iv.push([s.lo, s.hi]);
        l.ids.push(s.i);
      }
      for (const l of lines) {
        l.iv.sort((a, b) => a[0] - b[0]);
        const m: [number, number][] = [];
        for (const iv of l.iv) {
          const last = m[m.length - 1];
          if (last && iv[0] <= last[1] + tol) last[1] = Math.max(last[1], iv[1]);
          else m.push([iv[0], iv[1]]);
        }
        l.iv = m;
      }
      return lines;
    };
    const H = merge(hs), Vl = merge(vs);
    const cover = (l: Line, lo: number, hi: number) => {
      let c = 0;
      for (const [a, b] of l.iv) {
        const o = Math.min(b, hi) - Math.max(a, lo);
        if (o > 0) c += o;
      }
      return c / Math.max(hi - lo, 1e-6);
    };
    const near = (lines: Line[], c: number) => lines.filter((l) => Math.abs(l.c - c) <= tol);
    // curve ink near a point: a rounded corner
    const curvePts: Vec2[] = [];
    ink.forEach((s, i) => { if (usable(i) && s.curve) curvePts.push({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }); });
    const curveNear = (u: number, v: number, r: number) => curvePts.some((p) => Math.abs(U(p) - u) <= r && Math.abs(V(p) - v) <= r);
    /** Coverage of [lo, hi] along line c, counting gaps at the ends that a corner arc fills. */
    const coverWithCorners = (l: Line, lo: number, hi: number, across: (along: number) => [number, number]) => {
      let c = cover(l, lo, hi);
      if (c >= cfg.sideCover || c < 0.45) return c;
      // leading and trailing gaps
      let first = Infinity, last = -Infinity;
      for (const [a, b] of l.iv) { if (b > lo && a < hi) { first = Math.min(first, Math.max(a, lo)); last = Math.max(last, Math.min(b, hi)); } }
      if (!Number.isFinite(first)) return c;
      const g0 = first - lo, g1 = hi - last, span = hi - lo;
      // only the ends may be open (rounded corners); between them the side is drawn
      if ((c * span) / Math.max(span - g0 - g1, 1e-6) < 0.92) return c;
      const r0 = Math.max(g0, tol) * 1.2, r1 = Math.max(g1, tol) * 1.2;
      const [p0u, p0v] = across(lo + g0 / 2), [p1u, p1v] = across(hi - g1 / 2);
      // a rounded corner at each open end: the side counts as drawn as far as its straight part goes
      if ((g0 <= tol || curveNear(p0u, p0v, r0)) && (g1 <= tol || curveNear(p1u, p1v, r1)) && g0 + g1 <= span * 0.45) c = Math.max(c, Math.min(1, (c * span) / Math.max(span - g0 - g1, 1e-6)));
      return c;
    };
    const best = (lines: Line[], c: number, lo: number, hi: number, horizontal: boolean) => {
      let bc = 0, bl: Line | null = null;
      for (const l of near(lines, c)) {
        const v = coverWithCorners(l, lo, hi, (al) => (horizontal ? [al, l.c] : [l.c, al]));
        if (v > bc) { bc = v; bl = l; }
      }
      return { c: bc, l: bl };
    };
    let budget = 400000;
    for (let a = 0; a < H.length && budget > 0; a++) {
      for (let b = a + 1; b < H.length && budget > 0; b++) {
        const h = H[b].c - H[a].c;
        if (h < minS) continue;
        if (h > maxS) break;
        // vertical lines that draw both short sides at once
        const lo = H[a].c, hi = H[b].c;
        const sides: number[] = [];
        for (const v of Vl) {
          budget--;
          if (coverWithCorners(v, lo, hi, (al) => [v.c, al]) >= cfg.sideCover) sides.push(v.c);
        }
        for (let p = 0; p < sides.length; p++) {
          for (let q = p + 1; q < sides.length; q++) {
            const w = sides[q] - sides[p];
            if (w < minS || w > maxS || Math.abs(w) < tol) continue;
            const top = best(H, lo, sides[p], sides[q], true);
            const bot = best(H, hi, sides[p], sides[q], true);
            if (top.c < cfg.sideCover || bot.c < cfg.sideCover) continue;
            if (Math.max(top.c, bot.c) < 0.85) continue;
            const left = best(Vl, sides[p], lo, hi, false), right = best(Vl, sides[q], lo, hi, false);
            const minCover = Math.min(top.c, bot.c, left.c, right.c);
            const toPage = (u: number, v: number): Vec2 => ({ x: u * cos - v * sin, y: u * sin + v * cos });
            const corners = [toPage(sides[p], lo), toPage(sides[q], lo), toPage(sides[q], hi), toPage(sides[p], hi)];
            const sideInk = new Set<number>();
            for (const l of [top.l, bot.l, left.l, right.l]) if (l) for (const id of l.ids) sideInk.add(id);
            // share of the outline drawn by wall faces
            let wallLen = 0, allLen = 0;
            for (const id of sideInk) { allLen += ink[id].len; if (ink[id].wall) wallLen += ink[id].len; }
            const long = w >= h;
            out.push({
              corners,
              center: toPage((sides[p] + sides[q]) / 2, (lo + hi) / 2),
              w: long ? w : h,
              d: long ? h : w,
              angle: long ? th : th + Math.PI / 2,
              wallShare: allLen > 0 ? wallLen / allLen : 0,
              sideInk,
              minCover,
            });
            if (out.length > 4000) return out;
          }
        }
      }
    }
  }
  return out;
}

interface Symbol {
  ids: number[];
  hull: Vec2[];
  center: Vec2;
  w: number; d: number; angle: number;
  curveShare: number;
  /** Share of its straight ink running neither along nor across it: a curve drawn as a polyline. */
  bendShare: number;
  inkLen: number;
}

/** Connected strokes: chairs, round or rounded tables, sinks, monitors. */
function findSymbols(ink: readonly Ink[], usable: (i: number) => boolean, pt: (m: number) => number): Symbol[] {
  const tol = pt(0.02);
  const ids: number[] = [];
  ink.forEach((s, i) => { if (usable(i) && !s.wall) ids.push(i); });
  const uf = new UnionFind(ink.length);
  const cell = pt(0.2);
  const grid = new Map<string, number[]>();
  for (const i of ids) {
    const s = ink[i];
    const gx0 = Math.floor((Math.min(s.a.x, s.b.x) - tol) / cell), gx1 = Math.floor((Math.max(s.a.x, s.b.x) + tol) / cell);
    const gy0 = Math.floor((Math.min(s.a.y, s.b.y) - tol) / cell), gy1 = Math.floor((Math.max(s.a.y, s.b.y) + tol) / cell);
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) > 200) continue;
    for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) {
      const k = `${gx},${gy}`;
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
    }
  }
  const t2 = tol * tol;
  for (const arr of grid.values()) {
    for (let x = 0; x < arr.length; x++) for (let y = x + 1; y < arr.length; y++) {
      const p = ink[arr[x]], q = ink[arr[y]];
      if (uf.find(arr[x]) === uf.find(arr[y])) continue;
      if (segDist2(p.a, q.a, q.b) <= t2 || segDist2(p.b, q.a, q.b) <= t2 || segDist2(q.a, p.a, p.b) <= t2 || segDist2(q.b, p.a, p.b) <= t2) uf.union(arr[x], arr[y]);
    }
  }
  const comps = new Map<number, number[]>();
  for (const i of ids) {
    const r = uf.find(i);
    (comps.get(r) ?? comps.set(r, []).get(r)!).push(i);
  }
  const out: Symbol[] = [];
  for (const members of comps.values()) {
    const pts: Vec2[] = [];
    let curve = 0, len = 0;
    for (const i of members) { pts.push(ink[i].a, ink[i].b); len += ink[i].len; if (ink[i].curve) curve += ink[i].len; }
    const hull = convexHull(pts);
    const box = minBox(hull);
    if (box.w < pt(0.15) || box.w > pt(3)) continue;
    const ca = Math.cos(box.angle), sa = Math.sin(box.angle);
    let bent = 0;
    for (const i of members) {
      const g = ink[i];
      if (g.curve || g.len <= 0) continue;
      const dx = (g.b.x - g.a.x) / g.len, dy = (g.b.y - g.a.y) / g.len;
      if (Math.min(Math.abs(dx * ca + dy * sa), Math.abs(-dx * sa + dy * ca)) > 0.17) bent += g.len;
    }
    out.push({ ids: members, hull, center: box.c, w: box.w, d: box.d, angle: box.angle, curveShare: len > 0 ? curve / len : 0, bendShare: len > 0 ? bent / len : 0, inkLen: len });
  }
  return out;
}

// ---------------------------------------------------------------- 4. what each space holds

interface Cand {
  /** Share of its width and height a regular grid inside it spans (a ceiling-tile frame is ~1). */
  gridSpan?: number;
  /** Share of its sides drawn by pieces other readers found (the gap between a sofa's back and the wall). */
  othersShare?: number;
  /** The same, not counting small pieces a counter may take in (a sink read as a stool). */
  hardShare?: number;
  outline: Vec2[];
  center: Vec2;
  wM: number; dM: number; angle: number;
  areaM2: number;
  wallShare: number;
  ids: number[];
  rect: boolean;
  round: boolean;
  /** Ink drawn inside it that is not its outline (monitors, keyboards, sink bowls), metres. */
  detailM: number;
  curvedDetail: boolean;
  /** Short straight ink inside it running neither along nor across it: rounded detail drawn as a polyline (a bowl, a burner). */
  bentDetail?: boolean;
  /** Lines across it from side to side (cabinet doors, wardrobe bays). */
  divisions?: number;
  /** Where those lines cross its long axis (page points along it). */
  divisionAt?: number[];
  /** Diagonal lines in it (a cross brace, a tall unit's X). */
  diagonals?: number;
  /** A dashed line along it (a hanging rail, wall cupboards above). */
  dashedAlong?: boolean;
  /** A dimension or other number is written inside it. */
  numbered?: boolean;
  /** Grid lines (tiles, hatch) drawn inside it. */
  texInside?: number;
  /** Its front line was claimed by another reader (a door's jamb): it counts only with a sink or hob in it. */
  claimedFront?: boolean;
  /** Drawn as one line along a wall: the way from the wall to that line (unit vector). */
  openSide?: Vec2;
  /** A side is drawn only in part (the leg of an L or U counter, open where the other leg meets it): counters only. */
  loose?: boolean;
  /** Its outline is drawn mostly dashed (something overhead, a zone): not a top or a counter. */
  dashedOutline?: boolean;
  /** Drawn along a wall that is short and far thicker than the drawing's walls (a desk or a sofa the wall reader took for a wall). */
  oddWall?: boolean;
}

const HEIGHT: Record<string, number> = { seat: 0.45, sofa: 0.45, table: 0.74, 'side-table': 0.5, desk: 0.75, bed: 0.5, storage: 0.9, equipment: 0.9, joinery: 0.9 };

export function readSpaceFurniture(input: SpaceInput, cfg: typeof SPACE_DEFAULTS = SPACE_DEFAULTS): SpaceReadResult {
  const t0 = Date.now();
  const mPerPt = input.mPerPt;
  const pt = (m: number) => m / mPerPt;
  const none: SpaceReadResult = { spaces: [], pieces: [], fixes: [], removes: [], ms: 0 };
  if (!(mPerPt > 0)) return none;
  const existing = input.existing ?? [];

  const phrases = spaceLabels(input.texts, input.within)
    .map((p) => ({ ...p, room: roomOfSpace(p.text), workstations: WORKSTATION_RE.test(p.text) }))
    .filter((p): p is Phrase & { room: Room; workstations: boolean } => p.room !== null);
  if (!phrases.length) return { ...none, ms: Date.now() - t0 };
  let within = input.within ?? null;
  if (!within) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const w of input.walls) for (const p of [w.a, w.b]) { if (p.x < x0) x0 = p.x; if (p.y < y0) y0 = p.y; if (p.x > x1) x1 = p.x; if (p.y > y1) y1 = p.y; }
    if (!Number.isFinite(x0)) return { ...none, ms: Date.now() - t0 };
    within = [x0, y0, x1, y1];
  }
  if (input.walls.length < 3) return { ...none, ms: Date.now() - t0 };
  const madeOfFurniture = furnitureMadeWalls(input.walls, mPerPt);
  for (const w of unmarkedWalls(input.walls, input.vectors, mPerPt)) madeOfFurniture.add(w);
  const walls = input.walls.filter((w) => !madeOfFurniture.has(w));
  const { spaces, raster } = mapSpaces(phrases, walls, within, pt, cfg);
  // the drawing's usual wall thickness (by length)
  const typicalT = (() => {
    const ts = walls.filter((w) => w.t && w.t > 0).map((w) => ({ t: w.t!, L: dist(w.a, w.b) })).sort((p, q) => p.t - q.t);
    const total = ts.reduce((t, x) => t + x.L, 0);
    let acc = 0;
    for (const x of ts) { acc += x.L; if (acc >= total / 2) return x.t; }
    return pt(0.12);
  })();

  // Where two named spaces share an open plan (a kitchen open to its living room), what
  // stands on the line between them belongs to both: each space also reads a metre of its
  // neighbour's floor (a bar between the kitchen and the sofa is read whole by either).
  const { W: RW, H: RH, owner: rOwner } = raster;
  const nearA = new Int16Array(RW * RH).fill(-1), nearB = new Int16Array(RW * RH).fill(-1);
  {
    const K = Math.max(1, Math.round(pt(1.0) / raster.cell));
    const seen = new Int32Array(RW * RH).fill(-1);
    const bySpace = new Map<number, number[]>();
    for (let k = 0; k < RW * RH; k++) {
      const o = rOwner[k];
      if (o < 0) continue;
      const i = k % RW, j = (k / RW) | 0;
      // a cell of o at an open border with another space
      if ((i > 0 && rOwner[k - 1] >= 0 && rOwner[k - 1] !== o) || (i < RW - 1 && rOwner[k + 1] >= 0 && rOwner[k + 1] !== o)
        || (j > 0 && rOwner[k - RW] >= 0 && rOwner[k - RW] !== o) || (j < RH - 1 && rOwner[k + RW] >= 0 && rOwner[k + RW] !== o)) {
        (bySpace.get(o) ?? bySpace.set(o, []).get(o)!).push(k);
      }
    }
    for (const [o, border] of bySpace) {
      if (!READ_ROOMS.has(spaces[o].room)) continue;
      let frontier = border;
      for (const k of frontier) seen[k] = o;
      for (let step = 0; step < K && frontier.length; step++) {
        const next: number[] = [];
        for (const k of frontier) {
          const i = k % RW, j = (k / RW) | 0;
          for (const nk of [i > 0 ? k - 1 : -1, i < RW - 1 ? k + 1 : -1, j > 0 ? k - RW : -1, j < RH - 1 ? k + RW : -1]) {
            if (nk < 0 || seen[nk] === o || rOwner[nk] < 0 || rOwner[nk] === o) continue;
            seen[nk] = o;
            if (nearA[nk] < 0) nearA[nk] = o; else if (nearA[nk] !== o && nearB[nk] < 0) nearB[nk] = o;
            next.push(nk);
          }
        }
        frontier = next;
      }
    }
  }
  const nearOwners = (p: Vec2): number[] => {
    const i = Math.floor((p.x - raster.x0) / raster.cell), j = Math.floor((p.y - raster.y0) / raster.cell);
    if (i < 0 || j < 0 || i >= RW || j >= RH) return [];
    const k = j * RW + i;
    return [nearA[k], nearB[k]].filter((o) => o >= 0);
  };

  // Linework by space.
  const inkBySpace = new Map<number, Ink[]>();
  const addOne = (o: number, s: Ink) => { if (o >= 0) (inkBySpace.get(o) ?? inkBySpace.set(o, []).get(o)!).push(s); };
  const add = (o: number, s: Ink) => {
    addOne(o, s);
    if (s.wall) return;
    for (const n of nearOwners({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 })) if (n !== o) addOne(n, s);
  };
  const maxSpan = pt(8);
  for (const v of input.vectors) {
    if (v.sourceRootId || v.operation !== 'stroke-path') continue;
    const claimed = !!input.claimed?.has(v.id);
    if (v.layer && input.skipLayer?.(v.layer)) continue;
    const b = v.bounds;
    if (Math.max(b[2] - b[0], b[3] - b[1]) > maxSpan) continue;
    if (b[2] < within[0] || b[0] > within[2] || b[3] < within[1] || b[1] > within[3]) continue;
    for (const s of vectorSegments(v)) {
      const len = dist(s.a, s.b);
      if (len < pt(0.004)) continue;
      const mk = (a: Vec2, b: Vec2): Ink => ({ a, b, len: dist(a, b), curve: s.curve, wall: false, vid: v.id, layer: v.layer ?? '', dashed: !!(v.dashes && v.dashes.length), ...(claimed ? { claimed: true } : {}) });
      const o = ownerAt(raster, { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
      const whole = o >= 0 && ownerAt(raster, s.a) === o && ownerAt(raster, s.b) === o;
      if (whole || len < pt(0.6)) {
        if (o < 0 || !READ_ROOMS.has(spaces[o].room)) continue;
        add(o, mk(s.a, s.b));
        continue;
      }
      // A long line that runs on past a wall (a counter's back along a wall and on along a
      // window) or out of its space: each part goes to the space it lies in.
      const k = Math.ceil(len / pt(0.5));
      for (let j = 0; j < k; j++) {
        const pa = { x: s.a.x + ((s.b.x - s.a.x) * j) / k, y: s.a.y + ((s.b.y - s.a.y) * j) / k };
        const pb = { x: s.a.x + ((s.b.x - s.a.x) * (j + 1)) / k, y: s.a.y + ((s.b.y - s.a.y) * (j + 1)) / k };
        const oj = ownerAt(raster, { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 });
        if (oj < 0 || !READ_ROOMS.has(spaces[oj].room)) continue;
        add(oj, mk(pa, pb));
      }
    }
  }
  // Wall faces close what stands against a wall (a counter, a run of cabinets).
  for (const w of walls) {
    const L = dist(w.a, w.b);
    if (L < pt(0.3)) continue;
    const half = (w.t && w.t > 0 ? w.t : pt(0.12)) / 2;
    const odd = 2 * half >= typicalT * 2.5 && L <= pt(2.5);
    const nx = -(w.b.y - w.a.y) / L, ny = (w.b.x - w.a.x) / L;
    for (const sgn of [1, -1]) {
      const a = { x: w.a.x + sgn * nx * half, y: w.a.y + sgn * ny * half };
      const b = { x: w.b.x + sgn * nx * half, y: w.b.y + sgn * ny * half };
      // a face belongs to the space on its open side; long walls may face several
      const steps = Math.max(1, Math.ceil(L / pt(1)));
      for (let k = 0; k < steps; k++) {
        const ta = k / steps, tb = (k + 1) / steps;
        const pa = { x: a.x + (b.x - a.x) * ta, y: a.y + (b.y - a.y) * ta };
        const pb = { x: a.x + (b.x - a.x) * tb, y: a.y + (b.y - a.y) * tb };
        const m = { x: (pa.x + pb.x) / 2 + sgn * nx * raster.cell * 1.6, y: (pa.y + pb.y) / 2 + sgn * ny * raster.cell * 1.6 };
        const o = ownerAt(raster, m);
        if (o < 0 || !READ_ROOMS.has(spaces[o].room)) continue;
        add(o, { a: pa, b: pb, len: dist(pa, pb), curve: false, wall: true, vid: '', layer: '', wallLen: L, ...(odd ? { odd } : {}) });
      }
    }
  }

  const pieces: SpacePiece[] = [];
  const fixes = new Map<number, SpaceFix>();
  const removes = new Set<number>();
  const taken: (Vec2[] | null)[] = existing.map((e) => e.outline);
  const overlapsTaken = (c: Cand) => taken.some((o) => !!o && (pointInPolygon(c.center, o) || pointInPolygon(centroid(o), c.outline)));

  for (const [o, ink] of inkBySpace) {
    const space = spaces[o];
    const tex = textureLines(ink, pt);
    const usable = (i: number) => !tex.has(i) && !ink[i].claimed;
    // (where counters are read, a leg of an L or U counter is open where the other leg meets it)
    const counterSpace = space.room === 'kitchen' || space.room === 'commercial-kitchen' || space.room === 'dining' || space.room === 'lounge';
    const rects = findRects(ink, usable, pt, counterSpace ? { ...cfg, sideCover: Math.min(cfg.sideCover, 0.7) } : cfg);
    // A chair pushed against a table or desk touches its edge: the outlines of
    // table- and desk-sized rectangles do not join the strokes of what stands at them.
    const topSides = new Set<number>();
    for (const r of rects) if (r.minCover >= cfg.sideCover && r.w * mPerPt >= 0.9 && r.d * mPerPt >= 0.45 && r.wallShare < 0.5) for (const i of r.sideInk) topSides.add(i);
    const symbols = findSymbols(ink, (i) => usable(i) && !topSides.has(i), pt);
    const cands: Cand[] = [];
    const inkInside = (outline: Vec2[], own: Set<number>, angle?: number, wPt?: number, dPt?: number) => {
      let m = 0, curved = false, divisions = 0, diagonals = 0, dashedAlong = false, bentLen = 0;
      const divisionAt: number[] = [];
      const ux = Math.cos(angle ?? 0), uy = Math.sin(angle ?? 0);
      ink.forEach((s, i) => {
        if (own.has(i) || s.wall || tex.has(i)) return;
        const mid = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
        if (pointInPolygon(mid, outline)) {
          // ink on the outline itself does not count
          let onEdge = false;
          for (let k = 0; k < outline.length && !onEdge; k++) if (segDist2(mid, outline[k], outline[(k + 1) % outline.length]) <= pt(0.02) ** 2) onEdge = true;
          if (onEdge) return;
          m += s.len;
          if (s.curve) { curved = true; return; }
          if (angle === undefined || !wPt || !dPt) return;
          const sin = Math.abs(((s.b.x - s.a.x) * uy - (s.b.y - s.a.y) * ux) / s.len);
          if (sin > 0.17 && sin < 0.985 && s.len <= pt(0.2)) bentLen += s.len;
          if (sin > 0.97 && s.len >= dPt * 0.7) { divisions++; divisionAt.push(((s.a.x + s.b.x) / 2) * ux + ((s.a.y + s.b.y) / 2) * uy); }
          else if (sin > 0.3 && sin < 0.95 && s.len >= dPt * 0.4) diagonals++;
          else if (sin < 0.05 && s.dashed && s.len >= wPt * 0.4) dashedAlong = true;
        }
      });
      // a text inside: a number written there is a dimension or a tag, not furniture
      const numbered = input.texts.some((t) => /^[\d\s'".,\-\/]+$/.test(t.text.trim()) && pointInPolygon({ x: t.x + t.w / 2, y: t.y + t.h / 2 }, outline));
      return { m: m * mPerPt, curved, bent: bentLen * mPerPt >= 0.15, divisions, diagonals, dashedAlong, numbered, divisionAt };
    };
    // ink that draws a piece another reader found
    const othersInk = new Set<string>();
    for (const e of existing) if (e.vectorIds) for (const id of e.vectorIds) othersInk.add(id);
    // (not counting what a counter may take in: a sink or hob read as something small, a piece of counter)
    const SOFT = new Set(['desk', 'seat', 'table', 'side-table', 'sanitary', 'equipment', 'unknown', 'storage', 'joinery']);
    const hardInk = new Set<string>();
    for (const e of existing) {
      const soft = (SOFT.has(e.kind) && Math.max(e.widthM, e.depthM) <= 1.3 && e.subtype !== 'wc' && e.subtype !== 'bathtub') || e.subtype === 'kitchen-counter';
      if (!soft && e.vectorIds) for (const id of e.vectorIds) hardInk.add(id);
    }
    const drawnBy = (set: Set<string>) => (ids: Iterable<number>) => {
      let mine = 0, theirs = 0;
      for (const i of ids) { const g = ink[i]; if (!g || g.wall) continue; if (set.has(g.vid)) theirs += g.len; else mine += g.len; }
      return theirs / Math.max(mine + theirs, 1e-6);
    };
    const drawnByOthers = drawnBy(othersInk);
    const drawnByHard = drawnBy(hardInk);
    // texture drawn inside a rectangle: how much of it the grid spans
    const texCount = (corners: Vec2[]) => {
      let n = 0;
      for (const i of tex) { const sg = ink[i]; if (pointInPolygon({ x: (sg.a.x + sg.b.x) / 2, y: (sg.a.y + sg.b.y) / 2 }, corners)) n++; }
      return n;
    };
    const gridSpan = (corners: Vec2[], w: number, d: number, angle: number) => {
      const ux = Math.cos(angle), uy = Math.sin(angle), nx = -uy, ny = ux;
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, n = 0;
      for (const i of tex) {
        const sg = ink[i];
        const m = { x: (sg.a.x + sg.b.x) / 2, y: (sg.a.y + sg.b.y) / 2 };
        if (!pointInPolygon(m, corners)) continue;
        n++;
        for (const q of [sg.a, sg.b]) {
          const u = q.x * ux + q.y * uy, v = q.x * nx + q.y * ny;
          if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
        }
      }
      if (n < 6) return 0;
      return Math.min((u1 - u0) / Math.max(w, 1e-6), (v1 - v0) / Math.max(d, 1e-6));
    };
    for (const r of rects) {
      const det = inkInside(r.corners, r.sideInk, r.angle, r.w, r.d);
      cands.push({
        outline: r.corners, center: r.center, wM: r.w * mPerPt, dM: r.d * mPerPt, angle: r.angle,
        areaM2: r.w * r.d * mPerPt * mPerPt, wallShare: r.wallShare, ids: [...r.sideInk], rect: true, round: false,
        ...(r.minCover < cfg.sideCover ? { loose: true } : {}),
        ...((() => { let d = 0, all = 0; for (const i of r.sideInk) { const g = ink[i]; if (!g || g.wall) continue; all += g.len; if (g.dashed) d += g.len; } return all > 0 && d >= all * 0.5; })() ? { dashedOutline: true } : {}),
        detailM: det.m, curvedDetail: det.curved, bentDetail: det.bent, gridSpan: gridSpan(r.corners, r.w, r.d, r.angle), othersShare: drawnByOthers(r.sideInk), hardShare: drawnByHard(r.sideInk),
        divisions: det.divisions, divisionAt: det.divisionAt, diagonals: det.diagonals, dashedAlong: det.dashedAlong, numbered: det.numbered, texInside: texCount(r.corners),
      });
    }
    if (space.room === 'kitchen' || space.room === 'commercial-kitchen' || space.room === 'dining' || space.room === 'lounge' || space.room === 'office' || space.room === 'bedroom') {
      // join runs found on several face pieces of one wall into one strip per front line
      // (a front line another reader claimed, say as a door's jamb, may still be a counter's)
      const runs = wallRuns(ink, (i) => !tex.has(i), pt, 0.45, space.room === 'commercial-kitchen' ? 1.0 : 0.8);
      // a front line between two walls is the counter's on the nearer side (the far side is the walkway)
      const byFront = new Map<number, { quad: Vec2[]; ids: number[]; face: number }>();
      const depthOf = (q: Vec2[]) => dist(q[0], q[3]);
      for (const r of runs) {
        const q = byFront.get(r.front);
        if (!q || depthOf(r.quad) < depthOf(q.quad) - pt(0.02)) byFront.set(r.front, { quad: r.quad, ids: r.ids, face: r.face });
      }
      for (const { quad, ids: frontIds, face } of byFront.values()) {
        const fw = ink[face];
        const hull = convexHull(quad);
        const box = minBox(hull);
        const own = new Set(frontIds);
        const det = inkInside(quad, own, box.angle, box.w, box.d);
        cands.push({
          outline: quad, center: box.c, wM: box.w * mPerPt, dM: box.d * mPerPt, angle: box.angle,
          areaM2: polygonArea(quad) * mPerPt * mPerPt, wallShare: 0.5, ids: frontIds, rect: true, round: false,
          detailM: det.m, curvedDetail: det.curved, bentDetail: det.bent, othersShare: drawnByOthers(frontIds), hardShare: drawnByHard(frontIds),
          divisions: det.divisions, divisionAt: det.divisionAt, diagonals: det.diagonals, dashedAlong: det.dashedAlong, numbered: det.numbered,
          ...(frontIds.reduce((t, i) => t + (ink[i].claimed ? ink[i].len : 0), 0) >= 0.5 * frontIds.reduce((t, i) => t + ink[i].len, 0) ? { claimedFront: true } : {}),
          ...(frontIds.every((i) => ink[i].dashed) ? { dashedOutline: true } : {}),
          openSide: (() => { const d = dist(quad[3], quad[0]) || 1; return { x: (quad[0].x - quad[3].x) / d, y: (quad[0].y - quad[3].y) / d }; })(),
          ...(fw?.odd ? { oddWall: true } : {}),
        });
      }
    }
    // a symbol drawn as one closed outline (an octagonal or pill-shaped top): ink ≈ hull perimeter
    const closedLoop = (sym: Symbol) => {
      let per = 0;
      for (let k = 0; k < sym.hull.length; k++) per += dist(sym.hull[k], sym.hull[(k + 1) % sym.hull.length]);
      return sym.hull.length >= 5 && sym.inkLen >= per * 0.9 && sym.inkLen <= per * 1.35;
    };
    const seats: Symbol[] = [];
    const rounds: Cand[] = [];
    for (const s of symbols) {
      const wM = s.w * mPerPt, dM = s.d * mPerPt;
      // room tags and other circles round a text are not furniture
      const tagged = input.texts.some((t) => pointInPolygon({ x: t.x + t.w / 2, y: t.y + t.h / 2 }, s.hull));
      if (tagged) continue;
      // a bowl with its drain (or a tap, a waste) drawn loose inside it is a sink or basin, not a seat
      const own = new Set(s.ids);
      const holdsSymbol = ink.some((g, i) => !own.has(i) && !g.wall && usable(i) && g.len <= s.w * 0.6 && pointInPolygon(g.a, s.hull) && pointInPolygon(g.b, s.hull));
      // (a chair drawn as polylines: not a burner grid or a bowl standing in a counter)
      const polyChair = s.curveShare < 0.15 && s.bendShare >= 0.15
        && !cands.some((c) => c.rect && c.wallShare >= 0.15 && c.dM <= 0.85 && c.wM >= 0.9 && pointInPolygon(s.center, c.outline));
      if (wM >= 0.38 && wM <= 0.85 && dM >= 0.34 && (s.curveShare >= 0.15 || polyChair) && s.ids.length >= 6 && !holdsSymbol) seats.push(s);
      else if (wM >= 0.25 && wM <= 2.6 && dM >= 0.2 && (s.curveShare >= 0.25 || closedLoop(s))) {
        const area = polygonArea(s.hull) * mPerPt * mPerPt;
        rounds.push({
          outline: s.hull, center: s.center, wM, dM, angle: s.angle, areaM2: area, wallShare: 0, ids: s.ids, rect: false,
          round: wM / Math.max(dM, 1e-6) <= 1.15, detailM: 0, curvedDetail: false,
        });
      }
    }
    const inSpace = (p: Vec2) => ownerAt(raster, p) === o;
    if (input.debug) input.debug(space, cands.map((c) => ({ wM: c.wM, dM: c.dM, center: c.center, wallShare: c.wallShare, detailM: c.detailM, seats: 0, run: !!c.openSide, claimedFront: !!c.claimedFront })), symbols.map((s) => ({ wM: s.w * mPerPt, dM: s.d * mPerPt, center: s.center, curveShare: s.curveShare, bendShare: s.bendShare, n: s.ids.length })));
    // Sinks and hobs, from all the linework (a sink read as a column is still a sink):
    // bowls drawn with curves, and burner rings (small closed curves).
    const fixtureSyms = ink.some((g) => g.claimed) ? findSymbols(ink, (i) => !tex.has(i), pt) : symbols;
    // (drawn with curves, or with polylines: a circle as a many-sided polygon)
    const smallRings = fixtureSyms.filter((y) => y.w * mPerPt >= 0.08 && y.w * mPerPt <= 0.3 && (y.curveShare >= 0.6 || (y.bendShare >= 0.4 && y.ids.length >= 8)) && y.d >= y.w * 0.7).map((y) => y.center);
    const bowlCentres = fixtureSyms.filter((y) => y.w * mPerPt >= 0.25 && y.w * mPerPt <= 1.0 && y.d * mPerPt >= 0.2 && y.d * mPerPt <= 0.65 && (y.curveShare >= 0.15 || (y.bendShare >= 0.25 && y.ids.length >= 8))).map((y) => ({ c: y.center, areaM2: y.w * y.d * mPerPt * mPerPt }));
    // a hob drawn as one symbol: its burners joined by their trivets (a square of many strokes, rounded)
    const hobCentres: Vec2[] = [];
    for (const y of fixtureSyms) {
      const wM = y.w * mPerPt, dM = y.d * mPerPt;
      if (wM >= 0.45 && wM <= 0.95 && dM >= wM * 0.75 && y.ids.length >= 30 && (y.curveShare >= 0.2 || y.bendShare >= 0.12)) { bowlCentres.push({ c: y.center, areaM2: wM * dM }); hobCentres.push(y.center); }
    }
    // (what is read stands on a floor: not across a wall)
    const onFloor = (c: Cand) => ownerAt(raster, c.center) >= 0;
    readOneSpace(space, inSpace, cands.filter(onFloor), rounds.filter(onFloor), seats, symbols, smallRings, bowlCentres, hobCentres, ink, existing, taken, pieces, fixes, removes, pt, mPerPt, overlapsTaken);
  }
  return { spaces, pieces, fixes: [...fixes.values()], removes: [...removes], ms: Date.now() - t0 };
}

function centroid(pts: readonly Vec2[]): Vec2 {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / Math.max(pts.length, 1), y: y / Math.max(pts.length, 1) };
}

/** Least distance between two outlines (0 when they touch or overlap), page points. */
function gapBetween(a: readonly Vec2[], b: readonly Vec2[]): number {
  if (a.some((p) => pointInPolygon(p, b)) || b.some((p) => pointInPolygon(p, a))) return 0;
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i], a1 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b0 = b[j], b1 = b[(j + 1) % b.length];
      best = Math.min(best, segDist2(a0, b0, b1), segDist2(a1, b0, b1), segDist2(b0, a0, a1), segDist2(b1, a0, a1));
    }
  }
  return Math.sqrt(best);
}

function overlapShare(a: readonly Vec2[], b: readonly Vec2[]): number {
  // share of a's sample points inside b
  const c = centroid(a);
  const samples = [c, ...a.map((p) => ({ x: (p.x * 3 + c.x) / 4, y: (p.y * 3 + c.y) / 4 })), ...a.map((p) => ({ x: (p.x + c.x) / 2, y: (p.y + c.y) / 2 }))];
  return samples.filter((p) => pointInPolygon(p, b)).length / samples.length;
}

function readOneSpace(
  space: ReadSpace,
  inSpace: (p: Vec2) => boolean,
  rectsIn: Cand[],
  roundsIn: Cand[],
  seats: Symbol[],
  allSymbols: Symbol[],
  smallRings: Vec2[],
  bowlCentres: { c: Vec2; areaM2: number }[],
  hobCentres: Vec2[],
  ink: readonly Ink[],
  existing: readonly SpaceExisting[],
  taken: (Vec2[] | null)[],
  pieces: SpacePiece[],
  fixes: Map<number, SpaceFix>,
  removes: Set<number>,
  pt: (m: number) => number,
  mPerPt: number,
  overlapsTaken: (c: Cand) => boolean,
): void {
  const room = space.room;
  // rectangles with a side drawn only in part are read as counter legs only
  const looseRects = rectsIn.filter((c) => c.loose && !c.dashedOutline);
  let rects = rectsIn.filter((c) => !c.loose && !c.dashedOutline);
  let rounds = roundsIn;
  // A layer-free piece that holds two or more desk- or table-sized rectangles is several
  // pieces traced as one: it stands aside, and goes if what is read here replaces it.
  const mergers = new Set<number>();
  existing.forEach((e, i) => {
    // (a counter traced round a corner is one counter: it stays whole)
    if (!e.broad || !taken[i] || !inSpace(e.center) || e.kind === 'joinery' || e.subtype === 'ss-worktop') return;
    const inside = rectsIn.filter((r) => r.wM >= 0.9 && r.dM >= 0.45 && r.wallShare < 0.5 && pointInPolygon(r.center, e.outline) && r.areaM2 < e.widthM * e.depthM * 0.75);
    if (inside.length >= 2) { mergers.add(i); taken[i] = null; }
  });
  const chosen: { c: Cand; kind: Kind; subtype?: FurnitureSubtype; family: Family; confidence: number; custom?: boolean }[] = [];
  // Is a wall face along one of its sides (within tolM)?
  const wallFaces = ink.filter((g) => g.wall && g.len > 0);
  const besideWall = (outline: readonly Vec2[], tolM: number, skipOdd = false) => {
    for (let k = 0; k < outline.length; k++) {
      const a = outline[k], b = outline[(k + 1) % outline.length];
      const L = dist(a, b);
      if (L <= 0) continue;
      const dx = (b.x - a.x) / L, dy = (b.y - a.y) / L;
      let cov = 0;
      for (const g of wallFaces) {
        if (skipOdd && g.odd) continue;
        const gx = (g.b.x - g.a.x) / g.len, gy = (g.b.y - g.a.y) / g.len;
        if (Math.abs(dx * gy - dy * gx) > 0.1) continue;
        if (Math.abs((g.a.x - a.x) * -dy + (g.a.y - a.y) * dx) > pt(tolM)) continue;
        const t0 = (g.a.x - a.x) * dx + (g.a.y - a.y) * dy, t1 = (g.b.x - a.x) * dx + (g.b.y - a.y) * dy;
        const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(L, Math.max(t0, t1));
        if (hi > lo) cov += hi - lo;
      }
      if (cov >= L * 0.5) return true;
    }
    return false;
  };
  // Free of what is already read: other readers' pieces (bar those it is to consume, as a
  // counter consumes the sink and hob drawn in it) and what this space has read (bar the
  // table a chair stands at).
  const free = (c: Cand, consume?: ReadonlySet<number>, at?: Cand) =>
    !taken.some((o, i) => !!o && !consume?.has(i) && (pointInPolygon(c.center, o) || pointInPolygon(centroid(o), c.outline) || overlapShare(c.outline, o) > 0.3 || overlapShare(o, c.outline) > 0.5))
    && !chosen.some((x) => x.c !== at && (overlapShare(c.outline, x.c.outline) > 0.25 || overlapShare(x.c.outline, c.outline) > 0.25));
  void overlapsTaken;
  const take = (c: Cand, kind: Kind, subtype: FurnitureSubtype | undefined, family: Family, confidence: number, custom = false) => {
    chosen.push({ c, kind, subtype, family, confidence, custom });
  };
  // Seats: the chair symbols traced here, and seats other readers found in this space.
  // Chairs go with tables and desks; sofas and armchairs with coffee tables.
  const LOUNGE_SUBTYPES = new Set(['sofa', 'l-sofa', 'curved-sofa', 'banquette', 'booth', 'bench']);
  const seatOutlines: Vec2[][] = [
    ...seats.map((s) => s.hull),
    ...existing.filter((e) => ((e.kind === 'seat' && !LOUNGE_SUBTYPES.has(e.subtype ?? '')) || (e.kind === 'table' && Math.max(e.widthM, e.depthM) <= 0.85)) && inSpace(e.center)).map((e) => e.outline),
  ];
  const loungeOutlines: Vec2[][] = existing
    .filter((e) => (e.kind === 'sofa' || (e.kind === 'seat' && (LOUNGE_SUBTYPES.has(e.subtype ?? '') || e.subtype === 'armchair'))) && inSpace(e.center))
    .map((e) => e.outline);
  const sofasNear = (c: Cand, gapM: number) => existing.filter((e) => (e.kind === 'sofa' || LOUNGE_SUBTYPES.has(e.subtype ?? '')) && inSpace(e.center) && gapBetween(c.outline, e.outline) <= pt(gapM)).length;
  const seatsNear = (c: Cand, gapM: number) => seatOutlines.filter((s) => gapBetween(c.outline, s) <= pt(gapM)).length;
  const loungeNear = (c: Cand, gapM: number) => loungeOutlines.filter((s) => gapBetween(c.outline, s) <= pt(gapM)).length;
  // A top never has a chair standing inside it, and a grid's frame is no top.
  const seatCentres = [...seats.map((s) => s.center), ...seatOutlines.map((o) => centroid(o))];
  const holdsSeat = (c: Cand) => seatCentres.some((p) => pointInPolygon(p, c.outline));
  // (a line along a wall may have a dimension written beside it, inside the strip it makes)
  rects = rects.filter((c) => !holdsSeat(c) && (c.gridSpan ?? 0) < 0.6 && (!c.numbered || !!c.openSide));
  rounds = rounds.filter((c) => !holdsSeat(c));
  const rectsBySize = [...rects].sort((a, b) => b.areaM2 - a.areaM2);
  const againstWall = (c: Cand) => c.wallShare >= 0.15;
  const isRect = (c: Cand) => c.rect;

  // Which long side of a top each nearby seat is on (+1 / -1).
  const seatSides = (c: Cand, gapM: number) => {
    const nx = -Math.sin(c.angle), ny = Math.cos(c.angle);
    let pos = 0, neg = 0;
    for (const o of seatOutlines) {
      if (gapBetween(c.outline, o) > pt(gapM)) continue;
      const m = centroid(o);
      const off = (m.x - c.center.x) * nx + (m.y - c.center.y) * ny;
      if (Math.abs(off) < pt(c.dM / 2) * 0.6) continue; // at an end
      if (off > 0) pos++; else neg++;
    }
    return { pos, neg };
  };
  // A private office's desk: one chair on one side, visitors' chairs (or none) on the other.
  const deskSides = new Map<Cand, { userSide: 1 | -1 }>();

  // A sink (a bowl drawn with curves) or a hob (three or more burner rings) inside a worktop.
  const bowls = [...rects, ...rounds].filter((r) => r.wM >= 0.25 && r.wM <= 1.0 && r.dM >= 0.2 && r.dM <= 0.65 && (r.round || r.curvedDetail || r.bentDetail));
  const rings = smallRings;
  // (a sink, basin, hob or appliance another reader found counts too)
  const fittings = existing.filter((e) => (e.kind === 'sanitary' && e.subtype !== 'wc' && e.subtype !== 'urinal' && e.subtype !== 'shower' && e.subtype !== 'bathtub') || e.kind === 'equipment').map((e) => e.center);
  const fixtureIn = (c: Cand) =>
    bowls.some((b) => b !== c && b.areaM2 < c.areaM2 * 0.6 && pointInPolygon(b.center, c.outline))
    || bowlCentres.some((b) => b.areaM2 < c.areaM2 * 0.6 && pointInPolygon(b.c, c.outline))
    || rings.filter((p) => pointInPolygon(p, c.outline)).length >= 3
    || fittings.some((p) => pointInPolygon(p, c.outline));

  // Chairs drawn as plain squares (no curves): they count round a table, and are read with it.
  // (not a cell of something bigger, not a patch of tiles: little drawn inside)
  const bigTops = rects.filter((c) => c.areaM2 >= 1.0);
  const rectChairs = rects.filter((c) => c.wM >= 0.38 && c.wM <= 0.7 && c.dM >= 0.35 && c.wM / Math.max(c.dM, 1e-6) <= 1.5 && c.wallShare === 0
    && (c.othersShare ?? 0) <= 0.3 && !(c.texInside ?? 0) && c.detailM <= 0.6 && !bigTops.some((b) => pointInPolygon(c.center, b.outline)));
  const squareChairsAt = (c: Cand) => rectChairs.filter((r) => r !== c && !pointInPolygon(r.center, c.outline) && overlapShare(r.outline, c.outline) < 0.2 && gapBetween(r.outline, c.outline) <= pt(0.3));
  const diningRoom = room === 'dining' || room === 'kitchen';

  // Chairs round a top however they are drawn (curves or polylines, the back and the seat
  // apart, half under the top): what stands along its edges a chair wide, more than once.
  const chairsRound = (c: Cand): Cand[] => {
    const ux = Math.cos(c.angle), uy = Math.sin(c.angle), nx = -uy, ny = ux;
    const hw = pt(c.wM) / 2, hd = pt(c.dM) / 2;
    const under = pt(0.3), reach = pt(0.8);
    // per edge: along-edge interval, how far beyond the edge it reaches
    type Part = { side: number; lo: number; hi: number; far: number; ids: number[]; n: number };
    const parts: Part[] = [];
    for (const y of allSymbols) {
      if (y.w * mPerPt > 0.85 || y.ids.length < 4) continue;
      // not a sink or a hob, nor what stands in a counter
      if (bowlCentres.some((b) => dist(b.c, y.center) <= pt(0.15)) || rectsIn.some((r) => r.wallShare >= 0.15 && r.dM <= 0.85 && r.wM >= 0.9 && pointInPolygon(y.center, r.outline))) continue;
      let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
      for (const q of y.hull) {
        const u = (q.x - c.center.x) * ux + (q.y - c.center.y) * uy, v = (q.x - c.center.x) * nx + (q.y - c.center.y) * ny;
        if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
      }
      const n = y.ids.length;
      if (v0 >= hd - under && v1 <= hd + reach && v1 > hd && u1 > -hw && u0 < hw) parts.push({ side: 0, lo: u0, hi: u1, far: v1 - hd, ids: y.ids, n });
      else if (v1 <= -hd + under && v0 >= -hd - reach && v0 < -hd && u1 > -hw && u0 < hw) parts.push({ side: 1, lo: u0, hi: u1, far: -hd - v0, ids: y.ids, n });
      else if (u0 >= hw - under && u1 <= hw + reach && u1 > hw && v1 > -hd && v0 < hd) parts.push({ side: 2, lo: v0, hi: v1, far: u1 - hw, ids: y.ids, n });
      else if (u1 <= -hw + under && u0 >= -hw - reach && u0 < -hw && v1 > -hd && v0 < hd) parts.push({ side: 3, lo: v0, hi: v1, far: -hw - u0, ids: y.ids, n });
    }
    const out: Cand[] = [];
    for (let side = 0; side < 4; side++) {
      const row = parts.filter((q) => q.side === side).sort((a, b) => a.lo - b.lo);
      const groups: Part[] = [];
      for (const q of row) {
        const g = groups[groups.length - 1];
        if (g && q.lo <= g.hi + pt(0.04)) { g.hi = Math.max(g.hi, q.hi); g.far = Math.max(g.far, q.far); g.ids = g.ids.concat(q.ids); g.n += q.n; }
        else groups.push({ ...q, ids: [...q.ids] });
      }
      for (const g of groups) {
        const wide = (g.hi - g.lo) * mPerPt;
        if (wide < 0.35 || wide > 0.8 || g.n < 8 || g.far < pt(0.1)) continue;
        const depth = Math.max(g.far, pt(0.45));
        // the chair's box: from its drawn back towards the top, at least a seat deep
        const P = (along: number, out: number): Vec2 => {
          // along the edge, and out from the centre across it
          if (side === 0) return { x: c.center.x + along * ux + out * nx, y: c.center.y + along * uy + out * ny };
          if (side === 1) return { x: c.center.x + along * ux - out * nx, y: c.center.y + along * uy - out * ny };
          if (side === 2) return { x: c.center.x + out * ux + along * nx, y: c.center.y + out * uy + along * ny };
          return { x: c.center.x - out * ux + along * nx, y: c.center.y - out * uy + along * ny };
        };
        const edge = side < 2 ? hd : hw;
        const outline = [P(g.lo, edge + g.far - depth), P(g.hi, edge + g.far - depth), P(g.hi, edge + g.far), P(g.lo, edge + g.far)];
        const angle = side < 2 ? c.angle : c.angle + Math.PI / 2;
        out.push({ outline, center: centroid(outline), wM: wide, dM: depth * mPerPt, angle, areaM2: wide * depth * mPerPt, wallShare: 0, ids: g.ids, rect: false, round: false, detailM: 0, curvedDetail: false });
      }
    }
    if (out.length < 2) return [];
    // one chair repeated: drop what is not about its width
    const widths = out.map((x) => x.wM).sort((a, b) => a - b);
    const med = widths[widths.length >> 1];
    return out.filter((x) => x.wM >= med * 0.7 && x.wM <= med * 1.4);
  };

  // --- tables a meeting or dining space is arranged round (and a private office's desk)
  // (a common room's dining table too: chairs, not sofas, round it)
  if (room === 'meeting' || diningRoom || room === 'lounge' || (room === 'office' && !space.workstations)) {
    const tables = [...rectsBySize, ...rounds]
      .filter((c) => c.wM >= (diningRoom || room === 'lounge' ? 0.6 : 1.0) && c.wM <= 6 && c.dM >= 0.6 && c.dM <= 1.9 && !againstWall(c)
        && !(c.wM < 0.9 && besideWall(c.outline, 0.1)))
      .map((c) => {
        // chairs drawn round it that no other count holds
        const extra = room === 'office' ? [] : chairsRound(c).filter((ch) => !seatOutlines.some((o) => overlapShare(ch.outline, o) > 0.3 || pointInPolygon(centroid(o), ch.outline)) && !squareChairsAt(c).some((r) => overlapShare(r.outline, ch.outline) > 0.3));
        return { c, extra, n: room === 'lounge' ? extra.length : seatsNear(c, 0.75) + squareChairsAt(c).length + extra.length };
      })
      .filter((x) => x.n >= (room === 'office' ? 1 : room === 'lounge' ? 3 : 2) && (room !== 'lounge' || loungeNear(x.c, 0.5) === 0))
      .sort((a, b) => b.n - a.n || b.c.areaM2 - a.c.areaM2);
    let tablesTaken = 0;
    for (const { c, n, extra } of tables) {
      if (!free(c)) continue;
      if (room === 'office') {
        if (loungeNear(c, 1.1) >= 1 && seatsNear(c, 0.75) <= 1 && c.wM <= 1.6) continue; // a coffee table
        const { pos, neg } = seatSides(c, 0.75);
        const desk = c.wM <= 2.8 && c.dM <= 1.2 && (Math.min(pos, neg) <= 1) && !c.round;
        if (desk) {
          deskSides.set(c, { userSide: pos === 1 && neg !== 1 ? 1 : neg === 1 && pos !== 1 ? -1 : pos <= neg ? 1 : -1 });
          take(c, 'desk', 'desk', 'furniture', 0.8);
          continue;
        }
        if (n < 3) continue;
      }
      take(c, 'table', diningRoom || room === 'lounge' ? 'dining-table' : 'meeting-table', 'furniture', 0.82);
      tablesTaken++;
      // its square chairs, and the chairs drawn round it
      const sq = squareChairsAt(c);
      if (sq.length >= 2) for (const r of sq) if (free(r)) take(r, 'seat', room === 'office' ? 'chair' : 'dining-chair', 'furniture', 0.72);
      for (const ch of extra) if (free(ch, undefined, c)) take(ch, 'seat', room === 'office' ? 'chair' : 'dining-chair', 'furniture', 0.72);
      if (!diningRoom && room !== 'lounge' && tablesTaken >= 1) break;
    }
  }

  // --- desks of a workspace (open or private)
  if (room === 'office') {
    const deskish = (c: Cand) => isRect(c) && c.wM >= 0.9 && c.wM <= 2.4 && c.dM >= 0.45 && c.dM <= 1.0 && c.wallShare < 0.5;
    const desks = rects.filter(deskish);
    // desks drawn side by side (a run, a bench, a cluster) share a side
    const adjacent = (a: Cand, b: Cand) => a !== b && gapBetween(a.outline, b.outline) <= pt(0.03) && overlapShare(a.outline, b.outline) < 0.2 && overlapShare(b.outline, a.outline) < 0.2;
    const scored = desks.map((c) => {
      const mates = desks.filter((x) => adjacent(c, x)).length;
      const chair = seatsNear(c, 0.6);
      const kit = c.detailM >= 0.4; // monitor, keyboard, lamp, phone drawn on it
      const score = (kit ? 2 : 0) + Math.min(mates, 2) + Math.min(chair, 1) * 1.5;
      return { c, mates, chair, kit, score };
    })
      // in a private office a desk is the one with a chair at it
      .filter((x) => x.score >= (space.workstations ? 2 : 2.5) && (space.workstations || x.chair > 0))
      .sort((a, b) => b.score - a.score || a.c.areaM2 - b.c.areaM2);
    for (const x of scored) {
      if (!free(x.c)) continue;
      const bench = space.workstations || x.mates > 0;
      take(x.c, 'desk', bench ? 'workstation' : 'desk', 'furniture', 0.78 + Math.min(0.12, x.score * 0.02));
    }
    // the drawer unit beside or under a desk (a chair's seat is a rectangle too: not that)
    takeWallDesks();
    for (const c of rects) {
      if (!(c.wM >= 0.4 && c.wM <= 0.75 && c.dM >= 0.35 && c.dM <= 0.6)) continue;
      if (c.curvedDetail || seats.some((s) => pointInPolygon(s.center, c.outline) || pointInPolygon(c.center, s.hull))) continue;
      if (!chosen.some((x) => x.kind === 'desk' && gapBetween(c.outline, x.c.outline) <= pt(0.05))) continue;
      if (!free(c)) continue;
      take(c, 'storage', 'pedestal', 'furniture', 0.7);
    }
  }

  // --- a desk drawn as one line along a wall (a security counter, a study desk): chairs at its front
  function takeWallDesks() {
    for (const c of rectsBySize) {
      if (!c.openSide || !(c.dM >= 0.45 && c.dM <= 0.85 && c.wM >= 0.9 && c.wM <= 6) || c.claimedFront || c.oddWall) continue;
      const ux = Math.cos(c.angle), uy = Math.sin(c.angle);
      const hw = pt(c.wM) / 2, hd = pt(c.dM) / 2;
      // a chair stands in front of the line, along the run
      const atFront = (o: Vec2[]) => {
        const m = centroid(o);
        const along = (m.x - c.center.x) * ux + (m.y - c.center.y) * uy;
        const out = (m.x - c.center.x) * c.openSide!.x + (m.y - c.center.y) * c.openSide!.y;
        return Math.abs(along) <= hw && out >= hd - pt(0.25) && out <= hd + pt(0.9);
      };
      const chairLike = existing.filter((e, k) => taken[k] && inSpace(e.center) && Math.max(e.widthM, e.depthM) <= 0.85 && Math.max(e.widthM, e.depthM) >= 0.4
        && (e.kind === 'seat' || e.kind === 'side-table' || e.kind === 'table') && e.subtype !== 'coffee-table').map((e) => e.outline);
      const chairs = [...seats.map((y) => y.hull), ...chairLike].filter(atFront);
      if (!chairs.length || !free(c)) continue;
      // not a kitchen counter (a sink or a hob in it: not a lamp or a phone drawn on a desk), not a bench seat
      const sinkOrHob = fittings.some((q) => pointInPolygon(q, c.outline)) || rings.filter((q) => pointInPolygon(q, c.outline)).length >= 3
        || bowls.some((b) => b !== c && (b.round || b.curvedDetail) && b.areaM2 >= 0.08 && pointInPolygon(b.center, c.outline));
      if (sinkOrHob || seats.some((y) => pointInPolygon(y.center, c.outline))) continue;
      take(c, 'desk', room === 'office' && (chairs.length >= 2 || c.wM >= 2.4) ? 'workstation' : 'desk', 'furniture', 0.74);
    }
  }
  if (room === 'bedroom') takeWallDesks();

  // --- counters of a kitchen (and of a kitchen corner in a dining or common room: those with a sink or hob in them)
  const counterRoom = room === 'kitchen' || room === 'commercial-kitchen' || room === 'dining' || room === 'lounge';
  // What other readers made of the sink and the hob drawn in a counter: the counter takes them in.
  const SINK_MISREADS = new Set(['desk', 'seat', 'table', 'side-table', 'sanitary', 'equipment', 'unknown', 'storage', 'joinery']);
  const consumedBy = new Map<Cand, Set<number>>();
  const drawnIn = (c: Cand) => {
    const out = new Set<number>();
    existing.forEach((e, i) => {
      if (!taken[i] || !SINK_MISREADS.has(e.kind) || e.subtype === 'wc' || e.subtype === 'bathtub' || e.subtype === 'shower') return;
      if (!pointInPolygon(e.center, c.outline)) return;
      // a part of this run another reader read as a counter, or the sink or hob drawn in it
      const part = (e.subtype === 'kitchen-counter' || e.subtype === 'ss-worktop') && overlapShare(e.outline, c.outline) >= 0.8;
      if (!part && (Math.max(e.widthM, e.depthM) > 1.3 || e.widthM * e.depthM > c.areaM2 * 0.6)) return;
      out.add(i);
    });
    return out;
  };
  if (counterRoom) {
    const homeKitchen = room !== 'commercial-kitchen';
    // (a seat another reader found inside a run may be its sink misread: only drawn chairs bar it)
    const counterRects = rectsIn.filter((c) => !c.dashedOutline && !seats.some((y) => pointInPolygon(y.center, c.outline)) && (c.gridSpan ?? 0) < 0.6 && !c.numbered);
    const runs = counterRects
      .filter((c) => c.dM >= 0.45 && c.dM <= (homeKitchen ? 0.8 : 1.0) && c.wM >= 0.9 && againstWall(c) && c.wallShare <= 0.75 && (c.hardShare ?? c.othersShare ?? 0) <= 0.3);
    // a peninsula: a counter-deep strip standing out from a counter, square to it
    const strips = counterRects.filter((c) => c.dM >= 0.35 && c.dM <= 0.85 && c.wM >= 0.9 && c.wM <= 4 && !againstWall(c) && (c.hardShare ?? c.othersShare ?? 0) <= 0.3);
    // a sink or a hob drawn in it says it is a worktop (in a dining or common room, a sink or
    // hob drawn as one: another reader's basin, burner rings, a bowl drawn with curves)
    const fitted = (c: Cand) => room === 'kitchen' || room === 'commercial-kitchen' ? fixtureIn(c)
      : fittings.some((q) => pointInPolygon(q, c.outline)) || rings.filter((q) => pointInPolygon(q, c.outline)).length >= 3
        || bowls.some((b) => b !== c && (b.round || b.curvedDetail) && b.areaM2 >= 0.08 && b.areaM2 < c.areaM2 * 0.6 && pointInPolygon(b.center, c.outline));
    const isCounter = (x: { subtype?: FurnitureSubtype }) => x.subtype === 'kitchen-counter' || x.subtype === 'ss-worktop';
    const takeCounter = (c: Cand) => {
      const consume = drawnIn(c);
      if (!free(c, consume)) return false;
      // the walkway in front of a counter is drawn by the counter's front and the facing wall:
      // a strip beside one already read (sharing its long side), not one on from its end
      const beside = (x: Cand) => {
        if (Math.abs(Math.sin(x.angle - c.angle)) >= 0.06 || gapBetween(c.outline, x.outline) > pt(0.03)) return false;
        const nx = -Math.sin(x.angle), ny = Math.cos(x.angle);
        const off = Math.abs((c.center.x - x.center.x) * nx + (c.center.y - x.center.y) * ny);
        return off >= pt((c.dM + x.dM) / 2) * 0.8;
      };
      if (chosen.some((x) => isCounter(x) && beside(x.c) && !fitted(c))) return false;
      take(c, homeKitchen ? 'joinery' : 'equipment', homeKitchen ? 'kitchen-counter' : 'ss-worktop', homeKitchen ? 'joinery' : 'equipment', 0.8, homeKitchen);
      if (consume.size) consumedBy.set(c, consume);
      for (const i of consume) taken[i] = null;
      return true;
    };
    // a fridge: a plain square box at a wall, near the sink or the hob (read first: the counter runs up to it)
    if (homeKitchen) {
      for (const c of [...rectsBySize, ...looseRects].filter((r) => r.wM >= 0.55 && r.wM <= 0.9 && r.dM >= 0.55 && r.wM <= r.dM * 1.3)) {
        if (fixtureIn(c) || c.curvedDetail || c.bentDetail || c.detailM > 1.0 || !besideWall(c.outline, 0.1)) continue;
        if (!bowlCentres.some((b) => dist(b.c, c.center) <= pt(1.6) && !pointInPolygon(b.c, c.outline))) continue;
        // beside a counter run, not under one (a run going on past both its ends holds a dishwasher)
        const ux = Math.cos(c.angle), uy = Math.sin(c.angle);
        const span = (x: Cand) => { const vals = x.outline.map((q) => q.x * ux + q.y * uy); return [Math.min(...vals), Math.max(...vals)]; };
        const [c0, c1] = span(c);
        const under = runs.some((r) => r !== c && r.wM > c.wM + 0.3 && Math.abs(Math.cos(r.angle - c.angle)) > 0.98 && overlapShare(c.outline, r.outline) >= 0.6
          && span(r)[0] < c0 - pt(0.2) && span(r)[1] > c1 + pt(0.2));
        if (under) continue;
        if (!runs.some((r) => r !== c && r.wM >= 0.9 && gapBetween(c.outline, r.outline) <= pt(0.3))) continue;
        // nor between two pieces of the run (a dishwasher between the sink and the range)
        const touching = (dx: number, dy: number, half: number) => counterRects.some((r) => r !== c && overlapShare(r.outline, c.outline) < 0.3
          && gapBetween(r.outline, c.outline) <= pt(0.05) && (r.center.x - c.center.x) * dx + (r.center.y - c.center.y) * dy > half);
        if ((touching(ux, uy, pt(c.wM / 2)) && touching(-ux, -uy, pt(c.wM / 2))) || (touching(-uy, ux, pt(c.dM / 2)) && touching(uy, -ux, pt(c.dM / 2)))) continue;
        const consume = new Set<number>();
        existing.forEach((e, k) => { if (taken[k] && !e.settled && pointInPolygon(e.center, c.outline) && Math.max(e.widthM, e.depthM) <= 0.95 && (e.kind === 'seat' || e.kind === 'table' || e.kind === 'side-table' || e.kind === 'desk' || e.kind === 'storage')) consume.add(k); });
        if (!free(c, consume)) continue;
        take(c, 'equipment', 'refrigeration', 'equipment', 0.7);
        if (consume.size) consumedBy.set(c, consume);
        for (const k of consume) taken[k] = null;
      }
    }
    for (const c of runs.filter(fitted).sort((a, b) => b.wM - a.wM)) takeCounter(c);
    // the rest of a run joins one already read (round a corner, or on along the wall), and a
    // peninsula joins the run it stands out from — in a kitchen
    for (let pass = 0; pass < 3 && (room === 'kitchen' || room === 'commercial-kitchen'); pass++) {
      let grew = false;
      for (const c of runs.filter((r) => !fitted(r) && !r.claimedFront).sort((a, b) => b.wM - a.wM)) {
        if (!chosen.some((x) => isCounter(x) && gapBetween(c.outline, x.c.outline) <= pt(0.05))) continue;
        if (takeCounter(c)) grew = true;
      }
      for (const c of strips.sort((a, b) => b.wM - a.wM)) {
        if (!chosen.some((x) => isCounter(x) && Math.abs(Math.cos(x.c.angle - c.angle)) < 0.1 && gapBetween(c.outline, x.c.outline) <= pt(0.05))) continue;
        if (takeCounter(c)) grew = true;
      }
      if (!grew) break;
    }
    // a free-standing worktop with a sink or hob in it: an island or a prep table
    for (const c of rectsBySize) {
      if (c.wallShare > 0 || !(c.dM >= 0.6 && c.dM <= 1.4 && c.wM >= 1.0 && c.wM <= 3.6) || room === 'lounge' || (c.texInside ?? 0) > 0) continue;
      if (!fitted(c) || !free(c)) continue;
      if (chosen.some((x) => isCounter(x) && gapBetween(c.outline, x.c.outline) <= pt(0.5))) continue;
      if (seatsNear(c, 0.6) >= 3) continue; // chairs round it: a table
      if (room !== 'commercial-kitchen') take(c, 'joinery', 'island', 'joinery', 0.72, true);
      else take(c, 'equipment', 'prep-table', 'equipment', 0.74);
    }
    // a breakfast bar: a narrow top with stools along one side only
    if (homeKitchen) {
      for (const c of counterRects.filter((r) => r.dM >= 0.35 && r.dM <= 0.7 && r.wM >= 1.2 && r.wM <= 4.5).sort((a, b) => b.wM - a.wM)) {
        if (fitted(c)) continue;
        const nx = -Math.sin(c.angle), ny = Math.cos(c.angle);
        const stools = chairsRound(c);
        const side = (x: Cand) => Math.sign((x.center.x - c.center.x) * nx + (x.center.y - c.center.y) * ny);
        const along = stools.filter((x) => Math.abs(Math.cos(x.angle - c.angle)) > 0.9);
        const pos = along.filter((x) => side(x) > 0), neg = along.filter((x) => side(x) < 0);
        const row = pos.length >= 2 && neg.length === 0 ? pos : neg.length >= 2 && pos.length === 0 ? neg : null;
        if (!row) continue;
        // what other readers traced over the bar and its stools goes
        const region = [c.outline, ...row.map((x) => x.outline)];
        const consume = new Set<number>();
        existing.forEach((e, k) => {
          if (!taken[k] || !e.broad || !(e.kind === 'table' || e.kind === 'desk' || e.kind === 'seat' || e.kind === 'sofa' || e.kind === 'side-table')) return;
          if (region.some((o) => pointInPolygon(e.center, o)) || overlapShare(e.outline, c.outline) > 0.3) consume.add(k);
        });
        if (!free(c, consume)) continue;
        take(c, 'joinery', 'bar-counter', 'joinery', 0.72, true);
        if (consume.size) consumedBy.set(c, consume);
        for (const k of consume) taken[k] = null;
        for (const x of row) if (free(x, undefined, c)) take(x, 'seat', 'stool', 'furniture', 0.7);
      }
    }
  }

  // --- beds: a mattress-sized top with its head to a wall and pillows drawn on it
  const beds: Vec2[][] = existing.filter((e) => e.kind === 'bed' && inSpace(e.center)).map((e) => e.outline);
  if (room === 'bedroom') {
    const bedSized = (c: Cand) => c.wM >= 1.85 && c.wM <= 2.3 && c.dM >= 0.85 && c.dM <= 2.1 && againstWall(c) && c.detailM >= 0.3;
    const bedRects = rectsBySize.filter(bedSized);
    for (const c of bedRects) {
      if (!free(c)) continue;
      // a bed's own outline inside a bigger box (closed by a dimension line, a partition or
      // the bedside tables beyond it): the bed is the inner one — but not half a bed a line
      // across it makes (a ceiling line, the join of a pair pushed together)
      if (bedRects.some((o) => o !== c && o.areaM2 < c.areaM2 * 0.95 && overlapShare(o.outline, c.outline) >= 0.85
        && !(Math.abs(o.wM - c.wM) <= 0.08 && o.dM <= c.dM * 0.65))) continue;
      take(c, 'bed', c.dM >= 1.3 ? 'double-bed' : 'single-bed', 'furniture', 0.76);
      beds.push(c.outline);
    }
    // the small tables at a bed's head
    for (const c of rectsBySize) {
      if (!(c.wM >= 0.3 && c.wM <= 0.7 && c.dM >= 0.3 && c.wM <= c.dM * 1.4)) continue;
      if (!chosen.some((x) => x.kind === 'bed' && gapBetween(c.outline, x.c.outline) <= pt(0.12))) continue;
      if (!free(c)) continue;
      take(c, 'side-table', 'bedside-table', 'furniture', 0.7);
    }
  }

  // --- a bedroom's wardrobe: a run against a wall, deep enough for hangers, drawn in bays.
  // (Credenzas and cabinets elsewhere are not guessed: a strip along a wall is as often a
  // sill, a duct or a lining as a cabinet.)
  if (room === 'bedroom') {
    for (const c of rectsBySize) {
      if (!againstWall(c) || !(c.dM >= 0.55 && c.dM <= 0.72 && c.wM >= 1.2 && c.wM <= 4.0)) continue;
      if (c.wallShare > 0.6 || c.wallShare < 0.2) continue; // a recess or a closet; or not backed by a wall
      if ((c.othersShare ?? 0) > 0.3 || c.curvedDetail || c.bentDetail) continue; // the gap behind another piece; a vanity with a basin
      if (beds.some((b) => gapBetween(c.outline, b) <= pt(0.08))) continue; // a bed's headboard
      const at = [...(c.divisionAt ?? [])].sort((a, b) => a - b);
      const bays = at.slice(1).map((v, k) => (v - at[k]) * mPerPt);
      if (at.length < 2 || bays.some((b) => b < 0.35 || b > 1.25)) continue;
      if (!free(c)) continue;
      take(c, 'storage', 'wardrobe', 'furniture', 0.7);
    }
  }

  // --- a sofa along a wall, drawn as an outline round its seat cushions, that no other reader found
  if (room === 'lounge' || room === 'reception') {
    const boxOf = (y: Symbol): Cand => {
      const ux = Math.cos(y.angle), uy = Math.sin(y.angle), nx = -uy, ny = ux, hw = y.w / 2, hd = y.d / 2;
      const P = (u: number, v: number): Vec2 => ({ x: y.center.x + u * ux + v * nx, y: y.center.y + u * uy + v * ny });
      const outline = [P(-hw, -hd), P(hw, -hd), P(hw, hd), P(-hw, hd)];
      return { outline, center: y.center, wM: y.w * mPerPt, dM: y.d * mPerPt, angle: y.angle, areaM2: y.w * y.d * mPerPt * mPerPt, wallShare: 0, ids: y.ids, rect: true, round: false, detailM: 0, curvedDetail: false };
    };
    for (const y of allSymbols) {
      const wM = y.w * mPerPt, dM = y.d * mPerPt;
      if (!(wM >= 1.3 && wM <= 3.6 && dM >= 0.7 && dM <= 1.15) || y.ids.length < 8) continue;
      const c = boxOf(y);
      // backed by a wall along a long side
      const ux = Math.cos(y.angle), uy = Math.sin(y.angle);
      const longSide = (sgn: number) => [c.outline[sgn > 0 ? 3 : 0], c.outline[sgn > 0 ? 2 : 1]];
      if (!besideWall(longSide(1), 0.2) && !besideWall(longSide(-1), 0.2)) continue;
      // two or more seat cushions side by side in it
      const cushions = [...rects, ...allSymbols.map(boxOf)].filter((r) => r !== c && r.wM >= 0.4 && r.wM <= 1.2 && r.dM >= 0.35 && r.dM <= 0.9 && pointInPolygon(r.center, c.outline) && r.areaM2 < c.areaM2 * 0.6);
      const along = [...new Set(cushions.map((r) => Math.round(((r.center.x - c.center.x) * ux + (r.center.y - c.center.y) * uy) / pt(0.3))))];
      if (along.length < 2 && !(y.curveShare + y.bendShare >= 0.3 && y.ids.length >= 16)) continue;
      if (!free(c)) continue;
      take(c, 'sofa', 'sofa', 'furniture', 0.7, true);
    }
  }

  // --- a coffee table among seats (lounges, waiting areas, offices), clear of the walls (not a sofa's cushion)
  if (room === 'lounge' || room === 'reception' || room === 'office') {
    for (const c of [...rounds, ...rectsBySize]) {
      if (againstWall(c) || !(c.wM >= 0.45 && c.wM <= 1.6 && c.dM >= 0.4 && c.dM <= 1.1)) continue;
      // (close along a wall it is a sofa's cushion or a door's swing; a "wall" that is a rug
      // and a sofa the wall reader joined does not count)
      if (besideWall(c.outline, 0.35, true)) continue;
      if (room === 'office' ? sofasNear(c, 1.2) < 1 : loungeNear(c, 1.2) < 1) continue;
      if (!free(c)) continue;
      take(c, 'table', 'coffee-table', 'furniture', 0.72);
    }
  }

  // Seats nobody else found: at a desk a task chair, round a table a chair.
  for (const s of seats) {
    const c: Cand = { outline: s.hull, center: s.center, wM: s.w * mPerPt, dM: s.d * mPerPt, angle: s.angle, areaM2: polygonArea(s.hull) * mPerPt * mPerPt, wallShare: 0, ids: s.ids, rect: false, round: false, detailM: 0, curvedDetail: false };
    const atDesk = chosen.some((x) => x.kind === 'desk' && gapBetween(c.outline, x.c.outline) <= pt(0.5));
    const atTable = chosen.some((x) => x.kind === 'table' && gapBetween(c.outline, x.c.outline) <= pt(0.6))
      || existing.some((e) => e.kind === 'table' && Math.max(e.widthM, e.depthM) > 1.0 && inSpace(e.center) && gapBetween(c.outline, e.outline) <= pt(0.6));
    if (!atDesk && !atTable) continue;
    if (!free(c)) continue;
    let sub: FurnitureSubtype = atDesk && room === 'office' ? 'task-chair' : room === 'office' ? 'chair' : 'dining-chair';
    for (const [desk, { userSide }] of deskSides) {
      if (gapBetween(c.outline, desk.outline) > pt(0.75)) continue;
      const nx = -Math.sin(desk.angle), ny = Math.cos(desk.angle);
      const off = (c.center.x - desk.center.x) * nx + (c.center.y - desk.center.y) * ny;
      sub = Math.sign(off) === userSide ? 'task-chair' : 'chair';
    }
    take(c, 'seat', sub, 'furniture', 0.74);
  }

  // A sink drawn in a counter is its cut-out.
  const subPartsOf = new Map<Cand, PieceSubPart[]>();
  for (const x of chosen) {
    if (x.subtype !== 'kitchen-counter' && x.subtype !== 'ss-worktop' && x.subtype !== 'island') continue;
    const parts: PieceSubPart[] = [];
    for (const r of [...rects, ...rounds]) {
      if (r === x.c || r.wM < 0.25 || r.wM > 1.0 || r.dM < 0.25 || r.dM > 0.65) continue;
      if (!pointInPolygon(r.center, x.c.outline)) continue;
      if (!r.curvedDetail && !r.round && r.detailM < 0.2) continue;
      if (parts.some((p) => pointInPolygon(r.center, p.outline))) continue;
      parts.push({ role: 'cutout', outline: r.outline, areaM2: Math.round(r.areaM2 * 1000) / 1000 });
    }
    // a sink another reader named something else (not the hob: burners drawn in it)
    for (const i of consumedBy.get(x.c) ?? []) {
      const e = existing[i];
      const hob = hobCentres.some((h) => pointInPolygon(h, e.outline)) || smallRings.filter((q) => pointInPolygon(q, e.outline)).length >= 3;
      const bowl = bowlCentres.some((b) => pointInPolygon(b.c, e.outline)) || e.kind === 'sanitary';
      if (hob || !bowl || e.subtype === 'kitchen-counter' || parts.some((p) => pointInPolygon(e.center, p.outline))) continue;
      parts.push({ role: 'cutout', outline: e.outline, areaM2: Math.round(e.widthM * e.depthM * 1000) / 1000 });
    }
    if (parts.length) subPartsOf.set(x.c, parts.slice(0, 3));
  }

  // ---- Names the room contradicts. What another reader called a piece is read again from
  // its size, the walls it stands against and what is drawn in it.
  const wallInk = ink.filter((g) => g.wall && g.len > 0);
  const geomOf = (e: SpaceExisting) => {
    const box = minBox(convexHull(e.outline));
    const ux = Math.cos(box.angle), uy = Math.sin(box.angle), nx = -uy, ny = ux;
    const hw = box.w / 2, hd = box.d / 2;
    const P = (u: number, v: number): Vec2 => ({ x: box.c.x + u * ux + v * nx, y: box.c.y + u * uy + v * ny });
    // sides 0 and 1 are the long ones, 2 and 3 the ends: is a wall face along each?
    const sides = [[P(-hw, hd), P(hw, hd)], [P(-hw, -hd), P(hw, -hd)], [P(hw, -hd), P(hw, hd)], [P(-hw, -hd), P(-hw, hd)]];
    const walled = sides.map(([a, b]) => {
      const L = dist(a, b);
      if (L <= 0) return false;
      const dx = (b.x - a.x) / L, dy = (b.y - a.y) / L;
      let cov = 0;
      for (const g of wallInk) {
        const gx = (g.b.x - g.a.x) / g.len, gy = (g.b.y - g.a.y) / g.len;
        if (Math.abs(dx * gy - dy * gx) > 0.1) continue;
        if (Math.abs((g.a.x - a.x) * -dy + (g.a.y - a.y) * dx) > pt(0.15)) continue;
        const t0 = (g.a.x - a.x) * dx + (g.a.y - a.y) * dy, t1 = (g.b.x - a.x) * dx + (g.b.y - a.y) * dy;
        const lo = Math.max(0, Math.min(t0, t1)), hi = Math.min(L, Math.max(t0, t1));
        if (hi > lo) cov += hi - lo;
      }
      return cov >= L * 0.5;
    });
    // its ink (its outline too: the box grown a little)
    const grown = [P(-hw - pt(0.03), -hd - pt(0.03)), P(hw + pt(0.03), -hd - pt(0.03)), P(hw + pt(0.03), hd + pt(0.03)), P(-hw - pt(0.03), hd + pt(0.03))];
    let inkLen = 0, roundLen = 0;
    for (const g of ink) {
      if (g.wall) continue;
      if (!pointInPolygon({ x: (g.a.x + g.b.x) / 2, y: (g.a.y + g.b.y) / 2 }, grown)) continue;
      inkLen += g.len;
      if (g.curve) { roundLen += g.len; continue; }
      const gx = (g.b.x - g.a.x) / g.len, gy = (g.b.y - g.a.y) / g.len;
      if (g.len <= pt(0.2) && Math.min(Math.abs(gx * ux + gy * uy), Math.abs(-gx * uy + gy * ux)) > 0.17) roundLen += g.len;
    }
    return { wM: box.w * mPerPt, dM: box.d * mPerPt, angle: box.angle, center: box.c, walled, inkPer: inkLen / Math.max(2 * (box.w + box.d), 1e-6), roundShare: roundLen / Math.max(inkLen, 1e-6), box: grown };
  };
  // a lamp drawn on it: a circle (or many-sided polygon) at its middle
  const lampOn = (e: SpaceExisting, g: ReturnType<typeof geomOf>) => allSymbols.some((y) => {
    const wM = y.w * mPerPt;
    return wM >= 0.12 && wM <= Math.min(g.wM, g.dM) * 0.85 && y.d >= y.w * 0.8 && (y.curveShare >= 0.3 || y.bendShare >= 0.3)
      && dist(y.center, g.center) <= pt(0.1);
  }) || smallRings.some((q) => dist(q, g.center) <= pt(0.1));
  const fix = (i: number, kind: Kind, subtype: FurnitureSubtype, heightM: number, customModel = false) =>
    fixes.set(i, { index: i, kind, subtype, heightM, room, family: 'furniture', customModel });
  const SEATING = new Set(['sofa', 'l-sofa', 'curved-sofa', 'banquette', 'booth', 'bench', 'armchair', 'chair', 'stool']);
  const sittingBy = (e: SpaceExisting, gapM: number) => existing.some((o) => o !== e && inSpace(o.center) && (o.kind === 'sofa' || o.kind === 'seat' || SEATING.has(o.subtype ?? '')) && gapBetween(e.outline, o.outline) <= pt(gapM));
  const bedsHere = () => [
    ...chosen.filter((x) => x.kind === 'bed').map((x) => x.c.outline),
    ...existing.filter((o, k) => inSpace(o.center) && (o.kind === 'bed' || fixes.get(k)?.kind === 'bed')).map((o) => o.outline),
  ];
  const deskOutlines = () => [
    ...chosen.filter((x) => x.kind === 'desk').map((x) => x.c.outline),
    ...existing.filter((o) => inSpace(o.center) && o.kind === 'desk').map((o) => o.outline),
  ];
  existing.forEach((e, i) => {
    if ((!taken[i] && !mergers.has(i)) || !inSpace(e.center) || fixes.has(i) || e.settled) return;
    const sub = e.subtype ?? '';
    if (e.kind === 'sanitary' || e.kind === 'plant' || e.kind === 'screen' || e.kind === 'equipment') return;
    // a bed, a sofa, a table or a desk traced in a washroom is its tiles or its partitions
    if (room === 'wc') {
      if (e.broad && (e.kind === 'bed' || e.kind === 'desk' || (e.kind === 'sofa' && sub !== 'bench') || (e.kind === 'table' && Math.max(e.widthM, e.depthM) > 0.6) || sub === 'armchair')) removes.add(i);
      return;
    }
    const g = geomOf(e);
    const square = g.wM <= g.dM * 1.35;
    const againstAny = g.walled.some(Boolean);
    if (room === 'lounge' || room === 'reception') {
      // a plain top standing free among the seats: a coffee table
      if (sub !== 'coffee-table' && e.kind !== 'bed' && g.wM >= 0.5 && g.wM <= 1.6 && g.dM >= 0.4 && g.dM <= 1.4 && !againstAny
        && ((g.roundShare < 0.12 && g.inkPer <= 2.6) || g.inkPer <= 1.6) && sittingBy(e, 1.2)) {
        fix(i, 'table', 'coffee-table', 0.42);
        return;
      }
      // a lamp on a small square beside a seat (or a plain small square there): a side table
      const plainSquare = sub === 'stool' && g.roundShare < 0.4 && g.inkPer <= 1.3;
      if (sub !== 'side-table' && (e.kind === 'seat' || e.kind === 'table' || e.kind === 'side-table' || e.kind === 'storage' || e.kind === 'sofa') && square
        && g.wM >= 0.3 && g.wM <= 0.8 && (lampOn(e, g) || plainSquare) && sittingBy(e, 0.4)) {
        fix(i, 'side-table', 'side-table', 0.55);
        return;
      }
      // a home's sitting room: its wall-backed seat is a sofa, not a built-in banquette
      if (sub === 'banquette' && /\b(living|family|majlis|sitting|tv)\b/i.test(space.label)) {
        fix(i, 'sofa', 'sofa', 0.45, true);
        return;
      }
      // a run along a wall with seats drawn in it: a sofa (in a waiting area, a seat-deep box with its
      // cushion drawn inside is one too, not a cabinet)
      const waiting = /\b(waiting|lounge|reception|lobby|majlis|sitting)\b/i.test(space.label);
      if ((e.kind === 'storage' || e.kind === 'table' || e.kind === 'desk' || e.kind === 'joinery') && (g.walled[0] || g.walled[1])
        && g.wM >= 1.2 && g.wM <= 3.6 && g.dM >= 0.55 && g.dM <= 1.1 && (g.roundShare >= 0.15 || (waiting && e.kind === 'storage' && g.inkPer >= 2.0))) {
        fix(i, 'sofa', 'sofa', 0.45, true);
        return;
      }
    }
    if (room === 'bedroom') {
      // a mattress-sized piece with its head to a wall: a bed (a sofa is backed on its long side)
      if (e.kind !== 'bed' && e.kind !== 'storage' && g.wM >= 1.85 && g.wM <= 2.35 && g.dM >= 0.85 && g.dM <= 2.3
        && (g.walled[2] || g.walled[3] || g.dM >= 1.25)) {
        fix(i, 'bed', g.dM >= 1.25 ? 'double-bed' : 'single-bed', 0.5, true);
        return;
      }
      // a small square at a bed's head: a bedside table
      if (sub !== 'bedside-table' && e.kind !== 'bed' && square && g.wM >= 0.3 && g.wM <= 0.75
        && bedsHere().some((b) => gapBetween(e.outline, b) <= pt(0.25))) {
        fix(i, 'side-table', 'bedside-table', 0.55);
        return;
      }
      // a deep run along a wall drawn with hangers or doors: a wardrobe
      if (e.kind === 'storage' && sub !== 'wardrobe' && (g.walled[0] || g.walled[1]) && g.dM >= 0.5 && g.dM <= 0.75 && g.wM >= 0.9 && g.wM <= 3.6
        && !bedsHere().some((b) => gapBetween(e.outline, b) <= pt(0.08))) {
        fix(i, 'storage', 'wardrobe', 2.1, true);
        return;
      }
    }
    if (room === 'office' || room === 'bedroom') {
      // a chair-sized piece at a desk: its chair
      if (e.kind !== 'seat' && e.kind !== 'desk' && e.kind !== 'bed' && g.wM >= 0.4 && g.wM <= 0.85 && g.dM >= 0.35
        && deskOutlines().some((d) => gapBetween(e.outline, d) <= pt(0.5)) && g.roundShare >= 0.1) {
        fix(i, 'seat', room === 'office' ? 'task-chair' : 'chair', 0.45);
        return;
      }
    }
  });

  // Corrections: a chair-sized "table" standing round a bigger table is one of its chairs.
  const bigTables = [
    ...chosen.filter((x) => x.kind === 'table' && x.c.wM > 1.0).map((x) => x.c.outline),
    ...existing.filter((e) => e.kind === 'table' && Math.max(e.widthM, e.depthM) > 1.0 && inSpace(e.center)).map((e) => e.outline),
  ];
  existing.forEach((e, i) => {
    if (!inSpace(e.center) || fixes.has(i)) return;
    if (e.kind !== 'table' || Math.max(e.widthM, e.depthM) > 0.85) return;
    if (!bigTables.some((t) => gapBetween(e.outline, t) <= pt(0.6))) return;
    const sub: FurnitureSubtype = room === 'office' && space.workstations ? 'task-chair' : room === 'office' ? 'chair' : 'dining-chair';
    fixes.set(i, { index: i, kind: 'seat', subtype: sub, heightM: HEIGHT.seat });
  });

  for (const i of mergers) {
    const inside = chosen.filter((x) => pointInPolygon(x.c.center, existing[i].outline));
    const area = inside.reduce((a, x) => a + x.c.areaM2, 0);
    const whole = polygonArea(existing[i].outline) * mPerPt * mPerPt;
    const bedArea = inside.filter((x) => x.kind === 'bed').reduce((a, x) => a + x.c.areaM2, 0);
    // (a bed with its bedside tables traced as one: the bed read here is most of it)
    if ((inside.length >= 2 && area >= 0.6 * whole) || bedArea >= 0.4 * whole) removes.add(i);
    else {
      // not read whole here: it stands, and nothing is added over it
      taken[i] = existing[i].outline;
      for (const x of inside) chosen.splice(chosen.indexOf(x), 1);
    }
  }
  for (const x of chosen) {
    const c = x.c;
    for (const i of consumedBy.get(c) ?? []) removes.add(i);
    const ids = [...new Set(c.ids.map((i) => ink[i]?.vid).filter((v): v is string => !!v))];
    const layers = new Map<string, number>();
    for (const i of c.ids) if (ink[i] && !ink[i].wall) layers.set(ink[i].layer, (layers.get(ink[i].layer) ?? 0) + ink[i].len);
    const layer = [...layers.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '0';
    const shape: Shape = c.round ? 'round' : c.rect ? 'rect' : 'free';
    pieces.push({
      spaceId: space.id,
      room: space.room,
      family: x.family,
      kind: x.kind,
      ...(x.subtype ? { subtype: x.subtype } : {}),
      shape,
      outline: c.outline,
      center: c.center,
      widthM: Math.round(c.wM * 1000) / 1000,
      depthM: Math.round(c.dM * 1000) / 1000,
      angle: c.angle,
      areaM2: Math.round(c.areaM2 * 1000) / 1000,
      heightM: x.subtype === 'refrigeration' ? 1.85 : x.subtype === 'bar-counter' ? 1.05 : x.subtype === 'stool' ? 0.65
        : x.subtype === 'kitchen-counter' || x.subtype === 'ss-worktop' || x.subtype === 'island' || x.subtype === 'prep-table' ? 0.9
        : x.subtype === 'coffee-table' ? 0.42 : x.subtype === 'pedestal' ? 0.6 : x.subtype === 'credenza' ? 0.75 : x.subtype === 'wardrobe' ? 2.1 : HEIGHT[x.kind] ?? 0.75,
      confidence: Math.round(x.confidence * 100) / 100,
      customModel: !!x.custom,
      vectorIds: ids,
      lines: c.ids.filter((i) => ink[i] && !ink[i].wall).map((i) => [ink[i].a, ink[i].b]),
      ...(subPartsOf.get(c) ? { subParts: subPartsOf.get(c) } : {}),
      layer,
    });
    taken.push(c.outline);
  }
}

/** Each footprint belongs to at most one connected interior, even for L-shaped rooms. */
export function closedFurnitureRooms(walls: readonly SpaceWall[], within: Bounds, mPerPt: number,
  pieces: readonly { id: string; center: Vec2 }[], labels: readonly ReadSpace[]) {
  const bounds: Bounds[] = [];
  const { raster } = mapSpaces([], walls, within, m => m / mPerPt, SPACE_DEFAULTS, bounds);
  const rooms = bounds.map((b, i) => ({
    bounds: b, pieceIds: [] as string[],
    label: labels.filter(l => ownerAt(raster, l.at) === i).map(l => l.label).join(' / '),
  }));
  for (const piece of pieces) rooms[ownerAt(raster, piece.center)]?.pieceIds.push(piece.id);
  return rooms.filter(r => r.pieceIds.length);
}

/** Context windows for open areas without reliable closures or room labels.
 * These never create architectural rooms or authorize new furniture. */
export function openFurnitureZones(pieces: readonly {id:string; center:Vec2; outline:Vec2[]}[],
    covered: Set<string>, mPerPt: number) {
  const remaining = pieces.filter(p => !covered.has(p.id));
  const result: {bounds: Bounds; pieceIds: string[]; label: string}[] = [];
  const radius = 4 / mPerPt, pad = 1.35 / mPerPt;
  const used = new Set<string>();
  for (const seed of remaining) {
    if (used.has(seed.id)) continue;
    const near = remaining.filter(p => !used.has(p.id) &&
      Math.abs(p.center.x-seed.center.x) <= radius && Math.abs(p.center.y-seed.center.y) <= radius);
    if (near.length < 2) continue;
    const bounds: Bounds = [Infinity,Infinity,-Infinity,-Infinity];
    for (const p of near) {
      used.add(p.id);
      for (const q of [p.center,...p.outline]) {
        bounds[0] = Math.min(bounds[0],q.x-pad);
        bounds[1] = Math.min(bounds[1],q.y-pad);
        bounds[2] = Math.max(bounds[2],q.x+pad);
        bounds[3] = Math.max(bounds[3],q.y+pad);
      }
    }
    result.push({bounds,pieceIds:near.map(p=>p.id),label:'Local context, respect visible partitions'});
  }
  return result;
}

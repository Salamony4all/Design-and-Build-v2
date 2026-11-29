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
export interface SpaceFix { index: number; kind: Kind; subtype?: FurnitureSubtype; heightM: number }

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
  debug?: (space: ReadSpace, rects: { wM: number; dM: number; center: Vec2; wallShare: number; detailM: number; seats: number }[], symbols: { wM: number; dM: number; center: Vec2; curveShare: number; n: number }[]) => void;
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
const READ_ROOMS = new Set<Room>(['office', 'meeting', 'kitchen', 'commercial-kitchen', 'dining', 'reception', 'lounge', 'bedroom']);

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
function mapSpaces(phrases: readonly { text: string; at: Vec2; room: Room; workstations: boolean }[], walls: readonly SpaceWall[], within: Bounds, pt: (m: number) => number, cfg: typeof SPACE_DEFAULTS): { spaces: ReadSpace[]; raster: Raster } {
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
  // Grow each space back to its walls (the closing took a band off every wall face).
  let frontier: number[] = [];
  for (let k = 0; k < N; k++) if (owner[k] >= 0) frontier.push(k);
  const growSteps = Math.ceil(pt(cfg.closeM) / cell) + 1;
  for (let s = 0; s < growSteps && frontier.length; s++) {
    const next: number[] = [];
    for (const k of frontier) {
      const i = k % W, j = (k / W) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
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

interface Ink { a: Vec2; b: Vec2; len: number; curve: boolean; wall: boolean; vid: string; layer: string; /** Wall faces: length of their wall. */ wallLen?: number; dashed?: boolean; /** Claimed by another reader (a column, a window): only a sink or hob is looked for in it. */ claimed?: boolean }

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
function wallRuns(ink: readonly Ink[], usable: (i: number) => boolean, pt: (m: number) => number, minDepthM: number, maxDepthM: number): { quad: Vec2[]; front: number; face: number }[] {
  const out: { quad: Vec2[]; front: number; face: number }[] = [];
  const faces = ink.map((s, i) => ({ s, i })).filter((x) => x.s.wall && (x.s.wallLen ?? 0) >= pt(1.2));
  ink.forEach((s, i) => {
    if (!usable(i) || s.wall || s.curve || s.len < pt(0.6)) return;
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
      out.push({ quad: [s.a, s.b, pb, pa], front: i, face: fi });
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
    out.push({ ids: members, hull, center: box.c, w: box.w, d: box.d, angle: box.angle, curveShare: len > 0 ? curve / len : 0, inkLen: len });
  }
  return out;
}

// ---------------------------------------------------------------- 4. what each space holds

interface Cand {
  /** Share of its width and height a regular grid inside it spans (a ceiling-tile frame is ~1). */
  gridSpan?: number;
  /** Share of its sides drawn by pieces other readers found (the gap between a sofa's back and the wall). */
  othersShare?: number;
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
    .map((p) => ({ ...p, room: roomOfLabel(p.text), workstations: WORKSTATION_RE.test(p.text) }))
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
  const { spaces, raster } = mapSpaces(phrases, input.walls, within, pt, cfg);

  // Linework by space.
  const inkBySpace = new Map<number, Ink[]>();
  const add = (o: number, s: Ink) => { if (o >= 0) (inkBySpace.get(o) ?? inkBySpace.set(o, []).get(o)!).push(s); };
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
      const o = ownerAt(raster, { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
      if (o < 0 || !READ_ROOMS.has(spaces[o].room)) continue;
      add(o, { a: s.a, b: s.b, len, curve: s.curve, wall: false, vid: v.id, layer: v.layer ?? '', dashed: !!(v.dashes && v.dashes.length), ...(claimed ? { claimed: true } : {}) });
    }
  }
  // Wall faces close what stands against a wall (a counter, a run of cabinets).
  for (const w of input.walls) {
    const L = dist(w.a, w.b);
    if (L < pt(0.3)) continue;
    const half = (w.t && w.t > 0 ? w.t : pt(0.12)) / 2;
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
        add(o, { a: pa, b: pb, len: dist(pa, pb), curve: false, wall: true, vid: '', layer: '', wallLen: L });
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
    const rects = findRects(ink, usable, pt, cfg);
    // A chair pushed against a table or desk touches its edge: the outlines of
    // table- and desk-sized rectangles do not join the strokes of what stands at them.
    const topSides = new Set<number>();
    for (const r of rects) if (r.w * mPerPt >= 0.9 && r.d * mPerPt >= 0.45 && r.wallShare < 0.5) for (const i of r.sideInk) topSides.add(i);
    const symbols = findSymbols(ink, (i) => usable(i) && !topSides.has(i), pt);
    const cands: Cand[] = [];
    const inkInside = (outline: Vec2[], own: Set<number>, angle?: number, wPt?: number, dPt?: number) => {
      let m = 0, curved = false, divisions = 0, diagonals = 0, dashedAlong = false;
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
          if (sin > 0.97 && s.len >= dPt * 0.7) { divisions++; divisionAt.push(((s.a.x + s.b.x) / 2) * ux + ((s.a.y + s.b.y) / 2) * uy); }
          else if (sin > 0.3 && sin < 0.95 && s.len >= dPt * 0.4) diagonals++;
          else if (sin < 0.05 && s.dashed && s.len >= wPt * 0.4) dashedAlong = true;
        }
      });
      // a text inside: a number written there is a dimension or a tag, not furniture
      const numbered = input.texts.some((t) => /^[\d\s'".,\-\/]+$/.test(t.text.trim()) && pointInPolygon({ x: t.x + t.w / 2, y: t.y + t.h / 2 }, outline));
      return { m: m * mPerPt, curved, divisions, diagonals, dashedAlong, numbered, divisionAt };
    };
    // ink that draws a piece another reader found
    const othersInk = new Set<string>();
    for (const e of existing) if (e.vectorIds) for (const id of e.vectorIds) othersInk.add(id);
    const drawnByOthers = (ids: Iterable<number>) => {
      let mine = 0, theirs = 0;
      for (const i of ids) { const g = ink[i]; if (!g || g.wall) continue; if (othersInk.has(g.vid)) theirs += g.len; else mine += g.len; }
      return theirs / Math.max(mine + theirs, 1e-6);
    };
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
        detailM: det.m, curvedDetail: det.curved, gridSpan: gridSpan(r.corners, r.w, r.d, r.angle), othersShare: drawnByOthers(r.sideInk),
        divisions: det.divisions, divisionAt: det.divisionAt, diagonals: det.diagonals, dashedAlong: det.dashedAlong, numbered: det.numbered, texInside: texCount(r.corners),
      });
    }
    if (space.room === 'kitchen' || space.room === 'commercial-kitchen') {
      // join runs found on several face pieces of one wall into one strip per front line
      // (a front line another reader claimed, say as a door's jamb, may still be a counter's)
      const runs = wallRuns(ink, (i) => !tex.has(i), pt, 0.45, space.room === 'kitchen' ? 0.8 : 1.0);
      // a front line between two walls is the counter's on the nearer side (the far side is the walkway)
      const byFront = new Map<number, Vec2[]>();
      const depthOf = (q: Vec2[]) => dist(q[0], q[3]);
      for (const r of runs) {
        const q = byFront.get(r.front);
        if (!q || depthOf(r.quad) < depthOf(q) - pt(0.02)) byFront.set(r.front, r.quad);
      }
      for (const [front, quad] of byFront) {
        const hull = convexHull(quad);
        const box = minBox(hull);
        const own = new Set([front]);
        const det = inkInside(quad, own, box.angle, box.w, box.d);
        cands.push({
          outline: quad, center: box.c, wM: box.w * mPerPt, dM: box.d * mPerPt, angle: box.angle,
          areaM2: polygonArea(quad) * mPerPt * mPerPt, wallShare: 0.5, ids: [front], rect: true, round: false,
          detailM: det.m, curvedDetail: det.curved, othersShare: drawnByOthers([front]),
          divisions: det.divisions, divisionAt: det.divisionAt, diagonals: det.diagonals, dashedAlong: det.dashedAlong, numbered: det.numbered,
          ...(ink[front].claimed ? { claimedFront: true } : {}),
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
      if (wM >= 0.38 && wM <= 0.85 && dM >= 0.34 && s.curveShare >= 0.15 && s.ids.length >= 6 && !holdsSymbol) seats.push(s);
      else if (wM >= 0.25 && wM <= 2.6 && dM >= 0.2 && (s.curveShare >= 0.25 || closedLoop(s))) {
        const area = polygonArea(s.hull) * mPerPt * mPerPt;
        rounds.push({
          outline: s.hull, center: s.center, wM, dM, angle: s.angle, areaM2: area, wallShare: 0, ids: s.ids, rect: false,
          round: wM / Math.max(dM, 1e-6) <= 1.15, detailM: 0, curvedDetail: false,
        });
      }
    }
    const inSpace = (p: Vec2) => ownerAt(raster, p) === o;
    if (input.debug) input.debug(space, cands.map((c) => ({ wM: c.wM, dM: c.dM, center: c.center, wallShare: c.wallShare, detailM: c.detailM, seats: 0 })), symbols.map((s) => ({ wM: s.w * mPerPt, dM: s.d * mPerPt, center: s.center, curveShare: s.curveShare, n: s.ids.length })));
    // Sinks and hobs, from all the linework (a sink read as a column is still a sink):
    // bowls drawn with curves, and burner rings (small closed curves).
    const fixtureSyms = ink.some((g) => g.claimed) ? findSymbols(ink, (i) => !tex.has(i), pt) : symbols;
    const smallRings = fixtureSyms.filter((y) => y.w * mPerPt >= 0.08 && y.w * mPerPt <= 0.3 && y.curveShare >= 0.6 && y.d >= y.w * 0.7).map((y) => y.center);
    const bowlCentres = fixtureSyms.filter((y) => y.w * mPerPt >= 0.25 && y.w * mPerPt <= 1.0 && y.d * mPerPt >= 0.2 && y.d * mPerPt <= 0.65 && y.curveShare >= 0.15).map((y) => ({ c: y.center, areaM2: y.w * y.d * mPerPt * mPerPt }));
    readOneSpace(space, inSpace, cands, rounds, seats, smallRings, bowlCentres, ink, existing, taken, pieces, fixes, removes, pt, mPerPt, overlapsTaken);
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
  smallRings: Vec2[],
  bowlCentres: { c: Vec2; areaM2: number }[],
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
  let rects = rectsIn;
  let rounds = roundsIn;
  // A layer-free piece that holds two or more desk- or table-sized rectangles is several
  // pieces traced as one: it stands aside, and goes if what is read here replaces it.
  const mergers = new Set<number>();
  existing.forEach((e, i) => {
    if (!e.broad || !taken[i] || !inSpace(e.center)) return;
    const inside = rectsIn.filter((r) => r.wM >= 0.9 && r.dM >= 0.45 && r.wallShare < 0.5 && pointInPolygon(r.center, e.outline) && r.areaM2 < e.widthM * e.depthM * 0.75);
    if (inside.length >= 2) { mergers.add(i); taken[i] = null; }
  });
  const chosen: { c: Cand; kind: Kind; subtype?: FurnitureSubtype; family: Family; confidence: number; custom?: boolean }[] = [];
  const free = (c: Cand) =>
    !overlapsTaken(c)
    && !taken.some((o) => !!o && (overlapShare(c.outline, o) > 0.3 || overlapShare(o, c.outline) > 0.5))
    && !chosen.some((x) => overlapShare(c.outline, x.c.outline) > 0.25 || overlapShare(x.c.outline, c.outline) > 0.25);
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
  rects = rects.filter((c) => !holdsSeat(c) && (c.gridSpan ?? 0) < 0.6 && !c.numbered);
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
  const bowls = [...rects, ...rounds].filter((r) => r.wM >= 0.25 && r.wM <= 1.0 && r.dM >= 0.2 && r.dM <= 0.65 && (r.round || r.curvedDetail));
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

  // --- tables a meeting or dining space is arranged round (and a private office's desk)
  if (room === 'meeting' || diningRoom || (room === 'office' && !space.workstations)) {
    const tables = [...rectsBySize, ...rounds]
      .filter((c) => c.wM >= (diningRoom ? 0.6 : 1.0) && c.wM <= 6 && c.dM >= 0.6 && c.dM <= 1.9 && !againstWall(c))
      .map((c) => ({ c, n: seatsNear(c, 0.75) + squareChairsAt(c).length }))
      .filter((x) => x.n >= (room === 'office' ? 1 : 2))
      .sort((a, b) => b.n - a.n || b.c.areaM2 - a.c.areaM2);
    let tablesTaken = 0;
    for (const { c, n } of tables) {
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
      take(c, 'table', diningRoom ? 'dining-table' : 'meeting-table', 'furniture', 0.82);
      tablesTaken++;
      // its square chairs
      const sq = squareChairsAt(c);
      if (sq.length >= 2) for (const r of sq) if (free(r)) take(r, 'seat', room === 'office' ? 'chair' : 'dining-chair', 'furniture', 0.72);
      if (!diningRoom && tablesTaken >= 1) break;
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
    for (const c of rects) {
      if (!(c.wM >= 0.4 && c.wM <= 0.75 && c.dM >= 0.35 && c.dM <= 0.6)) continue;
      if (c.curvedDetail || seats.some((s) => pointInPolygon(s.center, c.outline) || pointInPolygon(c.center, s.hull))) continue;
      if (!chosen.some((x) => x.kind === 'desk' && gapBetween(c.outline, x.c.outline) <= pt(0.05))) continue;
      if (!free(c)) continue;
      take(c, 'storage', 'pedestal', 'furniture', 0.7);
    }
  }

  // --- counters of a kitchen
  if (room === 'kitchen' || room === 'commercial-kitchen') {
    const runs = rects
      .filter((c) => c.dM >= 0.45 && c.dM <= (room === 'kitchen' ? 0.8 : 1.0) && c.wM >= 0.9 && againstWall(c) && c.wallShare <= 0.75 && (c.othersShare ?? 0) <= 0.3);
    // a sink or a hob drawn in it says it is a worktop
    const fitted = (c: Cand) => fixtureIn(c);
    const isCounter = (x: { subtype?: FurnitureSubtype }) => x.subtype === 'kitchen-counter' || x.subtype === 'ss-worktop';
    const takeCounter = (c: Cand) => {
      if (!free(c)) return false;
      // the walkway in front of a counter is drawn by the counter's front and the facing wall
      const parallelTo = (x: Cand) => Math.abs(Math.sin(x.angle - c.angle)) < 0.06;
      if (chosen.some((x) => isCounter(x) && parallelTo(x.c) && gapBetween(c.outline, x.c.outline) <= pt(0.03) && !fitted(c))) return false;
      take(c, room === 'kitchen' ? 'joinery' : 'equipment', room === 'kitchen' ? 'kitchen-counter' : 'ss-worktop', room === 'kitchen' ? 'joinery' : 'equipment', 0.8, room === 'kitchen');
      return true;
    };
    for (const c of runs.filter(fitted).sort((a, b) => b.wM - a.wM)) takeCounter(c);
    // the rest of a run joins one already read (round a corner, or on along the wall)
    for (let pass = 0; pass < 3; pass++) {
      let grew = false;
      for (const c of runs.filter((r) => !fitted(r) && !r.claimedFront).sort((a, b) => b.wM - a.wM)) {
        if (!chosen.some((x) => isCounter(x) && gapBetween(c.outline, x.c.outline) <= pt(0.05))) continue;
        if (takeCounter(c)) grew = true;
      }
      if (!grew) break;
    }
    // a free-standing worktop with a sink or hob in it: an island or a prep table
    for (const c of rectsBySize) {
      if (c.wallShare > 0 || !(c.dM >= 0.6 && c.dM <= 1.4 && c.wM >= 1.0 && c.wM <= 3.6)) continue;
      if (!fitted(c) || !free(c)) continue;
      if (chosen.some((x) => isCounter(x) && gapBetween(c.outline, x.c.outline) <= pt(0.5))) continue;
      if (seatsNear(c, 0.6) >= 3) continue; // chairs round it: a table
      if (room === 'kitchen') take(c, 'joinery', 'island', 'joinery', 0.72, true);
      else take(c, 'equipment', 'prep-table', 'equipment', 0.74);
    }
  }

  // --- beds: a mattress-sized top with its head to a wall and pillows drawn on it
  const beds: Vec2[][] = existing.filter((e) => e.kind === 'bed' && inSpace(e.center)).map((e) => e.outline);
  if (room === 'bedroom') {
    for (const c of rectsBySize) {
      if (!(c.wM >= 1.85 && c.wM <= 2.3 && c.dM >= 0.85 && c.dM <= 2.1)) continue;
      if (!againstWall(c) || c.detailM < 0.3 || !free(c)) continue;
      take(c, 'bed', c.dM >= 1.3 ? 'double-bed' : 'single-bed', 'furniture', 0.76);
      beds.push(c.outline);
    }
  }

  // --- a bedroom's wardrobe: a run against a wall, deep enough for hangers, drawn in bays.
  // (Credenzas and cabinets elsewhere are not guessed: a strip along a wall is as often a
  // sill, a duct or a lining as a cabinet.)
  if (room === 'bedroom') {
    for (const c of rectsBySize) {
      if (!againstWall(c) || !(c.dM >= 0.55 && c.dM <= 0.72 && c.wM >= 1.2 && c.wM <= 4.0)) continue;
      if (c.wallShare > 0.6 || c.wallShare < 0.2) continue; // a recess or a closet; or not backed by a wall
      if ((c.othersShare ?? 0) > 0.3 || c.curvedDetail) continue; // the gap behind another piece; a vanity with a basin
      if (beds.some((b) => gapBetween(c.outline, b) <= pt(0.08))) continue; // a bed's headboard
      const at = [...(c.divisionAt ?? [])].sort((a, b) => a - b);
      const bays = at.slice(1).map((v, k) => (v - at[k]) * mPerPt);
      if (at.length < 2 || bays.some((b) => b < 0.35 || b > 1.25)) continue;
      if (!free(c)) continue;
      take(c, 'storage', 'wardrobe', 'furniture', 0.7);
    }
  }

  // --- a coffee table among seats (lounges, waiting areas, offices)
  if (room === 'lounge' || room === 'reception' || room === 'office') {
    for (const c of [...rounds, ...rectsBySize]) {
      if (againstWall(c) || !(c.wM >= 0.45 && c.wM <= 1.6 && c.dM >= 0.4 && c.dM <= 1.1)) continue;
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
    if (parts.length) subPartsOf.set(x.c, parts.slice(0, 3));
  }

  // Corrections: a chair-sized "table" standing round a bigger table is one of its chairs.
  const bigTables = [
    ...chosen.filter((x) => x.kind === 'table' && x.c.wM > 1.0).map((x) => x.c.outline),
    ...existing.filter((e) => e.kind === 'table' && Math.max(e.widthM, e.depthM) > 1.0 && inSpace(e.center)).map((e) => e.outline),
  ];
  existing.forEach((e, i) => {
    if (!inSpace(e.center)) return;
    if (e.kind !== 'table' || Math.max(e.widthM, e.depthM) > 0.85) return;
    if (!bigTables.some((t) => gapBetween(e.outline, t) <= pt(0.6))) return;
    const sub: FurnitureSubtype = room === 'office' && space.workstations ? 'task-chair' : room === 'office' ? 'chair' : 'dining-chair';
    fixes.set(i, { index: i, kind: 'seat', subtype: sub, heightM: HEIGHT.seat });
  });

  for (const i of mergers) {
    const inside = chosen.filter((x) => pointInPolygon(x.c.center, existing[i].outline));
    const area = inside.reduce((a, x) => a + x.c.areaM2, 0);
    if (inside.length >= 2 && area >= 0.6 * polygonArea(existing[i].outline) * mPerPt * mPerPt) removes.add(i);
    else {
      // not read whole here: it stands, and nothing is added over it
      taken[i] = existing[i].outline;
      for (const x of inside) chosen.splice(chosen.indexOf(x), 1);
    }
  }
  for (const x of chosen) {
    const c = x.c;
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
      heightM: x.subtype === 'kitchen-counter' || x.subtype === 'ss-worktop' || x.subtype === 'island' || x.subtype === 'prep-table' ? 0.9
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

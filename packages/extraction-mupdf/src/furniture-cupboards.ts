/**
 * Cupboards drawn with their doors.
 *
 * A wardrobe, a linen cupboard or a tall storage unit is drawn as a box against a wall
 * with its doors shown open: each leaf a straight line from a hinge on the box's front
 * edge, with its swing arc back to where the leaf closes on that edge. The broad reader
 * sees the box and its swings as one shape and can take it for a table (a pair of arcs
 * read as chairs) or for a basin (an arc read as a bowl). A table's chairs stand apart
 * from its top and a basin's bowl sits inside its counter; a cupboard's arcs are hinged
 * on its own front edge, with the box behind them.
 *
 * Leaves here are cupboard-sized (25 to 70 cm). A room's door is wider and stands in a
 * wall; a leaf whose front lies in a wall is not a cupboard's.
 */
import type { Bounds, MuVector, Vec2 } from './vector-device';
import { collectSegments, detectDoorSymbols, findArcs } from './door-symbols';

export interface CupboardWall { a: Vec2; b: Vec2; t?: number }

export interface Cupboard {
  /** The box: the two front corners, then the two back ones. */
  outline: Vec2[];
  center: Vec2;
  /** Direction of the front edge, page radians. */
  angle: number;
  widthM: number;
  depthM: number;
  /** Unit normal from the front edge into the box. */
  inward: Vec2;
  /** Front edge: origin and unit direction, with the box from s = lo to s = hi along it. */
  origin: Vec2;
  along: Vec2;
  lo: number;
  hi: number;
  /** Depth of the box, page points. */
  depthPt: number;
  /** Longest leaf, page points (how far the doors swing out in front). */
  swingPt: number;
  doors: number;
}

export const CUPBOARD_LEAF_MM: readonly [number, number] = [250, 700];

const RAD = Math.PI / 180;
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

interface Leaf { h: Vec2; c: Vec2; r: number; open: Vec2 }

/** Distance from p to the segment a-b. */
function toSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * The cupboards on a page: hinged cupboard doors grouped by the front edge they close on,
 * each with the box behind it (its own back line, or a wall face, 28 to 85 cm back).
 */
export function cupboardsWithDoors(input: {
  vectors: readonly MuVector[];
  mPerPt: number;
  within?: Bounds | null;
  /** Root ids of the vectors other readers own (walls, doors, windows). */
  claimed?: ReadonlySet<string>;
  walls?: readonly CupboardWall[];
}): Cupboard[] {
  const { mPerPt } = input;
  const pt = (m: number) => m / mPerPt;
  const within = input.within ?? null;
  const vs = input.vectors.filter((v) => {
    if (v.operation !== 'stroke-path') return false;
    if (input.claimed?.has(String(v.sourceRootId ?? v.id).split(':')[0]!)) return false;
    const b = v.bounds;
    if (within && (b[2] < within[0] || b[0] > within[2] || b[3] < within[1] || b[1] > within[3])) return false;
    return Math.max(b[2] - b[0], b[3] - b[1]) <= pt(4);
  });
  if (!vs.length) return [];
  const segs = collectSegments(vs as MuVector[]);
  const symbols = detectDoorSymbols(segs, mPerPt * 1000, { minLeafMm: CUPBOARD_LEAF_MM[0], maxLeafMm: CUPBOARD_LEAF_MM[1], hostCorridorPadPt: 0 });

  // each leaf: hinged on the front edge, closing along it, opening out to one side
  const leaves: Leaf[] = [];
  for (const s of symbols) {
    if (s.sweepRad < 60 * RAD) continue; // a cupboard's doors are drawn open about square
    const L = dist(s.hinge, s.closed);
    if (L < s.radiusPt * 0.8 || L > s.radiusPt * 1.2) continue;
    const ux = (s.closed.x - s.hinge.x) / L, uy = (s.closed.y - s.hinge.y) / L;
    const fx = s.free.x - s.hinge.x, fy = s.free.y - s.hinge.y;
    if (Math.abs(fx * ux + fy * uy) > 0.4 * s.radiusPt) continue;
    const side = ux * fy - uy * fx >= 0 ? 1 : -1;
    leaves.push({ h: s.hinge, c: s.closed, r: s.radiusPt, open: { x: -uy * side, y: ux * side } });
  }
  if (!leaves.length) return [];
  // (a pair's second leaf is sometimes drawn as its arc alone)
  const loose = findArcs(segs, pt(CUPBOARD_LEAF_MM[0] / 1000), pt(CUPBOARD_LEAF_MM[1] / 1000))
    .filter((a) => a.sweep >= 60 * RAD && !symbols.some((s) => dist(s.hinge, a.c) <= 1.5 && Math.abs(s.radiusPt - a.r) <= 1.5));

  // leaves closing on one straight front, side by side, opening the same way: one cupboard front
  const parent = leaves.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      const a = leaves[i]!, b = leaves[j]!;
      if (a.open.x * b.open.x + a.open.y * b.open.y < 0.98) continue;
      const e = { x: a.open.y, y: -a.open.x };
      if (Math.abs((b.h.x - a.h.x) * a.open.x + (b.h.y - a.h.y) * a.open.y) > pt(0.03)) continue;
      const sa = [a.h, a.c].map((p) => (p.x - a.h.x) * e.x + (p.y - a.h.y) * e.y);
      const sb = [b.h, b.c].map((p) => (p.x - a.h.x) * e.x + (p.y - a.h.y) * e.y);
      const gap = Math.max(Math.min(...sb) - Math.max(...sa), Math.min(...sa) - Math.max(...sb), 0);
      if (gap <= pt(0.06)) parent[find(j)] = find(i);
    }
  }
  const groups = new Map<number, Leaf[]>();
  leaves.forEach((l, i) => { const k = find(i); (groups.get(k) ?? groups.set(k, []).get(k)!).push(l); });
  // an arc with no leaf joins a front it continues: hinged on its line, closing on it, opening the same way
  const usedArc = new Set<number>();
  for (const g of groups.values()) {
    for (let grown = true; grown;) {
      grown = false;
      const open = g[0]!.open, e = { x: open.y, y: -open.x }, o = g[0]!.h;
      const S = (p: Vec2) => (p.x - o.x) * e.x + (p.y - o.y) * e.y;
      const T = (p: Vec2) => (p.x - o.x) * open.x + (p.y - o.y) * open.y;
      const ss = g.flatMap((l) => [S(l.h), S(l.c)]);
      const lo = Math.min(...ss), hi = Math.max(...ss);
      loose.forEach((a, k) => {
        if (usedArc.has(k) || Math.abs(T(a.c)) > pt(0.03)) return;
        const ends = [a.pts[0]!, a.pts[a.pts.length - 1]!];
        for (const [ci, fi] of [[0, 1], [1, 0]] as const) {
          const closed = ends[ci]!, free = ends[fi]!;
          // closing on the front, the free end out on the open side
          if (Math.abs(T(closed)) > pt(0.04) || T(free) < 0.6 * a.r) continue;
          const s0 = Math.min(S(a.c), S(closed)), s1 = Math.max(S(a.c), S(closed));
          if (Math.max(s0 - hi, lo - s1, 0) > pt(0.06)) continue;
          g.push({ h: a.c, c: closed, r: a.r, open });
          usedArc.add(k);
          grown = true;
          return;
        }
      });
    }
  }

  // straight lines that could be a box's back (arcs' chords are short and oblique)
  const straight = segs.filter((s) => s.len >= pt(0.1));
  const faces: { a: Vec2; b: Vec2 }[] = [];
  for (const w of input.walls ?? []) {
    const L = dist(w.a, w.b), half = (w.t ?? 0) / 2;
    if (!(L > 0) || !(half > 0)) continue;
    const nx = -(w.b.y - w.a.y) / L, ny = (w.b.x - w.a.x) / L;
    for (const k of [1, -1]) faces.push({ a: { x: w.a.x + k * half * nx, y: w.a.y + k * half * ny }, b: { x: w.b.x + k * half * nx, y: w.b.y + k * half * ny } });
  }

  const out: Cupboard[] = [];
  for (const g of groups.values()) {
    const open = g[0]!.open;
    const inward = { x: -open.x, y: -open.y };
    const along = { x: open.y, y: -open.x };
    const origin = g[0]!.h;
    const S = (p: Vec2) => (p.x - origin.x) * along.x + (p.y - origin.y) * along.y;
    const T = (p: Vec2) => (p.x - origin.x) * inward.x + (p.y - origin.y) * inward.y;
    const ss = g.flatMap((l) => [S(l.h), S(l.c)]);
    const lo = Math.min(...ss), hi = Math.max(...ss), span = hi - lo;
    if (span < pt(0.3) || span > pt(3.2)) continue;
    const swingPt = Math.max(...g.map((l) => l.r));
    const P = (s: number, t: number): Vec2 => ({ x: origin.x + s * along.x + t * inward.x, y: origin.y + s * along.y + t * inward.y });
    // a leaf closing in a wall is a door into a room or a closet, not a cupboard's
    const mid = P((lo + hi) / 2, 0);
    if ((input.walls ?? []).some((w) => (w.t ?? 0) > 0 && toSegment(mid, w.a, w.b) <= (w.t ?? 0) / 2 + pt(0.02))) continue;
    // the back: lines parallel to the front, 28 to 85 cm behind it, along most of it
    const cover = new Map<number, number>();
    const consider = (a: Vec2, b: Vec2) => {
      const L = dist(a, b);
      if (!(L > 0)) return;
      const dx = (b.x - a.x) / L, dy = (b.y - a.y) / L;
      if (Math.abs(dx * open.x + dy * open.y) > 0.05) return;
      const ta = T(a), tb = T(b);
      if (Math.abs(ta - tb) > pt(0.02)) return;
      const t = (ta + tb) / 2;
      if (t < pt(0.28) || t > pt(0.85)) return;
      const s0 = Math.max(lo, Math.min(S(a), S(b))), s1 = Math.min(hi, Math.max(S(a), S(b)));
      if (s1 <= s0) return;
      const key = Math.round(t / pt(0.02));
      cover.set(key, (cover.get(key) ?? 0) + (s1 - s0));
    };
    for (const s of straight) consider(s.a, s.b);
    for (const f of faces) consider(f.a, f.b);
    let depthKey: number | null = null;
    for (const [key, c] of cover) {
      const near = c + (cover.get(key - 1) ?? 0) + (cover.get(key + 1) ?? 0);
      if (near >= 0.6 * span && (depthKey === null || key < depthKey)) depthKey = key;
    }
    if (depthKey === null) continue;
    const depthPt = depthKey * pt(0.02);
    // a bowl or a hob drawn inside: a vanity or a cooker, not a cupboard
    let curved = 0;
    for (const s of segs) {
      if (s.len > pt(0.08)) continue;
      const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
      const sm = S(m), tm = T(m);
      if (sm < lo + pt(0.03) || sm > hi - pt(0.03) || tm < pt(0.06) || tm > depthPt - pt(0.03)) continue;
      const dx = (s.b.x - s.a.x) / s.len, dy = (s.b.y - s.a.y) / s.len;
      if (Math.abs(dx * along.x + dy * along.y) < 0.95 && Math.abs(dx * inward.x + dy * inward.y) < 0.95) curved += s.len;
    }
    if (curved > pt(0.25)) continue;
    const outline = [P(lo, 0), P(hi, 0), P(hi, depthPt), P(lo, depthPt)];
    out.push({
      outline,
      center: P((lo + hi) / 2, depthPt / 2),
      angle: Math.atan2(along.y, along.x),
      widthM: span * mPerPt,
      depthM: depthPt * mPerPt,
      inward, origin, along, lo, hi, depthPt, swingPt,
      doors: g.length,
    });
  }
  return out;
}

export interface CupboardPiece {
  kind: string;
  subtype?: string;
  outline: Vec2[];
  center: Vec2;
  label?: string;
}

export interface CupboardFix {
  index: number;
  cupboard: Cupboard;
  /** The part of the cupboard front under the piece. */
  outline: Vec2[];
  center: Vec2;
  widthM: number;
  depthM: number;
  angle: number;
}

/** What a cupboard may have been taken for (counters, beds, sofas and equipment keep their names). */
const MISTAKEN = new Set(['table', 'desk', 'seat', 'side-table', 'sanitary', 'storage', 'unknown']);
const NAMED_EQUIPMENT = /\b(fridge|refrig|freezer|chiller|oven|cooker|dish|washer|dryer|heater|boiler)\b/i;

/**
 * The pieces that are a cupboard: a piece lying along a cupboard's front and over its box
 * (it may take in the doors' swing in front, but not much more) is the part of the box
 * under it.
 */
export function cupboardFixes(pieces: readonly CupboardPiece[], cupboards: readonly Cupboard[], mPerPt: number): CupboardFix[] {
  const pt = (m: number) => m / mPerPt;
  const fixes: CupboardFix[] = [];
  pieces.forEach((p, index) => {
    if (!MISTAKEN.has(p.kind) || (p.label && NAMED_EQUIPMENT.test(p.label))) return;
    let best: CupboardFix | null = null;
    for (const c of cupboards) {
      const S = (q: Vec2) => (q.x - c.origin.x) * c.along.x + (q.y - c.origin.y) * c.along.y;
      const T = (q: Vec2) => (q.x - c.origin.x) * c.inward.x + (q.y - c.origin.y) * c.inward.y;
      const s = p.outline.map(S), t = p.outline.map(T);
      const s0 = Math.min(...s), s1 = Math.max(...s), t0 = Math.min(...t), t1 = Math.max(...t);
      // over the box's middle, front to back
      if (t0 > c.depthPt * 0.35 || t1 < c.depthPt * 0.65) continue;
      // no deeper than the box and its swing, no wider than the front (a little either side):
      // a piece reaching on behind the box is something else with a cupboard drawn in it
      if (t0 < -(c.swingPt + pt(0.25)) || t1 > c.depthPt + pt(0.12)) continue;
      const u0 = Math.max(s0, c.lo), u1 = Math.min(s1, c.hi);
      if (u1 - u0 < 0.6 * (s1 - s0) || u1 - u0 < pt(0.3)) continue;
      const P = (a: number, b: number): Vec2 => ({ x: c.origin.x + a * c.along.x + b * c.inward.x, y: c.origin.y + a * c.along.y + b * c.inward.y });
      // the part of the front under it, snapped to the front's ends when it nearly reaches them
      const a0 = u0 - c.lo <= pt(0.15) ? c.lo : u0, a1 = c.hi - u1 <= pt(0.15) ? c.hi : u1;
      // (width and depth are the long and short sides; the angle is the long side's)
      const front = (a1 - a0) * mPerPt, wide = front >= c.depthM;
      const fix: CupboardFix = {
        index, cupboard: c,
        outline: [P(a0, 0), P(a1, 0), P(a1, c.depthPt), P(a0, c.depthPt)],
        center: P((a0 + a1) / 2, c.depthPt / 2),
        widthM: wide ? front : c.depthM,
        depthM: wide ? c.depthM : front,
        angle: wide ? c.angle : Math.atan2(c.inward.y, c.inward.x),
      };
      if (!best || fix.widthM * fix.depthM > best.widthM * best.depthM) best = fix;
    }
    if (best) fixes.push(best);
  });
  return fixes;
}

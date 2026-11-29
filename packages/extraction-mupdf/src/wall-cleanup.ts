/**
 * Walls the wall reader made from things that are not walls, dropped before the plan is
 * built in 3D: where a drawing marks its walls in section (hatched or filled), a short run
 * of two bare lines is a counter, a hob, a fridge or a breakfast bar; anywhere, a tight box
 * drawn round a label is a room or door tag.
 *
 * Kept on purpose: a bare stretch in the line of a marked wall (glazing), a bare layer along
 * a marked wall (cladding, a lining), and a bare wall joined to marked walls at both ends (a
 * partition of another make).
 */
import type { MuVector, Vec2 } from './vector-device';

export interface CleanupWall { a: Vec2; b: Vec2; t?: number }
export interface CleanupText { text: string; x: number; y: number; w: number; h: number }
export type CleanupReason = 'unmarked' | 'tag';

const dist = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y);
const segDist = (p: Vec2, a: Vec2, b: Vec2) => {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  const u = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2)) : 0;
  return Math.hypot(p.x - a.x - u * dx, p.y - a.y - u * dy);
};

/** Section marks inside each wall's band: hatch strokes crossing it, small solid fills. */
function sectionMarks(walls: readonly CleanupWall[], vectors: readonly MuVector[], mPerPt: number): { hatch: number[]; poche: boolean[] } {
  const pt = (m: number) => m / mPerPt;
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
  // larger solid fills, not white (a wall's grey poché; a white fill only masks what is behind
  // a label): a wall whose line runs inside one is marked
  const big: { v: MuVector; rings: Vec2[][] }[] = [];
  const bigGrid = new Map<string, number[]>();
  for (const v of vectors) {
    if (v.sourceRootId || v.operation !== 'fill-path') continue;
    const b = v.bounds;
    if (Math.max(b[2] - b[0], b[3] - b[1]) <= pt(0.3) || Math.max(b[2] - b[0], b[3] - b[1]) > pt(60)) continue;
    const col = v.color ?? [0];
    const shade = col.length >= 3 ? (col[0] + col[1] + col[2]) / 3 : col[0] ?? 0;
    if (shade >= 0.95) continue;
    const rings = (v.subpaths?.length ? v.subpaths : [v.points]).filter((r) => r && r.length >= 3);
    if (!rings.length) continue;
    const k = big.push({ v, rings }) - 1;
    for (let gx = Math.floor(b[0] / cell); gx <= Math.floor(b[2] / cell); gx++) for (let gy = Math.floor(b[1] / cell); gy <= Math.floor(b[3] / cell); gy++) {
      const key = `${gx},${gy}`;
      (bigGrid.get(key) ?? bigGrid.set(key, []).get(key)!).push(k);
    }
  }
  const inFill = (k: number, p: Vec2) => {
    const { v, rings } = big[k];
    const b = v.bounds;
    if (p.x < b[0] || p.x > b[2] || p.y < b[1] || p.y > b[3]) return false;
    // winding number (non-zero) or crossings (even-odd) over the fill's rings
    let wind = 0, cross = 0;
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[j], c = r[i];
      if ((a.y > p.y) !== (c.y > p.y)) {
        const x = a.x + ((p.y - a.y) * (c.x - a.x)) / (c.y - a.y);
        if (x > p.x) { cross++; wind += c.y > a.y ? 1 : -1; }
      }
    }
    return v.evenOdd ? cross % 2 === 1 : wind !== 0;
  };
  const fillsAt = (p: Vec2) => (bigGrid.get(`${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`) ?? []).filter((k) => inFill(k, p));
  const poche = walls.map((w) => {
    const L = dist(w.a, w.b);
    if (!big.length || !(L > 0) || !(w.t && w.t > 0)) return false;
    const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L, half = w.t / 2;
    // inside a fill that ends at the wall's faces (its poché), not one spread under the whole
    // plan (a slab or a floor tint behind everything)
    const side = half + Math.max(pt(0.05), half * 0.5);
    const at = (f: number, s: number) => ({ x: w.a.x + (w.b.x - w.a.x) * f - uy * s, y: w.a.y + (w.b.y - w.a.y) * f + ux * s });
    const inPoche = (f: number) => fillsAt(at(f, 0)).some((k) => !inFill(k, at(f, side)) || !inFill(k, at(f, -side)));
    return [0.25, 0.5, 0.75].filter(inPoche).length >= 2;
  });
  const hatch = walls.map((w) => {
    const L = dist(w.a, w.b);
    if (!(L > 0) || !(w.t && w.t > 0)) return 0;
    const ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L, half = w.t / 2;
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
  });
  return { hatch, poche };
}

/**
 * Indexes of the walls to drop, with why. `texts` are the page's words (for tags); pass none
 * to skip that rule.
 */
export function wallsNotWalls(walls: readonly CleanupWall[], vectors: readonly MuVector[], mPerPt: number, texts: readonly CleanupText[] = []): Map<number, CleanupReason> {
  const out = new Map<number, CleanupReason>();
  if (!(mPerPt > 0) || walls.length < 6) return out;
  const pt = (m: number) => m / mPerPt;
  const len = walls.map((w) => dist(w.a, w.b));
  const sm = sectionMarks(walls, vectors, mPerPt);
  // a wall is marked by hatch (or small fills) across it, or by the poché it runs in
  const marks = walls.map((_, i) => sm.hatch[i] + (sm.poche[i] ? 3 : 0));
  const thick = (i: number) => (walls[i].t ?? 0) * mPerPt >= 0.12 && len[i] * mPerPt >= 0.2;

  // Does the drawing hatch its walls? Judged on its long walls (a plan full of furniture taken
  // for walls is still a hatched plan when its long walls are hatched). Poché alone does not
  // count: drawings that show existing walls in poché draw their new walls in outline.
  let all = 0, withMarks = 0;
  walls.forEach((w, i) => { if (thick(i) && len[i] * mPerPt >= 3) { all += len[i]; if (sm.hatch[i] > 0) withMarks += len[i]; } });
  const hatched = all >= pt(30) && withMarks >= all * 0.8;
  const marked = (i: number) => hatched && marks[i] > 0;

  const dir = (i: number) => ({ x: (walls[i].b.x - walls[i].a.x) / (len[i] || 1), y: (walls[i].b.y - walls[i].a.y) / (len[i] || 1) });
  const markedIdx = walls.map((_, i) => i).filter((i) => marks[i] > 0 && thick(i) && len[i] * mPerPt >= 0.6);
  // in the line of a marked wall, within 1.5 m of it (glazing between two piers)
  const continuesWall = (i: number) => {
    const w = walls[i], u = dir(i);
    return markedIdx.some((j) => {
      if (j === i) return false;
      const o = walls[j], v = dir(j);
      if (Math.abs(u.x * v.y - u.y * v.x) > 0.05) return false;
      if (Math.abs((o.a.x - w.a.x) * -u.y + (o.a.y - w.a.y) * u.x) > Math.max(w.t ?? 0, o.t ?? 0) / 2) return false;
      const along = [o.a, o.b].map((q) => (q.x - w.a.x) * u.x + (q.y - w.a.y) * u.y);
      const gap = Math.max(Math.min(...along) - len[i], -Math.max(...along), 0);
      return gap * mPerPt <= 1.5;
    });
  };
  // both ends on marked walls: a partition of another make, or a layer along one (cladding, a lining)
  const joinedBothEnds = (i: number) => {
    const w = walls[i];
    const on = (p: Vec2) => markedIdx.some((j) => j !== i && segDist(p, walls[j].a, walls[j].b) <= ((w.t ?? 0) + (walls[j].t ?? 0)) / 2 + pt(0.1));
    return on(w.a) && on(w.b);
  };

  // bare walls joined end to end into runs of one thickness, 3 m or more in all: partitions
  // of another make (new work drawn in outline beside existing walls in poché), not furniture
  const bare = walls.map((_, i) => i).filter((i) => hatched && thick(i) && marks[i] === 0);
  const run = new Map<number, number>();
  {
    const parent = new Map<number, number>(bare.map((i) => [i, i]));
    const find = (i: number): number => { let r = i; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(i, r); return r; };
    for (let x = 0; x < bare.length; x++) for (let y = x + 1; y < bare.length; y++) {
      const i = bare[x], j = bare[y], ti = walls[i].t ?? 0, tj = walls[j].t ?? 0;
      if (Math.min(ti, tj) < 0.7 * Math.max(ti, tj)) continue;
      const tol = (ti + tj) / 2 + pt(0.1);
      const touch = [walls[i].a, walls[i].b].some((p) => segDist(p, walls[j].a, walls[j].b) <= tol) || [walls[j].a, walls[j].b].some((p) => segDist(p, walls[i].a, walls[i].b) <= tol);
      if (touch) parent.set(find(i), find(j));
    }
    const total = new Map<number, number>();
    for (const i of bare) total.set(find(i), (total.get(find(i)) ?? 0) + len[i]);
    for (const i of bare) run.set(i, total.get(find(i)) ?? 0);
  }

  walls.forEach((w, i) => {
    if (!hatched || !thick(i) || marks[i] > 0 || len[i] * mPerPt > 4) return;
    if (continuesWall(i) || joinedBothEnds(i)) return;
    if ((run.get(i) ?? 0) * mPerPt >= 3) return;
    out.set(i, 'unmarked');
  });

  // a tight box round a label (a room or door tag), never a marked wall
  for (let i = 0; i < walls.length; i++) {
    if (out.has(i) || marked(i) || len[i] * mPerPt > 2.5 || !(walls[i].t && walls[i].t! > 0)) continue;
    const w = walls[i], u = dir(i), t = w.t!;
    const tag = texts.some((tx) => {
      if (!/[a-z0-9]/i.test(tx.text)) return false;
      const c = { x: tx.x + tx.w / 2, y: tx.y + tx.h / 2 };
      const along = (c.x - w.a.x) * u.x + (c.y - w.a.y) * u.y, off = Math.abs((c.x - w.a.x) * -u.y + (c.y - w.a.y) * u.x);
      if (along < 0 || along > len[i] || off > t / 2) return false;
      const extAlong = Math.abs(tx.w * u.x) + Math.abs(tx.h * u.y), extAcross = Math.abs(tx.w * u.y) + Math.abs(tx.h * u.x);
      return extAlong >= 0.6 * len[i] && extAcross >= 0.45 * t && extAcross <= 1.1 * t;
    });
    if (tag) out.set(i, 'tag');
  }
  return out;
}

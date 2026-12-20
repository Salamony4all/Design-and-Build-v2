// All coordinates are level-local metres. Junctions exist in the analytical graph only.
type XY = [number, number];
type Nodes = Record<string, any>;
type Run = { id: string; a: XY; b: XY; thickness: number; arc: boolean; cuts: number[] };
export type RoomFace = {
  id: string;
  levelId: string;
  polygon: XY[];
  holes: XY[][];
  inferred: boolean;
  area: number;
  walls: string[];
};
export type Junction = {
  key: string;
  walls: string[];
  point: XY;
  gap: number;
  choice: 'open' | 'boundary' | 'review';
};
export type RoomLevel = { id: string; runs: Run[]; ends: XY[]; junctions: Junction[]; rooms: RoomFace[] };
const delta = (a: XY, b: XY): XY => [b[0] - a[0], b[1] - a[1]];
const cross = (a: XY, b: XY) => a[0] * b[1] - a[1] * b[0];
const at = (p: XY, d: XY, t: number): XY => [p[0] + d[0] * t, p[1] + d[1] * t];
const key = (p: XY) => p.map((v) => Math.round(v * 1000)).join(',');
const valid = (p: unknown): p is XY => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
function segments(id: string, w: Nodes): Run[] {
  const { start: a, end: b } = w;
  if (!valid(a) || !valid(b)) return [];
  const [x, y] = delta(a, b),
    L = Math.hypot(x, y);
  if (L < 0.001) return [];
  const thickness = w.thickness > 0 ? w.thickness : 0.1;
  const sag = Math.min(L / 2, Math.abs(w.curveOffset || 0));
  if (!(sag >= 0.015)) return [{ id, a, b, thickness, arc: false, cuts: [0, 1] }];
  // Same signed sagitta as the viewer. Aim for 2 mm chord error, bound work for anomalous inputs.
  const radius = (L * L) / (8 * sag) + sag / 2,
    theta = 4 * Math.atan2(2 * sag, L);
  const count = Math.min(512, Math.max(4, Math.ceil(theta / (2 * Math.acos(1 - 0.002 / radius)))));
  const normal: XY = [(-y / L) * Math.sign(w.curveOffset), (x / L) * Math.sign(w.curveOffset)];
  const middle = at(a, [x, y], 0.5);
  const points = Array.from({ length: count + 1 }, (_, i) => {
    const angle = (i / count - 0.5) * theta;
    return i === 0
      ? a
      : i === count
        ? b
        : at(
            at(middle, [x / L, y / L], radius * Math.sin(angle)),
            normal,
            radius * (1 - Math.cos(angle)) - sag,
          );
  });
  return points.slice(1).map((p, i) => ({ id, a: points[i], b: p, thickness, arc: true, cuts: [0, 1] }));
}

function analyzeLevel(id: string, runs: Run[], nodes: Nodes, apertures: Map<string, Nodes[]>): RoomLevel {
  const junctions: Junction[] = [];
  const byTip = new Map<string, Set<string>>();
  const proposed: { join: Junction; a: Run; b: Run; t: number; u: number; tips: string[] }[] = [];
  function intersect(a: Run, b: Run) {
    if (a.id === b.id) return;
    const d = delta(a.a, a.b),
      e = delta(b.a, b.b),
      offset = delta(a.a, b.a),
      det = cross(d, e);
    const l = Math.hypot(...d),
      m = Math.hypot(...e),
      sin = Math.abs(det) / (l * m);
    if (sin < 1e-9) {
      if (Math.abs(cross(offset, d)) / l > 0.0001) return;
      // Node coincident runs at both overlap limits before deduplicating edges.
      for (const [r, s] of [
        [a, b],
        [b, a],
      ]) {
        const [x, y] = delta(r.a, r.b);
        for (const p of [s.a, s.b]) {
          const [dx, dy] = delta(r.a, p),
            t = (dx * x + dy * y) / (x * x + y * y);
          if (t > 0 && t < 1) r.cuts.push(t);
        }
      }
      return;
    }
    const t = cross(offset, e) / det,
      u = cross(offset, d) / det;
    const g = Math.max(0, -t, t - 1) * l,
      h = Math.max(0, -u, u - 1) * m;
    if (Math.max(g, h) < 0.00001) {
      a.cuts.push(t);
      b.cuts.push(u);
      return;
    }
    if (
      sin < 0.5 ||
      a.arc ||
      b.arc ||
      g > Math.min(0.2, b.thickness / (2 * sin) + 0.00001) ||
      h > Math.min(0.2, a.thickness / (2 * sin) + 0.00001)
    )
      return;
    const guarded = (r: Run, pos: number) =>
      (apertures.get(r.id) ?? []).some(
        (o) =>
          !Number.isFinite(o.position?.[0]) ||
          !(o.width > 0) ||
          Math.abs(o.position[0] - pos) <= o.width / 2 + 0.03,
      );
    if (guarded(a, Math.min(l, Math.max(0, t * l))) || guarded(b, Math.min(m, Math.max(0, u * m)))) return;
    const p = at(a.a, d, t);
    const tips = [
      ...(g > 0.00001 ? [a.id + (t < 0 ? ':a' : ':b')] : []),
      ...(h > 0.00001 ? [b.id + (u < 0 ? ':a' : ':b')] : []),
    ];
    for (const tip of tips) {
      if (!byTip.has(tip)) byTip.set(tip, new Set());
      byTip.get(tip)!.add(key(p));
    }
    const walls = [a.id, b.id].sort();
    const k = JSON.stringify([
      walls,
      key(p),
      ...[a, b].sort((r, s) => r.id.localeCompare(s.id)).map((r) => [key(r.a), key(r.b), r.thickness]),
    ]);
    const choice = nodes[walls[0]].metadata?.roomJunctions?.[k];
    const join: Junction = {
      key: k,
      point: p,
      walls,
      gap: Math.max(g, h),
      choice: choice === 'boundary' || choice === 'open' ? choice : 'review',
    };
    proposed.push({ join, a, b, t, u, tips });
  }
  // Sweep along the X axis with the maximum plausible junction allowance.
  const sorted = runs
    .map((r) => ({
      r,
      left: Math.min(r.a[0], r.b[0]),
      right: Math.max(r.a[0], r.b[0]),
      low: Math.min(r.a[1], r.b[1]),
      high: Math.max(r.a[1], r.b[1]),
    }))
    .sort((a, b) => a.left - b.left);
  let active: typeof sorted = [];
  for (const s of sorted) {
    active = active.filter((v) => v.right + 0.4 >= s.left);
    for (const v of active) if (v.low <= s.high + 0.4 && s.low <= v.high + 0.4) intersect(v.r, s.r);
    active.push(s);
  }
  const uncertain = new Map<Run, Set<number>>();
  for (const { join, a, b, t, u, tips } of proposed) {
    if (tips.some((tip) => byTip.get(tip)!.size > 1)) continue;
    junctions.push(join);
    if (join.choice === 'open') continue;
    if (join.choice === 'review') {
      for (const [run, cut] of [
        [a, t],
        [b, u],
      ] as const) {
        if (cut >= 0 && cut <= 1) continue;
        if (!uncertain.has(run)) uncertain.set(run, new Set());
        uncertain.get(run)!.add(cut);
      }
    }
    a.cuts.push(t);
    b.cuts.push(u);
  }
  type Vertex = { p: XY; edges: Edge[] };
  type Edge = {
    from: Vertex;
    to: Vertex;
    wall: string;
    angle: number;
    visited: boolean;
    twin?: Edge;
    inferred?: boolean;
  };
  const vertices = new Map<string, Vertex>();
  function vertex(p: XY) {
    const k = key(p);
    if (!vertices.has(k)) vertices.set(k, { p, edges: [] });
    return vertices.get(k)!;
  }
  function link(from: Vertex, to: Vertex, wall: string) {
    const [x, y] = delta(from.p, to.p);
    const edge: Edge = { from, to, wall, angle: Math.atan2(y, x), visited: false };
    from.edges.push(edge);
    return edge;
  }
  for (const r of runs) {
    const d = delta(r.a, r.b);
    let prev: Vertex | undefined;
    let last = 0;
    for (const t of r.cuts.sort((a, b) => a - b)) {
      const v = vertex(at(r.a, d, t));
      if (prev && prev !== v && !prev.edges.some((e) => e.to === v)) {
        const e = link(prev, v, r.id),
          f = link(v, prev, r.id);
        e.inferred = f.inferred = uncertain.get(r)?.has(t < 0 || last < 0 ? last : t);
        e.twin = f;
        f.twin = e;
      }
      prev = v;
      last = t;
    }
  }
  // Remove dangling chains before walking the bounded faces counterclockwise.
  const queue = [...vertices.values()].filter((v) => v.edges.length === 1);
  const ends = queue.map((v) => v.p);
  for (const v of queue) {
    const e = v.edges.pop();
    if (!e) continue;
    e.to.edges = e.to.edges.filter((f) => f !== e.twin);
    if (e.to.edges.length === 1) queue.push(e.to);
  }
  for (const v of vertices.values()) v.edges.sort((a, b) => a.angle - b.angle);
  const rooms: RoomFace[] = [];
  for (const v of vertices.values())
    for (const first of v.edges) {
      if (first.visited) continue;
      const polygon: XY[] = [],
        walls = new Set<string>();
      let e = first,
        area = 0,
        inferred = false;
      while (!e.visited) {
        e.visited = true;
        polygon.push(e.from.p);
        walls.add(e.wall);
        if (e.inferred) inferred = true;
        area += cross(e.from.p, e.to.p) / 2;
        const next = e.to.edges;
        e = next[(next.indexOf(e.twin!) + next.length - 1) % next.length];
      }
      if (e !== first || area < 0.5 || new Set(polygon.map(key)).size !== polygon.length) continue;
      rooms.push({
        id: id + '-' + (rooms.length + 1),
        levelId: id,
        polygon,
        holes: [],
        area,
        walls: [...walls],
        inferred,
      });
    }
  // Disconnected inner rings (e.g. a shaft) bound their own face. Exclude
  // the entire ring from its smallest containing face exactly once.
  const contains = (ring: XY[], [x, y]: XY) => {
    let odd = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = ring[i],
        [c, d] = ring[j];
      if (b > y !== d > y && x < a + ((c - a) * (y - b)) / (d - b)) odd = !odd;
    }
    return odd;
  };
  const ordered = [...rooms].sort((a, b) => a.area - b.area);
  const nested = ordered.map((inner, i) => ({
    inner,
    area: inner.area,
    outer: ordered.find(
      (other, j) =>
        j > i && other.area > inner.area && inner.polygon.every((p) => contains(other.polygon, p)),
    ),
  }));
  for (const { inner, outer, area } of nested) {
    if (!outer) continue;
    outer.holes.push(inner.polygon);
    outer.area -= area;
    outer.inferred ||= inner.inferred;
  }
  return { id, runs, ends, junctions, rooms };
}

let cache: { signature: string; result: { levels: RoomLevel[]; rooms: RoomFace[] } } | undefined;
export function analyzeRooms(nodes: Nodes) {
  const source = Object.entries(nodes).filter(
    ([, n]) => n?.type === 'wall' || n?.type === 'door' || n?.type === 'window',
  );
  const signature = JSON.stringify(
    source.map(([id, n]) => [
      id,
      n.type,
      n.parentId,
      n.wallId,
      n.metadata?.runtimeWallId,
      n.start,
      n.end,
      n.curveOffset,
      n.thickness,
      n.position,
      n.width,
      n.metadata?.roomJunctions,
      n.children,
    ]),
  );
  if (cache?.signature === signature) return cache.result;
  const runs = new Map<string, Run[]>(),
    openings = new Map<string, Nodes[]>();
  function protect(host: string, n: Nodes) {
    if (!host) return;
    if (!openings.has(host)) openings.set(host, []);
    openings.get(host)!.push(n);
  }
  for (const [id, n] of source) {
    if (n.type !== 'wall') {
      protect(n.wallId ?? n.metadata?.runtimeWallId ?? n.parentId, n);
      continue;
    }
    for (const child of n.children ?? [])
      if (['door', 'window'].includes(nodes[child]?.type)) protect(id, nodes[child]);
    const level = n.parentId ?? 'level';
    if (!runs.has(level)) runs.set(level, []);
    runs.get(level)!.push(...segments(id, n));
  }
  const levels = Array.from(runs, ([id, rows]) => analyzeLevel(id, rows, nodes, openings)).filter(
    (level) => level.runs.length,
  );
  const result = { levels, rooms: levels.flatMap((l) => l.rooms) };
  cache = { signature, result };
  return result;
}

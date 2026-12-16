import type { MuVector, Vec2 } from './vector-device';

/** Two closed panels can share part of a long edge. Walk their exterior, omitting
 * the shared seam and the redundant corner on the straight outside edge. */
export function* pairedCornerPanels(vectors: readonly MuVector[], mPerPt: number) {
  if (!(mPerPt > 0)) return;
  type Side = { id: string; layer?: string; a: Vec2; b: Vec2; c: Vec2; d: Vec2; length: number };
  const starts = new Map<string, Side[]>();
  const main: Side[] = [];
  const distance = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y) * mPerPt;
  const cell = (x: number) => Math.floor(x * mPerPt / 0.015);
  for (const v of vectors) {
    if (v.sourceRootId || v.operation !== 'stroke-path' || v.dashes?.length || v.subpaths?.length !== 1) continue;
    const p = v.subpaths[0];
    if (p.length === 5 ? distance(p[0], p[4]) > 0.012 : p.length !== 4 || v.commands.at(-1)?.op !== 'Z') continue;
    if (v.commands.some(cmd => cmd.op === 'C')) continue;
    const w = distance(p[0], p[1]), h = distance(p[1], p[2]);
    if (Math.min(w, h) < 0.34 || Math.min(w, h) > 0.95 || Math.max(w, h) > 3.2) continue;
    // Opposite corners bisect one another and both diagonals have the same length.
    if (Math.hypot(p[0].x + p[2].x - p[1].x - p[3].x, p[0].y + p[2].y - p[1].y - p[3].y) * mPerPt > 0.015 ||
        Math.abs(distance(p[0], p[2]) - distance(p[1], p[3])) > 0.015) continue;
    for (let i = 0; i < 4; i++) for (const step of [1, -1]) {
      const a = p[i], b = p[(i + step + 4) % 4], c = p[(i + 2) % 4], d = p[(i - step + 4) % 4];
      const length = distance(a, b);
      const side = { id: v.id, layer: v.layer, a, b, c, d, length };
      if (length >= 1.25) main.push(side);
      if (length > 0.95) continue;
      const key = cell(a.x) + ',' + cell(a.y);
      const list = starts.get(key) ?? [];
      list.push(side);
      starts.set(key, list);
    }
  }
  for (const panel of main) {
    const { a, b, c, d, layer } = panel;
    const x = cell(a.x), y = cell(a.y);
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
      for (const wing of starts.get(i + ',' + j) ?? []) {
        if (panel.id === wing.id || layer !== wing.layer || distance(a, wing.a) > 0.015) continue;
        const f = wing.length / panel.length;
        const seamEnd = { x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y) };
        if (distance(seamEnd, wing.b) > 0.015) continue;
        // The panels must extend in opposite directions from the seam.
        if ((d.x - a.x) * (wing.d.x - wing.a.x) + (d.y - a.y) * (wing.d.y - wing.a.y) >= 0) continue;
        const points = [b, c, d, wing.d, wing.c, wing.b];
        if (readCornerTop(points, mPerPt)) yield { points, vectorIds: [panel.id, wing.id], layer };
      }
    }
  }
}

/** Remove desk panels and their on-surface details only from wall face pairing.
 * Keep coincident ink from architectural layers and all original furniture vectors. */
export function withoutDeskLinework(vectors: MuVector[], mPerPt: number): MuVector[] {
  const candidates = vectors.filter(v => !v.sourceRootId && /^(?:a[-_ ])?(?:tables?|desks?)$/i.test(v.layer?.trim() ?? ''));
  const panels = new Set<string>();
  for (const pair of pairedCornerPanels(candidates, mPerPt)) {
    for (const id of pair.vectorIds) panels.add(id);
  }
  if (!panels.size) return vectors;
  const tops = candidates.filter(v => panels.has(v.id));
  for (const v of candidates) {
    if (panels.has(v.id) || v.operation !== 'stroke-path') continue;
    const [x, y, r, b] = v.bounds;
    if (Math.hypot(r - x, b - y) * mPerPt > 1) continue;
    if (tops.some(t => {
      if (t.layer !== v.layer || x < t.bounds[0] || r > t.bounds[2] || y < t.bounds[1] || b > t.bounds[3]) return false;
      const [a, u, , w] = t.subpaths[0];
      return [u, w].every(end => {
        const dx = end.x - a.x, dy = end.y - a.y;
        return v.points.every(p => {
          const s = (p.x - a.x) * dx + (p.y - a.y) * dy;
          return s >= 0 && s <= dx * dx + dy * dy;
        });
      });
    })) panels.add(v.id);
  }
  return vectors.filter(v => !panels.has(v.sourceRootId ?? v.id));
}

/** A two-wing worktop with a single right-angle return. All points stay in PDF coordinates. */
export function readCornerTop(points: readonly Vec2[], mPerPt: number) {
  if (points.length < 6 || points.length > 48 || !(mPerPt > 0)) return null;
  const gap = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y) * mPerPt;
  const outline = points.filter((p, i) => gap(p, points[(i + points.length - 1) % points.length]) > 0.012);
  const corners = [...outline];
  for (let i = corners.length - 1; i >= 0 && corners.length > 6; i--) {
    const a = corners[(i + corners.length - 1) % corners.length],
      b = corners[i],
      c = corners[(i + 1) % corners.length];
    if (gap(a, b) + gap(b, c) - gap(a, c) < 0.004) corners.splice(i, 1);
  }
  // CAD often draws a short diagonal at the inner corner. Extend the adjacent
  // edges for recognition only and keep that diagonal in the 3D worktop.
  if (corners.length === 7) {
    const i = corners.findIndex((p, j) => gap(p, corners[(j + 1) % 7]) <= 0.08);
    if (i >= 0) {
      const [a, b, c, d] = [6, 0, 1, 2].map((offset) => corners[(i + offset) % 7]);
      const u = { x: b.x - a.x, y: b.y - a.y },
        v = { x: d.x - c.x, y: d.y - c.y };
      const det = u.x * v.y - u.y * v.x;
      if (Math.abs(det) < ((gap(a, b) * gap(c, d)) / mPerPt ** 2) * 0.8) return null;
      const t = ((c.x - a.x) * v.y - (c.y - a.y) * v.x) / det;
      const vertex = { x: a.x + t * u.x, y: a.y + t * u.y };
      if (gap(vertex, b) > 0.08 || gap(vertex, c) > 0.08) return null;
      corners[i] = vertex;
      corners.splice((i + 1) % 7, 1);
    }
  }
  if (corners.length !== 6) return null;
  const edges = corners.map((a, i) => {
    const b = corners[(i + 1) % 6];
    return { x: b.x - a.x, y: b.y - a.y, length: gap(a, b) };
  });
  if (edges.some((e) => e.length < 0.28)) return null;
  const major = edges.reduce((a, b) => (a.length >= b.length ? a : b));
  let turns = 0;
  for (let i = 0; i < edges.length; i++) {
    const a = edges[i],
      b = edges[(i + 1) % edges.length];
    const dot = ((a.x * b.x + a.y * b.y) * mPerPt ** 2) / (a.length * b.length);
    if (Math.abs(dot) > 0.09) return null;
    turns += Math.sign(a.x * b.y - a.y * b.x);
  }
  if (Math.abs(turns) !== 4) return null;
  const angle = Math.atan2(major.y, major.x);
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const toLocal = (p: Vec2) => ({ x: p.x * c + p.y * s, y: -p.x * s + p.y * c });
  const local = corners.map(toLocal);
  const xs = local.map((p) => p.x),
    ys = local.map((p) => p.y);
  const left = Math.min(...xs),
    right = Math.max(...xs),
    top = Math.min(...ys),
    bottom = Math.max(...ys);
  const w = (right - left) * mPerPt,
    d = (bottom - top) * mPerPt;
  if (Math.min(w, d) < 0.95 || Math.max(w, d) < 1.25 || Math.max(w, d) > 3.2) return null;
  const corner = local.find((p) => Math.min(p.x - left, right - p.x, p.y - top, bottom - p.y) * mPerPt > 0.28);
  if (!corner) return null;
  const areaM2 =
    (Math.abs(
      outline.reduce((sum, p, i) => {
        const q = outline[(i + 1) % outline.length];
        return sum + p.x * q.y - q.x * p.y;
      }, 0),
    ) *
      mPerPt ** 2) /
    2;
  if (areaM2 / (w * d) < 0.37 || areaM2 / (w * d) > 0.83) return null;
  // The missing corner determines the side of each wing and the chair position.
  const missing = [
    [left, top],
    [left, bottom],
    [right, top],
    [right, bottom],
  ].find(([x, y]) => !local.some((p) => Math.hypot(p.x - x, p.y - y) * mPerPt < 0.06));
  if (!missing) return null;
  const [mx, my] = missing;
  const thicknessX = w - Math.abs(mx - corner.x) * mPerPt;
  const thicknessY = d - Math.abs(my - corner.y) * mPerPt;
  if (Math.min(thicknessX, thicknessY) < 0.34 || Math.max(thicknessX, thicknessY) > 0.95) return null;
  const hasChairInReturn = (p: Vec2) => {
    const q = toLocal(p),
      slack = 0.27 / mPerPt;
    return (
      (q.x - corner.x) * (mx - corner.x) > 0 &&
      (q.y - corner.y) * (my - corner.y) > 0 &&
      Math.abs(q.x - corner.x) <= Math.abs(mx - corner.x) + slack &&
      Math.abs(q.y - corner.y) <= Math.abs(my - corner.y) + slack
    );
  };
  return { outline, angle, widthM: w, depthM: d, areaM2, hasChairInReturn };
}

/** Reassemble a worktop exported as independent line entities on one CAD layer. */
export function* closedCornerLinework(vectors: readonly MuVector[], mPerPt: number) {
  type Edge = { id: string; a: Vec2; b: Vec2; from: string; to: string; layer?: string };
  const nodes = new Map<string, Edge[]>();
  const edges = new Map<string, Edge>();
  const key = (p: Vec2, layer?: string) =>
    `${layer ?? ''}:${Math.round((p.x * mPerPt) / 0.01)}:${Math.round((p.y * mPerPt) / 0.01)}`;
  for (const v of vectors) {
    if (
      v.sourceRootId ||
      v.operation !== 'stroke-path' ||
      v.dashes?.length ||
      v.subpaths?.length !== 1 ||
      v.subpaths[0].length !== 2 ||
      v.commands.some((c) => c.op === 'C')
    )
      continue;
    const [a, b] = v.subpaths[0];
    const length = Math.hypot(a.x - b.x, a.y - b.y) * mPerPt;
    if (length < 0.018 || length > 3.2) continue;
    const from = key(a, v.layer),
      to = key(b, v.layer);
    const pair = from < to ? from + '|' + to : to + '|' + from;
    if (edges.has(pair)) continue;
    const edge = { id: v.id, a, b, from, to, layer: v.layer };
    edges.set(pair, edge);
    for (const end of [from, to]) {
      const list = nodes.get(end) ?? [];
      list.push(edge);
      nodes.set(end, list);
    }
  }
  const visited = new Set<Edge>();
  for (const seed of edges.values()) {
    if (visited.has(seed)) continue;
    const points: Vec2[] = [];
    const vectorIds: string[] = [];
    let end = seed.from;
    let edge: Edge | undefined = seed;
    while (edge && !visited.has(edge) && nodes.get(end)?.length === 2 && points.length < 7) {
      visited.add(edge);
      const forward: boolean = end === edge.from;
      points.push(forward ? edge.a : edge.b);
      vectorIds.push(edge.id);
      end = forward ? edge.to : edge.from;
      if (end === seed.from) {
        if (points.length >= 6) yield { points, vectorIds, layer: seed.layer };
        break;
      }
      const incoming: Edge = edge;
      edge = nodes.get(end)?.find((candidate) => candidate !== incoming);
    }
  }
}

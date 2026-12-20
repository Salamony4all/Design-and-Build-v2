import type { Placement } from './placement-audit';

type Point = Placement['footprint'][number];
export type RoomFace = {
  levelId: string;
  polygon: [number, number][];
  holes?: [number, number][][];
  inferred?: boolean;
};
export type GeometryNode = {
  type?: string;
  parentId?: string;
  start?: number[];
  end?: number[];
  position?: number[];
  width?: number;
  depth?: number;
  height?: number;
  thickness?: number;
  rotation?: number | number[];
  curveOffset?: number;
  doorType?: string;
  hingesSide?: string;
  swingDirection?: string;
  wallId?: string;
};
type Solid = { id: string; level: string; low: number; high: number; polygon: Point[]; label: string };
const tolerance = 0.015;
const point = (x: number, y: number) => ({ x, y });
const local = (x: number, y: number, c: number, s: number) => (u: number, v: number) =>
  point(x + c * u - s * v, y + s * u + c * v);
const box = (at: ReturnType<typeof local>, w: number, d: number) => [
  at(0, -d / 2),
  at(w, -d / 2),
  at(w, d / 2),
  at(0, d / 2),
];

function interval(poly: Point[], x: number, y: number) {
  let min = Infinity,
    max = -Infinity;
  for (const p of poly) {
    const t = p.x * x + p.y * y;
    min = Math.min(min, t);
    max = Math.max(max, t);
  }
  return { min, max };
}

// Separating axes for convex projections. Ignore flush contacts and small fitting errors.
function overlaps(a: Point[], b: Point[]) {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i],
        q = poly[(i + 1) % poly.length];
      const x = p.y - q.y,
        y = q.x - p.x;
      const len = Math.hypot(x, y);
      if (!len) continue;
      const u = interval(a, x, y),
        v = interval(b, x, y);
      if (u.max <= v.min + tolerance * len || v.max <= u.min + tolerance * len) return false;
    }
  }
  return true;
}

function inside(p: Point, poly: RoomFace['polygon']) {
  let odd = false;
  for (let i = 0; i < poly.length; i++) {
    const [x, y] = poly[i],
      [u, v] = poly[(i + 1) % poly.length];
    const dx = u - x,
      dy = v - y;
    const t = Math.min(1, Math.max(0, ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(x + t * dx - p.x, y + t * dy - p.y) <= tolerance) return true;
    if (y > p.y !== v > p.y && p.x < x + ((p.y - y) * dx) / dy) odd = !odd;
  }
  return odd;
}

function sector(at: ReturnType<typeof local>, hinge: number, radius: number, sign: number, side: number) {
  return [
    at(hinge, 0),
    ...Array.from({ length: 19 }, (_, i) => {
      const angle = (i * Math.PI) / 36;
      return at(hinge + sign * radius * Math.cos(angle), side * radius * Math.sin(angle));
    }),
  ];
}

function structures(nodes: Record<string, GeometryNode>) {
  const solids: Solid[] = [];
  for (const [id, n] of Object.entries(nodes)) {
    if (n.type === 'column' && n.position && n.parentId && n.width && n.depth) {
      const [x, h, z] = n.position;
      const angle = typeof n.rotation === 'number' ? -n.rotation : 0;
      const c = Math.cos(angle),
        s = Math.sin(angle),
        half = (n.height ?? 3) / 2;
      solids.push({
        id,
        level: n.parentId,
        low: h - half,
        high: h + half,
        label: 'Column',
        polygon: box(local(x - (c * n.width) / 2, z - (s * n.width) / 2, c, s), n.width, n.depth),
      });
    }
    if (n.type !== 'wall' && n.type !== 'door') continue;
    const wall = n.type === 'door' ? nodes[n.wallId || n.parentId || ''] : n;
    if (!wall?.start || !wall.end || !wall.parentId || wall.curveOffset) continue;
    const [x, z] = wall.start,
      dx = wall.end[0] - x,
      dz = wall.end[1] - z;
    const length = Math.hypot(dx, dz);
    if (!length) continue;
    const at = local(x, z, dx / length, dz / length);
    const level = wall.parentId;
    if (n.type === 'wall') {
      solids.push({
        id,
        level,
        low: 0,
        high: n.height ?? 3,
        label: 'Wall',
        polygon: box(at, length, n.thickness ?? 0.1),
      });
    } else if (n.position && n.doorType !== 'sliding') {
      const [center, h] = n.position,
        width = n.width ?? 0.9,
        half = (n.height ?? 2.1) / 2;
      const double = n.doorType === 'double' || n.doorType === 'french';
      for (const sign of double ? [1, -1] : [n.hingesSide === 'right' ? -1 : 1]) {
        const polygon = sector(
          at,
          center - (sign * width) / 2,
          double ? width / 2 : width,
          sign,
          n.swingDirection === 'outward' ? -1 : 1,
        );
        solids.push({ id, level, low: h - half, high: h + half, label: 'Door swing', polygon });
      }
    }
  }
  return solids;
}

export function checkClearance(rows: Placement[], nodes: Record<string, GeometryNode>, rooms: RoomFace[]) {
  const inFace = (p: Point, room: RoomFace) =>
    inside(p, room.polygon) && !room.holes?.some((h) => inside(p, h));
  const solids = structures(nodes);
  for (const r of rows) {
    if (r.volume) solids.push({ ...r.volume, id: r.piece.id, label: 'Furniture', polygon: r.footprint });
  }
  const indexed = solids.map((s) => ({ ...s, x: interval(s.polygon, 1, 0), y: interval(s.polygon, 0, 1) }));
  for (const row of rows) {
    if (!row.volume) continue;
    const { level, low, high } = row.volume;
    const faces = rooms.filter((r) => r.levelId === level && !r.inferred && inFace(row.piece.centerM, r));
    if (faces.length === 1) {
      row.roomChecked = true;
      if (
        row.footprint.some((p, i) => {
          const q = row.footprint[(i + 1) % row.footprint.length];
          return !inFace(p, faces[0]) || !inFace(point((p.x + q.x) / 2, (p.y + q.y) / 2), faces[0]);
        })
      )
        row.conflicts.push('Outside room');
    }
    const test = (poly: Point[], operation = false) => {
      const x = interval(poly, 1, 0),
        y = interval(poly, 0, 1);
      for (const s of indexed) {
        if (
          level !== s.level ||
          s.low >= high - tolerance ||
          s.high <= low + tolerance ||
          s.x.max <= x.min ||
          s.x.min >= x.max ||
          s.y.max <= y.min ||
          s.y.min >= y.max ||
          (s.label === 'Furniture' && s.id === row.piece.id)
        )
          continue;
        const issue = (operation ? 'Wardrobe swing · ' : '') + s.label + ' ' + s.id;
        if (!row.conflicts.includes(issue) && overlaps(poly, s.polygon)) row.conflicts.push(issue);
      }
    };
    test(row.footprint);
    // Generated wardrobe geometry follows custom-model-builder's alternating handle layout.
    if (row.wardrobe) {
      const { x, y, facing } = row.wardrobe;
      const long = Math.max(row.piece.widthM, row.piece.depthM);
      const depth = Math.max(0.35, Math.min(row.piece.widthM, row.piece.depthM));
      const count = Math.max(2, Math.min(8, Math.round(long / 0.55)));
      const width = (long - 0.02 * (count + 1)) / count;
      const c = Math.cos(facing),
        s = Math.sin(facing);
      const at = local(x + c * (depth / 2 + 0.009), y + s * (depth / 2 + 0.009), -s, c);
      for (let i = 0; i < count; i++) {
        const sign = i % 2 === 0 ? 1 : -1;
        test(
          sector(
            at,
            -long / 2 + 0.02 + i * (width + 0.02) + (sign < 0 ? width : 0),
            Math.max(0.25, width),
            sign,
            -1,
          ),
          true,
        );
      }
    }
  }
}

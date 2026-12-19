import type { FurniturePiece } from './furniture-blocks';
import type { MuVector, Vec2 } from './vector-device';

type Edge = { id: string; u: number; v: number; end: number; vertical: boolean; layer: string };
type Seat = { ids: string[]; span: number; depth: number; offset: number };
type Pair = Edge & { half: number; edges: string[]; seats: Seat[] };

const mm = (m: number) => Math.round(m * 1000);
const round = (m: number) => mm(m) / 1000;

/**
 * Some CAD exports draw a bench as line segments with the front of each
 * desktop interrupted by the task chair. Everything touches, leaving no
 * individual closed tops. Require BOTH split fronts, four side edges, two
 * detailed seat symbols, and a second adjoining pair on the same spine.
 */
export function pairedBenchRuns(vectors: readonly MuVector[], scale: number): FurniturePiece[][] {
  const starts = new Map<string, Edge[]>();
  const fragments = new Map<string, MuVector[]>();
  // Plotter rounding can shift mirrored endpoints by several millimetres.
  const key = (vertical: boolean, u: number, v: number) =>
    [vertical, Math.floor(u * 40), Math.floor(v * 40)].join('/');
  const at = (vertical: boolean, u: number, v: number) => {
    const found: Edge[] = [];
    for (const x of [u - 0.01, u + 0.01])
      for (const y of [v - 0.01, v + 0.01]) {
        for (const e of starts.get(key(vertical, x, y)) ?? []) {
          if (Math.abs(e.u - u) <= 0.01 && Math.abs(e.v - v) <= 0.01 && !found.includes(e))
            found.push(e);
        }
      }
    return found;
  };

  for (const path of vectors) {
    const { layer } = path;
    if (!layer || path.sourceRootId || path.operation !== 'stroke-path') continue;
    const [x, y, right, bottom] = path.bounds.map((n) => n * scale);
    const span = Math.max(right - x, bottom - y);
    if (span <= 0.2) {
      const cell = Math.floor(x) + '/' + Math.floor(y);
      if (!fragments.has(cell)) fragments.set(cell, []);
      fragments.get(cell)!.push(path);
    } else if (
      span <= 2.1 &&
      path.commands.length === 2 &&
      path.commands[1].op === 'L' &&
      Math.min(right - x, bottom - y) < 0.002
    ) {
      const vertical = bottom - y > right - x;
      const [u, v, end] = vertical ? [y, x, bottom] : [x, y, right];
      const k = key(vertical, u, v);
      if (!starts.has(k)) starts.set(k, []);
      const edges = starts.get(k)!;
      if (
        !edges.some(
          (e) =>
            e.layer === layer && mm(e.end) === mm(end) && mm(e.u) === mm(u) && mm(e.v) === mm(v),
        )
      ) {
        edges.push({ id: path.id, u, v, end, vertical, layer });
      }
    }
  }

  function seat(e: Edge, front: number, sign: number): Seat | null {
    const mid = (e.u + e.end) / 2;
    const [x, y] = e.vertical ? [front, mid] : [mid, front];
    let minU = Infinity,
      maxU = -Infinity,
      minD = Infinity,
      maxD = -Infinity;
    const ids: string[] = [];
    for (let i = Math.floor(x) - 1; i <= Math.floor(x) + 1; i++) {
      for (let j = Math.floor(y) - 1; j <= Math.floor(y) + 1; j++) {
        for (const path of fragments.get(i + '/' + j) ?? []) {
          if (path.layer !== e.layer) continue;
          const [a, b, c, d] = path.bounds.map((n) => n * scale);
          const [u0, u1, v0, v1] = e.vertical ? [b, d, a, c] : [a, c, b, d];
          const near = sign > 0 ? v0 - front : front - v1;
          const far = sign > 0 ? v1 - front : front - v0;
          if (u0 < mid - 0.44 || u1 > mid + 0.44 || near < -0.16 || far > 0.81) continue;
          minU = Math.min(minU, u0);
          maxU = Math.max(maxU, u1);
          minD = Math.min(minD, near);
          maxD = Math.max(maxD, far);
          ids.push(path.id);
        }
      }
    }
    const span = maxU - minU,
      depth = maxD - minD;
    if (
      ids.length < 16 ||
      span < 0.4 ||
      depth < 0.4 ||
      depth > 0.85 ||
      minD > 0.04 ||
      Math.abs((maxU + minU) / 2 - mid) > 0.08
    )
      return null;
    // Keep the seat just clear of the top even when drawn tucked underneath it.
    return { ids, span, depth, offset: depth / 2 + 0.025 };
  }

  function pair(e: Edge): Pair | null {
    const { u, v, end, vertical, layer } = e;
    if (end - u < 1.1) return null;
    const sides = at(!vertical, v, u).filter(
      (q) => q.layer === layer && q.end - v >= 0.55 && q.end - v <= 0.95,
    );
    for (const side of sides) {
      const half = side.end - v;
      const edges = [e.id];
      const seats: Seat[] = [];
      for (const sign of [-1, 1]) {
        const front = v + sign * half;
        const start = Math.min(front, v);
        const stop = Math.max(front, v);
        const sideAt = (pos: number) =>
          at(!vertical, start, pos).find(
            (q) => q.layer === layer && Math.abs(q.end - stop) <= 0.01,
          );
        const left = sideAt(u),
          right = sideAt(end);
        if (!left || !right) break;
        const first = at(vertical, u, front).find(
          (q) => q.layer === layer && end + u - 2 * q.end >= 0.28 && end + u - 2 * q.end <= 0.68,
        );
        if (!first) break;
        const second = at(vertical, end - (first.end - u), front).find(
          (q) => q.layer === layer && Math.abs(q.end - end) <= 0.01,
        );
        if (!second) break;
        const chair = seat(e, front, sign);
        if (!chair) break;
        seats.push(chair);
        edges.push(left.id, right.id, first.id, second.id);
      }
      if (seats.length === 2) return { ...e, half, edges, seats };
    }
    return null;
  }

  const pairs = [...starts.values()]
    .flat()
    .map(pair)
    .filter((e): e is Pair => !!e)
    .sort((a, b) => a.u - b.u);
  const runs: FurniturePiece[][] = [];
  const used = new Set<Pair>();
  for (const e of pairs) {
    if (used.has(e)) continue;
    const row = [e];
    for (const q of pairs) {
      if (
        !used.has(q) &&
        q.vertical === e.vertical &&
        q.layer === e.layer &&
        mm(q.v) === mm(e.v) &&
        mm(q.u) === mm(row.at(-1)!.end) &&
        Math.abs(q.half - e.half) < 0.02 &&
        Math.abs(q.end - q.u - (e.end - e.u)) < 0.03
      )
        row.push(q);
    }
    if (row.length < 2) continue;
    // Tile longer rows with 4- and 6-seat kits, never leaving a lone pair.
    // Unused modules are picked up on the next iteration.
    if (row.length > 3) row.length = row.length === 4 ? 2 : 3;
    for (const q of row) used.add(q);
    const point = (u: number, v: number): Vec2 =>
      e.vertical ? { x: v / scale, y: u / scale } : { x: u / scale, y: v / scale };
    const rect = (
      u: number,
      v: number,
      w: number,
      d: number,
      ids: string[],
      chair: boolean,
    ): FurniturePiece => ({
      id: '',
      typeId: '',
      family: 'furniture',
      layer: e.layer,
      room: 'office',
      sourceMode: 'layer',
      kind: chair ? 'seat' : 'desk',
      subtype: chair ? 'task-chair' : 'workstation',
      shape: 'rect',
      center: point(u, v),
      widthM: round(w),
      depthM: round(d),
      heightM: chair ? 0.45 : 0.75,
      outline: [
        point(u - w / 2, v - d / 2),
        point(u + w / 2, v - d / 2),
        point(u + w / 2, v + d / 2),
        point(u - w / 2, v + d / 2),
      ],
      angle: e.vertical ? Math.PI / 2 : 0,
      areaM2: round(w * d),
      vectorIds: [...new Set(ids)],
      confidence: 0.92,
      metrics: { busy: 1, fill: 1, solidity: 1, circularity: 0.7, corners: 4, bandM: round(d) },
    });
    const end = row.at(-1)!.end;
    runs.push([
      rect(
        (e.u + end) / 2,
        e.v,
        end - e.u,
        2 * e.half,
        row.flatMap((q) => q.edges),
        false,
      ),
      ...row.flatMap((q) =>
        q.seats.map((s, i) =>
          rect(
            (q.u + q.end) / 2,
            q.v + (i ? 1 : -1) * (q.half + s.offset),
            s.span,
            s.depth,
            s.ids,
            true,
          ),
        ),
      ),
    ]);
  }
  return runs;
}

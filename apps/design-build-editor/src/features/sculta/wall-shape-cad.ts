import type { RectXZMm } from './spec-to-sculta';

type Point = [number, number];

// Project all boundary segments within the strip onto Z. In each remaining
// gap a horizontal segment spans either entirely inside or entirely outside.
export function shapeSlats(points: Point[], x0: number, x1: number, holes: RectXZMm[]) {
  const blocked: [number, number][] = [];
  const crossings: number[] = [];
  const center = (x0 + x1) / 2;
  for (const [i, p] of points.entries()) {
    const q = points[(i + 1) % points.length];
    const [[a, b], [c, d]] = p[0] <= q[0] ? [p, q] : [q, p];
    if (c < x0 || a > x1) continue;
    const at = (x: number) => b + ((d - b) * (x - a)) / (c - a);
    if (a <= center && center < c) crossings.push(at(center));
    const low = a === c ? b : at(Math.max(a, x0)),
      high = a === c ? d : at(Math.min(c, x1));
    blocked.push([Math.min(low, high), Math.max(low, high)]);
  }
  for (const h of holes) if (h.x0 < x1 && h.x1 > x0) blocked.push([h.z0, h.z1]);
  blocked.sort((a, b) => a[0] - b[0]);
  const spans: RectXZMm[] = [];
  let end = -Infinity;
  for (const [lo, hi] of blocked) {
    const z0 = Math.ceil(end),
      z1 = Math.floor(lo);
    if (Number.isFinite(z0) && z1 - z0 >= 25 && crossings.filter((z) => z < (z0 + z1) / 2).length % 2)
      spans.push({ x0, x1, z0, z1 });
    end = Math.max(end, hi);
  }
  return spans;
}

export function swapAxes<T extends RectXZMm>(r: T) {
  return { ...r, x0: r.z0, x1: r.z1, z0: r.x0, z1: r.x1 };
}

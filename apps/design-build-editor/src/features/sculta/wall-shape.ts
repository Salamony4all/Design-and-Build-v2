export type Vertex = [number, number];
export type Outline = { points: Vertex[]; smooth?: boolean[] };

// Interpolating cubic with axis-wise monotone tangents. The curve cannot
// overshoot its endpoints on either axis.
export function shapePoint({ points, smooth }: Outline, i: number, t: number): Vertex {
  const n = points.length;
  const axis = (k: number) => {
    const a = points[i][k],
      b = points[(i + 1) % n][k];
    const tangent = (j: number) => {
      if (!smooth?.[j % n]) return b - a;
      const prev = points[(j + n - 1) % n][k],
        v = points[j % n][k],
        next = points[(j + 1) % n][k];
      return (v - prev) * (next - v) <= 0 ? 0 : (2 * (v - prev) * (next - v)) / (next - prev);
    };
    const u = 1 - t;
    return a * u * u * (1 + 2 * t) + b * t * t * (1 + 2 * u) + t * u * (u * tangent(i) - t * tangent(i + 1));
  };
  return [axis(0), axis(1)];
}

export function sampleShape(shape: Outline): Vertex[] {
  const result: Vertex[] = [];
  const n = shape.points.length;
  // At right angles both monotone tangents can vanish. Round these corners
  // with an inscribed quadratic instead of leaving a visibly square join.
  const rounded = shape.points.map((p, i) => {
    const prev = shape.points[(i + n - 1) % n],
      next = shape.points[(i + 1) % n];
    return shape.smooth?.[i] && p.every((v, k) => (v - prev[k]) * (next[k] - v) <= 0);
  });
  shape.points.forEach((p, i) => {
    if (rounded[i]) {
      const a = shapePoint(shape, (i + n - 1) % n, 0.7),
        b = shapePoint(shape, i, 0.3);
      for (let j = 0; j <= 6; j++) {
        const t = j / 6,
          u = 1 - t;
        const axis = (k: number) => a[k] * u * u + 2 * p[k] * u * t + b[k] * t * t;
        result.push([axis(0), axis(1)]);
      }
    } else result.push(p);
    if (shape.smooth?.[i] || shape.smooth?.[(i + 1) % shape.points.length])
      for (let j = rounded[i] ? 2 : 1; j <= (rounded[(i + 1) % n] ? 4 : 5); j++)
        result.push(shapePoint(shape, i, j / 6));
  });
  return result;
}

export function validShape(shape: Outline) {
  if (
    shape.points.length < 3 ||
    shape.points.length > 48 ||
    (shape.smooth && shape.smooth.length !== shape.points.length)
  )
    return false;
  if (shape.points.some((p) => p.some((v) => !Number.isFinite(v) || v < 0 || v > 1))) return false;
  const pts = sampleShape(shape);
  const cross = ([x, y]: Vertex, [x1, y1]: Vertex, [x2, y2]: Vertex) =>
    (x1 - x) * (y2 - y) - (x2 - x) * (y1 - y);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i],
      b = pts[(i + 1) % pts.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) return false;
    area += a[0] * b[1] - b[0] * a[1];
    const c = pts[(i + 2) % pts.length];
    if (Math.abs(cross(a, b, c)) < 1e-12 && (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]) > 0)
      return false;
    for (let j = i + 2; j < pts.length; j++) {
      if (i === 0 && j === pts.length - 1) continue;
      const p = pts[j],
        q = pts[(j + 1) % pts.length];
      if (
        Math.max(a[0], b[0]) < Math.min(p[0], q[0]) ||
        Math.max(p[0], q[0]) < Math.min(a[0], b[0]) ||
        Math.max(a[1], b[1]) < Math.min(p[1], q[1]) ||
        Math.max(p[1], q[1]) < Math.min(a[1], b[1])
      )
        continue;
      if (cross(a, b, p) * cross(a, b, q) <= 0 && cross(p, q, a) * cross(p, q, b) <= 0) return false;
    }
  }
  return Math.abs(area) > 1e-6;
}

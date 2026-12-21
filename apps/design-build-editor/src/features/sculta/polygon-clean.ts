// apps/design-build-editor/src/features/sculta/polygon-clean.ts
// Deterministic polygon repair, non-self-intersecting simplification (<= 48 pts),
// CNC kerf / thin-stem inflation, and boolean intersection/union powered by
// pure-TypeScript ESM `clipper2-ts`. Safe for browser, Web Workers, and Node.

import {
  EndType,
  FillRule,
  JoinType,
  area,
  difference,
  inflatePaths,
  intersect,
  ramerDouglasPeucker,
  simplifyPath,
  stripDuplicates,
  trimCollinear,
  union,
  type Path64,
  type Paths64,
} from 'clipper2-ts';
import { validShape, type Vertex } from './wall-shape';

export type Point2D = [number, number];

/** Default CNC kerf clearance offset in millimetres. */
export const CNC_KERF_CLEARANCE_MM = 0.2;

/** Maximum vertex count permitted by `wall-shape.ts` and `shapeSchema`. */
export const MAX_SHAPE_POINTS = 48;

const DEFAULT_MM_SCALE = 1000;
const NORM_SCALE = 1_000_000;

/** Signed shoelace area (positive = counter-clockwise in Y-up coordinates). */
export function signedArea(points: readonly Point2D[]): number {
  let sum = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % n];
    sum += x0 * y1 - x1 * y0;
  }
  return sum * 0.5;
}

export function polygonPerimeter(points: readonly Point2D[]): number {
  let p = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % n];
    p += Math.hypot(x1 - x0, y1 - y0);
  }
  return p;
}

/** Ensures counter-clockwise winding (positive signed area). */
export function ensureCCW(points: readonly Point2D[]): Point2D[] {
  const copy = points.map(([x, y]): Point2D => [x, y]);
  if (signedArea(copy) < 0) copy.reverse();
  return copy;
}

function toPath64(points: readonly Point2D[], scale: number): Path64 {
  const path: Path64 = [];
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const rx = Math.round(x * scale);
    const ry = Math.round(y * scale);
    const prev = path[path.length - 1];
    if (prev && prev.x === rx && prev.y === ry) continue;
    path.push({ x: rx, y: ry });
  }
  if (path.length > 1) {
    const first = path[0];
    const last = path[path.length - 1];
    if (first.x === last.x && first.y === last.y) path.pop();
  }
  return path;
}

function fromPath64(path: Path64, scale: number, decimalPlaces?: number): Point2D[] {
  const factor = decimalPlaces !== undefined ? 10 ** decimalPlaces : 0;
  const round = (v: number) => (factor ? Math.round(v * factor) / factor : v);
  const out: Point2D[] = [];
  for (const pt of path) {
    const x = round(pt.x / scale);
    const y = round(pt.y / scale);
    const prev = out[out.length - 1];
    if (prev && prev[0] === x && prev[1] === y) continue;
    out.push([x, y]);
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) out.pop();
  }
  return out;
}

function cross2(a: Point2D, b: Point2D, c: Point2D): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
}

/**
 * Checks whether a closed polygon has >= 3 distinct vertices, non-degenerate area,
 * no collinear fold-backs, and strictly zero self-intersecting edges.
 */
export function isSimplePolygon(points: readonly Point2D[], minArea = 1e-6, minEdge = 1e-6): boolean {
  const n = points.length;
  if (n < 3) return false;
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    if (!Number.isFinite(a[0]) || !Number.isFinite(a[1])) return false;
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < minEdge) return false;
    area2 += a[0] * b[1] - b[0] * a[1];
    const c = points[(i + 2) % n];
    const cr = Math.abs(cross2(a, b, c));
    const dot = (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]);
    if (cr < 1e-12 && dot > 0) return false;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const p = points[j];
      const q = points[(j + 1) % n];
      if (
        Math.max(a[0], b[0]) < Math.min(p[0], q[0]) ||
        Math.max(p[0], q[0]) < Math.min(a[0], b[0]) ||
        Math.max(a[1], b[1]) < Math.min(p[1], q[1]) ||
        Math.max(p[1], q[1]) < Math.min(a[1], b[1])
      ) {
        continue;
      }
      const c1 = cross2(a, b, p);
      const c2 = cross2(a, b, q);
      const c3 = cross2(p, q, a);
      const c4 = cross2(p, q, b);
      if (c1 * c2 <= 0 && c3 * c4 <= 0) return false;
    }
  }
  return Math.abs(area2 * 0.5) > minArea;
}

/**
 * Repairs self-intersections, degenerate spikes, collinear duplicates, and
 * reversed winding across one or more polygons using Clipper2 `union(..., NonZero)`.
 * Returns only positive-area (outer) contours sorted largest-first.
 */
export function cleanPolygonPaths(
  paths: readonly (readonly Point2D[])[],
  options: { scale?: number; minArea?: number; decimalPlaces?: number } = {},
): Point2D[][] {
  const scale = options.scale ?? DEFAULT_MM_SCALE;
  const minArea = options.minArea ?? 0.01;
  const input: Paths64 = [];
  for (const pts of paths) {
    const p64 = stripDuplicates(toPath64(pts, scale), true);
    if (p64.length >= 3) input.push(p64);
  }
  if (!input.length) return [];
  const repaired = union(input, [], FillRule.NonZero);
  const scaleSq = scale * scale;
  const outers = repaired
    .map((p) => trimCollinear(stripDuplicates(p, true), false))
    .filter((p) => p.length >= 3 && area(p) > minArea * scaleSq)
    .sort((a, b) => area(b) - area(a));
  return outers
    .map((p) => ensureCCW(fromPath64(p, scale, options.decimalPlaces)))
    .filter((pts) => pts.length >= 3 && Math.abs(signedArea(pts)) > minArea);
}

/**
 * Iterative Visvalingam-Whyte vertex decimation that refuses to remove any
 * vertex whose removal would create a self-intersection.
 */
function decimateSimple(points: Point2D[], maxPoints: number, minArea: number, minEdge: number): Point2D[] {
  const pts = points.slice();
  while (pts.length > maxPoints && pts.length > 3) {
    let bestIdx = -1;
    let bestCost = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i + pts.length - 1) % pts.length];
      const curr = pts[i];
      const next = pts[(i + 1) % pts.length];
      const triArea = Math.abs(cross2(prev, curr, next)) * 0.5;
      if (triArea < bestCost) {
        // Test whether removing `i` keeps the polygon strictly simple
        const candidate = pts.slice(0, i).concat(pts.slice(i + 1));
        if (isSimplePolygon(candidate, minArea, minEdge)) {
          bestCost = triArea;
          bestIdx = i;
        }
      }
    }
    if (bestIdx === -1) break;
    pts.splice(bestIdx, 1);
  }
  return pts;
}

/**
 * Simplifies a single Path64 cleanly to `<= maxPoints` while guaranteeing a
 * non-self-intersecting, positive-area CCW contour after optional coordinate rounding.
 */
function simplifyPath64ToSimple(
  path: Path64,
  scale: number,
  maxPoints: number,
  minArea: number,
  minEdge: number,
  initialTolerance: number,
  decimalPlaces?: number,
): Point2D[] | null {
  const scaleSq = scale * scale;
  let current = trimCollinear(stripDuplicates(path, true), false);
  if (current.length < 3 || Math.abs(area(current)) <= minArea * scaleSq) return null;

  // Compute bounding span in integer units so epsilon scales proportionally
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const pt of current) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const span = Math.max(1, Math.hypot(maxX - minX, maxY - minY));

  let eps = Math.max(initialTolerance * scale, span * 0.0015);
  let candidate: Path64 = current;

  // Progressive simplification with repair if a step introduces crossings
  for (let pass = 0; pass < 16; pass++) {
    let reduced = simplifyPath(current, eps, true);
    if (reduced.length > maxPoints) {
      reduced = ramerDouglasPeucker(reduced, eps);
    }
    reduced = trimCollinear(stripDuplicates(reduced, true), false);

    // Repair any self-intersection created by simplification via Clipper2 union
    if (reduced.length >= 3) {
      const fixed = union([reduced], [], FillRule.NonZero)
        .map((p) => trimCollinear(stripDuplicates(p, true), false))
        .filter((p) => p.length >= 3 && area(p) > minArea * scaleSq)
        .sort((a, b) => area(b) - area(a))[0];
      if (fixed) reduced = fixed;
    }

    if (reduced.length >= 3 && reduced.length <= maxPoints) {
      const pts = ensureCCW(fromPath64(reduced, scale, decimalPlaces));
      if (pts.length >= 3 && pts.length <= maxPoints && isSimplePolygon(pts, minArea, minEdge)) {
        return pts;
      }
    }
    if (reduced.length >= 3) candidate = reduced;
    eps *= 1.45;
  }

  // Final deterministic safe decimation on the best repaired candidate
  let pts = ensureCCW(fromPath64(candidate, scale, decimalPlaces));
  if (!isSimplePolygon(pts, minArea, minEdge)) {
    const cleaned = cleanPolygonPaths([pts], { scale, minArea, decimalPlaces });
    if (!cleaned.length) return null;
    pts = cleaned[0];
  }
  if (pts.length > maxPoints) {
    pts = decimateSimple(pts, maxPoints, minArea, minEdge);
  }
  if (pts.length < 3 || pts.length > maxPoints || !isSimplePolygon(pts, minArea, minEdge)) {
    // One last Clipper2 pass after decimation/rounding
    const reCleaned = cleanPolygonPaths([pts], { scale, minArea, decimalPlaces });
    if (!reCleaned.length) return null;
    pts = decimateSimple(reCleaned[0], maxPoints, minArea, minEdge);
  }
  return pts.length >= 3 && pts.length <= maxPoints && isSimplePolygon(pts, minArea, minEdge) ? pts : null;
}

/**
 * Repairs self-intersections, spikes, and reversed winding via `clipper2-ts`
 * `union(..., NonZero)` and simplifies the primary outer contour to `<= maxPoints`
 * (default 48) strictly non-self-intersecting CCW vertices.
 */
export function cleanAndSimplifyPolygon(
  points: readonly Point2D[],
  options: {
    maxPoints?: number;
    scale?: number;
    minArea?: number;
    minEdge?: number;
    tolerance?: number;
    decimalPlaces?: number;
  } = {},
): Point2D[] | null {
  const maxPoints = Math.min(MAX_SHAPE_POINTS, Math.max(3, options.maxPoints ?? MAX_SHAPE_POINTS));
  const scale = options.scale ?? DEFAULT_MM_SCALE;
  const minArea = options.minArea ?? 0.05;
  const minEdge = options.minEdge ?? 0.05;
  const tolerance = options.tolerance ?? 0.25;

  const p64 = stripDuplicates(toPath64(points, scale), true);
  if (p64.length < 3) return null;

  const repaired = union([p64], [], FillRule.NonZero)
    .map((p) => trimCollinear(stripDuplicates(p, true), false))
    .filter((p) => p.length >= 3 && area(p) > minArea * scale * scale)
    .sort((a, b) => area(b) - area(a));
  if (!repaired.length) return null;

  return simplifyPath64ToSimple(
    repaired[0],
    scale,
    maxPoints,
    minArea,
    minEdge,
    tolerance,
    options.decimalPlaces,
  );
}

/**
 * Cleans and simplifies ALL outer contours resulting from repairing one or more
 * raw polygons (e.g. a bowtie or compound subpath splits cleanly into valid pieces).
 */
export function cleanAndSimplifyPolygons(
  paths: readonly (readonly Point2D[])[],
  options: {
    maxPoints?: number;
    scale?: number;
    minArea?: number;
    minEdge?: number;
    tolerance?: number;
    decimalPlaces?: number;
  } = {},
): Point2D[][] {
  const maxPoints = Math.min(MAX_SHAPE_POINTS, Math.max(3, options.maxPoints ?? MAX_SHAPE_POINTS));
  const scale = options.scale ?? DEFAULT_MM_SCALE;
  const minArea = options.minArea ?? 0.05;
  const minEdge = options.minEdge ?? 0.05;
  const tolerance = options.tolerance ?? 0.25;

  const input: Paths64 = [];
  for (const pts of paths) {
    const p64 = stripDuplicates(toPath64(pts, scale), true);
    if (p64.length >= 3) input.push(p64);
  }
  if (!input.length) return [];

  const repaired = union(input, [], FillRule.NonZero)
    .map((p) => trimCollinear(stripDuplicates(p, true), false))
    .filter((p) => p.length >= 3 && area(p) > minArea * scale * scale)
    .sort((a, b) => area(b) - area(a));

  const results: Point2D[][] = [];
  for (const outer of repaired) {
    const simplified = simplifyPath64ToSimple(
      outer,
      scale,
      maxPoints,
      minArea,
      minEdge,
      tolerance,
      options.decimalPlaces,
    );
    if (simplified) results.push(simplified);
  }
  return results;
}

/**
 * Cleans and simplifies a normalized `[0, 1]` wall outline so it is guaranteed
 * to satisfy `points.length <= 48` AND `validShape({ points, smooth }) === true`.
 */
export function cleanNormalizedOutline(
  points: readonly Vertex[],
  options: { maxPoints?: number; smooth?: boolean[]; tolerance?: number } = {},
): { points: Vertex[]; smooth?: boolean[] } | null {
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const clamped: Point2D[] = points.map(([x, y]) => [clamp01(x), clamp01(y)]);
  const maxPoints = Math.min(MAX_SHAPE_POINTS, Math.max(3, options.maxPoints ?? MAX_SHAPE_POINTS));

  // `validShape` checks `Math.abs(area) > 1e-6` where area is doubled shoelace,
  // i.e. geometric area > 5e-7. Use 1e-6 geometric area (2x safety margin).
  const cleaned = cleanAndSimplifyPolygon(clamped, {
    maxPoints,
    scale: NORM_SCALE,
    minArea: 1e-6,
    minEdge: 2e-5,
    tolerance: options.tolerance ?? 0.0012,
    decimalPlaces: 5,
  });
  if (!cleaned) return null;

  const normPts: Vertex[] = cleaned.map(([x, y]) => [clamp01(x), clamp01(y)]);

  // Preserve smoothness only if length matches and the sampled cubic stays simple.
  if (options.smooth && options.smooth.length === normPts.length) {
    if (validShape({ points: normPts, smooth: options.smooth })) {
      return { points: normPts, smooth: options.smooth };
    }
  }
  if (validShape({ points: normPts })) {
    return { points: normPts };
  }

  // Fallback: tighten decimation slightly if rounding left a near-collinear fold
  const decimated = decimateSimple(normPts, Math.min(maxPoints, normPts.length - 1), 1e-6, 1e-4);
  const safePts: Vertex[] = decimated.map(([x, y]) => [clamp01(x), clamp01(y)]);
  return validShape({ points: safePts }) ? { points: safePts } : null;
}

/**
 * Deterministic polygon offset/inflation wrapper over `clipper2-ts`
 * `inflatePaths(paths, delta, JoinType.Round, EndType.Polygon)`.
 * Use positive `delta` for CNC kerf clearance (`+0.2 mm`) or thin-stem widening,
 * and negative `delta` for inward insets.
 */
export function inflatePolygons(
  paths: readonly (readonly Point2D[])[],
  delta: number,
  options: {
    scale?: number;
    miterLimit?: number;
    arcTolerance?: number;
    maxPoints?: number;
    minArea?: number;
    decimalPlaces?: number;
  } = {},
): Point2D[][] {
  const scale = options.scale ?? DEFAULT_MM_SCALE;
  const miterLimit = options.miterLimit ?? 2;
  const arcTolerance = (options.arcTolerance ?? 0.25) * scale;
  const minArea = options.minArea ?? 0.05;

  const input: Paths64 = [];
  for (const pts of paths) {
    const p64 = stripDuplicates(toPath64(pts, scale), true);
    if (p64.length >= 3) input.push(p64);
  }
  if (!input.length) return [];

  // Normalize winding before offsetting so positive delta always expands outward
  const normalized = union(input, [], FillRule.NonZero);
  if (!normalized.length) return [];

  const inflated = inflatePaths(
    normalized,
    delta * scale,
    JoinType.Round,
    EndType.Polygon,
    miterLimit,
    arcTolerance,
  );
  const cleaned = union(inflated, [], FillRule.NonZero)
    .map((p) => trimCollinear(stripDuplicates(p, true), false))
    .filter((p) => p.length >= 3 && area(p) > minArea * scale * scale)
    .sort((a, b) => area(b) - area(a));

  if (options.maxPoints !== undefined) {
    const results: Point2D[][] = [];
    for (const p of cleaned) {
      const simplified = simplifyPath64ToSimple(
        p,
        scale,
        Math.min(MAX_SHAPE_POINTS, Math.max(3, options.maxPoints)),
        minArea,
        0.05,
        0.2,
        options.decimalPlaces,
      );
      if (simplified) results.push(simplified);
    }
    return results;
  }

  return cleaned.map((p) => ensureCCW(fromPath64(p, scale, options.decimalPlaces)));
}

/**
 * Guards thin stems/branches against collapsing below a minimum manufacturable
 * width (e.g. 2 mm for CNC/waterjet bronze appliqués). Estimates effective ribbon
 * width via `2 * area / (perimeter / 2)` and inflates via `JoinType.Round` only
 * when narrower than `minWidthMm`.
 */
export function enforceMinStemWidthMm(
  points: readonly Point2D[],
  minWidthMm: number,
  maxPoints = MAX_SHAPE_POINTS,
): Point2D[] | null {
  const base = cleanAndSimplifyPolygon(points, { maxPoints, minArea: 0.05, decimalPlaces: 1 });
  if (!base) return null;
  if (minWidthMm <= 0) return base;
  const a = Math.abs(signedArea(base));
  const perim = polygonPerimeter(base);
  const effectiveWidth = perim > 1e-6 ? (4 * a) / perim : 0;
  if (effectiveWidth >= minWidthMm) return base;
  const delta = Math.min(minWidthMm * 0.5, (minWidthMm - effectiveWidth) * 0.55);
  const expanded = inflatePolygons([base], delta, {
    maxPoints,
    minArea: 0.05,
    arcTolerance: 0.25,
    decimalPlaces: 1,
  });
  return expanded[0] ?? base;
}

/** Builds a CCW regular-polygon approximation of a circular medallion disc in mm. */
export function discPolygonMm(
  disc: { cx: number; cz: number; r: number },
  segments = 64,
): Point2D[] {
  const n = Math.max(16, segments);
  return Array.from({ length: n }, (_, i): Point2D => {
    const theta = (i * 2 * Math.PI) / n;
    return [disc.cx + disc.r * Math.cos(theta), disc.cz + disc.r * Math.sin(theta)];
  });
}

/** Positive face contact, excluding any openings cut out of both solids. */
export function polygonsOverlapMm(
  a: readonly Point2D[],
  b: readonly Point2D[],
  openings: readonly { x0: number; x1: number; z0: number; z1: number }[] = [],
): boolean {
  const scale = DEFAULT_MM_SCALE;
  let shared = intersect([toPath64(a, scale)], [toPath64(b, scale)], FillRule.NonZero);
  if (shared.length && openings.length) {
    const voids = openings.map(({ x0, x1, z0, z1 }) =>
      toPath64([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], scale),
    );
    shared = difference(shared, voids, FillRule.NonZero);
  }
  return Math.abs(shared.reduce((sum, path) => sum + area(path), 0)) > 0;
}

/**
 * Exact 2D polygon-vs-disc overlap check using `clipper2-ts` `intersect`.
 * Returns `true` only when `shapePoly` shares positive area (`> 0.05 mm²`)
 * with the medallion disc polygon.
 */
export function polygonIntersectsDiscMm(
  shapePoly: readonly Point2D[],
  disc: { cx: number; cz: number; r: number },
): boolean {
  const scale = DEFAULT_MM_SCALE;
  const shape64 = stripDuplicates(toPath64(shapePoly, scale), true);
  if (shape64.length < 3 || disc.r <= 0) return false;

  // Fast AABB reject before running Clipper2
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of shapePoly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  if (
    maxX < disc.cx - disc.r ||
    minX > disc.cx + disc.r ||
    maxZ < disc.cz - disc.r ||
    minZ > disc.cz + disc.r
  ) {
    return false;
  }

  const subject = union([shape64], [], FillRule.NonZero);
  if (!subject.length) return false;
  const clip = [toPath64(discPolygonMm(disc, 64), scale)];
  const overlap = intersect(subject, clip, FillRule.NonZero);
  const scaleSq = scale * scale;
  let totalArea = 0;
  for (const p of overlap) totalArea += area(p) / scaleSq;
  return totalArea > 0.05;
}

/**
 * Merges a batch of overlapping 2D polygons in mm via `clipper2-ts` `union`,
 * returning simplified CCW contours (`<= maxPoints`) suitable for Sculta `extrude2d`.
 */
export function unionPolygonsMm(
  polygons: readonly (readonly Point2D[])[],
  options: { maxPoints?: number; minAreaMm2?: number; decimalPlaces?: number; toleranceMm?: number } = {},
): Point2D[][] {
  return cleanAndSimplifyPolygons(polygons, {
    maxPoints: options.maxPoints ?? MAX_SHAPE_POINTS,
    scale: DEFAULT_MM_SCALE,
    minArea: options.minAreaMm2 ?? 0.5,
    minEdge: 0.05,
    tolerance: options.toleranceMm ?? 0.3,
    decimalPlaces: options.decimalPlaces ?? 1,
  });
}

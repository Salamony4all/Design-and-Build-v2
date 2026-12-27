// Pure TypeScript compiler & 3D connectivity solver for MuPDF-inspired
// deterministic 3D metric geometry extracted from MoGe-2 point clouds + normals.
// GitHub & Vercel-safe: degrades cleanly to `null` when VISION_CAD_WORKER_URL is unset.

import { z } from 'zod';
import { cleanPolygonCCW } from './spec-to-sculta';
import { classifyBoothMaterial, deltaERgb, type BoothMaterialRole, type Rgb01 } from './divine-eye';
import type { BoothReconstructionSpec } from './deterministic-booth-scene';

const Rgb01Schema = z.tuple([
  z.number().finite().min(0).max(1),
  z.number().finite().min(0).max(1),
  z.number().finite().min(0).max(1),
]);
const Pt2Schema = z.tuple([z.number().finite(), z.number().finite()]);
const Pt3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);

const MeasuredRingSchema = z.object({
  cxMm: z.number().finite(),
  cyMm: z.number().finite(),
  outerRadiusMm: z.number().finite().min(320).max(4800),
  thicknessMm: z.number().finite().min(48).max(260),
  zBottomMm: z.number().finite().min(1600).max(6000),
  zTopMm: z.number().finite().min(1800).max(6500),
  arcDeg: z.number().finite().min(30).max(360).default(360),
  yawDeg: z.number().finite().default(0),
  colorRgb: Rgb01Schema,
  innerColorRgb: Rgb01Schema.optional(),
  ledBottom: z.boolean().optional(),
});

const MeasuredSweptRibSchema = z.object({
  xMm: z.number().finite(),
  thicknessMm: z.number().finite().min(44).max(220).default(58),
  profileYZ: z.array(Pt2Schema).min(4).max(48),
  colorRgb: Rgb01Schema,
});

const MeasuredCutoutSchema = z.object({
  cxMm: z.number().finite(),
  cyMm: z.number().finite(),
  radiusMm: z.number().finite().min(200).max(1800),
  rimLed: z.boolean().optional(),
});

const MeasuredOverheadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({
    kind: z.literal('hanging-rings'),
    rings: z.array(MeasuredRingSchema).min(1).max(6),
  }),
  z.object({
    kind: z.literal('wave-sheet'),
    grid3d: z.array(z.array(Pt3Schema).min(3).max(15)).min(3).max(15),
    thicknessMm: z.number().finite().min(50).max(220).default(86),
    colorRgb: Rgb01Schema,
    ribs: z.array(MeasuredSweptRibSchema).max(14).default([]),
  }),
  z.object({
    kind: z.literal('flat-roof'),
    polygonMm: z.array(Pt2Schema).min(3).max(48),
    cutouts: z.array(MeasuredCutoutSchema).max(3).default([]),
    zBottomMm: z.number().finite().min(2200).max(5800),
    thicknessMm: z.number().finite().min(120).max(420).default(240),
    colorRgb: Rgb01Schema,
    ledColorRgb: Rgb01Schema.optional(),
  }),
  z.object({
    kind: z.literal('gantry-frame'),
    outerRectMm: z.tuple([
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
      z.number().finite(),
    ]),
    beamWidthMm: z.number().finite().min(180).max(650).default(300),
    zBottomMm: z.number().finite().min(2200).max(5800),
    beamHeightMm: z.number().finite().min(160).max(520).default(280),
    colorRgb: Rgb01Schema,
    cornerPosts: z.boolean().default(true),
  }),
]);

const MeasuredStructureSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('extruded-plan'),
    role: z.enum(['wall', 'counter']).default('wall'),
    polygonMm: z.array(Pt2Schema).min(3).max(48),
    zBottomMm: z.number().finite(),
    zTopMm: z.number().finite(),
    colorRgb: Rgb01Schema,
    topColorRgb: Rgb01Schema.optional(),
    headerColorRgb: Rgb01Schema.optional(),
    baseLed: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('elevation-wall'),
    role: z.enum(['wall', 'counter']).default('wall'),
    originMm: Pt2Schema,
    yawDeg: z.number().finite().default(0),
    elevationPolyUZ: z.array(Pt2Schema).min(4).max(48),
    thicknessMm: z.number().finite().min(100).max(420).default(220),
    zBottomMm: z.number().finite(),
    zTopMm: z.number().finite(),
    colorRgb: Rgb01Schema,
    rimLed: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('cylinder'),
    role: z.enum(['wall', 'counter']).default('counter'),
    cxMm: z.number().finite(),
    cyMm: z.number().finite(),
    radiusMm: z.number().finite().min(180).max(1600),
    zBottomMm: z.number().finite(),
    zTopMm: z.number().finite(),
    colorRgb: Rgb01Schema,
    topColorRgb: Rgb01Schema.optional(),
    ledRing: z.boolean().optional(),
    hasFoliageAbove: z.boolean().optional(),
    foliageHeightMm: z.number().finite().optional(),
    foliageColorRgb: Rgb01Schema.optional(),
  }),
]);

const MeasuredLedTubeSchema = z.object({
  points3d: z.array(Pt3Schema).min(2).max(24),
  radiusMm: z.number().finite().min(18).max(60).default(28),
  colorRgb: Rgb01Schema,
  suspended: z.boolean().optional(),
});

export const MeasuredBoothGeometrySchema = z.object({
  ok: z.literal(true),
  engine: z.string().default('moge2-3d-vector-extractor'),
  device: z.string().optional(),
  cudaName: z.string().nullable().optional(),
  elapsedMs: z.number().optional(),
  fovHDeg: z.number().finite().optional(),
  cameraPitchDeg: z.number().finite().optional(),
  cameraYawDeg: z.number().finite().optional(),
  overallMm: z.object({
    W: z.number().finite().min(1600).max(16000),
    D: z.number().finite().min(1400).max(14000),
    H: z.number().finite().min(2200).max(6800),
  }),
  normalStats: z
    .object({
      horizFrac: z.number().finite(),
      slopedFrac: z.number().finite(),
      vertFrac: z.number().finite(),
    })
    .optional(),
  floor: z.object({
    polygonMm: z.array(Pt2Schema).min(3).max(48),
    thicknessMm: z.number().finite().min(24).max(220),
    raisedPlinth: z.boolean(),
    perimeterLed: z.boolean(),
    colorRgb: Rgb01Schema,
  }),
  overhead: MeasuredOverheadSchema,
  structures: z.array(MeasuredStructureSchema).max(12).default([]),
  ledTubes: z.array(MeasuredLedTubeSchema).max(4).default([]),
});

export type MeasuredBoothGeometry = z.infer<typeof MeasuredBoothGeometrySchema>;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mm = (v: number) => Math.round(v * 10) / 10;
const roundMm = (v: number) => Math.round(v);

function fmtRgb(c: Rgb01): string {
  return `(${c.map((v) => clamp(v, 0.04, 0.98).toFixed(3)).join(', ')})`;
}
function fmtPoly(pts: [number, number][]): string {
  return `[${pts.map(([x, y]) => `(${mm(x)},${mm(y)})`).join(',')}]`;
}
function fmtPts3(pts: [number, number, number][]): string {
  return `[${pts.map(([x, y, z]) => `(${mm(x)},${mm(y)},${mm(z)})`).join(',')}]`;
}

function matExpr(rgb: Rgb01, role: BoothMaterialRole) {
  const res = classifyBoothMaterial(rgb, role);
  const parts = [`"${res.material}"`, `color=${fmtRgb(rgb)}`];
  if (res.emissive) {
    parts.push(`emissive=${fmtRgb(res.emissive)}`, `emissive_strength=${res.emissiveStrength ?? 2.2}`);
  }
  return {
    mat: `mat(${parts.join(', ')})`,
    material: res.material,
    grain: res.grain,
    edge: res.edge,
    partRole: res.role,
  };
}

function polyBounds(pts: [number, number][]) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, d: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
}

function sanitizePoly(pts: [number, number][], minEdge = 32): [number, number][] {
  const clean = cleanPolygonCCW(pts);
  if (clean.length < 3) return [];
  const out: [number, number][] = [clean[0]!];
  for (let i = 1; i < clean.length; i++) {
    const prev = out[out.length - 1]!;
    const cur = clean[i]!;
    if (Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) >= minEdge) out.push(cur);
  }
  if (out.length >= 2) {
    const first = out[0]!;
    const last = out[out.length - 1]!;
    if (Math.hypot(last[0] - first[0], last[1] - first[1]) < minEdge) out.pop();
  }
  return out.length >= 3 ? cleanPolygonCCW(out) : [];
}

function convexHull2d(pts: [number, number][]): [number, number][] {
  if (pts.length <= 3) return cleanPolygonCCW(pts);
  const sorted = [...pts].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return cleanPolygonCCW([...lower, ...upper]);
}

function polySignedArea(pts: [number, number][]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return 0.5 * s;
}

function pointToSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function isPointInsideWithMargin(pt: [number, number], poly: [number, number][], marginMm: number): boolean {
  const [px, py] = pt;
  let inside = false;
  let minEdge = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
    const d = pointToSegDist(px, py, xj, yj, xi, yi);
    if (d < minEdge) minEdge = d;
  }
  return inside && minEdge >= marginMm;
}

function expandPolyFromCentroid(pts: [number, number][], padMm: number): [number, number][] {
  if (pts.length < 3) return pts;
  const cx = pts.reduce((acc, p) => acc + p[0], 0) / pts.length;
  const cy = pts.reduce((acc, p) => acc + p[1], 0) / pts.length;
  return pts.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    const len = Math.hypot(dx, dy);
    if (len < 1e-3) return [x, y];
    return [mm(x + (dx / len) * padMm), mm(y + (dy / len) * padMm)];
  });
}

function insetPolyTowardCenter(pts: [number, number][], insetMm: number): [number, number][] {
  const b = polyBounds(pts);
  const sx = Math.max(0.5, (b.w - 2 * insetMm) / Math.max(100, b.w));
  const sy = Math.max(0.5, (b.d - 2 * insetMm) / Math.max(100, b.d));
  return pts.map(([x, y]) => [b.cx + (x - b.cx) * sx, b.cy + (y - b.cy) * sy]);
}

function circlePoly(r: number, segs = 24, cx = 0, cy = 0, cw = false): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const idx = cw ? segs - 1 - i : i;
    const a = (2 * Math.PI * idx) / segs;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function arcBandCentered(rOut: number, rIn: number, arcDeg: number, segs = 22): [number, number][] {
  const halfRad = (clamp(arcDeg, 25, 345) * Math.PI) / 360;
  const a0 = -Math.PI / 2 - halfRad;
  const a1 = -Math.PI / 2 + halfRad;
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  for (let i = 0; i <= segs; i++) {
    const a = a0 + ((a1 - a0) * i) / segs;
    outer.push([rOut * Math.cos(a), rOut * Math.sin(a)]);
  }
  for (let i = segs; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / segs;
    inner.push([rIn * Math.cos(a), rIn * Math.sin(a)]);
  }
  const merged = cleanPolygonCCW([...outer, ...inner]);
  const b = polyBounds(merged);
  return merged.map(([x, y]) => [x - b.cx, y - b.cy]);
}

/**
 * Calls local CUDA `vision-cad-worker` `POST /v1/extract-geometry` (MoGe-2 zero-template
 * deterministic 3D extractor). Returns `null` cleanly when offline or on Vercel.
 */
export async function requestMeasuredGeometryExtraction(
  imageDataUrl: string,
  signal?: AbortSignal,
): Promise<MeasuredBoothGeometry | null> {
  const workerUrl = process.env.VISION_CAD_WORKER_URL?.trim();
  if (!workerUrl) return null;
  try {
    const timeoutSig = AbortSignal.timeout(30_000);
    const sig =
      signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const res = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/extract-geometry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: sig,
      body: JSON.stringify({ imageDataUrl, maxSide: 640 }),
    });
    if (!res.ok) return null;
    const raw = await res.json();
    const parsed = MeasuredBoothGeometrySchema.safeParse(raw);
    if (!parsed.success) {
      console.warn('[moge2-3d-extract] schema mismatch:', parsed.error.issues[0]?.message);
      return null;
    }
    return parsed.data;
  } catch (err) {
    signal?.throwIfAborted();
    console.warn('[moge2-3d-extract] unreachable:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

function structureBBox(s: MeasuredBoothGeometry['structures'][number]) {
  if (s.kind === 'cylinder') {
    return {
      minX: s.cxMm - s.radiusMm,
      maxX: s.cxMm + s.radiusMm,
      minY: s.cyMm - s.radiusMm,
      maxY: s.cyMm + s.radiusMm,
      cx: s.cxMm,
      cy: s.cyMm,
      w: s.radiusMm * 2,
      d: s.radiusMm * 2,
    };
  }
  if (s.kind === 'elevation-wall') {
    const b = polyBounds(s.elevationPolyUZ);
    const rad = (s.yawDeg * Math.PI) / 180;
    const rw = Math.abs(b.w * Math.cos(rad)) + Math.abs(s.thicknessMm * Math.sin(rad));
    const rd = Math.abs(b.w * Math.sin(rad)) + Math.abs(s.thicknessMm * Math.cos(rad));
    return {
      minX: s.originMm[0] - rw / 2,
      maxX: s.originMm[0] + rw / 2,
      minY: s.originMm[1] - rd / 2,
      maxY: s.originMm[1] + rd / 2,
      cx: s.originMm[0],
      cy: s.originMm[1],
      w: rw,
      d: rd,
    };
  }
  return polyBounds(s.polygonMm);
}

/**
 * 3D Connectivity & Load-Path Solver (MuPDF `topology-graph.ts` analog):
 *   - Grounds every wall/counter/column flush on floorH (0.0 mm)
 *   - Snaps tall wall tops flush to flat-roof underside (0.0 mm)
 *   - Synthesizes subtle corner piers only when a flat-roof has zero load-bearing walls
 *   - Separates overlapping floor structures & overlapping suspended rings
 */
export function solveMeasuredGeometryConnectivity(input: MeasuredBoothGeometry): MeasuredBoothGeometry {
  const g = structuredClone(input);
  const { W, D } = g.overallMm;

  // Floor cleanup (keep thick enough to avoid Sculta THIN_WALL: wall_proxy >= 0.0050)
  const cleanFl = sanitizePoly(g.floor.polygonMm);
  if (cleanFl.length >= 3) g.floor.polygonMm = cleanFl;
  const minFlH = Math.max(46, Math.ceil(Math.max(W, D) / 110));
  g.floor.thicknessMm = g.floor.raisedPlinth
    ? roundMm(clamp(Math.max(g.floor.thicknessMm, minFlH, 132), 132, 200))
    : roundMm(clamp(Math.max(g.floor.thicknessMm, minFlH), 46, 108));
  const floorH = g.floor.thicknessMm;

  // Clamp floor-standing structures cleanly & snap bottoms flush to floorH
  const cleanedStructs: MeasuredBoothGeometry['structures'] = [];
  for (const s of g.structures) {
    s.zBottomMm = floorH;
    s.zTopMm = Math.max(floorH + 380, roundMm(s.zTopMm));
    if (s.kind === 'extruded-plan') {
      const cp = sanitizePoly(s.polygonMm);
      if (cp.length < 3) continue;
      const b = polyBounds(cp);
      if (Math.min(b.w, b.d) < 90 || Math.max(b.w, b.d) < 220) continue;
      s.polygonMm = cp;
    } else if (s.kind === 'elevation-wall') {
      const cp = sanitizePoly(s.elevationPolyUZ);
      if (cp.length < 4) continue;
      const b = polyBounds(cp);
      // Normalize bottom strictly to 0
      s.elevationPolyUZ = cp.map(([u, z]) => [u - b.cx, Math.max(0, z - b.minY)]);
      s.thicknessMm = Math.max(140, roundMm(s.thicknessMm));
    }
    cleanedStructs.push(s);
  }
  g.structures = cleanedStructs;

  // Snap flat-roof supports flush to roof underside using exact integer datum (zero GRAZING_GAP!)
  if (g.overhead.kind === 'flat-roof') {
    const cleanRoof = sanitizePoly(g.overhead.polygonMm);
    if (cleanRoof.length >= 3) g.overhead.polygonMm = cleanRoof;
    const roofZ = roundMm(g.overhead.zBottomMm);
    g.overhead.zBottomMm = roofZ;
    let supportCount = 0;
    for (const s of g.structures) {
      if (s.role === 'wall' && s.zTopMm >= roofZ - 550) {
        s.zTopMm = roofZ;
        if (s.kind === 'elevation-wall') {
          const eb = polyBounds(s.elevationPolyUZ);
          const scZ = (roofZ - floorH) / Math.max(100, eb.d);
          s.elevationPolyUZ = s.elevationPolyUZ.map(([u, z]) => [u, z * scZ]);
        }
        supportCount++;
      }
    }
    if (supportCount === 0) {
      const rb = polyBounds(g.overhead.polygonMm);
      for (const sx of [-0.34, 0.34]) {
        const px = roundMm(rb.cx + rb.w * sx);
        const py = roundMm(rb.cy + rb.d * 0.25);
        g.structures.push({
          kind: 'cylinder',
          role: 'wall',
          cxMm: px,
          cyMm: py,
          radiusMm: 160,
          zBottomMm: floorH,
          zTopMm: roofZ,
          colorRgb: g.overhead.colorRgb,
        });
      }
    }
  }

  // Normalize hollow gantry-frame & snap tall walls flush to its exact integer underside
  if (g.overhead.kind === 'gantry-frame') {
    let [x0, y0, x1, y1] = g.overhead.outerRectMm.map(roundMm) as [number, number, number, number];
    if (x0 > x1) [x0, x1] = [x1, x0];
    if (y0 > y1) [y0, y1] = [y1, y0];
    if (x1 - x0 < 1600) {
      const cx = roundMm((x0 + x1) / 2);
      x0 = cx - 800;
      x1 = cx + 800;
    }
    if (y1 - y0 < 1400) {
      const cy = roundMm((y0 + y1) / 2);
      y0 = cy - 700;
      y1 = cy + 700;
    }
    g.overhead.outerRectMm = [x0, y0, x1, y1];
    g.overhead.beamWidthMm = roundMm(clamp(g.overhead.beamWidthMm, 220, 520));
    g.overhead.beamHeightMm = roundMm(clamp(g.overhead.beamHeightMm, 200, 460));
    const roofZ = roundMm(g.overhead.zBottomMm);
    g.overhead.zBottomMm = roofZ;
    for (const s of g.structures) {
      if (s.role === 'wall' && (s.zTopMm >= roofZ - 550 || s.zTopMm > roofZ)) {
        s.zTopMm = roofZ;
        if (s.kind === 'elevation-wall') {
          const eb = polyBounds(s.elevationPolyUZ);
          const scZ = (roofZ - floorH) / Math.max(100, eb.d);
          s.elevationPolyUZ = s.elevationPolyUZ.map(([u, z]) => [u, z * scZ]);
        }
      }
    }
  }

  // Separate wave-sheet from ribs cleanly (every rib stays strictly >= 18 mm below sheet bottom!)
  if (g.overhead.kind === 'wave-sheet') {
    const sheetHalfT = g.overhead.thicknessMm / 2;
    g.overhead.ribs = g.overhead.ribs
      .map((rib) => ({
        ...rib,
        thicknessMm: Math.max(58, roundMm(rib.thicknessMm)),
        profileYZ: sanitizePoly(rib.profileYZ),
      }))
      .filter((r) => r.profileYZ.length >= 4);
    // Keep ribs safely bounded above floorH and clear of sheet underside
    const minSheetZ = Math.min(...g.overhead.grid3d.flat().map((p) => p[2])) - sheetHalfT;
    for (const rib of g.overhead.ribs) {
      const rb = polyBounds(rib.profileYZ);
      if (rb.maxY > minSheetZ + 220) {
        // Leave measured slope profile intact; verifyAndRepair trims only real B-Rep clashes!
      }
    }
  }

  // Separate overlapping suspended rings cleanly
  if (g.overhead.kind === 'hanging-rings') {
    const rings = [...g.overhead.rings].sort((a, b) => b.outerRadiusMm - a.outerRadiusMm);
    const kept: typeof rings = [];
    for (const r of rings) {
      r.zTopMm = Math.max(r.zBottomMm + 220, r.zTopMm);
      let ok = true;
      for (const prev of kept) {
        const zGap = Math.max(r.zBottomMm - prev.zTopMm, prev.zBottomMm - r.zTopMm);
        if (zGap >= 50) continue;
        const dist = Math.hypot(r.cxMm - prev.cxMm, r.cyMm - prev.cyMm);
        const pIn = prev.outerRadiusMm - prev.thicknessMm;
        const rIn = r.outerRadiusMm - r.thicknessMm;
        if (dist + r.outerRadiusMm + 60 <= pIn) continue;
        if (dist + prev.outerRadiusMm + 60 <= rIn) continue;
        if (dist >= r.outerRadiusMm + prev.outerRadiusMm + 60) continue;
        // Try nesting cleanly inside largest concentric ring
        if (r.arcDeg >= 345 && prev.arcDeg >= 345 && pIn - 120 >= 420) {
          r.cxMm = prev.cxMm;
          r.cyMm = prev.cyMm;
          r.outerRadiusMm = roundMm(Math.min(r.outerRadiusMm, pIn - 120));
        } else {
          // Shift vertically below previous ring
          const candTop = prev.zBottomMm - 95;
          const h = r.zTopMm - r.zBottomMm;
          if (candTop - h >= 2600) {
            r.zTopMm = candTop;
            r.zBottomMm = candTop - h;
          } else {
            ok = false;
          }
        }
      }
      if (ok) kept.push(r);
    }
    g.overhead.rings = kept;
  }

  // Separate overlapping counters from each other (gentle 2D nudge)
  for (let iter = 0; iter < 15; iter++) {
    let moved = false;
    for (let i = 0; i < g.structures.length; i++) {
      for (let j = i + 1; j < g.structures.length; j++) {
        const a = g.structures[i]!;
        const b = g.structures[j]!;
        const ba = structureBBox(a);
        const bb = structureBBox(b);
        const ox = ba.w / 2 + bb.w / 2 + 45 - Math.abs(bb.cx - ba.cx);
        const oy = ba.d / 2 + bb.d / 2 + 45 - Math.abs(bb.cy - ba.cy);
        if (ox <= 0 || oy <= 0) continue;
        // Nudge lower-priority counter away from wall
        if (a.role === 'wall' && b.role === 'wall') continue;
        const target = a.role === 'counter' ? a : b;
        const other = target === a ? b : a;
        const signX = target === a ? (ba.cx <= bb.cx ? -1 : 1) : (bb.cx <= ba.cx ? -1 : 1);
        const signY = target === a ? (ba.cy <= bb.cy ? -1 : 1) : (bb.cy <= ba.cy ? -1 : 1);
        const dx = ox <= oy ? signX * (ox + 10) : 0;
        const dy = ox > oy ? signY * (oy + 10) : 0;
        if (other && Math.abs(dx) + Math.abs(dy) < 900) {
          shiftStructure(target, dx, dy);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // Ensure floor polygon completely wraps ALL grounded structures & sweeping rib feet
  const groundedPts: [number, number][] = [];
  for (const s of g.structures) {
    if (s.kind === 'extruded-plan') {
      for (const p of s.polygonMm) groundedPts.push([p[0], p[1]]);
    } else if (s.kind === 'cylinder') {
      for (let k = 0; k < 8; k++) {
        const a = (2 * Math.PI * k) / 8;
        groundedPts.push([s.cxMm + s.radiusMm * Math.cos(a), s.cyMm + s.radiusMm * Math.sin(a)]);
      }
    } else if (s.kind === 'elevation-wall') {
      const eb = polyBounds(s.elevationPolyUZ);
      const rad = (s.yawDeg * Math.PI) / 180;
      const cr = Math.cos(rad);
      const sr = Math.sin(rad);
      const ht = s.thicknessMm / 2;
      for (const uu of [eb.minX, eb.maxX]) {
        for (const vv of [-ht, ht]) {
          groundedPts.push([
            s.originMm[0] + uu * cr - vv * sr,
            s.originMm[1] + uu * sr + vv * cr,
          ]);
        }
      }
    }
  }
  if (g.overhead.kind === 'wave-sheet') {
    for (const rib of g.overhead.ribs) {
      const rt = Math.max(60, roundMm(rib.thicknessMm)) / 2;
      for (const [yv, zv] of rib.profileYZ) {
        if (zv <= 120) {
          groundedPts.push([rib.xMm - rt, yv], [rib.xMm + rt, yv]);
        }
      }
    }
  } else if (g.overhead.kind === 'gantry-frame') {
    const [x0, y0, x1, y1] = g.overhead.outerRectMm;
    const bw = Math.min(roundMm(g.overhead.beamWidthMm), Math.floor(Math.min(x1 - x0, y1 - y0) * 0.25));
    for (const px of [x0, x0 + bw, x1 - bw, x1]) {
      for (const py of [y0, y0 + bw, y1 - bw, y1]) {
        groundedPts.push([px, py]);
      }
    }
  }
  if (groundedPts.length > 0 && g.floor.polygonMm.length >= 3) {
    const needsExpand = groundedPts.some((p) => !isPointInsideWithMargin(p, g.floor.polygonMm, 80));
    if (needsExpand) {
      const hull = convexHull2d([...g.floor.polygonMm, ...groundedPts]);
      if (hull.length >= 3) {
        const padded = expandPolyFromCentroid(hull, 150);
        const pb = polyBounds(padded);
        const area = Math.abs(polySignedArea(padded));
        if (pb.w > 200 && pb.d > 200 && area / (pb.w * pb.d) >= 0.87) {
          g.floor.polygonMm = [
            [mm(pb.minX), mm(pb.minY)],
            [mm(pb.maxX), mm(pb.minY)],
            [mm(pb.maxX), mm(pb.maxY)],
            [mm(pb.minX), mm(pb.maxY)],
          ];
        } else {
          g.floor.polygonMm = padded;
        }
      }
    }
  }
  const finalFloorB = polyBounds(g.floor.polygonMm);
  g.overallMm.W = roundMm(Math.max(g.overallMm.W, finalFloorB.w));
  g.overallMm.D = roundMm(Math.max(g.overallMm.D, finalFloorB.d));

  // Normalize LED tube radius so THIN_WALL lint never fires on large booths (>= 44 mm on 9 m)
  const minTubeR = Math.ceil(Math.max(g.overallMm.W, g.overallMm.D) / 205);
  g.ledTubes = g.ledTubes.map((lt) => ({
    ...lt,
    radiusMm: roundMm(clamp(Math.max(lt.radiusMm, minTubeR), 36, 58)),
  }));

  return g;
}

function shiftStructure(s: MeasuredBoothGeometry['structures'][number], dx: number, dy: number) {
  if (s.kind === 'cylinder') {
    s.cxMm += dx;
    s.cyMm += dy;
  } else if (s.kind === 'elevation-wall') {
    s.originMm = [s.originMm[0] + dx, s.originMm[1] + dy];
  } else {
    s.polygonMm = s.polygonMm.map(([x, y]) => [x + dx, y + dy]);
  }
}

/** Compiles measured 3D geometry directly into an editable Sculta-Pipe v0.4.6 script! */
export function compileMeasuredGeometryToSculta(
  g: MeasuredBoothGeometry,
  opts?: { skipPostIndices?: Set<number> },
): {
  script: string;
  scriptWithoutOpenings: string;
  params: { W: number; D: number; H: number };
  sceneSpec: BoothReconstructionSpec;
  notes: string[];
  partOwners: Map<string, string>;
} {
  const { W, D, H } = g.overallMm;
  const partOwners = new Map<string, string>();
  const lines: string[] = [
    `# @assembly type=booth | division=10-Specialties-Booth | engine=moge2-3d-vector-extractor | title=Measured 3D Booth`,
    'units("mm")',
    `W = ${roundMm(W)}`,
    `D = ${roundMm(D)}`,
    `H = ${roundMm(H)}`,
    `# Zero-template deterministic 3D geometry extracted directly from MoGe-2 points + normals.`,
  ];

  const usedNames = new Set<string>();
  const uniq = (raw: string) => {
    const s = raw.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 22) || 'part';
    if (!usedNames.has(s)) {
      usedNames.add(s);
      return s;
    }
    let k = 2;
    while (usedNames.has(`${s}_${k}`)) k++;
    const p = `${s}_${k}`;
    usedNames.add(p);
    return p;
  };

  const pushPart = (
    nameRaw: string,
    ownerId: string,
    meta: ReturnType<typeof matExpr>,
    geom: string,
    groupName: string,
    extraAnn?: string,
  ) => {
    const name = uniq(nameRaw);
    partOwners.set(name, ownerId);
    const ann = extraAnn ? ` | ${extraAnn}` : '';
    lines.push(
      `# @part ${name} | role=${meta.partRole} | grain=${meta.grain} | edge=${meta.edge} | material=${meta.material}${ann}`,
    );
    lines.push(`${name} = ${geom} | ${meta.mat} | group("${groupName}")`);
  };

  // 1. Floor Slab / Raised Plinth (measured contour!)
  const fl = g.floor;
  const flMat = matExpr(fl.colorRgb, 'floor');
  if (fl.raisedPlinth && fl.thicknessMm >= 120) {
    const deckT = Math.min(68, Math.max(58, roundMm(fl.thicknessMm * 0.46)));
    const plinthH = fl.thicknessMm - deckT;
    const corePoly = insetPolyTowardCenter(fl.polygonMm, 56);
    const plinthMat = fl.perimeterLed
      ? matExpr([1.0, 0.92, 0.74], 'led')
      : matExpr([0.2, 0.2, 0.22], 'pedestal');
    pushPart('floor_plinth', 'floor', plinthMat, `extrude2d(${fmtPoly(corePoly)}, 0, ${plinthH})`, 'booth/floor');
    pushPart('floor_slab', 'floor', flMat, `extrude2d(${fmtPoly(fl.polygonMm)}, ${plinthH}, ${fl.thicknessMm})`, 'booth/floor');
  } else {
    pushPart('floor_slab', 'floor', flMat, `extrude2d(${fmtPoly(fl.polygonMm)}, 0, ${fl.thicknessMm})`, 'booth/floor');
  }

  // 2. Overhead (zero-template measured geometry!)
  if (g.overhead.kind === 'wave-sheet') {
    const ohMat = matExpr(g.overhead.colorRgb, 'overhead');
    const gridExpr = `[${g.overhead.grid3d.map((row) => fmtPts3(row)).join(',')}]`;
    pushPart(
      'canopy_wave',
      'overhead_wave',
      ohMat,
      `sheet(${gridExpr}, t=${roundMm(g.overhead.thicknessMm)})`,
      'booth/canopy',
      'support=suspended',
    );
    g.overhead.ribs.forEach((rib, i) => {
      const rMat = matExpr(rib.colorRgb, 'column');
      const rt = Math.max(60, roundMm(rib.thicknessMm));
      pushPart(
        `canopy_rib_${i + 1}`,
        `rib_${i}`,
        rMat,
        `extrude2d(${fmtPoly(rib.profileYZ)}, ${mm(-rt / 2)}, ${mm(rt / 2)}) | rot(90, 0, 90) | move(${mm(rib.xMm)}, 0, 0) | align(z, min, ${mm(g.floor.thicknessMm)})`,
        'booth/canopy',
      );
    });
  } else if (g.overhead.kind === 'flat-roof') {
    const roofOh = g.overhead;
    const ohMat = matExpr(roofOh.colorRgb, 'overhead');
    const rb = polyBounds(roofOh.polygonMm);
    const holes: string[] = [];
    const rimLeds: Array<{ cxMm: number; cyMm: number; radiusMm: number }> = [];
    for (const co of roofOh.cutouts) {
      if (
        co.cxMm - co.radiusMm - 180 > rb.minX &&
        co.cxMm + co.radiusMm + 180 < rb.maxX &&
        co.cyMm - co.radiusMm - 180 > rb.minY &&
        co.cyMm + co.radiusMm + 180 < rb.maxY
      ) {
        holes.push(fmtPoly(circlePoly(co.radiusMm, 24, co.cxMm, co.cyMm, true)));
        if (co.rimLed !== false) rimLeds.push(co);
      }
    }
    const roofZ = roundMm(roofOh.zBottomMm);
    const holeStr = holes.length ? `, holes=[${holes.join(', ')}]` : '';
    pushPart(
      'roof_slab',
      'overhead_roof',
      ohMat,
      `extrude2d(${fmtPoly(roofOh.polygonMm)}, ${roofZ}, ${roundMm(roofZ + roofOh.thicknessMm)}${holeStr})`,
      'booth/roof',
    );
    const ledMat = matExpr(roofOh.ledColorRgb ?? [1, 0.92, 0.72], 'led');
    rimLeds.forEach((rl, i) => {
      const oOut = circlePoly(rl.radiusMm, 24, rl.cxMm, rl.cyMm, false);
      const oIn = circlePoly(Math.max(80, rl.radiusMm - 36), 24, rl.cxMm, rl.cyMm, true);
      pushPart(
        `roof_ocled_${i + 1}`,
        `ocled_${i}`,
        ledMat,
        `extrude2d(${fmtPoly(oOut)}, 0, 38, holes=[${fmtPoly(oIn)}]) | align(z, min, ${roofZ + 8})`,
        'booth/lighting',
      );
    });
  } else if (g.overhead.kind === 'gantry-frame') {
    const [x0, y0, x1, y1] = g.overhead.outerRectMm.map(roundMm) as [number, number, number, number];
    const bw = Math.min(roundMm(g.overhead.beamWidthMm), Math.floor(Math.min(x1 - x0, y1 - y0) * 0.25));
    const roofZ = roundMm(g.overhead.zBottomMm);
    const roofTop = roundMm(roofZ + g.overhead.beamHeightMm);
    const gMat = matExpr(g.overhead.colorRgb, 'overhead');
    const outer: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const innerCW: [number, number][] = [[x0 + bw, y0 + bw], [x0 + bw, y1 - bw], [x1 - bw, y1 - bw], [x1 - bw, y0 + bw]];
    pushPart(
      'gantry_beam',
      'overhead_gantry',
      gMat,
      `extrude2d(${fmtPoly(outer)}, ${roofZ}, ${roofTop}, holes=[${fmtPoly(innerCW)}])`,
      'booth/overhead',
    );
    if (g.overhead.cornerPosts !== false && roofZ > g.floor.thicknessMm + 300) {
      const postRects: Array<[number, number, number, number]> = [
        [x0, y0, x0 + bw, y0 + bw],
        [x1 - bw, y0, x1, y0 + bw],
        [x1 - bw, y1 - bw, x1, y1],
        [x0, y1 - bw, x0 + bw, y1],
      ];
      const postMat = matExpr(g.overhead.colorRgb, 'column');
      const sBoxes = g.structures.map((s) => structureBBox(s));
      postRects.forEach(([px0, py0, px1, py1], idx) => {
        if (opts?.skipPostIndices?.has(idx)) return;
        const overlaps = sBoxes.some(
          (b) => px1 + 20 > b.minX && px0 - 20 < b.maxX && py1 + 20 > b.minY && py0 - 20 < b.maxY,
        );
        if (overlaps) return;
        const pPoly: [number, number][] = [[px0, py0], [px1, py0], [px1, py1], [px0, py1]];
        pushPart(
          `gantry_post_${idx + 1}`,
          `gpost_${idx}`,
          postMat,
          `extrude2d(${fmtPoly(pPoly)}, ${roundMm(g.floor.thicknessMm)}, ${roofZ})`,
          'booth/structure',
        );
      });
    }
  } else if (g.overhead.kind === 'hanging-rings') {
    g.overhead.rings.forEach((r, i) => {
      const rMat = matExpr(r.colorRgb, 'overhead');
      const rOut = roundMm(r.outerRadiusMm);
      const rIn = Math.max(120, rOut - Math.max(58, roundMm(r.thicknessMm)));
      const h = Math.max(200, roundMm(r.zTopMm - r.zBottomMm));
      if (r.arcDeg >= 345) {
        pushPart(
          `hang_ring_${i + 1}`,
          `ring_${i}`,
          rMat,
          `pipe(${rOut}, ${rIn}, ${h}) | move(${mm(r.cxMm)}, ${mm(r.cyMm)}, 0) | align(z, min, ${mm(r.zBottomMm)})`,
          'booth/overhead',
          'support=suspended',
        );
        if (r.ledBottom) {
          const ledMat = matExpr([1, 0.91, 0.72], 'led');
          pushPart(
            `hang_ring_led_${i + 1}`,
            `ring_${i}`,
            ledMat,
            `pipe(${Math.max(rIn + 64, rOut - 6)}, ${Math.max(100, Math.min(rIn + 6, rOut - 66))}, 44) | move(${mm(r.cxMm)}, ${mm(r.cyMm)}, 0) | align(z, max, ${mm(r.zBottomMm)})`,
            'booth/lighting',
            'support=suspended',
          );
        }
      } else {
        const poly = arcBandCentered(rOut, rIn, r.arcDeg, 22);
        pushPart(
          `hang_arc_${i + 1}`,
          `ring_${i}`,
          rMat,
          `extrude2d(${fmtPoly(poly)}, 0, ${h}) | rot(0, 0, ${mm(r.yawDeg)}) | move(${mm(r.cxMm)}, ${mm(r.cyMm)}, 0) | align(z, min, ${mm(r.zBottomMm)})`,
          'booth/overhead',
          'support=suspended',
        );
      }
    });
  }

  // 3. Grounded Vertical Walls, Arches, Columns & Counters (measured silhouettes!)
  g.structures.forEach((s, i) => {
    const owner = `struct_${i}`;
    if (s.kind === 'cylinder') {
      const m = matExpr(s.colorRgb, s.role === 'counter' ? 'pedestal' : 'column');
      const h = Math.max(260, roundMm(s.zTopMm - s.zBottomMm));
      pushPart(
        `${s.role}_cyl_${i + 1}`,
        owner,
        m,
        `cyl(${roundMm(s.radiusMm)}, ${h}) | move(${mm(s.cxMm)}, ${mm(s.cyMm)}, 0) | align(z, min, ${mm(s.zBottomMm)})`,
        s.role === 'counter' ? 'booth/display' : 'booth/structure',
      );
      if (s.hasFoliageAbove && (s.foliageHeightMm ?? 0) > 400) {
        const trunkMat = matExpr([0.36, 0.27, 0.19], 'column');
        const folMat = matExpr(s.foliageColorRgb ?? [0.31, 0.42, 0.25], 'wall');
        const th = clamp(roundMm((s.foliageHeightMm ?? 2200) * 0.6), 900, 2200);
        pushPart(
          `planter_trk_${i + 1}`,
          owner,
          trunkMat,
          `cone(95, 52, ${th}) | move(${mm(s.cxMm)}, ${mm(s.cyMm)}, 0) | align(z, min, ${mm(s.zTopMm)})`,
          'booth/decor',
        );
        const cr = clamp(roundMm(s.radiusMm * 0.85), 280, 560);
        const sz1 = Number(clamp((cr * 0.72) / (cr * 2), 0.28, 0.72).toFixed(4));
        pushPart(
          `planter_crn_${i + 1}`,
          owner,
          folMat,
          `sphere(${cr}) | scale(1.0, 1.0, ${sz1}) | move(${mm(s.cxMm)}, ${mm(s.cyMm)}, 0) | align(z, min, ${mm(s.zTopMm + th)})`,
          'booth/decor',
        );
      }
      return;
    }

    if (s.kind === 'elevation-wall') {
      const m = matExpr(s.colorRgb, 'wall');
      const t = roundMm(s.thicknessMm);
      pushPart(
        `arch_wall_${i + 1}`,
        owner,
        m,
        `extrude2d(${fmtPoly(s.elevationPolyUZ)}, ${mm(-t / 2)}, ${mm(t / 2)}) | rot(90, 0, ${mm(s.yawDeg)}) | move(${mm(s.originMm[0])}, ${mm(s.originMm[1])}, 0) | align(z, min, ${mm(s.zBottomMm)})`,
        'booth/portal',
      );
      return;
    }

    // extruded-plan (counter or wall!)
    const h = Math.max(300, roundMm(s.zTopMm - s.zBottomMm));
    if (s.role === 'counter') {
      const kickH = s.baseLed ? 72 : 56;
      const topH = 42;
      const bodyH = Math.max(180, h - kickH - topH);
      const kickMat = s.baseLed ? matExpr([1, 0.94, 0.8], 'led') : matExpr([0.16, 0.16, 0.18], 'pedestal');
      const bodyMat = matExpr(s.colorRgb, 'counter');
      const topMat = matExpr(s.topColorRgb ?? [0.94, 0.92, 0.89], 'counter');
      const kickPoly = insetPolyTowardCenter(s.polygonMm, 38);
      pushPart(`ctr_kick_${i + 1}`, owner, kickMat, `extrude2d(${fmtPoly(kickPoly)}, ${mm(s.zBottomMm)}, ${mm(s.zBottomMm + kickH)})`, 'booth/furniture');
      pushPart(`ctr_body_${i + 1}`, owner, bodyMat, `extrude2d(${fmtPoly(s.polygonMm)}, ${mm(s.zBottomMm + kickH)}, ${mm(s.zBottomMm + kickH + bodyH)})`, 'booth/furniture');
      pushPart(`ctr_top_${i + 1}`, owner, topMat, `extrude2d(${fmtPoly(s.polygonMm)}, ${mm(s.zBottomMm + kickH + bodyH)}, ${mm(s.zTopMm)})`, 'booth/furniture');
    } else {
      const bodyMat = matExpr(s.colorRgb, 'wall');
      const hasHdr =
        s.headerColorRgb &&
        deltaERgb(
          [s.colorRgb[0] * 255, s.colorRgb[1] * 255, s.colorRgb[2] * 255],
          [s.headerColorRgb[0] * 255, s.headerColorRgb[1] * 255, s.headerColorRgb[2] * 255],
        ) > 16;
      const hdrH = hasHdr ? Math.min(340, Math.round(h * 0.16)) : 0;
      const bodyH = h - hdrH;
      pushPart(`wall_${i + 1}`, owner, bodyMat, `extrude2d(${fmtPoly(s.polygonMm)}, ${mm(s.zBottomMm)}, ${mm(s.zBottomMm + bodyH)})`, 'booth/partition');
      if (hasHdr && s.headerColorRgb) {
        const hdrMat = matExpr(s.headerColorRgb, 'overhead');
        pushPart(`wall_hdr_${i + 1}`, owner, hdrMat, `extrude2d(${fmtPoly(s.polygonMm)}, ${mm(s.zBottomMm + bodyH)}, ${mm(s.zTopMm)})`, 'booth/signage');
      }
    }
  });

  // 4. Glowing 3D Rim LED Tubes (split long runs into <= 3.1 m segments to keep aspect < 45:1!)
  g.ledTubes.forEach((lt, i) => {
    const lMat = matExpr(lt.colorRgb, 'led');
    const r = roundMm(lt.radiusMm);
    const pts = lt.points3d;
    let totalLen = 0;
    for (let k = 1; k < pts.length; k++) {
      totalLen += Math.hypot(
        pts[k]![0] - pts[k - 1]![0],
        pts[k]![1] - pts[k - 1]![1],
        pts[k]![2] - pts[k - 1]![2],
      );
    }
    const maxSegLen = Math.max(1800, r * 68);
    if (totalLen > maxSegLen && pts.length >= 4) {
      const nSeg = Math.min(4, Math.ceil(totalLen / maxSegLen));
      for (let s = 0; s < nSeg; s++) {
        const i0 = Math.floor((s * (pts.length - 1)) / nSeg);
        const i1 = Math.floor(((s + 1) * (pts.length - 1)) / nSeg);
        const slice = pts.slice(i0, i1 + 1).map((p) => [...p] as [number, number, number]);
        if (slice.length < 2) continue;
        // Trim endpoint slightly toward interior when adjacent segments meet (avoids joint clash!)
        if (s > 0) {
          const a = slice[0]!;
          const b = slice[1]!;
          const d = Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
          const trim = Math.min(55, d * 0.12);
          slice[0] = [a[0] + ((b[0] - a[0]) / d) * trim, a[1] + ((b[1] - a[1]) / d) * trim, a[2] + ((b[2] - a[2]) / d) * trim];
        }
        if (s < nSeg - 1) {
          const a = slice[slice.length - 1]!;
          const b = slice[slice.length - 2]!;
          const d = Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
          const trim = Math.min(55, d * 0.12);
          slice[slice.length - 1] = [a[0] + ((b[0] - a[0]) / d) * trim, a[1] + ((b[1] - a[1]) / d) * trim, a[2] + ((b[2] - a[2]) / d) * trim];
        }
        pushPart(
          `led_tube_${i + 1}_${s + 1}`,
          `tube_${i}`,
          lMat,
          `tube(${fmtPts3(slice)}, r=${r})`,
          'booth/lighting',
          lt.suspended ? 'support=suspended' : undefined,
        );
      }
    } else {
      pushPart(
        `led_tube_${i + 1}`,
        `tube_${i}`,
        lMat,
        `tube(${fmtPts3(pts)}, r=${r})`,
        'booth/lighting',
        lt.suspended ? 'support=suspended' : undefined,
      );
    }
  });

  const script = lines.join('\n') + '\n';
  const topo =
    g.overhead.kind === 'hanging-rings'
      ? 'open-island'
      : g.overhead.kind === 'wave-sheet' || g.overhead.kind === 'gantry-frame'
        ? 'canopy-pavilion'
        : g.overhead.kind === 'flat-roof'
          ? 'sculpted-shell'
          : 'inline-alcove';

  const notes = [
    `Extracted directly from MoGe-2 3D cloud (${g.engine}${g.cudaName ? ` on ${g.cudaName}` : ''}, ${g.elapsedMs ?? 0} ms).`,
    `Overhead mode: ${g.overhead.kind} (normals: H=${g.normalStats?.horizFrac ?? 0}, S=${g.normalStats?.slopedFrac ?? 0}, V=${g.normalStats?.vertFrac ?? 0}).`,
    `Recovered ${g.structures.length} grounded structure(s), ${g.ledTubes.length} 3D LED tube(s), size ${roundMm(W)}×${roundMm(D)}×${roundMm(H)} mm.`,
  ];

  const sceneSpec: BoothReconstructionSpec = {
    topology: topo,
    topologyConfidence: 0.92,
    cameraYawDeg: roundMm(g.cameraYawDeg ?? 0),
    sizeMm: { W: roundMm(W), D: roundMm(D), H: roundMm(H) },
    floorSlabHeightMm: g.floor.thicknessMm,
    openAirMidFrac: g.overhead.kind === 'hanging-rings' ? 0.52 : 0.22,
    overheadDetachedFrac: g.overhead.kind === 'hanging-rings' ? 0.65 : 0,
    paletteBands: {
      overhead:
        g.overhead.kind === 'wave-sheet' || g.overhead.kind === 'flat-roof' || g.overhead.kind === 'gantry-frame'
          ? g.overhead.colorRgb
          : g.overhead.kind === 'hanging-rings'
            ? g.overhead.rings[0]!.colorRgb
            : [0.2, 0.2, 0.22],
      mid: g.structures.find((s) => s.role === 'wall')?.colorRgb ?? [0.76, 0.72, 0.66],
      lower: g.structures.find((s) => s.role === 'counter')?.colorRgb ?? [0.5, 0.48, 0.44],
      floor: g.floor.colorRgb,
    },
    components: [],
    usedRawDepth: true,
    clutteredBackground: true,
    notes,
    promptEvidenceSummary: notes.join('\n'),
  };

  return { script, scriptWithoutOpenings: script, params: { W: roundMm(W), D: roundMm(D), H: roundMm(H) }, sceneSpec, notes, partOwners };
}

export interface MeasuredVerifyCompileResult {
  ok: boolean;
  clashCount: number;
  verified?: boolean;
  contacts: Array<{ a: string; b: string; kind: string; allowedJoint?: boolean }>;
  unsupportedParts?: string[];
  error?: string;
}

/**
 * Live B-Rep verification & bounded auto-repair gate for measured 3D geometry:
 * removes or nudges conflicting ribs/structures/tubes so `ok === true` & `clashCount === 0`!
 */
export async function verifyAndRepairMeasuredGeometry(
  input: MeasuredBoothGeometry,
  compileFn: (script: string) => Promise<MeasuredVerifyCompileResult | null>,
  opts: { maxPasses?: number; onStatus?: (msg: string) => void } = {},
): Promise<{
  geometry: MeasuredBoothGeometry;
  compiled: ReturnType<typeof compileMeasuredGeometryToSculta>;
  repairsApplied: number;
  verified: boolean;
  clashCount: number;
}> {
  const maxPasses = opts.maxPasses ?? 3;
  let current = structuredClone(input);
  const skipPostIndices = new Set<number>();
  let compiled = compileMeasuredGeometryToSculta(current, { skipPostIndices });
  let repairsApplied = 0;

  for (let pass = 0; pass <= maxPasses; pass++) {
    opts.onStatus?.(
      pass === 0 ? 'Verifying 0-clash B-Rep CAD in Sculta…' : `Auto-resolving measured overlap (pass ${pass}/${maxPasses})…`,
    );
    const res = await compileFn(compiled.script);
    if (!res) {
      return { geometry: current, compiled, repairsApplied, verified: false, clashCount: 0 };
    }
    const bad = res.contacts.filter((c) => c.kind === 'Intersecting' && !c.allowedJoint);
    const unsup = res.unsupportedParts ?? [];
    if (res.ok && res.clashCount === 0 && bad.length === 0 && unsup.length === 0) {
      return { geometry: current, compiled, repairsApplied, verified: res.verified !== false, clashCount: 0 };
    }
    if (pass === maxPasses) {
      return { geometry: current, compiled, repairsApplied, verified: res.ok && res.clashCount === 0 && unsup.length === 0, clashCount: res.clashCount };
    }

    let changed = false;
    const dropStructIdx = new Set<number>();
    const dropRibIdx = new Set<number>();
    const dropTubeIdx = new Set<number>();

    const markOwnerDrop = (owner?: string) => {
      if (!owner) return false;
      if (owner.startsWith('rib_')) {
        dropRibIdx.add(Number(owner.slice(4)));
        return true;
      }
      if (owner.startsWith('tube_')) {
        dropTubeIdx.add(Number(owner.slice(5)));
        return true;
      }
      if (owner.startsWith('gpost_')) {
        skipPostIndices.add(Number(owner.slice(6)));
        return true;
      }
      if (owner.startsWith('struct_')) {
        dropStructIdx.add(Number(owner.slice(7)));
        return true;
      }
      return false;
    };

    if (!res.ok) {
      // If wave-sheet failed compile, drop sheet or ribs cleanly
      if (current.overhead.kind === 'wave-sheet') {
        if (current.overhead.ribs.length > 0 && /rib/i.test(res.error ?? '')) {
          current.overhead.ribs = [];
          changed = true;
        } else {
          current.overhead = { kind: 'none' };
          changed = true;
        }
      } else if (current.structures.length > 1) {
        current.structures.pop();
        changed = true;
      }
    } else {
      for (const c of bad) {
        const oa = compiled.partOwners.get(c.a);
        const ob = compiled.partOwners.get(c.b);
        if (!oa || !ob || oa === ob) continue;
        // Prefer dropping tubes -> colliding counter -> colliding wall -> colliding rib
        if (oa.startsWith('tube_') || ob.startsWith('tube_')) {
          changed = markOwnerDrop(oa.startsWith('tube_') ? oa : ob) || changed;
        } else if (oa === 'overhead_wave' && ob.startsWith('rib_')) {
          // Scale colliding rib height gently toward 0 (bottom stays pinned flush on floorH!)
          const idx = Number(ob.slice(4));
          if (pass < 2 && pass < maxPasses && current.overhead.kind === 'wave-sheet' && current.overhead.ribs[idx]) {
            const rib = current.overhead.ribs[idx]!;
            const b = polyBounds(rib.profileYZ);
            rib.profileYZ = rib.profileYZ.map(([y, z]) => [y, b.minY + (z - b.minY) * 0.86]);
            changed = true;
          } else {
            changed = markOwnerDrop(ob) || changed;
          }
        } else if (ob === 'overhead_wave' && oa.startsWith('rib_')) {
          const idx = Number(oa.slice(4));
          if (pass < 2 && pass < maxPasses && current.overhead.kind === 'wave-sheet' && current.overhead.ribs[idx]) {
            const rib = current.overhead.ribs[idx]!;
            const b = polyBounds(rib.profileYZ);
            rib.profileYZ = rib.profileYZ.map(([y, z]) => [y, b.minY + (z - b.minY) * 0.86]);
            changed = true;
          } else {
            changed = markOwnerDrop(oa) || changed;
          }
        } else if (oa.startsWith('struct_') && ob.startsWith('struct_')) {
          const ia = Number(oa.slice(7));
          const ib = Number(ob.slice(7));
          const sa = current.structures[ia];
          const sb = current.structures[ib];
          if (sa && sb) {
            const drop = sa.role === 'counter' ? ia : ib;
            if (pass === 0 && sa.role === 'counter') {
              shiftStructure(sa, 0, -240);
            } else {
              dropStructIdx.add(drop);
            }
            changed = true;
          }
        } else {
          changed = markOwnerDrop(ob.startsWith('struct_') ? ob : oa) || changed;
        }
      }
      for (const u of unsup) {
        const own = compiled.partOwners.get(u);
        if (own && !own.startsWith('ring_') && own !== 'overhead_wave') {
          changed = markOwnerDrop(own) || changed;
        }
      }
    }

    if (!changed) break;
    if (dropStructIdx.size > 0) {
      current.structures = current.structures.filter((_, idx) => !dropStructIdx.has(idx));
    }
    if (dropRibIdx.size > 0 && current.overhead.kind === 'wave-sheet') {
      current.overhead.ribs = current.overhead.ribs.filter((_, idx) => !dropRibIdx.has(idx));
    }
    if (dropTubeIdx.size > 0) {
      current.ledTubes = current.ledTubes.filter((_, idx) => !dropTubeIdx.has(idx));
    }
    repairsApplied++;
    compiled = compileMeasuredGeometryToSculta(current, { skipPostIndices });
  }

  return { geometry: current, compiled, repairsApplied, verified: false, clashCount: 0 };
}

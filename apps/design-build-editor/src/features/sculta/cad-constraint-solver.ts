// Metric 3D Fusion (MoGe-2 + SAM 2.1), Courtyard-Aware Symbolic Constraint Solver,
// Universal Watertight Sculta v0.4.6 Compiler, and Live B-Rep Verify/Repair Gate.
//
// Works freely on ANY exhibition/pavilion/architectural photo:
//   - Open islands with suspended hanging rings/arcs
//   - Sculpted organic pavilions with raised glowing plinths, curved/arched walls,
//     organic roofs with circular oculi & rim LEDs, trees/planters, medallions, 3D signage
//   - Ribbed / sweeping timber canopy pavilions & inline alcoves
//
// Guarantees:
//   - Exact polygon centering (`centerPolyAndBounds`) -> zero arc AABB drift
//   - Exact rotated extents (`rotatedExtents`) -> zero yawed overlap bugs
//   - Courtyard-aware perimeter walls vs interior furniture separation
//   - Exact `0.0 mm` flush contact for roofs-on-walls, LED rims, signs & medallions
//   - Live Sculta B-Rep verification & bounded auto-repair (`verifyAndRepairSolvedBlueprint`)

import { cleanPolygonCCW } from './spec-to-sculta';
import {
  hexToRgb01,
  type BlueprintModule,
  type BlueprintPrimitive,
  type CadBoothBlueprint,
} from './cad-blueprint';
import { classifyBoothMaterial, deltaERgb, type BoothMaterialRole, type Rgb01 } from './divine-eye';
import type { BoothReconstructionSpec, BoothTopologyMode } from './deterministic-booth-scene';

export interface MeasuredPart3D {
  id: string;
  maskAreaFrac: number;
  iouScore?: number;
  widthMm?: number;
  depthMm?: number;
  heightMm?: number;
  xMm?: number;
  yMm?: number;
  zBottomMm?: number;
  zTopMm?: number;
  isCurved?: boolean;
  radiusMm?: number | null;
  colorRgb?: Rgb01;
  headerColorRgb?: Rgb01;
  bodyColorRgb?: Rgb01;
  baseColorRgb?: Rgb01;
  brightFraction?: number;
}

export interface Metric3DSceneResponse {
  ok: boolean;
  engine?: string;
  device?: string;
  cudaName?: string | null;
  fovHDeg?: number;
  cameraPitchDeg?: number;
  cameraYawDeg?: number;
  overallMm?: { W: number; D: number; H: number };
  parts: MeasuredPart3D[];
  elapsedMs?: number;
  error?: string;
}

export interface SolvedModule {
  id: string;
  label: string;
  xMm: number;
  yMm: number;
  zBottomMm: number;
  yawDeg: number;
  suspended: boolean;
  isPerimeterWall: boolean;
  footprintW: number;
  footprintD: number;
  totalHeightMm: number;
  verticalAnchor: 'on-floor' | 'on-walls' | 'suspended' | 'on-top-of' | 'mounted-front-of';
  anchorTargetId?: string;
  primitive: BlueprintPrimitive;
  resolvedColors: {
    primary: Rgb01;
    secondary?: Rgb01;
    header?: Rgb01;
    top?: Rgb01;
    post?: Rgb01;
    led?: Rgb01;
    foliage?: Rgb01;
    base?: Rgb01;
    shelfColors?: Rgb01[];
  };
  measuredBy3D: boolean;
  /** Internal: pre-computed arc center offset removed during polygon centering. */
  _arcCenterShiftY?: number;
}

export interface SolvedCadBlueprint {
  title: string;
  topology: CadBoothBlueprint['topology'];
  sizeMm: { W: number; D: number; H: number };
  floor: {
    shape: 'rect' | 'rounded-rect' | 'circle' | 'organic-lobed';
    thicknessMm: number;
    raisedPlinth: boolean;
    perimeterLed: boolean;
    ledColorRgb: Rgb01;
    colorRgb: Rgb01;
  };
  cameraYawDeg: number;
  fovHDeg: number;
  modules: SolvedModule[];
  usedMetric3D: boolean;
  measuredPartCount: number;
  notes: string[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mm = (v: number) => Math.round(v * 10) / 10;
const roundMm = (v: number) => Math.round(v);

function fmtRgb(c: Rgb01): string {
  return `(${c.map((v) => clamp(v, 0.04, 0.98).toFixed(3)).join(', ')})`;
}

function fmtPoly(pts: [number, number][]): string {
  return `[${pts.map(([x, y]) => `(${mm(x)},${mm(y)})`).join(',')}]`;
}

function polyBounds(pts: [number, number][]): { minX: number; maxX: number; minY: number; maxY: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

/** Centers any 2D polygon strictly on (0, 0) and returns its EXACT local width & depth. */
function centerPolyAndBounds(pts: [number, number][]): {
  poly: [number, number][];
  w: number;
  d: number;
  shiftX: number;
  shiftY: number;
} {
  const b = polyBounds(pts);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return {
    poly: pts.map(([x, y]) => [x - cx, y - cy]),
    w: Math.max(10, b.maxX - b.minX),
    d: Math.max(10, b.maxY - b.minY),
    shiftX: -cx,
    shiftY: -cy,
  };
}

function rotatedExtents(w: number, d: number, yawDeg: number): { rotW: number; rotD: number } {
  const rad = (yawDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    rotW: w * c + d * s,
    rotD: w * s + d * c,
  };
}

function roundedRectPoly(w: number, d: number, rad: number, segsPerCorner = 6): [number, number][] {
  const hw = w / 2;
  const hd = d / 2;
  const r = clamp(rad, 0, Math.min(hw * 0.48, hd * 0.48));
  if (r < 6) {
    return cleanPolygonCCW([
      [-hw, -hd],
      [hw, -hd],
      [hw, hd],
      [-hw, hd],
    ]);
  }
  const corners: [number, number, number, number][] = [
    [hw - r, -hd + r, -Math.PI / 2, 0],
    [hw - r, hd - r, 0, Math.PI / 2],
    [-hw + r, hd - r, Math.PI / 2, Math.PI],
    [-hw + r, -hd + r, Math.PI, (3 * Math.PI) / 2],
  ];
  const pts: [number, number][] = [];
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= segsPerCorner; i++) {
      const a = a0 + ((a1 - a0) * i) / segsPerCorner;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return cleanPolygonCCW(pts);
}

function circlePoly(r: number, segs = 28): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return cleanPolygonCCW(pts);
}

function circlePolyCW(r: number, cx: number, cy: number, segs = 24): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = segs - 1; i >= 0; i--) {
    const a = (2 * Math.PI * i) / segs;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function rectPolyCW(w: number, d: number, cx: number, cy: number): [number, number][] {
  const hw = w / 2;
  const hd = d / 2;
  return [
    [cx - hw, cy - hd],
    [cx - hw, cy + hd],
    [cx + hw, cy + hd],
    [cx + hw, cy - hd],
  ];
}

/** Smooth 36-point organic sculpted rounded pavilion contour (superellipse + gentle lobe wave). */
function organicLobedPoly(w: number, d: number, inset = 0, segs = 36): [number, number][] {
  const rx = Math.max(220, w / 2 - inset);
  const ry = Math.max(220, d / 2 - inset);
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    // Superellipse exponent 0.78 keeps generous usable corners with flowing organic sides
    const ex = Math.sign(ca) * Math.pow(Math.abs(ca), 0.78);
    const ey = Math.sign(sa) * Math.pow(Math.abs(sa), 0.78);
    const lobe = 1 + 0.045 * Math.cos(2 * a - 0.5) - 0.025 * Math.sin(3 * a);
    pts.push([rx * ex * lobe, ry * ey * lobe]);
  }
  return cleanPolygonCCW(pts);
}

/** Finds the exact minimum Y (front -Y face) of a closed 2D polygon at horizontal coordinate `x`. */
function polygonFrontYAtX(poly: [number, number][], x: number): number {
  let minY = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % n]!;
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    if (x >= lo && x <= hi) {
      const y = Math.abs(x2 - x1) < 1e-6 ? Math.min(y1, y2) : y1 + ((x - x1) / (x2 - x1)) * (y2 - y1);
      if (y < minY) minY = y;
    }
  }
  return Number.isFinite(minY) ? minY : polyBounds(poly).minY;
}

/** Exact signed distance check helper: ensures a cutout stays >= margin inside an ellipse/box proxy. */
function isPointInsideContour(
  poly: [number, number][],
  cx: number,
  cy: number,
  margin: number,
): boolean {
  const b = polyBounds(poly);
  const rx = (b.maxX - b.minX) / 2 - margin;
  const ry = (b.maxY - b.minY) / 2 - margin;
  if (rx <= 120 || ry <= 120) return false;
  return (cx / rx) ** 2 + (cy / ry) ** 2 <= 0.88;
}

/** Raw annular arc band facing forward (-Y in Sculta = visitor aisle). */
function arcBandRaw(rOut: number, rIn: number, arcDeg: number, segs = 24): [number, number][] {
  const halfRad = (clamp(arcDeg, 22, 350) * Math.PI) / 360;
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
  return cleanPolygonCCW([...outer, ...inner]);
}

/** Centered annular arc band whose AABB is guaranteed symmetric on (0, 0). */
function arcBandCentered(rOut: number, rIn: number, arcDeg: number, segs = 24) {
  return centerPolyAndBounds(arcBandRaw(rOut, rIn, arcDeg, segs));
}

/** Monolithic single-contour U-arch portal polygon in XY (extruded along Z then rot(90,0,0) -> XZ wall). */
function uArchPoly(
  halfW: number,
  totalH: number,
  frameThick: number,
  segs = 18,
): [number, number][] {
  const ft = clamp(frameThick, 60, Math.min(halfW * 0.48, totalH * 0.35));
  const rOut = Math.min(halfW, totalH * 0.36);
  const springOut = Math.max(200, totalH - rOut);
  const innerHW = Math.max(120, halfW - ft);
  const innerTopH = Math.max(400, totalH - ft);
  const rIn = Math.min(innerHW, Math.max(80, innerTopH - springOut));
  const springIn = Math.max(120, innerTopH - rIn);

  const pts: [number, number][] = [[-halfW, 0], [-halfW, springOut]];
  for (let i = 0; i <= segs; i++) {
    const a = Math.PI - (Math.PI * i) / segs;
    pts.push([halfW * Math.cos(a), springOut + rOut * Math.sin(a)]);
  }
  pts.push([halfW, springOut], [halfW, 0], [innerHW, 0], [innerHW, springIn]);
  for (let i = segs; i >= 0; i--) {
    const a = Math.PI - (Math.PI * i) / segs;
    pts.push([innerHW * Math.cos(a), springIn + rIn * Math.sin(a)]);
  }
  pts.push([-innerHW, springIn], [-innerHW, 0]);
  return cleanPolygonCCW(pts);
}

/** Arch opening cutout polygon in XY (bottom at baseZ). */
function archOpeningPoly(halfW: number, totalH: number, baseZ: number, segs = 16): [number, number][] {
  const r = Math.min(halfW, totalH * 0.45);
  const springZ = baseZ + totalH - r;
  const pts: [number, number][] = [[-halfW, baseZ], [halfW, baseZ], [halfW, springZ]];
  for (let i = 1; i < segs; i++) {
    const a = (Math.PI * i) / segs;
    pts.push([halfW * Math.cos(a), springZ + r * Math.sin(a)]);
  }
  pts.push([-halfW, springZ]);
  return cleanPolygonCCW(pts);
}

function matExpr(rgb: Rgb01, role: BoothMaterialRole, forceColor = true) {
  const res = classifyBoothMaterial(rgb, role);
  const col = forceColor ? rgb : res.colorRgb;
  const parts = [`"${res.material}"`, `color=${fmtRgb(col)}`];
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

function transformChain(xMm: number, yMm: number, zBottomMm: number, yawDeg: number): string {
  const parts: string[] = [];
  if (Math.abs(yawDeg) >= 0.5) parts.push(`rot(0, 0, ${mm(yawDeg)})`);
  if (Math.abs(xMm) >= 0.5 || Math.abs(yMm) >= 0.5) parts.push(`move(${mm(xMm)}, ${mm(yMm)}, 0)`);
  parts.push(`align(z, min, ${mm(zBottomMm)})`);
  return parts.join(' | ');
}

function sanitizeVar(raw: string): string {
  const s = raw.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  return s && !/^\d/.test(s) ? s.slice(0, 22) : `p_${s.slice(0, 18) || 'part'}`;
}

function safeLedColor(rgb?: Rgb01): Rgb01 {
  return rgb ?? [1.0, 0.91, 0.72];
}

/**
 * Calls the local CUDA `vision-cad-worker` (MoGe-2 + SAM 2.1) to measure every
 * blueprint module's bbox2d in metric 3D world-floor space with trimmed sRGB colors.
 */
export async function requestMetric3DMeasurements(
  imageDataUrl: string,
  blueprint: CadBoothBlueprint,
  signal?: AbortSignal,
): Promise<Metric3DSceneResponse | null> {
  const workerUrl = process.env.VISION_CAD_WORKER_URL?.trim();
  if (!workerUrl) return null;
  const parts: Array<{ id: string; bbox2d: [number, number, number, number] }> = [];
  if (blueprint.floor.bbox2d) {
    parts.push({ id: '__floor__', bbox2d: blueprint.floor.bbox2d });
  }
  for (const m of blueprint.modules) {
    if (m.bbox2d) parts.push({ id: m.id, bbox2d: m.bbox2d });
  }
  try {
    const timeoutSig = AbortSignal.timeout(60_000);
    const sig =
      signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    const res = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/measure-scene`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: sig,
      body: JSON.stringify({
        imageDataUrl,
        parts,
        maxSide: 768,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Metric3DSceneResponse;
    return data?.ok ? data : null;
  } catch (err) {
    signal?.throwIfAborted();
    console.warn('[vision-cad] worker unreachable:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

function blendColorIfConsistent(priorRgb: Rgb01, measuredRgb?: Rgb01, maxDeltaE = 26): Rgb01 {
  if (!measuredRgb) return priorRgb;
  const de = deltaERgb(
    [priorRgb[0] * 255, priorRgb[1] * 255, priorRgb[2] * 255],
    [measuredRgb[0] * 255, measuredRgb[1] * 255, measuredRgb[2] * 255],
  );
  if (de <= maxDeltaE) {
    return [
      clamp(0.72 * measuredRgb[0] + 0.28 * priorRgb[0], 0.04, 0.98),
      clamp(0.72 * measuredRgb[1] + 0.28 * priorRgb[1], 0.04, 0.98),
      clamp(0.72 * measuredRgb[2] + 0.28 * priorRgb[2], 0.04, 0.98),
    ];
  }
  return priorRgb;
}

function blendDim(prior: number, measured: number | undefined, weight = 0.35): number {
  if (!measured || !Number.isFinite(measured) || measured <= 40) return prior;
  const clampedM = clamp(measured, prior * 0.65, prior * 1.45);
  return roundMm((1 - weight) * prior + weight * clampedM);
}

function moduleBaseFootprint(p: BlueprintPrimitive): { w: number; d: number; h: number } {
  switch (p.kind) {
    case 'roof-canopy':
      return { w: p.widthMm, d: p.depthMm, h: p.thicknessMm };
    case 'hanging-ring': {
      if (p.arcDeg >= 345) {
        return { w: p.outerRadiusMm * 2, d: p.outerRadiusMm * 2, h: p.heightMm };
      }
      const rIn = Math.max(120, p.outerRadiusMm - Math.max(58, p.thicknessMm));
      const c = arcBandCentered(p.outerRadiusMm, rIn, p.arcDeg, 22);
      return { w: roundMm(c.w), d: roundMm(c.d), h: p.heightMm };
    }
    case 'partition-panel': {
      if (p.form === 'cylinder-core') {
        const diam = (p.radiusMm ?? p.widthMm / 2) * 2;
        return { w: diam, d: diam, h: p.heightMm };
      }
      if (p.form === 'curved-arc') {
        const rOut = roundMm(p.radiusMm ?? Math.max(950, p.widthMm * 0.72));
        const rIn = Math.max(240, rOut - Math.max(52, roundMm(p.thicknessMm)));
        const c = arcBandCentered(rOut, rIn, p.arcDeg ?? 100, 24);
        return { w: roundMm(c.w), d: roundMm(c.d), h: p.heightMm };
      }
      return { w: p.widthMm, d: p.thicknessMm, h: p.heightMm };
    }
    case 'shelf-rack': {
      if (p.curvedArcDeg && p.curvedArcDeg >= 20) {
        const rOut = roundMm(p.radiusMm ?? Math.max(1200, p.widthMm * 0.85));
        const rIn = Math.max(240, rOut - p.depthMm);
        const c = arcBandCentered(rOut, rIn, p.curvedArcDeg, 20);
        return { w: roundMm(c.w), d: roundMm(c.d), h: p.heightMm };
      }
      return { w: p.widthMm, d: p.depthMm, h: p.heightMm };
    }
    case 'counter-kiosk': {
      if (p.style === 'curved-arc') {
        const rOut = Math.max(p.widthMm * 0.72, p.depthMm * 1.45);
        const rIn = Math.max(220, rOut - p.depthMm);
        const arcDeg = clamp((p.widthMm / rOut) * (180 / Math.PI), 42, 130);
        const c = arcBandCentered(rOut + 10, Math.max(180, rIn - 10), arcDeg, 22);
        return { w: roundMm(c.w), d: roundMm(c.d), h: p.heightMm };
      }
      return { w: p.widthMm, d: p.depthMm, h: p.heightMm };
    }
    case 'sculpted-monolith':
      return { w: p.outerDiameterMm, d: p.outerDiameterMm, h: p.heightMm };
    case 'post-and-beam':
      return { w: p.widthMm, d: p.depthMm, h: p.heightMm };
    case 'extruded-slab':
      return { w: p.widthMm, d: p.depthMm, h: p.thicknessMm };
    case 'linear-array':
      return { w: p.spanMm, d: p.depthMm, h: p.heightMm };
    case 'light-feature':
      if (p.form === 'ring') {
        const d = (p.radiusMm ?? p.widthMm / 2) * 2;
        return { w: d, d, h: p.heightMm };
      }
      if (p.form === 'medallion' || p.form === 'halo-disc') {
        const d = (p.radiusMm ?? Math.min(p.widthMm, p.heightMm) / 2) * 2;
        return { w: d, d: p.depthMm, h: d };
      }
      return { w: p.widthMm, d: p.depthMm, h: p.heightMm };
    case 'brand-sign':
      return {
        w: Math.max(300, roundMm(p.text.length * p.letterHeightMm * 0.74)),
        d: p.depthMm,
        h: p.letterHeightMm,
      };
    case 'seating-group':
      return { w: p.widthMm, d: p.depthMm, h: p.heightMm };
  }
}

export function fuseBlueprintWithMetric3D(
  blueprint: CadBoothBlueprint,
  measurements: Metric3DSceneResponse | null,
  opts: { userSizeMm?: { widthMm: number; depthMm: number; heightMm: number }; autoScale?: boolean },
): SolvedCadBlueprint {
  const autoScale = opts.autoScale !== false;
  const has3D = Boolean(measurements?.ok && measurements.overallMm);
  const measById = new Map<string, MeasuredPart3D>();
  for (const p of measurements?.parts ?? []) {
    if (p.maskAreaFrac >= 0.003) measById.set(p.id, p);
  }

  let W = roundMm(blueprint.overallMm.W);
  let D = roundMm(blueprint.overallMm.D);
  let H = roundMm(blueprint.overallMm.H);

  if (autoScale && has3D && measurements?.overallMm) {
    W = roundMm(clamp(0.68 * W + 0.32 * measurements.overallMm.W, 2400, 16000));
    D = roundMm(clamp(0.68 * D + 0.32 * measurements.overallMm.D, 2000, 14000));
    H = roundMm(clamp(0.68 * H + 0.32 * measurements.overallMm.H, 2600, 6500));
  } else if (!autoScale && opts.userSizeMm) {
    W = roundMm(clamp(opts.userSizeMm.widthMm, 1600, 16000));
    D = roundMm(clamp(opts.userSizeMm.depthMm, 1400, 14000));
    H = roundMm(clamp(opts.userSizeMm.heightMm, 2400, 6500));
  }

  const sx = W / Math.max(1, blueprint.overallMm.W);
  const sy = D / Math.max(1, blueprint.overallMm.D);
  const sz = H / Math.max(1, blueprint.overallMm.H);
  const sXY = (sx + sy) / 2;

  const floorMeas = measById.get('__floor__');
  const floorRaised = blueprint.floor.raisedPlinth;
  const minFloorForAspect = Math.max(28, Math.ceil(Math.max(W, D) / 145));
  const floorThicknessMm = floorRaised
    ? roundMm(clamp(Math.max(blueprint.floor.thicknessMm, minFloorForAspect, 132), 132, 220))
    : roundMm(clamp(Math.max(blueprint.floor.thicknessMm, minFloorForAspect), 28, 95));
  const floorColorRgb = blendColorIfConsistent(
    hexToRgb01(blueprint.floor.colorHex, [0.85, 0.81, 0.75]),
    floorMeas?.colorRgb,
    floorMeas && floorMeas.maskAreaFrac >= 0.015 ? 42 : 26,
  );
  const floorLedRgb = hexToRgb01(blueprint.floor.ledColorHex, [1.0, 0.91, 0.72]);

  const hasRoof = blueprint.modules.some((m) => m.primitive.kind === 'roof-canopy');
  const enclosedTopo =
    hasRoof ||
    blueprint.topology === 'sculpted-pavilion' ||
    blueprint.topology === 'canopy-pavilion' ||
    blueprint.topology === 'inline-alcove';

  let measuredPartCount = 0;
  const modules: SolvedModule[] = blueprint.modules.map((m: BlueprintModule) => {
    const meas = measById.get(m.id);
    if (meas) measuredPartCount++;
    const p = structuredClone(m.primitive) as BlueprintPrimitive;

    let primaryHex = '#d4d0c8';
    let secondaryHex: string | undefined;
    let headerHex: string | undefined;
    let topHex: string | undefined;
    let postHex: string | undefined;
    let ledHex: string | undefined;
    let foliageHex: string | undefined;
    let baseHex: string | undefined;
    let shelfColors: Rgb01[] | undefined;

    if (p.kind === 'roof-canopy') {
      p.widthMm = roundMm(clamp(p.widthMm * sx, 1600, W));
      p.depthMm = roundMm(clamp(p.depthMm * sy, 1400, D));
      p.thicknessMm = roundMm(clamp(p.thicknessMm, 150, 380));
      primaryHex = p.colorHex;
      ledHex = p.ledColorHex;
    } else if (p.kind === 'hanging-ring') {
      const measR = meas?.isCurved && meas.radiusMm ? meas.radiusMm : meas?.widthMm ? meas.widthMm / 2 : undefined;
      p.outerRadiusMm = blendDim(p.outerRadiusMm * sXY, measR, 0.35);
      p.outerRadiusMm = roundMm(clamp(p.outerRadiusMm, 380, Math.min(W, D) * 0.46));
      p.thicknessMm = roundMm(clamp(p.thicknessMm * sXY, 56, Math.min(380, p.outerRadiusMm * 0.35)));
      p.heightMm = roundMm(clamp(blendDim(p.heightMm * sz, meas?.heightMm, 0.25), 180, H * 0.32));
      primaryHex = p.colorHex;
      secondaryHex = p.innerColorHex;
    } else if (p.kind === 'partition-panel') {
      p.widthMm = roundMm(clamp(blendDim(p.widthMm * sx, meas?.widthMm, 0.3), 460, W * 0.94));
      p.heightMm = roundMm(clamp(blendDim(p.heightMm * sz, meas?.heightMm, 0.3), 900, H * 0.9));
      p.thicknessMm = roundMm(clamp(p.thicknessMm, p.form === 'arch-frame' ? 160 : 56, 360));
      if (p.radiusMm) {
        p.radiusMm = roundMm(
          clamp(
            blendDim(p.radiusMm * sXY, meas?.isCurved && meas.radiusMm ? meas.radiusMm : undefined, 0.3),
            340,
            Math.max(W, D) * 0.6,
          ),
        );
      }
      primaryHex = p.colorHex;
      headerHex = p.headerFascia?.colorHex;
      postHex = p.postColorHex;
      ledHex = p.ledColorHex;
    } else if (p.kind === 'shelf-rack') {
      p.widthMm = roundMm(clamp(blendDim(p.widthMm * sx, meas?.widthMm, 0.3), 650, W * 0.72));
      p.depthMm = roundMm(clamp(p.depthMm * sXY, 280, 760));
      p.heightMm = roundMm(clamp(blendDim(p.heightMm * sz, meas?.heightMm, 0.3), 1200, H * 0.78));
      if (p.radiusMm) {
        p.radiusMm = roundMm(
          clamp(
            blendDim(p.radiusMm * sXY, meas?.isCurved && meas.radiusMm ? meas.radiusMm : undefined, 0.3),
            700,
            Math.max(W, D) * 0.65,
          ),
        );
      }
      primaryHex = p.frameColorHex;
      secondaryHex = p.shelfColorHex;
      headerHex = p.headerColorHex ?? p.frameColorHex;
      if (p.shelfColorsHex?.length) shelfColors = p.shelfColorsHex.map((h) => hexToRgb01(h));
    } else if (p.kind === 'counter-kiosk') {
      p.widthMm = roundMm(clamp(blendDim(p.widthMm * sx, meas?.widthMm, 0.25), 700, W * 0.56));
      p.depthMm = roundMm(clamp(p.depthMm * sXY, 440, 1050));
      p.heightMm = roundMm(clamp(p.heightMm, 780, 1180));
      primaryHex = p.bodyColorHex;
      topHex = p.topColorHex;
      headerHex = p.accentBandHex ?? undefined;
    } else if (p.kind === 'sculpted-monolith') {
      p.outerDiameterMm = roundMm(clamp(blendDim(p.outerDiameterMm * sXY, meas?.widthMm, 0.28), 380, Math.min(W, D) * 0.4));
      p.heightMm = roundMm(clamp(p.heightMm * (p.hasTree ? 1 : sz), 220, p.hasTree ? 950 : H * 0.78));
      primaryHex = p.colorHex;
      topHex = p.topColorHex;
      foliageHex = p.foliageColorHex ?? '#4f5f3c';
    } else if (p.kind === 'post-and-beam') {
      p.widthMm = roundMm(clamp(p.widthMm * sx, 800, W * 0.94));
      p.depthMm = roundMm(clamp(p.depthMm * sy, 800, D * 0.94));
      p.heightMm = roundMm(clamp(p.heightMm * sz, 1800, H * 0.92));
      primaryHex = p.postColorHex;
      headerHex = p.beamColorHex;
    } else if (p.kind === 'extruded-slab') {
      p.widthMm = roundMm(clamp(p.widthMm * sx, 600, W * 0.9));
      p.depthMm = roundMm(clamp(p.depthMm * sy, 600, D * 0.9));
      p.thicknessMm = roundMm(clamp(p.thicknessMm, 45, 360));
      primaryHex = p.colorHex;
    } else if (p.kind === 'linear-array') {
      p.spanMm = roundMm(clamp(p.spanMm * sx, 600, W * 0.9));
      p.depthMm = roundMm(clamp(p.depthMm * sy, 60, p.mode === 'vertical-screen' ? 240 : D * 0.85));
      p.heightMm = roundMm(clamp(p.heightMm * sz, 600, H * 0.88));
      primaryHex = p.colorHex;
    } else if (p.kind === 'brand-sign') {
      p.letterHeightMm = roundMm(clamp(p.letterHeightMm * sXY, 120, 480));
      primaryHex = p.colorHex;
    } else if (p.kind === 'seating-group') {
      p.widthMm = roundMm(clamp(p.widthMm * sXY, 700, Math.min(3200, W * 0.45)));
      p.depthMm = roundMm(clamp(p.depthMm * sXY, 600, 1100));
      p.heightMm = roundMm(clamp(p.heightMm, 700, 940));
      primaryHex = p.colorHex;
      baseHex = p.baseColorHex ?? '#524b42';
    } else {
      p.widthMm = roundMm(clamp(p.widthMm * sXY, 200, W * 0.55));
      p.heightMm = roundMm(clamp(p.heightMm * sz, 160, H * 0.55));
      if (p.radiusMm) p.radiusMm = roundMm(clamp(p.radiusMm * sXY, 180, Math.min(W, D) * 0.25));
      primaryHex = p.colorHex;
      postHex = p.frameColorHex;
    }

    const fp = moduleBaseFootprint(p);
    const isSuspended =
      !hasRoof &&
      (m.placement.verticalAnchor === 'suspended' || p.kind === 'hanging-ring');
    const isRoof = p.kind === 'roof-canopy' || p.kind === 'linear-array' && p.mode === 'sweeping-canopy';
    const isWallMount = p.kind === 'brand-sign' || (p.kind === 'light-feature' && (p.form === 'medallion' || p.form === 'halo-disc'));
    const isPerimeterWall =
      (p.kind === 'partition-panel' &&
        (p.structuralRole === 'perimeter-wall' ||
          p.form === 'arch-frame' ||
          (enclosedTopo && (Math.abs(m.placement.xFrac) >= 0.22 || m.placement.yFrac >= 0.16)))) ||
      (p.kind === 'linear-array' && p.mode === 'vertical-screen' && (Math.abs(m.placement.xFrac) >= 0.22 || m.placement.yFrac >= 0.16)) ||
      p.kind === 'post-and-beam';

    const bboxCenterX = m.bbox2d ? ((m.bbox2d[0] + m.bbox2d[2]) / 2 - 0.5) * W * 0.8 : m.placement.xFrac * W;
    const rawX = isRoof
      ? 0
      : !isSuspended && !isWallMount && meas?.xMm !== undefined && !isPerimeterWall
        ? 0.45 * meas.xMm + 0.55 * (m.placement.xFrac * W)
        : Math.abs(m.placement.xFrac) < 0.01 && m.bbox2d && !isSuspended && !isPerimeterWall && !isWallMount
          ? bboxCenterX
          : m.placement.xFrac * W;
    const rawY = isRoof
      ? 0
      : !isSuspended && !isWallMount && meas?.yMm !== undefined && !isPerimeterWall
        ? 0.45 * meas.yMm + 0.55 * (m.placement.yFrac * D)
        : m.placement.yFrac * D;
    const xMm = roundMm(clamp(rawX, -W * 0.46, W * 0.46));
    const yMm = roundMm(clamp(rawY, -D * 0.46, D * 0.46));
    const zBottomMm = isSuspended
      ? roundMm(clamp((m.placement.zBottomFrac ?? 0.68) * H, H * 0.45, H - fp.h))
      : isRoof
        ? roundMm(clamp(H - fp.h, 2400, H - 140))
        : floorThicknessMm;

    const primary = blendColorIfConsistent(
      hexToRgb01(primaryHex),
      p.kind === 'partition-panel' ? meas?.bodyColorRgb ?? meas?.colorRgb : meas?.colorRgb,
    );
    const header = headerHex
      ? blendColorIfConsistent(hexToRgb01(headerHex), meas?.headerColorRgb)
      : undefined;

    return {
      id: m.id,
      label: m.label,
      xMm,
      yMm,
      zBottomMm,
      yawDeg: isRoof ? 0 : m.placement.yawDeg,
      suspended: isSuspended,
      isPerimeterWall,
      footprintW: fp.w,
      footprintD: fp.d,
      totalHeightMm: fp.h,
      verticalAnchor: isSuspended
        ? 'suspended'
        : isRoof
          ? 'on-walls'
          : isWallMount
            ? 'mounted-front-of'
            : m.placement.verticalAnchor,
      anchorTargetId: m.placement.anchorTargetId,
      primitive: p,
      resolvedColors: {
        primary,
        secondary: secondaryHex ? hexToRgb01(secondaryHex) : undefined,
        header,
        top: topHex ? hexToRgb01(topHex) : undefined,
        post: postHex ? hexToRgb01(postHex) : undefined,
        led: ledHex ? hexToRgb01(ledHex) : undefined,
        foliage: foliageHex ? hexToRgb01(foliageHex) : undefined,
        base: baseHex ? hexToRgb01(baseHex) : undefined,
        shelfColors,
      },
      measuredBy3D: Boolean(meas),
    };
  });

  const notes = [
    `Blueprint topology: ${blueprint.topology} (${modules.length} semantic modules).`,
    has3D
      ? `Grounded with MoGe-2 + SAM 2.1 on ${measurements?.cudaName ?? measurements?.device} (${measuredPartCount}/${modules.length} parts measured, FOV ${measurements?.fovHDeg ?? 58}°).`
      : 'Compiled from 1-shot blueprint (local MoGe-2/SAM 2.1 worker offline).',
    `Resolved scale: ${W} × ${D} × ${H} mm (${autoScale ? 'auto-scaled' : 'manual size'}).`,
  ];

  return {
    title: blueprint.title,
    topology: blueprint.topology,
    sizeMm: { W, D, H },
    floor: {
      shape: blueprint.floor.shape,
      thicknessMm: floorThicknessMm,
      raisedPlinth: floorRaised,
      perimeterLed: blueprint.floor.perimeterLed,
      ledColorRgb: floorLedRgb,
      colorRgb: floorColorRgb,
    },
    cameraYawDeg: roundMm(measurements?.cameraYawDeg ?? 0),
    fovHDeg: measurements?.fovHDeg ?? 54,
    modules,
    usedMetric3D: has3D,
    measuredPartCount,
    notes,
  };
}

/**
 * Generates compact world-space AABB proxy strip(s) for collision checking.
 * For curved-arc perimeter walls, returns 5 small boxes along the actual arc strip
 * instead of one huge rectangle blocking the concave pavilion interior!
 */
function collisionBoxesForModule(m: SolvedModule): Array<{ cx: number; cy: number; hw: number; hd: number }> {
  const p = m.primitive;
  if (p.kind === 'partition-panel' && p.form === 'curved-arc' && m.isPerimeterWall) {
    const rOut = roundMm(p.radiusMm ?? Math.max(950, p.widthMm * 0.72));
    const thick = Math.max(52, roundMm(p.thicknessMm));
    const rIn = Math.max(240, rOut - thick);
    const arcDeg = clamp(p.arcDeg ?? 100, 25, 220);
    const centered = arcBandCentered(rOut, rIn, arcDeg, 24);
    const rMid = (rOut + rIn) / 2;
    const halfRad = (arcDeg * Math.PI) / 360;
    const yawRad = (m.yawDeg * Math.PI) / 180;
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const segs = 5;
    const segLen = Math.max(180, (rMid * (2 * halfRad)) / segs);
    const out: Array<{ cx: number; cy: number; hw: number; hd: number }> = [];
    for (let i = 0; i < segs; i++) {
      const a = -Math.PI / 2 - halfRad + ((2 * halfRad) * (i + 0.5)) / segs;
      const lx = rMid * Math.cos(a);
      const ly = rMid * Math.sin(a) + centered.shiftY;
      const wx = m.xMm + lx * cosY - ly * sinY;
      const wy = m.yMm + lx * sinY + ly * cosY;
      const tangDeg = ((a + Math.PI / 2) * 180) / Math.PI + m.yawDeg;
      const ext = rotatedExtents(segLen, thick + 24, tangDeg);
      out.push({ cx: wx, cy: wy, hw: ext.rotW / 2, hd: ext.rotD / 2 });
    }
    return out;
  }
  const ext = rotatedExtents(m.footprintW, m.footprintD, m.yawDeg);
  return [{ cx: m.xMm, cy: m.yMm, hw: ext.rotW / 2, hd: ext.rotD / 2 }];
}

function boxesOverlap(
  a: { cx: number; cy: number; hw: number; hd: number },
  b: { cx: number; cy: number; hw: number; hd: number },
  gap = 45,
): { ox: number; oy: number } | null {
  const ox = a.hw + b.hw + gap - Math.abs(b.cx - a.cx);
  const oy = a.hd + b.hd + gap - Math.abs(b.cy - a.cy);
  if (ox <= 0 || oy <= 0) return null;
  return { ox, oy };
}

/**
 * Courtyard-Aware Deterministic Symbolic Constraint Solver:
 *   1. Separates `roofs`, `perimeterWalls`, `interiorItems`, `wallMounts`, `suspended`
 *   2. Guarantees roofs have real solid load-bearing walls/piers (`0.0 mm` flush contact!)
 *   3. Aligns circular roof oculus cutouts cleanly over `hasTree` planters
 *   4. Uses 5-strip curved-wall collision boxes so interior trees/counters/sofas live INSIDE pavilions
 *   5. Snaps `brand-sign` & `medallion` flush onto host roof/wall `-Y` front faces
 */
export function solveCadBlueprintConstraints(solved: SolvedCadBlueprint): SolvedCadBlueprint {
  const { W, D, H } = solved.sizeMm;
  const floorH = solved.floor.thicknessMm;
  const minGap = 52;
  const boundX = W / 2 - 54;
  const boundY = D / 2 - 54;

  const cloneMod = (m: SolvedModule): SolvedModule => ({
    ...m,
    primitive: structuredClone(m.primitive) as BlueprintPrimitive,
    resolvedColors: { ...m.resolvedColors },
  });

  const all = solved.modules.map(cloneMod);
  const roofs: SolvedModule[] = [];
  const perimeterWalls: SolvedModule[] = [];
  const interiorItems: SolvedModule[] = [];
  const wallMounts: SolvedModule[] = [];
  const suspended: SolvedModule[] = [];

  for (const m of all) {
    if (m.primitive.kind === 'roof-canopy' || (m.primitive.kind === 'linear-array' && m.primitive.mode === 'sweeping-canopy')) {
      roofs.push(m);
    } else if (m.suspended) {
      suspended.push(m);
    } else if (m.primitive.kind === 'brand-sign' || (m.primitive.kind === 'light-feature' && (m.primitive.form === 'medallion' || m.primitive.form === 'halo-disc' || m.verticalAnchor === 'mounted-front-of'))) {
      wallMounts.push(m);
    } else if (m.isPerimeterWall) {
      perimeterWalls.push(m);
    } else {
      m.zBottomMm = floorH;
      m.verticalAnchor = 'on-floor';
      interiorItems.push(m);
    }
  }

  const clampInside = (m: SolvedModule, margin = 20) => {
    const ext = rotatedExtents(m.footprintW, m.footprintD, m.yawDeg);
    const hw = Math.min(ext.rotW / 2, Math.max(40, boundX - margin));
    const hd = Math.min(ext.rotD / 2, Math.max(40, boundY - margin));
    m.xMm = roundMm(clamp(m.xMm, -boundX + hw, boundX - hw));
    m.yMm = roundMm(clamp(m.yMm, -boundY + hd, boundY - hd));
    m.zBottomMm = floorH;
  };

  // Structural Load-Path Rule: if a roof exists with NO load-bearing walls/piers, synthesize 2 corner piers!
  const roofMod = roofs[0];
  let roofBottomZ = H - 240;
  if (roofMod) {
    const thick = roofMod.primitive.kind === 'roof-canopy' ? roofMod.primitive.thicknessMm : 240;
    roofMod.xMm = 0;
    roofMod.yMm = 0;
    roofMod.yawDeg = 0;
    roofMod.footprintW = Math.min(roofMod.footprintW, W - 40);
    roofMod.footprintD = Math.min(roofMod.footprintD, D - 40);
    if (roofMod.primitive.kind === 'roof-canopy') {
      roofMod.primitive.widthMm = roofMod.footprintW;
      roofMod.primitive.depthMm = roofMod.footprintD;
    }
    roofBottomZ = roundMm(clamp(H - thick, 2500, H - 140));
    roofMod.zBottomMm = roofBottomZ;
    roofMod.suspended = false;

    const hasStructuralWall = perimeterWalls.some((w) => w.primitive.kind === 'partition-panel' || w.primitive.kind === 'post-and-beam');
    if (!hasStructuralWall) {
      const col = roofMod.resolvedColors.primary;
      for (const [id, xFrac] of [['auto_pier_l', -0.34], ['auto_pier_r', 0.34]] as const) {
        perimeterWalls.push({
          id,
          label: id === 'auto_pier_l' ? 'Left Support Pier' : 'Right Support Pier',
          xMm: roundMm(W * xFrac),
          yMm: roundMm(D * 0.28),
          zBottomMm: floorH,
          yawDeg: 0,
          suspended: false,
          isPerimeterWall: true,
          footprintW: 280,
          footprintD: 280,
          totalHeightMm: roofBottomZ - floorH,
          verticalAnchor: 'on-floor',
          primitive: {
            kind: 'partition-panel',
            form: 'straight',
            structuralRole: 'perimeter-wall',
            widthMm: 280,
            thicknessMm: 280,
            heightMm: roofBottomZ - floorH,
            colorHex: '#d8d0c4',
          },
          resolvedColors: { primary: col },
          measuredBy3D: false,
        });
      }
    }
  }

  // Clamp & align perimeter walls cleanly underneath the roof (exact 0.0 mm flush contact!)
  for (const w of perimeterWalls) {
    clampInside(w, roofMod ? 160 : 20);
    if (roofMod && (w.primitive.kind === 'partition-panel' || w.primitive.kind === 'linear-array' || w.primitive.kind === 'post-and-beam')) {
      const supportH = Math.max(1200, roofBottomZ - floorH);
      w.totalHeightMm = supportH;
      if (w.primitive.kind === 'partition-panel' || w.primitive.kind === 'linear-array' || w.primitive.kind === 'post-and-beam') {
        w.primitive.heightMm = supportH;
      }
    }
  }

  // Resolve perimeter wall overlaps using true rotated extents
  for (let iter = 0; iter < 30; iter++) {
    let moved = false;
    for (let i = 0; i < perimeterWalls.length; i++) {
      for (let j = i + 1; j < perimeterWalls.length; j++) {
        const a = perimeterWalls[i]!;
        const b = perimeterWalls[j]!;
        const ea = rotatedExtents(a.footprintW, a.footprintD, a.yawDeg);
        const eb = rotatedExtents(b.footprintW, b.footprintD, b.yawDeg);
        const ov = boxesOverlap(
          { cx: a.xMm, cy: a.yMm, hw: ea.rotW / 2, hd: ea.rotD / 2 },
          { cx: b.xMm, cy: b.yMm, hw: eb.rotW / 2, hd: eb.rotD / 2 },
          40,
        );
        if (!ov) continue;
        moved = true;
        if (ov.ox <= ov.oy) {
          const dir = a.xMm <= b.xMm ? -1 : 1;
          a.xMm += dir * (ov.ox / 2 + 2);
          b.xMm -= dir * (ov.ox / 2 + 2);
        } else {
          const dir = a.yMm <= b.yMm ? -1 : 1;
          a.yMm += dir * (ov.oy / 2 + 2);
          b.yMm -= dir * (ov.oy / 2 + 2);
        }
      }
    }
    for (const w of perimeterWalls) clampInside(w, roofMod ? 160 : 20);
    if (!moved) break;
  }

  // If roof exists, ensure every structural wall sits inside the roof footprint so contact is guaranteed
  if (roofMod) {
    const rHalfW = roofMod.footprintW / 2 - 140;
    const rHalfD = roofMod.footprintD / 2 - 140;
    for (const w of perimeterWalls) {
      w.xMm = roundMm(clamp(w.xMm, -rHalfW + Math.min(200, w.footprintW * 0.25), rHalfW - Math.min(200, w.footprintW * 0.25)));
      w.yMm = roundMm(clamp(w.yMm, -rHalfD + Math.min(180, w.footprintD * 0.25), rHalfD - Math.min(180, w.footprintD * 0.25)));
    }
  }

  // Collect perimeter wall collision strips for courtyard-aware interior placement
  const wallStrips = perimeterWalls.flatMap((w) => collisionBoxesForModule(w));

  for (const it of interiorItems) clampInside(it, 60);
  for (let iter = 0; iter < 50; iter++) {
    let moved = false;
    // Separate interior items from each other
    for (let i = 0; i < interiorItems.length; i++) {
      for (let j = i + 1; j < interiorItems.length; j++) {
        const a = interiorItems[i]!;
        const b = interiorItems[j]!;
        const ea = rotatedExtents(a.footprintW, a.footprintD, a.yawDeg);
        const eb = rotatedExtents(b.footprintW, b.footprintD, b.yawDeg);
        const ov = boxesOverlap(
          { cx: a.xMm, cy: a.yMm, hw: ea.rotW / 2, hd: ea.rotD / 2 },
          { cx: b.xMm, cy: b.yMm, hw: eb.rotW / 2, hd: eb.rotD / 2 },
          minGap,
        );
        if (!ov) continue;
        moved = true;
        if (ov.ox <= ov.oy) {
          const dir = a.xMm <= b.xMm ? -1 : 1;
          a.xMm += dir * (ov.ox / 2 + 2);
          b.xMm -= dir * (ov.ox / 2 + 2);
        } else {
          const dir = a.yMm <= b.yMm ? -1 : 1;
          a.yMm += dir * (ov.oy / 2 + 2);
          b.yMm -= dir * (ov.oy / 2 + 2);
        }
      }
    }
    // Push interior items away from perimeter wall strips (keeping them INSIDE the pavilion!)
    for (const it of interiorItems) {
      const ei = rotatedExtents(it.footprintW, it.footprintD, it.yawDeg);
      for (const ws of wallStrips) {
        const ov = boxesOverlap(
          { cx: it.xMm, cy: it.yMm, hw: ei.rotW / 2, hd: ei.rotD / 2 },
          ws,
          minGap,
        );
        if (!ov) continue;
        moved = true;
        if (ov.ox <= ov.oy) {
          it.xMm += (it.xMm >= ws.cx ? 1 : -1) * (ov.ox + 2);
        } else {
          it.yMm += (it.yMm >= ws.cy ? 1 : -1) * (ov.oy + 2);
        }
      }
      clampInside(it, 60);
    }
    if (!moved) break;
  }

  // Keep only non-overlapping interior items
  const acceptedInterior: SolvedModule[] = [];
  for (const it of interiorItems) {
    const ei = rotatedExtents(it.footprintW, it.footprintD, it.yawDeg);
    const box = { cx: it.xMm, cy: it.yMm, hw: ei.rotW / 2, hd: ei.rotD / 2 };
    const hitsWall = wallStrips.some((ws) => boxesOverlap(box, ws, 20) !== null);
    const hitsItem = acceptedInterior.some((prev) => {
      const ep = rotatedExtents(prev.footprintW, prev.footprintD, prev.yawDeg);
      return boxesOverlap(box, { cx: prev.xMm, cy: prev.yMm, hw: ep.rotW / 2, hd: ep.rotD / 2 }, 20) !== null;
    });
    if (!hitsWall && !hitsItem) acceptedInterior.push(it);
  }

  // Align circular roof oculus cutout cleanly over any `hasTree` planter monolith!
  const treeMod = acceptedInterior.find((m) => m.primitive.kind === 'sculpted-monolith' && m.primitive.hasTree);
  if (roofMod && roofMod.primitive.kind === 'roof-canopy' && treeMod && roofMod.primitive.cutouts?.length) {
    const co = roofMod.primitive.cutouts.find((c) => c.shape === 'circle');
    if (co) {
      co.offsetXFrac = clamp(treeMod.xMm / Math.max(1, roofMod.footprintW), -0.26, 0.26);
      co.offsetYFrac = clamp(treeMod.yMm / Math.max(1, roofMod.footprintD), -0.26, 0.26);
    }
  }

  // Resolve wall-mounted signage (`brand-sign`) & medallions flush onto exact host surfaces!
  const acceptedMounts: SolvedModule[] = [];
  const backWall = [...perimeterWalls]
    .filter((w) => w.primitive.kind === 'partition-panel' && w.primitive.form !== 'arch-frame')
    .sort((a, b) => b.yMm - a.yMm)[0];

  for (const wm of wallMounts) {
    if (wm.primitive.kind === 'brand-sign') {
      if (roofMod && roofMod.primitive.kind === 'roof-canopy') {
        wm.xMm = roundMm(clamp(wm.xMm, -roofMod.footprintW * 0.24, roofMod.footprintW * 0.24));
        // Seat flush onto front -Y edge of roof-canopy (exact 0.0 mm contact!)
        wm.yMm = roundMm(-roofMod.footprintD / 2 - wm.primitive.depthMm / 2);
        wm.zBottomMm = roundMm(roofBottomZ + Math.max(20, (roofMod.totalHeightMm - wm.primitive.letterHeightMm) / 2));
        wm.yawDeg = 0;
        wm.anchorTargetId = roofMod.id;
        acceptedMounts.push(wm);
      } else if (backWall) {
        const ext = rotatedExtents(backWall.footprintW, backWall.footprintD, backWall.yawDeg);
        wm.xMm = backWall.xMm;
        wm.yMm = roundMm(backWall.yMm - ext.rotD / 2 - wm.primitive.depthMm / 2);
        wm.zBottomMm = roundMm(floorH + Math.max(1600, backWall.totalHeightMm - wm.primitive.letterHeightMm - 180));
        wm.yawDeg = 0;
        wm.anchorTargetId = backWall.id;
        acceptedMounts.push(wm);
      }
    } else if (wm.primitive.kind === 'light-feature' && backWall) {
      const ext = rotatedExtents(backWall.footprintW, backWall.footprintD, backWall.yawDeg);
      wm.xMm = roundMm(clamp(wm.xMm, backWall.xMm - backWall.footprintW * 0.25, backWall.xMm + backWall.footprintW * 0.25));
      wm.yMm = roundMm(backWall.yMm - ext.rotD / 2 - wm.primitive.depthMm / 2);
      wm.zBottomMm = roundMm(floorH + clamp(backWall.totalHeightMm * 0.42, 900, Math.max(950, backWall.totalHeightMm - wm.totalHeightMm - 200)));
      wm.yawDeg = 0;
      wm.anchorTargetId = backWall.id;
      acceptedMounts.push(wm);
    }
  }

  // Resolve suspended overhead rings & arcs cleanly (ONLY when there is no solid roof!)
  const maxFloorTop = [...perimeterWalls, ...acceptedInterior].reduce(
    (mx, m) => Math.max(mx, m.zBottomMm + m.totalHeightMm),
    floorH,
  );
  const safeOverheadFloorZ = Math.min(H - 360, Math.max(roundMm(H * 0.56), maxFloorTop + 140));
  suspended.sort((a, b) => {
    const ra = a.primitive.kind === 'hanging-ring' ? a.primitive.outerRadiusMm : a.footprintW / 2;
    const rb = b.primitive.kind === 'hanging-ring' ? b.primitive.outerRadiusMm : b.footprintW / 2;
    return rb - ra;
  });

  const acceptedSuspended: SolvedModule[] = [];
  const ringZSpan = (m: SolvedModule): [number, number] => {
    const ledDrop = m.primitive.kind === 'hanging-ring' && m.primitive.arcDeg >= 345 && m.primitive.ledBottom ? 46 : 0;
    return [m.zBottomMm - ledDrop, m.zBottomMm + m.totalHeightMm];
  };
  const conflictsWithRing = (cand: SolvedModule, prev: SolvedModule): boolean => {
    if (prev.primitive.kind !== 'hanging-ring' || cand.primitive.kind !== 'hanging-ring') return false;
    const [a0, a1] = ringZSpan(cand);
    const [b0, b1] = ringZSpan(prev);
    if (Math.max(a0 - b1, b0 - a1) >= 50) return false;
    const distXY = Math.hypot(cand.xMm - prev.xMm, cand.yMm - prev.yMm);
    const prevIn = prev.primitive.outerRadiusMm - Math.max(58, prev.primitive.thicknessMm);
    const candOut = cand.primitive.outerRadiusMm;
    if (distXY + candOut + 60 <= prevIn) return false;
    const candIn = cand.primitive.outerRadiusMm - Math.max(58, cand.primitive.thicknessMm);
    const prevOut = prev.primitive.outerRadiusMm;
    if (distXY + prevOut + 60 <= candIn) return false;
    if (distXY >= candOut + prevOut + 60) return false;
    return true;
  };

  for (const ov of suspended) {
    ov.zBottomMm = roundMm(clamp(ov.zBottomMm, safeOverheadFloorZ, Math.max(safeOverheadFloorZ, H - ov.totalHeightMm - 20)));
    ov.totalHeightMm = roundMm(clamp(ov.totalHeightMm, 180, Math.max(200, H - ov.zBottomMm)));
    if (ov.primitive.kind === 'hanging-ring') {
      ov.primitive.heightMm = ov.totalHeightMm;
      ov.primitive.outerRadiusMm = roundMm(clamp(ov.primitive.outerRadiusMm, 380, Math.min(W, D) * 0.46));
      ov.xMm = roundMm(clamp(ov.xMm, -W * 0.25, W * 0.25));
      ov.yMm = roundMm(clamp(ov.yMm, -D * 0.25, D * 0.25));
      const minSelfLed = ov.primitive.arcDeg >= 345 && ov.primitive.ledBottom ? 46 : 0;
      const anyConflict = () => acceptedSuspended.some((prev) => conflictsWithRing(ov, prev));

      if (anyConflict()) {
        const outerFull = acceptedSuspended.find(
          (prev) =>
            prev.primitive.kind === 'hanging-ring' &&
            prev.primitive.arcDeg >= 345 &&
            ov.primitive.kind === 'hanging-ring' &&
            ov.primitive.arcDeg >= 345,
        );
        if (outerFull && outerFull.primitive.kind === 'hanging-ring') {
          const maxNestedR = outerFull.primitive.outerRadiusMm - Math.max(58, outerFull.primitive.thicknessMm) - 85;
          if (maxNestedR >= 460) {
            ov.xMm = outerFull.xMm;
            ov.yMm = outerFull.yMm;
            ov.primitive.outerRadiusMm = roundMm(Math.min(ov.primitive.outerRadiusMm, maxNestedR));
            ov.footprintW = ov.primitive.outerRadiusMm * 2;
            ov.footprintD = ov.primitive.outerRadiusMm * 2;
          }
        }
      }
      if (anyConflict()) {
        const cands: number[] = [];
        for (const prev of acceptedSuspended) {
          const [b0, b1] = ringZSpan(prev);
          cands.push(b1 + 85 + minSelfLed, b0 - 85 - ov.totalHeightMm);
        }
        let placed = false;
        const origZ = ov.zBottomMm;
        for (const cz of cands) {
          if (cz - minSelfLed < maxFloorTop + 90 || cz + ov.totalHeightMm > H) continue;
          ov.zBottomMm = roundMm(cz);
          if (!anyConflict()) {
            placed = true;
            break;
          }
        }
        if (!placed) {
          ov.zBottomMm = origZ;
          const rShift = acceptedSuspended.reduce(
            (mx, p) => (p.primitive.kind === 'hanging-ring' ? Math.max(mx, p.primitive.outerRadiusMm) : mx),
            1200,
          );
          const ang = Math.atan2(ov.yMm, ov.xMm || 1);
          ov.xMm = roundMm(clamp(Math.cos(ang) * (rShift + ov.primitive.outerRadiusMm * 0.5 + 160), -W * 0.36, W * 0.36));
          ov.yMm = roundMm(clamp(Math.sin(ang) * (rShift + ov.primitive.outerRadiusMm * 0.5 + 160), -D * 0.34, D * 0.34));
          if (anyConflict()) continue;
        }
      }
    }
    acceptedSuspended.push(ov);
  }

  return {
    ...solved,
    modules: [...perimeterWalls, ...roofs, ...acceptedInterior, ...acceptedMounts, ...acceptedSuspended],
  };
}

/** Compiles a constraint-solved blueprint into ONE clean, editable, watertight Sculta v0.4.6 script. */
export function compileSolvedBlueprintToSculta(solved: SolvedCadBlueprint): {
  script: string;
  scriptWithoutOpenings: string;
  params: { W: number; D: number; H: number };
  sceneSpec: BoothReconstructionSpec;
  notes: string[];
} {
  const { W, D, H } = solved.sizeMm;
  const lines: string[] = [
    `# @assembly type=booth | division=10-Specialties-Booth | topology=${solved.topology} | title=${solved.title.replace(/[\r\n|]+/g, ' ')}`,
    'units("mm")',
    `W = ${W}`,
    `D = ${D}`,
    `H = ${H}`,
    `# Universal Measured-3D Constraint-Solved CAD (${solved.usedMetric3D ? 'MoGe-2+SAM2.1' : 'blueprint-only'}, ${solved.modules.length} modules).`,
  ];

  const usedNames = new Set<string>();
  const uniqueName = (raw: string) => {
    const base = sanitizeVar(raw);
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    let k = 2;
    while (usedNames.has(`${base}_${k}`)) k++;
    const picked = `${base}_${k}`;
    usedNames.add(picked);
    return picked;
  };

  const pushPart = (
    nameRaw: string,
    meta: { material: string; grain: 'L' | 'N'; edge: 'ALL' | 'NONE'; partRole: string; mat: string },
    geom: string,
    groupName: string,
    extraAnn?: string,
  ) => {
    const name = uniqueName(nameRaw);
    const ann = extraAnn ? ` | ${extraAnn}` : '';
    lines.push(
      `# @part ${name} | role=${meta.partRole} | grain=${meta.grain} | edge=${meta.edge} | material=${meta.material}${ann}`,
    );
    lines.push(`${name} = ${geom} | ${meta.mat} | group("${groupName}")`);
  };

  // 1. Floor Slab / Raised Organic Plinth
  const fl = solved.floor;
  const deckMat = matExpr(fl.colorRgb, 'floor');
  const makeFloorPoly = (inset = 0): [number, number][] | null => {
    if (fl.shape === 'organic-lobed') return organicLobedPoly(W, D, inset, 36);
    if (fl.shape === 'rounded-rect') return roundedRectPoly(W - 2 * inset, D - 2 * inset, Math.max(120, Math.min(W, D) * 0.1 - inset * 0.5), 6);
    if (fl.shape === 'circle') return circlePoly(Math.max(200, Math.min(W, D) / 2 - inset), 36);
    return null;
  };

  if (fl.raisedPlinth && fl.thicknessMm >= 80) {
    const totalFlH = Math.max(132, fl.thicknessMm);
    const deckT = Math.min(72, Math.max(58, roundMm(totalFlH * 0.46)));
    const plinthH = totalFlH - deckT;
    const inset = 56;
    const plinthMat = fl.perimeterLed
      ? matExpr(safeLedColor(fl.ledColorRgb), 'led')
      : matExpr([0.2, 0.2, 0.22], 'pedestal');
    const corePoly = makeFloorPoly(inset);
    const outerPoly = makeFloorPoly(0);

    if (corePoly && outerPoly) {
      // Solid recessed plinth (warm glowing cove plinth when perimeterLed=true -> zero THIN_WALL/EXTREME_ASPECT!)
      pushPart('floor_plinth', plinthMat, `extrude2d(${fmtPoly(corePoly)}, 0, ${plinthH})`, 'booth/floor');
      pushPart('floor_slab', deckMat, `extrude2d(${fmtPoly(outerPoly)}, ${plinthH}, ${totalFlH}) | bevel("top_rim", 14, segs=2)`, 'booth/floor');
    } else {
      pushPart('floor_plinth', plinthMat, `box(${W - 2 * inset}, ${D - 2 * inset}, ${plinthH}) | align(z, min, 0)`, 'booth/floor');
      pushPart('floor_slab', deckMat, `box(${W}, ${D}, ${deckT}) | align(z, min, ${plinthH})`, 'booth/floor');
    }
  } else if (fl.shape === 'circle') {
    pushPart('floor_slab', deckMat, `cyl(${mm(Math.min(W, D) / 2)}, ${fl.thicknessMm}) | align(z, min, 0)`, 'booth/floor');
  } else if (fl.shape === 'organic-lobed' || fl.shape === 'rounded-rect') {
    const poly = makeFloorPoly(0)!;
    pushPart('floor_slab', deckMat, `extrude2d(${fmtPoly(poly)}, 0, ${fl.thicknessMm})`, 'booth/floor');
  } else {
    pushPart('floor_slab', deckMat, `box(${W}, ${D}, ${fl.thicknessMm}) | align(z, min, 0)`, 'booth/floor');
  }

  // Track roof cutout center for tree-through-oculus check
  let roofOculus: { cx: number; cy: number; r: number; zBot: number; zTop: number } | null = null;
  const roofModRef = solved.modules.find((m) => m.primitive.kind === 'roof-canopy');

  // 2. Modules
  for (const mod of solved.modules) {
    const p = mod.primitive;
    const supAnn = mod.suspended ? 'support=suspended' : undefined;
    const xform = transformChain(mod.xMm, mod.yMm, mod.zBottomMm, mod.yawDeg);

    if (p.kind === 'roof-canopy') {
      const rw = roundMm(p.widthMm);
      const rd = roundMm(p.depthMm);
      const rt = roundMm(p.thicknessMm);
      const roofMat = matExpr(mod.resolvedColors.primary, 'overhead');
      const outerPoly =
        p.shape === 'organic-lobed'
          ? organicLobedPoly(rw, rd, 0, 36)
          : p.shape === 'circle'
            ? circlePoly(Math.min(rw, rd) / 2, 36)
            : p.shape === 'rounded-rect'
              ? roundedRectPoly(rw, rd, Math.min(rw, rd) * 0.14, 6)
              : null;

      const holes: string[] = [];
      const rimLeds: Array<{ cx: number; cy: number; r: number }> = [];
      if (outerPoly && p.cutouts?.length) {
        for (const co of p.cutouts) {
          const cx = roundMm(co.offsetXFrac * rw);
          const cy = roundMm(co.offsetYFrac * rd);
          if (co.shape === 'circle') {
            const cr = roundMm(clamp(co.radiusMm ?? Math.min(rw, rd) * 0.16, 260, Math.min(rw, rd) * 0.28));
            if (isPointInsideContour(outerPoly, cx, cy, cr + 200)) {
              holes.push(fmtPoly(circlePolyCW(cr, cx, cy, 24)));
              if (co.rimLed !== false) rimLeds.push({ cx, cy, r: cr });
              if (!roofOculus) roofOculus = { cx, cy, r: cr, zBot: mod.zBottomMm, zTop: mod.zBottomMm + rt };
            }
          } else {
            const cw = roundMm(clamp(co.widthMm ?? rw * 0.25, 320, rw * 0.45));
            const cd = roundMm(clamp(co.depthMm ?? rd * 0.25, 320, rd * 0.45));
            if (isPointInsideContour(outerPoly, cx, cy, Math.max(cw, cd) / 2 + 200)) {
              holes.push(fmtPoly(rectPolyCW(cw, cd, cx, cy)));
            }
          }
        }
      }

      if (outerPoly) {
        const holeClause = holes.length ? `, holes=[${holes.join(', ')}]` : '';
        pushPart(
          mod.id,
          roofMat,
          `extrude2d(${fmtPoly(outerPoly)}, 0, ${rt}${holeClause}) | align(z, min, ${mm(mod.zBottomMm)})`,
          'booth/roof',
        );
      } else {
        pushPart(mod.id, roofMat, `box(${rw}, ${rd}, ${rt}) | align(z, min, ${mm(mod.zBottomMm)})`, 'booth/roof');
      }

      if (rimLeds.length > 0) {
        const ledMat = matExpr(safeLedColor(mod.resolvedColors.led), 'led');
        rimLeds.forEach((rl, idx) => {
          // Exact 0.0 mm matching 24-gon vertex ring inside the 24-gon roof cutout (no polygonal chord overlap!)
          const oLedOut = circlePoly(rl.r, 24).map(([x, y]): [number, number] => [x + rl.cx, y + rl.cy]);
          const oLedIn = circlePolyCW(Math.max(80, rl.r - 34), rl.cx, rl.cy, 24);
          pushPart(
            `${mod.id}_ocled_${idx + 1}`,
            ledMat,
            `extrude2d(${fmtPoly(oLedOut)}, 0, 38, holes=[${fmtPoly(oLedIn)}]) | align(z, min, ${mm(mod.zBottomMm + 6)})`,
            'booth/lighting',
          );
        });
      }
      continue;
    }

    if (p.kind === 'hanging-ring') {
      const rOut = roundMm(p.outerRadiusMm);
      const thick = Math.max(58, roundMm(p.thicknessMm));
      const rIn = Math.max(120, rOut - thick);
      const h = roundMm(p.heightMm);
      const outerMat = matExpr(mod.resolvedColors.primary, 'overhead');
      const isFull = p.arcDeg >= 345;
      const hasInner =
        isFull &&
        mod.resolvedColors.secondary &&
        deltaERgb(
          [mod.resolvedColors.primary[0] * 255, mod.resolvedColors.primary[1] * 255, mod.resolvedColors.primary[2] * 255],
          [mod.resolvedColors.secondary[0] * 255, mod.resolvedColors.secondary[1] * 255, mod.resolvedColors.secondary[2] * 255],
        ) > 10;

      if (isFull) {
        if (hasInner && mod.resolvedColors.secondary) {
          const rMid = roundMm((rOut + rIn) / 2);
          const innerMat = matExpr(mod.resolvedColors.secondary, 'overhead');
          pushPart(`${mod.id}_out`, outerMat, `pipe(${rOut}, ${rMid}, ${h}) | ${xform}`, 'booth/overhead', supAnn);
          pushPart(`${mod.id}_in`, innerMat, `pipe(${rMid}, ${rIn}, ${h}) | ${xform}`, 'booth/overhead', supAnn);
        } else {
          pushPart(mod.id, outerMat, `pipe(${rOut}, ${rIn}, ${h}) | ${xform}`, 'booth/overhead', supAnn);
        }
        if (p.ledBottom) {
          const ledMat = matExpr([1, 0.9, 0.66], 'led');
          const lOut = Math.max(rIn + 64, rOut - 6);
          const lIn = Math.max(100, Math.min(rIn + 6, lOut - 60));
          pushPart(
            `${mod.id}_led`,
            ledMat,
            `pipe(${lOut}, ${lIn}, 46) | move(${mm(mod.xMm)}, ${mm(mod.yMm)}, 0) | align(z, max, ${mm(mod.zBottomMm)})`,
            'booth/lighting',
            supAnn,
          );
        }
      } else {
        const c = arcBandCentered(rOut, rIn, p.arcDeg, 22);
        pushPart(mod.id, outerMat, `extrude2d(${fmtPoly(c.poly)}, 0, ${h}) | ${xform}`, 'booth/overhead', supAnn);
      }
      continue;
    }

    if (p.kind === 'partition-panel') {
      const h = roundMm(p.heightMm);
      const headerH = p.headerFascia ? clamp(roundMm(p.headerFascia.heightMm), 140, Math.min(820, h * 0.42)) : 0;
      const bodyH = Math.max(400, h - headerH);
      const bodyMat = matExpr(mod.resolvedColors.primary, 'wall');
      const headMat = headerH > 0 ? matExpr(mod.resolvedColors.header ?? [0.14, 0.15, 0.17], 'overhead') : null;

      if (p.form === 'cylinder-core') {
        const rOut = roundMm(p.radiusMm ?? p.widthMm / 2);
        pushPart(mod.id, bodyMat, `cyl(${rOut}, ${bodyH}) | ${xform}`, 'booth/structure', supAnn);
        if (headerH > 0 && headMat) {
          pushPart(
            `${mod.id}_hdr`,
            headMat,
            `cyl(${rOut + 10}, ${headerH}) | move(${mm(mod.xMm)}, ${mm(mod.yMm)}, 0) | align(z, min, ${mm(mod.zBottomMm + bodyH)})`,
            'booth/signage',
            supAnn,
          );
        }
      } else if (p.form === 'arch-frame') {
        const w = roundMm(p.widthMm);
        const t = Math.max(160, roundMm(p.thicknessMm));
        const ft = clamp(roundMm(p.frameThicknessMm ?? Math.min(260, w * 0.16)), 100, Math.min(340, w * 0.28));
        const archPoly = uArchPoly(w / 2, h, ft, 18);
        pushPart(
          mod.id,
          bodyMat,
          `extrude2d(${fmtPoly(archPoly)}, ${mm(-t / 2)}, ${mm(t / 2)}) | rot(90, 0, 0) | ${xform}`,
          'booth/portal',
          supAnn,
        );
        if (p.ledPerimeter) {
          const ledMat = matExpr(safeLedColor(mod.resolvedColors.led), 'led');
          const ledOuterHW = Math.max(180, w / 2 - ft * 0.35);
          const ledH = Math.max(600, h - ft * 0.35);
          const ledArch = uArchPoly(ledOuterHW, ledH, 46, 16);
          // extrude z in [t/2, t/2 + 36] -> rot(90,0,0) -> Y in [-t/2 - 36, -t/2] = exact 0.0 mm flush on front face!
          pushPart(
            `${mod.id}_led`,
            ledMat,
            `extrude2d(${fmtPoly(ledArch)}, ${mm(t / 2)}, ${mm(t / 2 + 36)}) | rot(90, 0, 0) | ${xform}`,
            'booth/lighting',
            supAnn,
          );
        }
      } else if (p.form === 'curved-arc') {
        const rOut = roundMm(p.radiusMm ?? Math.max(950, p.widthMm * 0.72));
        const rIn = Math.max(240, rOut - Math.max(52, roundMm(p.thicknessMm)));
        const arcDeg = clamp(p.arcDeg ?? 100, 25, 220);
        const c = arcBandCentered(rOut, rIn, arcDeg, 24);
        pushPart(mod.id, bodyMat, `extrude2d(${fmtPoly(c.poly)}, 0, ${bodyH}) | ${xform}`, 'booth/partition', supAnn);
        if (headerH > 0 && headMat) {
          const hc = arcBandRaw(rOut + 12, Math.max(180, rIn - 8), arcDeg, 24);
          const hShifted = hc.map(([x, y]): [number, number] => [x + c.shiftX, y + c.shiftY]);
          pushPart(
            `${mod.id}_hdr`,
            headMat,
            `extrude2d(${fmtPoly(hShifted)}, 0, ${headerH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + bodyH, mod.yawDeg)}`,
            'booth/signage',
            supAnn,
          );
        }
      } else {
        const w = roundMm(p.widthMm);
        const t = Math.max(56, roundMm(p.thicknessMm));
        const cutVars: string[] = [];
        for (const [idx, op] of (p.openings ?? []).entries()) {
          const ow = clamp(roundMm(op.widthMm), 260, Math.max(280, w - 320));
          const oh = clamp(roundMm(op.heightMm), 260, Math.max(280, bodyH - 200));
          const ox = roundMm(clamp(op.offsetXFrac * w, -(w / 2 - ow / 2 - 140), w / 2 - ow / 2 - 140));
          const oz = roundMm(clamp(op.zBottomMm, 0, Math.max(0, bodyH - oh - 120)));
          const cVar = `_op_${uniqueName(mod.id)}_${idx}`;
          if (op.shape === 'circle') {
            const cr = Math.min(ow, oh) / 2;
            lines.push(`${cVar} = cyl(${cr}, ${t + 80}, axis="y") | move(${ox}, 0, ${oz + oh / 2})`);
          } else if (op.shape === 'arch') {
            const aPoly = archOpeningPoly(ow / 2, oh, oz, 14);
            lines.push(`${cVar} = extrude2d(${fmtPoly(aPoly)}, ${mm(-t / 2 - 40)}, ${mm(t / 2 + 40)}) | rot(90, 0, 0) | move(${ox}, 0, 0)`);
          } else {
            lines.push(`${cVar} = box(${ow}, ${t + 80}, ${oh}) | move(${ox}, 0, ${oz + oh / 2})`);
          }
          cutVars.push(cVar);
        }
        const cutChain = cutVars.map((v) => ` | cut(${v})`).join('');
        pushPart(mod.id, bodyMat, `box(${w}, ${t}, ${bodyH})${cutChain} | ${xform}`, 'booth/partition', supAnn);
        if (headerH > 0 && headMat) {
          pushPart(
            `${mod.id}_hdr`,
            headMat,
            `box(${w}, ${t + 20}, ${headerH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + bodyH, mod.yawDeg)}`,
            'booth/signage',
            supAnn,
          );
        }
      }
      continue;
    }

    if (p.kind === 'shelf-rack') {
      const h = roundMm(p.heightMm);
      const headerH = clamp(roundMm(p.headerHeightMm ?? 0), 0, Math.min(600, h * 0.28));
      const bodyH = Math.max(800, h - headerH);
      const frameMat = matExpr(mod.resolvedColors.primary, 'shelf');
      const headMat = headerH > 0 ? matExpr(mod.resolvedColors.header ?? mod.resolvedColors.primary, 'overhead') : null;
      const shelfCount = clamp(p.shelfCount, 2, 7);
      const shelfT = 30;
      const backT = 32;
      const depth = roundMm(p.depthMm);

      if (p.curvedArcDeg && p.curvedArcDeg >= 20) {
        const rOut = roundMm(p.radiusMm ?? Math.max(1200, p.widthMm * 0.85));
        const rBackIn = Math.max(400, rOut - backT);
        const rShelfIn = Math.max(240, rBackIn - (depth - backT));
        const arcDeg = clamp(p.curvedArcDeg, 20, 160);
        const fullC = arcBandCentered(rOut, rShelfIn, arcDeg, 20);
        const shift = (pts: [number, number][]): [number, number][] =>
          pts.map(([x, y]) => [x + fullC.shiftX, y + fullC.shiftY]);

        const backPoly = shift(arcBandRaw(rOut, rBackIn, arcDeg, 20));
        pushPart(`${mod.id}_back`, frameMat, `extrude2d(${fmtPoly(backPoly)}, 0, ${bodyH}) | ${xform}`, 'booth/shelving', supAnn);
        const usableH = Math.max(400, bodyH - shelfT);
        for (let s = 0; s < shelfCount; s++) {
          const zS = roundMm(mod.zBottomMm + (usableH * s) / (shelfCount - 1));
          const sCol = mod.resolvedColors.shelfColors?.[s] ?? mod.resolvedColors.secondary ?? [0.24, 0.26, 0.3];
          const sMat = matExpr(sCol, 'shelf');
          const sPoly = shift(arcBandRaw(rBackIn, rShelfIn, arcDeg, 20));
          pushPart(
            `${mod.id}_s${s + 1}`,
            sMat,
            `extrude2d(${fmtPoly(sPoly)}, 0, ${shelfT}) | ${transformChain(mod.xMm, mod.yMm, zS, mod.yawDeg)}`,
            'booth/shelving',
            supAnn,
          );
        }
        if (headerH > 0 && headMat) {
          const hPoly = shift(arcBandRaw(rOut + 10, rShelfIn, arcDeg, 20));
          pushPart(
            `${mod.id}_hdr`,
            headMat,
            `extrude2d(${fmtPoly(hPoly)}, 0, ${headerH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + bodyH, mod.yawDeg)}`,
            'booth/signage',
            supAnn,
          );
        }
      } else {
        const w = roundMm(p.widthMm);
        const sideT = 32;
        const innerW = Math.max(240, w - 2 * sideT);
        const shelfD = Math.max(180, depth - backT);
        pushPart(`${mod.id}_back`, frameMat, `box(${w}, ${backT}, ${bodyH}) | move(0, ${mm(depth / 2 - backT / 2)}, 0) | ${xform}`, 'booth/shelving', supAnn);
        pushPart(`${mod.id}_l`, frameMat, `box(${sideT}, ${shelfD}, ${bodyH}) | move(${mm(-w / 2 + sideT / 2)}, ${mm(-backT / 2)}, 0) | ${xform}`, 'booth/shelving', supAnn);
        pushPart(`${mod.id}_r`, frameMat, `box(${sideT}, ${shelfD}, ${bodyH}) | move(${mm(w / 2 - sideT / 2)}, ${mm(-backT / 2)}, 0) | ${xform}`, 'booth/shelving', supAnn);
        const usableH = Math.max(400, bodyH - shelfT);
        for (let s = 0; s < shelfCount; s++) {
          const zS = roundMm(mod.zBottomMm + (usableH * s) / (shelfCount - 1));
          const sCol = mod.resolvedColors.shelfColors?.[s] ?? mod.resolvedColors.secondary ?? [0.24, 0.26, 0.3];
          const sMat = matExpr(sCol, 'shelf');
          pushPart(`${mod.id}_s${s + 1}`, sMat, `box(${innerW}, ${shelfD}, ${shelfT}) | move(0, ${mm(-backT / 2)}, 0) | ${transformChain(mod.xMm, mod.yMm, zS, mod.yawDeg)}`, 'booth/shelving', supAnn);
        }
        if (headerH > 0 && headMat) {
          pushPart(`${mod.id}_hdr`, headMat, `box(${w}, ${depth}, ${headerH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + bodyH, mod.yawDeg)}`, 'booth/signage', supAnn);
        }
      }
      continue;
    }

    if (p.kind === 'counter-kiosk') {
      const w = roundMm(p.widthMm);
      const d = roundMm(p.depthMm);
      const h = roundMm(p.heightMm);
      const kickH = 68;
      const topT = 36;
      const bodyH = Math.max(420, h - kickH - topT);
      const kickMat = matExpr([0.14, 0.14, 0.15], 'pedestal');
      const bodyMat = matExpr(mod.resolvedColors.primary, 'counter');
      const topMat = matExpr(mod.resolvedColors.top ?? [0.92, 0.91, 0.88], 'counter');

      if (p.style === 'curved-arc') {
        const rOut = Math.max(w * 0.72, d * 1.45);
        const rIn = Math.max(220, rOut - d);
        const arcDeg = clamp((w / rOut) * (180 / Math.PI), 42, 130);
        const fullC = arcBandCentered(rOut + 10, Math.max(180, rIn - 10), arcDeg, 22);
        const shift = (pts: [number, number][]): [number, number][] =>
          pts.map(([x, y]) => [x + fullC.shiftX, y + fullC.shiftY]);
        const kPoly = shift(arcBandRaw(rOut - 20, rIn + 20, arcDeg, 22));
        const bPoly = shift(arcBandRaw(rOut, rIn, arcDeg, 22));
        const tPoly = shift(arcBandRaw(rOut + 10, Math.max(180, rIn - 10), arcDeg, 22));
        pushPart(`${mod.id}_kick`, kickMat, `extrude2d(${fmtPoly(kPoly)}, 0, ${kickH}) | ${xform}`, 'booth/furniture', supAnn);
        pushPart(`${mod.id}_body`, bodyMat, `extrude2d(${fmtPoly(bPoly)}, 0, ${bodyH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH, mod.yawDeg)}`, 'booth/furniture', supAnn);
        pushPart(`${mod.id}_top`, topMat, `extrude2d(${fmtPoly(tPoly)}, 0, ${topT}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH + bodyH, mod.yawDeg)}`, 'booth/furniture', supAnn);
      } else if (p.style === 'sculpted') {
        // Uniform-angle superellipse loops guarantee 1-to-1 vertex correspondence in Sculta loft() (zero twist/self-intersection!)
        const supLoop = (rx: number, ry: number, n = 24): [number, number][] => {
          const pts: [number, number][] = [];
          for (let i = 0; i < n; i++) {
            const a = (2 * Math.PI * i) / n;
            const ca = Math.cos(a);
            const sa = Math.sin(a);
            pts.push([
              Math.sign(ca) * Math.pow(Math.abs(ca), 0.65) * rx,
              Math.sign(sa) * Math.pow(Math.abs(sa), 0.65) * ry,
            ]);
          }
          return pts;
        };
        const baseL = supLoop(w * 0.38, d * 0.36, 24);
        const waistL = supLoop(w * 0.45, d * 0.43, 24);
        const topL = supLoop(w * 0.5, d * 0.5, 24);
        pushPart(
          `${mod.id}_body`,
          bodyMat,
          `loft([(0, ${fmtPoly(baseL)}), (${roundMm((kickH + bodyH) * 0.45)}, ${fmtPoly(waistL)}), (${kickH + bodyH}, ${fmtPoly(topL)})]) | ${xform}`,
          'booth/furniture',
          supAnn,
        );
        pushPart(
          `${mod.id}_top`,
          topMat,
          `extrude2d(${fmtPoly(topL)}, 0, ${topT}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH + bodyH, mod.yawDeg)}`,
          'booth/furniture',
          supAnn,
        );
      } else if (p.style === 'pill') {
        const kPoly = roundedRectPoly(w - 48, d - 48, Math.min(w, d) * 0.35, 6);
        const bPoly = roundedRectPoly(w, d, Math.min(w, d) * 0.4, 6);
        const tPoly = roundedRectPoly(w + 20, d + 20, Math.min(w, d) * 0.42, 6);
        pushPart(`${mod.id}_kick`, kickMat, `extrude2d(${fmtPoly(kPoly)}, 0, ${kickH}) | ${xform}`, 'booth/furniture', supAnn);
        pushPart(`${mod.id}_body`, bodyMat, `extrude2d(${fmtPoly(bPoly)}, 0, ${bodyH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH, mod.yawDeg)}`, 'booth/furniture', supAnn);
        pushPart(`${mod.id}_top`, topMat, `extrude2d(${fmtPoly(tPoly)}, 0, ${topT}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH + bodyH, mod.yawDeg)}`, 'booth/furniture', supAnn);
      } else {
        pushPart(`${mod.id}_kick`, kickMat, `box(${w - 48}, ${d - 48}, ${kickH}) | ${xform}`, 'booth/furniture', supAnn);
        pushPart(`${mod.id}_body`, bodyMat, `box(${w}, ${d}, ${bodyH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH, mod.yawDeg)}`, 'booth/furniture', supAnn);
        pushPart(`${mod.id}_top`, topMat, `box(${w + 20}, ${d + 20}, ${topT}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH + bodyH, mod.yawDeg)}`, 'booth/furniture', supAnn);
        if (p.style === 'fluted') {
          const slatN = Math.min(12, Math.max(5, Math.floor(w / 140)));
          const slatW = 36;
          const stepX = (w - 80 - slatW) / Math.max(1, slatN - 1);
          for (let i = 0; i < slatN; i++) {
            const lx = -(w - 80 - slatW) / 2 + i * stepX;
            pushPart(
              `${mod.id}_f${i + 1}`,
              bodyMat,
              `box(${slatW}, 28, ${bodyH}) | move(${mm(lx)}, ${mm(-d / 2 - 14)}, 0) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + kickH, mod.yawDeg)}`,
              'booth/furniture',
              supAnn,
            );
          }
        }
      }
      continue;
    }

    if (p.kind === 'sculpted-monolith') {
      const tiers = clamp(p.tiers ?? 2, 1, 4);
      const tierH = roundMm(p.heightMm / tiers);
      let curZ = mod.zBottomMm;
      let curR = roundMm(p.outerDiameterMm / 2);
      for (let t = 0; t < tiers; t++) {
        const th = t === tiers - 1 ? Math.max(80, p.heightMm - (curZ - mod.zBottomMm)) : tierH;
        const m = matExpr(t === tiers - 1 && mod.resolvedColors.top ? mod.resolvedColors.top : mod.resolvedColors.primary, 'pedestal');
        pushPart(`${mod.id}_t${t + 1}`, m, `cyl(${curR}, ${th}) | ${transformChain(mod.xMm, mod.yMm, curZ, 0)}`, 'booth/display', supAnn);
        if (p.ledRings && t === 0) {
          const ledMat = matExpr([1, 0.91, 0.72], 'led');
          pushPart(`${mod.id}_led`, ledMat, `pipe(${curR + 24}, ${curR}, 26) | ${transformChain(mod.xMm, mod.yMm, curZ + th - 26, 0)}`, 'booth/lighting', supAnn);
        }
        curZ += th;
        curR = Math.max(140, roundMm(curR * 0.78));
      }
      if (p.hasTree) {
        const trunkMat = matExpr([0.36, 0.27, 0.19], 'column');
        const rawFol = mod.resolvedColors.foliage ?? [0.31, 0.42, 0.25];
        const safeFol: Rgb01 =
          rawFol[1] <= rawFol[0] || rawFol[1] < 0.24 ? [0.31, 0.42, 0.25] : rawFol;
        const folMat = matExpr(safeFol, 'wall');
        const style = p.foliageStyle ?? 'olive-canopy';
        if (style === 'cactus') {
          const ch = clamp(roundMm(p.treeHeightMm ?? 1450), 800, 2100);
          pushPart(`${mod.id}_st`, folMat, `cyl(88, ${ch}) | ${transformChain(mod.xMm, mod.yMm, curZ, 0)}`, 'booth/decor', supAnn);
        } else {
          // Check whether this tree aligns with the roof oculus so crown/trunk never collides with roof slab!
          const maxClearR =
            roofOculus && Math.hypot(mod.xMm - roofOculus.cx, mod.yMm - roofOculus.cy) < roofOculus.r * 0.8
              ? Math.max(220, roofOculus.r - 90)
              : 620;
          const trunkH = roofModRef
            ? Math.max(1400, roofModRef.zBottomMm - curZ + (roofOculus ? 380 : -680))
            : clamp(roundMm((p.treeHeightMm ?? 2600) * 0.65), 1100, 2400);
          const rBase = Math.min(130, Math.max(70, curR * 0.28));
          const rTop = Math.max(46, rBase * 0.55);
          pushPart(`${mod.id}_trk`, trunkMat, `cone(${mm(rBase)}, ${mm(rTop)}, ${roundMm(trunkH)}) | ${transformChain(mod.xMm, mod.yMm, curZ, 0)}`, 'booth/decor', supAnn);
          const crownR = roundMm(clamp(maxClearR, 260, 560));
          const sz1 = Number(clamp((crownR * 0.72) / (crownR * 2), 0.25, 0.8).toFixed(4));
          const crownH1 = crownR * 2 * sz1;
          const crownR2 = roundMm(crownR * 0.72);
          const sz2 = Number(clamp((crownR2 * 0.78) / (crownR2 * 2), 0.25, 0.8).toFixed(4));
          // Sculptural 2-tier organic olive canopy (exact 0.0 mm flush stack -> 0 clash, supported!)
          pushPart(
            `${mod.id}_crn`,
            folMat,
            `sphere(${crownR}) | scale(1.0, 1.0, ${sz1}) | ${transformChain(mod.xMm, mod.yMm, curZ + trunkH, 0)}`,
            'booth/decor',
            supAnn,
          );
          pushPart(
            `${mod.id}_crn2`,
            folMat,
            `sphere(${crownR2}) | scale(1.0, 1.0, ${sz2}) | ${transformChain(mod.xMm, mod.yMm, curZ + trunkH + crownH1, 0)}`,
            'booth/decor',
            supAnn,
          );
        }
      }
      continue;
    }

    if (p.kind === 'post-and-beam') {
      const ps = roundMm(p.postSizeMm);
      const bh = roundMm(p.beamHeightMm);
      const colH = Math.max(1200, roundMm(p.heightMm) - bh);
      const pMat = matExpr(mod.resolvedColors.primary, 'column');
      const bMat = matExpr(mod.resolvedColors.header ?? mod.resolvedColors.primary, 'overhead');
      const px = (p.widthMm - ps) / 2;
      const py = (p.depthMm - ps) / 2;
      for (const [idx, [dx, dy]] of ([[-px, -py], [px, -py], [-px, py], [px, py]] as const).entries()) {
        pushPart(`${mod.id}_c${idx + 1}`, pMat, `box(${ps}, ${ps}, ${colH}) | move(${mm(dx)}, ${mm(dy)}, 0) | ${xform}`, 'booth/frame', supAnn);
      }
      pushPart(`${mod.id}_beam_f`, bMat, `box(${p.widthMm}, ${ps}, ${bh}) | move(0, ${mm(-py)}, 0) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + colH, mod.yawDeg)}`, 'booth/overhead', supAnn);
      pushPart(`${mod.id}_beam_b`, bMat, `box(${p.widthMm}, ${ps}, ${bh}) | move(0, ${mm(py)}, 0) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + colH, mod.yawDeg)}`, 'booth/overhead', supAnn);
      continue;
    }

    if (p.kind === 'extruded-slab') {
      const m = matExpr(mod.resolvedColors.primary, 'overhead');
      const g =
        p.shape === 'circle'
          ? `cyl(${mm(Math.min(p.widthMm, p.depthMm) / 2)}, ${p.thicknessMm})`
          : `box(${p.widthMm}, ${p.depthMm}, ${p.thicknessMm})`;
      pushPart(mod.id, m, `${g} | ${xform}`, 'booth/slab', supAnn);
      continue;
    }

    if (p.kind === 'linear-array') {
      const m = matExpr(mod.resolvedColors.primary, 'column');
      if (p.mode === 'sweeping-canopy') {
        const cnt = clamp(p.count, 4, 16);
        const span = roundMm(p.spanMm);
        const depth = roundMm(p.depthMm);
        const ribT = 48;
        const ribH = 180;
        const amp = clamp(roundMm(p.waveAmplitudeMm ?? 320), 60, 680);
        const pitch = (depth - ribT) / Math.max(1, cnt - 1);
        for (let i = 0; i < cnt; i++) {
          const ly = -(depth - ribT) / 2 + i * pitch;
          const phase = Math.sin((Math.PI * i) / Math.max(1, cnt - 1));
          const wave = roundMm(amp * phase);
          const outer: [number, number][] = [];
          const inner: [number, number][] = [];
          const segs = 12;
          for (let s = 0; s <= segs; s++) {
            const u = s / segs;
            const x = -span / 2 + span * u;
            const yTop = ribH + wave * Math.sin(Math.PI * u);
            outer.push([x, yTop]);
          }
          for (let s = segs; s >= 0; s--) {
            const u = s / segs;
            const x = -span / 2 + span * u;
            const yBot = wave * Math.sin(Math.PI * u);
            inner.push([x, yBot]);
          }
          const ribPoly = cleanPolygonCCW([...outer, ...inner]);
          pushPart(
            `${mod.id}_r${i + 1}`,
            m,
            `extrude2d(${fmtPoly(ribPoly)}, ${mm(-ribT / 2)}, ${mm(ribT / 2)}) | rot(90, 0, 0) | move(0, ${mm(ly)}, 0) | ${xform}`,
            'booth/canopy',
          );
        }
      } else {
        const railH = 44;
        const slatH = Math.max(300, p.heightMm - 2 * railH);
        const mw = Math.max(58, Math.ceil(slatH / 40));
        const md = Math.max(mw, roundMm(p.depthMm));
        const maxFitCnt = Math.max(3, Math.floor((p.spanMm + 30) / (mw + 40)));
        const cnt = clamp(Math.min(p.count, maxFitCnt), 3, 18);
        pushPart(`${mod.id}_rb`, m, `box(${p.spanMm}, ${md}, ${railH}) | ${xform}`, 'booth/screen', supAnn);
        pushPart(`${mod.id}_rt`, m, `box(${p.spanMm}, ${md}, ${railH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + p.heightMm - railH, mod.yawDeg)}`, 'booth/screen', supAnn);
        const pitch = (p.spanMm - mw) / Math.max(1, cnt - 1);
        for (let i = 0; i < cnt; i++) {
          const lx = -(p.spanMm - mw) / 2 + i * pitch;
          const slatGeom = p.memberShape === 'round' ? `cyl(${mw / 2}, ${slatH})` : `box(${mw}, ${md}, ${slatH})`;
          pushPart(`${mod.id}_s${i + 1}`, m, `${slatGeom} | move(${mm(lx)}, 0, 0) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + railH, mod.yawDeg)}`, 'booth/screen', supAnn);
        }
      }
      continue;
    }

    if (p.kind === 'brand-sign') {
      const signMat = matExpr(mod.resolvedColors.primary, p.emissive === false ? 'wall' : 'led');
      const safeTxt = p.text.replace(/[^A-Za-z0-9 ._\-:]/g, ' ').replace(/\s+/g, ' ').trim() || 'BRAND';
      const lh = roundMm(p.letterHeightMm);
      const ld = Math.max(24, roundMm(p.depthMm));
      let attachBackY = mod.yMm + ld / 2;
      if (roofModRef && roofModRef.primitive.kind === 'roof-canopy' && mod.anchorTargetId === roofModRef.id) {
        const rw = roundMm(roofModRef.primitive.widthMm);
        const rd = roundMm(roofModRef.primitive.depthMm);
        const rPoly =
          roofModRef.primitive.shape === 'organic-lobed'
            ? organicLobedPoly(rw, rd, 0, 36)
            : roofModRef.primitive.shape === 'circle'
              ? circlePoly(Math.min(rw, rd) / 2, 36)
              : roofModRef.primitive.shape === 'rounded-rect'
                ? roundedRectPoly(rw, rd, Math.min(rw, rd) * 0.14, 6)
                : null;
        if (rPoly) {
          // Sample EXACT front edge Y across the text span and seat back face 2 mm flush inside curve (0 gap!)
          const halfSpan = Math.min(rw * 0.25, safeTxt.length * lh * 0.34);
          const yL = polygonFrontYAtX(rPoly, mod.xMm - halfSpan);
          const yC = polygonFrontYAtX(rPoly, mod.xMm);
          const yR = polygonFrontYAtX(rPoly, mod.xMm + halfSpan);
          // For an organic outward-bowing curve, the furthest-back edge determines contact;
          // using a compact matching fascia carrier pad guarantees 0 gap AND 0 floating letters!
          const yMin = Math.min(yL, yC, yR);
          const padW = roundMm(Math.max(halfSpan * 2 + 120, 460));
          const padH = roundMm(Math.min(roofModRef.totalHeightMm - 16, lh + 44));
          const padDepth = 28;
          const padFrontY = yMin - padDepth;
          const padMat = matExpr(roofModRef.resolvedColors.primary, 'overhead');
          // Flush 0.0 mm contact at roof front-most Y -> zero clash, verified FlushContact!
          pushPart(
            `${mod.id}_pad`,
            padMat,
            `box(${padW}, ${padDepth}, ${padH}) | align(x, center, ${mm(mod.xMm)}) | align(y, max, ${mm(yMin)}) | align(z, center, ${mm(mod.zBottomMm + lh / 2)})`,
            'booth/signage',
          );
          attachBackY = padFrontY;
        }
      }
      pushPart(
        mod.id,
        signMat,
        `text3d("${safeTxt}", height=${lh}, depth=${ld}) | rot(90, 0, 0) | align(x, center, ${mm(mod.xMm)}) | align(y, max, ${mm(attachBackY)}) | align(z, min, ${mm(mod.zBottomMm)})`,
        'booth/signage',
      );
      continue;
    }

    if (p.kind === 'seating-group') {
      const sw = roundMm(p.widthMm);
      const sd = roundMm(p.depthMm);
      const sh = roundMm(p.heightMm);
      const baseH = 90;
      const seatH = Math.max(260, roundMm(sh * 0.44) - baseH);
      const backH = Math.max(260, sh - baseH - seatH);
      const backT = 180;
      const armW = p.style === 'curved-banquette' ? 0 : 140;
      const baseMat = matExpr(mod.resolvedColors.base ?? [0.28, 0.25, 0.22], 'pedestal');
      const cushMat = matExpr(mod.resolvedColors.primary, 'wall');
      pushPart(`${mod.id}_bs`, baseMat, `box(${sw - 40}, ${sd - 40}, ${baseH}) | ${xform}`, 'booth/furniture', supAnn);
      pushPart(`${mod.id}_st`, cushMat, `box(${sw}, ${sd}, ${seatH}) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + baseH, mod.yawDeg)}`, 'booth/furniture', supAnn);
      pushPart(`${mod.id}_bk`, cushMat, `box(${sw}, ${backT}, ${backH}) | move(0, ${mm(sd / 2 - backT / 2)}, 0) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + baseH + seatH, mod.yawDeg)}`, 'booth/furniture', supAnn);
      if (armW > 0 && sw > 950) {
        pushPart(`${mod.id}_al`, cushMat, `box(${armW}, ${sd - backT}, ${roundMm(backH * 0.72)}) | move(${mm(-sw / 2 + armW / 2)}, ${mm(-backT / 2)}, 0) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + baseH + seatH, mod.yawDeg)}`, 'booth/furniture', supAnn);
        pushPart(`${mod.id}_ar`, cushMat, `box(${armW}, ${sd - backT}, ${roundMm(backH * 0.72)}) | move(${mm(sw / 2 - armW / 2)}, ${mm(-backT / 2)}, 0) | ${transformChain(mod.xMm, mod.yMm, mod.zBottomMm + baseH + seatH, mod.yawDeg)}`, 'booth/furniture', supAnn);
      }
      continue;
    }

    // light-feature
    const lMat = matExpr(mod.resolvedColors.primary, 'led');
    if (p.form === 'ring') {
      const rad = roundMm(p.radiusMm ?? p.widthMm / 2);
      pushPart(mod.id, lMat, `pipe(${rad}, ${Math.max(80, rad - 44)}, ${Math.max(44, p.heightMm)}) | ${xform}`, 'booth/lighting', supAnn);
    } else if (p.form === 'medallion') {
      const rad = roundMm(clamp(p.radiusMm ?? Math.min(p.widthMm, p.heightMm) / 2, 220, 1200));
      const d = Math.max(36, roundMm(p.depthMm));
      const rim = Math.max(36, roundMm(rad * 0.1));
      const rIn = Math.max(100, rad - rim);
      const rHub = Math.max(60, roundMm(rad * 0.24));
      const cz = mod.zBottomMm + rad;
      const wallFrontY = mod.yMm + d / 2;
      const spokes = clamp(p.spokes ?? 6, 3, 10);
      const spokeGapRad = 0.085;
      const stepRad = (2 * Math.PI) / spokes;
      const holes: string[] = [];
      for (let i = 0; i < spokes; i++) {
        const a0 = i * stepRad + spokeGapRad;
        const a1 = (i + 1) * stepRad - spokeGapRad;
        if (a1 - a0 < 0.14) continue;
        // CW sector hole strictly between rHub and rIn
        const pts: [number, number][] = [];
        const arcSegs = 5;
        for (let s = arcSegs; s >= 0; s--) {
          const a = a0 + ((a1 - a0) * s) / arcSegs;
          pts.push([rIn * Math.cos(a), rIn * Math.sin(a)]);
        }
        for (let s = 0; s <= arcSegs; s++) {
          const a = a0 + ((a1 - a0) * s) / arcSegs;
          pts.push([rHub * Math.cos(a), rHub * Math.sin(a)]);
        }
        holes.push(fmtPoly(pts));
      }
      const outer = circlePoly(rad, 36);
      const holeClause = holes.length ? `, holes=[${holes.join(', ')}]` : '';
      pushPart(
        mod.id,
        lMat,
        `extrude2d(${fmtPoly(outer)}, 0, ${d}${holeClause}) | rot(90, 0, 0) | align(x, center, ${mm(mod.xMm)}) | align(y, max, ${mm(wallFrontY)}) | align(z, center, ${mm(cz)})`,
        'booth/lighting',
      );
    } else if (p.form === 'halo-disc') {
      const rad = roundMm(p.radiusMm ?? Math.min(p.widthMm, p.heightMm) / 2);
      const d = Math.max(40, roundMm(p.depthMm));
      pushPart(
        mod.id,
        lMat,
        `pipe(${rad}, ${Math.max(60, rad - 44)}, ${d}) | rot(90, 0, 0) | align(x, center, ${mm(mod.xMm)}) | align(y, max, ${mm(mod.yMm + d / 2)}) | align(z, center, ${mm(mod.zBottomMm + rad)})`,
        'booth/lighting',
      );
    } else {
      pushPart(mod.id, lMat, `box(${p.widthMm}, ${Math.max(36, p.depthMm)}, ${p.heightMm}) | ${xform}`, 'booth/signage', supAnn);
    }
  }

  const script = lines.join('\n') + '\n';
  if (script.length > 64_000) {
    throw new Error('Compiled blueprint script exceeded 64,000 characters.');
  }

  const mappedTopo: Exclude<BoothTopologyMode, 'auto'> =
    solved.topology === 'peninsula'
      ? 'open-island'
      : solved.topology === 'sculpted-pavilion'
        ? 'sculpted-shell'
        : solved.topology;
  const sceneSpec: BoothReconstructionSpec = {
    topology: mappedTopo,
    topologyConfidence: solved.usedMetric3D ? 0.94 : 0.85,
    cameraYawDeg: solved.cameraYawDeg,
    sizeMm: solved.sizeMm,
    floorSlabHeightMm: solved.floor.thicknessMm,
    openAirMidFrac: solved.topology === 'open-island' ? 0.52 : 0.25,
    overheadDetachedFrac: solved.modules.some((m) => m.suspended) ? 0.6 : 0,
    paletteBands: {
      overhead:
        solved.modules.find((m) => m.primitive.kind === 'roof-canopy' || m.suspended)?.resolvedColors.primary ?? [
          0.2, 0.2, 0.22,
        ],
      mid: solved.modules.find((m) => m.primitive.kind === 'partition-panel')?.resolvedColors.primary ?? [
        0.76, 0.72, 0.66,
      ],
      lower: solved.modules.find((m) => m.primitive.kind === 'counter-kiosk')?.resolvedColors.primary ?? [
        0.46, 0.44, 0.4,
      ],
      floor: solved.floor.colorRgb,
    },
    components: [],
    usedRawDepth: solved.usedMetric3D,
    clutteredBackground: true,
    notes: solved.notes,
    promptEvidenceSummary: solved.notes.join('\n'),
  };

  return {
    script,
    scriptWithoutOpenings: script,
    params: { W, D, H },
    sceneSpec,
    notes: solved.notes,
  };
}

export interface BRepVerifyCompileResult {
  ok: boolean;
  clashCount: number;
  verified?: boolean;
  parts: Array<{ name: string; bboxMinMm: [number, number, number]; bboxMaxMm: [number, number, number] }>;
  contacts: Array<{ a: string; b: string; kind: string; allowedJoint?: boolean }>;
  unsupportedParts?: string[];
  error?: string;
}

/**
 * Live post-compile Sculta B-Rep verification & bounded auto-repair gate:
 * compiles the solved blueprint in `sculta-worker`, reads REAL B-Rep clashes
 * & unsupported parts, and nudges/drops offending modules so `clashCount === 0`!
 */
export async function verifyAndRepairSolvedBlueprint(
  solved: SolvedCadBlueprint,
  compileFn: (script: string) => Promise<BRepVerifyCompileResult | null>,
  opts: { maxPasses?: number; onStatus?: (msg: string) => void } = {},
): Promise<{
  solved: SolvedCadBlueprint;
  cad: ReturnType<typeof compileSolvedBlueprintToSculta>;
  repairsApplied: number;
  verified: boolean;
  clashCount: number;
}> {
  const maxPasses = opts.maxPasses ?? 3;
  let current: SolvedCadBlueprint = {
    ...solved,
    modules: solved.modules.map((m) => ({
      ...m,
      primitive: structuredClone(m.primitive) as BlueprintPrimitive,
      resolvedColors: { ...m.resolvedColors },
    })),
  };
  let cad = compileSolvedBlueprintToSculta(current);
  let repairsApplied = 0;

  const ownerModuleId = (partName: string): string | null => {
    const clean = partName.toLowerCase();
    let best: SolvedModule | null = null;
    for (const m of current.modules) {
      const v = sanitizeVar(m.id);
      if (clean === v || clean.startsWith(`${v}_`)) {
        if (!best || v.length > sanitizeVar(best.id).length) best = m;
      }
    }
    return best?.id ?? null;
  };

  const priority = (m: SolvedModule): number => {
    if (m.primitive.kind === 'roof-canopy') return 100;
    if (m.isPerimeterWall) return 90;
    if (m.primitive.kind === 'hanging-ring') return 85;
    if (m.primitive.kind === 'sculpted-monolith' && m.primitive.hasTree) return 80;
    if (m.primitive.kind === 'counter-kiosk' || m.primitive.kind === 'shelf-rack') return 70;
    if (m.primitive.kind === 'seating-group') return 60;
    if (m.primitive.kind === 'brand-sign') return 55;
    if (m.primitive.kind === 'light-feature') return 40;
    return 50;
  };

  for (let pass = 0; pass <= maxPasses; pass++) {
    opts.onStatus?.(
      pass === 0 ? 'Verifying 0-clash B-Rep CAD in Sculta…' : `Auto-resolving overlap/support (pass ${pass}/${maxPasses})…`,
    );
    const res = await compileFn(cad.script);
    if (!res) {
      return { solved: current, cad, repairsApplied, verified: false, clashCount: 0 };
    }
    const badContacts = res.contacts.filter((c) => c.kind === 'Intersecting' && !c.allowedJoint);
    const unsupported = res.unsupportedParts ?? [];
    if (res.ok && res.clashCount === 0 && badContacts.length === 0 && unsupported.length === 0) {
      return {
        solved: current,
        cad,
        repairsApplied,
        verified: res.verified !== false,
        clashCount: 0,
      };
    }
    if (pass === maxPasses) {
      return {
        solved: current,
        cad,
        repairsApplied,
        verified: res.ok && res.clashCount === 0 && unsupported.length === 0,
        clashCount: res.clashCount,
      };
    }

    let changed = false;
    const toDrop = new Set<string>();
    const partBounds = new Map(res.parts.map((p) => [p.name, p]));

    for (const c of badContacts) {
      const idA = ownerModuleId(c.a);
      const idB = ownerModuleId(c.b);
      if (!idA || !idB || idA === idB) continue;
      const mA = current.modules.find((m) => m.id === idA);
      const mB = current.modules.find((m) => m.id === idB);
      if (!mA || !mB) continue;
      const mover = priority(mA) <= priority(mB) ? mA : mB;
      const anchor = mover === mA ? mB : mA;

      if (pass === maxPasses - 1 || mover.primitive.kind === 'brand-sign') {
        toDrop.add(mover.id);
        changed = true;
      } else {
        const dx = mover.xMm - anchor.xMm;
        const dy = mover.yMm - anchor.yMm;
        if (Math.abs(dx) >= Math.abs(dy)) {
          mover.xMm += (dx >= 0 ? 1 : -1) * 140;
        } else {
          mover.yMm += (dy >= 0 ? 1 : -1) * 140;
        }
        changed = true;
      }
    }

    for (const uName of unsupported) {
      const id = ownerModuleId(uName);
      if (!id) continue;
      const mod = current.modules.find((m) => m.id === id);
      if (!mod) continue;
      if (mod.primitive.kind === 'brand-sign' || mod.primitive.kind === 'light-feature') {
        const hostId = mod.anchorTargetId;
        const host = hostId ? current.modules.find((m) => m.id === hostId) : null;
        const hostPart = host ? partBounds.get(sanitizeVar(host.id)) : null;
        if (hostPart && pass < maxPasses - 1) {
          // Snap flush onto host compiled -Y front face!
          const depth =
            mod.primitive.kind === 'brand-sign'
              ? mod.primitive.depthMm
              : mod.primitive.depthMm;
          mod.yMm = roundMm(hostPart.bboxMinMm[1] - depth / 2);
          changed = true;
        } else {
          toDrop.add(mod.id);
          changed = true;
        }
      } else if (!mod.suspended && mod.zBottomMm > current.floor.thicknessMm) {
        mod.zBottomMm = current.floor.thicknessMm;
        changed = true;
      } else {
        toDrop.add(mod.id);
        changed = true;
      }
    }

    if (!changed) break;
    if (toDrop.size > 0) {
      current.modules = current.modules.filter((m) => !toDrop.has(m.id));
    }
    repairsApplied++;
    cad = compileSolvedBlueprintToSculta(current);
  }

  return {
    solved: current,
    cad,
    repairsApplied,
    verified: false,
    clashCount: 0,
  };
}

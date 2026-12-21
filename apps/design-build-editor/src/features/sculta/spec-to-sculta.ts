// apps/design-build-editor/src/features/sculta/spec-to-sculta.ts
// Precision architectural composition compiler: converts a Vision-AI structured
// design blueprint (WallElevationSpec or FloorInstallationSpec) into a rich,
// 20-55 part, strictly disjoint, ZERO-CLASH Sculta-Pipe v0.4.6 CAD script with
// silky-smooth Bezier curves, recessed glowing LED coves, fluted joinery, framed
// shelving niches, floating consoles, and floor-to-ceiling sculptural features.

import type { HostWallContextMm } from 'design-build-export-services';
import type { SceneDesignContext } from './scene-context';

export type Rgb01 = [number, number, number];

// ------------------------------------------------------------------ Wall Elevation Spec

export interface WallBaseConsoleSpec {
  /** Normalized horizontal span along wall [0..1] (0=left, 1=right). */
  u0: number;
  u1: number;
  /** Console body height in mm (typically 280..460). */
  heightMm: number;
  /** Height of floating toe-kick shadow gap off floor in mm (typically 60..140). */
  floatMm?: number;
  /** Total protrusion depth from wall in mm (typically 320..440). */
  depthMm?: number;
  /** Number of drawer/door fronts with crisp 4mm reveal gaps. */
  drawerCount?: number;
  colorRgb?: Rgb01;
  topColorRgb?: Rgb01;
  underLed?: boolean;
  topLed?: boolean;
}

export interface WallRecessedShelfNicheSpec {
  kind: 'recessed-shelf-niche';
  label?: string;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  shelfCount: number;
  frameWidthMm?: number;
  backColorRgb?: Rgb01;
  frameColorRgb?: Rgb01;
  shelfColorRgb?: Rgb01;
  ledPerShelf?: boolean;
  ledPerimeter?: boolean;
}

export interface WallFlutedNicheSpec {
  kind: 'fluted-niche';
  label?: string;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  slatCount?: number;
  recessed?: boolean;
  frameWidthMm?: number;
  slatColorRgb?: Rgb01;
  backColorRgb?: Rgb01;
  frameColorRgb?: Rgb01;
  ledPerimeter?: boolean;
}

export interface WallCurvedGypsumSweepSpec {
  kind: 'curved-gypsum-sweep';
  label?: string;
  /**
   * Closed 2D elevation contour in normalized [u, v] (u: 0..1 left-to-right,
   * v: 0..1 floor-to-ceiling). Can also include curved arcs — segments longer
   * than 2 points along a smooth bend are resampled via Catmull-Rom spline!
   */
  contourUV: [number, number][];
  /** Optional smooth curve edge control points [u, v][] to trace with glowing LED cove ribbon. */
  ledCurveUV?: [number, number][];
  /** Optional horizontal architectural shadow-reveal groove heights (normalized v in 0..1). */
  horizontalGroovesV?: number[];
  /** Optional backlit horizontal ledge under the main sweep [u0, u1, v]. */
  ledHorizontalBar?: [number, number, number];
  /** Protrusion thickness of this sculpted layer in mm (default 58). */
  thicknessMm?: number;
  colorRgb?: Rgb01;
  ledGlowRgb?: Rgb01;
}

export interface WallVerticalChannelSpec {
  kind: 'vertical-channel';
  label?: string;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  colorRgb?: Rgb01;
  ledSide?: 'left' | 'right' | 'both' | 'none';
}

export interface WallSteppedReliefSpec {
  kind: 'stepped-relief';
  label?: string;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  tiers?: number;
  archTop?: boolean;
  colorRgb?: Rgb01;
  trimColorRgb?: Rgb01;
  ledCove?: boolean;
}

export interface WallFocalFeatureSpec {
  kind: 'focal-frame';
  label?: string;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  shape?: 'rect' | 'arch' | 'circle';
  surface?: 'mirror' | 'tv-screen' | 'stone' | 'artwork' | 'plaster';
  colorRgb?: Rgb01;
  frameColorRgb?: Rgb01;
  ledHalo?: boolean;
  /** Optional illuminated radial spokes inside a circular focal medallion (4..16). */
  radialSpokes?: number;
}

export interface WallSconceSpec {
  kind: 'wall-sconce';
  label?: string;
  /** Horizontal center u in [0..1] along wall. */
  u: number;
  /** Vertical center v in [0..1] along wall. */
  v: number;
  heightMm?: number;
  widthMm?: number;
  colorRgb?: Rgb01;
}

export interface WallSculptedBasReliefSpec {
  kind: 'sculpted-bas-relief';
  label?: string;
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  /** Sculptural 3D relief family extracted from the reference photo (ignoring foreground furniture!). */
  pattern: 'organic-swirl' | 'flowing-waves' | 'dune-ripples' | 'geometric-facets' | 'radial-burst';
  /** Focal vortex / ripple centers in normalized wall [u, v] coordinates (1..3 centers). */
  vortexCentersUV?: [number, number][];
  /** Primary wave/ridge frequency across wall (typically 2.5..6.5). */
  waveFrequency?: number;
  /** Primary ridge tilt angle in degrees (-60..60). */
  waveAngleDeg?: number;
  /** Physical carved 3D relief amplitude in mm (typically 38..78). */
  reliefDepthMm?: number;
  /** Optional tight [uMin, vMin, uMax, vMax] crop of ONLY the unobstructed carved wall (excluding sofas/tables/vases/lamps/curtains). */
  reliefCropUV?: [number, number, number, number];
  /** Optional subtle horizontal CNC panel joint lines. */
  horizontalSeams?: boolean;
  colorRgb?: Rgb01;
  ledTopBottom?: boolean;
}

export type WallElevationElementSpec =
  | WallRecessedShelfNicheSpec
  | WallFlutedNicheSpec
  | WallCurvedGypsumSweepSpec
  | WallVerticalChannelSpec
  | WallSteppedReliefSpec
  | WallFocalFeatureSpec
  | WallSconceSpec
  | WallSculptedBasReliefSpec;

export interface WallElevationSpec {
  kind: 'wall-elevation';
  title: string;
  /** Tight normalized [uMin, vMin, uMax, vMax] crop of the feature wall inside the reference photo (excludes ceiling/floor/side walls). */
  referenceCropUV?: [number, number, number, number];
  /** Natural architectural width / height ratio of the cropped feature wall in the reference photo (e.g. 1.05 for square 3-bay, 1.45 for wide TV wall). */
  referenceAspectRatio?: number;
  /** How the design adapts to wider/opening-split walls without distorting proportions. */
  distributionMode?: 'focal-composition' | 'continuous-relief';
  /** Overall plaster / gypsum backing finish color. */
  backingColorRgb?: Rgb01;
  /** Optional recessed warm ambient wash behind upper wall. */
  coveTopLed?: boolean;
  /** Optional full-width or partial low floating TV/credenza console. */
  baseConsole?: WallBaseConsoleSpec | null;
  /** Composable architectural features visible in the reference design. */
  elements: WallElevationElementSpec[];
}

// ------------------------------------------------------------------ Floor Installation Spec

export interface FloorSculptedColumnSpec {
  kind: 'sculpted-column';
  label?: string;
  /** Radial profile control points [radiusMm, heightFrac(0..1)][] from plinth top to crown bottom. */
  profileRV: [number, number][];
  /** Number of radial sculpted petals / fins / flutes around 360 deg (0 for smooth column). */
  petalCount?: number;
  /** Outer protrusion of sculpted petal ribs beyond core in mm. */
  ribDepthMm?: number;
  /** Rib thickness in mm. */
  ribThickMm?: number;
  coreColorRgb?: Rgb01;
  ribColorRgb?: Rgb01;
  trimColorRgb?: Rgb01;
  materialCode?: string;
  crownHaloLed?: boolean;
  verticalAccentLeds?: boolean;
}

export interface FloorArchPavilionSpec {
  kind: 'arch-pavilion';
  label?: string;
  ribCount?: number;
  widthMm?: number;
  depthMm?: number;
  heightMm?: number;
  hasCounter?: boolean;
  hasDeck?: boolean;
  ribColorRgb?: Rgb01;
  accentColorRgb?: Rgb01;
  ledStrips?: boolean;
}

export interface FloorCanopyRingSpec {
  kind: 'canopy-ring';
  label?: string;
  outerRadiusMm: number;
  innerRadiusMm: number;
  heightMm: number;
  zBottomMm: number;
  xMm?: number;
  yMm?: number;
  colorRgb?: Rgb01;
  ledUnderside?: boolean;
}

export interface FloorCounterUnitSpec {
  kind: 'counter-unit';
  label?: string;
  xMm?: number;
  yMm?: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  style?: 'rect' | 'fluted' | 'sculpted' | 'curved';
  fluted?: boolean;
  glassShowcase?: boolean;
  bodyColorRgb?: Rgb01;
  topColorRgb?: Rgb01;
  ledToeKick?: boolean;
}

export interface FloorBackdropTowerSpec {
  kind: 'backdrop-tower';
  label?: string;
  xMm?: number;
  yMm?: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  shelfCount?: number;
  lightboxPanel?: boolean;
  colorRgb?: Rgb01;
  accentColorRgb?: Rgb01;
}

export interface FloorSculptedPavilionSpec {
  kind: 'sculpted-pavilion';
  label?: string;
  widthMm?: number;
  depthMm?: number;
  heightMm?: number;
  cornerRadiusMm?: number;
  roofThicknessMm?: number;
  pierWidthMm?: number;
  pierLayout?: 'left-portal-and-back' | 'four-corners' | 'three-piers' | 'back-wall-and-flank';
  oculusDiameterMm?: number;
  /** Normalized horizontal offset of oculus [-0.36..+0.36] (- left, + right). */
  oculusOffsetXFrac?: number;
  /** Normalized forward offset of oculus [-0.36..+0.36] (+ front aisle, - back). */
  oculusOffsetFrontFrac?: number;
  oculusRingLed?: boolean;
  organicLobe?: boolean;
  plinthHeightMm?: number;
  plinthLed?: boolean;
  fasciaLedBand?: boolean;
  shellColorRgb?: Rgb01;
  plinthColorRgb?: Rgb01;
}

export interface FloorArchPortalSpec {
  kind: 'arch-portal';
  label?: string;
  xMm?: number;
  yMm?: number;
  rotationDeg?: number;
  widthMm?: number;
  depthMm?: number;
  heightMm?: number;
  frameThicknessMm?: number;
  ledPerimeter?: boolean;
  colorRgb?: Rgb01;
}

export interface FloorSlatScreenSpec {
  kind: 'slat-screen';
  label?: string;
  xMm?: number;
  yMm?: number;
  rotationDeg?: number;
  widthMm?: number;
  heightMm?: number;
  slatCount?: number;
  slatWidthMm?: number;
  slatDepthMm?: number;
  slatShape?: 'round' | 'rect';
  includeRails?: boolean;
  colorRgb?: Rgb01;
}

export interface FloorSteppedPlinthSpec {
  kind: 'stepped-plinth';
  label?: string;
  xMm?: number;
  yMm?: number;
  shape?: 'circle' | 'rounded-rect';
  outerDiameterMm?: number;
  tiers?: number;
  totalHeightMm?: number;
  tierColorRgb?: Rgb01;
  topColorRgb?: Rgb01;
  ledRings?: boolean;
  featureTop?: 'none' | 'planter-tree' | 'pedestal' | 'sculpture';
  featureHeightMm?: number;
}

export type FloorInstallationModuleSpec =
  | FloorSculptedColumnSpec
  | FloorArchPavilionSpec
  | FloorCanopyRingSpec
  | FloorCounterUnitSpec
  | FloorBackdropTowerSpec
  | FloorSculptedPavilionSpec
  | FloorArchPortalSpec
  | FloorSlatScreenSpec
  | FloorSteppedPlinthSpec;

export interface FloorInstallationSpec {
  kind: 'floor-installation';
  title: string;
  /** Tight normalized [uMin, vMin, uMax, vMax] crop of the unit itself inside the reference photo. */
  referenceCropUV?: [number, number, number, number];
  widthMm?: number;
  depthMm?: number;
  heightMm?: number;
  fullCeilingHeight?: boolean;
  /** Optional circular or rectangular platform deck / plinth. */
  baseDeck?: {
    shape: 'rect' | 'circle';
    widthMm: number;
    depthMm: number;
    heightMm: number;
    colorRgb?: Rgb01;
    ledEdge?: boolean;
  } | null;
  modules: FloorInstallationModuleSpec[];
}

export interface BasReliefHeightmapGrid {
  width: number;
  height: number;
  encoding: 'u16-le';
  sourceAspect: number;
  dataBase64: string;
  engine?: string;
  cncHeightmapPngBase64?: string;
}

export interface BasReliefDisplacementSpec {
  /** Destination on the wall, normalized from its top-left corner. */
  bounds?: { left: number; right: number; top: number; bottom: number };
  pattern: 'organic-swirl' | 'flowing-waves' | 'dune-ripples' | 'geometric-facets' | 'radial-burst';
  vortexCentersUV: [number, number][];
  waveFrequency: number;
  waveAngleDeg: number;
  reliefDepthMm: number;
  horizontalSeams: boolean;
  /** Natural aspect ratio (width / height) of one reference tile so 3D reliefs never stretch on wide walls. */
  referenceAspectRatio?: number;
  /** Optional unobstructed wall crop UV [uMin, vMin, uMax, vMax] for exact photo-to-relief depth extraction. */
  reliefCropUV?: [number, number, number, number];
  /** Optional exact deterministic 16-bit depth heightmap extracted from the uploaded reference photo (Depth Anything V2 Small). */
  heightmap?: BasReliefHeightmapGrid;
}

/** Extracts the primary sculpted bas-relief 3D displacement config from a WallElevationSpec if present. */
export function extractBasReliefDisplacement(spec: WallElevationSpec): BasReliefDisplacementSpec | null {
  const el = (spec.elements ?? []).find((e): e is WallSculptedBasReliefSpec => e?.kind === 'sculpted-bas-relief');
  if (!el) return null;
  const centers: [number, number][] =
    Array.isArray(el.vortexCentersUV) && el.vortexCentersUV.length > 0
      ? el.vortexCentersUV.slice(0, 3).map(([u, v]) => [clamp(u, 0.05, 0.95), clamp(v, 0.05, 0.95)])
      : [
          [0.24, 0.48],
          [0.78, 0.78],
        ];
  return {
    pattern: el.pattern ?? 'organic-swirl',
    vortexCentersUV: centers,
    waveFrequency: clamp(el.waveFrequency ?? 4.2, 1.5, 9),
    waveAngleDeg: clamp(el.waveAngleDeg ?? 18, -75, 75),
    reliefDepthMm: clamp(el.reliefDepthMm ?? 68, 34, 95),
    horizontalSeams: el.horizontalSeams === true,
    referenceAspectRatio: clamp(spec.referenceAspectRatio ?? 1.45, 0.85, 2.2),
    reliefCropUV: el.reliefCropUV ?? spec.referenceCropUV,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));
}

function rgb(c: Rgb01 | undefined, fallback: Rgb01): string {
  const arr = Array.isArray(c) && c.length >= 3 ? c : fallback;
  const r = clamp(Number(arr[0]), 0.04, 1.0).toFixed(3);
  const g = clamp(Number(arr[1]), 0.04, 1.0).toFixed(3);
  const b = clamp(Number(arr[2]), 0.04, 1.0).toFixed(3);
  return `(${r}, ${g}, ${b})`;
}

function num(v: number): string {
  return Number.isFinite(v) ? String(Math.round(v * 10) / 10) : '0';
}

function safeId(raw: string, idx: number): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  return `${clean || 'part'}_${idx}`;
}

function cross2D(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsProperlyIntersect2D(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number],
): boolean {
  // Fast bbox reject
  if (
    Math.max(a[0], b[0]) < Math.min(c[0], d[0]) - 0.5 ||
    Math.max(c[0], d[0]) < Math.min(a[0], b[0]) - 0.5 ||
    Math.max(a[1], b[1]) < Math.min(c[1], d[1]) - 0.5 ||
    Math.max(c[1], d[1]) < Math.min(a[1], b[1]) - 0.5
  ) {
    return false;
  }
  const d1 = cross2D(a[0], a[1], b[0], b[1], c[0], c[1]);
  const d2 = cross2D(a[0], a[1], b[0], b[1], d[0], d[1]);
  const d3 = cross2D(c[0], c[1], d[0], d[1], a[0], a[1]);
  const d4 = cross2D(c[0], c[1], d[0], d[1], b[0], b[1]);
  if (((d1 > 1e-4 && d2 < -1e-4) || (d1 < -1e-4 && d2 > 1e-4)) && ((d3 > 1e-4 && d4 < -1e-4) || (d3 < -1e-4 && d4 > 1e-4))) {
    return true;
  }
  // Also catch collinear overlapping edges (which cause B-Rep self-intersection!)
  const onSeg = (p: [number, number], q: [number, number], r: [number, number]) =>
    r[0] >= Math.min(p[0], q[0]) - 0.5 &&
    r[0] <= Math.max(p[0], q[0]) + 0.5 &&
    r[1] >= Math.min(p[1], q[1]) - 0.5 &&
    r[1] <= Math.max(p[1], q[1]) + 0.5;
  if (Math.abs(d1) <= 1e-3 && onSeg(a, b, c)) return true;
  if (Math.abs(d2) <= 1e-3 && onSeg(a, b, d)) return true;
  if (Math.abs(d3) <= 1e-3 && onSeg(c, d, a)) return true;
  if (Math.abs(d4) <= 1e-3 && onSeg(c, d, b)) return true;
  return false;
}

/**
 * Untangles any crossing edges in a closed 2D polygon via 2-opt segment reversals
 * (strictly decreasing total perimeter -> guaranteed convergence to a simple polygon)
 * so Sculta's B-Rep `extrude2d` NEVER fails with self-intersecting surfaces!
 */
function untangleSimplePolygon2D(pts: [number, number][]): [number, number][] {
  const poly = pts.map(([x, y]): [number, number] => [x, y]);
  const n = poly.length;
  if (n < 4) return poly;
  for (let pass = 0; pass < 32; pass++) {
    let swapped = false;
    for (let i = 0; i < n; i++) {
      const iNext = (i + 1) % n;
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue; // adjacent edges share vertex 0
        const jNext = (j + 1) % n;
        if (segmentsProperlyIntersect2D(poly[i]!, poly[iNext]!, poly[j]!, poly[jNext]!)) {
          // 2-opt reversal of [iNext .. j]
          let lo = iNext;
          let hi = j;
          while (lo < hi) {
            const tmp = poly[lo]!;
            poly[lo] = poly[hi]!;
            poly[hi] = tmp;
            lo++;
            hi--;
          }
          swapped = true;
          break;
        }
      }
      if (swapped) break;
    }
    if (!swapped) break;
  }
  return poly;
}

/** Ensures 2D polygon points are strictly simple (zero self-intersections), non-degenerate, and CCW. */
export function cleanPolygonCCW(pts: [number, number][]): [number, number][] {
  const dedup: [number, number][] = [];
  for (const [x, y] of pts) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const prev = dedup[dedup.length - 1];
    if (!prev || Math.hypot(x - prev[0], y - prev[1]) >= 6) {
      dedup.push([x, y]);
    }
  }
  if (dedup.length >= 2) {
    const first = dedup[0]!;
    const last = dedup[dedup.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 6) dedup.pop();
  }
  if (dedup.length < 3) return [];

  // Untangle any self-intersecting edges first
  const simple = untangleSimplePolygon2D(dedup);

  // Strip near-zero hairpin spikes & redundant collinear points
  const pruned: [number, number][] = [];
  for (let i = 0; i < simple.length; i++) {
    const prev = simple[(i - 1 + simple.length) % simple.length]!;
    const cur = simple[i]!;
    const next = simple[(i + 1) % simple.length]!;
    const v1x = cur[0] - prev[0], v1y = cur[1] - prev[1];
    const v2x = next[0] - cur[0], v2y = next[1] - cur[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 5 || l2 < 5) continue;
    const cosAng = (v1x * v2x + v1y * v2y) / (l1 * l2);
    // Drop 180-deg hairpin folds or strictly collinear redundant midpoints
    if (cosAng < -0.985 || cosAng > 0.9995) continue;
    pruned.push(cur);
  }
  const finalPts = pruned.length >= 3 ? untangleSimplePolygon2D(pruned) : simple;
  if (finalPts.length < 3) return [];

  let area2 = 0;
  for (let i = 0; i < finalPts.length; i++) {
    const a = finalPts[i]!;
    const b = finalPts[(i + 1) % finalPts.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (Math.abs(area2) < 120) return [];
  if (area2 < 0) finalPts.reverse();
  return finalPts;
}

/**
 * Smooths curved interior vertices of a polyline or closed contour via
 * variation-diminishing Chaikin corner-cutting while keeping sharp architectural
 * corners (>= 45 deg or axis-aligned edges) locked crisp.
 * Unlike Catmull-Rom, Chaikin lies strictly inside the convex hull and NEVER overshoots!
 */
function smoothPolylineWithCorners(
  pts: [number, number][],
  passes = 2,
  closed = false,
): [number, number][] {
  // Deduplicate tight points first
  const clean: [number, number][] = [];
  for (const p of pts) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 8) clean.push([p[0], p[1]]);
  }
  if (closed && clean.length >= 2) {
    const first = clean[0]!;
    const last = clean[clean.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 8) clean.pop();
  }
  if (clean.length < 3) return clean;

  const numPasses = Math.max(1, Math.min(3, passes));
  let cur = clean;
  for (let pass = 0; pass < numPasses; pass++) {
    const n = cur.length;
    const isCorner = (i: number): boolean => {
      if (!closed && (i === 0 || i === n - 1)) return true;
      const a = cur[(i - 1 + n) % n]!;
      const b = cur[i]!;
      const c = cur[(i + 1) % n]!;
      const v1x = b[0] - a[0], v1y = b[1] - a[1];
      const v2x = c[0] - b[0], v2y = c[1] - b[1];
      const l1 = Math.hypot(v1x, v1y) || 1;
      const l2 = Math.hypot(v2x, v2y) || 1;
      const cosAng = (v1x * v2x + v1y * v2y) / (l1 * l2);
      const seg1Axis = Math.abs(v1x) < 10 || Math.abs(v1y) < 10;
      const seg2Axis = Math.abs(v2x) < 10 || Math.abs(v2y) < 10;
      return cosAng < 0.72 || seg1Axis !== seg2Axis;
    };

    const next: [number, number][] = [];
    for (let i = 0; i < n; i++) {
      const p = cur[i]!;
      if (isCorner(i)) {
        next.push(p);
      } else {
        const prev = cur[(i - 1 + n) % n]!;
        const after = cur[(i + 1) % n]!;
        next.push([0.25 * prev[0] + 0.75 * p[0], 0.25 * prev[1] + 0.75 * p[1]]);
        next.push([0.75 * p[0] + 0.25 * after[0], 0.75 * p[1] + 0.25 * after[1]]);
      }
    }
    cur = next;
  }
  return cur;
}

/** Builds a clean non-self-intersecting offset ribbon polygon around an open 2D polyline (for glowing curved LED coves). */
function thickenPolylineToRibbon(pts: [number, number][], widthMm: number): [number, number][] {
  // Deduplicate tight steps so consecutive normals stay stable and never fold over
  const clean: [number, number][] = [];
  for (const p of pts) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 16) clean.push([p[0], p[1]]);
  }
  if (clean.length < 2) return [];
  const half = Math.max(4, Math.min(20, widthMm / 2));
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  for (let i = 0; i < clean.length; i++) {
    const prev = clean[Math.max(0, i - 1)]!;
    const next = clean[Math.min(clean.length - 1, i + 1)]!;
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    left.push([clean[i]![0] + nx * half, clean[i]![1] + ny * half]);
    right.push([clean[i]![0] - nx * half, clean[i]![1] - ny * half]);
  }
  return cleanPolygonCCW([...left, ...right.reverse()]);
}

function fmtPoly(pts: [number, number][]): string {
  return `[${pts.map(([x, y]) => `(${num(x)}, ${num(y)})`).join(', ')}]`;
}

// ------------------------------------------------------------------ Shared Wall Opening Cutout Math

export interface LocalOpeningMm {
  id: string;
  kind: 'door' | 'window';
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface RectXZMm {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/**
 * Maps `hostWall.openingsMm` (measured `u0..u1` along wall from `start` toward `end`)
 * into Sculta local X `[-W/2 .. +W/2]` and Z `[0 .. H]`, accurately mirroring X
 * when mounted on the exterior/back face (`side === 'exterior'`, rotated 180 deg)
 * and adding architectural frame/architrave clearance (`padMm`, default 30 mm).
 */
export function resolveLocalOpeningsMm(
  W: number,
  H: number,
  hostWall?: HostWallContextMm | null,
  padMm = 30,
): LocalOpeningMm[] {
  if (!hostWall?.openingsMm?.length) return [];
  const wallLen = Math.max(100, hostWall.wallLengthMm || W);
  const scale = W / wallLen;
  const mirrorX = hostWall.side === 'exterior';
  const out: LocalOpeningMm[] = [];
  for (const op of hostWall.openingsMm) {
    const u0 = Math.max(0, Math.min(wallLen, Math.min(op.u0, op.u1))) * scale;
    const u1 = Math.max(0, Math.min(wallLen, Math.max(op.u0, op.u1))) * scale;
    if (u1 - u0 < 40) continue;
    const rawX0 = mirrorX ? W / 2 - u1 : u0 - W / 2;
    const rawX1 = mirrorX ? W / 2 - u0 : u1 - W / 2;
    const x0 = Math.max(-W / 2, rawX0 - padMm);
    const x1 = Math.min(W / 2, rawX1 + padMm);
    const z0 = op.kind === 'door' || op.z0 <= 60 ? 0 : Math.max(0, op.z0 - padMm);
    const z1 = Math.min(H, Math.max(z0 + 100, op.z1 + padMm));
    if (x1 - x0 >= 40 && z1 - z0 >= 80) {
      out.push({ id: op.id ?? `opening-${out.length}`, kind: op.kind, x0, x1, z0, z1 });
    }
  }
  out.sort((a, b) => a.x0 - b.x0);
  return out;
}

/**
 * Subtracts all openings from a wall-elevation rectangle using vertical-first
 * architectural partitioning so full-height piers left/right of doors stay intact
 * while clean lintel headers (above doors/windows) and sill aprons (below windows)
 * remain strictly disjoint with ZERO overlaps.
 */
export function subtractOpeningsFromRect(
  rect: RectXZMm,
  openings: LocalOpeningMm[],
  minWMm = 45,
  minHMm = 45,
): RectXZMm[] {
  let rects: RectXZMm[] = [rect];
  for (const op of openings) {
    const next: RectXZMm[] = [];
    for (const r of rects) {
      if (op.x1 <= r.x0 + 1 || op.x0 >= r.x1 - 1 || op.z1 <= r.z0 + 1 || op.z0 >= r.z1 - 1) {
        next.push(r);
        continue;
      }
      if (op.x0 > r.x0) next.push({ x0: r.x0, x1: op.x0, z0: r.z0, z1: r.z1 });
      if (op.x1 < r.x1) next.push({ x0: op.x1, x1: r.x1, z0: r.z0, z1: r.z1 });
      const mx0 = Math.max(r.x0, op.x0);
      const mx1 = Math.min(r.x1, op.x1);
      if (mx1 > mx0) {
        if (op.z1 < r.z1) next.push({ x0: mx0, x1: mx1, z0: op.z1, z1: r.z1 });
        if (op.z0 > r.z0) next.push({ x0: mx0, x1: mx1, z0: r.z0, z1: op.z0 });
      }
    }
    rects = next;
  }
  return rects.filter((r) => r.x1 - r.x0 >= minWMm && r.z1 - r.z0 >= minHMm);
}

/** Clips a horizontal span `[x0, x1]` at elevation band `[z0, z1]` clear of all intersecting openings. */
export function subtractOpeningsFromHorizBand(
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  openings: LocalOpeningMm[],
  minWMm = 80,
): [number, number][] {
  let segs: [number, number][] = x1 - x0 >= minWMm ? [[x0, x1]] : [];
  for (const op of openings) {
    if (op.z1 <= z0 + 1 || op.z0 >= z1 - 1) continue;
    const next: [number, number][] = [];
    for (const [a, b] of segs) {
      if (op.x1 <= a + 1 || op.x0 >= b - 1) {
        next.push([a, b]);
        continue;
      }
      if (op.x0 - a >= minWMm) next.push([a, op.x0]);
      if (b - op.x1 >= minWMm) next.push([op.x1, b]);
    }
    segs = next;
  }
  return segs;
}

function overlappingOpeningIndices(
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  openings: LocalOpeningMm[],
): number[] {
  const idxs: number[] = [];
  for (let i = 0; i < openings.length; i++) {
    const op = openings[i]!;
    if (op.x1 > x0 + 2 && op.x0 < x1 - 2 && op.z1 > z0 + 2 && op.z0 < z1 - 2) {
      idxs.push(i);
    }
  }
  return idxs;
}

function isRectSwallowedByOpening(
  x0: number,
  x1: number,
  z0: number,
  z1: number,
  openings: LocalOpeningMm[],
): boolean {
  return openings.some(
    (op) => op.x0 <= x0 + 8 && op.x1 >= x1 - 8 && op.z0 <= z0 + 8 && op.z1 >= z1 - 8,
  );
}

// ------------------------------------------------------------------ Scale-Preserving Clear-Zone Distribution

export interface WallDistributionLayout {
  mode: 'continuous-full-wall' | 'clear-zone-fit' | 'scale-locked-with-wings' | 'full-wall-fallback';
  refAspect: number;
  naturalWidthMm: number;
  heroZones: { x0: number; x1: number }[];
  wingZones: { side: 'left' | 'right'; x0: number; x1: number }[];
}

function inferReferenceAspectRatio(spec: WallElevationSpec): number {
  if (typeof spec.referenceAspectRatio === 'number' && Number.isFinite(spec.referenceAspectRatio)) {
    return clamp(spec.referenceAspectRatio, 0.72, 2.5);
  }
  const els = spec.elements ?? [];
  const hasCircle = els.some((e) => e?.kind === 'focal-frame' && e.shape === 'circle');
  const hasSconces = els.some((e) => e?.kind === 'wall-sconce');
  if (spec.baseConsole) return 1.38;
  if (hasCircle || (hasSconces && els.length <= 6)) return 1.08;
  if (els.some((e) => e?.kind === 'sculpted-bas-relief')) return 1.45;
  return 1.2;
}

/**
 * Computes undistorted architectural placement zones for a reference wall design
 * on a destination wall of size `W × H` with hosted `openings`:
 * - Continuous bas-reliefs cover the entire wall (piers + lintels) at 1:1 isotropic scale.
 * - Focal compositions (symmetrical 3-bay marble/sconces, S-curve + circular medallions,
 *   niches + consoles) map intact into uninterrupted clear solid zone(s) at natural
 *   reference scale — and on extra-wide clear walls, lock the hero proportion and extend
 *   harmonious matching architectural wings to the wall edges so circles & reliefs NEVER distort.
 */
export function computeWallDistributionLayout(
  W: number,
  H: number,
  openings: LocalOpeningMm[],
  spec: WallElevationSpec,
): WallDistributionLayout {
  const els = spec.elements ?? [];
  const refAspect = inferReferenceAspectRatio(spec);
  const naturalWidthMm = Math.round(H * refAspect);
  const hasReliefOnly =
    els.some((e) => e?.kind === 'sculpted-bas-relief') &&
    !els.some((e) => e && e.kind !== 'sculpted-bas-relief' && e.kind !== 'wall-sconce');

  if (spec.distributionMode === 'continuous-relief' || hasReliefOnly) {
    return {
      mode: 'continuous-full-wall',
      refAspect,
      naturalWidthMm,
      heroZones: [{ x0: -W / 2, x1: W / 2 }],
      wingZones: [],
    };
  }

  // Partition [-W/2 .. +W/2] by major openings (>= 42% of wall height: doors & tall windows)
  const majorOpenings = openings
    .filter((op) => op.z1 - op.z0 >= H * 0.42)
    .sort((a, b) => a.x0 - b.x0);

  let clearIntervals: [number, number][] = [[-W / 2, W / 2]];
  for (const op of majorOpenings) {
    const next: [number, number][] = [];
    for (const [a, b] of clearIntervals) {
      if (op.x1 <= a + 1 || op.x0 >= b - 1) {
        next.push([a, b]);
        continue;
      }
      if (op.x0 > a) next.push([a, op.x0]);
      if (op.x1 < b) next.push([op.x1, b]);
    }
    clearIntervals = next;
  }

  const clearZones = clearIntervals
    .map(([x0, x1]) => ({ x0, x1, w: x1 - x0 }))
    .filter((z) => z.w >= Math.max(1350, naturalWidthMm * 0.48))
    .sort((a, b) => b.w - a.w);

  if (clearZones.length === 0) {
    return {
      mode: 'full-wall-fallback',
      refAspect,
      naturalWidthMm,
      heroZones: [{ x0: -W / 2, x1: W / 2 }],
      wingZones: [],
    };
  }

  // Always pick the widest clear zone; include a second zone only if it is also wide enough
  // for a full balanced composition (e.g. a large 7.5m wall split symmetrically by a center door).
  const chosenZones = [clearZones[0]!];
  if (clearZones.length >= 2 && clearZones[1]!.w >= Math.max(2100, naturalWidthMm * 0.72)) {
    chosenZones.push(clearZones[1]!);
  }
  chosenZones.sort((a, b) => a.x0 - b.x0);

  const heroZones: { x0: number; x1: number }[] = [];
  const wingZones: { side: 'left' | 'right'; x0: number; x1: number }[] = [];
  let usedWings = false;

  for (const z of chosenZones) {
    const padL = z.x0 > -W / 2 + 10 ? 22 : 0;
    const padR = z.x1 < W / 2 - 10 ? 22 : 0;
    const ax0 = z.x0 + padL;
    const ax1 = z.x1 - padR;
    const availW = ax1 - ax0;

    if (availW > naturalWidthMm * 1.38) {
      // Wide uninterrupted wall: lock hero to undistorted architectural scale and extend matching wings!
      const heroW = Math.min(availW - 80, Math.round(naturalWidthMm * 1.15));
      const mid = (ax0 + ax1) / 2;
      const hx0 = Math.round(mid - heroW / 2);
      const hx1 = Math.round(mid + heroW / 2);
      heroZones.push({ x0: hx0, x1: hx1 });
      if (hx0 - ax0 >= 260) {
        wingZones.push({ side: 'left', x0: ax0, x1: hx0 - 16 });
        usedWings = true;
      }
      if (ax1 - hx1 >= 260) {
        wingZones.push({ side: 'right', x0: hx1 + 16, x1: ax1 });
        usedWings = true;
      }
    } else {
      heroZones.push({ x0: ax0, x1: ax1 });
    }
  }

  return {
    mode: usedWings ? 'scale-locked-with-wings' : 'clear-zone-fit',
    refAspect,
    naturalWidthMm,
    heroZones,
    wingZones,
  };
}

// ------------------------------------------------------------------ Wall Elevation Compiler

/**
 * Compiles a structured `WallElevationSpec` into a rich, strictly disjoint,
 * 0-clash Sculta-Pipe v0.4.6 CAD script sized exactly to `hostWall`, cleanly
 * cut out around hosted doors & windows, and distributed at true undistorted
 * reference scale across the destination wall's clear solid zone(s).
 */
/**
 * Normalizes element (u, v) bounds deterministically when Vision AI inadvertently
 * left full-photo outer margins (e.g. ceiling/floor/side-wall crop border [0.08..0.92])
 * so floor-to-ceiling & wall-to-wall architectural features seat edge-to-edge cleanly.
 */
function normalizeWallSpecUV(spec: WallElevationSpec): WallElevationSpec {
  const els = (spec.elements ?? []).filter((e): e is WallElevationElementSpec => Boolean(e && typeof e === 'object'));
  if (els.length === 0) return spec;
  let uMin = 1, uMax = 0, vMin = 1, vMax = 0;
  const track = (u: number, v: number) => {
    if (Number.isFinite(u)) {
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
    }
    if (Number.isFinite(v)) {
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }
  };
  for (const el of els) {
    if (el.kind === 'curved-gypsum-sweep') {
      for (const [u, v] of el.contourUV ?? []) track(u, v);
    } else if (el.kind === 'wall-sconce') {
      track(el.u, el.v);
    } else {
      track(el.u0, el.v0);
      track(el.u1, el.v1);
    }
  }
  if (spec.baseConsole) {
    track(spec.baseConsole.u0, 0.02);
    track(spec.baseConsole.u1, 0.16);
  }
  const uSpan = uMax - uMin;
  const vSpan = vMax - vMin;
  const remapU = uMin >= 0.05 && uMax <= 0.95 && uSpan >= 0.55 && uSpan <= 0.89;
  const remapV = !spec.baseConsole && vMin >= 0.05 && vMax <= 0.93 && vSpan >= 0.55 && vSpan <= 0.89;
  if (!remapU && !remapV) return spec;

  const mapU = (u: number) => (remapU ? clamp(0.005 + ((u - uMin) / uSpan) * 0.99, 0, 1) : u);
  const mapV = (v: number) => (remapV ? clamp(0.005 + ((v - vMin) / vSpan) * 0.99, 0, 1) : v);

  return {
    ...spec,
    baseConsole: spec.baseConsole
      ? { ...spec.baseConsole, u0: mapU(spec.baseConsole.u0), u1: mapU(spec.baseConsole.u1) }
      : spec.baseConsole,
    elements: els.map((el) => {
      if (el.kind === 'curved-gypsum-sweep') {
        return {
          ...el,
          contourUV: (el.contourUV ?? []).map(([u, v]): [number, number] => [mapU(u), mapV(v)]),
          ledCurveUV: el.ledCurveUV?.map(([u, v]): [number, number] => [mapU(u), mapV(v)]),
          horizontalGroovesV: el.horizontalGroovesV?.map((gv) => mapV(gv)),
          ledHorizontalBar: el.ledHorizontalBar
            ? [mapU(el.ledHorizontalBar[0]), mapU(el.ledHorizontalBar[1]), mapV(el.ledHorizontalBar[2])]
            : undefined,
        };
      }
      if (el.kind === 'wall-sconce') {
        return { ...el, u: mapU(el.u), v: mapV(el.v) };
      }
      return { ...el, u0: mapU(el.u0), u1: mapU(el.u1), v0: mapV(el.v0), v1: mapV(el.v1) };
    }),
  };
}

export function compileWallElevationSpecToSculta(
  rawSpec: WallElevationSpec,
  hostWall?: HostWallContextMm | null,
): string {
  const spec = normalizeWallSpecUV(rawSpec);
  const W = Math.max(1200, Math.min(8000, Math.round(hostWall?.wallLengthMm ?? 3800)));
  const H = Math.max(1800, Math.min(4800, Math.round(hostWall?.wallHeightMm ?? 3000)));
  const openings = resolveLocalOpeningsMm(W, H, hostWall, 30);
  const layout = computeWallDistributionLayout(W, H, openings, spec);

  const consoleSpec = spec.baseConsole ?? null;
  const consoleDepth = consoleSpec ? clamp(consoleSpec.depthMm ?? 360, 260, 440) : 0;
  const consoleFloat = consoleSpec ? clamp(consoleSpec.floatMm ?? 75, 40, 180) : 0;
  const consoleH = consoleSpec ? clamp(consoleSpec.heightMm ?? 340, 220, 500) : 0;
  const consoleTopZ = consoleSpec ? consoleFloat + consoleH : 0;

  // Total assembly depth D (y_wall = +D/2 against wall, room side toward -D/2)
  const reliefTotalDepth = 188;
  const D = Math.max(reliefTotalDepth, consoleDepth > 0 ? consoleDepth + 18 : reliefTotalDepth);
  const yWall = D / 2;

  // Strictly disjoint Y depth planes (ZERO overlap / ZERO z-fighting):
  //   Layer 0 [yWall-18 .. yWall]:        Rear gypsum backing slab (full wall around openings)
  //   Layer 1 [yWall-34 .. yWall-18]:     Recessed niche warm back panels & focal slab backs
  //   Layer 2 [yWall-116 .. yWall-34]:    Recessed niche frames, display shelves, vertical fluted slats, framed focal surrounds
  //   Layer 3 [yWall-132 .. yWall-116]:   Glowing warm LED_WARM_2700K coves & curved backlight ribbons (16mm)
  //   Layer 4 [yWall-188 .. yWall-132]:   Front sculpted curved gypsum sweeps & stepped relief panels (56mm)
  //   Layer 5 [frontSweepY-48 .. frontSweepY]: Front-mounted circular medallions / overlays sitting ON sweeps
  const Y0 = yWall;
  const Y1 = yWall - 18;
  const Y2 = yWall - 34;
  const Y3 = yWall - 116;
  const Y4 = yWall - 132;

  const lines: string[] = [
    `# @assembly type=wall-addon | division=09-Finishes-Wall-Addon`,
    `units("mm")`,
    `W = ${W}  # [${Math.max(1000, W - 1200)}..${Math.min(8000, W + 1200)}, step=50] mm: Wall Span`,
    `H = ${H}  # [${Math.max(1800, H - 600)}..${Math.min(4800, H + 600)}, step=50] mm: Wall Height`,
    `D = ${D}  # [${Math.max(140, D - 80)}..${Math.min(520, D + 80)}, step=10] mm: Overall Relief Depth`,
    ``,
  ];

  // Hidden underscore-prefixed CSG opening cutters for curved/arched extrude2d reliefs
  if (openings.length > 0) {
    lines.push(`# Hosted door/window opening cutters (${openings.length} openings kept strictly clear)`);
    for (let i = 0; i < openings.length; i++) {
      const op = openings[i]!;
      const ow = Math.max(40, op.x1 - op.x0);
      const oh = Math.max(80, op.z1 - op.z0);
      const ocx = (op.x0 + op.x1) / 2;
      lines.push(
        `_op_cut_${i} = box(${num(ow)}, ${num(D + 600)}, ${num(oh)}) | move(${num(ocx)}, 0, 0) | align(z, min, ${num(op.z0)})`,
      );
    }
    lines.push(``);
  }

  const backCol = rgb(spec.backingColorRgb, [0.91, 0.89, 0.85]);
  const ledCol = '(1.000, 0.900, 0.660)';
  const toZ = (v: number) => clamp(v, 0, 1) * H;

  let partSeq = 1;
  const nextVar = (prefix: string) => safeId(prefix, partSeq++);

  // ---- 1. Rear Gypsum Backing Slab (strictly Layer 0: [Y1..Y0], full wall cut cleanly around doors & windows!) ----
  const backingRects = subtractOpeningsFromRect({ x0: -W / 2, x1: W / 2, z0: 0, z1: H }, openings, 45, 45);
  if (backingRects.length === 1 && openings.length === 0) {
    lines.push(`# @part rear_gypsum_backing | role=sheet | grain=N | edge=ALL | material=GYPSUM_BOARD_15MM`);
    lines.push(
      `rear_gypsum_backing = box(${num(W)}, 18, ${num(H)}) | align(y, max, ${num(Y0)}) | align(z, min, 0) | mat("GYPSUM_BOARD_15MM", color=${backCol}) | group("wall/backing")`,
    );
  } else {
    backingRects.forEach((r, idx) => {
      const rw = r.x1 - r.x0;
      const rh = r.z1 - r.z0;
      const rcx = (r.x0 + r.x1) / 2;
      const vn = `rear_gypsum_backing_${idx}`;
      lines.push(`# @part ${vn} | role=sheet | grain=N | edge=ALL | material=GYPSUM_BOARD_15MM`);
      lines.push(
        `${vn} = box(${num(rw)}, 18, ${num(rh)}) | move(${num(rcx)}, 0, 0) | align(y, max, ${num(Y0)}) | align(z, min, ${num(r.z0)}) | mat("GYPSUM_BOARD_15MM", color=${backCol}) | group("wall/backing")`,
      );
    });
  }

  // ---- 2. Separate elements by architectural depth layer ----
  const rawBayElements: (
    | WallRecessedShelfNicheSpec
    | WallFlutedNicheSpec
    | WallVerticalChannelSpec
    | WallFocalFeatureSpec
  )[] = [];
  const frontElements: (WallCurvedGypsumSweepSpec | WallSteppedReliefSpec)[] = [];
  const frontFocalElements: WallFocalFeatureSpec[] = [];
  const sconceElements: WallSconceSpec[] = [];
  const basReliefElements: WallSculptedBasReliefSpec[] = [];

  const allElements = (spec.elements ?? []).filter((e): e is WallElevationElementSpec => Boolean(e && typeof e === 'object'));
  for (const el of allElements) {
    if (el.kind === 'curved-gypsum-sweep' || el.kind === 'stepped-relief') {
      frontElements.push(el);
    }
  }

  // Helper: check if a focal-frame overlaps any Layer-4 sweep/stepped element in normalized UV space
  const focalOverlapsFrontElement = (f: WallFocalFeatureSpec): boolean => {
    if (frontElements.length === 0) return false;
    if (f.shape === 'circle') return true;
    const fu0 = Math.min(f.u0, f.u1);
    const fu1 = Math.max(f.u0, f.u1);
    const fv0 = Math.min(f.v0, f.v1);
    const fv1 = Math.max(f.v0, f.v1);
    return frontElements.some((fe) => {
      if (fe.kind === 'stepped-relief') {
        return (
          Math.max(fe.u0, fe.u1) > fu0 + 0.03 &&
          Math.min(fe.u0, fe.u1) < fu1 - 0.03 &&
          Math.max(fe.v0, fe.v1) > fv0 + 0.03 &&
          Math.min(fe.v0, fe.v1) < fv1 - 0.03
        );
      }
      const pts = fe.contourUV ?? [];
      if (pts.length < 3) return false;
      let su0 = 1, su1 = 0, sv0 = 1, sv1 = 0;
      for (const [u, v] of pts) {
        if (u < su0) su0 = u;
        if (u > su1) su1 = u;
        if (v < sv0) sv0 = v;
        if (v > sv1) sv1 = v;
      }
      return su1 > fu0 + 0.03 && su0 < fu1 - 0.03 && sv1 > fv0 + 0.03 && sv0 < fv1 - 0.03;
    });
  };

  for (const el of allElements) {
    if (el.kind === 'sculpted-bas-relief') {
      basReliefElements.push(el);
    } else if (el.kind === 'curved-gypsum-sweep' || el.kind === 'stepped-relief') {
      // already collected
    } else if (el.kind === 'wall-sconce') {
      sconceElements.push(el);
    } else if (
      el.kind === 'focal-frame' &&
      Math.abs((el.u1 ?? 0) - (el.u0 ?? 0)) <= 0.1 &&
      /sconce|lamp|light|fixture/i.test(el.label ?? '')
    ) {
      sconceElements.push({
        kind: 'wall-sconce',
        label: el.label,
        u: ((el.u0 ?? 0.5) + (el.u1 ?? 0.5)) / 2,
        v: ((el.v0 ?? 0.5) + (el.v1 ?? 0.5)) / 2,
        heightMm: Math.max(260, Math.min(720, Math.abs((el.v1 ?? 0.6) - (el.v0 ?? 0.4)) * H)),
        widthMm: Math.max(45, Math.min(110, Math.abs((el.u1 ?? 0.52) - (el.u0 ?? 0.48)) * W)),
        colorRgb: el.frameColorRgb ?? el.colorRgb,
      });
    } else if (el.kind === 'focal-frame' && focalOverlapsFrontElement(el)) {
      // Elevate medallions / overlays sitting ON a gypsum sweep to Layer 5 so the sweep NEVER buries them!
      frontFocalElements.push(el);
    } else {
      rawBayElements.push(el);
    }
  }

  // ---- Helper: Emit a fluted bay inside [x0..x1] × [z0..z1] (reused for hero bays & scale-locked wings!) ----
  const emitFlutedBay = (el: WallFlutedNicheSpec, x0: number, x1: number, z0: number, z1: number) => {
    const bw = x1 - x0;
    const bh = z1 - z0;
    if (bw < 100 || bh < 240) return;
    const cx = (x0 + x1) / 2;
    const frameT = el.recessed === false ? 0 : clamp(el.frameWidthMm ?? 26, 18, Math.min(54, bw * 0.2));
    const innerW = Math.max(60, bw - frameT * 2);
    const innerH = Math.max(200, bh - frameT * 2);
    // Guard against crushed pitch-black walnut in linear lighting (keep readable architectural espresso minimum)
    const safeSlatRgb: Rgb01 | undefined =
      Array.isArray(el.slatColorRgb) && el.slatColorRgb.length >= 3
        ? [
            Math.max(0.24, Number(el.slatColorRgb[0]) || 0.24),
            Math.max(0.18, Number(el.slatColorRgb[1]) || 0.18),
            Math.max(0.13, Number(el.slatColorRgb[2]) || 0.13),
          ]
        : undefined;
    const slatCol = rgb(safeSlatRgb, [0.68, 0.52, 0.34]);
    const backColF = rgb(el.backColorRgb, [0.24, 0.19, 0.15]);
    const frameColF = rgb(el.frameColorRgb, [0.93, 0.91, 0.87]);
    const frameD = Y2 - Y3;

    const vfBack = nextVar('flute_back');
    lines.push(`# @part ${vfBack} | role=sheet | grain=N | edge=NONE | material=PET_FELT_9MM_CHARCOAL`);
    lines.push(
      `${vfBack} = box(${num(innerW)}, 16, ${num(innerH)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(z0 + frameT)}) | mat("PET_FELT_9MM_CHARCOAL", color=${backColF}) | group("wall/flutes")`,
    );

    if (frameT > 0) {
      const vfL = nextVar('flute_jamb_l');
      const vfR = nextVar('flute_jamb_r');
      const vfT = nextVar('flute_head');
      const vfB = nextVar('flute_sill');
      lines.push(`# @part ${vfL} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
      lines.push(
        `${vfL} = box(${num(frameT)}, ${num(frameD)}, ${num(bh)}) | move(${num(x0 + frameT / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${frameColF}) | group("wall/flutes")`,
      );
      lines.push(`# @part ${vfR} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
      lines.push(
        `${vfR} = box(${num(frameT)}, ${num(frameD)}, ${num(bh)}) | move(${num(x1 - frameT / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${frameColF}) | group("wall/flutes")`,
      );
      lines.push(`# @part ${vfT} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
      lines.push(
        `${vfT} = box(${num(innerW)}, ${num(frameD)}, ${num(frameT)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z1 - frameT)}) | mat("GYPSUM_BOARD_15MM", color=${frameColF}) | group("wall/flutes")`,
      );
      lines.push(`# @part ${vfB} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
      lines.push(
        `${vfB} = box(${num(innerW)}, ${num(frameD)}, ${num(frameT)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${frameColF}) | group("wall/flutes")`,
      );
    }

    const ledMargin = el.ledPerimeter !== false ? 20 : 6;
    if (el.ledPerimeter !== false && innerW > 60 && innerH > 80) {
      const vlL = nextVar('flute_led_l');
      const vlR = nextVar('flute_led_r');
      const vlT = nextVar('flute_led_t');
      const vlB = nextVar('flute_led_b');
      lines.push(`# @part ${vlL} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vlL} = box(10, 12, ${num(innerH - 28)}) | move(${num(x0 + frameT + 5)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0 + frameT + 14)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
      );
      lines.push(`# @part ${vlR} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vlR} = box(10, 12, ${num(innerH - 28)}) | move(${num(x1 - frameT - 5)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0 + frameT + 14)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
      );
      lines.push(`# @part ${vlT} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vlT} = box(${num(innerW - 24)}, 12, 10) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z1 - frameT - 12)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
      );
      lines.push(`# @part ${vlB} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vlB} = box(${num(innerW - 24)}, 12, 10) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0 + frameT + 2)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
      );
    }

    const usableW = Math.max(40, innerW - ledMargin * 2);
    const usableH = Math.max(160, innerH - ledMargin * 2);
    // Keep physical batten pitch architectural (~28-44mm) instead of stretching slat count blindly!
    const desiredSlats = clamp(
      Math.round(el.slatCount ? Math.min(32, Math.max(el.slatCount, Math.round(usableW / 44))) : Math.floor(usableW / 32)),
      4,
      32,
    );
    const pitch = usableW / desiredSlats;
    const slatW = Math.max(10, Math.min(22, Math.round(pitch * 0.56)));
    const slatD = Math.min(36, Math.max(18, frameD - 28));
    const startX = cx - usableW / 2 + pitch / 2;
    const fluteIdx = partSeq++;
    const protoName = `_flute_proto_${fluteIdx}`;
    const instName = `fluted_slat_${fluteIdx}`;
    lines.push(`# @part ${instName} | role=battens | grain=L | edge=ALL | material=SOLID_OAK_BATTEN`);
    lines.push(
      `${protoName} = box(${num(slatW)}, ${num(slatD)}, ${num(usableH)}) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0 + frameT + ledMargin)}) | mat("SOLID_OAK_BATTEN", color=${slatCol})`,
    );
    lines.push(
      `inst(${protoName}, at=[(${num(startX)} + i * ${num(pitch)}, 0, 0) for i in range(${desiredSlats})], group="wall/flutes", name="${instName}")`,
    );
  };

  // ---- 3. Compile Each Scale-Preserving Hero Zone ----
  for (let zoneIdx = 0; zoneIdx < layout.heroZones.length; zoneIdx++) {
    const zone = layout.heroZones[zoneIdx]!;
    const zoneW = Math.max(200, zone.x1 - zone.x0);
    const toX = (u: number) => zone.x0 + clamp(u, 0, 1) * zoneW;

    // 3a. Optional Base Floating Console (clipped clear of doorways!)
    const emittedConsoleSpans: [number, number][] = [];
    if (consoleSpec) {
      const consoleU0 = clamp(consoleSpec.u0 ?? 0.01, 0.005, 0.4);
      const consoleU1 = clamp(consoleSpec.u1 ?? 0.99, Math.max(consoleU0 + 0.25, 0.55), 0.995);
      const rawX0 = toX(consoleU0);
      const rawX1 = toX(consoleU1);
      const cDepth = Math.max(240, consoleDepth);
      const cBodyH = Math.max(180, consoleH - 22);
      const cCol = rgb(consoleSpec.colorRgb, [0.80, 0.77, 0.73]);
      const cTopCol = rgb(consoleSpec.topColorRgb ?? consoleSpec.colorRgb, [0.86, 0.84, 0.80]);
      const totalDrawers = Math.max(2, Math.min(6, Math.round(consoleSpec.drawerCount ?? 4)));
      const fullConsoleW = Math.max(600, rawX1 - rawX0);

      const consoleBands = subtractOpeningsFromHorizBand(
        rawX0,
        rawX1,
        Math.max(0, consoleFloat - 20),
        consoleTopZ + 20,
        openings,
        460,
      );
      consoleBands.forEach(([segX0, segX1], segIdx) => {
        emittedConsoleSpans.push([segX0, segX1]);
        const cW = segX1 - segX0;
        const cCx = (segX0 + segX1) / 2;
        const suffix = layout.heroZones.length > 1 || consoleBands.length > 1 ? `_z${zoneIdx}_${segIdx}` : '';
        const carcassD = cDepth - 22;
        const drawers = Math.max(1, Math.min(6, Math.round(totalDrawers * (cW / fullConsoleW))));

        lines.push(`# @part console_carcass${suffix} | role=carcass | grain=L | edge=F | material=MDF_LACQ_MATTE_18MM`);
        lines.push(
          `console_carcass${suffix} = box(${num(cW)}, ${num(carcassD)}, ${num(cBodyH)}) | move(${num(cCx)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(consoleFloat)}) | mat("MDF_LACQ_MATTE_18MM", color=${cCol}) | group("wall/console")`,
        );

        const topOverhang = openings.length > 0 || layout.wingZones.length > 0 ? 0 : 12;
        lines.push(`# @part console_top${suffix} | role=worktop | grain=L | edge=ALL | material=MARBLE_TRAVERTINE_20MM`);
        lines.push(
          `console_top${suffix} = box(${num(cW + topOverhang)}, ${num(cDepth)}, 22) | move(${num(cCx)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(consoleFloat + cBodyH)}) | mat("MARBLE_TRAVERTINE_20MM", color=${cTopCol}) | group("wall/console")`,
        );

        const gap = 4;
        const frontW = (cW - gap * (drawers + 1)) / drawers;
        for (let i = 0; i < drawers; i++) {
          const fx = segX0 + gap + frontW / 2 + i * (frontW + gap);
          const vName = nextVar('console_drawer');
          lines.push(`# @part ${vName} | role=fronts | grain=L | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
          lines.push(
            `${vName} = box(${num(frontW)}, 20, ${num(cBodyH - 4)}) | move(${num(fx)}, 0, 0) | align(y, max, ${num(Y1 - carcassD)}) | align(z, min, ${num(consoleFloat + 2)}) | mat("MDF_LACQ_MATTE_18MM", color=${cCol}) | group("wall/console")`,
          );
        }

        if (consoleSpec.underLed !== false && consoleFloat >= 24 && cW >= 240) {
          lines.push(`# @part console_under_led${suffix} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `console_under_led${suffix} = box(${num(cW - 80)}, 16, 14) | move(${num(cCx)}, 0, 0) | align(y, max, ${num(Y1 - 60)}) | align(z, min, ${num(consoleFloat - 14)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
          );
        }
        if (consoleSpec.topLed && cW >= 260) {
          lines.push(`# @part console_top_led${suffix} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `console_top_led${suffix} = box(${num(cW - 120)}, 14, 14) | move(${num(cCx)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(consoleTopZ)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
          );
        }
      });
    }

    const bayFloorZ = (x0: number, x1: number, rawV0: number): number => {
      const zRaw = toZ(rawV0);
      if (emittedConsoleSpans.length === 0) return Math.max(40, zRaw);
      const overlapsConsoleX = emittedConsoleSpans.some(([cx0, cx1]) => x1 > cx0 + 4 && x0 < cx1 - 4);
      return overlapsConsoleX ? Math.max(consoleTopZ + 16, zRaw) : Math.max(60, zRaw);
    };

    // 3b. Resolve non-overlapping Layer-2 bays inside this zone
    const sortedBays = rawBayElements
      .map((el) => ({
        el,
        x0: toX(Math.min(el.u0, el.u1)),
        x1: toX(Math.max(el.u0, el.u1)),
      }))
      .filter((b) => b.x1 - b.x0 >= 80)
      .sort((a, b) => a.x0 - b.x0);

    for (let i = 1; i < sortedBays.length; i++) {
      const prev = sortedBays[i - 1]!;
      const cur = sortedBays[i]!;
      if (cur.x0 < prev.x1 + 12) {
        const mid = (prev.x1 + cur.x0) / 2;
        prev.x1 = Math.max(prev.x0 + 80, mid - 6);
        cur.x0 = Math.min(cur.x1 - 80, mid + 6);
      }
    }

    const clippedBays: { el: (typeof sortedBays)[number]['el']; x0: number; x1: number; z0: number; z1: number }[] = [];
    for (const { el, x0: rawX0, x1: rawX1 } of sortedBays) {
      const z0 = bayFloorZ(rawX0, rawX1, Math.min(el.v0, el.v1));
      const z1 = Math.min(H - 20, Math.max(z0 + 320, toZ(Math.max(el.v0, el.v1))));
      const minW = el.kind === 'vertical-channel' ? 80 : 140;
      for (const [cx0, cx1] of subtractOpeningsFromHorizBand(rawX0, rawX1, z0, z1, openings, minW)) {
        clippedBays.push({ el, x0: cx0, x1: cx1, z0, z1 });
      }
    }

    for (const { el, x0, x1, z0, z1 } of clippedBays) {
      const bw = Math.max(100, x1 - x0);
      const cx = (x0 + x1) / 2;
      const bh = z1 - z0;

      if (el.kind === 'recessed-shelf-niche') {
        const frameT = clamp(el.frameWidthMm ?? 28, 18, Math.min(60, bw * 0.2));
        const innerW = Math.max(60, bw - frameT * 2);
        const innerH = Math.max(200, bh - frameT * 2);
        const backColN = rgb(el.backColorRgb, [0.64, 0.49, 0.34]);
        const frameColN = rgb(el.frameColorRgb, [0.93, 0.91, 0.87]);
        const shelfColN = rgb(el.shelfColorRgb ?? el.backColorRgb, [0.58, 0.43, 0.28]);
        const shelves = Math.max(1, Math.min(6, Math.round(el.shelfCount ?? 3)));

        const vnBack = nextVar('niche_back');
        lines.push(`# @part ${vnBack} | role=carcass | grain=L | edge=NONE | material=MDF_OAK_VEN_18MM`);
        lines.push(
          `${vnBack} = box(${num(innerW)}, 16, ${num(innerH)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(z0 + frameT)}) | mat("MDF_OAK_VEN_18MM", color=${backColN}) | group("wall/niche")`,
        );

        const frameD = Y2 - Y3;
        const vnL = nextVar('niche_jamb_l');
        const vnR = nextVar('niche_jamb_r');
        const vnT = nextVar('niche_head');
        const vnB = nextVar('niche_sill');
        lines.push(`# @part ${vnL} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
        lines.push(
          `${vnL} = box(${num(frameT)}, ${num(frameD)}, ${num(bh)}) | move(${num(x0 + frameT / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${frameColN}) | group("wall/niche")`,
        );
        lines.push(`# @part ${vnR} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
        lines.push(
          `${vnR} = box(${num(frameT)}, ${num(frameD)}, ${num(bh)}) | move(${num(x1 - frameT / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${frameColN}) | group("wall/niche")`,
        );
        lines.push(`# @part ${vnT} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
        lines.push(
          `${vnT} = box(${num(innerW)}, ${num(frameD)}, ${num(frameT)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z1 - frameT)}) | mat("GYPSUM_BOARD_15MM", color=${frameColN}) | group("wall/niche")`,
        );
        lines.push(`# @part ${vnB} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
        lines.push(
          `${vnB} = box(${num(innerW)}, ${num(frameD)}, ${num(frameT)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${frameColN}) | group("wall/niche")`,
        );

        const shelfT = 20;
        const shelfD = Math.max(40, frameD - 8);
        const bayCount = shelves + 1;
        for (let s = 1; s <= shelves; s++) {
          const sz = z0 + frameT + (innerH * s) / bayCount - shelfT / 2;
          const vnS = nextVar('niche_shelf');
          lines.push(`# @part ${vnS} | role=fronts | grain=L | edge=F | material=MDF_OAK_VEN_18MM`);
          lines.push(
            `${vnS} = box(${num(innerW - 4)}, ${num(shelfD)}, ${num(shelfT)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(sz)}) | mat("MDF_OAK_VEN_18MM", color=${shelfColN}) | group("wall/niche")`,
          );
          if (el.ledPerShelf !== false) {
            const vnLed = nextVar('niche_led');
            lines.push(`# @part ${vnLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vnLed} = box(${num(innerW - 16)}, 12, 10) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(sz - 10)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
          }
        }
        if (el.ledPerShelf !== false || el.ledPerimeter) {
          const vnTopLed = nextVar('niche_top_led');
          lines.push(`# @part ${vnTopLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vnTopLed} = box(${num(innerW - 16)}, 12, 10) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z1 - frameT - 10)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
          );
        }
      } else if (el.kind === 'fluted-niche') {
        emitFlutedBay(el, x0, x1, z0, z1);
      } else if (el.kind === 'vertical-channel') {
        const chCol = rgb(el.colorRgb, [0.93, 0.91, 0.87]);
        const finW = Math.max(24, Math.min(54, bw * 0.35));
        const finD = Y2 - Y3;
        const vc1 = nextVar('vert_rib');
        lines.push(`# @part ${vc1} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
        lines.push(
          `${vc1} = box(${num(finW)}, ${num(finD)}, ${num(bh)}) | move(${num(x0 + finW / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${chCol}) | group("wall/channels")`,
        );
        if (el.ledSide !== 'none' && bw >= finW + 18) {
          const vl = nextVar('channel_led');
          lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vl} = box(12, 14, ${num(bh - 20)}) | move(${num(x0 + finW + 8)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(z0 + 10)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
          );
        }
      } else if (el.kind === 'focal-frame') {
        const fCol = rgb(el.frameColorRgb, [0.91, 0.89, 0.85]);
        const sCol =
          el.surface === 'tv-screen'
            ? '(0.080, 0.085, 0.095)'
            : el.surface === 'mirror'
              ? '(0.820, 0.850, 0.880)'
              : rgb(el.colorRgb, [0.93, 0.91, 0.87]);
        const sMat =
          el.surface === 'mirror'
            ? 'MIRROR_SILVER_6MM'
            : el.surface === 'tv-screen'
              ? 'ACRYLIC_OPAL_6MM'
              : 'MARBLE_TRAVERTINE_20MM';
        if (el.shape === 'circle') {
          const rad = Math.min(bw, bh) / 2;
          const cz = (z0 + z1) / 2;
          if (el.ledHalo !== false) {
            const vh = nextVar('focal_halo');
            lines.push(`# @part ${vh} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vh} = pipe(${num(rad + 14)}, ${num(Math.max(20, rad - 8))}, 14) | rot(90, 0, 0) | move(${num(cx)}, 0, ${num(cz)}) | align(y, max, ${num(Y1)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
          }
          const vfP = nextVar('focal_panel');
          lines.push(`# @part ${vfP} | role=decor | grain=N | edge=ALL | material=${sMat}`);
          lines.push(
            `${vfP} = cyl(${num(rad)}, 26, axis="y") | move(${num(cx)}, 0, ${num(cz)}) | align(y, max, ${num(Y2)}) | mat("${sMat}", color=${sCol}) | group("wall/focal")`,
          );
          if (typeof el.radialSpokes === 'number' && el.radialSpokes >= 4 && rad >= 140) {
            const spokes = clamp(Math.round(el.radialSpokes), 4, 16);
            const frontFaceY = Y2 - 26;
            const rimOuter = rad - 6;
            const rimInner = Math.max(40, rad - 22);
            const hubOuter = clamp(rad * 0.22, 34, 90);
            const hubInner = Math.max(16, hubOuter - 16);
            const vOuterRing = nextVar('focal_wheel_rim');
            lines.push(`# @part ${vOuterRing} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vOuterRing} = pipe(${num(rimOuter)}, ${num(rimInner)}, 14) | rot(90, 0, 0) | move(${num(cx)}, 0, ${num(cz)}) | align(y, max, ${num(frontFaceY)}) | mat("LED_WARM_2700K", color=${ledCol}, emissive=(1,0.74,0.38), emissive_strength=3) | group("wall/lighting")`,
            );
            const vHub = nextVar('focal_wheel_hub');
            lines.push(`# @part ${vHub} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vHub} = pipe(${num(hubOuter)}, ${num(hubInner)}, 14) | rot(90, 0, 0) | move(${num(cx)}, 0, ${num(cz)}) | align(y, max, ${num(frontFaceY)}) | mat("LED_WARM_2700K", color=${ledCol}, emissive=(1,0.74,0.38), emissive_strength=3) | group("wall/lighting")`,
            );
            const spokeLen = rimInner - hubOuter - 4;
            if (spokeLen >= 30) {
              const spokeR = hubOuter + 2 + spokeLen / 2;
              for (let s = 0; s < spokes; s++) {
                const angDeg = (360 * s) / spokes;
                const angRad = (angDeg * Math.PI) / 180;
                const sx = cx + Math.cos(angRad) * spokeR;
                const sz = cz + Math.sin(angRad) * spokeR;
                const vSpoke = nextVar('focal_spoke');
                lines.push(`# @part ${vSpoke} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
                lines.push(
                  `${vSpoke} = box(${num(spokeLen)}, 14, 14) | rot(0, ${num(-angDeg)}, 0) | move(${num(sx)}, ${num(frontFaceY - 7)}, ${num(sz)}) | mat("LED_WARM_2700K", color=${ledCol}, emissive=(1,0.74,0.38), emissive_strength=3) | group("wall/lighting")`,
                );
              }
            }
          }
        } else {
          // True 4-piece architectural perimeter moulding surround + recessed backlit marble/focal slab!
          const frameW = clamp(bw * 0.048, 28, 56);
          const frameD = Math.min(64, Y2 - Y3);
          const innerW = Math.max(80, bw - frameW * 2);
          const innerH = Math.max(120, bh - frameW * 2);

          // Recessed focal marble/stone/mirror panel strictly in Layer 1 [Y2..Y1]
          const vfP = nextVar('focal_panel');
          lines.push(`# @part ${vfP} | role=decor | grain=N | edge=ALL | material=${sMat}`);
          lines.push(
            `${vfP} = box(${num(innerW)}, 16, ${num(innerH)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(z0 + frameW)}) | mat("${sMat}", color=${sCol}) | group("wall/focal")`,
          );

          // 4-piece disjoint architectural moulding surround in Layer 2 [Y2-frameD..Y2]
          const fjL = nextVar('focal_jamb_l');
          const fjR = nextVar('focal_jamb_r');
          const fjT = nextVar('focal_head');
          const fjB = nextVar('focal_sill');
          lines.push(`# @part ${fjL} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${fjL} = box(${num(frameW)}, ${num(frameD)}, ${num(bh)}) | move(${num(x0 + frameW / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${fCol}) | group("wall/focal")`,
          );
          lines.push(`# @part ${fjR} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${fjR} = box(${num(frameW)}, ${num(frameD)}, ${num(bh)}) | move(${num(x1 - frameW / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${fCol}) | group("wall/focal")`,
          );
          lines.push(`# @part ${fjT} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${fjT} = box(${num(innerW)}, ${num(frameD)}, ${num(frameW)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z1 - frameW)}) | mat("GYPSUM_BOARD_15MM", color=${fCol}) | group("wall/focal")`,
          );
          lines.push(`# @part ${fjB} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${fjB} = box(${num(innerW)}, ${num(frameD)}, ${num(frameW)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0)}) | mat("GYPSUM_BOARD_15MM", color=${fCol}) | group("wall/focal")`,
          );

          // Recessed warm 4-sided perimeter LED glow strictly inside the frame!
          if (el.ledHalo !== false && innerW > 80 && innerH > 80) {
            const hlL = nextVar('focal_led_l');
            const hlR = nextVar('focal_led_r');
            const hlT = nextVar('focal_led_t');
            const hlB = nextVar('focal_led_b');
            lines.push(`# @part ${hlL} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${hlL} = box(10, 12, ${num(innerH - 28)}) | move(${num(x0 + frameW + 5)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0 + frameW + 14)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
            lines.push(`# @part ${hlR} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${hlR} = box(10, 12, ${num(innerH - 28)}) | move(${num(x1 - frameW - 5)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0 + frameW + 14)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
            lines.push(`# @part ${hlT} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${hlT} = box(${num(innerW - 24)}, 12, 10) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z1 - frameW - 12)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
            lines.push(`# @part ${hlB} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${hlB} = box(${num(innerW - 24)}, 12, 10) | move(${num(cx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(z0 + frameW + 2)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
          }
        }
      }
    }

    // 3c. Front Sculpted Curved Gypsum Sweeps & Stepped Reliefs (Layer 3 LED + Layer 4 Gypsum)
    let sweepLayerY = Y4;
    let frontSweepMinY = Y3;
    const emittedFrontBounds: { x0: number; x1: number; z0: number; z1: number; frontY: number }[] = [];

    for (const el of frontElements) {
      if (el.kind === 'curved-gypsum-sweep') {
        const thick = clamp(el.thicknessMm ?? 54, 28, 72);
        const col = rgb(el.colorRgb, [0.94, 0.92, 0.88]);
        const ledC = rgb(el.ledGlowRgb, [1.0, 0.90, 0.66]);

        const rawPtsMm: [number, number][] = (el.contourUV ?? []).map(([u, v]) => [
          toX(clamp(u, 0.005, 0.995)),
          Math.max(emittedConsoleSpans.length > 0 ? consoleTopZ + 18 : 12, Math.min(H - 8, toZ(clamp(v, 0, 1)))),
        ]);
        const smoothed = smoothPolylineWithCorners(rawPtsMm, 2, true);
        const polyCCW = cleanPolygonCCW(smoothed);
        if (polyCCW.length >= 3) {
          const grooves = (el.horizontalGroovesV ?? [])
            .map((gv) => toZ(clamp(gv, 0.15, 0.92)))
            .filter((gz) => gz > (emittedConsoleSpans.length > 0 ? consoleTopZ + 120 : 200) && gz < H - 150)
            .sort((a, b) => a - b);

          let minPz = Infinity, maxPz = -Infinity, minPx = Infinity, maxPx = -Infinity;
          for (const [px, pz] of polyCCW) {
            if (pz < minPz) minPz = pz;
            if (pz > maxPz) maxPz = pz;
            if (px < minPx) minPx = px;
            if (px > maxPx) maxPx = px;
          }

          if (!isRectSwallowedByOpening(minPx, maxPx, minPz, maxPz, openings)) {
            const sweepCuts = overlappingOpeningIndices(minPx, maxPx, minPz, maxPz, openings)
              .map((oi) => ` | cut(_op_cut_${oi})`)
              .join('');
            const vsName = nextVar('gypsum_sweep');
            lines.push(`# @part ${vsName} | role=sheet | grain=N | edge=ALL | material=GYPSUM_BOARD_15MM`);
            lines.push(
              `${vsName} = extrude2d(${fmtPoly(polyCCW)}, 0, ${num(thick)}) | rot(90, 0, 0) | move(0, ${num(sweepLayerY)}, 0)${sweepCuts} | mat("GYPSUM_BOARD_15MM", color=${col}) | group("wall/gypsum")`,
            );
            const thisFrontY = sweepLayerY - thick;
            frontSweepMinY = Math.min(frontSweepMinY, thisFrontY);
            emittedFrontBounds.push({ x0: minPx, x1: maxPx, z0: minPz, z1: maxPz, frontY: thisFrontY });

            for (const gz of grooves.slice(0, 2)) {
              if (gz <= minPz + 100 || gz >= maxPz - 100) continue;
              const gw = Math.max(200, (maxPx - minPx) * 0.65);
              const gX1 = maxPx - 20;
              const gX0 = gX1 - gw;
              for (const [sa, sb] of subtractOpeningsFromHorizBand(gX0, gX1, gz - 6, gz + 6, openings, 100)) {
                const vgName = nextVar('gypsum_reveal');
                lines.push(`# @part ${vgName} | role=metal | grain=L | edge=ALL | material=ALU_BRONZE_PVD`);
                lines.push(
                  `${vgName} = box(${num(sb - sa)}, 8, 12) | move(${num((sa + sb) / 2)}, 0, 0) | align(y, max, ${num(thisFrontY)}) | align(z, min, ${num(gz - 6)}) | mat("ALU_BRONZE_PVD", color=(0.760, 0.720, 0.660)) | group("wall/gypsum")`,
                );
                frontSweepMinY = Math.min(frontSweepMinY, thisFrontY - 8);
              }
            }

            let maxLedCurveX = -Infinity;
            if (Array.isArray(el.ledCurveUV) && el.ledCurveUV.length >= 2) {
              const ledPtsMm: [number, number][] = el.ledCurveUV.map(([u, v]) => [
                toX(clamp(u, 0.01, 0.99)),
                Math.max(emittedConsoleSpans.length > 0 ? consoleTopZ + 20 : 20, Math.min(H - 16, toZ(clamp(v, 0, 1)))),
              ]);
              for (const [lx] of ledPtsMm) {
                if (lx > maxLedCurveX) maxLedCurveX = lx;
              }
              const smoothLed = smoothPolylineWithCorners(ledPtsMm, 2, false);
              const ribbon = thickenPolylineToRibbon(smoothLed, 26);
              if (ribbon.length >= 3) {
                let rMinX = Infinity, rMaxX = -Infinity, rMinZ = Infinity, rMaxZ = -Infinity;
                for (const [rx, rz] of ribbon) {
                  if (rx < rMinX) rMinX = rx;
                  if (rx > rMaxX) rMaxX = rx;
                  if (rz < rMinZ) rMinZ = rz;
                  if (rz > rMaxZ) rMaxZ = rz;
                }
                if (!isRectSwallowedByOpening(rMinX, rMaxX, rMinZ, rMaxZ, openings)) {
                  const ribCuts = overlappingOpeningIndices(rMinX, rMaxX, rMinZ, rMaxZ, openings)
                    .map((oi) => ` | cut(_op_cut_${oi})`)
                    .join('');
                  const vlName = nextVar('curved_cove_led');
                  lines.push(`# @part ${vlName} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
                  lines.push(
                    `${vlName} = extrude2d(${fmtPoly(ribbon)}, 0, 16) | rot(90, 0, 0) | move(0, ${num(sweepLayerY + 16)}, 0)${ribCuts} | mat("LED_WARM_2700K", color=${ledC}) | group("wall/lighting")`,
                  );
                }
              }
            }

            if (Array.isArray(el.ledHorizontalBar) && el.ledHorizontalBar.length === 3) {
              const [bu0, bu1, bv] = el.ledHorizontalBar;
              const rawBx0 = toX(Math.min(bu0, bu1));
              const bx0 = Number.isFinite(maxLedCurveX) ? Math.max(rawBx0, maxLedCurveX + 20) : rawBx0;
              const bx1 = toX(Math.max(bu0, bu1));
              const bz = Math.max(emittedConsoleSpans.length > 0 ? consoleTopZ + 30 : 40, Math.min(H - 40, toZ(bv)));
              for (const [sa, sb] of subtractOpeningsFromHorizBand(bx0, bx1, bz - 18, bz, openings, 120)) {
                const vhb = nextVar('ledge_cove_led');
                lines.push(`# @part ${vhb} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
                lines.push(
                  `${vhb} = box(${num(sb - sa)}, 14, 18) | move(${num((sa + sb) / 2)}, 0, 0) | align(y, max, ${num(sweepLayerY + 14)}) | align(z, min, ${num(bz - 18)}) | mat("LED_WARM_2700K", color=${ledC}) | group("wall/lighting")`,
                );
              }
            }

            sweepLayerY -= thick + 16;
          }
        }
      } else if (el.kind === 'stepped-relief') {
        const tiers = Math.max(2, Math.min(5, Math.round(el.tiers ?? 3)));
        const col = rgb(el.colorRgb, [0.93, 0.91, 0.87]);
        const trimCol = rgb(el.trimColorRgb, [0.76, 0.64, 0.42]);
        const rx0 = toX(Math.min(el.u0, el.u1));
        const rx1 = toX(Math.max(el.u0, el.u1));
        const rz0 = bayFloorZ(rx0, rx1, Math.min(el.v0, el.v1));
        const rz1 = Math.min(H - 20, Math.max(rz0 + 400, toZ(Math.max(el.v0, el.v1))));
        const baseW = Math.max(400, rx1 - rx0);
        const baseH = rz1 - rz0;
        const rcx = (rx0 + rx1) / 2;
        const tierD = 26;

        let curY = sweepLayerY;
        for (let t = 0; t < tiers; t++) {
          const inset = t * Math.min(180, baseW * 0.13);
          const tw = Math.max(240, baseW - inset * 2);
          const th = Math.max(240, baseH - inset);
          const tx0 = rcx - tw / 2;
          const tx1 = rcx + tw / 2;
          const tz0 = rz0;
          const tz1 = rz0 + th;
          if (el.archTop) {
            if (!isRectSwallowedByOpening(tx0, tx1, tz0, tz1, openings)) {
              const halfW = tw / 2;
              const archR = Math.min(halfW, th * 0.35);
              const springZ = rz0 + th - archR;
              const pts: [number, number][] = [
                [rcx - halfW, rz0],
                [rcx + halfW, rz0],
                [rcx + halfW, springZ],
              ];
              const segs = 14;
              for (let s = 1; s < segs; s++) {
                const ang = (Math.PI * s) / segs;
                pts.push([rcx + halfW * Math.cos(ang), springZ + archR * Math.sin(ang)]);
              }
              pts.push([rcx - halfW, springZ]);
              const archCuts = overlappingOpeningIndices(tx0, tx1, tz0, tz1, openings)
                .map((oi) => ` | cut(_op_cut_${oi})`)
                .join('');
              const vt = nextVar('stepped_tier');
              lines.push(`# @part ${vt} | role=sheet | grain=N | edge=ALL | material=GYPSUM_BOARD_15MM`);
              lines.push(
                `${vt} = extrude2d(${fmtPoly(cleanPolygonCCW(pts))}, 0, ${num(tierD)}) | rot(90, 0, 0) | move(0, ${num(curY)}, 0)${archCuts} | mat("GYPSUM_BOARD_15MM", color=${col}) | group("wall/gypsum")`,
              );
              emittedFrontBounds.push({ x0: tx0, x1: tx1, z0: tz0, z1: tz1, frontY: curY - tierD });
              frontSweepMinY = Math.min(frontSweepMinY, curY - tierD);
            }
          } else {
            for (const sr of subtractOpeningsFromRect({ x0: tx0, x1: tx1, z0: tz0, z1: tz1 }, openings, 60, 60)) {
              const vt = nextVar('stepped_tier');
              lines.push(`# @part ${vt} | role=sheet | grain=N | edge=ALL | material=GYPSUM_BOARD_15MM`);
              lines.push(
                `${vt} = box(${num(sr.x1 - sr.x0)}, ${num(tierD)}, ${num(sr.z1 - sr.z0)}) | move(${num((sr.x0 + sr.x1) / 2)}, 0, 0) | align(y, max, ${num(curY)}) | align(z, min, ${num(sr.z0)}) | mat("GYPSUM_BOARD_15MM", color=${col}) | group("wall/gypsum")`,
              );
              emittedFrontBounds.push({ x0: sr.x0, x1: sr.x1, z0: sr.z0, z1: sr.z1, frontY: curY - tierD });
              frontSweepMinY = Math.min(frontSweepMinY, curY - tierD);
            }
          }
          if (el.ledCove && t > 0) {
            for (const [sa, sb] of subtractOpeningsFromHorizBand(tx0 + 12, tx1 - 12, tz1 - 12, tz1, openings, 80)) {
              const vl = nextVar('step_led');
              lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
              lines.push(
                `${vl} = box(${num(sb - sa)}, 10, 12) | move(${num((sa + sb) / 2)}, 0, 0) | align(y, max, ${num(curY + 10)}) | align(z, min, ${num(tz1 - 12)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
              );
            }
          }
          if (t === tiers - 1) {
            for (const [sa, sb] of subtractOpeningsFromHorizBand(tx0, tx1, tz1 - 10, tz1, openings, 80)) {
              const vb = nextVar('step_trim');
              lines.push(`# @part ${vb} | role=metal | grain=L | edge=ALL | material=ALU_BRONZE_PVD`);
              lines.push(
                `${vb} = box(${num(sb - sa)}, 8, 10) | move(${num((sa + sb) / 2)}, 0, 0) | align(y, max, ${num(curY - tierD)}) | align(z, min, ${num(tz1 - 10)}) | mat("ALU_BRONZE_PVD", color=${trimCol}) | group("wall/gypsum")`,
              );
              frontSweepMinY = Math.min(frontSweepMinY, curY - tierD - 8);
            }
          }
          curY -= tierD + 12;
        }
        sweepLayerY = curY;
      }
    }

    // 3d. Layer 5 Front-Mounted Focal Medallions & Circular Reliefs (strictly IN FRONT of sweeps -> NEVER buried!)
    for (const el of frontFocalElements) {
      const fx0 = toX(Math.min(el.u0, el.u1));
      const fx1 = toX(Math.max(el.u0, el.u1));
      const fz0 = bayFloorZ(fx0, fx1, Math.min(el.v0, el.v1));
      const fz1 = Math.min(H - 40, Math.max(fz0 + 260, toZ(Math.max(el.v0, el.v1))));
      const bw = Math.max(180, fx1 - fx0);
      const bh = fz1 - fz0;
      const cx = (fx0 + fx1) / 2;
      const cz = (fz0 + fz1) / 2;
      if (overlappingOpeningIndices(fx0, fx1, fz0, fz1, openings).length > 0) continue;

      const sCol =
        el.surface === 'tv-screen'
          ? '(0.080, 0.085, 0.095)'
          : el.surface === 'mirror'
            ? '(0.820, 0.850, 0.880)'
            : rgb(el.colorRgb, [0.95, 0.93, 0.90]);
      const rimCol = rgb(el.frameColorRgb, [0.76, 0.64, 0.44]);
      const sMat =
        el.surface === 'mirror'
          ? 'MIRROR_SILVER_6MM'
          : el.surface === 'tv-screen'
            ? 'ACRYLIC_OPAL_6MM'
            : 'GYPSUM_BOARD_15MM';
      const mountY = frontSweepMinY - 2;

      if (el.shape === 'circle') {
        const rad = Math.max(120, Math.min(bw, bh) / 2);
        if (el.ledHalo !== false) {
          const vh = nextVar('medallion_halo_led');
          lines.push(`# @part ${vh} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vh} = pipe(${num(rad + 14)}, ${num(Math.max(24, rad - 10))}, 14) | rot(90, 0, 0) | move(${num(cx)}, 0, ${num(cz)}) | align(y, max, ${num(mountY)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
          );
        }
        const diskBackY = el.ledHalo !== false ? mountY - 14 : mountY;
        const vd = nextVar('medallion_disk');
        lines.push(`# @part ${vd} | role=decor | grain=N | edge=ALL | material=${sMat}`);
        lines.push(
          `${vd} = cyl(${num(rad)}, 24, axis="y") | move(${num(cx)}, 0, ${num(cz)}) | align(y, max, ${num(diskBackY)}) | mat("${sMat}", color=${sCol}) | group("wall/focal")`,
        );
        const vr = nextVar('medallion_rim');
        lines.push(`# @part ${vr} | role=metal | grain=N | edge=ALL | material=ALU_BRONZE_PVD`);
        lines.push(
          `${vr} = pipe(${num(rad)}, ${num(Math.max(40, rad - 16))}, 10) | rot(90, 0, 0) | move(${num(cx)}, 0, ${num(cz)}) | align(y, max, ${num(diskBackY - 24)}) | mat("ALU_BRONZE_PVD", color=${rimCol}) | group("wall/focal")`,
        );
      } else {
        if (el.ledHalo !== false) {
          const vh = nextVar('front_focal_led');
          lines.push(`# @part ${vh} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vh} = box(${num(bw)}, 14, ${num(bh)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(mountY)}) | align(z, min, ${num(fz0)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
          );
        }
        const panelBackY = el.ledHalo !== false ? mountY - 14 : mountY;
        const vp = nextVar('front_focal_panel');
        lines.push(`# @part ${vp} | role=decor | grain=N | edge=ALL | material=${sMat}`);
        lines.push(
          `${vp} = box(${num(bw - 16)}, 24, ${num(bh - 16)}) | move(${num(cx)}, 0, 0) | align(y, max, ${num(panelBackY)}) | align(z, min, ${num(fz0 + 8)}) | mat("${sMat}", color=${sCol}) | group("wall/focal")`,
        );
      }
    }

    // 3e. Modular CNC-Milled 3D Sculpted Bas-Relief Panels (physically sculpted in 3D mesh heightfield!)
    for (const br of basReliefElements.slice(0, 2)) {
      const u0Raw = Math.min(br.u0, br.u1);
      const u1Raw = Math.max(br.u0, br.u1);
      const v0Raw = Math.min(br.v0, br.v1);
      const v1Raw = Math.max(br.v0, br.v1);
      const rx0 = toX(u0Raw <= 0.04 ? 0 : clamp(u0Raw, 0, 0.96));
      const rx1 = toX(u1Raw >= 0.96 ? 1 : clamp(u1Raw, 0.04, 1));
      const rz0 = emittedConsoleSpans.length > 0 ? bayFloorZ(rx0, rx1, v0Raw) : (v0Raw <= 0.04 ? 0 : Math.max(0, toZ(v0Raw)));
      const rz1 = v1Raw >= 0.96 ? H - 18 : Math.min(H - 18, Math.max(rz0 + 500, toZ(v1Raw)));
      const colRgb = rgb(br.colorRgb, [0.93, 0.90, 0.85]);

      const reliefRegions = subtractOpeningsFromRect(
        { x0: rx0, x1: rx1, z0: rz0, z1: rz1 },
        openings,
        85,
        85,
      );

      // Flush-jointed CNC panels (0mm gap -> Touching, 0 clashes, ZERO dark vertical slits across swirls!)
      for (const reg of reliefRegions) {
        const rw = reg.x1 - reg.x0;
        const rh = reg.z1 - reg.z0;
        const subCols = rw > 1800 ? clamp(Math.ceil(rw / 1550), 2, 6) : 1;
        const panelW = rw / subCols;
        for (let c = 0; c < subCols; c++) {
          const px = reg.x0 + panelW / 2 + c * panelW;
          const vp = `relief_panel_${partSeq++}`;
          lines.push(`# @part ${vp} | role=sheet | grain=N | edge=ALL | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${vp} = box(${num(panelW)}, 32, ${num(rh)}) | move(${num(px)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(reg.z0)}) | mat("GYPSUM_BOARD_15MM", color=${colRgb}) | group("wall/bas_relief")`,
          );
        }
      }

      if (br.ledTopBottom !== false) {
        if (rz1 + 16 <= H && (!spec.coveTopLed || rz1 < H - 36)) {
          for (const [sa, sb] of subtractOpeningsFromHorizBand(rx0 + 20, rx1 - 20, rz1 + 2, rz1 + 16, openings, 120)) {
            const vlt = nextVar('relief_top_led');
            lines.push(`# @part ${vlt} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vlt} = box(${num(sb - sa)}, 14, 14) | move(${num((sa + sb) / 2)}, 0, 0) | align(y, max, ${num(Y1 - 6)}) | align(z, min, ${num(rz1 + 2)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
          }
        }
        if (rz0 >= 22) {
          for (const [sa, sb] of subtractOpeningsFromHorizBand(rx0 + 20, rx1 - 20, Math.max(0, rz0 - 16), rz0 - 2, openings, 120)) {
            const vlb = nextVar('relief_bot_led');
            lines.push(`# @part ${vlb} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vlb} = box(${num(sb - sa)}, 14, 14) | move(${num((sa + sb) / 2)}, 0, 0) | align(y, max, ${num(Y1 - 6)}) | align(z, max, ${num(rz0 - 2)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
            );
          }
        }
      }
    }

    // 3f. Front-Mounted Architectural Wall Sconces (mount cleanly in front of flutes OR front sweeps, ZERO clash!)
    for (const sc of sconceElements.slice(0, 6)) {
      const sx = toX(clamp(sc.u, 0.04, 0.96));
      const sz = clamp(toZ(clamp(sc.v, 0.25, 0.85)), 700, H - 400);
      const sh = clamp(sc.heightMm ?? 480, 220, 760);
      const sw = clamp(sc.widthMm ?? 56, 36, 90);
      if (overlappingOpeningIndices(sx - sw / 2 - 30, sx + sw / 2 + 30, sz - sh / 2, sz + sh / 2, openings).length > 0) {
        continue;
      }
      let sconceBackY = Y3 - 4;
      for (const fb of emittedFrontBounds) {
        if (sx >= fb.x0 - 20 && sx <= fb.x1 + 20 && sz >= fb.z0 - 20 && sz <= fb.z1 + 20) {
          sconceBackY = Math.min(sconceBackY, fb.frontY - 2);
        }
      }
      const scCol = rgb(sc.colorRgb, [0.76, 0.62, 0.38]);
      const vsStem = nextVar('sconce_stem');
      const vsShade = nextVar('sconce_body');
      const vsGlowT = nextVar('sconce_glow_t');
      const vsGlowB = nextVar('sconce_glow_b');
      lines.push(`# @part ${vsStem} | role=metal | grain=N | edge=ALL | material=ALU_BRONZE_PVD`);
      lines.push(
        `${vsStem} = cyl(10, ${num(sh)}, axis="z") | move(${num(sx)}, ${num(sconceBackY - 22)}, 0) | align(z, center, ${num(sz)}) | mat("ALU_BRONZE_PVD", color=${scCol}) | group("wall/lighting")`,
      );
      lines.push(`# @part ${vsShade} | role=metal | grain=N | edge=ALL | material=ALU_BRONZE_PVD`);
      lines.push(
        `${vsShade} = cyl(${num(sw / 2)}, ${num(sh * 0.36)}, axis="z") | move(${num(sx)}, ${num(sconceBackY - 38 - sw / 2)}, 0) | align(z, center, ${num(sz)}) | mat("ALU_BRONZE_PVD", color=${scCol}) | group("wall/lighting")`,
      );
      lines.push(`# @part ${vsGlowT} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vsGlowT} = cyl(${num(sw * 0.42)}, 14, axis="z") | move(${num(sx)}, ${num(sconceBackY - 38 - sw / 2)}, 0) | align(z, min, ${num(sz + sh * 0.18)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
      );
      lines.push(`# @part ${vsGlowB} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vsGlowB} = cyl(${num(sw * 0.42)}, 14, axis="z") | move(${num(sx)}, ${num(sconceBackY - 38 - sw / 2)}, 0) | align(z, max, ${num(sz - sh * 0.18)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
      );
    }
  }

  // ---- 4. Harmonious Architectural Wing Extensions on Extra-Wide Clear Walls (zero distortion!) ----
  if (layout.wingZones.length > 0) {
    const flutedSorted = rawBayElements
      .filter((e): e is WallFlutedNicheSpec => e.kind === 'fluted-niche')
      .sort((a, b) => Math.min(a.u0, a.u1) - Math.min(b.u0, b.u1));
    const leftFluteRef = flutedSorted[0];
    const rightFluteRef = flutedSorted[flutedSorted.length - 1];
    for (const wing of layout.wingZones) {
      const matchFlute =
        wing.side === 'left'
          ? leftFluteRef && Math.min(leftFluteRef.u0, leftFluteRef.u1) <= 0.35
            ? leftFluteRef
            : null
          : rightFluteRef && Math.max(rightFluteRef.u0, rightFluteRef.u1) >= 0.65
            ? rightFluteRef
            : null;
      const wz0 = 60;
      const wz1 = H - 60;
      for (const [sa, sb] of subtractOpeningsFromHorizBand(wing.x0, wing.x1, wz0, wz1, openings, 240)) {
        if (matchFlute) {
          emitFlutedBay(
            {
              ...matchFlute,
              slatCount: undefined, // auto-compute natural batten pitch for wing width!
            },
            sa,
            sb,
            Math.max(40, toZ(Math.min(matchFlute.v0, matchFlute.v1))),
            Math.min(H - 20, toZ(Math.max(matchFlute.v0, matchFlute.v1))),
          );
        } else {
          // Crisp framed architectural gypsum wing panel matching backing tone
          const ww = sb - sa;
          const wh = wz1 - wz0;
          const wcx = (sa + sb) / 2;
          const ft = 32;
          const fd = 42;
          const vL = nextVar('wing_jamb_l');
          const vR = nextVar('wing_jamb_r');
          const vT = nextVar('wing_head');
          const vB = nextVar('wing_sill');
          lines.push(`# @part ${vL} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${vL} = box(${num(ft)}, ${num(fd)}, ${num(wh)}) | move(${num(sa + ft / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(wz0)}) | mat("GYPSUM_BOARD_15MM", color=${backCol}) | group("wall/wings")`,
          );
          lines.push(`# @part ${vR} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${vR} = box(${num(ft)}, ${num(fd)}, ${num(wh)}) | move(${num(sb - ft / 2)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(wz0)}) | mat("GYPSUM_BOARD_15MM", color=${backCol}) | group("wall/wings")`,
          );
          lines.push(`# @part ${vT} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${vT} = box(${num(ww - ft * 2)}, ${num(fd)}, ${num(ft)}) | move(${num(wcx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(wz1 - ft)}) | mat("GYPSUM_BOARD_15MM", color=${backCol}) | group("wall/wings")`,
          );
          lines.push(`# @part ${vB} | role=carcass | grain=N | edge=F | material=GYPSUM_BOARD_15MM`);
          lines.push(
            `${vB} = box(${num(ww - ft * 2)}, ${num(fd)}, ${num(ft)}) | move(${num(wcx)}, 0, 0) | align(y, max, ${num(Y2)}) | align(z, min, ${num(wz0)}) | mat("GYPSUM_BOARD_15MM", color=${backCol}) | group("wall/wings")`,
          );
        }
      }
    }
  }

  // ---- 5. Optional Continuous Top Ceiling Cove Warm Wash LED (clipped clear of full-height openings) ----
  if (spec.coveTopLed) {
    for (const [sa, sb] of subtractOpeningsFromHorizBand(-W / 2 + 40, W / 2 - 40, H - 14, H, openings, 120)) {
      const vtLed = nextVar('top_ceiling_cove_led');
      lines.push(`# @part ${vtLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vtLed} = box(${num(sb - sa)}, 14, 12) | move(${num((sa + sb) / 2)}, 0, 0) | align(y, max, ${num(Y1)}) | align(z, min, ${num(H - 12)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("wall/lighting")`,
      );
    }
  }

  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------ Floor Installation Compiler

/**
 * Compiles a structured `FloorInstallationSpec` (tulip/fluted full-height columns,
 * organic ribbed pavilions, kiosks, booths, canopies) into a rich, strictly
 * clash-free Sculta-Pipe v0.4.6 script locked to real space scale.
 */
export function compileFloorInstallationSpecToSculta(
  spec: FloorInstallationSpec,
  sceneContext?: SceneDesignContext | null,
): string {
  const ceilH = Math.max(2400, Math.min(4800, Math.round(sceneContext?.spaceScale?.ceilingHeightMm ?? 3000)));
  const forceFullH = Boolean(spec.fullCeilingHeight || sceneContext?.selectedItem?.spansCeilingHeight);
  const H = forceFullH
    ? ceilH
    : clamp(Math.round(spec.heightMm ?? sceneContext?.selectedItem?.dimensionsMm?.[2] ?? 2600), 400, ceilH);
  const W = clamp(Math.round(spec.widthMm ?? sceneContext?.selectedItem?.dimensionsMm?.[0] ?? 1800), 40, 10000);
  const D = clamp(Math.round(spec.depthMm ?? sceneContext?.selectedItem?.dimensionsMm?.[1] ?? 1600), 40, 10000);

  const lines: string[] = [
    `# @assembly type=installation | division=06-Architectural-Joinery`,
    `units("mm")`,
    `W = ${W}  # [${Math.max(400, W - 1200)}..${Math.min(8000, W + 1600)}, step=50] mm: Width`,
    `D = ${D}  # [${Math.max(400, D - 1200)}..${Math.min(8000, D + 1600)}, step=50] mm: Depth`,
    `H = ${H}  # [${Math.max(900, H - 800)}..${Math.min(4800, H + 800)}, step=50] mm: Height`,
    ``,
  ];

  const ledCol = '(1.000, 0.900, 0.660)';
  let partSeq = 1;
  const nextVar = (prefix: string) => safeId(prefix, partSeq++);

  let deckTopZ = 0;
  if (spec.baseDeck) {
    const dh = clamp(spec.baseDeck.heightMm ?? 80, 40, 180);
    const dw = clamp(spec.baseDeck.widthMm ?? W, 400, 8000);
    const dd = clamp(spec.baseDeck.depthMm ?? D, 400, 8000);
    const dc = rgb(spec.baseDeck.colorRgb, [0.72, 0.58, 0.38]);
    lines.push(`# @part base_platform | role=plinth | grain=N | edge=ALL | material=ALU_BRONZE_PVD`);
    if (spec.baseDeck.shape === 'circle') {
      const r = Math.min(dw, dd) / 2;
      lines.push(
        `base_platform = cyl(${num(r)}, ${num(dh)}) | align(z, min, 0) | mat("ALU_BRONZE_PVD", color=${dc}) | group("unit/plinth")`,
      );
      if (spec.baseDeck.ledEdge) {
        lines.push(`# @part plinth_glow_ring | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `plinth_glow_ring = pipe(${num(r + 16)}, ${num(r + 2)}, 22) | align(z, min, 10) | mat("LED_WARM_2700K", color=${ledCol}) | group("unit/lighting")`,
        );
      }
    } else {
      lines.push(
        `base_platform = box(${num(dw)}, ${num(dd)}, ${num(dh)}) | align(z, min, 0) | mat("ALU_BRONZE_PVD", color=${dc}) | group("unit/plinth")`,
      );
    }
    deckTopZ = dh;
  }

  for (const mod of spec.modules ?? []) {
    if (!mod || typeof mod !== 'object') continue;
    if (mod.kind === 'sculpted-column') {
      const baseZ = Math.max(deckTopZ, 80);
      if (deckTopZ === 0) {
        const baseR0 = clamp(mod.profileRV?.[0]?.[0] ?? 320, 180, 700);
        const vp = nextVar('column_plinth');
        lines.push(`# @part ${vp} | role=plinth | grain=N | edge=ALL | material=ALU_BRONZE_PVD`);
        lines.push(
          `${vp} = cyl(${num(baseR0 + 60)}, 80) | align(z, min, 0) | mat("ALU_BRONZE_PVD", color=${rgb(mod.trimColorRgb, [0.70, 0.57, 0.36])}) | group("feature/plinth")`,
        );
      }

      const crownCapH = 54;
      const haloH = mod.crownHaloLed !== false ? 36 : 0;
      const coreTopZ = Math.max(baseZ + 600, H - crownCapH - haloH);
      const coreH = coreTopZ - baseZ;

      const rawProf: [number, number][] =
        Array.isArray(mod.profileRV) && mod.profileRV.length >= 2
          ? mod.profileRV
              .map(([r, v]): [number, number] => [clamp(r, 120, 1200), baseZ + clamp(v, 0, 1) * coreH])
              .sort((a, b) => a[1] - b[1])
          : [
              [310, baseZ],
              [220, baseZ + coreH * 0.42],
              [340, baseZ + coreH * 0.72],
              [560, coreTopZ],
            ];
      // Ensure profile starts at baseZ and ends at coreTopZ cleanly
      rawProf[0]![1] = baseZ;
      rawProf[rawProf.length - 1]![1] = coreTopZ;

      const smoothProf = smoothPolylineWithCorners(rawProf, 4);
      const corePts = smoothProf.map(([r, z]): [number, number] => [Math.max(110, r - 28), z]);
      const topOuterR = smoothProf[smoothProf.length - 1]![0];
      const matCode = mod.materialCode || 'MDF_WALNUT_VEN_18MM';
      const coreCol = rgb(mod.coreColorRgb, [0.46, 0.31, 0.19]);
      const ribCol = rgb(mod.ribColorRgb ?? mod.coreColorRgb, [0.54, 0.37, 0.22]);
      const trimCol = rgb(mod.trimColorRgb, [0.70, 0.57, 0.36]);

      const vc = nextVar('sculpted_core');
      lines.push(`# @part ${vc} | role=carcass | grain=N | edge=NONE | material=${matCode}`);
      lines.push(
        `${vc} = revolve(${fmtPoly(corePts)}, segs=36) | mat("${matCode}", color=${coreCol}) | group("feature/core")`,
      );

      // Sculpted radial petals / tulip ribs strictly outside `corePts` (zero clash!)
      const petals = clamp(Math.round(mod.petalCount ?? 14), 0, 24);
      const ribDepth = clamp(mod.ribDepthMm ?? 75, 28, 160);
      if (petals >= 4) {
        const ribHalfT = clamp((mod.ribThickMm ?? 22) / 2, 7, 18);
        const innerEdge: [number, number][] = smoothProf.map(([r, z]) => [Math.max(114, r - 22), z]);
        const outerEdge: [number, number][] = [...smoothProf]
          .reverse()
          .map(([r, z]) => [r + ribDepth * (0.65 + 0.55 * ((z - baseZ) / coreH)), z]);
        const petalPoly = cleanPolygonCCW([...innerEdge, ...outerEdge]);
        if (petalPoly.length >= 4) {
          const proto = `_petal_rib_${partSeq++}`;
          lines.push(`# @part sculpted_petal_rib | role=battens | grain=L | edge=ALL | material=${matCode}`);
          lines.push(
            `${proto} = extrude2d(${fmtPoly(petalPoly)}, ${num(-ribHalfT)}, ${num(ribHalfT)}) | rot(90, 0, 0) | mat("${matCode}", color=${ribCol})`,
          );
          lines.push(
            `inst(${proto}, at=[(0, 0, 0) for i in range(${petals})], rot=[(0, 0, 360 * i / ${petals}) for i in range(${petals})], group="feature/petals", name="sculpted_petal_rib")`,
          );
        }

        // Optional glowing vertical LED light ribs tucked strictly midway between adjacent petals (0 clash!)
        if (mod.verticalAccentLeds) {
          const ledInner: [number, number][] = smoothProf.map(([r, z]) => [Math.max(114, r - 20), z]);
          const ledOuter: [number, number][] = [...smoothProf].reverse().map(([r, z]) => [r + 12, z]);
          const ledPoly = cleanPolygonCCW([...ledInner, ...ledOuter]);
          if (ledPoly.length >= 4) {
            const ledCount = petals;
            const lProto = `_petal_led_${partSeq++}`;
            lines.push(`# @part vertical_accent_led | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${lProto} = extrude2d(${fmtPoly(ledPoly)}, -5, 5) | rot(90, 0, 0) | mat("LED_WARM_2700K", color=${ledCol})`,
            );
            lines.push(
              `inst(${lProto}, at=[(0, 0, 0) for i in range(${ledCount})], rot=[(0, 0, 360 * (i + 0.5) / ${ledCount}) for i in range(${ledCount})], group="feature/lighting", name="vertical_accent_led")`,
            );
          }
        }
      }

      const capOuterR = petals >= 4 ? topOuterR + ribDepth * 1.2 + 12 : topOuterR + 75;
      if (haloH > 0) {
        const vh = nextVar('crown_halo_led');
        lines.push(`# @part ${vh} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vh} = pipe(${num(capOuterR - 18)}, ${num(Math.max(120, topOuterR - 50))}, ${num(haloH)}) | align(z, min, ${num(coreTopZ)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("feature/lighting")`,
        );
      }

      const vcap = nextVar('crown_cap_ring');
      lines.push(`# @part ${vcap} | role=metal | grain=N | edge=ALL | material=ALU_BRONZE_PVD`);
      lines.push(
        `${vcap} = pipe(${num(capOuterR + 12)}, ${num(Math.max(100, topOuterR * 0.62))}, ${num(crownCapH)}) | align(z, min, ${num(H - crownCapH)}) | mat("ALU_BRONZE_PVD", color=${trimCol}) | group("feature/crown")`,
      );
    } else if (mod.kind === 'canopy-ring') {
      const rOut = clamp(mod.outerRadiusMm, 300, 3200);
      const rIn = clamp(mod.innerRadiusMm, 180, rOut - 30);
      const rh = clamp(mod.heightMm, 60, 700);
      const zb = clamp(mod.zBottomMm, deckTopZ + 1800, Math.max(deckTopZ + 1800, H - rh));
      const vr = nextVar('canopy_ring');
      lines.push(`# @part ${vr} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vr} = pipe(${num(rOut)}, ${num(rIn)}, ${num(rh)}) | move(${num(mod.xMm ?? 0)}, ${num(mod.yMm ?? 0)}, 0) | align(z, min, ${num(zb)}) | mat("MDF_LACQ_MATTE_18MM", color=${rgb(mod.colorRgb, [0.22, 0.22, 0.24])}) | group("unit/canopy")`,
      );
      if (mod.ledUnderside) {
        const vl = nextVar('canopy_led');
        lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vl} = pipe(${num(rOut - 10)}, ${num(rIn + 10)}, 16) | move(${num(mod.xMm ?? 0)}, ${num(mod.yMm ?? 0)}, 0) | align(z, min, ${num(zb - 16)}) | mat("LED_WARM_2700K", color=${ledCol}) | group("unit/lighting")`,
        );
      }
    } else if (mod.kind === 'counter-unit') {
      const cw = clamp(mod.widthMm, 600, 4800);
      const cd = clamp(mod.depthMm, 420, 1200);
      const ch = clamp(mod.heightMm, 750, 1250);
      const cx = mod.xMm ?? 0;
      const cy = mod.yMm ?? 0;
      const style = mod.style ?? (mod.fluted ? 'fluted' : 'rect');
      const kickH = 84;
      const topH = 34;
      const bodyH = Math.max(480, ch - kickH - topH);
      const bCol = rgb(mod.bodyColorRgb, style === 'sculpted' ? [0.89, 0.85, 0.78] : [0.55, 0.39, 0.24]);
      const tCol = rgb(mod.topColorRgb, [0.93, 0.90, 0.85]);
      const ledMat = `mat("LED_WARM_2700K", color=${ledCol}, emissive=(1,0.74,0.38), emissive_strength=3)`;

      const roundedRectPts = (w: number, d: number, rad: number, segsPerCorner = 6): [number, number][] => {
        const hw = w / 2;
        const hd = d / 2;
        const r = Math.min(rad, hw * 0.48, hd * 0.48);
        const corners: [number, number, number, number][] = [
          [hw - r, -hd + r, -Math.PI / 2, 0],
          [hw - r, hd - r, 0, Math.PI / 2],
          [-hw + r, hd - r, Math.PI / 2, Math.PI],
          [-hw + r, -hd + r, Math.PI, (3 * Math.PI) / 2],
        ];
        const pts: [number, number][] = [];
        for (const [ccx, ccy, a0, a1] of corners) {
          for (let i = 0; i <= segsPerCorner; i++) {
            const a = a0 + ((a1 - a0) * i) / segsPerCorner;
            pts.push([ccx + r * Math.cos(a), ccy + r * Math.sin(a)]);
          }
        }
        return cleanPolygonCCW(pts);
      };

      if (style === 'sculpted') {
        // Biomorphic cantilevered reception monolith: tapered stone/plaster lower pedestal,
        // organic scalloped mid-body, broad sculpted overhanging counter top, & warm base accent.
        const lowH = Math.round(bodyH * 0.44);
        const upH = bodyH - lowH;
        const plinthPoly = roundedRectPts(Math.max(420, cw - 220), Math.max(300, cd - 180), 90, 5);
        const lowerPoly = roundedRectPts(Math.max(460, cw - 150), Math.max(340, cd - 110), 110, 5);
        const upperPoly = roundedRectPts(cw, cd, Math.min(180, cd * 0.34), 6);
        const topPoly = roundedRectPts(cw + 48, cd + 44, Math.min(190, cd * 0.36), 6);

        const vk = nextVar('counter_plinth');
        lines.push(`# @part ${vk} | role=plinth | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
        lines.push(
          `${vk} = extrude2d(${fmtPoly(plinthPoly)}, ${num(deckTopZ)}, ${num(deckTopZ + kickH)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("SOLID_SURFACE_IVORY", color=(0.360, 0.250, 0.160)) | group("unit/counter")`,
        );
        const vLow = nextVar('counter_sculpt_base');
        lines.push(`# @part ${vLow} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
        lines.push(
          `${vLow} = extrude2d(${fmtPoly(lowerPoly)}, ${num(deckTopZ + kickH)}, ${num(deckTopZ + kickH + lowH)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("SOLID_SURFACE_IVORY", color=${bCol}) | group("unit/counter")`,
        );
        const vUp = nextVar('counter_sculpt_body');
        lines.push(`# @part ${vUp} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
        lines.push(
          `${vUp} = extrude2d(${fmtPoly(upperPoly)}, ${num(deckTopZ + kickH + lowH)}, ${num(deckTopZ + kickH + bodyH)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("SOLID_SURFACE_IVORY", color=${bCol}) | group("unit/counter")`,
        );
        const vt = nextVar('counter_top');
        lines.push(`# @part ${vt} | role=worktop | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
        lines.push(
          `${vt} = extrude2d(${fmtPoly(topPoly)}, ${num(deckTopZ + kickH + bodyH)}, ${num(deckTopZ + ch)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("SOLID_SURFACE_IVORY", color=${tCol}) | group("unit/counter")`,
        );
        if (mod.ledToeKick !== false) {
          const vl = nextVar('counter_led');
          lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vl} = box(${num(Math.max(300, cw - 280))}, 14, 14) | move(${num(cx)}, ${num(cy - (cd - 180) / 2 - 7)}, 0) | align(z, min, ${num(deckTopZ + kickH - 14)}) | ${ledMat} | group("unit/lighting")`,
          );
        }
      } else if (style === 'curved') {
        const rad = Math.min(cd / 2 - 4, cw * 0.32);
        const plinthPoly = roundedRectPts(Math.max(400, cw - 70), Math.max(300, cd - 70), Math.max(40, rad - 30), 7);
        const bodyPoly = roundedRectPts(cw, cd, rad, 8);
        const topPoly = roundedRectPts(cw + 24, cd + 24, rad + 10, 8);
        const vk = nextVar('counter_plinth');
        lines.push(`# @part ${vk} | role=plinth | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
        lines.push(
          `${vk} = extrude2d(${fmtPoly(plinthPoly)}, ${num(deckTopZ)}, ${num(deckTopZ + kickH)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("STEEL_BLK_RAL9005", color=(0.140, 0.140, 0.150)) | group("unit/counter")`,
        );
        const vb = nextVar('counter_body');
        lines.push(`# @part ${vb} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
        lines.push(
          `${vb} = extrude2d(${fmtPoly(bodyPoly)}, ${num(deckTopZ + kickH)}, ${num(deckTopZ + kickH + bodyH)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("unit/counter")`,
        );
        const vt = nextVar('counter_top');
        lines.push(`# @part ${vt} | role=worktop | grain=N | edge=ALL | material=QTZ_CALACATTA_20MM`);
        lines.push(
          `${vt} = extrude2d(${fmtPoly(topPoly)}, ${num(deckTopZ + kickH + bodyH)}, ${num(deckTopZ + ch)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("QTZ_CALACATTA_20MM", color=${tCol}) | group("unit/counter")`,
        );
        if (mod.ledToeKick) {
          const vl = nextVar('counter_led');
          lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vl} = box(${num(Math.max(240, cw - 2 * rad))}, 14, 14) | move(${num(cx)}, ${num(cy - (cd - 70) / 2 - 7)}, 0) | align(z, min, ${num(deckTopZ + kickH - 14)}) | ${ledMat} | group("unit/lighting")`,
          );
        }
      } else {
        const vk = nextVar('counter_plinth');
        lines.push(`# @part ${vk} | role=plinth | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
        lines.push(
          `${vk} = box(${num(cw - 60)}, ${num(cd - 60)}, ${num(kickH)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(deckTopZ)}) | mat("STEEL_BLK_RAL9005", color=(0.140, 0.140, 0.150)) | group("unit/counter")`,
        );
        const vb = nextVar('counter_body');
        lines.push(`# @part ${vb} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
        lines.push(
          `${vb} = box(${num(cw)}, ${num(cd)}, ${num(bodyH)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(deckTopZ + kickH)}) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("unit/counter")`,
        );
        if (style === 'fluted') {
          const fluteCount = clamp(Math.floor((cw - 60) / 48), 8, 44);
          const pitch = (cw - 60) / Math.max(1, fluteCount - 1);
          const fProto = `_cnt_flute_${partSeq++}`;
          lines.push(`# @part counter_flute | role=battens | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
          lines.push(
            `${fProto} = box(22, 16, ${num(bodyH - 16)}) | align(z, min, ${num(deckTopZ + kickH + 8)}) | mat("MDF_OAK_VEN_18MM", color=${bCol})`,
          );
          lines.push(
            `inst(${fProto}, at=[(${num(cx - (cw - 60) / 2)} + i * ${num(pitch)}, ${num(cy - cd / 2 - 8)}, 0) for i in range(${fluteCount})], group="unit/counter", name="counter_flute")`,
          );
        }
        const vt = nextVar('counter_top');
        lines.push(`# @part ${vt} | role=worktop | grain=N | edge=ALL | material=QTZ_CALACATTA_20MM`);
        lines.push(
          `${vt} = box(${num(cw + 24)}, ${num(cd + 24)}, ${num(topH)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(deckTopZ + kickH + bodyH)}) | mat("QTZ_CALACATTA_20MM", color=${tCol}) | group("unit/counter")`,
        );
        if (mod.ledToeKick) {
          const vl = nextVar('counter_led');
          lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vl} = box(${num(cw - 120)}, 14, 14) | move(${num(cx)}, ${num(cy - (cd - 60) / 2 - 7)}, 0) | align(z, min, ${num(deckTopZ + kickH - 14)}) | ${ledMat} | group("unit/lighting")`,
          );
        }
      }
    } else if (mod.kind === 'sculpted-pavilion') {
      // Biomorphic cantilevered monolithic pavilion: organic rounded floor plinth,
      // smooth rounded corner piers, cantilevered curved roof with arbitrary-offset
      // illuminated oculus skylight, and optional backlit fascia band. Zero clashes.
      const pw = clamp(mod.widthMm ?? W, 2400, 10000);
      const pd = clamp(mod.depthMm ?? D, 2000, 8000);
      const ph = clamp(mod.heightMm ?? H, 2400, 4500);
      const cornerR = clamp(mod.cornerRadiusMm ?? 520, 180, Math.min(pw, pd) * 0.28);
      const roofT = clamp(mod.roofThicknessMm ?? 280, 160, 420);
      const pierW = clamp(mod.pierWidthMm ?? 320, 180, 520);
      const plinthH = mod.plinthHeightMm && mod.plinthHeightMm >= 40 ? clamp(mod.plinthHeightMm, 40, 220) : 0;
      const baseZ = Math.max(deckTopZ, plinthH);
      const roofBotZ = Math.max(baseZ + 2050, ph - roofT);
      const shellCol = rgb(mod.shellColorRgb, [0.91, 0.87, 0.80]);
      const plinthCol = rgb(mod.plinthColorRgb ?? mod.shellColorRgb, [0.89, 0.85, 0.78]);
      const ledMat = `mat("LED_WARM_2700K", color=${ledCol}, emissive=(1,0.74,0.38), emissive_strength=3)`;

      const rawOcD = mod.oculusDiameterMm ?? 0;
      const hasOculus = rawOcD >= 360;
      const ocR = hasOculus ? clamp(rawOcD / 2, 180, Math.min(pw, pd) * 0.26) : 0;
      const ocX = hasOculus ? clamp((mod.oculusOffsetXFrac ?? 0) * pw, -(pw / 2 - ocR - 220), pw / 2 - ocR - 220) : 0;
      // Positive oculusOffsetFrontFrac = forward toward front visitor aisle (-Y in Sculta)
      const ocY = hasOculus ? clamp(-(mod.oculusOffsetFrontFrac ?? 0) * pd, -(pd / 2 - ocR - 220), pd / 2 - ocR - 220) : 0;

      const buildOrganicOutline = (w: number, d: number, rad: number, withLobe: boolean): [number, number][] => {
        const hw = w / 2;
        const hd = d / 2;
        const r = Math.min(rad, hw * 0.44, hd * 0.44);
        const corners: [number, number, number, number][] = [
          [hw - r, -hd + r, -Math.PI / 2, 0],
          [hw - r, hd - r, 0, Math.PI / 2],
          [-hw + r, hd - r, Math.PI / 2, Math.PI],
          [-hw + r, -hd + r, Math.PI, (3 * Math.PI) / 2],
        ];
        const dense: [number, number][] = [];
        for (let ci = 0; ci < 4; ci++) {
          const [ccx, ccy, a0, a1] = corners[ci]!;
          for (let s = 0; s <= 6; s++) {
            const a = a0 + ((a1 - a0) * s) / 6;
            dense.push([ccx + r * Math.cos(a), ccy + r * Math.sin(a)]);
          }
          // Subdivide straight edges so any cantilevered organic lobe curves smoothly
          const [ncx, ncy, na0] = corners[(ci + 1) % 4]!;
          const pA = dense[dense.length - 1]!;
          const pB: [number, number] = [ncx + r * Math.cos(na0), ncy + r * Math.sin(na0)];
          for (let s = 1; s < 5; s++) {
            const t = s / 5;
            dense.push([pA[0] + (pB[0] - pA[0]) * t, pA[1] + (pB[1] - pA[1]) * t]);
          }
        }
        if (withLobe && hasOculus && mod.organicLobe !== false) {
          const sigma = Math.max(550, ocR * 1.45);
          const amp = Math.min(340, ocR * 0.42);
          return cleanPolygonCCW(
            dense.map(([px, py]): [number, number] => {
              const dist = Math.hypot(px - ocX, py - ocY);
              const wLobe = Math.exp(-(dist * dist) / (2 * sigma * sigma));
              const dirLen = Math.hypot(px, py) || 1;
              return [px + (px / dirLen) * amp * wLobe, py + (py / dirLen) * amp * wLobe];
            }),
          );
        }
        return cleanPolygonCCW(dense);
      };

      // 1. Optional integrated organic raised floor plinth
      if (plinthH > 0 && deckTopZ === 0) {
        const plinthOuter = buildOrganicOutline(pw, pd, cornerR, true);
        if (mod.plinthLed) {
          const deckT = Math.min(38, Math.max(24, Math.round(plinthH * 0.4)));
          const coreH = plinthH - deckT;
          const inset = 54;
          const corePoly = buildOrganicOutline(pw - inset * 2, pd - inset * 2, Math.max(120, cornerR - inset), true);
          const vCore = nextVar('pavilion_plinth_core');
          lines.push(`# @part ${vCore} | role=plinth | grain=N | edge=ALL | material=BOOTH_PLINTH_RECESS`);
          lines.push(
            `${vCore} = extrude2d(${fmtPoly(corePoly)}, 0, ${num(coreH)}) | mat("BOOTH_PLINTH_RECESS", color=(0.200, 0.210, 0.230)) | group("pavilion/plinth")`,
          );
          // Helper: exact extremal Y (minY on front edge) or X along polygon edges crossing [lo..hi]
          const polyMinYInX = (poly: [number, number][], xLo: number, xHi: number, fallback: number): number => {
            let best = fallback;
            for (let i = 0; i < poly.length; i++) {
              const [x1, y1] = poly[i]!;
              const [x2, y2] = poly[(i + 1) % poly.length]!;
              if (Math.max(x1, x2) < xLo || Math.min(x1, x2) > xHi) continue;
              if (y1 > 0 && y2 > 0) continue;
              for (const xq of [xLo, xHi, x1, x2]) {
                if (xq < Math.min(x1, x2) - 0.1 || xq > Math.max(x1, x2) + 0.1) continue;
                if (xq < xLo - 0.1 || xq > xHi + 0.1) continue;
                const t = Math.abs(x2 - x1) < 1e-4 ? 0 : clamp((xq - x1) / (x2 - x1), 0, 1);
                const yq = y1 + (y2 - y1) * t;
                if (yq < best) best = yq;
              }
            }
            return best;
          };
          const polyExtXInY = (poly: [number, number][], yLo: number, yHi: number, sign: -1 | 1, fallback: number): number => {
            let best = fallback;
            for (let i = 0; i < poly.length; i++) {
              const [x1, y1] = poly[i]!;
              const [x2, y2] = poly[(i + 1) % poly.length]!;
              if (Math.max(y1, y2) < yLo || Math.min(y1, y2) > yHi) continue;
              if (sign < 0 && x1 > 0 && x2 > 0) continue;
              if (sign > 0 && x1 < 0 && x2 < 0) continue;
              for (const yq of [yLo, yHi, y1, y2]) {
                if (yq < Math.min(y1, y2) - 0.1 || yq > Math.max(y1, y2) + 0.1) continue;
                if (yq < yLo - 0.1 || yq > yHi + 0.1) continue;
                const t = Math.abs(y2 - y1) < 1e-4 ? 0 : clamp((yq - y1) / (y2 - y1), 0, 1);
                const xq = x1 + (x2 - x1) * t;
                if (sign < 0 ? xq < best : xq > best) best = xq;
              }
            }
            return best;
          };

          // Compact modular recessed toe-kick LED bars (aspect <= 38:1, >= 8mm clear of core, flush under deck)
          const ledH = Math.min(28, Math.max(24, coreH - 10));
          const ledD = 24;
          const coreClear = 10;
          const frontSpan = Math.max(600, pw - cornerR * 2 - 160);
          const sideSpan = Math.max(600, pd - cornerR * 2 - 160);
          const splitSegments = (span: number) => {
            const count = Math.max(2, Math.ceil(span / 880));
            const segLen = (span - (count - 1) * 16) / count;
            return Array.from({ length: count }, (_, i) => ({
              center: -span / 2 + segLen / 2 + i * (segLen + 16),
              len: segLen,
            }));
          };
          for (const seg of splitSegments(frontSpan)) {
            const yEdge = polyMinYInX(corePoly, seg.center - seg.len / 2, seg.center + seg.len / 2, -(pd / 2 - inset));
            const vLed = nextVar('pavilion_plinth_led');
            lines.push(`# @part ${vLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vLed} = box(${num(seg.len)}, ${num(ledD)}, ${num(ledH)}) | move(${num(seg.center)}, ${num(yEdge - coreClear - ledD / 2)}, 0) | align(z, max, ${num(coreH)}) | ${ledMat} | group("pavilion/lighting")`,
            );
          }
          for (const sideSign of [-1, 1] as const) {
            for (const seg of splitSegments(sideSpan)) {
              const xEdge = polyExtXInY(corePoly, seg.center - seg.len / 2, seg.center + seg.len / 2, sideSign, sideSign * (pw / 2 - inset));
              const vLed = nextVar('pavilion_plinth_led');
              lines.push(`# @part ${vLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
              lines.push(
                `${vLed} = box(${num(ledD)}, ${num(seg.len)}, ${num(ledH)}) | move(${num(xEdge + sideSign * (coreClear + ledD / 2))}, ${num(seg.center)}, 0) | align(z, max, ${num(coreH)}) | ${ledMat} | group("pavilion/lighting")`,
              );
            }
          }
          const vDeck = nextVar('pavilion_plinth_deck');
          lines.push(`# @part ${vDeck} | role=plinth | grain=N | edge=ALL | material=BOOTH_PLATFORM_DECK`);
          lines.push(
            `${vDeck} = extrude2d(${fmtPoly(plinthOuter)}, ${num(coreH)}, ${num(plinthH)}) | mat("BOOTH_PLATFORM_DECK", color=${plinthCol}) | group("pavilion/plinth")`,
          );
        } else {
          const vDeck = nextVar('pavilion_plinth_deck');
          lines.push(`# @part ${vDeck} | role=plinth | grain=N | edge=ALL | material=BOOTH_PLATFORM_DECK`);
          lines.push(
            `${vDeck} = extrude2d(${fmtPoly(plinthOuter)}, 0, ${num(plinthH)}) | mat("BOOTH_PLATFORM_DECK", color=${plinthCol}) | group("pavilion/plinth")`,
          );
        }
      }

      // 2. Sculpted monolithic piers connecting plinth flush to roof soffit
      const layout = mod.pierLayout ?? 'left-portal-and-back';
      const insetX = pw / 2 - pierW / 2 - Math.min(260, cornerR * 0.45);
      const insetY = pd / 2 - pierW / 2 - Math.min(260, cornerR * 0.45);
      const pillPoly = (w: number, d: number): [number, number][] => {
        const hw = w / 2;
        const hd = d / 2;
        const r = Math.min(hw * 0.48, hd * 0.48, 120);
        const cs: [number, number, number, number][] = [
          [hw - r, -hd + r, -Math.PI / 2, 0],
          [hw - r, hd - r, 0, Math.PI / 2],
          [-hw + r, hd - r, Math.PI / 2, Math.PI],
          [-hw + r, -hd + r, Math.PI, (3 * Math.PI) / 2],
        ];
        const pts: [number, number][] = [];
        for (const [ccx, ccy, a0, a1] of cs) {
          for (let i = 0; i <= 5; i++) {
            const a = a0 + ((a1 - a0) * i) / 5;
            pts.push([ccx + r * Math.cos(a), ccy + r * Math.sin(a)]);
          }
        }
        return cleanPolygonCCW(pts);
      };

      const pierSpecs: { x: number; y: number; w: number; d: number }[] =
        layout === 'four-corners'
          ? [
              { x: -insetX, y: -insetY, w: pierW, d: pierW },
              { x: insetX, y: -insetY, w: pierW, d: pierW },
              { x: -insetX, y: insetY, w: pierW, d: pierW },
              { x: insetX, y: insetY, w: pierW, d: pierW },
            ]
          : layout === 'back-wall-and-flank'
            ? [
                { x: 0, y: insetY, w: Math.max(pierW, pw * 0.62), d: pierW },
                { x: -insetX, y: -insetY * 0.15, w: pierW, d: Math.max(pierW, pd * 0.45) },
              ]
            : layout === 'three-piers'
              ? [
                  { x: -insetX, y: -insetY, w: pierW, d: pierW * 1.4 },
                  { x: -insetX, y: insetY, w: pierW * 1.2, d: pierW },
                  { x: insetX, y: insetY, w: pierW * 1.2, d: pierW },
                ]
              : // 'left-portal-and-back': dramatic sculpted left portal pier + back piers, open front-right under oculus
                [
                  { x: -insetX, y: -insetY * 0.72, w: pierW, d: Math.min(720, pd * 0.18) },
                  { x: -insetX * 0.65, y: insetY, w: Math.min(900, pw * 0.2), d: pierW },
                  { x: insetX * 0.78, y: insetY, w: Math.min(900, pw * 0.2), d: pierW },
                ];

      for (const ps of pierSpecs) {
        // Guard: never place a pier inside the oculus footprint
        if (hasOculus && Math.hypot(ps.x - ocX, ps.y - ocY) < ocR + Math.max(ps.w, ps.d) * 0.55) {
          continue;
        }
        const vp = nextVar('pavilion_pier');
        lines.push(`# @part ${vp} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
        lines.push(
          `${vp} = extrude2d(${fmtPoly(pillPoly(ps.w, ps.d))}, ${num(baseZ)}, ${num(roofBotZ)}) | move(${num(ps.x)}, ${num(ps.y)}, 0) | mat("SOLID_SURFACE_IVORY", color=${shellCol}) | group("pavilion/structure")`,
        );
      }

      // 3. Organic cantilevered roof slab with optional off-center illuminated oculus
      const roofPoly = buildOrganicOutline(pw, pd, cornerR, true);
      const vRoof = nextVar('pavilion_roof');
      lines.push(`# @part ${vRoof} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
      if (hasOculus) {
        const ocCut = `_pav_oculus_cut_${partSeq++}`;
        lines.push(`${ocCut} = cyl(${num(ocR)}, ${num(roofT + 60)}) | move(${num(ocX)}, ${num(ocY)}, ${num(roofBotZ + roofT / 2)})`);
        lines.push(
          `${vRoof} = extrude2d(${fmtPoly(roofPoly)}, ${num(roofBotZ)}, ${num(ph)}) | cut(${ocCut}) | mat("SOLID_SURFACE_IVORY", color=${shellCol}) | group("pavilion/roof")`,
        );
        if (mod.oculusRingLed !== false) {
          const vRing = nextVar('pavilion_oculus_led');
          lines.push(`# @part ${vRing} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vRing} = pipe(${num(ocR)}, ${num(Math.max(80, ocR - 20))}, 24) | move(${num(ocX)}, ${num(ocY)}, 0) | align(z, min, ${num(roofBotZ + 18)}) | ${ledMat} | group("pavilion/lighting")`,
          );
        }
      } else {
        lines.push(
          `${vRoof} = extrude2d(${fmtPoly(roofPoly)}, ${num(roofBotZ)}, ${num(ph)}) | mat("SOLID_SURFACE_IVORY", color=${shellCol}) | group("pavilion/roof")`,
        );
      }

      if (mod.fasciaLedBand) {
        const bandW = Math.min(1150, pw * 0.25);
        const bandX = -pw * 0.24;
        const xLo = bandX - bandW / 2;
        const xHi = bandX + bandW / 2;
        let frontEdgeY = -pd / 2;
        for (let i = 0; i < roofPoly.length; i++) {
          const [x1, y1] = roofPoly[i]!;
          const [x2, y2] = roofPoly[(i + 1) % roofPoly.length]!;
          if (Math.max(x1, x2) < xLo || Math.min(x1, x2) > xHi) continue;
          if (y1 > 0 && y2 > 0) continue;
          for (const xq of [xLo, xHi, x1, x2]) {
            if (xq < Math.min(x1, x2) - 0.1 || xq > Math.max(x1, x2) + 0.1) continue;
            if (xq < xLo - 0.1 || xq > xHi + 0.1) continue;
            const t = Math.abs(x2 - x1) < 1e-4 ? 0 : clamp((xq - x1) / (x2 - x1), 0, 1);
            const yq = y1 + (y2 - y1) * t;
            if (yq < frontEdgeY) frontEdgeY = yq;
          }
        }
        const bandD = 26;
        const vFascia = nextVar('pavilion_fascia_led');
        lines.push(`# @part ${vFascia} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vFascia} = box(${num(bandW)}, ${num(bandD)}, ${num(Math.min(120, roofT * 0.42))}) | move(${num(bandX)}, ${num(frontEdgeY - bandD / 2)}, 0) | align(z, center, ${num(roofBotZ + roofT / 2)}) | ${ledMat} | group("pavilion/lighting")`,
        );
      }
    } else if (mod.kind === 'arch-portal') {
      // Freestanding or flanking rounded-top architectural portal arch with continuous
      // flush glowing warm perimeter LED strip on its front face.
      const aw = clamp(mod.widthMm ?? 1500, 800, 3600);
      const ad = clamp(mod.depthMm ?? 240, 140, 600);
      const ah = clamp(mod.heightMm ?? Math.min(2750, H - deckTopZ), 1900, Math.max(1900, H - deckTopZ));
      const ft = clamp(mod.frameThicknessMm ?? 150, 80, Math.min(260, aw * 0.25));
      const cx = mod.xMm ?? 0;
      const cy = mod.yMm ?? 0;
      const rotDeg = mod.rotationDeg ?? 0;
      const aCol = rgb(mod.colorRgb, [0.91, 0.87, 0.80]);
      const ledMat = `mat("LED_WARM_2700K", color=${ledCol}, emissive=(1,0.74,0.38), emissive_strength=3)`;

      const buildArchPoly = (halfW: number, totalH: number, baseY: number): [number, number][] => {
        const r = Math.min(halfW, totalH * 0.48);
        const spring = baseY + totalH - r;
        const pts: [number, number][] = [
          [-halfW, baseY],
          [halfW, baseY],
          [halfW, spring],
        ];
        const segs = 16;
        for (let s = 1; s < segs; s++) {
          const ang = (Math.PI * s) / segs;
          pts.push([halfW * Math.cos(ang), spring + r * Math.sin(ang)]);
        }
        pts.push([-halfW, spring]);
        return cleanPolygonCCW(pts);
      };

      const outerArch = buildArchPoly(aw / 2, ah, deckTopZ);
      const innerArch = buildArchPoly(Math.max(160, aw / 2 - ft), Math.max(1200, ah - ft), deckTopZ - 20);
      const vCut = `_arch_cut_${partSeq++}`;
      lines.push(
        `${vCut} = extrude2d(${fmtPoly(innerArch)}, ${num(-ad / 2 - 20)}, ${num(ad / 2 + 20)}) | rot(90, 0, 0)`,
      );
      const vArch = nextVar('arch_portal');
      lines.push(`# @part ${vArch} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
      lines.push(
        `${vArch} = extrude2d(${fmtPoly(outerArch)}, ${num(-ad / 2)}, ${num(ad / 2)}) | rot(90, 0, 0) | cut(${vCut}) | rot(0, 0, ${num(rotDeg)}) | move(${num(cx)}, ${num(cy)}, 0) | mat("SOLID_SURFACE_IVORY", color=${aCol}) | group("unit/portal")`,
      );

      if (mod.ledPerimeter !== false) {
        const ledOutHalf = aw / 2 - ft * 0.5 + 11;
        const ledInHalf = Math.max(120, aw / 2 - ft * 0.5 - 11);
        const ledOutArch = buildArchPoly(ledOutHalf, ah - ft * 0.5 + 11, deckTopZ);
        const ledInArch = buildArchPoly(ledInHalf, Math.max(1100, ah - ft * 0.5 - 11), deckTopZ - 20);
        const vLedCut = `_arch_led_cut_${partSeq++}`;
        lines.push(
          `${vLedCut} = extrude2d(${fmtPoly(ledInArch)}, ${num(ad / 2 - 4)}, ${num(ad / 2 + 18)}) | rot(90, 0, 0)`,
        );
        const vLed = nextVar('arch_portal_led');
        lines.push(`# @part ${vLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vLed} = extrude2d(${fmtPoly(ledOutArch)}, ${num(ad / 2)}, ${num(ad / 2 + 12)}) | rot(90, 0, 0) | cut(${vLedCut}) | rot(0, 0, ${num(rotDeg)}) | move(${num(cx)}, ${num(cy)}, 0) | ${ledMat} | group("unit/lighting")`,
        );
      }
    } else if (mod.kind === 'slat-screen') {
      // Architectural vertical timber/metal louver privacy screen (round poles or rectangular fins)
      const sw = clamp(mod.widthMm ?? 1800, 450, 5000);
      const sh = clamp(mod.heightMm ?? Math.min(2650, H - deckTopZ), 1200, Math.max(1200, H - deckTopZ));
      const slatW = clamp(mod.slatWidthMm ?? 72, 24, 150);
      const slatD = clamp(mod.slatDepthMm ?? 72, 24, 150);
      const maxCount = Math.max(3, Math.floor(sw / (slatW + 24)));
      const count = clamp(Math.round(mod.slatCount ?? 9), 3, Math.min(28, maxCount));
      const cx = mod.xMm ?? 0;
      const cy = mod.yMm ?? 0;
      const rotDeg = mod.rotationDeg ?? 0;
      const rotRad = (rotDeg * Math.PI) / 180;
      const cosR = Math.cos(rotRad);
      const sinR = Math.sin(rotRad);
      const sCol = rgb(mod.colorRgb, [0.34, 0.21, 0.13]);
      const rails = mod.includeRails !== false;
      const railH = rails ? 28 : 0;
      const slatH = Math.max(400, sh - 2 * railH);

      if (rails) {
        const vBot = nextVar('slat_rail_bot');
        lines.push(`# @part ${vBot} | role=carcass | grain=L | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
        lines.push(
          `${vBot} = box(${num(sw)}, ${num(slatD)}, ${num(railH)}) | rot(0, 0, ${num(rotDeg)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(deckTopZ)}) | mat("MDF_WALNUT_VEN_18MM", color=${sCol}) | group("unit/screen")`,
        );
        const vTop = nextVar('slat_rail_top');
        lines.push(`# @part ${vTop} | role=carcass | grain=L | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
        lines.push(
          `${vTop} = box(${num(sw)}, ${num(slatD)}, ${num(railH)}) | rot(0, 0, ${num(rotDeg)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(deckTopZ + sh - railH)}) | mat("MDF_WALNUT_VEN_18MM", color=${sCol}) | group("unit/screen")`,
        );
      }

      const proto = `_slat_pole_${partSeq++}`;
      const shapeGeom =
        mod.slatShape === 'rect'
          ? `box(${num(slatW)}, ${num(slatD)}, ${num(slatH)})`
          : `cyl(${num(slatW / 2)}, ${num(slatH)})`;
      lines.push(`# @part vertical_slat | role=battens | grain=L | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
      lines.push(
        `${proto} = ${shapeGeom} | align(z, min, ${num(deckTopZ + railH)}) | mat("MDF_WALNUT_VEN_18MM", color=${sCol})`,
      );
      const span = sw - slatW;
      const ptsAt = Array.from({ length: count }, (_, i) => {
        const lx = count === 1 ? 0 : -span / 2 + (span * i) / (count - 1);
        return `(${num(cx + lx * cosR)}, ${num(cy + lx * sinR)}, 0)`;
      }).join(', ');
      const rots = Array.from({ length: count }, () => `(0, 0, ${num(rotDeg)})`).join(', ');
      lines.push(`inst(${proto}, at=[${ptsAt}], rot=[${rots}], group="unit/screen", name="vertical_slat")`);
    } else if (mod.kind === 'stepped-plinth') {
      // Multi-tiered circular or rounded-rect backlit display plinth / feature planter
      const diam = clamp(mod.outerDiameterMm ?? 1650, 700, 3400);
      const tiers = clamp(Math.round(mod.tiers ?? 2), 1, 3);
      const totalH = clamp(mod.totalHeightMm ?? 420, 140, 950);
      const cx = mod.xMm ?? 0;
      const cy = mod.yMm ?? 0;
      const tierCol = rgb(mod.tierColorRgb, [0.36, 0.22, 0.13]);
      const topCol = rgb(mod.topColorRgb, [0.22, 0.21, 0.20]);
      const ledMat = `mat("LED_WARM_2700K", color=${ledCol}, emissive=(1,0.74,0.38), emissive_strength=3)`;
      const tierH = Math.round(totalH / tiers);
      const stepInset = Math.min(200, Math.round((diam * 0.22) / Math.max(1, tiers)));

      let curZ = deckTopZ;
      let curR = diam / 2;
      for (let t = 0; t < tiers; t++) {
        const hThis = t === tiers - 1 ? Math.max(80, deckTopZ + totalH - curZ) : tierH;
        const isBottom = t === 0;
        if (mod.ledRings !== false && isBottom && hThis >= 100) {
          const kickH = 24;
          const vKick = nextVar('plinth_base_kick');
          lines.push(`# @part ${vKick} | role=plinth | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
          lines.push(
            `${vKick} = cyl(${num(curR - 32)}, ${num(kickH)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(curZ)}) | mat("STEEL_BLK_RAL9005", color=(0.140, 0.140, 0.150)) | group("unit/plinth")`,
          );
          const vLed = nextVar('plinth_base_led');
          lines.push(`# @part ${vLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vLed} = pipe(${num(curR - 14)}, ${num(curR - 32)}, 18) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(curZ + kickH - 18)}) | ${ledMat} | group("unit/lighting")`,
          );
          const vTier = nextVar('stepped_tier');
          lines.push(`# @part ${vTier} | role=plinth | grain=N | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
          lines.push(
            `${vTier} = cyl(${num(curR)}, ${num(hThis - kickH)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(curZ + kickH)}) | mat("MDF_WALNUT_VEN_18MM", color=${tierCol}) | group("unit/plinth")`,
          );
        } else {
          if (mod.ledRings !== false && t > 0) {
            const vStepLed = nextVar('plinth_step_led');
            lines.push(`# @part ${vStepLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
            lines.push(
              `${vStepLed} = pipe(${num(curR + 20)}, ${num(curR)}, 16) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(curZ)}) | ${ledMat} | group("unit/lighting")`,
            );
          }
          const vTier = nextVar('stepped_tier');
          const matName = t === tiers - 1 ? 'SOLID_SURFACE_DARK' : 'MDF_WALNUT_VEN_18MM';
          const colUse = t === tiers - 1 ? topCol : tierCol;
          lines.push(`# @part ${vTier} | role=plinth | grain=N | edge=ALL | material=${matName}`);
          lines.push(
            `${vTier} = cyl(${num(curR)}, ${num(hThis)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(curZ)}) | mat("${matName}", color=${colUse}) | group("unit/plinth")`,
          );
        }
        curZ += hThis;
        curR = Math.max(220, curR - stepInset);
      }

      if (mod.featureTop === 'planter-tree') {
        const featH = clamp(mod.featureHeightMm ?? Math.max(1600, H - curZ - 100), 1200, Math.max(1200, H - curZ + 350));
        const trunkH = Math.round(featH * 0.46);
        const crownH = Math.max(500, featH - trunkH);
        const trunkPts: [number, number][] = [
          [Math.min(200, curR * 0.48), curZ],
          [Math.min(130, curR * 0.3), curZ + trunkH * 0.25],
          [Math.min(105, curR * 0.24), curZ + trunkH * 0.65],
          [Math.min(145, curR * 0.34), curZ + trunkH],
        ];
        const vTrunk = nextVar('feature_tree_trunk');
        lines.push(`# @part ${vTrunk} | role=decor | grain=N | edge=NONE | material=MDF_WALNUT_VEN_18MM`);
        lines.push(
          `${vTrunk} = revolve(${fmtPoly(trunkPts)}, segs=18) | move(${num(cx)}, ${num(cy)}, 0) | mat("MDF_WALNUT_VEN_18MM", color=(0.360, 0.270, 0.180)) | group("unit/feature")`,
        );
        const cr = Math.min(620, Math.max(360, curR * 1.15));
        const crownZ0 = curZ + trunkH;
        const crownPts: [number, number][] = [
          [Math.min(135, curR * 0.32), crownZ0],
          [cr * 0.78, crownZ0 + crownH * 0.18],
          [cr * 0.92, crownZ0 + crownH * 0.38],
          [cr * 0.56, crownZ0 + crownH * 0.55],
          [cr * 0.88, crownZ0 + crownH * 0.76],
          [cr * 0.52, crownZ0 + crownH * 0.92],
          [90, crownZ0 + crownH],
        ];
        const vCrown = nextVar('feature_tree_crown');
        lines.push(`# @part ${vCrown} | role=decor | grain=N | edge=NONE | material=DECOR_FOLIAGE`);
        lines.push(
          `${vCrown} = revolve(${fmtPoly(crownPts)}, segs=22) | move(${num(cx)}, ${num(cy)}, 0) | mat("DECOR_FOLIAGE", color=(0.330, 0.370, 0.250)) | group("unit/feature")`,
        );
      } else if (mod.featureTop === 'pedestal') {
        const pedH = clamp(mod.featureHeightMm ?? 850, 400, 1400);
        const vPed = nextVar('plinth_pedestal');
        lines.push(`# @part ${vPed} | role=decor | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
        lines.push(
          `${vPed} = cyl(${num(Math.max(180, curR * 0.65))}, ${num(pedH)}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(curZ)}) | mat("SOLID_SURFACE_IVORY", color=(0.930, 0.910, 0.880)) | group("unit/feature")`,
        );
      }
    } else if (mod.kind === 'backdrop-tower') {
      const tw = clamp(mod.widthMm, 600, 4800);
      const td = clamp(mod.depthMm, 120, 600);
      const th = clamp(mod.heightMm, 1400, H - deckTopZ);
      const tx = mod.xMm ?? 0;
      const ty = mod.yMm ?? 0;
      const bCol = rgb(mod.colorRgb, [0.92, 0.90, 0.87]);
      const vt = nextVar('backdrop_wall');
      lines.push(`# @part ${vt} | role=carcass | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vt} = box(${num(tw)}, ${num(td)}, ${num(th)}) | move(${num(tx)}, ${num(ty)}, 0) | align(z, min, ${num(deckTopZ)}) | mat("MDF_LACQ_MATTE_18MM", color=${bCol}) | group("unit/backdrop")`,
      );
      if (mod.lightboxPanel) {
        const vlb = nextVar('lightbox_glow');
        lines.push(`# @part ${vlb} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vlb} = box(${num(tw * 0.72)}, 18, ${num(th * 0.45)}) | move(${num(tx)}, ${num(ty - td / 2 - 9)}, 0) | align(z, min, ${num(deckTopZ + th * 0.35)}) | mat("LED_WARM_2700K", color=(0.980, 0.980, 1.000)) | group("unit/lighting")`,
        );
      }
    } else if (mod.kind === 'arch-pavilion') {
      const pw = clamp(mod.widthMm ?? W, 2000, 7000);
      const pd = clamp(mod.depthMm ?? D, 1600, 6000);
      const ph = clamp(mod.heightMm ?? H, 2200, 4200);
      const ribs = clamp(Math.round(mod.ribCount ?? 7), 4, 12);
      const rCol = rgb(mod.ribColorRgb, [0.88, 0.84, 0.78]);
      const legT = 180;
      const halfW = pw / 2;
      const ribPts = cleanPolygonCCW([
        [-halfW, deckTopZ],
        [-halfW + legT, deckTopZ],
        [-halfW + legT, ph * 0.72],
        [-halfW * 0.65, ph - legT],
        [halfW * 0.65, ph - legT],
        [halfW - legT, ph * 0.72],
        [halfW - legT, deckTopZ],
        [halfW, deckTopZ],
        [halfW, ph * 0.78],
        [halfW * 0.72, ph],
        [-halfW * 0.72, ph],
        [-halfW, ph * 0.78],
      ]);
      if (ribPts.length >= 6) {
        const proto = `_pav_rib_${partSeq++}`;
        const pitchY = pd / Math.max(1, ribs - 1);
        lines.push(`# @part pavilion_arch_rib | role=sheet | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
        lines.push(
          `${proto} = extrude2d(${fmtPoly(ribPts)}, -22, 22) | rot(90, 0, 0) | mat("MDF_OAK_VEN_18MM", color=${rCol})`,
        );
        lines.push(
          `inst(${proto}, at=[(0, ${num(-pd / 2)} + i * ${num(pitchY)}, 0) for i in range(${ribs})], group="unit/pavilion", name="pavilion_arch_rib")`,
        );
      }
    }
  }

  return lines.join('\n') + '\n';
}

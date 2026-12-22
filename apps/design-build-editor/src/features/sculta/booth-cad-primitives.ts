// apps/design-build-editor/src/features/sculta/booth-cad-primitives.ts
// Universal, shape-agnostic deterministic CAD primitive compiler for Sculta v0.4.6.
//
// Policy — Dynamic Broad Determinism:
//   Rather than hardcoding booth-specific templates, Vision AI composes ANY
//   exhibition booth, pavilion, retail kiosk, or architectural stand from 9
//   fundamental geometric & architectural primitives. Each primitive compiles
//   deterministically into strictly disjoint, 0-clash, watertight B-Rep Sculta
//   scripts (GLB + STEP AP214 + SVG) using one unified floor coordinate system:
//     +X = right (mm)
//     +Y = forward toward visitor aisle (mm)  -> mapped to Sculta -Y internally
//     +Z = vertical height above floor (mm)

import { z } from 'zod';
import { cleanPolygonCCW } from './spec-to-sculta';

const Rgb01Schema = z.tuple([
  z.number().min(0).max(1),
  z.number().min(0).max(1),
  z.number().min(0).max(1),
]);

const Pt2MmSchema = z.tuple([z.number().finite(), z.number().finite()]);

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : lo));
const num = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 10) / 10) : '0');

function rgb(c: [number, number, number] | undefined, fallback: [number, number, number]): string {
  const arr = Array.isArray(c) && c.length >= 3 ? c : fallback;
  const r = clamp(Number(arr[0]), 0.03, 1.0).toFixed(3);
  const g = clamp(Number(arr[1]), 0.03, 1.0).toFixed(3);
  const b = clamp(Number(arr[2]), 0.03, 1.0).toFixed(3);
  return `(${r}, ${g}, ${b})`;
}

function fmtPoly(pts: [number, number][]): string {
  return `[${pts.map(([x, y]) => `(${num(x)}, ${num(y)})`).join(', ')}]`;
}

const LED_COL = '(1.000, 0.900, 0.660)';
const LED_MAT = `mat("LED_WARM_2700K", color=${LED_COL}, emissive=(1,0.74,0.38), emissive_strength=3)`;

// ------------------------------------------------------------------ Zod Schemas for the 9 Universal Primitives

/** 1. Suspended or mounted circular / arc signage ring, drum header, or halo band. */
export const HangingRingPrimitiveSchema = z.object({
  kind: z.literal('hanging-ring'),
  outerRadiusMm: z.number().finite().min(350).max(4500).default(1600),
  thicknessMm: z.number().finite().min(28).max(450).default(70),
  heightMm: z.number().finite().min(120).max(1800).default(700),
  /** Full 360 deg ring (default) or partial curved arc span in degrees (30..360). */
  arcDeg: z.number().finite().min(30).max(360).default(360),
  colorRgb: Rgb01Schema.optional(),
  innerColorRgb: Rgb01Schema.optional(),
  ledTop: z.boolean().optional(),
  ledBottom: z.boolean().optional(),
});

/** 2. Arbitrary 2D floor mat, raised plinth, flat/organic cantilevered roof slab, or podium tier. */
export const ExtrudedSlabCutoutSchema = z.object({
  shape: z.enum(['circle', 'rect']).default('circle'),
  /** Offset from slab center in booth-local mm (+X right, +Y forward). */
  offsetXmm: z.number().finite().default(0),
  offsetYmm: z.number().finite().default(0),
  radiusMm: z.number().finite().min(120).max(2400).optional(),
  widthMm: z.number().finite().min(240).max(4800).optional(),
  depthMm: z.number().finite().min(240).max(4800).optional(),
  rimLed: z.boolean().optional(),
});

export const ExtrudedSlabPrimitiveSchema = z.object({
  kind: z.literal('extruded-slab'),
  shape: z.enum(['rect', 'rounded-rect', 'circle', 'polygon']).default('rounded-rect'),
  widthMm: z.number().finite().min(400).max(16000).default(5000),
  depthMm: z.number().finite().min(400).max(14000).default(4000),
  thicknessMm: z.number().finite().min(14).max(600).default(120),
  cornerRadiusMm: z.number().finite().min(0).max(2400).optional(),
  /** Optional custom 2D contour in local mm centered on (0,0) when shape="polygon" (+X right, +Y forward). */
  contourMm: z.array(Pt2MmSchema).min(3).max(48).optional(),
  cutouts: z.array(ExtrudedSlabCutoutSchema).max(4).optional(),
  perimeterLed: z.enum(['none', 'bottom', 'top']).optional(),
  colorRgb: Rgb01Schema.optional(),
  material: z.string().max(40).optional(),
});

/** 3. Straight wall, curved cylindrical arc wall, cylindrical core, or arch-cutout portal wall. */
export const PartitionOpeningSchema = z.object({
  shape: z.enum(['rect', 'arch', 'circle']).default('rect'),
  offsetXmm: z.number().finite().default(0),
  zBottomMm: z.number().finite().min(0).max(3800).default(0),
  widthMm: z.number().finite().min(220).max(4200).default(1100),
  heightMm: z.number().finite().min(220).max(3600).default(2200),
  ledPerimeter: z.boolean().optional(),
});

export const PartitionPanelPrimitiveSchema = z.object({
  kind: z.literal('partition-panel'),
  form: z.enum(['straight', 'curved-arc', 'cylinder-core', 'arch-frame']).default('straight'),
  widthMm: z.number().finite().min(300).max(9000).default(2400),
  thicknessMm: z.number().finite().min(24).max(500).default(120),
  heightMm: z.number().finite().min(600).max(5500).default(2600),
  /** For curved-arc or cylinder-core: radius in mm (outer radius). */
  radiusMm: z.number().finite().min(300).max(5000).optional(),
  /** For curved-arc: angular span in degrees (25..340). */
  arcDeg: z.number().finite().min(25).max(340).optional(),
  /** For arch-frame: arch rim thickness in mm. */
  frameThicknessMm: z.number().finite().min(70).max(320).optional(),
  openings: z.array(PartitionOpeningSchema).max(4).optional(),
  headerFascia: z
    .object({
      heightMm: z.number().finite().min(120).max(900).default(320),
      colorRgb: Rgb01Schema.optional(),
      ledStrip: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  framePosts: z.boolean().optional(),
  postColorRgb: Rgb01Schema.optional(),
  ledPerimeter: z.boolean().optional(),
  colorRgb: Rgb01Schema.optional(),
  accentColorRgb: Rgb01Schema.optional(),
});

/** 4. Structural column/post grid and optional straight or curved overhead fascia/truss beams. */
export const PostAndBeamPrimitiveSchema = z.object({
  kind: z.literal('post-and-beam'),
  posts: z
    .array(
      z.object({
        /** Offset from module center in local mm (+X right, +Y forward). */
        xMm: z.number().finite(),
        yMm: z.number().finite(),
        shape: z.enum(['round', 'rect', 'rounded-rect']).default('rect'),
        widthMm: z.number().finite().min(36).max(800).default(90),
        depthMm: z.number().finite().min(36).max(800).default(90),
        heightMm: z.number().finite().min(800).max(5800).default(2800),
      }),
    )
    .min(1)
    .max(16),
  beams: z
    .array(
      z.object({
        fromMm: Pt2MmSchema,
        toMm: Pt2MmSchema,
        zBottomMm: z.number().finite().min(1600).max(5400).default(2500),
        widthMm: z.number().finite().min(36).max(450).default(90),
        heightMm: z.number().finite().min(80).max(800).default(320),
        /** Optional forward/outward bow bulge in mm for curved header beams. */
        curvedBulgeMm: z.number().finite().min(-1500).max(1500).optional(),
      }),
    )
    .max(16)
    .default([]),
  postColorRgb: Rgb01Schema.optional(),
  beamColorRgb: Rgb01Schema.optional(),
  ledUnderside: z.boolean().optional(),
});

/** 5. Open product shelving / merchandising rack (straight or curved) with optional back panel & header. */
export const ShelfRackPrimitiveSchema = z.object({
  kind: z.literal('shelf-rack'),
  widthMm: z.number().finite().min(600).max(6000).default(2200),
  depthMm: z.number().finite().min(260).max(1200).default(480),
  heightMm: z.number().finite().min(1000).max(3800).default(2400),
  shelfCount: z.number().int().min(1).max(7).default(4),
  /** Optional plan curve bulge (mm) for curved merchandising bays. */
  curveBulgeMm: z.number().finite().min(0).max(900).optional(),
  hasBackPanel: z.boolean().default(false),
  headerHeightMm: z.number().finite().min(0).max(700).optional(),
  frameColorRgb: Rgb01Schema.optional(),
  shelfColorRgb: Rgb01Schema.optional(),
  backColorRgb: Rgb01Schema.optional(),
  headerColorRgb: Rgb01Schema.optional(),
  ledUnderShelves: z.boolean().optional(),
});

/** 6. Reception counter, demo station, bar, or showcase kiosk. */
export const CounterKioskPrimitiveSchema = z.object({
  kind: z.literal('counter-kiosk'),
  style: z.enum(['rect', 'curved-arc', 'pill', 'fluted', 'sculpted', 'l-shape']).default('rect'),
  widthMm: z.number().finite().min(650).max(4800).default(1700),
  depthMm: z.number().finite().min(420).max(1400).default(680),
  heightMm: z.number().finite().min(720).max(1250).default(1020),
  /** Optional contrasting horizontal brand stripe across front face. */
  accentBandColorRgb: Rgb01Schema.nullable().optional(),
  bodyColorRgb: Rgb01Schema.optional(),
  topColorRgb: Rgb01Schema.optional(),
  ledToeKick: z.boolean().optional(),
  glassShowcase: z.boolean().optional(),
});

/** 7. Parametric linear array (vertical slat screen, overhead ceiling baffles, or sweeping curved rib canopy). */
export const LinearArrayPrimitiveSchema = z.object({
  kind: z.literal('linear-array'),
  mode: z.enum(['vertical-screen', 'overhead-baffles', 'sweeping-canopy']).default('vertical-screen'),
  spanMm: z.number().finite().min(500).max(8500).default(2200),
  depthMm: z.number().finite().min(40).max(4200).default(90),
  heightMm: z.number().finite().min(200).max(4500).default(2600),
  count: z.number().int().min(3).max(28).default(10),
  memberWidthMm: z.number().finite().min(24).max(160).default(64),
  memberDepthMm: z.number().finite().min(24).max(220).default(64),
  memberShape: z.enum(['rect', 'round']).default('rect'),
  waveAmplitudeMm: z.number().finite().min(0).max(900).optional(),
  includeRails: z.boolean().default(true),
  ledStrips: z.boolean().optional(),
  colorRgb: Rgb01Schema.optional(),
});

/** 8. Revolved or tiered cylindrical pedestal, column, planter, or sculptural centerpiece. */
export const SculptedMonolithPrimitiveSchema = z.object({
  kind: z.literal('sculpted-monolith'),
  mode: z.enum(['stepped-tiers', 'revolved-profile']).default('stepped-tiers'),
  outerDiameterMm: z.number().finite().min(300).max(3600).default(1400),
  heightMm: z.number().finite().min(120).max(4500).default(450),
  tiers: z.number().int().min(1).max(4).optional(),
  /** For mode="revolved-profile": [radiusMm, heightFrac(0..1)][] points from bottom to top. */
  profileRV: z
    .array(z.tuple([z.number().finite().min(40).max(1800), z.number().finite().min(0).max(1)]))
    .min(2)
    .max(12)
    .optional(),
  ledRings: z.boolean().optional(),
  colorRgb: Rgb01Schema.optional(),
  topColorRgb: Rgb01Schema.optional(),
});

/** 9. Standalone lighting element, backlit sign panel, or suspended halo ring. */
export const LightFeaturePrimitiveSchema = z.object({
  kind: z.literal('light-feature'),
  form: z.enum(['ring', 'linear-bar', 'lightbox-panel', 'halo-disc']).default('lightbox-panel'),
  widthMm: z.number().finite().min(120).max(4800).default(1400),
  heightMm: z.number().finite().min(30).max(2400).default(600),
  depthMm: z.number().finite().min(20).max(260).default(50),
  radiusMm: z.number().finite().min(140).max(2400).optional(),
  colorRgb: Rgb01Schema.optional(),
  frameColorRgb: Rgb01Schema.optional(),
});

export const UniversalCadPrimitiveSchema = z.discriminatedUnion('kind', [
  HangingRingPrimitiveSchema,
  ExtrudedSlabPrimitiveSchema,
  PartitionPanelPrimitiveSchema,
  PostAndBeamPrimitiveSchema,
  ShelfRackPrimitiveSchema,
  CounterKioskPrimitiveSchema,
  LinearArrayPrimitiveSchema,
  SculptedMonolithPrimitiveSchema,
  LightFeaturePrimitiveSchema,
]);

export type UniversalCadPrimitive = z.infer<typeof UniversalCadPrimitiveSchema>;

// ------------------------------------------------------------------ Geometry Helpers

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

function circlePoly(r: number, segs = 36): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return cleanPolygonCCW(pts);
}

/** Builds a clean annular arc sector polygon centered at (0,0), opening toward front (-Y in Sculta). */
function arcBandPoly(
  rOut: number,
  rIn: number,
  arcDeg: number,
  segs = 28,
): [number, number][] {
  const halfRad = (clamp(arcDeg, 20, 355) * Math.PI) / 360;
  // Center the arc facing forward (-PI/2 = Sculta -Y = front visitor aisle)
  const aStart = -Math.PI / 2 - halfRad;
  const aEnd = -Math.PI / 2 + halfRad;
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  for (let i = 0; i <= segs; i++) {
    const a = aStart + ((aEnd - aStart) * i) / segs;
    outer.push([rOut * Math.cos(a), rOut * Math.sin(a)]);
  }
  for (let i = segs; i >= 0; i--) {
    const a = aStart + ((aEnd - aStart) * i) / segs;
    inner.push([rIn * Math.cos(a), rIn * Math.sin(a)]);
  }
  return cleanPolygonCCW([...outer, ...inner]);
}

function smoothClosedContour(raw: [number, number][], passes = 1): [number, number][] {
  let cur = cleanPolygonCCW(raw);
  if (cur.length < 3) return cur;
  for (let p = 0; p < passes; p++) {
    const next: [number, number][] = [];
    const n = cur.length;
    for (let i = 0; i < n; i++) {
      const a = cur[i]!;
      const b = cur[(i + 1) % n]!;
      next.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
      next.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    cur = cleanPolygonCCW(next);
  }
  return cur;
}

function archProfileXZ(halfW: number, totalH: number, baseZ: number, segs = 16): [number, number][] {
  const r = Math.min(halfW, totalH * 0.48);
  const springZ = baseZ + totalH - r;
  const pts: [number, number][] = [
    [-halfW, baseZ],
    [halfW, baseZ],
    [halfW, springZ],
  ];
  for (let s = 1; s < segs; s++) {
    const ang = (Math.PI * s) / segs;
    pts.push([halfW * Math.cos(ang), springZ + r * Math.sin(ang)]);
  }
  pts.push([-halfW, springZ]);
  return cleanPolygonCCW(pts);
}

/**
 * Compiles ONE universal CAD primitive into a standalone, 0-clash Sculta v0.4.6
 * script whose local origin is `(0, 0, 0)` at its own bottom-center (vertical
 * placement `zBottomMm` is handled by Pascal's node `position[1]`, so hanging
 * rings, floor slabs, and elevated counters sit cleanly at exact elevation!).
 */
export function compileUniversalCadPrimitiveToSculta(
  prim: UniversalCadPrimitive,
  label = 'CAD Module',
): string {
  const lines: string[] = [
    `# @assembly type=installation | division=06-Architectural-Joinery | name=${label.replace(/[\r\n|]+/g, ' ')}`,
    `units("mm")`,
  ];
  let seq = 1;
  const nextVar = (prefix: string) => `${prefix}_${seq++}`;

  if (prim.kind === 'hanging-ring') {
    const rOut = clamp(prim.outerRadiusMm, 350, 4500);
    const thick = clamp(prim.thicknessMm, 28, Math.min(450, rOut * 0.45));
    const rIn = Math.max(120, rOut - thick);
    const h = clamp(prim.heightMm, 120, 1800);
    const arcDeg = clamp(prim.arcDeg ?? 360, 30, 360);
    const outerCol = rgb(prim.colorRgb, [0.14, 0.15, 0.17]);

    if (arcDeg >= 355) {
      if (prim.innerColorRgb) {
        // Two-tone flush concentric rings (outer branding face + inner contrasting liner)
        const midR = (rOut + rIn) / 2;
        const vOut = nextVar('ring_outer');
        const vIn = nextVar('ring_inner');
        lines.push(`# @part ${vOut} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
        lines.push(
          `${vOut} = pipe(${num(rOut)}, ${num(midR)}, ${num(h)}) | align(z, min, 0) | mat("MDF_LACQ_MATTE_18MM", color=${outerCol}) | group("booth/signage")`,
        );
        lines.push(`# @part ${vIn} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
        lines.push(
          `${vIn} = pipe(${num(midR)}, ${num(rIn)}, ${num(h)}) | align(z, min, 0) | mat("MDF_LACQ_MATTE_18MM", color=${rgb(prim.innerColorRgb, [0.92, 0.91, 0.89])}) | group("booth/signage")`,
        );
      } else {
        const vRing = nextVar('hanging_ring');
        lines.push(`# @part ${vRing} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
        lines.push(
          `${vRing} = pipe(${num(rOut)}, ${num(rIn)}, ${num(h)}) | align(z, min, 0) | mat("MDF_LACQ_MATTE_18MM", color=${outerCol}) | group("booth/signage")`,
        );
      }
      if (prim.ledBottom) {
        const vl = nextVar('ring_led_bot');
        lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vl} = pipe(${num(rOut - 6)}, ${num(rIn + 6)}, 22) | align(z, max, 0) | ${LED_MAT} | group("booth/lighting")`,
        );
      }
      if (prim.ledTop) {
        const vl = nextVar('ring_led_top');
        lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vl} = pipe(${num(rOut - 6)}, ${num(rIn + 6)}, 22) | align(z, min, ${num(h)}) | ${LED_MAT} | group("booth/lighting")`,
        );
      }
    } else {
      const poly = arcBandPoly(rOut, rIn, arcDeg, 28);
      const vArc = nextVar('curved_header_ring');
      lines.push(`# @part ${vArc} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vArc} = extrude2d(${fmtPoly(poly)}, 0, ${num(h)}) | mat("MDF_LACQ_MATTE_18MM", color=${outerCol}) | group("booth/signage")`,
      );
      if (prim.ledBottom) {
        const ledPoly = arcBandPoly(rOut - 6, rIn + 6, arcDeg, 24);
        const vl = nextVar('arc_led_bot');
        lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vl} = extrude2d(${fmtPoly(ledPoly)}, -22, 0) | ${LED_MAT} | group("booth/lighting")`,
        );
      }
    }
    return lines.join('\n') + '\n';
  }

  if (prim.kind === 'extruded-slab') {
    const w = clamp(prim.widthMm, 400, 16000);
    const d = clamp(prim.depthMm, 400, 14000);
    const t = clamp(prim.thicknessMm, 14, 600);
    const col = rgb(prim.colorRgb, [0.9, 0.87, 0.81]);
    const mat = prim.material || (t <= 40 ? 'BOOTH_CARPET_FINISH' : 'SOLID_SURFACE_IVORY');

    let outerPoly: [number, number][];
    if (prim.shape === 'polygon' && prim.contourMm && prim.contourMm.length >= 3) {
      // Convert booth-local (+X right, +Y forward) to Sculta (+X right, -Y forward)
      const mapped: [number, number][] = prim.contourMm.map(([x, y]) => [x, -y]);
      outerPoly = smoothClosedContour(mapped, mapped.length <= 12 ? 1 : 0);
      if (outerPoly.length < 3) outerPoly = roundedRectPoly(w, d, prim.cornerRadiusMm ?? 300);
    } else if (prim.shape === 'circle') {
      outerPoly = circlePoly(Math.min(w, d) / 2, 36);
    } else if (prim.shape === 'rect') {
      outerPoly = roundedRectPoly(w, d, 0);
    } else {
      outerPoly = roundedRectPoly(w, d, prim.cornerRadiusMm ?? Math.min(480, Math.min(w, d) * 0.14));
    }

    const cutVars: string[] = [];
    const rimLedCmds: string[] = [];
    for (const co of prim.cutouts ?? []) {
      const cx = co.offsetXmm;
      const cy = -co.offsetYmm; // booth +Y forward -> Sculta -Y
      const cVar = `_slab_cut_${seq++}`;
      if (co.shape === 'rect') {
        const cw = clamp(co.widthMm ?? 1000, 240, w * 0.7);
        const cd = clamp(co.depthMm ?? 1000, 240, d * 0.7);
        lines.push(`${cVar} = box(${num(cw)}, ${num(cd)}, ${num(t + 60)}) | move(${num(cx)}, ${num(cy)}, ${num(t / 2)})`);
        cutVars.push(cVar);
      } else {
        const cr = clamp(co.radiusMm ?? 550, 140, Math.min(w, d) * 0.36);
        lines.push(`${cVar} = cyl(${num(cr)}, ${num(t + 60)}) | move(${num(cx)}, ${num(cy)}, ${num(t / 2)})`);
        cutVars.push(cVar);
        if (co.rimLed !== false) {
          const rLed = nextVar('cutout_rim_led');
          rimLedCmds.push(`# @part ${rLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          rimLedCmds.push(
            `${rLed} = pipe(${num(cr)}, ${num(Math.max(80, cr - 22))}, ${num(Math.min(28, Math.max(18, t * 0.2)) )}) | move(${num(cx)}, ${num(cy)}, 0) | align(z, min, ${num(Math.min(20, t * 0.15))}) | ${LED_MAT} | group("booth/lighting")`,
          );
        }
      }
    }

    const cutChain = cutVars.map((v) => ` | cut(${v})`).join('');

    if (prim.perimeterLed === 'bottom' && t >= 70 && prim.shape !== 'polygon') {
      const deckT = Math.min(40, Math.max(24, Math.round(t * 0.38)));
      const coreH = t - deckT;
      const inset = 54;
      const corePoly =
        prim.shape === 'circle'
          ? circlePoly(Math.max(180, Math.min(w, d) / 2 - inset), 36)
          : roundedRectPoly(Math.max(240, w - inset * 2), Math.max(240, d - inset * 2), Math.max(0, (prim.cornerRadiusMm ?? 300) - inset));
      const vCore = nextVar('slab_plinth_core');
      lines.push(`# @part ${vCore} | role=plinth | grain=N | edge=ALL | material=BOOTH_PLINTH_RECESS`);
      lines.push(
        `${vCore} = extrude2d(${fmtPoly(corePoly)}, 0, ${num(coreH)}) | mat("BOOTH_PLINTH_RECESS", color=(0.200, 0.210, 0.230)) | group("booth/plinth")`,
      );
      if (prim.shape === 'circle') {
        const rBase = Math.min(w, d) / 2 - inset;
        const vLed = nextVar('slab_led_ring');
        lines.push(`# @part ${vLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vLed} = pipe(${num(rBase + 32)}, ${num(rBase + 8)}, ${num(Math.min(26, coreH - 8))}) | align(z, max, ${num(coreH)}) | ${LED_MAT} | group("booth/lighting")`,
        );
      } else {
        // Segmented straight LED strips along front & sides (aspect ratio < 40:1)
        const ledH = Math.min(26, Math.max(20, coreH - 8));
        const ledD = 22;
        const cR = prim.shape === 'rect' ? 0 : Math.min(prim.cornerRadiusMm ?? 300, Math.min(w, d) * 0.14);
        const spanX = Math.max(300, w - cR * 2 - 140);
        const segCount = Math.max(1, Math.ceil(spanX / 840));
        const segLen = (spanX - (segCount - 1) * 18) / segCount;
        for (let i = 0; i < segCount; i++) {
          const sx = -spanX / 2 + segLen / 2 + i * (segLen + 18);
          const vLed = nextVar('slab_led_front');
          lines.push(`# @part ${vLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vLed} = box(${num(segLen)}, ${num(ledD)}, ${num(ledH)}) | move(${num(sx)}, ${num(-(d / 2 - inset) - 10 - ledD / 2)}, 0) | align(z, max, ${num(coreH)}) | ${LED_MAT} | group("booth/lighting")`,
          );
        }
      }
      const vDeck = nextVar('slab_deck');
      lines.push(`# @part ${vDeck} | role=carcass | grain=N | edge=ALL | material=${mat}`);
      lines.push(
        `${vDeck} = extrude2d(${fmtPoly(outerPoly)}, ${num(coreH)}, ${num(t)})${cutChain} | mat("${mat}", color=${col}) | group("booth/slab")`,
      );
    } else {
      const vSlab = nextVar('extruded_slab');
      lines.push(`# @part ${vSlab} | role=carcass | grain=N | edge=ALL | material=${mat}`);
      lines.push(
        `${vSlab} = extrude2d(${fmtPoly(outerPoly)}, 0, ${num(t)})${cutChain} | mat("${mat}", color=${col}) | group("booth/slab")`,
      );
    }

    lines.push(...rimLedCmds);
    return lines.join('\n') + '\n';
  }

  if (prim.kind === 'partition-panel') {
    const w = clamp(prim.widthMm, 300, 9000);
    const t = clamp(prim.thicknessMm, 24, 500);
    const h = clamp(prim.heightMm, 600, 5500);
    const col = rgb(prim.colorRgb, [0.92, 0.9, 0.87]);
    const headerH = prim.headerFascia ? clamp(prim.headerFascia.heightMm, 120, Math.min(900, h * 0.45)) : 0;
    const bodyH = Math.max(400, h - headerH);

    if (prim.form === 'cylinder-core') {
      const rOut = clamp(prim.radiusMm ?? w / 2, 300, 3600);
      const rIn = Math.max(120, rOut - clamp(t, 40, rOut * 0.45));
      const vCore = nextVar('cylinder_core');
      lines.push(`# @part ${vCore} | role=carcass | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vCore} = pipe(${num(rOut)}, ${num(rIn)}, ${num(bodyH)}) | align(z, min, 0) | mat("MDF_LACQ_MATTE_18MM", color=${col}) | group("booth/partition")`,
      );
      if (headerH > 0) {
        const vHead = nextVar('cylinder_header');
        lines.push(`# @part ${vHead} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
        lines.push(
          `${vHead} = pipe(${num(rOut + 12)}, ${num(rIn)}, ${num(headerH)}) | align(z, min, ${num(bodyH)}) | mat("MDF_LACQ_MATTE_18MM", color=${rgb(prim.headerFascia?.colorRgb, [0.14, 0.15, 0.17])}) | group("booth/signage")`,
        );
      }
      return lines.join('\n') + '\n';
    }

    if (prim.form === 'curved-arc') {
      const rOut = clamp(prim.radiusMm ?? Math.max(900, w * 0.72), 450, 5000);
      const rIn = Math.max(200, rOut - clamp(t, 28, 300));
      const arcDeg = clamp(prim.arcDeg ?? 110, 25, 320);
      const poly = arcBandPoly(rOut, rIn, arcDeg, 24);
      // Shift arc so its midpoint sits at (0,0) instead of (0, -rOut)
      const shiftY = (rOut + rIn) / 2;
      const vWall = nextVar('curved_partition');
      lines.push(`# @part ${vWall} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vWall} = extrude2d(${fmtPoly(poly)}, 0, ${num(bodyH)}) | move(0, ${num(shiftY)}, 0) | mat("MDF_LACQ_MATTE_18MM", color=${col}) | group("booth/partition")`,
      );
      if (headerH > 0) {
        const hPoly = arcBandPoly(rOut + 14, rIn - 6, arcDeg, 24);
        const vHead = nextVar('curved_header');
        lines.push(`# @part ${vHead} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
        lines.push(
          `${vHead} = extrude2d(${fmtPoly(hPoly)}, ${num(bodyH)}, ${num(h)}) | move(0, ${num(shiftY)}, 0) | mat("MDF_LACQ_MATTE_18MM", color=${rgb(prim.headerFascia?.colorRgb, [0.14, 0.15, 0.17])}) | group("booth/signage")`,
        );
      }
      return lines.join('\n') + '\n';
    }

    if (prim.form === 'arch-frame') {
      const ft = clamp(prim.frameThicknessMm ?? 150, 70, Math.min(320, w * 0.28));
      const outer = archProfileXZ(w / 2, h, 0, 16);
      const inner = archProfileXZ(Math.max(180, w / 2 - ft), Math.max(900, h - ft), -20, 16);
      const vCut = `_arch_in_${seq++}`;
      lines.push(`${vCut} = extrude2d(${fmtPoly(inner)}, ${num(-t / 2 - 20)}, ${num(t / 2 + 20)}) | rot(90, 0, 0)`);
      const vArch = nextVar('arch_frame');
      lines.push(`# @part ${vArch} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
      lines.push(
        `${vArch} = extrude2d(${fmtPoly(outer)}, ${num(-t / 2)}, ${num(t / 2)}) | rot(90, 0, 0) | cut(${vCut}) | mat("SOLID_SURFACE_IVORY", color=${col}) | group("booth/portal")`,
      );
      if (prim.ledPerimeter) {
        const lOut = archProfileXZ(w / 2 - ft * 0.5 + 12, h - ft * 0.5 + 12, 0, 16);
        const lIn = archProfileXZ(Math.max(120, w / 2 - ft * 0.5 - 12), Math.max(800, h - ft * 0.5 - 12), -20, 16);
        const vLCut = `_arch_led_cut_${seq++}`;
        lines.push(`${vLCut} = extrude2d(${fmtPoly(lIn)}, ${num(t / 2 - 4)}, ${num(t / 2 + 20)}) | rot(90, 0, 0)`);
        const vLed = nextVar('arch_led');
        lines.push(`# @part ${vLed} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vLed} = extrude2d(${fmtPoly(lOut)}, ${num(t / 2)}, ${num(t / 2 + 14)}) | rot(90, 0, 0) | cut(${vLCut}) | ${LED_MAT} | group("booth/lighting")`,
        );
      }
      return lines.join('\n') + '\n';
    }

    // Straight partition panel with optional openings, frame posts, and header fascia
    const postW = prim.framePosts ? Math.min(72, Math.max(42, t)) : 0;
    const innerW = Math.max(200, w - 2 * postW);
    const cutVars: string[] = [];
    for (const op of prim.openings ?? []) {
      const ow = clamp(op.widthMm, 220, innerW - 120);
      const oh = clamp(op.heightMm, 220, bodyH - 80);
      const oz = clamp(op.zBottomMm, 0, Math.max(0, bodyH - oh));
      const ox = clamp(op.offsetXmm, -(innerW / 2 - ow / 2 - 40), innerW / 2 - ow / 2 - 40);
      const cVar = `_part_op_${seq++}`;
      if (op.shape === 'circle') {
        const cr = Math.min(ow, oh) / 2;
        lines.push(
          `${cVar} = cyl(${num(cr)}, ${num(t + 60)}, axis="y") | move(${num(ox)}, 0, ${num(oz + oh / 2)})`,
        );
      } else if (op.shape === 'arch') {
        const aPoly = archProfileXZ(ow / 2, oh, oz, 14);
        lines.push(
          `${cVar} = extrude2d(${fmtPoly(aPoly)}, ${num(-t / 2 - 30)}, ${num(t / 2 + 30)}) | rot(90, 0, 0) | move(${num(ox)}, 0, 0)`,
        );
      } else {
        lines.push(
          `${cVar} = box(${num(ow)}, ${num(t + 60)}, ${num(oh)}) | move(${num(ox)}, 0, ${num(oz + oh / 2)})`,
        );
      }
      cutVars.push(cVar);
    }
    const cutChain = cutVars.map((v) => ` | cut(${v})`).join('');

    const vPanel = nextVar('partition_panel');
    lines.push(`# @part ${vPanel} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
    lines.push(
      `${vPanel} = box(${num(innerW)}, ${num(t)}, ${num(bodyH)}) | align(z, min, 0)${cutChain} | mat("MDF_LACQ_MATTE_18MM", color=${col}) | group("booth/partition")`,
    );

    if (postW > 0) {
      const pCol = rgb(prim.postColorRgb, [0.14, 0.15, 0.17]);
      const pL = nextVar('partition_post_l');
      const pR = nextVar('partition_post_r');
      lines.push(`# @part ${pL} | role=metal | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
      lines.push(
        `${pL} = box(${num(postW)}, ${num(t + 16)}, ${num(bodyH)}) | move(${num(-(innerW + postW) / 2)}, 0, 0) | align(z, min, 0) | mat("STEEL_BLK_RAL9005", color=${pCol}) | group("booth/frame")`,
      );
      lines.push(`# @part ${pR} | role=metal | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
      lines.push(
        `${pR} = box(${num(postW)}, ${num(t + 16)}, ${num(bodyH)}) | move(${num((innerW + postW) / 2)}, 0, 0) | align(z, min, 0) | mat("STEEL_BLK_RAL9005", color=${pCol}) | group("booth/frame")`,
      );
    }

    if (headerH > 0) {
      const hCol = rgb(prim.headerFascia?.colorRgb, [0.14, 0.15, 0.17]);
      const vHead = nextVar('partition_header');
      lines.push(`# @part ${vHead} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vHead} = box(${num(w)}, ${num(t + 24)}, ${num(headerH)}) | align(z, min, ${num(bodyH)}) | mat("MDF_LACQ_MATTE_18MM", color=${hCol}) | group("booth/signage")`,
      );
      if (prim.headerFascia?.ledStrip) {
        const vl = nextVar('header_led');
        lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vl} = box(${num(Math.max(200, w - 120))}, 18, 22) | move(0, ${num(-(t + 24) / 2 - 9)}, 0) | align(z, center, ${num(bodyH + headerH / 2)}) | ${LED_MAT} | group("booth/lighting")`,
        );
      }
    }
    return lines.join('\n') + '\n';
  }

  if (prim.kind === 'post-and-beam') {
    const pCol = rgb(prim.postColorRgb, [0.16, 0.17, 0.19]);
    const bCol = rgb(prim.beamColorRgb ?? prim.postColorRgb, [0.14, 0.15, 0.17]);
    // Track minimum beam bottom Z so posts stop cleanly flush beneath beams (0 clash!)
    let minBeamZ = Infinity;
    for (const b of prim.beams ?? []) {
      if (b.zBottomMm < minBeamZ) minBeamZ = b.zBottomMm;
    }

    for (const post of prim.posts) {
      const px = post.xMm;
      const py = -post.yMm; // booth +Y forward -> Sculta -Y
      const pw = clamp(post.widthMm, 36, 800);
      const pd = clamp(post.depthMm, 36, 800);
      const ph = Number.isFinite(minBeamZ) && prim.beams.length > 0
        ? Math.min(clamp(post.heightMm, 800, 5800), minBeamZ)
        : clamp(post.heightMm, 800, 5800);
      const vp = nextVar('struct_post');
      lines.push(`# @part ${vp} | role=metal | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
      if (post.shape === 'round') {
        lines.push(
          `${vp} = cyl(${num(Math.max(pw, pd) / 2)}, ${num(ph)}) | move(${num(px)}, ${num(py)}, 0) | align(z, min, 0) | mat("STEEL_BLK_RAL9005", color=${pCol}) | group("booth/frame")`,
        );
      } else if (post.shape === 'rounded-rect') {
        const poly = roundedRectPoly(pw, pd, Math.min(pw, pd) * 0.35, 5);
        lines.push(
          `${vp} = extrude2d(${fmtPoly(poly)}, 0, ${num(ph)}) | move(${num(px)}, ${num(py)}, 0) | mat("STEEL_BLK_RAL9005", color=${pCol}) | group("booth/frame")`,
        );
      } else {
        lines.push(
          `${vp} = box(${num(pw)}, ${num(pd)}, ${num(ph)}) | move(${num(px)}, ${num(py)}, 0) | align(z, min, 0) | mat("STEEL_BLK_RAL9005", color=${pCol}) | group("booth/frame")`,
        );
      }
    }

    for (const beam of prim.beams ?? []) {
      const ax = beam.fromMm[0];
      const ay = -beam.fromMm[1];
      const bx = beam.toMm[0];
      const by = -beam.toMm[1];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 100) continue;
      const bw = clamp(beam.widthMm, 36, 450);
      const bh = clamp(beam.heightMm, 80, 800);
      const zb = clamp(beam.zBottomMm, 1600, 5400);
      const bulge = beam.curvedBulgeMm ?? 0;

      const vb = nextVar('struct_beam');
      lines.push(`# @part ${vb} | role=sheet | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
      if (Math.abs(bulge) >= 40) {
        // Curved overhead header beam via quadratic Bezier ribbon extrusion
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2;
        const tx = (bx - ax) / len;
        const ty = (by - ay) / len;
        // Normal pointing outward toward front (-Y) when beam runs left-to-right (+X)
        const nx = ty;
        const ny = -tx;
        const ctrlX = mx + nx * bulge * 1.8;
        const ctrlY = my + ny * bulge * 1.8;
        const segs = 16;
        const leftPts: [number, number][] = [];
        const rightPts: [number, number][] = [];
        const halfW = bw / 2;
        for (let i = 0; i <= segs; i++) {
          const u = i / segs;
          const om = 1 - u;
          const px = om * om * ax + 2 * om * u * ctrlX + u * u * bx;
          const py = om * om * ay + 2 * om * u * ctrlY + u * u * by;
          const dx = 2 * om * (ctrlX - ax) + 2 * u * (bx - ctrlX);
          const dy = 2 * om * (ctrlY - ay) + 2 * u * (by - ctrlY);
          const dl = Math.hypot(dx, dy) || 1;
          const pnx = -dy / dl;
          const pny = dx / dl;
          leftPts.push([px + pnx * halfW, py + pny * halfW]);
          rightPts.push([px - pnx * halfW, py - pny * halfW]);
        }
        const beamPoly = cleanPolygonCCW([...leftPts, ...rightPts.reverse()]);
        if (beamPoly.length >= 4) {
          lines.push(
            `${vb} = extrude2d(${fmtPoly(beamPoly)}, ${num(zb)}, ${num(zb + bh)}) | mat("STEEL_BLK_RAL9005", color=${bCol}) | group("booth/signage")`,
          );
        }
      } else {
        const angDeg = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
        lines.push(
          `${vb} = box(${num(len)}, ${num(bw)}, ${num(bh)}) | rot(0, 0, ${num(angDeg)}) | move(${num((ax + bx) / 2)}, ${num((ay + by) / 2)}, 0) | align(z, min, ${num(zb)}) | mat("STEEL_BLK_RAL9005", color=${bCol}) | group("booth/signage")`,
        );
      }
    }
    return lines.join('\n') + '\n';
  }

  if (prim.kind === 'shelf-rack') {
    const w = clamp(prim.widthMm, 600, 6000);
    const d = clamp(prim.depthMm, 260, 1200);
    const h = clamp(prim.heightMm, 1000, 3800);
    const shelves = clamp(Math.round(prim.shelfCount), 1, 7);
    const headerH = clamp(prim.headerHeightMm ?? 0, 0, Math.min(700, h * 0.35));
    const frameCol = rgb(prim.frameColorRgb, [0.14, 0.15, 0.17]);
    const shelfCol = rgb(prim.shelfColorRgb, [0.22, 0.22, 0.24]);
    const backCol = rgb(prim.backColorRgb, [0.92, 0.91, 0.89]);
    const headCol = rgb(prim.headerColorRgb ?? prim.frameColorRgb, [0.14, 0.15, 0.17]);

    const postW = 48;
    const baseH = 90;
    const rackBodyH = Math.max(700, h - headerH);
    const innerW = Math.max(300, w - 2 * postW);
    const shelfT = 26;
    const backT = prim.hasBackPanel ? 20 : 0;
    const shelfD = Math.max(180, d - backT);
    const shelfY = -backT / 2;

    // 4 clean corner uprights (flush from baseH to rackBodyH, 0 clash!)
    const postPositions: [number, number][] = [
      [-(w - postW) / 2, -(d - postW) / 2],
      [(w - postW) / 2, -(d - postW) / 2],
      [-(w - postW) / 2, (d - postW) / 2],
      [(w - postW) / 2, (d - postW) / 2],
    ];
    for (const [px, py] of postPositions) {
      const vp = nextVar('rack_post');
      lines.push(`# @part ${vp} | role=metal | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
      lines.push(
        `${vp} = box(${num(postW)}, ${num(postW)}, ${num(rackBodyH - baseH)}) | move(${num(px)}, ${num(py)}, 0) | align(z, min, ${num(baseH)}) | mat("STEEL_BLK_RAL9005", color=${frameCol}) | group("booth/display")`,
      );
    }

    // Bottom plinth shelf flush from 0..baseH
    const vBase = nextVar('rack_base');
    lines.push(`# @part ${vBase} | role=plinth | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
    lines.push(
      `${vBase} = box(${num(w)}, ${num(d)}, ${num(baseH)}) | align(z, min, 0) | mat("MDF_LACQ_MATTE_18MM", color=${frameCol}) | group("booth/display")`,
    );

    if (prim.hasBackPanel) {
      const vBack = nextVar('rack_back');
      lines.push(`# @part ${vBack} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vBack} = box(${num(innerW)}, ${num(backT)}, ${num(rackBodyH - baseH)}) | move(0, ${num((d - backT) / 2)}, 0) | align(z, min, ${num(baseH)}) | mat("MDF_LACQ_MATTE_18MM", color=${backCol}) | group("booth/display")`,
      );
    }

    // Interior shelves strictly between uprights (width = innerW, flush between posts -> 0 clash!)
    const usableH = rackBodyH - baseH - 180;
    for (let i = 0; i < shelves; i++) {
      const sz = baseH + ((i + 1) * usableH) / (shelves + 0.5);
      const vs = nextVar('rack_shelf');
      lines.push(`# @part ${vs} | role=sheet | grain=L | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vs} = box(${num(innerW)}, ${num(shelfD)}, ${num(shelfT)}) | move(0, ${num(shelfY)}, 0) | align(z, min, ${num(sz)}) | mat("MDF_LACQ_MATTE_18MM", color=${shelfCol}) | group("booth/display")`,
      );
      if (prim.ledUnderShelves) {
        const vl = nextVar('shelf_led');
        lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vl} = box(${num(Math.max(180, innerW - 80))}, 18, 16) | move(0, ${num(shelfY - shelfD / 2 + 24)}, 0) | align(z, max, ${num(sz)}) | ${LED_MAT} | group("booth/lighting")`,
        );
      }
    }

    if (headerH > 0) {
      const vHead = nextVar('rack_header');
      lines.push(`# @part ${vHead} | role=sheet | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vHead} = box(${num(w)}, ${num(d)}, ${num(headerH)}) | align(z, min, ${num(rackBodyH)}) | mat("MDF_LACQ_MATTE_18MM", color=${headCol}) | group("booth/signage")`,
      );
    }
    return lines.join('\n') + '\n';
  }

  if (prim.kind === 'counter-kiosk') {
    const w = clamp(prim.widthMm, 650, 4800);
    const d = clamp(prim.depthMm, 420, 1400);
    const h = clamp(prim.heightMm, 720, 1250);
    const kickH = 84;
    const topH = 34;
    const bodyH = Math.max(460, h - kickH - topH);
    const bCol = rgb(prim.bodyColorRgb, [0.58, 0.42, 0.25]);
    const tCol = rgb(prim.topColorRgb, [0.16, 0.16, 0.18]);

    if (prim.style === 'curved-arc') {
      const rOut = Math.max(w * 0.68, d * 1.4);
      const rIn = Math.max(220, rOut - d);
      const arcDeg = clamp((w / rOut) * (180 / Math.PI), 42, 130);
      const shiftY = (rOut + rIn) / 2;
      const kickPoly = arcBandPoly(rOut - 24, rIn + 24, arcDeg - 4, 22);
      const bodyPoly = arcBandPoly(rOut, rIn, arcDeg, 24);
      const topPoly = arcBandPoly(rOut + 14, rIn - 14, arcDeg + 1, 24);

      const vk = nextVar('counter_plinth');
      lines.push(`# @part ${vk} | role=plinth | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
      lines.push(
        `${vk} = extrude2d(${fmtPoly(kickPoly)}, 0, ${num(kickH)}) | move(0, ${num(shiftY)}, 0) | mat("STEEL_BLK_RAL9005", color=(0.120, 0.120, 0.130)) | group("booth/counter")`,
      );
      if (prim.accentBandColorRgb) {
        const bandH = Math.round(bodyH * 0.24);
        const lowH = Math.round(bodyH * 0.56);
        const upH = bodyH - lowH - bandH;
        const vLow = nextVar('counter_body_low');
        const vBand = nextVar('counter_brand_band');
        const vUp = nextVar('counter_body_up');
        lines.push(`# @part ${vLow} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
        lines.push(
          `${vLow} = extrude2d(${fmtPoly(bodyPoly)}, ${num(kickH)}, ${num(kickH + lowH)}) | move(0, ${num(shiftY)}, 0) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("booth/counter")`,
        );
        lines.push(`# @part ${vBand} | role=decor | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
        lines.push(
          `${vBand} = extrude2d(${fmtPoly(bodyPoly)}, ${num(kickH + lowH)}, ${num(kickH + lowH + bandH)}) | move(0, ${num(shiftY)}, 0) | mat("MDF_LACQ_MATTE_18MM", color=${rgb(prim.accentBandColorRgb, [0.12, 0.13, 0.15])}) | group("booth/signage")`,
        );
        if (upH >= 20) {
          lines.push(`# @part ${vUp} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
          lines.push(
            `${vUp} = extrude2d(${fmtPoly(bodyPoly)}, ${num(kickH + lowH + bandH)}, ${num(kickH + bodyH)}) | move(0, ${num(shiftY)}, 0) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("booth/counter")`,
          );
        }
      } else {
        const vb = nextVar('counter_body');
        lines.push(`# @part ${vb} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
        lines.push(
          `${vb} = extrude2d(${fmtPoly(bodyPoly)}, ${num(kickH)}, ${num(kickH + bodyH)}) | move(0, ${num(shiftY)}, 0) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("booth/counter")`,
        );
      }
      const vt = nextVar('counter_top');
      lines.push(`# @part ${vt} | role=worktop | grain=N | edge=ALL | material=QTZ_CALACATTA_20MM`);
      lines.push(
        `${vt} = extrude2d(${fmtPoly(topPoly)}, ${num(kickH + bodyH)}, ${num(h)}) | move(0, ${num(shiftY)}, 0) | mat("QTZ_CALACATTA_20MM", color=${tCol}) | group("booth/counter")`,
      );
      return lines.join('\n') + '\n';
    }

    if (prim.style === 'sculpted') {
      const lowH = Math.round(bodyH * 0.44);
      const vk = nextVar('counter_plinth');
      const vLow = nextVar('counter_sculpt_low');
      const vUp = nextVar('counter_sculpt_up');
      const vt = nextVar('counter_top');
      lines.push(`# @part ${vk} | role=plinth | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
      lines.push(
        `${vk} = extrude2d(${fmtPoly(roundedRectPoly(Math.max(400, w - 200), Math.max(300, d - 160), 90, 5))}, 0, ${num(kickH)}) | mat("SOLID_SURFACE_IVORY", color=(0.320, 0.230, 0.160)) | group("booth/counter")`,
      );
      lines.push(`# @part ${vLow} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
      lines.push(
        `${vLow} = extrude2d(${fmtPoly(roundedRectPoly(Math.max(460, w - 120), Math.max(340, d - 90), 110, 5))}, ${num(kickH)}, ${num(kickH + lowH)}) | mat("SOLID_SURFACE_IVORY", color=${bCol}) | group("booth/counter")`,
      );
      lines.push(`# @part ${vUp} | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
      lines.push(
        `${vUp} = extrude2d(${fmtPoly(roundedRectPoly(w, d, Math.min(180, d * 0.34), 6))}, ${num(kickH + lowH)}, ${num(kickH + bodyH)}) | mat("SOLID_SURFACE_IVORY", color=${bCol}) | group("booth/counter")`,
      );
      lines.push(`# @part ${vt} | role=worktop | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY`);
      lines.push(
        `${vt} = extrude2d(${fmtPoly(roundedRectPoly(w + 44, d + 40, Math.min(190, d * 0.36), 6))}, ${num(kickH + bodyH)}, ${num(h)}) | mat("SOLID_SURFACE_IVORY", color=${tCol}) | group("booth/counter")`,
      );
      return lines.join('\n') + '\n';
    }

    // Rect, pill, or fluted counter with optional brand accent band & toe-kick LED
    const isPill = prim.style === 'pill';
    const cornerR = isPill ? Math.min(d / 2 - 4, w * 0.32) : 0;
    const vk = nextVar('counter_plinth');
    lines.push(`# @part ${vk} | role=plinth | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
    lines.push(
      `${vk} = extrude2d(${fmtPoly(roundedRectPoly(w - 60, d - 60, Math.max(0, cornerR - 30)))}, 0, ${num(kickH)}) | mat("STEEL_BLK_RAL9005", color=(0.130, 0.130, 0.140)) | group("booth/counter")`,
    );

    if (prim.accentBandColorRgb) {
      const bandH = Math.round(bodyH * 0.24);
      const lowH = Math.round(bodyH * 0.56);
      const upH = bodyH - lowH - bandH;
      const bodyPoly = roundedRectPoly(w, d, cornerR);
      const vLow = nextVar('counter_body_low');
      const vBand = nextVar('counter_brand_band');
      lines.push(`# @part ${vLow} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
      lines.push(
        `${vLow} = extrude2d(${fmtPoly(bodyPoly)}, ${num(kickH)}, ${num(kickH + lowH)}) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("booth/counter")`,
      );
      lines.push(`# @part ${vBand} | role=decor | grain=N | edge=ALL | material=MDF_LACQ_MATTE_18MM`);
      lines.push(
        `${vBand} = extrude2d(${fmtPoly(bodyPoly)}, ${num(kickH + lowH)}, ${num(kickH + lowH + bandH)}) | mat("MDF_LACQ_MATTE_18MM", color=${rgb(prim.accentBandColorRgb, [0.12, 0.13, 0.15])}) | group("booth/signage")`,
      );
      if (upH >= 20) {
        const vUp = nextVar('counter_body_up');
        lines.push(`# @part ${vUp} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
        lines.push(
          `${vUp} = extrude2d(${fmtPoly(bodyPoly)}, ${num(kickH + lowH + bandH)}, ${num(kickH + bodyH)}) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("booth/counter")`,
        );
      }
    } else {
      const vb = nextVar('counter_body');
      lines.push(`# @part ${vb} | role=carcass | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
      lines.push(
        `${vb} = extrude2d(${fmtPoly(roundedRectPoly(w, d, cornerR))}, ${num(kickH)}, ${num(kickH + bodyH)}) | mat("MDF_OAK_VEN_18MM", color=${bCol}) | group("booth/counter")`,
      );
    }

    if (prim.style === 'fluted') {
      const fCount = clamp(Math.floor((w - 60) / 50), 8, 40);
      const pitch = (w - 60) / Math.max(1, fCount - 1);
      const fProto = `_flute_${seq++}`;
      lines.push(`# @part counter_flute | role=battens | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
      lines.push(
        `${fProto} = box(22, 16, ${num(bodyH - 16)}) | align(z, min, ${num(kickH + 8)}) | mat("MDF_OAK_VEN_18MM", color=${bCol})`,
      );
      lines.push(
        `inst(${fProto}, at=[(${num(-(w - 60) / 2)} + i * ${num(pitch)}, ${num(-d / 2 - 8)}, 0) for i in range(${fCount})], group("booth/counter"), name="counter_flute")`.replace(
          'group("booth/counter")',
          'group="booth/counter"',
        ),
      );
    }

    const vt = nextVar('counter_top');
    lines.push(`# @part ${vt} | role=worktop | grain=N | edge=ALL | material=QTZ_CALACATTA_20MM`);
    lines.push(
      `${vt} = extrude2d(${fmtPoly(roundedRectPoly(w + 24, d + 24, cornerR ? cornerR + 10 : 0))}, ${num(kickH + bodyH)}, ${num(h)}) | mat("QTZ_CALACATTA_20MM", color=${tCol}) | group("booth/counter")`,
    );

    if (prim.ledToeKick) {
      const vl = nextVar('counter_led');
      lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
      lines.push(
        `${vl} = box(${num(Math.max(240, w - 160))}, 18, 18) | move(0, ${num(-(d - 60) / 2 - 9)}, 0) | align(z, max, ${num(kickH)}) | ${LED_MAT} | group("booth/lighting")`,
      );
    }
    return lines.join('\n') + '\n';
  }

  if (prim.kind === 'linear-array') {
    const span = clamp(prim.spanMm, 500, 8500);
    const depth = clamp(prim.depthMm, 40, 4200);
    const h = clamp(prim.heightMm, 200, 4500);
    const mw = clamp(prim.memberWidthMm, 24, 160);
    const md = clamp(prim.memberDepthMm, 24, 220);
    const maxCnt = Math.max(3, Math.floor(span / (mw + 24)));
    const count = clamp(Math.round(prim.count), 3, Math.min(28, maxCnt));
    const col = rgb(prim.colorRgb, [0.46, 0.31, 0.19]);

    if (prim.mode === 'overhead-baffles') {
      const railD = 40;
      const railH = 36;
      const bafH = Math.max(100, h - railH);
      const pitch = (span - mw) / Math.max(1, count - 1);
      const proto = `_baffle_${seq++}`;
      lines.push(`# @part ceiling_baffle | role=battens | grain=L | edge=ALL | material=MDF_OAK_VEN_18MM`);
      lines.push(
        `${proto} = box(${num(mw)}, ${num(depth)}, ${num(bafH)}) | align(z, min, 0) | mat("MDF_OAK_VEN_18MM", color=${col})`,
      );
      lines.push(
        `inst(${proto}, at=[(${num(-(span - mw) / 2)} + i * ${num(pitch)}, 0, 0) for i in range(${count})], group="booth/baffles", name="ceiling_baffle")`,
      );
      if (prim.includeRails) {
        const vr = nextVar('baffle_rail');
        lines.push(`# @part ${vr} | role=carcass | grain=L | edge=ALL | material=STEEL_BLK_RAL9005`);
        lines.push(
          `${vr} = box(${num(span)}, ${num(railD)}, ${num(railH)}) | align(z, min, ${num(bafH)}) | mat("STEEL_BLK_RAL9005", color=(0.140, 0.140, 0.150)) | group("booth/baffles")`,
        );
      }
      return lines.join('\n') + '\n';
    }

    if (prim.mode === 'sweeping-canopy') {
      const proj = clamp(depth, 1000, 4200);
      const wave = clamp(prim.waveAmplitudeMm ?? 380, 0, Math.min(800, h * 0.28));
      const legT = Math.max(140, Math.min(260, proj * 0.12));
      const ribDepth = Math.max(160, Math.min(280, h * 0.08));
      const pitch = (span - mw) / Math.max(1, count - 1);
      for (let i = 0; i < count; i++) {
        const u = count === 1 ? 0.5 : i / (count - 1);
        const rx = -(span - mw) / 2 + i * pitch;
        const drop = wave * Math.sin(Math.PI * u);
        const topZ = h - drop;
        const soffitZ = Math.max(2100, topZ - ribDepth);
        // Continuous floor-to-canopy L-swept rib profile in YZ (extruded in X)
        const poly = cleanPolygonCCW([
          [0, 0],
          [legT, 0],
          [legT, soffitZ - 260],
          [legT + 260, soffitZ],
          [proj, soffitZ],
          [proj, topZ],
          [0, topZ],
        ]);
        const vr = nextVar('canopy_rib');
        lines.push(`# @part ${vr} | role=battens | grain=L | edge=ALL | material=GLULAM_OAK`);
        lines.push(
          `${vr} = extrude2d(${fmtPoly(poly)}, ${num(-mw / 2)}, ${num(mw / 2)}) | rot(90, 0, 90) | move(${num(rx)}, ${num(proj / 2)}, 0) | mat("GLULAM_OAK", color=${col}) | group("booth/canopy")`,
        );
      }
      return lines.join('\n') + '\n';
    }

    // vertical-screen (round timber poles or flat architectural fins + top/bottom rails)
    const railH = prim.includeRails ? 30 : 0;
    const slatH = Math.max(300, h - 2 * railH);
    if (prim.includeRails) {
      const vBot = nextVar('screen_rail_bot');
      const vTop = nextVar('screen_rail_top');
      lines.push(`# @part ${vBot} | role=carcass | grain=L | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
      lines.push(
        `${vBot} = box(${num(span)}, ${num(md)}, ${num(railH)}) | align(z, min, 0) | mat("MDF_WALNUT_VEN_18MM", color=${col}) | group("booth/screen")`,
      );
      lines.push(`# @part ${vTop} | role=carcass | grain=L | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
      lines.push(
        `${vTop} = box(${num(span)}, ${num(md)}, ${num(railH)}) | align(z, min, ${num(h - railH)}) | mat("MDF_WALNUT_VEN_18MM", color=${col}) | group("booth/screen")`,
      );
    }
    const proto = `_screen_slat_${seq++}`;
    const geom =
      prim.memberShape === 'round'
        ? `cyl(${num(mw / 2)}, ${num(slatH)})`
        : `box(${num(mw)}, ${num(md)}, ${num(slatH)})`;
    lines.push(`# @part screen_slat | role=battens | grain=L | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
    lines.push(`${proto} = ${geom} | align(z, min, ${num(railH)}) | mat("MDF_WALNUT_VEN_18MM", color=${col})`);
    const pitch = (span - mw) / Math.max(1, count - 1);
    lines.push(
      `inst(${proto}, at=[(${num(-(span - mw) / 2)} + i * ${num(pitch)}, 0, 0) for i in range(${count})], group="booth/screen", name="screen_slat")`,
    );
    return lines.join('\n') + '\n';
  }

  if (prim.kind === 'sculpted-monolith') {
    const diam = clamp(prim.outerDiameterMm, 300, 3600);
    const h = clamp(prim.heightMm, 120, 4500);
    const col = rgb(prim.colorRgb, [0.42, 0.28, 0.18]);
    const topCol = rgb(prim.topColorRgb ?? prim.colorRgb, [0.24, 0.23, 0.22]);

    if (prim.mode === 'revolved-profile' && prim.profileRV && prim.profileRV.length >= 2) {
      const prof: [number, number][] = prim.profileRV
        .map(([r, v]): [number, number] => [clamp(r, 40, 1800), clamp(v, 0, 1) * h])
        .sort((a, b) => a[1] - b[1]);
      prof[0]![1] = 0;
      prof[prof.length - 1]![1] = h;
      const vm = nextVar('sculpted_monolith');
      lines.push(`# @part ${vm} | role=decor | grain=N | edge=NONE | material=SOLID_SURFACE_IVORY`);
      lines.push(
        `${vm} = revolve(${fmtPoly(prof)}, segs=28) | mat("SOLID_SURFACE_IVORY", color=${col}) | group("booth/feature")`,
      );
      return lines.join('\n') + '\n';
    }

    const tiers = clamp(Math.round(prim.tiers ?? 2), 1, 4);
    const tierH = Math.round(h / tiers);
    const stepInset = Math.min(200, Math.round((diam * 0.22) / Math.max(1, tiers)));
    let curZ = 0;
    let curR = diam / 2;
    for (let t = 0; t < tiers; t++) {
      const thisH = t === tiers - 1 ? Math.max(60, h - curZ) : tierH;
      if (prim.ledRings && t === 0 && thisH >= 90) {
        const kickH = 26;
        const vk = nextVar('mono_kick');
        const vl = nextVar('mono_led');
        const vt = nextVar('mono_tier');
        lines.push(`# @part ${vk} | role=plinth | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
        lines.push(
          `${vk} = cyl(${num(Math.max(100, curR - 36))}, ${num(kickH)}) | align(z, min, 0) | mat("STEEL_BLK_RAL9005", color=(0.140, 0.140, 0.150)) | group("booth/plinth")`,
        );
        lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
        lines.push(
          `${vl} = pipe(${num(curR - 14)}, ${num(Math.max(100, curR - 36))}, 20) | align(z, max, ${num(kickH)}) | ${LED_MAT} | group("booth/lighting")`,
        );
        lines.push(`# @part ${vt} | role=plinth | grain=N | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
        lines.push(
          `${vt} = cyl(${num(curR)}, ${num(thisH - kickH)}) | align(z, min, ${num(kickH)}) | mat("MDF_WALNUT_VEN_18MM", color=${col}) | group("booth/plinth")`,
        );
      } else {
        if (prim.ledRings && t > 0) {
          const vl = nextVar('mono_step_led');
          lines.push(`# @part ${vl} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
          lines.push(
            `${vl} = pipe(${num(curR + 22)}, ${num(curR)}, 18) | align(z, min, ${num(curZ)}) | ${LED_MAT} | group("booth/lighting")`,
          );
        }
        const vt = nextVar('mono_tier');
        lines.push(`# @part ${vt} | role=plinth | grain=N | edge=ALL | material=MDF_WALNUT_VEN_18MM`);
        lines.push(
          `${vt} = cyl(${num(curR)}, ${num(thisH)}) | align(z, min, ${num(curZ)}) | mat("MDF_WALNUT_VEN_18MM", color=${t === tiers - 1 ? topCol : col}) | group("booth/plinth")`,
        );
      }
      curZ += thisH;
      curR = Math.max(160, curR - stepInset);
    }
    return lines.join('\n') + '\n';
  }

  // light-feature
  const lw = clamp(prim.widthMm, 120, 4800);
  const lh = clamp(prim.heightMm, 30, 2400);
  const ld = clamp(prim.depthMm, 20, 260);
  const lCol = rgb(prim.colorRgb, [1.0, 0.92, 0.72]);
  const fCol = rgb(prim.frameColorRgb, [0.16, 0.17, 0.19]);
  const glowMat = `mat("LED_WARM_2700K", color=${lCol}, emissive=${lCol}, emissive_strength=2.6)`;

  if (prim.form === 'ring') {
    const rad = clamp(prim.radiusMm ?? lw / 2, 140, 2400);
    const vr = nextVar('light_ring');
    lines.push(`# @part ${vr} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
    lines.push(
      `${vr} = pipe(${num(rad)}, ${num(Math.max(60, rad - Math.max(24, ld)))}, ${num(Math.max(24, lh))}) | align(z, min, 0) | ${glowMat} | group("booth/lighting")`,
    );
  } else if (prim.form === 'halo-disc') {
    const rad = clamp(prim.radiusMm ?? Math.min(lw, lh) / 2, 140, 1800);
    const vd = nextVar('light_halo_disc');
    lines.push(`# @part ${vd} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
    lines.push(
      `${vd} = pipe(${num(rad)}, ${num(Math.max(40, rad - 24))}, ${num(ld)}) | rot(90, 0, 0) | align(z, min, 0) | ${glowMat} | group("booth/lighting")`,
    );
  } else if (prim.form === 'linear-bar') {
    const vb = nextVar('light_bar');
    lines.push(`# @part ${vb} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
    lines.push(
      `${vb} = box(${num(lw)}, ${num(ld)}, ${num(lh)}) | align(z, min, 0) | ${glowMat} | group("booth/lighting")`,
    );
  } else {
    // lightbox-panel (back frame + flush glowing diffuser face)
    const frameD = Math.max(24, ld - 14);
    const vf = nextVar('lightbox_frame');
    const vg = nextVar('lightbox_face');
    lines.push(`# @part ${vf} | role=metal | grain=N | edge=ALL | material=STEEL_BLK_RAL9005`);
    lines.push(
      `${vf} = box(${num(lw)}, ${num(frameD)}, ${num(lh)}) | align(z, min, 0) | mat("STEEL_BLK_RAL9005", color=${fCol}) | group("booth/signage")`,
    );
    lines.push(`# @part ${vg} | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K`);
    lines.push(
      `${vg} = box(${num(Math.max(80, lw - 32))}, 14, ${num(Math.max(80, lh - 32))}) | move(0, ${num(-frameD / 2 - 7)}, 0) | align(z, min, 16) | ${glowMat} | group("booth/lighting")`,
    );
  }

  return lines.join('\n') + '\n';
}

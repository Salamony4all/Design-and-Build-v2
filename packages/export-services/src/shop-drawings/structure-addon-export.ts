// packages/export-services/src/shop-drawings/structure-addon-export.ts
// Pure-TS deterministic orthographic projection, CAD specification callouts,
// and BOQ quantity takeoffs for saved Sculta Structure Add-ons (Canopy & Shell).

import type {
  AssemblyProjectedViews,
  FabricationAssemblyManifest,
  ProjectedCutLoop2D,
  ProjectedEdge2D,
  ProjectedPartAnchor2D,
  ScultaAssemblyMetadata,
  StructureAddonMetadata,
} from './fabrication-types';

type Point2 = [number, number];
type Path2 = Point2[];

const mm = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
const clampInt = (v: number, fallback: number, min: number, max: number) =>
  Math.min(Math.floor(max), Math.max(min, Math.round(Number.isFinite(v) ? v : fallback)));

const sample = (n: number, fn: (u: number) => Point2): Path2 =>
  Array.from({ length: n + 1 }, (_, i) => fn(i / n));

function polylineLengthMm(pts: readonly Point2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  }
  return len;
}

/** Follow the annular strip's midline on the piecewise linear soffit, in mm. */
export function oculusRingLengthMm(diameter: number, roof: readonly (readonly [number, number])[]): number {
  if (diameter < 20 || roof.length < 2) return 0;
  const radius = diameter / 2 + 5;
  const heights = sample(256, (u) => {
    const x = radius * Math.cos(2 * Math.PI * u);
    const i = roof.findIndex(([rx]) => rx >= x);
    if (i <= 0) return [x, roof[i === 0 ? 0 : roof.length - 1]![1]];
    const [x0, z0] = roof[i - 1]!;
    const [x1, z1] = roof[i]!;
    return [x, z0 + (z1 - z0) * (x - x0) / (x1 - x0)];
  });
  const chord = 2 * radius * Math.sin(Math.PI / 256);
  return mm(heights.slice(1).reduce((sum, [, z], i) => sum + Math.hypot(chord, z - heights[i]![1]), 0));
}

function closedPolyEdges(pts: readonly Point2[], partTag?: string, hidden = false): ProjectedEdge2D[] {
  const out: ProjectedEdge2D[] = [];
  if (pts.length < 2) return out;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.25) continue;
    out.push({ ax: mm(a[0]), ay: mm(a[1]), bx: mm(b[0]), by: mm(b[1]), hidden, ...(partTag ? { partTag } : {}) });
  }
  return out;
}

function rectEdges(x: number, y: number, w: number, h: number, partTag?: string, hidden = false): ProjectedEdge2D[] {
  return closedPolyEdges(
    [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
    partTag,
    hidden,
  );
}

export function extractStructureAddonMetadata(node?: Record<string, unknown>): StructureAddonMetadata | undefined {
  if (!node || node.type !== 'item') return undefined;
  const meta = (node.metadata && typeof node.metadata === 'object' ? node.metadata : undefined) as
    | { structureAddon?: StructureAddonMetadata }
    | undefined;
  const addon = meta?.structureAddon;
  if (
    !addon ||
    typeof addon.hostId !== 'string' ||
    !addon.mount ||
    !addon.design?.params ||
    (addon.design.kind !== 'canopy' && addon.design.kind !== 'shell')
  ) {
    return undefined;
  }
  return addon;
}

export interface ResolvedCanopyMetrics {
  kind: 'canopy';
  W: number;
  D: number;
  H: number;
  T: number;
  wave: number;
  peak: number;
  radius: number;
  led: boolean;
  ribs: number;
  support: number;
  post: number;
  rise: number;
  railTop: number;
  upright: number;
  ribSpacingMm: number;
  postCount: number;
  railCount: number;
  ribOffsets: number[];
  ribBows: number[];
  ribLinearM: number;
  frameLinearM: number;
  ledLinearM: number;
}

export interface ResolvedShellMetrics {
  kind: 'shell';
  W: number;
  D: number;
  H: number;
  T: number;
  wave: number;
  peak: number;
  radius: number;
  led: boolean;
  a: number;
  shoulder: number;
  taper: number;
  oculusDiameterMm: number;
  oculusCenterY: number;
  ringLed: boolean;
  troughHeadroomMm: number;
  footprintAreaM2: number;
  surfaceAreaM2: number;
  coveLedLinearM: number;
  oculusRingLedLinearM: number;
  totalLedLinearM: number;
}

export type ResolvedStructureMetrics = ResolvedCanopyMetrics | ResolvedShellMetrics;

export function resolveStructureMetrics(
  addon: StructureAddonMetadata,
  manifest?: FabricationAssemblyManifest,
): ResolvedStructureMetrics {
  const input = addon.design.params;
  const W = clampInt(input.W, 4800, 800, 12000);
  const D = clampInt(input.D, 2200, 300, 6000);
  const H = clampInt(input.H, 3000, 650, 6000);
  const canopy = addon.design.kind === 'canopy';
  const T = canopy
    ? clampInt(input.T, 48, 18, Math.min(160, W / 6, D / 4, H / 6))
    : clampInt(input.T, 260, 60, Math.min(500, W * 0.24, H * 0.26));
  const wave = clampInt(input.WAVE, canopy ? 320 : 220, 0, Math.min(800, H * 0.32));
  const peak = clampInt(input.PEAK, 55, 5, 95) / 100;
  const radius = clampInt(
    input.RADIUS,
    480,
    40,
    canopy ? Math.min(1200, D / 2) : Math.min(1200, (W - 2 * T) * 0.38, (H - T - wave) * 0.7),
  );
  const led = clampInt(input.LED, 1, 0, 1) === 1;
  const crest = (u: number) => (1 - Math.cos(Math.PI * (u < peak ? u / peak : (1 - u) / (1 - peak)))) / 2;

  if (canopy) {
    const ribs = clampInt(input.RIBS, 20, 4, Math.min(64, (W + 8) / (T + 8)));
    const support = clampInt(input.SUPPORT, 2, 0, 2);
    const post = Math.min(T * 2, Math.floor(D * 0.23), Math.floor(W * 0.16));
    const rise = Math.min(radius * 0.6, H * 0.18);
    const railTop = mm(H - rise - wave - T);
    const upright = mm(railTop - T);
    const postCount = support === 2 ? 4 : 2;
    const heights = Array.from({ length: ribs }, (_, i) => crest(i / (ribs - 1)));
    const maxH = Math.max(...heights);

    const ribOffsets: number[] = [];
    const ribBows: number[] = [];
    let ribLenMm = 0;
    let ledLenMm = 0;

    for (let i = 0; i < ribs; i++) {
      const normal = mm(H - railTop - T - wave * (1 - heights[i]! / maxH));
      const min = Math.ceil(10 - normal);
      const limit = Math.floor(mm(H - railTop - T - normal));
      const val = Math.max(min, Math.min(limit, Number.isFinite(input['rib' + (i + 1)]) ? Math.round(input['rib' + (i + 1)]!) : 0));
      const bow = mm(normal + val);
      ribOffsets.push(val);
      ribBows.push(bow);
      const lower: Path2 = [
        [-D, railTop],
        ...sample(8, (u) => [mm(-D + post + (D - 2 * post) * u), mm(railTop + bow * Math.sin(Math.PI * u) ** 2)]),
        [0, railTop],
      ];
      ribLenMm += polylineLengthMm(lower);
      if (led) {
        const run = lower.slice(3, -3).map(([y, z]): Point2 => [mm(y), mm(z - 3.5)]);
        ledLenMm += polylineLengthMm(run);
      }
    }

    const frameLenMm = 2 * W + postCount * upright;
    return {
      kind: 'canopy',
      W,
      D,
      H,
      T,
      wave,
      peak,
      radius,
      led,
      ribs,
      support,
      post,
      rise,
      railTop,
      upright,
      ribSpacingMm: Math.round((W - T) / Math.max(1, ribs - 1)),
      postCount,
      railCount: 2,
      ribOffsets,
      ribBows,
      ribLinearM: r2(ribLenMm / 1000),
      frameLinearM: r2(frameLenMm / 1000),
      ledLinearM: led ? r2(ledLenMm / 1000) : 0,
    };
  }

  const r = radius;
  const a = W / 2 - T - r;
  const shoulder = H - wave - T - r;
  const taper = Math.min(D * 0.28, wave);
  const openingRaw = clampInt(input.OCULUS, 0, 0, Math.min(a * 1.5, D * 0.3));
  const oculusDiameterMm = openingRaw >= 20 ? openingRaw : 0;
  const ringLed = led && oculusDiameterMm > 0 && clampInt(input.RING_LED, 0, 0, 1) === 1;
  const oculusCenterY = mm(D * 0.31);
  const depthAt = (u: number) => D - taper * (1 - crest(u));

  // Integrate tapered plan footprint minus skylight oculus bore
  const planSamples = 32;
  let planAreaMm2 = 0;
  for (let i = 0; i < planSamples; i++) {
    const u0 = i / planSamples;
    const u1 = (i + 1) / planSamples;
    planAreaMm2 += ((depthAt(u0) + depthAt(u1)) * 0.5) * (W / planSamples);
  }
  const oculusAreaMm2 = oculusDiameterMm > 0 ? Math.PI * (oculusDiameterMm / 2) ** 2 : 0;
  const footprintAreaM2 = r2(Math.max(0.05, (planAreaMm2 - oculusAreaMm2) / 1e6));

  // Roof polyline helper (matches structure-cad.ts exactly, including 0.1 mm rounding)
  const roof = (offset: number): Path2 => {
    const arc = (side: number) =>
      sample(12, (u) => {
        const angle = Math.PI * (side < 0 ? 1 - u / 2 : (1 - u) / 2);
        return [mm(side * a + (r + offset) * Math.cos(angle)), mm(shoulder + (r + offset) * Math.sin(angle))];
      });
    const middle = sample(8, (u) => [
      mm(-a + 2 * a * peak * u),
      mm(H - wave - T + offset + wave * crest(peak * u)),
    ]);
    const end = sample(8, (u) => [
      mm(-a + 2 * a * (peak + (1 - peak) * u)),
      mm(H - wave - T + offset + wave * crest(peak + (1 - peak) * u)),
    ]);
    return [...arc(-1), ...middle.slice(1), ...end.slice(1), ...arc(1).slice(1)];
  };

  const shellPart = manifest?.parts.find((p) => p.name === 'continuous_shell' || p.materialCode === 'SOLID_SURFACE_IVORY');
  const outerProfileLenMm = 2 * shoulder + polylineLengthMm(roof(T));
  const innerProfileLenMm = 2 * shoulder + polylineLengthMm(roof(0));
  const meanDepthMm = planAreaMm2 / Math.max(1, W);
  const analyticalSurfM2 = ((outerProfileLenMm + innerProfileLenMm) * meanDepthMm - 2 * oculusAreaMm2) / 1e6;
  const surfaceAreaM2 = r2(
    shellPart && shellPart.surfaceAreaMm2 > 0 ? shellPart.surfaceAreaMm2 / 1e6 : Math.max(footprintAreaM2, analyticalSurfM2),
  );
  const roofSoffit = roof(0);
  const roofInnerLed = roof(-14);
  const coveMidline: Path2 = roofSoffit.map((p, idx) => [
    (p[0] + roofInnerLed[idx]![0]) * 0.5,
    (p[1] + roofInnerLed[idx]![1]) * 0.5,
  ]);
  const coveMm = led ? polylineLengthMm(coveMidline) : 0;
  const ringMm = ringLed ? oculusRingLengthMm(oculusDiameterMm, roofSoffit) : 0;
  const coveLedLinearM = r2(coveMm / 1000);
  const oculusRingLedLinearM = r2(ringMm / 1000);
  const totalLedLinearM = r2((coveMm + ringMm) / 1000);

  return {
    kind: 'shell',
    W,
    D,
    H,
    T,
    wave,
    peak,
    radius,
    led,
    a,
    shoulder,
    taper,
    oculusDiameterMm,
    oculusCenterY,
    ringLed,
    troughHeadroomMm: Math.round(H - wave - T),
    footprintAreaM2,
    surfaceAreaM2,
    coveLedLinearM,
    oculusRingLedLinearM,
    totalLedLinearM,
  };
}

/**
 * Generates deterministic 2D CAD orthographic projected views (Plan, Front, Side,
 * Section A-A cut loops, and balloon anchors) directly from a Structure Add-on
 * recipe so shop drawings & DXF stay 100% accurate even without GLB parsing.
 */
export function buildStructureAddonProjectedViews(
  addon: StructureAddonMetadata,
  manifest?: FabricationAssemblyManifest,
): AssemblyProjectedViews {
  const m = resolveStructureMetrics(addon, manifest);
  const plan: ProjectedEdge2D[] = [];
  const front: ProjectedEdge2D[] = [];
  const side: ProjectedEdge2D[] = [];
  const sectionLoops: ProjectedCutLoop2D[] = [];
  const anchors: ProjectedPartAnchor2D[] = [];

  const tagFor = (match: RegExp, fallback: string) =>
    manifest?.parts.find((p) => match.test(p.name) || match.test(p.role))?.partTag ?? fallback;

  if (m.kind === 'canopy') {
    const railTag = tagFor(/^rail/i, 'P01');
    const postTag = tagFor(/post/i, 'P02');
    const ribTag = tagFor(/^rib/i, 'P03');
    const ledTag = tagFor(/led/i, 'P04');

    // Rails & posts
    for (const yProj of [0, m.D - m.post]) {
      const planY = m.D - yProj - m.post;
      plan.push(...rectEdges(0, planY, m.W, m.post, railTag));
      front.push(...rectEdges(0, m.upright, m.W, m.T, railTag));
      side.push(...rectEdges(yProj, m.upright, m.post, m.T, railTag));
      sectionLoops.push({
        points: [
          { x: yProj, y: m.upright },
          { x: yProj + m.post, y: m.upright },
          { x: yProj + m.post, y: m.railTop },
          { x: yProj, y: m.railTop },
        ],
        partTag: railTag,
        materialCode: 'GLULAM_OAK',
        hatchPattern: 'ANSI31',
      });
      if (m.support !== 1) {
        plan.push(...rectEdges(0, planY, m.post, m.post, postTag));
        front.push(...rectEdges(0, 0, m.post, m.upright, postTag));
        side.push(...rectEdges(yProj, 0, m.post, m.upright, postTag));
      }
      if (m.support !== 0) {
        plan.push(...rectEdges(m.W - m.post, planY, m.post, m.post, postTag));
        front.push(...rectEdges(m.W - m.post, 0, m.post, m.upright, postTag));
        if (m.support === 1) {
          side.push(...rectEdges(yProj, 0, m.post, m.upright, postTag));
        }
      }
    }

    // Ribs (front rectangles, plan slats, and curved side profiles for min/mid/max ribs)
    let midRibLoop: { x: number; y: number }[] | undefined;
    const midIdx = Math.floor(m.ribs / 2);
    for (let i = 0; i < m.ribs; i++) {
      const x = mm((i * (m.W - m.T)) / (m.ribs - 1));
      const bow = m.ribBows[i]!;
      front.push(...rectEdges(x, m.railTop, m.T, bow + m.T, ribTag));
      plan.push(...rectEdges(x, 0, m.T, m.D, ribTag));
      if (i === 0 || i === midIdx || i === m.ribs - 1) {
        const lower: Path2 = [
          [0, m.railTop],
          ...sample(8, (u) => [m.post + (m.D - 2 * m.post) * u, mm(m.railTop + bow * Math.sin(Math.PI * u) ** 2)]),
          [m.D, m.railTop],
        ];
        const profile: Path2 = [...lower, ...lower.slice().reverse().map(([y, z]): Point2 => [y, z + m.T])];
        side.push(...closedPolyEdges(profile, ribTag, i !== midIdx));
        if (i === midIdx) {
          midRibLoop = profile.map(([px, pz]) => ({ x: px, y: pz }));
          if (m.led) {
            const run = lower.slice(3, -3);
            const strip: Path2 = [...run.map(([y, z]): Point2 => [y, z - 7]), ...run.reverse()];
            side.push(...closedPolyEdges(strip, ledTag));
          }
        }
      }
    }
    if (midRibLoop) {
      sectionLoops.push({
        points: midRibLoop,
        partTag: ribTag,
        materialCode: 'GLULAM_OAK',
        hatchPattern: 'ANSI31',
      });
    }

    anchors.push(
      { partTag: railTag, label: 'rail', front: { x: m.W * 0.25, y: m.upright + m.T * 0.5 }, side: { x: m.post * 0.5, y: m.upright + m.T * 0.5 } },
      { partTag: postTag, label: 'post', front: { x: m.support !== 1 ? m.post * 0.5 : m.W - m.post * 0.5, y: m.upright * 0.5 } },
      { partTag: ribTag, label: 'rib', front: { x: m.W * 0.5, y: m.railTop + (m.ribBows[midIdx] ?? m.T) * 0.65 }, plan: { x: m.W * 0.5, y: m.D * 0.5 } },
    );
    if (m.led) {
      anchors.push({ partTag: ledTag, label: 'led', front: { x: m.W * 0.72, y: m.railTop + m.T * 0.4 } });
    }
    return { plan, front, side, sectionLoops, anchors };
  }

  // Biomorphic Monolithic Shell
  const shellTag = tagFor(/shell/i, 'P01');
  const ledTag = tagFor(/led/i, 'P02');
  const crest = (u: number) => (1 - Math.cos(Math.PI * (u < m.peak ? u / m.peak : (1 - u) / (1 - m.peak)))) / 2;
  const roof = (offset: number): Path2 => {
    const arc = (sideSign: number) =>
      sample(12, (u) => {
        const angle = Math.PI * (sideSign < 0 ? 1 - u / 2 : (1 - u) / 2);
        return [
          m.W / 2 + sideSign * m.a + (m.radius + offset) * Math.cos(angle),
          m.shoulder + (m.radius + offset) * Math.sin(angle),
        ];
      });
    const middle = sample(8, (u) => [
      m.W / 2 - m.a + 2 * m.a * m.peak * u,
      m.H - m.wave - m.T + offset + m.wave * crest(m.peak * u),
    ]);
    const end = sample(8, (u) => [
      m.W / 2 - m.a + 2 * m.a * (m.peak + (1 - m.peak) * u),
      m.H - m.wave - m.T + offset + m.wave * crest(m.peak + (1 - m.peak) * u),
    ]);
    return [...arc(-1), ...middle.slice(1), ...end.slice(1), ...arc(1).slice(1)];
  };

  const frontOutline: Path2 = [[0, 0], [m.T, 0], ...roof(0), [m.W - m.T, 0], [m.W, 0], ...roof(m.T).reverse()];
  front.push(...closedPolyEdges(frontOutline, shellTag));

  const depthAt = (u: number) => m.D - m.taper * (1 - crest(u));
  const frontEdge = sample(12, (u) => [m.W * u * m.peak, m.D - depthAt(u * m.peak)]).concat(
    sample(12, (u) => [
      m.W * (m.peak + u * (1 - m.peak)),
      m.D - depthAt(m.peak + u * (1 - m.peak)),
    ]).slice(1),
  );
  const topOutline: Path2 = [[0, m.D], ...frontEdge, [m.W, m.D]];
  plan.push(...closedPolyEdges(topOutline, shellTag));

  if (m.oculusDiameterMm > 0) {
    const oculusR = m.oculusDiameterMm / 2;
    const oculusPlanY = m.D - m.oculusCenterY;
    const oculusPts = sample(24, (u) => [
      m.W / 2 + oculusR * Math.cos(u * Math.PI * 2),
      oculusPlanY + oculusR * Math.sin(u * Math.PI * 2),
    ]).slice(0, -1);
    plan.push(...closedPolyEdges(oculusPts, shellTag));
    if (m.ringLed) {
      const ringOuterPts = sample(24, (u) => [
        m.W / 2 + (oculusR + 10) * Math.cos(u * Math.PI * 2),
        oculusPlanY + (oculusR + 10) * Math.sin(u * Math.PI * 2),
      ]).slice(0, -1);
      plan.push(...closedPolyEdges(ringOuterPts, ledTag));
    }
  }

  side.push(...rectEdges(0, 0, m.D, m.H, shellTag));
  side.push({ ax: 0, ay: m.H - m.T, bx: m.D, by: m.H - m.T, hidden: true, partTag: shellTag });
  sectionLoops.push({
    points: [
      { x: 0, y: m.H - m.T },
      { x: m.D, y: m.H - m.T },
      { x: m.D, y: m.H },
      { x: 0, y: m.H },
    ],
    partTag: shellTag,
    materialCode: 'SOLID_SURFACE_IVORY',
    hatchPattern: 'ANSI37',
  });

  if (m.led) {
    const strip: Path2 = [...roof(-14), ...roof(0).reverse()];
    front.push(...closedPolyEdges(strip, ledTag));
    const setBack = mm(depthAt(0) - 60);
    side.push(...rectEdges(setBack - 16, m.shoulder, 16, m.H - m.T - m.shoulder, ledTag));
  }

  anchors.push({ partTag: shellTag, label: 'continuous_shell', front: { x: m.W * 0.25, y: m.H - m.T * 0.5 }, plan: { x: m.W * 0.5, y: m.D * 0.5 } });
  if (m.led) {
    anchors.push({ partTag: ledTag, label: 'cove_led', front: { x: m.W * 0.72, y: m.H - m.wave - m.T - 8 } });
  }
  return { plan, front, side, sectionLoops, anchors };
}

/** Concise ASCII specification callout lines for J-10x and IE-10x CAD detail sheets. */
export function buildStructureAddonSpecLines(
  addon: StructureAddonMetadata,
  manifest?: FabricationAssemblyManifest,
): string[] {
  const m = resolveStructureMetrics(addon, manifest);
  const { face, offsetXmm: dx, offsetYmm: dy, offsetZmm: dz } = addon.mount;
  const mountStr = `MOUNT: ${face.toUpperCase()} (X:${Math.round(dx)} Y:${Math.round(dy)} Z:${Math.round(dz)} mm)`;

  if (m.kind === 'canopy') {
    const supLabel = m.support === 2 ? 'BOTH SIDES (4 POSTS)' : m.support === 0 ? 'LEFT ONLY (2 POSTS)' : 'RIGHT ONLY (2 POSTS)';
    const ribCrownMm = Math.round(m.H - m.railTop);
    const lines = [
      `CANOPY SPEC: ${m.W}x${m.H}x${m.D} mm | ${mountStr}`,
      `RIBS: ${m.ribs} PCS GLULAM OAK (${m.T}mm THK, ${m.ribSpacingMm}mm O.C.) | CLEAR HEADROOM: ${Math.round(m.upright)}mm`,
      `FRAME: 2 RAILS (${m.W}mm L x ${m.post}mm D x ${m.T}mm H) + ${supLabel} (${m.post}x${m.post}mm) | LED: ${m.led ? `${m.ledLinearM.toFixed(2)} lm (2700K)` : 'NONE'}`,
      `HEIGHT STACK: ${Math.round(m.upright)}mm CLR + ${m.T}mm RAIL H + ${ribCrownMm}mm RIB CROWN = ${m.H}mm`,
    ];
    if (m.upright < 2100) {
      lines.push(`WARNING: CLEAR HEADROOM ${Math.round(m.upright)}mm IS BELOW 2100mm MINIMUM`);
    }
    if (manifest?.booleanApproximate) {
      lines.push('ADVISORY: APPROXIMATE BOOLEAN FALLBACK REPORTED BY CAD WORKER');
    }
    return lines;
  }

  const lines = [
    `SHELL SPEC: ${m.W}x${m.H}x${m.D} mm | ${mountStr}`,
    `PROFILE: ${m.T}mm SOLID SURFACE | WAVE: ${m.wave}mm | SHOULDER R${m.radius}mm | TROUGH CLR: ${m.troughHeadroomMm}mm`,
    `AREA: ${m.footprintAreaM2.toFixed(2)}m2 PLAN / ${m.surfaceAreaM2.toFixed(2)}m2 SURF | OCULUS: ${m.oculusDiameterMm > 0 ? `DIA ${m.oculusDiameterMm}mm${m.ringLed ? ' + RING LED' : ''}` : 'NONE'} | LED: ${m.led ? `${m.totalLedLinearM.toFixed(2)} lm` : 'NONE'}`,
  ];
  if (manifest?.booleanApproximate) {
    lines.push('ADVISORY: APPROXIMATE BOOLEAN FALLBACK REPORTED BY CAD WORKER');
  }
  return lines;
}

export interface StructureAddonBoqRow {
  id: string;
  nodeId: string;
  hostId: string;
  code: string;
  division: 'joinery';
  category: string;
  brand: string;
  model: string;
  description: string;
  qty: number;
  unit: 'Nos' | 'Sqm' | 'Lm';
  rate: number;
  amount: number;
  basis: string;
  dimensionsMm: string;
  leadTimeDays: number;
  finishes: { role: string; code: string; name: string; hex: string }[];
  tagKeys: string[];
  metrics: ResolvedStructureMetrics;
}

/**
 * Generates deterministic Division 2 (Custom Joinery) BOQ line items for every
 * visible saved Structure Add-on in a Pascal scene without duplicating or stripping
 * the parent wall or host furniture item.
 */
export function buildStructureAddonBoqRows(
  rawNodes: Record<string, unknown> | undefined | null,
): StructureAddonBoqRow[] {
  const rows: StructureAddonBoqRow[] = [];
  if (!rawNodes || typeof rawNodes !== 'object') return rows;

  for (const [id, raw] of Object.entries(rawNodes)) {
    const node = raw as Record<string, unknown> | undefined;
    if (!node || node.type !== 'item' || node.visible === false) continue;
    const meta = (node.metadata && typeof node.metadata === 'object' ? node.metadata : {}) as Record<string, unknown>;
    if (meta.hidden === true || meta.isGuide === true) continue;
    const addon = extractStructureAddonMetadata(node);
    if (!addon) continue;

    const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
    const manifest = sculta?.manifest;
    const m = resolveStructureMetrics(addon, manifest);
    const nodeId = typeof node.id === 'string' && node.id ? node.id : id;
    const nodeName = String(node.name || manifest?.name || (m.kind === 'canopy' ? 'Parametric Ribbed Canopy' : 'Biomorphic Monolithic Shell'));
    const dimsStr = `${m.W}x${m.D}x${m.H}mm`;

    if (m.kind === 'canopy') {
      const rate = Math.max(850, Math.round((m.ribLinearM * 42 + m.frameLinearM * 55) / 5) * 5);
      rows.push({
        id: `std_FAB-CNP_${nodeId}`,
        nodeId,
        hostId: addon.hostId,
        code: 'FAB-CNP',
        division: 'joinery',
        category: 'Architectural Timber Canopy',
        brand: 'Custom Fabrication',
        model: nodeName,
        description: `${nodeName} (${m.W}×${m.D}×${m.H} mm): ${m.ribs} curved Glulam White Oak ribs (${m.T} mm thick, ${m.ribSpacingMm} mm o.c., ${m.ribLinearM.toFixed(1)} lm), 2 rails (${m.W} mm L × ${m.post} mm D × ${m.T} mm H) & ${m.postCount} posts (${m.post}×${m.post}×${Math.round(m.upright)} mm, ${m.frameLinearM.toFixed(1)} lm), ${addon.mount.face}-mounted${m.upright < 2100 ? ` [LOW HEADROOM: ${Math.round(m.upright)} mm < 2100 mm]` : ''}.`,
        qty: 1,
        unit: 'Nos',
        rate,
        amount: rate,
        basis: `${m.ribs} ribs (${m.ribLinearM.toFixed(1)} lm) + ${m.railCount} rails & ${m.postCount} posts (${m.frameLinearM.toFixed(1)} lm), clear headroom ${Math.round(m.upright)} mm`,
        dimensionsMm: dimsStr,
        leadTimeDays: 24,
        finishes: [
          { role: 'Ribs & Frame', code: 'GLULAM_OAK', name: 'Glulam White Oak Timber', hex: '#BA7A47' },
          { role: 'Fixings', code: 'RAL 9005', name: 'Concealed Structural Brackets', hex: '#191A1C' },
        ],
        tagKeys: [`node:${nodeId}`, `type:${nodeId}`],
        metrics: m,
      });

      if (m.led && m.ledLinearM > 0) {
        const ledRate = 38;
        rows.push({
          id: `std_FAB-LED_${nodeId}`,
          nodeId,
          hostId: addon.hostId,
          code: 'FAB-LED',
          division: 'joinery',
          category: 'Integrated Architectural Lighting',
          brand: 'Custom Fabrication',
          model: `${nodeName} — Recessed Warm LED Strip`,
          description: `2700K warm recessed linear LED strip with opal diffuser & driver integrated along ${m.ribs} curved canopy ribs (${m.ledLinearM.toFixed(2)} lm total).`,
          qty: m.ledLinearM,
          unit: 'Lm',
          rate: ledRate,
          amount: r2(m.ledLinearM * ledRate),
          basis: `${m.ribs} curved rib LED runs totalling ${m.ledLinearM.toFixed(2)} lm`,
          dimensionsMm: `12x7mm profile`,
          leadTimeDays: 14,
          finishes: [{ role: 'Lighting', code: 'LED_WARM_2700K', name: '2700K Warm Linear LED + Opal Diffuser', hex: '#FFE094' }],
          tagKeys: [`node:${nodeId}`],
          metrics: m,
        });
      }
      continue;
    }

    // Biomorphic Monolithic Shell
    const shellRate = Math.max(165, Math.round((140 + m.T * 0.45) / 5) * 5);
    rows.push({
      id: `std_FAB-SHL_${nodeId}`,
      nodeId,
      hostId: addon.hostId,
      code: 'FAB-SHL',
      division: 'joinery',
      category: 'Architectural Monolithic Shell',
      brand: 'Custom Fabrication',
      model: nodeName,
      description: `${nodeName} (${m.W}×${m.D}×${m.H} mm): thermoformed ${m.T} mm Ivory Solid Surface monolithic shell, ${m.footprintAreaM2.toFixed(2)} m² plan footprint (${m.surfaceAreaM2.toFixed(2)} m² developed surface), wave amplitude ${m.wave} mm, shoulder R${m.radius} mm${m.oculusDiameterMm > 0 ? `, Ø${m.oculusDiameterMm} mm skylight oculus` : ''}, ${addon.mount.face}-mounted.`,
      qty: m.surfaceAreaM2,
      unit: 'Sqm',
      rate: shellRate,
      amount: r2(m.surfaceAreaM2 * shellRate),
      basis: `${m.surfaceAreaM2.toFixed(2)} m² shell surface (${m.footprintAreaM2.toFixed(2)} m² footprint), ${m.T} mm thick${m.oculusDiameterMm > 0 ? `, Ø${m.oculusDiameterMm} mm oculus` : ''}`,
      dimensionsMm: dimsStr,
      leadTimeDays: 28,
      finishes: [
        { role: 'Monolithic Shell', code: 'SOLID_SURFACE_IVORY', name: 'Thermoformed Ivory Solid Surface', hex: '#F0EBE0' },
      ],
      tagKeys: [`node:${nodeId}`, `type:${nodeId}`],
      metrics: m,
    });

    if (m.oculusDiameterMm > 0) {
      const oculusRate = Math.max(180, Math.round((m.oculusDiameterMm * 0.65) / 5) * 5);
      rows.push({
        id: `std_FAB-OCL_${nodeId}`,
        nodeId,
        hostId: addon.hostId,
        code: 'FAB-OCL',
        division: 'joinery',
        category: 'Architectural Skylight Oculus',
        brand: 'Custom Fabrication',
        model: `${nodeName} — Ø${m.oculusDiameterMm} mm Skylight Oculus`,
        description: `CNC-machined Ø${m.oculusDiameterMm} mm circular skylight oculus aperture with flush perimeter trim ring & opal glazing diffuser.`,
        qty: 1,
        unit: 'Nos',
        rate: oculusRate,
        amount: oculusRate,
        basis: `1 circular oculus opening Ø${m.oculusDiameterMm} mm through ${m.T} mm shell crown`,
        dimensionsMm: `DIA ${m.oculusDiameterMm}mm`,
        leadTimeDays: 21,
        finishes: [{ role: 'Diffuser / Trim', code: 'ACRYLIC_OPAL_6MM', name: 'Opal Diffuser & Trim Ring', hex: '#F5F7FA' }],
        tagKeys: [`node:${nodeId}`],
        metrics: m,
      });
    }

    if (m.led && m.totalLedLinearM > 0) {
      const ledRate = 42;
      const ringNote = m.ringLed && m.oculusRingLedLinearM > 0
        ? ` + Ø${m.oculusDiameterMm} mm luminous oculus ring (${m.oculusRingLedLinearM.toFixed(2)} lm)`
        : '';
      rows.push({
        id: `std_FAB-LED_${nodeId}`,
        nodeId,
        hostId: addon.hostId,
        code: 'FAB-LED',
        division: 'joinery',
        category: 'Integrated Architectural Lighting',
        brand: 'Custom Fabrication',
        model: `${nodeName} — ${m.ringLed ? 'Interior Cove & Oculus Ring LED' : 'Interior Cove LED Strip'}`,
        description: `2700K flexible warm architectural cove LED strip & recessed channel following interior shell arch contour (${m.coveLedLinearM.toFixed(2)} lm)${ringNote} — ${m.totalLedLinearM.toFixed(2)} lm total.`,
        qty: m.totalLedLinearM,
        unit: 'Lm',
        rate: ledRate,
        amount: r2(m.totalLedLinearM * ledRate),
        basis: `Curved interior arch cove run ${m.coveLedLinearM.toFixed(2)} lm${ringNote}`,
        dimensionsMm: `16x14mm cove`,
        leadTimeDays: 14,
        finishes: [{ role: 'Cove Lighting', code: 'LED_WARM_2700K', name: '2700K Warm Flexible Cove LED', hex: '#FFE094' }],
        tagKeys: [`node:${nodeId}`],
        metrics: m,
      });
    }
  }

  return rows;
}

export interface FeatureWallBoqRow {
  id: string;
  nodeId: string;
  hostId?: string;
  code: 'FAB-MED' | 'FAB-BOT';
  division: 'joinery';
  category: string;
  brand: string;
  model: string;
  description: string;
  qty: number;
  unit: 'Nos' | 'Set';
  rate: number;
  amount: number;
  basis: string;
  dimensionsMm: string;
  leadTimeDays: number;
  finishes: { role: string; code: string; name: string; hex: string }[];
  tagKeys: string[];
}

/**
 * Generates deterministic Division 2 BOQ takeoff rows for saved Sculta feature
 * walls carrying circular medallions (`circle`) and/or `ALU_BRONZE_PVD` organic
 * botanical appliqués (`branch` / `leaf`), without duplicating or altering parent
 * wall paint/length or Track 1 Structure Add-on rows.
 */
export function buildBotanicalFeatureWallBoqRows(
  rawNodes: Record<string, unknown> | undefined | null,
): FeatureWallBoqRow[] {
  const rows: FeatureWallBoqRow[] = [];
  if (!rawNodes || typeof rawNodes !== 'object') return rows;

  for (const [id, raw] of Object.entries(rawNodes)) {
    const node = raw as Record<string, unknown> | undefined;
    if (!node || node.type !== 'item' || node.visible === false) continue;
    if (extractStructureAddonMetadata(node)) continue;
    const meta = (node.metadata && typeof node.metadata === 'object' ? node.metadata : undefined) as
      | { hidden?: boolean; isGuide?: boolean; scultaAssembly?: ScultaAssemblyMetadata }
      | undefined;
    if (meta?.hidden === true || meta?.isGuide === true) continue;
    const sculta = meta?.scultaAssembly;
    const nodeId = typeof node.id === 'string' && node.id ? node.id : id;
    const photoWall = sculta?.photoWall as
      | {
          circle?: { rx?: number; ry?: number; depth?: number };
          shapes?: { kind?: 'branch' | 'leaf'; motif?: number }[];
        }
      | undefined;
    if (!sculta || !photoWall) continue;

    const hostId =
      typeof node.wallId === 'string'
        ? node.wallId
        : sculta.hostWallContext?.wallId;
    const nodeName =
      (typeof node.name === 'string' && node.name.trim()) ||
      sculta.manifest?.name ||
      'Feature Wall Appliqué';
    const params = sculta.params ?? {};
    const hostW = sculta.hostWallContext?.wallLengthMm ?? sculta.manifest?.overallMm?.[0] ?? 3000;
    const hostH = sculta.hostWallContext?.wallHeightMm ?? sculta.manifest?.overallMm?.[2] ?? 2800;

    if (photoWall.circle) {
      const diameterMm = Math.round(
        Number.isFinite(params.diameter)
          ? params.diameter!
          : 2 * Math.min((photoWall.circle.rx ?? 0.18) * hostW, (photoWall.circle.ry ?? 0.18) * hostH),
      );
      const discDepthMm = Math.round(
        Number.isFinite(params.discDepth)
          ? params.discDepth!
          : 14 + 28 * (photoWall.circle.depth ?? 0.5),
      );
      const medRate = Math.max(240, Math.round((160 + (diameterMm / 1000) * 280) / 5) * 5);
      rows.push({
        id: `std_FAB-MED_${nodeId}`,
        nodeId,
        hostId,
        code: 'FAB-MED',
        division: 'joinery',
        category: 'Feature Wall Medallion & Relief',
        brand: 'Custom Fabrication',
        model: `${nodeName} — Ø${diameterMm} mm Medallion Disc`,
        description: `Architectural CNC-profiled circular gypsum medallion disc (Ø${diameterMm} × ${discDepthMm} mm depth) mounted flush on host wall.`,
        qty: 1,
        unit: 'Nos',
        rate: medRate,
        amount: medRate,
        basis: `1 circular medallion disc Ø${diameterMm} mm × ${discDepthMm} mm`,
        dimensionsMm: `DIA ${diameterMm}x${discDepthMm}mm`,
        leadTimeDays: 18,
        finishes: [
          { role: 'Medallion Disc', code: 'GYPSUM_BOARD_15MM', name: 'Architectural Gypsum Relief (Paint Grade)', hex: '#E8E3D9' },
        ],
        tagKeys: [`node:${nodeId}`, `type:${nodeId}`],
      });
    }

    const shapes = Array.isArray(photoWall.shapes) ? photoWall.shapes : [];
    const branches = shapes.filter((s) => s.kind === 'branch');
    const leaves = shapes.filter((s) => s.kind === 'leaf');
    const totalOrganic = branches.length + leaves.length;
    if (totalOrganic > 0) {
      const motifGroups = new Set(
        shapes.filter((s) => s.kind && s.motif !== undefined).map((s) => s.motif!),
      );
      const motifDepthMm = Math.round(Number.isFinite(params.motifDepth) ? params.motifDepth! : 5);
      const botRate = Math.max(320, Math.round((220 + branches.length * 45 + leaves.length * 14) / 5) * 5);
      rows.push({
        id: `std_FAB-BOT_${nodeId}`,
        nodeId,
        hostId,
        code: 'FAB-BOT',
        division: 'joinery',
        category: 'Botanical Metal Wall Appliqués',
        brand: 'Custom Fabrication',
        model: `${nodeName} — Brushed Bronze Botanical Appliqués`,
        description: `CNC-cut Brushed Bronze PVD aluminium botanical wall appliqué set: ${branches.length} ${branches.length === 1 ? 'branch' : 'branches'} & ${leaves.length} ${leaves.length === 1 ? 'leaf' : 'leaves'} (${motifGroups.size || 1} motif ${motifGroups.size === 1 ? 'group' : 'groups'}), ${motifDepthMm} mm relief projection.`,
        qty: 1,
        unit: 'Set',
        rate: botRate,
        amount: botRate,
        basis: `${totalOrganic} CNC-profiled bronze botanical appliqués (${branches.length} branches, ${leaves.length} leaves, ${motifDepthMm} mm projection)`,
        dimensionsMm: `${totalOrganic} pcs · ${motifDepthMm}mm relief`,
        leadTimeDays: 21,
        finishes: [
          { role: 'Botanical Appliqués', code: 'ALU_BRONZE_PVD', name: 'Brushed Bronze PVD Aluminium', hex: '#9A7B4F' },
        ],
        tagKeys: [`node:${nodeId}`],
      });
    }
  }

  return rows;
}

/**
 * Projects a saved Sculta `photoWall` recipe (medallion disc, botanical branch/leaf
 * silhouettes, fluted panels, custom outlines) into clean 2D front/plan/side CAD
 * edges so IE-10x and J-10x sheets display the actual artwork silhouette instead of
 * a blank bounding box.
 */
export function buildPhotoWallProjectedViews(
  photoWall: Record<string, unknown>,
  hostWall?: { wallLengthMm?: number; wallHeightMm?: number } | null,
  manifest?: FabricationAssemblyManifest,
  params?: Record<string, number>,
): AssemblyProjectedViews | undefined {
  const pw = photoWall as {
    panels?: { left: number; right: number; top: number; bottom: number; slats?: number; horizontal?: boolean }[];
    circle?: { x: number; y: number; rx: number; ry: number };
    shapes?: { kind?: 'branch' | 'leaf'; points?: [number, number][] }[];
  };
  const W = hostWall?.wallLengthMm && hostWall.wallLengthMm > 0
    ? hostWall.wallLengthMm
    : (manifest?.overallMm?.[0] ?? 3000);
  const H = hostWall?.wallHeightMm && hostWall.wallHeightMm > 0
    ? hostWall.wallHeightMm
    : (manifest?.overallMm?.[2] ?? 2800);
  const D = Math.max(20, manifest?.overallMm?.[1] ?? 40);

  const rawEdges: { ax: number; ay: number; bx: number; by: number; partTag?: string }[] = [];
  const rawAnchors: { partTag: string; label: string; x: number; y: number }[] = [];

  const tagFor = (match: RegExp, fallback: string) =>
    manifest?.parts.find((p) => match.test(p.name) || match.test(p.role))?.partTag ?? fallback;

  const pushClosed = (pts: readonly Point2[], partTag?: string) => {
    if (pts.length < 3) return;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.25) continue;
      rawEdges.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1], partTag });
    }
  };

  if (Array.isArray(pw.panels)) {
    const panelTag = tagFor(/panel|slat/i, 'P01');
    for (const p of pw.panels) {
      if (![p.left, p.right, p.top, p.bottom].every(Number.isFinite)) continue;
      const x0 = p.left * W;
      const x1 = p.right * W;
      const z0 = (1 - p.bottom) * H;
      const z1 = (1 - p.top) * H;
      pushClosed([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], panelTag);
      const slats = Math.min(40, Math.max(0, Math.round(p.slats ?? 0)));
      if (slats > 1) {
        const step = (p.horizontal ? z1 - z0 : x1 - x0) / slats;
        for (let k = 1; k < slats; k++) {
          if (p.horizontal) {
            rawEdges.push({ ax: x0, ay: z0 + k * step, bx: x1, by: z0 + k * step, partTag: panelTag });
          } else {
            rawEdges.push({ ax: x0 + k * step, ay: z0, bx: x0 + k * step, by: z1, partTag: panelTag });
          }
        }
      }
    }
  }

  if (pw.circle && [pw.circle.x, pw.circle.y, pw.circle.rx, pw.circle.ry].every(Number.isFinite)) {
    const discTag = tagFor(/medallion/i, 'P01');
    const cx = pw.circle.x * W;
    const cz = (1 - pw.circle.y) * H;
    const r =
      params && Number.isFinite(params.diameter) && params.diameter > 0
        ? params.diameter / 2
        : Math.min(pw.circle.rx * W, pw.circle.ry * H);
    const circlePts = sample(48, (u) => [
      cx + r * Math.cos(u * Math.PI * 2),
      cz + r * Math.sin(u * Math.PI * 2),
    ]).slice(0, -1);
    pushClosed(circlePts, discTag);
    rawAnchors.push({ partTag: discTag, label: 'medallion_disk', x: cx, y: cz });
  }

  if (Array.isArray(pw.shapes)) {
    const branchParts = manifest?.parts.filter((p) => /branch/i.test(p.name)) ?? [];
    const leafParts = manifest?.parts.filter((p) => /leaf/i.test(p.name)) ?? [];
    const customTag = tagFor(/custom/i, 'P01');
    let bIdx = 0;
    let lIdx = 0;
    for (const s of pw.shapes) {
      if (!Array.isArray(s.points) || s.points.length < 3) continue;
      const pts: Point2[] = s.points.map(([u, v]) => [u * W, (1 - v) * H]);
      const tag =
        s.kind === 'branch'
          ? (branchParts[bIdx++]?.partTag ?? branchParts[0]?.partTag ?? customTag)
          : s.kind === 'leaf'
            ? (leafParts[lIdx++]?.partTag ?? leafParts[0]?.partTag ?? customTag)
            : customTag;
      pushClosed(pts, tag);
      if (rawAnchors.length < 16) {
        const cx = pts.reduce((acc, p) => acc + p[0], 0) / pts.length;
        const cz = pts.reduce((acc, p) => acc + p[1], 0) / pts.length;
        if (!rawAnchors.some((a) => a.partTag === tag)) {
          rawAnchors.push({ partTag: tag, label: s.kind ?? 'custom', x: cx, y: cz });
        }
      }
    }
  }

  if (!rawEdges.length) return undefined;

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const e of rawEdges) {
    minX = Math.min(minX, e.ax, e.bx);
    maxX = Math.max(maxX, e.ax, e.bx);
    minZ = Math.min(minZ, e.ay, e.by);
    maxZ = Math.max(maxZ, e.ay, e.by);
  }
  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  const targetW = manifest?.overallMm?.[0] && manifest.overallMm[0] > 10 ? manifest.overallMm[0] : spanX;
  const targetH = manifest?.overallMm?.[2] && manifest.overallMm[2] > 10 ? manifest.overallMm[2] : spanZ;
  const sx = targetW / spanX;
  const sz = targetH / spanZ;

  const front: ProjectedEdge2D[] = rawEdges.map((e) => ({
    ax: mm((e.ax - minX) * sx),
    ay: mm((e.ay - minZ) * sz),
    bx: mm((e.bx - minX) * sx),
    by: mm((e.by - minZ) * sz),
    hidden: false,
    ...(e.partTag ? { partTag: e.partTag } : {}),
  }));
  const plan = rectEdges(0, 0, targetW, D);
  const side = rectEdges(0, 0, D, targetH);
  const anchors: ProjectedPartAnchor2D[] = rawAnchors.map((a) => ({
    partTag: a.partTag,
    label: a.label,
    front: { x: mm((a.x - minX) * sx), y: mm((a.y - minZ) * sz) },
  }));
  return { plan, front, side, sectionLoops: [], anchors };
}

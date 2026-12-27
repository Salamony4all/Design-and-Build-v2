// Pure-TypeScript, Vercel-safe Step-by-Step Subtractive Staged Clay CAD Compiler.
// Builds pure architectural clay shop-drawing B-Rep assemblies sequentially:
//   Stage 1: Slab
//   Stage 2: Walls, Slat Screens & Columns
//   Stage 3: Openings (notched floor doors/arches, interior window holes; per-wall revert)
//   Stage 4: Overhead & Canopy (gantry, wave_sheet + ribs, fascia, stepped, rings, skylight)
//   Stage 5: Items & Joinery (floating TVs, rect/polygon counters, kiosks, planters, furniture)
//
// Zero heavy dependencies; zero noisy photo colors or UV decals.

import { z } from 'zod';
import { cleanPolygonCCW } from './spec-to-sculta';
import { fmtPolyRound, fmtPts3Round } from './booth-sculta-helpers';
import { BoothLibraryFurnitureSchema, type BoothLibraryFurnitureItem } from './clean-cad-booth';
import type { BoothReconstructionSpec } from './deterministic-booth-scene';

const Pt2Schema = z.tuple([z.number().finite(), z.number().finite()]);
const Pt3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const Box2Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const StagedClayOpeningSchema = z.object({
  wallId: z.string().min(1).max(48),
  kind: z.enum(['door', 'arch', 'window']),
  u0Mm: z.number().finite(),
  u1Mm: z.number().finite(),
  zBotMm: z.number().finite(),
  zTopMm: z.number().finite(),
  archRiseMm: z.number().finite().min(0).default(0),
});

export const StagedClayPartSchema = z.object({
  id: z.string().min(1).max(48),
  role: z.enum([
    'canopy',
    'wave_canopy',
    'swept_rib',
    'wall',
    'slat_screen',
    'column',
    'counter',
    'tv_enclosure',
    'kiosk',
    'planter',
    'ring',
  ]),
  geometry: z.enum(['box', 'polygon', 'slat_array', 'ring', 'wave_sheet', 'rib_profile']),
  boxMm: Box2Schema.optional(),
  polygonMm: z.array(Pt2Schema).min(3).max(48).optional(),
  grid3d: z.array(z.array(Pt3Schema).min(3).max(15)).min(3).max(15).optional(),
  xMm: z.number().finite().optional(),
  profileYZ: z.array(Pt2Schema).min(4).max(48).optional(),
  cutoutCenterMm: Pt2Schema.optional(),
  cutoutRadiusMm: z.number().finite().min(160).max(2000).optional(),
  cxMm: z.number().finite().optional(),
  cyMm: z.number().finite().optional(),
  outerRadiusMm: z.number().finite().min(300).max(4800).optional(),
  thicknessMm: z.number().finite().min(48).max(400).optional(),
  zBottomMm: z.number().finite(),
  zTopMm: z.number().finite(),
  slatCount: z.number().int().min(3).max(24).optional(),
  slatAxis: z.enum(['x', 'y']).optional(),
});

export const StagedClayCadSchema = z.object({
  archetype: z.enum(['manhattan', 'organic']),
  dominantAngleDeg: z.number().finite().default(0),
  orthoFraction: z.number().finite().min(0).max(1).default(0.5),
  overallMm: z.object({
    W: z.number().finite().min(800).max(20000),
    D: z.number().finite().min(800).max(20000),
    H: z.number().finite().min(1200).max(8000),
  }),
  stages: z.object({
    slab: z.object({
      polygonMm: z.array(Pt2Schema).min(3).max(48),
      heightMm: z.number().finite().min(40).max(220).default(90),
    }),
    walls: z.array(StagedClayPartSchema).max(24).default([]),
    openings: z.array(StagedClayOpeningSchema).max(24).default([]),
    overhead: z.array(StagedClayPartSchema).max(16).default([]),
    items: z.array(StagedClayPartSchema).max(16).default([]),
    furniture: z.array(BoothLibraryFurnitureSchema).max(12).default([]),
  }),
});

export type StagedClayOpening = z.infer<typeof StagedClayOpeningSchema>;
export type StagedClayPart = z.infer<typeof StagedClayPartSchema>;
export type StagedClayCad = z.infer<typeof StagedClayCadSchema>;

export type ClayStageKey = 'slab' | 'walls' | 'openings' | 'overhead' | 'items';

export interface StagedClayLogEntry {
  stage: ClayStageKey;
  label: string;
  partCount: number;
  clashCount: number;
  verified: boolean;
  note?: string;
}

export interface StagedClayCheckResult {
  ok: boolean;
  clashCount: number;
  verified?: boolean;
  contacts: Array<{ a: string; b: string; kind: string; allowedJoint?: boolean }>;
  unsupportedParts?: string[];
  error?: string;
}

// Pure architectural studio clay palette (zero noisy photo colors)
export const CLAY_PALETTE = {
  SLAB_TOP: [0.80, 0.79, 0.77] as const,
  SLAB_SKIRT: [0.62, 0.61, 0.59] as const,
  WALL: [0.91, 0.90, 0.88] as const,
  SLAT: [0.82, 0.80, 0.77] as const,
  COLUMN: [0.74, 0.73, 0.71] as const,
  CANOPY: [0.85, 0.84, 0.81] as const,
  RIB: [0.78, 0.76, 0.73] as const,
  COUNTER: [0.72, 0.71, 0.68] as const,
  DISPLAY: [0.54, 0.55, 0.57] as const,
  PLANTER: [0.68, 0.67, 0.64] as const,
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const roundMm = (v: number) => Math.round(v);
const fmtRgb = (c: readonly [number, number, number]) =>
  `[${c.map((v) => clamp(v, 0.03, 0.98).toFixed(3)).join(', ')}]`;
const clayMat = (rgb: readonly [number, number, number]) => `mat("plaster", color=${fmtRgb(rgb)})`;
const rectPoly = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [roundMm(x0), roundMm(y0)],
  [roundMm(x1), roundMm(y0)],
  [roundMm(x1), roundMm(y1)],
  [roundMm(x0), roundMm(y1)],
];
const fmtPoly = fmtPolyRound;
const fmtPts3 = fmtPts3Round;

function signedArea2(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return a;
}

function dedupeAdj(pts: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const p of pts) {
    const r: [number, number] = [roundMm(p[0]), roundMm(p[1])];
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== r[0] || prev[1] !== r[1]) out.push(r);
  }
  if (out.length > 1) {
    const f = out[0]!;
    const l = out[out.length - 1]!;
    if (f[0] === l[0] && f[1] === l[1]) out.pop();
  }
  return out;
}

function polyBounds(pts: [number, number][]) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, d: maxY - minY };
}

function circlePolyCW(cx: number, cy: number, r: number, segs = 20): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (-2 * Math.PI * i) / segs;
    pts.push([roundMm(cx + Math.cos(a) * r), roundMm(cy + Math.sin(a) * r)]);
  }
  return pts;
}

function boxesOverlapXY(
  a: [number, number, number, number],
  b: [number, number, number, number],
  pad = 0,
): boolean {
  return a[2] + pad > b[0] && a[0] - pad < b[2] && a[3] + pad > b[1] && a[1] - pad < b[3];
}

function trimBoxAgainst(
  target: [number, number, number, number],
  fixed: [number, number, number, number],
  gap = 2,
): [number, number, number, number] | null {
  if (!boxesOverlapXY(target, fixed, 0)) return target;
  const [x0, y0, x1, y1] = target;
  const candidates: Array<{ box: [number, number, number, number]; area: number }> = [];
  const tryPush = (bx0: number, by0: number, bx1: number, by1: number) => {
    if (bx1 - bx0 >= 48 && by1 - by0 >= 48) {
      candidates.push({ box: [bx0, by0, bx1, by1], area: (bx1 - bx0) * (by1 - by0) });
    }
  };
  tryPush(x0, y0, Math.min(x1, fixed[0] - gap), y1);
  tryPush(Math.max(x0, fixed[2] + gap), y0, x1, y1);
  tryPush(x0, y0, x1, Math.min(y1, fixed[1] - gap));
  tryPush(x0, Math.max(y0, fixed[3] + gap), x1, y1);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.area - a.area);
  return candidates[0]!.box;
}

/**
 * Generates a watertight Sculta B-Rep expression for a planar box wall with
 * genuine geometric openings:
 *  - Floor-touching `door` and `arch` openings are notched directly into the
 *    SINGLE CCW outer elevation polygon (avoids non-manifold edges at z = 0).
 *  - Interior `window` openings use strict CW `holes=[...]` clamped >= 100 mm
 *    inside outer edges and >= 120 mm from wall ends.
 */
export function buildWallElevationWithOpenings(
  box: [number, number, number, number],
  floorH: number,
  zTop: number,
  openings: StagedClayOpening[],
): { expr: string; outerUZ: [number, number][]; holesUZ: [number, number][][]; usedOpenings: number } {
  const [x0, y0, x1, y1] = box;
  const bw = x1 - x0;
  const bd = y1 - y0;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const isHoriz = bw >= bd;
  const L = roundMm(isHoriz ? bw : bd);
  const T = Math.max(48, roundMm(isHoriz ? bd : bw));
  const yaw = isHoriz ? 0 : 90;
  const Hw = Math.max(300, roundMm(zTop - floorH));
  const halfL = L / 2;

  // Separate & clamp floor notches (doors/arches) vs interior windows
  const rawNotches = openings
    .filter((o) => o.kind === 'door' || o.kind === 'arch')
    .map((o) => {
      const ul0 = roundMm(clamp(o.u0Mm - halfL, -halfL + 120, halfL - 620));
      const ul1 = roundMm(clamp(o.u1Mm - halfL, ul0 + 500, halfL - 120));
      const top = roundMm(clamp(o.zTopMm, 1200, Hw - 120));
      const rise =
        o.kind === 'arch'
          ? roundMm(clamp(o.archRiseMm, 130, Math.min((ul1 - ul0) * 0.5, top - 400)))
          : 0;
      return { ul0, ul1, top, kind: o.kind, rise };
    })
    .filter((n) => n.ul1 - n.ul0 >= 500 && n.top >= 1200 && n.top <= Hw - 120)
    .sort((a, b) => a.ul0 - b.ul0);

  const notches: typeof rawNotches = [];
  for (const n of rawNotches) {
    const prev = notches[notches.length - 1];
    if (prev && n.ul0 < prev.ul1 + 120) continue;
    notches.push(n);
  }

  const rawWindows = openings
    .filter((o) => o.kind === 'window')
    .map((o) => {
      const ul0 = roundMm(clamp(o.u0Mm - halfL, -halfL + 120, halfL - 620));
      const ul1 = roundMm(clamp(o.u1Mm - halfL, ul0 + 500, halfL - 120));
      const zb = roundMm(clamp(o.zBotMm, 100, Hw - 620));
      const zt = roundMm(clamp(o.zTopMm, zb + 500, Hw - 100));
      return { ul0, ul1, zb, zt };
    })
    .filter(
      (w) =>
        w.ul1 - w.ul0 >= 500 &&
        w.zt - w.zb >= 500 &&
        w.zb >= 100 &&
        w.zt <= Hw - 100 &&
        !notches.some((n) => !(w.ul1 + 100 <= n.ul0 || w.ul0 >= n.ul1 + 100)),
    )
    .sort((a, b) => a.ul0 - b.ul0);

  const windows: typeof rawWindows = [];
  for (const w of rawWindows) {
    const prev = windows[windows.length - 1];
    if (prev && w.ul0 < prev.ul1 + 120) continue;
    windows.push(w);
  }

  // Build CCW outer elevation polygon notched along floor for doors/arches
  const outerRaw: [number, number][] = [[-halfL, 0]];
  for (const n of notches) {
    outerRaw.push([n.ul0, 0]);
    if (n.kind === 'arch' && n.rise >= 130) {
      const jambH = Math.max(400, n.top - n.rise);
      const midU = (n.ul0 + n.ul1) / 2;
      const halfW = (n.ul1 - n.ul0) / 2;
      outerRaw.push([n.ul0, jambH]);
      // 7-point arch arc (5 interior points between left and right shoulders)
      for (let i = 1; i <= 5; i++) {
        const theta = Math.PI - (i * Math.PI) / 6;
        outerRaw.push([
          roundMm(midU + halfW * Math.cos(theta)),
          roundMm(jambH + n.rise * Math.sin(theta)),
        ]);
      }
      outerRaw.push([n.ul1, jambH]);
    } else {
      outerRaw.push([n.ul0, n.top]);
      outerRaw.push([n.ul1, n.top]);
    }
    outerRaw.push([n.ul1, 0]);
  }
  outerRaw.push([halfL, 0], [halfL, Hw], [-halfL, Hw]);

  const outerUZ = dedupeAdj(outerRaw);
  if (signedArea2(outerUZ) < 0) outerUZ.reverse();

  // Build CW interior window holes
  const holesUZ: [number, number][][] = windows.map((w) => {
    const h: [number, number][] = [
      [w.ul0, w.zb],
      [w.ul0, w.zt],
      [w.ul1, w.zt],
      [w.ul1, w.zb],
    ];
    if (signedArea2(h) > 0) h.reverse();
    return h;
  });

  const holeClause = holesUZ.length > 0 ? `, holes=[${holesUZ.map(fmtPoly).join(', ')}]` : '';
  const halfT = roundMm(T / 2);
  const expr = `extrude2d(${fmtPoly(outerUZ)}, ${-halfT}, ${halfT}${holeClause}) | rot(90, 0, ${yaw}) | move(${roundMm(cx)}, ${roundMm(cy)}, 0) | align(z, min, ${roundMm(floorH)})`;
  return { expr, outerUZ, holesUZ, usedOpenings: notches.length + windows.length };
}

export interface CompileStagedClayOptions {
  title?: string;
  includeWalls?: boolean;
  includeOpenings?: boolean;
  includeOverhead?: boolean;
  includeItems?: boolean;
  revertedWallIds?: Set<string>;
  skipItemIds?: Set<string>;
}

export interface CompiledStagedClay {
  script: string;
  params: { W: number; D: number; H: number };
  sceneSpec: BoothReconstructionSpec;
  furniture: BoothLibraryFurnitureItem[];
  partOwners: Map<string, string>;
  openingsApplied: number;
}

/**
 * Compiles a subset of stages (1..N) of a `StagedClayCad` into a pure-clay
 * Sculta B-Rep script.
 */
export function compileStagedClayToSculta(
  clay: StagedClayCad,
  opts?: CompileStagedClayOptions,
): CompiledStagedClay {
  const includeWalls = opts?.includeWalls ?? true;
  const includeOpenings = opts?.includeOpenings ?? true;
  const includeOverhead = opts?.includeOverhead ?? true;
  const includeItems = opts?.includeItems ?? true;
  const revertedWallIds = opts?.revertedWallIds ?? new Set<string>();
  const skipItemIds = opts?.skipItemIds ?? new Set<string>();

  const floorH = roundMm(clamp(clay.stages.slab.heightMm, 60, 140));
  const title =
    (opts?.title || 'Staged Clay CAD Booth').replace(/[^\w\s-]/g, '').trim() ||
    'Staged Clay CAD Booth';

  const cleanFloor = cleanPolygonCCW(clay.stages.slab.polygonMm);
  const flPts: [number, number][] =
    cleanFloor.length >= 3
      ? cleanFloor.map(([x, y]) => [roundMm(x), roundMm(y)])
      : rectPoly(
          -clay.overallMm.W / 2,
          -clay.overallMm.D / 2,
          clay.overallMm.W / 2,
          clay.overallMm.D / 2,
        );
  const flB = polyBounds(flPts);

  const canopyParts = clay.stages.overhead.filter(
    (p) => p.role === 'canopy' || p.role === 'ring' || p.role === 'wave_canopy',
  );
  const canopyZs = canopyParts.map((p) => roundMm(p.zBottomMm));
  const hasSteppedCanopy =
    clay.archetype === 'manhattan' &&
    canopyParts.length >= 2 &&
    Math.max(...canopyZs) - Math.min(...canopyZs) > 300;
  const rawCanopyZ = canopyZs.length
    ? Math.min(...canopyZs)
    : Math.max(2400, roundMm(clay.overallMm.H - 420));
  const canopyZBot = roundMm(
    clamp(rawCanopyZ, floorH + 1900, Math.max(floorH + 2000, roundMm(clay.overallMm.H - 220))),
  );
  const canopyZTop = roundMm(Math.max(canopyZBot + 240, clay.overallMm.H));

  const W = roundMm(Math.max(clay.overallMm.W, flB.w));
  const D = roundMm(Math.max(clay.overallMm.D, flB.d));
  const H = roundMm(Math.max(clay.overallMm.H, canopyZTop));

  const partOwners = new Map<string, string>();
  const usedNames = new Set<string>();
  const uniq = (raw: string) => {
    const base =
      raw
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24) || 'part';
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    let k = 2;
    while (usedNames.has(`${base}_${k}`)) k++;
    const name = `${base}_${k}`;
    usedNames.add(name);
    return name;
  };

  const lines: string[] = [
    `# @assembly type=booth | division=10-Specialties-Booth | engine=staged-clay-cad | title=${title}`,
    'units("mm")',
    `W = ${W}`,
    `D = ${D}`,
    `H = ${H}`,
    `# Pure architectural clay shop-drawing B-Rep built step-by-step (slab -> walls -> openings -> overhead -> items).`,
  ];

  const pushPart = (
    nameRaw: string,
    ownerId: string,
    role: string,
    rgb: readonly [number, number, number],
    geom: string,
    groupName: string,
    extraAnn?: string,
  ) => {
    const name = uniq(nameRaw);
    partOwners.set(name, ownerId);
    const ann = extraAnn ? ` | ${extraAnn}` : '';
    lines.push(`# @part ${name} | role=${role} | material=plaster${ann}`);
    lines.push(`${name} = ${geom} | ${clayMat(rgb)} | group("${groupName}")`);
  };

  // --- STAGE 1: SLAB ---
  const plinthH = Math.max(36, roundMm(floorH * 0.56));
  pushPart('floor_plinth', 'slab', 'pedestal', CLAY_PALETTE.SLAB_SKIRT, `extrude2d(${fmtPoly(flPts)}, 0, ${plinthH})`, 'booth/slab');
  pushPart('floor_top', 'slab', 'floor', CLAY_PALETTE.SLAB_TOP, `extrude2d(${fmtPoly(flPts)}, ${plinthH}, ${floorH})`, 'booth/slab');

  // --- STAGE 2 (+ STAGE 3 OPENINGS): WALLS, SLATS & COLUMNS ---
  const canopyBeamBounds: Array<{ box: [number, number, number, number]; zBot: number }> =
    canopyParts
      .filter((p) => p.geometry === 'box' && p.boxMm)
      .map((p) => ({
        box: [
          roundMm(p.boxMm![0]),
          roundMm(p.boxMm![1]),
          roundMm(p.boxMm![2]),
          roundMm(p.boxMm![3]),
        ] as [number, number, number, number],
        zBot: roundMm(p.zBottomMm),
      }));

  const resolvePartTop = (
    rawTop: number,
    footprintBox: [number, number, number, number],
  ): number => {
    let partTop = roundMm(clamp(rawTop, floorH + 700, H - 80));
    if (Math.abs(partTop - canopyZBot) <= 180 && !hasSteppedCanopy) {
      partTop = canopyZBot;
    }
    for (const b of canopyBeamBounds) {
      if (boxesOverlapXY(footprintBox, b.box, 40)) {
        partTop = Math.min(partTop, b.zBot);
      }
    }
    if (canopyParts.some((c) => c.role === 'ring')) {
      partTop = Math.min(partTop, canopyZBot);
    }
    return Math.max(floorH + 400, partTop);
  };

  const placedStructBoxes: Array<[number, number, number, number]> = [];
  let openingsApplied = 0;

  if (includeWalls) {
    const structural = [...clay.stages.walls].sort((a, b) => {
      const rank: Record<string, number> = { wall: 0, slat_screen: 1, column: 2 };
      return (rank[a.role] ?? 9) - (rank[b.role] ?? 9);
    });
    for (const p of structural) {
      if (p.geometry === 'polygon' && p.polygonMm) {
        const poly = cleanPolygonCCW(p.polygonMm).map(
          ([x, y]) => [roundMm(x), roundMm(y)] as [number, number],
        );
        if (poly.length < 3) continue;
        const pb = polyBounds(poly);
        const polyBox: [number, number, number, number] = [pb.minX, pb.minY, pb.maxX, pb.maxY];
        const partTop = resolvePartTop(p.zTopMm, polyBox);
        placedStructBoxes.push(polyBox);
        pushPart(
          p.id,
          p.id,
          'wall',
          CLAY_PALETTE.WALL,
          `extrude2d(${fmtPoly(poly)}, ${floorH}, ${partTop})`,
          'booth/walls',
        );
        continue;
      }
      if (!p.boxMm) continue;
      let box: [number, number, number, number] | null = [
        roundMm(p.boxMm[0]),
        roundMm(p.boxMm[1]),
        roundMm(p.boxMm[2]),
        roundMm(p.boxMm[3]),
      ];
      for (const prev of placedStructBoxes) {
        if (!box) break;
        box = trimBoxAgainst(box, prev, 2);
      }
      if (!box) continue;
      const bw = box[2] - box[0];
      const bd = box[3] - box[1];
      if (bw < 48 || bd < 48) continue;

      const partTop = resolvePartTop(p.zTopMm, box);

      if (p.role === 'slat_screen' && p.geometry === 'slat_array') {
        const axis = p.slatAxis ?? (bw >= bd ? 'x' : 'y');
        const longLen = axis === 'x' ? bw : bd;
        const maxSafeCount = Math.floor((longLen + 24) / 72);
        const count = Math.min(
          clamp(p.slatCount ?? Math.round(longLen / 115), 4, 16),
          maxSafeCount,
        );
        const slatThick =
          count >= 3
            ? Math.max(48, Math.min(92, Math.floor((longLen - 24 * (count - 1)) / count)))
            : 0;
        if (slatThick < 48 || count < 3) {
          placedStructBoxes.push(box);
          pushPart(p.id, p.id, 'wall', CLAY_PALETTE.SLAT, `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${partTop})`, 'booth/slats');
          continue;
        }
        const step = (longLen - slatThick) / Math.max(1, count - 1);
        let emitted = 0;
        for (let i = 0; i < count; i++) {
          if (axis === 'x') {
            const sx0 = roundMm(box[0] + i * step);
            const sx1 = sx0 + slatThick;
            if (sx1 > box[2]) break;
            pushPart(`${p.id}_${i + 1}`, p.id, 'wall', CLAY_PALETTE.SLAT, `extrude2d(${fmtPoly(rectPoly(sx0, box[1], sx1, box[3]))}, ${floorH}, ${partTop})`, 'booth/slats');
            emitted++;
          } else {
            const sy0 = roundMm(box[1] + i * step);
            const sy1 = sy0 + slatThick;
            if (sy1 > box[3]) break;
            pushPart(`${p.id}_${i + 1}`, p.id, 'wall', CLAY_PALETTE.SLAT, `extrude2d(${fmtPoly(rectPoly(box[0], sy0, box[2], sy1))}, ${floorH}, ${partTop})`, 'booth/slats');
            emitted++;
          }
        }
        if (emitted > 0) placedStructBoxes.push(box);
      } else if (p.role === 'column') {
        placedStructBoxes.push(box);
        pushPart(p.id, p.id, 'column', CLAY_PALETTE.COLUMN, `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${partTop})`, 'booth/columns');
      } else {
        placedStructBoxes.push(box);
        const wallOpenings =
          includeOpenings && !revertedWallIds.has(p.id)
            ? clay.stages.openings.filter((o) => o.wallId === p.id)
            : [];
        if (wallOpenings.length > 0 && Math.max(bw, bd) >= 1200) {
          const built = buildWallElevationWithOpenings(box, floorH, partTop, wallOpenings);
          if (built.usedOpenings > 0) {
            openingsApplied += built.usedOpenings;
            pushPart(p.id, p.id, 'wall', CLAY_PALETTE.WALL, built.expr, 'booth/walls', `openings=${built.usedOpenings}`);
            continue;
          }
        }
        pushPart(p.id, p.id, 'wall', CLAY_PALETTE.WALL, `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${partTop})`, 'booth/walls');
      }
    }
  }

  // --- STAGE 4: OVERHEAD & CANOPY ---
  if (includeOverhead) {
    const placedCanopyBoxes: Array<[number, number, number, number]> = [];
    for (const p of canopyParts) {
      if (p.role === 'wave_canopy' && p.geometry === 'wave_sheet' && p.grid3d) {
        const gridExpr = `[${p.grid3d.map((row) => fmtPts3(row)).join(',')}]`;
        const thick = Math.max(54, roundMm(p.thicknessMm ?? 92));
        pushPart(p.id, p.id, 'overhead', CLAY_PALETTE.CANOPY, `sheet(${gridExpr}, t=${thick})`, 'booth/overhead', 'support=suspended');
        continue;
      }
      if (
        p.role === 'ring' &&
        p.geometry === 'ring' &&
        p.cxMm !== undefined &&
        p.cyMm !== undefined &&
        p.outerRadiusMm
      ) {
        const rOut = roundMm(p.outerRadiusMm);
        const rIn = Math.max(120, rOut - Math.max(58, roundMm(p.thicknessMm ?? 120)));
        const zb = Math.max(floorH + 1800, roundMm(p.zBottomMm));
        const zt = Math.max(zb + 220, roundMm(p.zTopMm));
        pushPart(p.id, p.id, 'overhead', CLAY_PALETTE.CANOPY, `pipe(${rOut}, ${rIn}, ${zt - zb}) | move(${roundMm(p.cxMm)}, ${roundMm(p.cyMm)}, 0) | align(z, min, ${zb})`, 'booth/overhead', 'support=suspended');
        continue;
      }
      if (p.geometry === 'box' && p.boxMm) {
        let box: [number, number, number, number] | null = [
          roundMm(p.boxMm[0]),
          roundMm(p.boxMm[1]),
          roundMm(p.boxMm[2]),
          roundMm(p.boxMm[3]),
        ];
        for (const prev of placedCanopyBoxes) {
          if (!box) break;
          box = trimBoxAgainst(box, prev, 2);
        }
        if (!box || box[2] - box[0] < 120 || box[3] - box[1] < 120) continue;
        placedCanopyBoxes.push(box);
        const zb = hasSteppedCanopy ? Math.max(floorH + 1800, roundMm(p.zBottomMm)) : canopyZBot;
        const zt = hasSteppedCanopy ? Math.max(zb + 220, roundMm(p.zTopMm)) : canopyZTop;
        pushPart(p.id, p.id, 'overhead', CLAY_PALETTE.CANOPY, `extrude2d(${fmtPoly(rectPoly(...box))}, ${zb}, ${zt})`, 'booth/overhead', includeWalls ? undefined : 'support=suspended');
      } else if (p.geometry === 'polygon' && p.polygonMm) {
        const poly = cleanPolygonCCW(p.polygonMm).map(
          ([x, y]) => [roundMm(x), roundMm(y)] as [number, number],
        );
        if (poly.length < 3) continue;
        let holeClause = '';
        if (p.cutoutCenterMm && p.cutoutRadiusMm) {
          const hole = circlePolyCW(p.cutoutCenterMm[0], p.cutoutCenterMm[1], p.cutoutRadiusMm, 20);
          holeClause = `, holes=[${fmtPoly(hole)}]`;
        }
        pushPart(p.id, p.id, 'overhead', CLAY_PALETTE.CANOPY, `extrude2d(${fmtPoly(poly)}, ${canopyZBot}, ${canopyZTop}${holeClause})`, 'booth/overhead', includeWalls ? undefined : 'support=suspended');
      }
    }

    for (const p of clay.stages.overhead) {
      if (p.role !== 'swept_rib' || p.geometry !== 'rib_profile' || !p.profileYZ || p.xMm === undefined) continue;
      const cleanProf = cleanPolygonCCW(p.profileYZ).map(
        ([y, z]) => [roundMm(y), Math.max(0, roundMm(z))] as [number, number],
      );
      if (cleanProf.length < 4) continue;
      const rt = Math.max(58, roundMm(p.thicknessMm ?? 64));
      pushPart(p.id, p.id, 'column', CLAY_PALETTE.RIB, `extrude2d(${fmtPoly(cleanProf)}, ${roundMm(-rt / 2)}, ${roundMm(rt / 2)}) | rot(90, 0, 90) | move(${roundMm(p.xMm)}, 0, 0) | align(z, min, ${floorH})`, 'booth/overhead');
    }
  }

  // --- STAGE 5: ITEMS & JOINERY (from clean residual) ---
  const placedMidBoxes: Array<[number, number, number, number]> = [];
  if (includeItems) {
    for (const p of clay.stages.items) {
      if (skipItemIds.has(p.id)) continue;

      if (p.role === 'planter' && p.geometry === 'polygon' && p.polygonMm) {
        const poly = cleanPolygonCCW(p.polygonMm).map(
          ([x, y]) => [roundMm(x), roundMm(y)] as [number, number],
        );
        if (poly.length >= 3) {
          const zt = roundMm(clamp(p.zTopMm, floorH + 280, floorH + 680));
          const pb = polyBounds(poly);
          placedMidBoxes.push([pb.minX, pb.minY, pb.maxX, pb.maxY]);
          pushPart(p.id, p.id, 'pedestal', CLAY_PALETTE.PLANTER, `extrude2d(${fmtPoly(poly)}, ${floorH}, ${zt})`, 'booth/items');
          continue;
        }
      }

      if (p.role === 'counter' && p.geometry === 'polygon' && p.polygonMm) {
        const poly = cleanPolygonCCW(p.polygonMm).map(
          ([x, y]) => [roundMm(x), roundMm(y)] as [number, number],
        );
        if (poly.length >= 3) {
          const zt = roundMm(clamp(p.zTopMm, floorH + 740, floorH + 1160));
          const bodyTop = zt - 44;
          const pb = polyBounds(poly);
          placedMidBoxes.push([pb.minX, pb.minY, pb.maxX, pb.maxY]);
          pushPart(`${p.id}_body`, p.id, 'counter', CLAY_PALETTE.COUNTER, `extrude2d(${fmtPoly(poly)}, ${floorH}, ${bodyTop})`, 'booth/items');
          pushPart(`${p.id}_top`, p.id, 'counter', CLAY_PALETTE.WALL, `extrude2d(${fmtPoly(poly)}, ${bodyTop}, ${zt})`, 'booth/items');
          continue;
        }
      }

      if (!p.boxMm) continue;
      let box: [number, number, number, number] | null = [
        roundMm(p.boxMm[0]),
        roundMm(p.boxMm[1]),
        roundMm(p.boxMm[2]),
        roundMm(p.boxMm[3]),
      ];
      for (const prev of [...placedStructBoxes, ...placedMidBoxes]) {
        if (!box) break;
        box = trimBoxAgainst(box, prev, p.role === 'tv_enclosure' ? 4 : 18);
      }
      if (!box) continue;
      const bw = box[2] - box[0];
      const bd = box[3] - box[1];
      if (bw < 60 || bd < 60) continue;

      if (p.role === 'tv_enclosure') {
        const zb = roundMm(clamp(p.zBottomMm, floorH + 650, canopyZBot - 650));
        const zt = roundMm(clamp(p.zTopMm, zb + 540, Math.min(zb + 1150, canopyZBot - 120)));
        placedMidBoxes.push(box);
        if (bw >= bd && bd >= 96) {
          const splitY = roundMm(box[1] + bd * 0.22);
          pushPart(`${p.id}_frame`, p.id, 'counter', CLAY_PALETTE.COUNTER, `extrude2d(${fmtPoly(rectPoly(box[0], splitY, box[2], box[3]))}, ${zb}, ${zt})`, 'booth/items');
          const insX = Math.min(90, roundMm(bw * 0.08));
          const insZ = Math.min(70, roundMm((zt - zb) * 0.1));
          pushPart(`${p.id}_scr`, p.id, 'wall', CLAY_PALETTE.DISPLAY, `extrude2d(${fmtPoly(rectPoly(box[0] + insX, box[1], box[2] - insX, splitY - 2))}, ${zb + insZ}, ${zt - insZ})`, 'booth/items');
        } else {
          pushPart(p.id, p.id, 'counter', CLAY_PALETTE.DISPLAY, `extrude2d(${fmtPoly(rectPoly(...box))}, ${zb}, ${zt})`, 'booth/items');
        }
        continue;
      }

      if (p.role === 'kiosk') {
        const zt = roundMm(clamp(p.zTopMm, floorH + 920, floorH + 1450));
        const pedTop = zt - 180;
        const cx = roundMm((box[0] + box[2]) / 2);
        const cy = roundMm((box[1] + box[3]) / 2);
        const pw = Math.max(180, Math.min(360, roundMm(bw * 0.6)));
        const pd = Math.max(160, Math.min(300, roundMm(bd * 0.6)));
        placedMidBoxes.push(box);
        pushPart(`${p.id}_ped`, p.id, 'pedestal', CLAY_PALETTE.WALL, `extrude2d(${fmtPoly(rectPoly(cx - pw / 2, cy - pd / 2, cx + pw / 2, cy + pd / 2))}, ${floorH}, ${pedTop})`, 'booth/items');
        pushPart(`${p.id}_head`, p.id, 'wall', CLAY_PALETTE.DISPLAY, `extrude2d(${fmtPoly(rectPoly(cx - Math.max(220, bw / 2), cy - Math.max(160, bd / 2), cx + Math.max(220, bw / 2), cy + Math.max(160, bd / 2)))}, ${pedTop}, ${zt})`, 'booth/items');
        continue;
      }

      if (p.role === 'planter') {
        const zt = roundMm(clamp(p.zTopMm, floorH + 280, floorH + 660));
        placedMidBoxes.push(box);
        pushPart(p.id, p.id, 'pedestal', CLAY_PALETTE.PLANTER, `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${zt})`, 'booth/items');
        continue;
      }

      // Counter box
      const zt = roundMm(clamp(p.zTopMm, floorH + 740, floorH + 1160));
      const bodyTop = zt - 44;
      placedMidBoxes.push(box);
      pushPart(`${p.id}_body`, p.id, 'counter', CLAY_PALETTE.COUNTER, `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${bodyTop})`, 'booth/items');
      pushPart(`${p.id}_top`, p.id, 'counter', CLAY_PALETTE.WALL, `extrude2d(${fmtPoly(rectPoly(...box))}, ${bodyTop}, ${zt})`, 'booth/items');
    }
  }

  const furniture = includeItems
    ? clay.stages.furniture.map((f) => ({
        ...f,
        xMm: roundMm(clamp(f.xMm, flB.minX + 240, flB.maxX - 240)),
        yMm: roundMm(clamp(f.yMm, flB.minY + 240, flB.maxY - 240)),
        zMm: floorH,
      }))
    : [];

  const topo =
    clay.archetype === 'organic'
      ? canopyParts.some((p) => p.role === 'ring')
        ? 'open-island'
        : 'sculpted-shell'
      : canopyParts.length >= 2
        ? 'canopy-pavilion'
        : 'inline-alcove';

  const sceneSpec: BoothReconstructionSpec = {
    topology: topo,
    topologyConfidence: 0.92,
    cameraYawDeg: roundMm(clay.dominantAngleDeg),
    sizeMm: { W, D, H },
    floorSlabHeightMm: floorH,
    openAirMidFrac: 0.35,
    overheadDetachedFrac: canopyParts.some((p) => p.role === 'ring') ? 0.6 : 0,
    paletteBands: {
      overhead: [...CLAY_PALETTE.CANOPY],
      mid: [...CLAY_PALETTE.WALL],
      lower: [...CLAY_PALETTE.COUNTER],
      floor: [...CLAY_PALETTE.SLAB_TOP],
    },
    components: [],
    usedRawDepth: true,
    clutteredBackground: false,
    notes: [],
    promptEvidenceSummary: `Staged Clay CAD (${topo}) · ${W}×${D}×${H} mm`,
  };

  return {
    script: lines.join('\n') + '\n',
    params: { W, D, H },
    sceneSpec,
    furniture,
    partOwners,
    openingsApplied,
  };
}

export interface StagedClayPipelineResult {
  script: string;
  scriptWithoutOpenings: string;
  params: { W: number; D: number; H: number };
  sceneSpec: BoothReconstructionSpec;
  furniture: BoothLibraryFurnitureItem[];
  stageLog: StagedClayLogEntry[];
  totalParts: number;
  clashCount: number;
  verified: boolean;
  notes: string[];
}

/**
 * Executes the 5-stage subtractive clay shop-drawing CAD pipeline sequentially
 * with live Sculta verification after every single stage:
 *   1. Slab -> 2. Walls -> 3. Openings (per-wall revert on failure) -> 4. Overhead -> 5. Items
 */
export async function runStagedClayCadPipeline(
  clay: StagedClayCad,
  verifyFn: (script: string) => Promise<StagedClayCheckResult | null>,
  opts?: {
    title?: string;
    onProgress?: (msg: string, progressPct: number) => void;
  },
): Promise<StagedClayPipelineResult> {
  const stageLog: StagedClayLogEntry[] = [];
  const revertedWallIds = new Set<string>();
  const skipItemIds = new Set<string>();
  const notes: string[] = [];

  const checkStage = async (compiled: CompiledStagedClay) => {
    const res = await verifyFn(compiled.script);
    if (!res) {
      return { ok: true, clashCount: 0, verified: false, badContacts: [] as Array<{ a: string; b: string }> };
    }
    const badContacts = res.contacts
      .filter((c) => c.kind === 'Intersecting' && !c.allowedJoint)
      .map((c) => ({ a: c.a, b: c.b }));
    return {
      ok: Boolean(res.ok),
      clashCount: res.clashCount,
      verified: res.ok && res.clashCount === 0 && badContacts.length === 0,
      badContacts,
    };
  };

  // Stage 1: Slab
  opts?.onProgress?.('Stage 1/5: Slab…', 52);
  const s1 = compileStagedClayToSculta(clay, {
    title: opts?.title,
    includeWalls: false,
    includeOpenings: false,
    includeOverhead: false,
    includeItems: false,
  });
  const r1 = await checkStage(s1);
  stageLog.push({
    stage: 'slab',
    label: 'Slab',
    partCount: s1.partOwners.size,
    clashCount: r1.clashCount,
    verified: r1.verified,
  });
  opts?.onProgress?.(`Stage 1/5: Slab ✓ (${s1.partOwners.size} parts)`, 56);

  // Stage 2: Walls, Slat Screens & Columns
  opts?.onProgress?.('Stage 2/5: Walls & Partitions…', 64);
  const s2 = compileStagedClayToSculta(clay, {
    title: opts?.title,
    includeWalls: true,
    includeOpenings: false,
    includeOverhead: false,
    includeItems: false,
  });
  const r2 = await checkStage(s2);
  stageLog.push({
    stage: 'walls',
    label: 'Walls & Partitions',
    partCount: s2.partOwners.size,
    clashCount: r2.clashCount,
    verified: r2.verified,
  });
  opts?.onProgress?.(`Stage 2/5: Walls ✓ (${clay.stages.walls.length} elements)`, 68);

  // Stage 3: Openings (Doors, Arches, Windows) — per-wall revert if Sculta rejects
  opts?.onProgress?.('Stage 3/5: Windows, Doors & Arches…', 74);
  let s3 = compileStagedClayToSculta(clay, {
    title: opts?.title,
    includeWalls: true,
    includeOpenings: true,
    includeOverhead: false,
    includeItems: false,
    revertedWallIds,
  });
  let r3 = await checkStage(s3);
  if ((!r3.ok || r3.clashCount > 0) && clay.stages.openings.length > 0) {
    const wallIdsWithOpenings = Array.from(new Set(clay.stages.openings.map((o) => o.wallId)));
    for (const wid of wallIdsWithOpenings) {
      const testReverted = new Set(wallIdsWithOpenings.filter((id) => id !== wid));
      const probe = compileStagedClayToSculta(clay, {
        title: opts?.title,
        includeWalls: true,
        includeOpenings: true,
        includeOverhead: false,
        includeItems: false,
        revertedWallIds: testReverted,
      });
      const pr = await checkStage(probe);
      if (!pr.ok || pr.clashCount > 0) {
        revertedWallIds.add(wid);
        notes.push(`Reverted ${wid} openings to solid wall after B-Rep check.`);
      }
    }
    s3 = compileStagedClayToSculta(clay, {
      title: opts?.title,
      includeWalls: true,
      includeOpenings: true,
      includeOverhead: false,
      includeItems: false,
      revertedWallIds,
    });
    r3 = await checkStage(s3);
  }
  stageLog.push({
    stage: 'openings',
    label: 'Windows, Doors & Arches',
    partCount: s3.partOwners.size,
    clashCount: r3.clashCount,
    verified: r3.verified,
    note: `${s3.openingsApplied} opening(s) cut${revertedWallIds.size ? `, ${revertedWallIds.size} reverted` : ''}`,
  });
  opts?.onProgress?.(`Stage 3/5: Openings ✓ (${s3.openingsApplied} cut)`, 78);

  // Stage 4: Overhead & Canopy
  opts?.onProgress?.('Stage 4/5: Overhead & Canopy…', 84);
  const s4 = compileStagedClayToSculta(clay, {
    title: opts?.title,
    includeWalls: true,
    includeOpenings: true,
    includeOverhead: true,
    includeItems: false,
    revertedWallIds,
  });
  const r4 = await checkStage(s4);
  stageLog.push({
    stage: 'overhead',
    label: 'Overhead & Canopy',
    partCount: s4.partOwners.size,
    clashCount: r4.clashCount,
    verified: r4.verified,
  });
  opts?.onProgress?.(`Stage 4/5: Overhead ✓ (${clay.stages.overhead.length} elements)`, 88);

  // Stage 5: Items & Joinery (drop offending secondary items on clash, max 3 passes)
  opts?.onProgress?.('Stage 5/5: Items & Joinery…', 94);
  let s5 = compileStagedClayToSculta(clay, {
    title: opts?.title,
    includeWalls: true,
    includeOpenings: true,
    includeOverhead: true,
    includeItems: true,
    revertedWallIds,
    skipItemIds,
  });
  let r5 = await checkStage(s5);
  for (let pass = 0; pass < 3 && (!r5.ok || r5.clashCount > 0); pass++) {
    let droppedAny = false;
    const itemIdSet = new Set(clay.stages.items.map((it) => it.id));
    for (const c of r5.badContacts) {
      const oa = s5.partOwners.get(c.a);
      const ob = s5.partOwners.get(c.b);
      const drop = oa && itemIdSet.has(oa) ? oa : ob && itemIdSet.has(ob) ? ob : null;
      if (drop && !skipItemIds.has(drop)) {
        skipItemIds.add(drop);
        droppedAny = true;
      }
    }
    if (!droppedAny && !r5.ok) {
      const lastItem = [...clay.stages.items].reverse().find((it) => !skipItemIds.has(it.id));
      if (lastItem) {
        skipItemIds.add(lastItem.id);
        droppedAny = true;
      }
    }
    if (!droppedAny) break;
    notes.push(`Dropped colliding item(s) during Stage 5 pass ${pass + 1}.`);
    s5 = compileStagedClayToSculta(clay, {
      title: opts?.title,
      includeWalls: true,
      includeOpenings: true,
      includeOverhead: true,
      includeItems: true,
      revertedWallIds,
      skipItemIds,
    });
    r5 = await checkStage(s5);
  }

  stageLog.push({
    stage: 'items',
    label: 'Items & Joinery',
    partCount: s5.partOwners.size,
    clashCount: r5.clashCount,
    verified: r5.verified,
    note: `${clay.stages.items.length - skipItemIds.size} item(s), ${s5.furniture.length} furniture`,
  });
  opts?.onProgress?.(`Stage 5/5: Items & Joinery ✓ (${s5.partOwners.size} parts)`, 96);

  // Fallback solid-wall script (no openings) for safe recovery
  const solidScript = compileStagedClayToSculta(clay, {
    title: opts?.title,
    includeWalls: true,
    includeOpenings: false,
    includeOverhead: true,
    includeItems: true,
    skipItemIds,
  });

  const finalNotes = [
    `Staged Clay CAD (${clay.archetype}): ${stageLog.map((s) => `${s.label}=${s.partCount}`).join(' → ')} (${s5.openingsApplied} opening(s), ${s5.furniture.length} furniture, ${r5.clashCount} clash).`,
    `Pure architectural clay shop-drawing B-Rep · ${s5.params.W}×${s5.params.D}×${s5.params.H} mm.`,
    ...notes,
  ];
  s5.sceneSpec.notes = finalNotes;

  return {
    script: s5.script,
    scriptWithoutOpenings: solidScript.script,
    params: s5.params,
    sceneSpec: s5.sceneSpec,
    furniture: s5.furniture,
    stageLog,
    totalParts: s5.partOwners.size,
    clashCount: r5.clashCount,
    verified: r5.verified,
    notes: finalNotes,
  };
}

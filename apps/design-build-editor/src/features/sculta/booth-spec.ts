// apps/design-build-editor/src/features/sculta/booth-spec.ts
// Strict, Zod-validated BoothSpec JSON contract and deterministic compilers
// bridging AI-assisted (or manually edited) booth JSON into BOTH:
//   1. Pascal 3D scene ExtractionResult (slab, perimeter/storage walls, doors, furniture)
//   2. Sculta v0.4.6 parametric assemblies (Track 1 Canopy/Shell add-ons, floor units,
//      and feature wall elevations) ready for clash-free STEP/GLB/DXF/PDF/BOQ export.

import { z } from 'zod';
import type {
  DoorContract,
  ExtractionResult,
  WallContract,
} from 'design-build-extraction-contracts';
import type { HostWallContextMm } from 'design-build-export-services';
import { structureCad, type StructureDesign, type StructureKind } from './structure-cad';
import {
  compileFloorInstallationSpecToSculta,
  compileWallElevationSpecToSculta,
  type FloorInstallationSpec,
  type WallElevationSpec,
} from './spec-to-sculta';

type FurnitureItemContract = ExtractionResult['furniture'][number];
type FurnitureFamilyItemContract = NonNullable<ExtractionResult['furnitureFamilies']>[number];

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const roundMm = (v: number) => Math.round(v);
const toM = (mm: number) => Number((mm / 1000).toFixed(4));

const Rgb01Schema = z.tuple([
  z.number().min(0).max(1),
  z.number().min(0).max(1),
  z.number().min(0).max(1),
]);

export const BoothTypeSchema = z.enum([
  'inline-1-open',
  'corner-2-open',
  'peninsula-3-open',
  'island-4-open',
]);
export type BoothType = z.infer<typeof BoothTypeSchema>;

export const BoothWallRoleSchema = z.enum(['back', 'left', 'right', 'spine']);
export type BoothWallRole = z.infer<typeof BoothWallRoleSchema>;

export const BoothWallSchema = z.object({
  id: z.string().min(1).max(40),
  role: BoothWallRoleSchema.optional(),
  startMm: z.tuple([z.number().finite(), z.number().finite()]),
  endMm: z.tuple([z.number().finite(), z.number().finite()]),
  heightMm: z.number().finite().min(2000).max(5500).optional(),
  thicknessMm: z.number().finite().min(80).max(400).optional(),
  material: z.string().min(1).max(60).optional(),
});

export const BoothStorageRoomSchema = z.object({
  corner: z.enum(['back-left', 'back-right', 'center-back']).default('back-left'),
  widthMm: z.number().finite().min(1000).max(4000).default(1600),
  depthMm: z.number().finite().min(1000).max(3200).default(1400),
  doorSide: z.enum(['south', 'east', 'west']).default('south'),
});
export type BoothStorageRoom = z.infer<typeof BoothStorageRoomSchema>;

export const BoothFurnitureKindSchema = z.enum([
  'reception-desk',
  'meeting-table',
  'coffee-table',
  'lounge-chair',
  'office-chair',
  'sofa',
  'display-pedestal',
]);
export type BoothFurnitureKind = z.infer<typeof BoothFurnitureKindSchema>;

export const BoothFurnitureItemSchema = z.object({
  kind: BoothFurnitureKindSchema,
  label: z.string().min(1).max(60).optional(),
  xMm: z.number().finite(),
  yMm: z.number().finite(),
  elevationMm: z.number().finite().min(0).max(400).optional(),
  rotationDeg: z.number().finite().default(0),
  widthMm: z.number().finite().min(300).max(3600).optional(),
  depthMm: z.number().finite().min(300).max(2400).optional(),
  heightMm: z.number().finite().min(300).max(1600).optional(),
});
export type BoothFurnitureItem = z.infer<typeof BoothFurnitureItemSchema>;

export const BoothStructureAddonItemSchema = z.object({
  kind: z.literal('structure-addon'),
  label: z.string().min(1).max(80).optional(),
  hostWall: BoothWallRoleSchema.default('back'),
  side: z.enum(['front', 'back']).default('front'),
  structureKind: z.enum(['canopy', 'shell']).default('canopy'),
  offsetXmm: z.number().finite().min(-4000).max(4000).default(0),
  params: z.record(z.string(), z.number().finite()).default({}),
});
export type BoothStructureAddonItem = z.infer<typeof BoothStructureAddonItemSchema>;

const FloorModuleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('counter-unit'),
    label: z.string().max(80).optional(),
    xMm: z.number().finite().optional(),
    yMm: z.number().finite().optional(),
    widthMm: z.number().finite().min(700).max(4000).default(1800),
    depthMm: z.number().finite().min(450).max(1200).default(650),
    heightMm: z.number().finite().min(750).max(1250).default(1050),
    fluted: z.boolean().optional(),
    glassShowcase: z.boolean().optional(),
    bodyColorRgb: Rgb01Schema.optional(),
    topColorRgb: Rgb01Schema.optional(),
    ledToeKick: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('backdrop-tower'),
    label: z.string().max(80).optional(),
    xMm: z.number().finite().optional(),
    yMm: z.number().finite().optional(),
    widthMm: z.number().finite().min(800).max(4200).default(2200),
    depthMm: z.number().finite().min(180).max(800).default(280),
    heightMm: z.number().finite().min(1800).max(4500).default(2800),
    shelfCount: z.number().int().min(0).max(6).optional(),
    lightboxPanel: z.boolean().optional(),
    colorRgb: Rgb01Schema.optional(),
    accentColorRgb: Rgb01Schema.optional(),
  }),
  z.object({
    kind: z.literal('canopy-ring'),
    label: z.string().max(80).optional(),
    outerRadiusMm: z.number().finite().min(500).max(2600).default(1200),
    innerRadiusMm: z.number().finite().min(350).max(2450).default(1120),
    heightMm: z.number().finite().min(180).max(900).default(400),
    zBottomMm: z.number().finite().min(2100).max(4200).default(2450),
    xMm: z.number().finite().optional(),
    yMm: z.number().finite().optional(),
    colorRgb: Rgb01Schema.optional(),
    ledUnderside: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('sculpted-column'),
    label: z.string().max(80).optional(),
    profileRV: z.array(z.tuple([z.number().finite().min(80).max(1200), z.number().finite().min(0).max(1)])).min(2).max(12),
    petalCount: z.number().int().min(0).max(32).optional(),
    ribDepthMm: z.number().finite().min(20).max(220).optional(),
    ribThickMm: z.number().finite().min(12).max(60).optional(),
    coreColorRgb: Rgb01Schema.optional(),
    ribColorRgb: Rgb01Schema.optional(),
    trimColorRgb: Rgb01Schema.optional(),
    materialCode: z.string().max(40).optional(),
    crownHaloLed: z.boolean().optional(),
    verticalAccentLeds: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('arch-pavilion'),
    label: z.string().max(80).optional(),
    ribCount: z.number().int().min(3).max(24).optional(),
    widthMm: z.number().finite().min(1800).max(6500).optional(),
    depthMm: z.number().finite().min(1400).max(5500).optional(),
    heightMm: z.number().finite().min(2200).max(4200).optional(),
    hasCounter: z.boolean().optional(),
    hasDeck: z.boolean().optional(),
    ribColorRgb: Rgb01Schema.optional(),
    accentColorRgb: Rgb01Schema.optional(),
    ledStrips: z.boolean().optional(),
  }),
]);

export const BoothFloorUnitItemSchema = z.object({
  kind: z.literal('floor-unit'),
  label: z.string().min(1).max(80).optional(),
  xMm: z.number().finite(),
  yMm: z.number().finite(),
  elevationMm: z.number().finite().min(0).max(400).optional(),
  rotationDeg: z.number().finite().default(0),
  spec: z.object({
    kind: z.literal('floor-installation').default('floor-installation'),
    title: z.string().min(1).max(80).default('Booth Unit'),
    widthMm: z.number().finite().min(500).max(7500).optional(),
    depthMm: z.number().finite().min(500).max(7500).optional(),
    heightMm: z.number().finite().min(800).max(4800).optional(),
    fullCeilingHeight: z.boolean().optional(),
    baseDeck: z
      .object({
        shape: z.enum(['rect', 'circle']),
        widthMm: z.number().finite().min(600).max(7500),
        depthMm: z.number().finite().min(600).max(7500),
        heightMm: z.number().finite().min(30).max(240),
        colorRgb: Rgb01Schema.optional(),
        ledEdge: z.boolean().optional(),
      })
      .nullable()
      .optional(),
    modules: z.array(FloorModuleSchema).min(1).max(4),
  }),
});
export type BoothFloorUnitItem = z.infer<typeof BoothFloorUnitItemSchema>;

const WallElementSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('recessed-shelf-niche'),
    label: z.string().max(80).optional(),
    u0: z.number().min(0).max(1),
    u1: z.number().min(0).max(1),
    v0: z.number().min(0).max(1),
    v1: z.number().min(0).max(1),
    shelfCount: z.number().int().min(1).max(6).default(3),
    frameWidthMm: z.number().finite().min(16).max(80).optional(),
    backColorRgb: Rgb01Schema.optional(),
    frameColorRgb: Rgb01Schema.optional(),
    shelfColorRgb: Rgb01Schema.optional(),
    ledPerShelf: z.boolean().optional(),
    ledPerimeter: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('fluted-niche'),
    label: z.string().max(80).optional(),
    u0: z.number().min(0).max(1),
    u1: z.number().min(0).max(1),
    v0: z.number().min(0).max(1),
    v1: z.number().min(0).max(1),
    slatCount: z.number().int().min(4).max(32).optional(),
    recessed: z.boolean().optional(),
    frameWidthMm: z.number().finite().min(16).max(80).optional(),
    slatColorRgb: Rgb01Schema.optional(),
    backColorRgb: Rgb01Schema.optional(),
    frameColorRgb: Rgb01Schema.optional(),
    ledPerimeter: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('focal-frame'),
    label: z.string().max(80).optional(),
    u0: z.number().min(0).max(1),
    u1: z.number().min(0).max(1),
    v0: z.number().min(0).max(1),
    v1: z.number().min(0).max(1),
    shape: z.enum(['rect', 'arch', 'circle']).default('circle'),
    surface: z.enum(['mirror', 'tv-screen', 'stone', 'artwork', 'plaster']).default('artwork'),
    colorRgb: Rgb01Schema.optional(),
    frameColorRgb: Rgb01Schema.optional(),
    ledHalo: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('stepped-relief'),
    label: z.string().max(80).optional(),
    u0: z.number().min(0).max(1),
    u1: z.number().min(0).max(1),
    v0: z.number().min(0).max(1),
    v1: z.number().min(0).max(1),
    tiers: z.number().int().min(1).max(4).optional(),
    archTop: z.boolean().optional(),
    colorRgb: Rgb01Schema.optional(),
    trimColorRgb: Rgb01Schema.optional(),
    ledCove: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('wall-sconce'),
    label: z.string().max(80).optional(),
    u: z.number().min(0).max(1),
    v: z.number().min(0).max(1),
    heightMm: z.number().finite().min(180).max(1200).optional(),
    widthMm: z.number().finite().min(28).max(180).optional(),
    colorRgb: Rgb01Schema.optional(),
  }),
]);

export const BoothWallFeatureItemSchema = z.object({
  kind: z.literal('wall-feature'),
  label: z.string().min(1).max(80).optional(),
  hostWall: BoothWallRoleSchema.default('left'),
  side: z.enum(['front', 'back']).default('front'),
  spec: z.object({
    kind: z.literal('wall-elevation').default('wall-elevation'),
    title: z.string().min(1).max(80).default('Feature Wall'),
    backingColorRgb: Rgb01Schema.optional(),
    coveTopLed: z.boolean().optional(),
    elements: z.array(WallElementSchema).min(1).max(8),
  }),
});
export type BoothWallFeatureItem = z.infer<typeof BoothWallFeatureItemSchema>;

export const BoothScultaItemSchema = z.discriminatedUnion('kind', [
  BoothStructureAddonItemSchema,
  BoothFloorUnitItemSchema,
  BoothWallFeatureItemSchema,
]);
export type BoothScultaItem = z.infer<typeof BoothScultaItemSchema>;

export const BoothSpecSchema = z.object({
  version: z.literal(1).default(1),
  title: z.string().min(1).max(100).default('Exhibition Booth'),
  footprintMm: z.object({
    width: z.number().finite().min(2500).max(20000).default(6000),
    depth: z.number().finite().min(2000).max(16000).default(4000),
    height: z.number().finite().min(2400).max(5500).default(3000),
  }),
  boothType: BoothTypeSchema.default('corner-2-open'),
  platform: z
    .object({
      heightMm: z.number().finite().min(0).max(250).default(100),
      toeKickLed: z.boolean().default(true),
    })
    .default({ heightMm: 100, toeKickLed: true }),
  pascal: z
    .object({
      walls: z.array(BoothWallSchema).max(12).optional(),
      storageRoom: BoothStorageRoomSchema.nullable().optional(),
      furniture: z.array(BoothFurnitureItemSchema).max(24).default([]),
    })
    .default({ furniture: [] }),
  sculta: z.array(BoothScultaItemSchema).max(4).default([]),
});

export type BoothSpec = z.infer<typeof BoothSpecSchema>;

const FURNITURE_CATALOG_META: Record<
  BoothFurnitureKind,
  { familyId: string; label: string; category: FurnitureFamilyItemContract['category']; widthMm: number; depthMm: number; heightMm: number }
> = {
  'reception-desk': { familyId: 'catalog:desk', label: 'Reception Desk', category: 'other', widthMm: 1800, depthMm: 700, heightMm: 1050 },
  'meeting-table': { familyId: 'catalog:meeting-table', label: 'Meeting Table', category: 'other', widthMm: 1600, depthMm: 900, heightMm: 750 },
  'coffee-table': { familyId: 'catalog:coffee-table', label: 'Coffee Table', category: 'other', widthMm: 900, depthMm: 600, heightMm: 420 },
  'lounge-chair': { familyId: 'catalog:lounge-chair', label: 'Lounge Chair', category: 'seating', widthMm: 750, depthMm: 750, heightMm: 820 },
  'office-chair': { familyId: 'catalog:office-chair', label: 'Meeting Chair', category: 'seating', widthMm: 600, depthMm: 600, heightMm: 850 },
  sofa: { familyId: 'catalog:sofa', label: 'Lounge Sofa', category: 'seating', widthMm: 1900, depthMm: 850, heightMm: 820 },
  'display-pedestal': { familyId: 'catalog:closet', label: 'Display Pedestal', category: 'storage', widthMm: 650, depthMm: 650, heightMm: 1050 },
};

/**
 * Generates deterministic clockwise perimeter walls so each wall's `front` face
 * points INWARD into the booth floor (`y` increases south).
 */
function buildDefaultBoothWalls(spec: BoothSpec): z.infer<typeof BoothWallSchema>[] {
  const W = roundMm(spec.footprintMm.width);
  const D = roundMm(spec.footprintMm.depth);
  const H = roundMm(spec.footprintMm.height);
  const T = 200;

  if (spec.boothType === 'inline-1-open') {
    return [
      { id: 'wall_back', role: 'back', startMm: [0, 0], endMm: [W, 0], heightMm: H, thicknessMm: T, material: 'white-plaster' },
      { id: 'wall_left', role: 'left', startMm: [0, D], endMm: [0, 0], heightMm: H, thicknessMm: T, material: 'white-plaster' },
      { id: 'wall_right', role: 'right', startMm: [W, 0], endMm: [W, D], heightMm: H, thicknessMm: T, material: 'white-plaster' },
    ];
  }
  if (spec.boothType === 'corner-2-open') {
    return [
      { id: 'wall_back', role: 'back', startMm: [0, 0], endMm: [W, 0], heightMm: H, thicknessMm: T, material: 'white-plaster' },
      { id: 'wall_left', role: 'left', startMm: [0, D], endMm: [0, 0], heightMm: H, thicknessMm: T, material: 'white-plaster' },
    ];
  }
  if (spec.boothType === 'peninsula-3-open') {
    return [
      { id: 'wall_back', role: 'back', startMm: [0, 0], endMm: [W, 0], heightMm: H, thicknessMm: T, material: 'white-plaster' },
    ];
  }
  // island-4-open: freestanding central spine wall anchored cleanly inside the island plot
  const marginX = Math.round(W * 0.18);
  const spineY = Math.round(D * 0.36);
  return [
    {
      id: 'wall_spine',
      role: 'spine',
      startMm: [marginX, spineY],
      endMm: [W - marginX, spineY],
      heightMm: H,
      thicknessMm: 220,
      material: 'white-plaster',
    },
  ];
}

function resolveStorageBoxMm(spec: BoothSpec): { x0: number; y0: number; x1: number; y1: number } | null {
  const sr = spec.pascal.storageRoom;
  if (!sr) return null;
  const W = spec.footprintMm.width;
  const D = spec.footprintMm.depth;
  const sw = clamp(roundMm(sr.widthMm), 1000, Math.max(1000, Math.round(W * 0.42)));
  const sd = clamp(roundMm(sr.depthMm), 1000, Math.max(1000, Math.round(D * 0.45)));
  if (sr.corner === 'back-right') {
    return { x0: W - sw, y0: 0, x1: W, y1: sd };
  }
  if (sr.corner === 'center-back') {
    const x0 = Math.round((W - sw) / 2);
    return { x0, y0: 0, x1: x0 + sw, y1: sd };
  }
  return { x0: 0, y0: 0, x1: sw, y1: sd };
}

export interface BoothRaisedDeckRectMm {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  heightMm: number;
  ownerKind: 'structure-addon' | 'floor-unit';
  ownerIndex: number;
}

export interface BoothNormalizationResult {
  spec: BoothSpec;
  deckRectMm: BoothRaisedDeckRectMm | null;
  storageBoxMm: { x0: number; y0: number; x1: number; y1: number } | null;
  clearWallSpansMm: Partial<Record<BoothWallRole, { uMin: number; uMax: number; blockedIntervals: [number, number][] }>>;
  notes: string[];
}

function rotatedHalfExtentsMm(w: number, d: number, rotationDeg: number): [number, number] {
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return [Math.round((w * c + d * s) / 2), Math.round((w * s + d * c) / 2)];
}

function rectsOverlap(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number },
  tol = 1,
): boolean {
  return a.x0 < b.x1 - tol && a.x1 > b.x0 + tol && a.y0 < b.y1 - tol && a.y1 > b.y0 + tol;
}

function rectInside(
  inner: { x0: number; y0: number; x1: number; y1: number },
  outer: { x0: number; y0: number; x1: number; y1: number },
  tol = 2,
): boolean {
  return (
    inner.x0 >= outer.x0 - tol &&
    inner.x1 <= outer.x1 + tol &&
    inner.y0 >= outer.y0 - tol &&
    inner.y1 <= outer.y1 + tol
  );
}

/**
 * Computes clear non-overlapping intervals [uMin, uMax] along a wall (measured from
 * startMm toward endMm) outside `storageBox`, accounting for wall thickness + clearance.
 */
function computeWallClearSpan(
  wall: z.infer<typeof BoothWallSchema>,
  storageBox: { x0: number; y0: number; x1: number; y1: number } | null,
  preferredCenterU?: number,
): { uMin: number; uMax: number; blockedIntervals: [number, number][] } {
  const [ax, ay] = wall.startMm;
  const [bx, by] = wall.endMm;
  const L = Math.hypot(bx - ax, by - ay);
  const endMargin = Math.min(150, Math.round(L * 0.08));
  if (!storageBox || L < 600) {
    return { uMin: endMargin, uMax: Math.max(endMargin, roundMm(L - endMargin)), blockedIntervals: [] };
  }

  const tx = (bx - ax) / L;
  const ty = (by - ay) / L;
  const nx = -ty;
  const ny = tx;
  const storagePad = 150; // 70 mm half-partition + 80 mm mounting clearance
  // Expand storage box by storagePad and check whether the wall runs along/through it
  const sx0 = storageBox.x0 - storagePad;
  const sy0 = storageBox.y0 - storagePad;
  const sx1 = storageBox.x1 + storagePad;
  const sy1 = storageBox.y1 + storagePad;

  // Parametric clip of segment P(u) = A + u * T against expanded storageBox
  // Also offset slightly inward by wall half-thickness so exterior perimeter walls touching the box detect it
  const halfT = (wall.thicknessMm ?? 200) / 2;
  const ox = ax + nx * Math.min(halfT, 120);
  const oy = ay + ny * Math.min(halfT, 120);

  let tMin = 0;
  let tMax = L;
  const clipAxis = (o: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-6) return o >= lo && o <= hi;
    let a = (lo - o) / d;
    let b = (hi - o) / d;
    if (a > b) [a, b] = [b, a];
    tMin = Math.max(tMin, a);
    tMax = Math.min(tMax, b);
    return tMin <= tMax;
  };

  const hits = clipAxis(ox, tx, sx0, sx1) && clipAxis(oy, ty, sy0, sy1);
  if (!hits || tMax - tMin < 20) {
    return { uMin: endMargin, uMax: Math.max(endMargin, roundMm(L - endMargin)), blockedIntervals: [] };
  }

  const b0 = roundMm(clamp(tMin, 0, L));
  const b1 = roundMm(clamp(tMax, 0, L));
  const candidates: [number, number][] = [];
  if (b0 - endMargin >= 600) candidates.push([endMargin, b0]);
  if (L - endMargin - b1 >= 600) candidates.push([b1, roundMm(L - endMargin)]);

  if (candidates.length === 0) {
    // Wall is heavily obstructed; pick the side with more remaining length
    const leftLen = Math.max(0, b0 - endMargin);
    const rightLen = Math.max(0, L - endMargin - b1);
    return rightLen >= leftLen
      ? { uMin: b1, uMax: Math.max(b1, roundMm(L - endMargin)), blockedIntervals: [[b0, b1]] }
      : { uMin: endMargin, uMax: Math.max(endMargin, b0), blockedIntervals: [[b0, b1]] };
  }

  // Choose the largest clear span; on tie, prefer the side closest to preferredCenterU
  let best = candidates[0]!;
  for (const cand of candidates.slice(1)) {
    const bestLen = best[1] - best[0];
    const candLen = cand[1] - cand[0];
    if (candLen > bestLen + 50) {
      best = cand;
    } else if (Math.abs(candLen - bestLen) <= 50 && preferredCenterU !== undefined) {
      const bestMid = (best[0] + best[1]) / 2;
      const candMid = (cand[0] + cand[1]) / 2;
      if (Math.abs(candMid - preferredCenterU) < Math.abs(bestMid - preferredCenterU)) {
        best = cand;
      }
    }
  }
  return { uMin: best[0], uMax: best[1], blockedIntervals: [[b0, b1]] };
}

/**
 * Computes exact 2D axis-aligned footprint of a wall-mounted Sculta structure's
 * raised platform deck in booth coordinates (mm), matching `structure-mount.ts`.
 */
function computeWallStructureDeckRectMm(
  wall: z.infer<typeof BoothWallSchema>,
  side: 'front' | 'back',
  offsetXmm: number,
  widthMm: number,
  depthMm: number,
  heightMm: number,
  ownerIndex: number,
): BoothRaisedDeckRectMm {
  const [ax, ay] = wall.startMm;
  const [bx, by] = wall.endMm;
  const L = Math.max(1, Math.hypot(bx - ax, by - ay));
  const tx = (bx - ax) / L;
  const ty = (by - ay) / L;
  const nx = -ty;
  const ny = tx;
  const sign = side === 'back' ? -1 : 1;
  const halfT = (wall.thicknessMm ?? 200) / 2;
  const cU = L / 2 + sign * offsetXmm;
  const uA = cU - widthMm / 2;
  const uB = cU + widthMm / 2;
  const dA = sign * halfT;
  const dB = sign * (halfT + depthMm);

  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const u of [uA, uB]) {
    for (const d of [dA, dB]) {
      const px = ax + tx * u + nx * d;
      const py = ay + ty * u + ny * d;
      if (px < x0) x0 = px;
      if (px > x1) x1 = px;
      if (py < y0) y0 = py;
      if (py > y1) y1 = py;
    }
  }
  return {
    x0: roundMm(x0),
    y0: roundMm(y0),
    x1: roundMm(x1),
    y1: roundMm(y1),
    heightMm: roundMm(heightMm),
    ownerKind: 'structure-addon',
    ownerIndex,
  };
}

/**
 * Validates and deterministically normalizes any AI-produced or user-edited JSON
 * into a safe, clash-free `BoothSpec` bounded to physical booth dimensions,
 * enforcing Policy (A):
 *   1. Single Sculta platform owner (no duplicate FAB-PLT / toe-kick LED).
 *   2. Storage-aware wall-span clamping on every wall role.
 *   3. Deck-aware elevation + anti-straddle placement for floor-units & furniture.
 */
export function normalizeBoothSpecWithLayout(input: unknown): BoothNormalizationResult {
  const parsed = BoothSpecSchema.parse(input);
  const notes: string[] = [];
  const W = roundMm(clamp(parsed.footprintMm.width, 2500, 20000));
  const D = roundMm(clamp(parsed.footprintMm.depth, 2000, 16000));
  const H = roundMm(clamp(parsed.footprintMm.height, 2400, 5500));

  const normalized: BoothSpec = {
    ...parsed,
    footprintMm: { width: W, depth: D, height: H },
    platform: {
      heightMm: roundMm(clamp(parsed.platform.heightMm, 0, 250)),
      toeKickLed: Boolean(parsed.platform.toeKickLed && parsed.platform.heightMm > 0),
    },
    pascal: {
      ...parsed.pascal,
      walls: undefined,
      storageRoom: parsed.pascal.storageRoom
        ? {
            corner: parsed.pascal.storageRoom.corner,
            widthMm: clamp(roundMm(parsed.pascal.storageRoom.widthMm), 1000, Math.max(1000, Math.round(W * 0.42))),
            depthMm: clamp(roundMm(parsed.pascal.storageRoom.depthMm), 1000, Math.max(1000, Math.round(D * 0.45))),
            doorSide: parsed.pascal.storageRoom.doorSide,
          }
        : null,
      furniture: [],
    },
    sculta: [],
  };

  // Preserve valid explicit walls or build canonical boothType walls
  const rawWalls = parsed.pascal.walls?.length ? parsed.pascal.walls : buildDefaultBoothWalls(normalized);
  const cleanWalls: z.infer<typeof BoothWallSchema>[] = [];
  for (const w of rawWalls) {
    const x0 = roundMm(clamp(w.startMm[0], 0, W));
    const y0 = roundMm(clamp(w.startMm[1], 0, D));
    const x1 = roundMm(clamp(w.endMm[0], 0, W));
    const y1 = roundMm(clamp(w.endMm[1], 0, D));
    if (Math.hypot(x1 - x0, y1 - y0) < 600) continue;
    cleanWalls.push({
      id: w.id,
      role: w.role,
      startMm: [x0, y0],
      endMm: [x1, y1],
      heightMm: roundMm(clamp(w.heightMm ?? H, 2000, H)),
      thicknessMm: roundMm(clamp(w.thicknessMm ?? 200, 80, 400)),
      material: w.material ?? 'white-plaster',
    });
  }
  normalized.pascal.walls = cleanWalls.length ? cleanWalls : buildDefaultBoothWalls(normalized);

  // Map available wall roles -> wall definitions & lengths
  const wallByRole = new Map<BoothWallRole, z.infer<typeof BoothWallSchema>>();
  const wallLenByRole = new Map<BoothWallRole, number>();
  for (const w of normalized.pascal.walls) {
    const role: BoothWallRole | undefined =
      w.role ??
      (w.id.includes('back')
        ? 'back'
        : w.id.includes('left')
          ? 'left'
          : w.id.includes('right')
            ? 'right'
            : w.id.includes('spine')
              ? 'spine'
              : undefined);
    if (role) {
      wallByRole.set(role, w);
      wallLenByRole.set(role, Math.hypot(w.endMm[0] - w.startMm[0], w.endMm[1] - w.startMm[1]));
    }
  }
  const fallbackRole: BoothWallRole =
    wallLenByRole.has('back')
      ? 'back'
      : wallLenByRole.has('spine')
        ? 'spine'
        : (wallLenByRole.keys().next().value ?? 'back');

  const storageBox = resolveStorageBoxMm(normalized);
  const clearWallSpansMm: Partial<
    Record<BoothWallRole, { uMin: number; uMax: number; blockedIntervals: [number, number][] }>
  > = {};
  for (const [role, wall] of wallByRole.entries()) {
    clearWallSpansMm[role] = computeWallClearSpan(wall, storageBox);
  }

  // ---- Pass 1: Policy (A) Single Sculta Platform Owner + Storage-Aware Wall Clamping ----
  const structureIndices = parsed.sculta
    .map((item, idx) => (item.kind === 'structure-addon' ? idx : -1))
    .filter((idx) => idx >= 0);

  let deckOwnerKind: 'structure-addon' | 'floor-unit' | null = null;
  let deckOwnerIdx = -1;
  let deckHeightMm = 0;
  let deckLed = false;

  if (structureIndices.length > 0) {
    // Choose the single owning structure-addon (first with explicit PLATFORM_H > 0, else first if platform.heightMm > 0)
    const explicitOwnerIdx = structureIndices.find((idx) => {
      const it = parsed.sculta[idx];
      return it?.kind === 'structure-addon' && (it.params.PLATFORM_H ?? 0) > 0;
    });
    if (normalized.platform.heightMm > 0) {
      deckOwnerKind = 'structure-addon';
      deckOwnerIdx = explicitOwnerIdx ?? structureIndices[0]!;
      const explicitItem = parsed.sculta[deckOwnerIdx];
      const explicitH =
        explicitItem?.kind === 'structure-addon' && (explicitItem.params.PLATFORM_H ?? 0) > 0
          ? roundMm(clamp(explicitItem.params.PLATFORM_H!, 0, 250))
          : normalized.platform.heightMm;
      deckHeightMm = explicitH;
      deckLed =
        explicitItem?.kind === 'structure-addon' && explicitItem.params.PLATFORM_LED !== undefined
          ? explicitItem.params.PLATFORM_LED > 0
          : normalized.platform.toeKickLed;
      normalized.platform = { heightMm: deckHeightMm, toeKickLed: deckLed };
    } else if (explicitOwnerIdx !== undefined) {
      const it = parsed.sculta[explicitOwnerIdx] as BoothStructureAddonItem;
      deckOwnerKind = 'structure-addon';
      deckOwnerIdx = explicitOwnerIdx;
      deckHeightMm = roundMm(clamp(it.params.PLATFORM_H ?? 0, 0, 250));
      deckLed = (it.params.PLATFORM_LED ?? 0) > 0;
      normalized.platform = { heightMm: deckHeightMm, toeKickLed: deckLed };
    }
  } else {
    // No structure-addon exists (Gap 1B): allow at most ONE floor-unit baseDeck to own the deck,
    // otherwise normalize platform.heightMm to 0 with a clear note (never silently orphan).
    const firstDeckUnitIdx = parsed.sculta.findIndex(
      (it) => it.kind === 'floor-unit' && (it.spec.baseDeck?.heightMm ?? 0) > 0,
    );
    if (firstDeckUnitIdx >= 0) {
      const fu = parsed.sculta[firstDeckUnitIdx] as BoothFloorUnitItem;
      deckOwnerKind = 'floor-unit';
      deckOwnerIdx = firstDeckUnitIdx;
      deckHeightMm = roundMm(clamp(fu.spec.baseDeck!.heightMm, 30, 240));
      deckLed = Boolean(fu.spec.baseDeck!.ledEdge);
      normalized.platform = { heightMm: deckHeightMm, toeKickLed: deckLed };
    } else if (normalized.platform.heightMm > 0) {
      notes.push(
        `Normalized platform.heightMm from ${normalized.platform.heightMm} mm to 0 mm: no Sculta canopy/shell or floor-unit baseDeck exists to own a raised deck.`,
      );
      normalized.platform = { heightMm: 0, toeKickLed: false };
    }
  }

  let deckRectMm: BoothRaisedDeckRectMm | null = null;

  // Normalize structure-addon & wall-feature first so deckRectMm is known before floor placement
  const intermediateSculta: BoothScultaItem[] = parsed.sculta.map((item, idx) => {
    if (item.kind === 'structure-addon') {
      const targetRole = wallLenByRole.has(item.hostWall) ? item.hostWall : fallbackRole;
      const wall = wallByRole.get(targetRole);
      const wallLen = wallLenByRole.get(targetRole) ?? W;
      const sign = item.side === 'back' ? -1 : 1;
      const desiredCenterU = wallLen / 2 + sign * item.offsetXmm;
      const spanInfo = wall
        ? computeWallClearSpan(wall, storageBox, desiredCenterU)
        : { uMin: 150, uMax: Math.max(150, roundMm(wallLen - 150)), blockedIntervals: [] };
      clearWallSpansMm[targetRole] = spanInfo;

      const clearSpan = Math.max(0, spanInfo.uMax - spanInfo.uMin);
      const maxSpan = Math.max(1200, Math.min(roundMm(wallLen - 300), clearSpan >= 1200 ? clearSpan : roundMm(wallLen - 300)));
      const maxProj = Math.max(1000, roundMm(Math.min(D - 400, 3800)));

      const p: Record<string, number> = { ...item.params };
      const rawW = p.W ?? Math.min(maxSpan, Math.round(clearSpan * 0.92));
      p.W = roundMm(clamp(rawW, Math.min(1600, maxSpan), maxSpan));
      p.H = roundMm(clamp(p.H ?? H, 2200, H));
      p.D = roundMm(clamp(p.D ?? Math.min(maxProj, Math.round(D * 0.52)), 900, maxProj));

      // Enforce single platform owner across all structure-addons
      if (deckOwnerKind === 'structure-addon' && idx === deckOwnerIdx && deckHeightMm > 0) {
        p.PLATFORM_H = deckHeightMm;
        p.PLATFORM_LED = deckLed ? 1 : 0;
      } else {
        if ((p.PLATFORM_H ?? 0) > 0 || (p.PLATFORM_LED ?? 0) > 0) {
          notes.push(
            `Zeroed duplicate PLATFORM_H/PLATFORM_LED on secondary structure "${item.label ?? item.structureKind}" to avoid double-counting FAB-PLT / toe-kick LED.`,
          );
        }
        p.PLATFORM_H = 0;
        p.PLATFORM_LED = 0;
      }

      // Validate via structureCad first so clamped W/D/H/PLATFORM_H are exact
      const checked = structureCad({ kind: item.structureKind, params: p });
      const finalW = checked.params.W;
      const finalD = checked.params.D;

      // Clamp offsetXmm strictly inside [spanInfo.uMin + finalW/2, spanInfo.uMax - finalW/2]
      const minCenterU = spanInfo.uMin + finalW / 2;
      const maxCenterU = spanInfo.uMax - finalW / 2;
      const clampedCenterU =
        minCenterU <= maxCenterU
          ? clamp(desiredCenterU, minCenterU, maxCenterU)
          : (spanInfo.uMin + spanInfo.uMax) / 2;
      const finalOffsetXmm = roundMm(sign * (clampedCenterU - wallLen / 2));

      if (Math.abs(finalOffsetXmm - item.offsetXmm) > 2 || Math.abs(finalW - rawW) > 2) {
        if (spanInfo.blockedIntervals.length > 0) {
          notes.push(
            `Clamped "${item.label ?? item.structureKind}" on wall "${targetRole}" to W=${finalW} mm, offsetX=${finalOffsetXmm} mm to stay clear of storage room.`,
          );
        }
      }

      if (deckOwnerKind === 'structure-addon' && idx === deckOwnerIdx && checked.platformHeightMm > 0 && wall) {
        deckRectMm = computeWallStructureDeckRectMm(
          wall,
          item.side,
          finalOffsetXmm,
          finalW,
          finalD,
          checked.platformHeightMm,
          idx,
        );
      }

      return {
        ...item,
        hostWall: targetRole,
        offsetXmm: finalOffsetXmm,
        params: checked.params,
      };
    }

    if (item.kind === 'wall-feature') {
      const targetRole = wallLenByRole.has(item.hostWall) ? item.hostWall : fallbackRole;
      const wall = wallByRole.get(targetRole);
      const wallLen = wallLenByRole.get(targetRole) ?? W;
      const spanInfo = wall ? computeWallClearSpan(wall, storageBox) : null;
      if (spanInfo && spanInfo.blockedIntervals.length > 0 && wallLen > 0) {
        const uLo = clamp(spanInfo.uMin / wallLen, 0.02, 0.92);
        const uHi = clamp(spanInfo.uMax / wallLen, uLo + 0.06, 0.98);
        const spanU = Math.max(0.06, uHi - uLo);
        const remapU = (u: number) => Number(clamp(uLo + clamp(u, 0, 1) * spanU, uLo, uHi).toFixed(4));
        const needsClamp = item.spec.elements.some((el) => {
          if (el.kind === 'wall-sconce') return el.u < uLo || el.u > uHi;
          return Math.min(el.u0, el.u1) < uLo || Math.max(el.u0, el.u1) > uHi;
        });
        if (needsClamp) {
          notes.push(
            `Remapped wall-feature "${item.label ?? item.spec.title}" on wall "${targetRole}" into clear span [${Math.round(uLo * 100)}%..${Math.round(uHi * 100)}%] away from storage room.`,
          );
          return {
            ...item,
            hostWall: targetRole,
            spec: {
              ...item.spec,
              elements: item.spec.elements.map((el) =>
                el.kind === 'wall-sconce'
                  ? { ...el, u: remapU(el.u) }
                  : { ...el, u0: remapU(Math.min(el.u0, el.u1)), u1: remapU(Math.max(el.u0, el.u1)) },
              ),
            },
          };
        }
      }
      return { ...item, hostWall: targetRole };
    }

    // floor-unit: strip conflicting baseDeck if another Sculta item owns the raised deck
    const keepDeck = deckOwnerKind === 'floor-unit' && idx === deckOwnerIdx;
    if (!keepDeck && item.spec.baseDeck) {
      notes.push(
        `Stripped baseDeck on floor-unit "${item.label ?? item.spec.title}" because another Sculta assembly already owns the booth platform.`,
      );
      return {
        ...item,
        spec: { ...item.spec, baseDeck: null },
      };
    }
    return item;
  });

  // Helper: place any floor footprint [w x d] clear of storageBox AND either
  // fully inside deckRectMm (elevation = deck.heightMm) or cleanly pushed outside deckRectMm (elevation = 0).
  const pushClearOfBoxes = (
    x: number,
    y: number,
    wMm: number,
    dMm: number,
    rotationDeg: number,
    checkDeck: boolean,
  ): { xMm: number; yMm: number; elevationMm: number } => {
    const [hx, hy] = rotatedHalfExtentsMm(wMm, dMm, rotationDeg);
    const padWall = 120;
    const minX = Math.min(W / 2, hx + padWall);
    const maxX = Math.max(minX, W - hx - padWall);
    const minY = Math.min(D / 2, hy + padWall);
    const maxY = Math.max(minY, D - hy - padWall);

    let cx = roundMm(clamp(x, minX, maxX));
    let cy = roundMm(clamp(y, minY, maxY));

    const itemRect = (px: number, py: number) => ({
      x0: px - hx,
      y0: py - hy,
      x1: px + hx,
      y1: py + hy,
    });
    const inBounds = (px: number, py: number) => px >= minX && px <= maxX && py >= minY && py <= maxY;
    const storageMargin = 140;
    const expandedStorage = storageBox
      ? {
          x0: storageBox.x0 - storageMargin,
          y0: storageBox.y0 - storageMargin,
          x1: storageBox.x1 + storageMargin,
          y1: storageBox.y1 + storageMargin,
        }
      : null;

    // 1. Push clear of storage room if overlapping
    if (expandedStorage && rectsOverlap(itemRect(cx, cy), expandedStorage)) {
      const storageCandidates: [number, number][] = [
        [cx, expandedStorage.y1 + hy + 80],
        [expandedStorage.x1 + hx + 80, cy],
        [expandedStorage.x0 - hx - 80, cy],
        [cx, expandedStorage.y0 - hy - 80],
        [expandedStorage.x1 + hx + 80, expandedStorage.y1 + hy + 80],
        [expandedStorage.x0 - hx - 80, expandedStorage.y1 + hy + 80],
      ];
      let best: [number, number] | null = null;
      let bestDist = Infinity;
      for (const [tx, ty] of storageCandidates) {
        const px = roundMm(clamp(tx, minX, maxX));
        const py = roundMm(clamp(ty, minY, maxY));
        if (!rectsOverlap(itemRect(px, py), expandedStorage)) {
          const dist = Math.hypot(px - cx, py - cy);
          if (dist < bestDist) {
            bestDist = dist;
            best = [px, py];
          }
        }
      }
      if (best) {
        [cx, cy] = best;
      }
    }

    // 2. Deck-aware elevation + anti-straddle rule
    if (checkDeck && deckRectMm && deckRectMm.heightMm > 0) {
      const cur = itemRect(cx, cy);
      if (rectInside(cur, deckRectMm)) {
        return { xMm: cx, yMm: cy, elevationMm: deckRectMm.heightMm };
      }
      if (!rectsOverlap(cur, deckRectMm)) {
        return { xMm: cx, yMm: cy, elevationMm: 0 };
      }
      // Partially straddling the raised-deck edge -> push cleanly outside deck at y = 0
      const gap = 60;
      const deckCandidates: [number, number][] = [
        [cx, deckRectMm.y1 + hy + gap],
        [deckRectMm.x1 + hx + gap, cy],
        [deckRectMm.x0 - hx - gap, cy],
        [cx, deckRectMm.y0 - hy - gap],
        [deckRectMm.x1 + hx + gap, deckRectMm.y1 + hy + gap],
        [deckRectMm.x0 - hx - gap, deckRectMm.y1 + hy + gap],
      ];
      let best: [number, number] | null = null;
      let bestDist = Infinity;
      for (const [tx, ty] of deckCandidates) {
        const px = roundMm(tx);
        const py = roundMm(ty);
        if (!inBounds(px, py)) continue;
        const r = itemRect(px, py);
        if (rectsOverlap(r, deckRectMm)) continue;
        if (expandedStorage && rectsOverlap(r, expandedStorage)) continue;
        const dist = Math.hypot(px - cx, py - cy);
        if (dist < bestDist) {
          bestDist = dist;
          best = [px, py];
        }
      }
      if (best) {
        [cx, cy] = best;
      } else {
        // Fallback: clamp to the furthest edge from deck center while staying in booth
        const fallbackY = deckRectMm.y1 + hy + gap <= maxY ? deckRectMm.y1 + hy + gap : maxY;
        cy = roundMm(clamp(fallbackY, minY, maxY));
      }
      return { xMm: cx, yMm: cy, elevationMm: 0 };
    }

    return { xMm: cx, yMm: cy, elevationMm: 0 };
  };

  // Pass 2A: If a floor-unit owns the baseDeck, place it first to establish deckRectMm
  if (deckOwnerKind === 'floor-unit' && deckOwnerIdx >= 0) {
    const owner = intermediateSculta[deckOwnerIdx] as BoothFloorUnitItem;
    const rot = Math.round(((owner.rotationDeg % 360) + 360) % 360);
    const dw = owner.spec.baseDeck?.widthMm ?? owner.spec.widthMm ?? 1800;
    const dd = owner.spec.baseDeck?.depthMm ?? owner.spec.depthMm ?? 1200;
    const placed = pushClearOfBoxes(owner.xMm, owner.yMm, dw, dd, rot, false);
    const [hx, hy] = rotatedHalfExtentsMm(dw, dd, rot);
    deckRectMm = {
      x0: placed.xMm - hx,
      y0: placed.yMm - hy,
      x1: placed.xMm + hx,
      y1: placed.yMm + hy,
      heightMm: deckHeightMm,
      ownerKind: 'floor-unit',
      ownerIndex: deckOwnerIdx,
    };
    intermediateSculta[deckOwnerIdx] = {
      ...owner,
      xMm: placed.xMm,
      yMm: placed.yMm,
      elevationMm: 0,
      rotationDeg: rot,
    };
  }

  // Pass 2B: Place all other floor-units with deck-aware elevation & anti-straddle rule
  normalized.sculta = intermediateSculta.map((item, idx) => {
    if (item.kind !== 'floor-unit') return item;
    if (deckOwnerKind === 'floor-unit' && idx === deckOwnerIdx) return item;
    const rot = Math.round(((item.rotationDeg % 360) + 360) % 360);
    const firstMod = item.spec.modules[0] as { widthMm?: number; depthMm?: number; outerRadiusMm?: number } | undefined;
    const fw = item.spec.widthMm ?? firstMod?.widthMm ?? (firstMod?.outerRadiusMm ? firstMod.outerRadiusMm * 2 : 1600);
    const fd = item.spec.depthMm ?? firstMod?.depthMm ?? (firstMod?.outerRadiusMm ? firstMod.outerRadiusMm * 2 : 700);
    const placed = pushClearOfBoxes(item.xMm, item.yMm, fw, fd, rot, true);
    return {
      ...item,
      xMm: placed.xMm,
      yMm: placed.yMm,
      elevationMm: placed.elevationMm,
      rotationDeg: rot,
    };
  });

  // Pass 2C: Place all Pascal furniture with storage clearance + deck-aware elevation + anti-straddle rule
  normalized.pascal.furniture = parsed.pascal.furniture.map((f) => {
    const meta = FURNITURE_CATALOG_META[f.kind];
    const rot = Math.round(((f.rotationDeg % 360) + 360) % 360);
    const fw = roundMm(f.widthMm ?? meta.widthMm);
    const fd = roundMm(f.depthMm ?? meta.depthMm);
    const placed = pushClearOfBoxes(f.xMm, f.yMm, fw, fd, rot, true);
    return {
      ...f,
      xMm: placed.xMm,
      yMm: placed.yMm,
      elevationMm: placed.elevationMm,
      rotationDeg: rot,
      widthMm: fw,
      depthMm: fd,
      heightMm: roundMm(f.heightMm ?? meta.heightMm),
    };
  });

  return {
    spec: normalized,
    deckRectMm,
    storageBoxMm: storageBox,
    clearWallSpansMm,
    notes,
  };
}

export function parseAndNormalizeBoothSpec(input: unknown): BoothSpec {
  return normalizeBoothSpecWithLayout(input).spec;
}

/**
 * Compiles a normalized `BoothSpec` into a valid Pascal `ExtractionResult`
 * (slab, perimeter walls, optional storage room walls + door, and catalog furniture).
 */
export function compileBoothSpecToPascalExtraction(rawSpec: BoothSpec): {
  spec: BoothSpec;
  extraction: ExtractionResult;
  wallRoleToId: Record<string, string>;
  furnitureElevationsM: Record<string, number>;
  deckRectMm: BoothRaisedDeckRectMm | null;
  normalizationNotes: string[];
} {
  const { spec, deckRectMm, notes: normalizationNotes } = normalizeBoothSpecWithLayout(rawSpec);
  const W = spec.footprintMm.width;
  const D = spec.footprintMm.depth;
  const H = spec.footprintMm.height;
  const wM = toM(W);
  const dM = toM(D);

  const walls: WallContract[] = [];
  const wallRoleToId: Record<string, string> = {};

  for (const w of spec.pascal.walls ?? []) {
    if (w.role) wallRoleToId[w.role] = w.id;
    walls.push({
      id: w.id,
      kind: 'wall',
      startM: { x: toM(w.startMm[0]), y: toM(w.startMm[1]) },
      endM: { x: toM(w.endMm[0]), y: toM(w.endMm[1]) },
      thicknessM: toM(w.thicknessMm ?? 200),
      heightM: toM(w.heightMm ?? H),
      provenance: { sourceKind: 'gemini', sourcePrimitiveIds: [], confidence: 1, extractionType: 'wall' },
      metadata: { material: w.material ?? 'white-plaster', aiPass: 'core', boothWallRole: w.role ?? w.id },
    });
  }

  const doors: DoorContract[] = [];
  const storageBox = resolveStorageBoxMm(spec);
  if (storageBox && spec.pascal.storageRoom) {
    const sr = spec.pascal.storageRoom;
    const x0 = toM(storageBox.x0);
    const y0 = toM(storageBox.y0);
    const x1 = toM(storageBox.x1);
    const y1 = toM(storageBox.y1);
    const hM = toM(H);
    const tM = 0.14;

    const addPartWall = (id: string, sx: number, sy: number, ex: number, ey: number) => {
      walls.push({
        id,
        kind: 'wall',
        startM: { x: sx, y: sy },
        endM: { x: ex, y: ey },
        thicknessM: tM,
        heightM: hM,
        provenance: { sourceKind: 'gemini', sourcePrimitiveIds: [], confidence: 1, extractionType: 'wall' },
        metadata: { material: 'white-plaster', aiPass: 'core', boothStorage: true },
      });
    };

    // Front partition facing south into the booth
    addPartWall('wall_storage_south', x0, y1, x1, y1);
    if (sr.corner === 'back-left') {
      addPartWall('wall_storage_east', x1, y0, x1, y1);
    } else if (sr.corner === 'back-right') {
      addPartWall('wall_storage_west', x0, y1, x0, y0);
    } else {
      addPartWall('wall_storage_west', x0, y1, x0, y0);
      addPartWall('wall_storage_east', x1, y0, x1, y1);
    }

    const doorW = 0.85;
    if (sr.doorSide === 'east' && sr.corner !== 'back-right' && y1 - y0 >= 1.1) {
      const midY = (y0 + y1) / 2;
      doors.push({
        id: 'door_storage_1',
        kind: 'door',
        wallId: 'wall_storage_east',
        startM: { x: x1, y: Number((midY - doorW / 2).toFixed(4)) },
        endM: { x: x1, y: Number((midY + doorW / 2).toFixed(4)) },
        provenance: { sourceKind: 'gemini', sourcePrimitiveIds: [], confidence: 1, extractionType: 'door' },
      });
    } else if (sr.doorSide === 'west' && sr.corner !== 'back-left' && y1 - y0 >= 1.1) {
      const midY = (y0 + y1) / 2;
      doors.push({
        id: 'door_storage_1',
        kind: 'door',
        wallId: 'wall_storage_west',
        startM: { x: x0, y: Number((midY + doorW / 2).toFixed(4)) },
        endM: { x: x0, y: Number((midY - doorW / 2).toFixed(4)) },
        provenance: { sourceKind: 'gemini', sourcePrimitiveIds: [], confidence: 1, extractionType: 'door' },
      });
    } else if (x1 - x0 >= 1.05) {
      const midX = (x0 + x1) / 2;
      doors.push({
        id: 'door_storage_1',
        kind: 'door',
        wallId: 'wall_storage_south',
        startM: { x: Number((midX - doorW / 2).toFixed(4)), y: y1 },
        endM: { x: Number((midX + doorW / 2).toFixed(4)), y: y1 },
        provenance: { sourceKind: 'gemini', sourcePrimitiveIds: [], confidence: 1, extractionType: 'door' },
      });
    }
  }

  const usedFamilies = new Map<string, FurnitureFamilyItemContract>();
  const furnitureElevationsM: Record<string, number> = {};
  const furniture: FurnitureItemContract[] = spec.pascal.furniture.map((f, idx) => {
    const meta = FURNITURE_CATALOG_META[f.kind];
    if (!usedFamilies.has(meta.familyId)) {
      usedFamilies.set(meta.familyId, {
        familyId: meta.familyId,
        label: meta.label,
        defaultWidthM: toM(meta.widthMm),
        defaultDepthM: toM(meta.depthMm),
        defaultHeightM: toM(meta.heightMm),
        category: meta.category,
      });
    }
    const id = `booth_furn_${idx + 1}`;
    furnitureElevationsM[id] = toM(f.elevationMm ?? 0);
    return {
      id,
      kind: 'furniture',
      familyId: meta.familyId,
      positionM: { x: toM(f.xMm), y: toM(f.yMm) },
      rotationDeg: f.rotationDeg,
      widthM: toM(f.widthMm ?? meta.widthMm),
      depthM: toM(f.depthMm ?? meta.depthMm),
      heightM: toM(f.heightMm ?? meta.heightMm),
      provenance: {
        sourceKind: 'gemini',
        sourcePrimitiveIds: [],
        confidence: 1,
        extractionType: 'furniture',
        note: f.label ?? meta.label,
      },
    };
  });

  const slug = spec.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'exhibition-booth';
  const documentFrame = {
    pageId: `${slug}.json`,
    pageBoundsPt: [0, 0, wM, dM] as [number, number, number, number],
    scaleMmPerPt: 1000,
    widthM: wM,
    heightM: dM,
    orientation: (wM >= dM ? 'landscape' : 'portrait') as 'landscape' | 'portrait',
  };

  // Pascal slab is strictly the fixed architectural subfloor (elevationM: 0, thicknessM: 0.2),
  // completely decoupled from Sculta's raised booth platform so FAB-PLT is never double-counted.
  const extraction: ExtractionResult = {
    document: documentFrame,
    slab: {
      id: 'booth_slab_1',
      kind: 'slab',
      polygonM: [
        { x: 0, y: 0 },
        { x: wM, y: 0 },
        { x: wM, y: dM },
        { x: 0, y: dM },
      ],
      thicknessM: 0.2,
      elevationM: 0,
      provenance: { sourceKind: 'gemini', sourcePrimitiveIds: [], confidence: 1, extractionType: 'slab' },
    },
    walls,
    columns: [],
    windows: [],
    doors,
    furniture,
    furnitureFamilies: [...usedFamilies.values()],
    review: [],
    rejectedItems: [],
    reviewSummary: { total: 0, returned: 0, truncated: false, limit: 0, byReason: {} },
    audit: {
      generatedAt: new Date().toISOString(),
      documentFrame,
      counts: {
        slab: 1,
        walls: walls.length,
        columns: 0,
        windows: 0,
        doors: doors.length,
        furniture: furniture.length,
        review: 0,
        rejected: 0,
      },
      rejectedIds: [],
      notes: [`booth-spec v1: ${spec.title} (${W}x${D}x${H}mm, ${spec.boothType})`, ...normalizationNotes],
    },
  };

  return { spec, extraction, wallRoleToId, furnitureElevationsM, deckRectMm, normalizationNotes };
}

export type CompiledBoothScultaTask =
  | {
      kind: 'structure-addon';
      label: string;
      hostWallRole: BoothWallRole;
      side: 'front' | 'back';
      offsetXmm: number;
      design: StructureDesign;
      script: string;
    }
  | {
      kind: 'floor-unit';
      label: string;
      positionM: [number, number, number];
      rotationY: number;
      script: string;
      spec: FloorInstallationSpec;
    }
  | {
      kind: 'wall-feature';
      label: string;
      hostWallRole: BoothWallRole;
      side: 'front' | 'back';
      script: string;
      spec: WallElevationSpec;
    };

/**
 * Compiles every Sculta entry in a `BoothSpec` into deterministic Sculta-Pipe v0.4.6
 * scripts and mount plans ready for `sculta-worker` and Pascal installation.
 */
export function compileBoothScultaPlan(
  rawSpec: BoothSpec,
  hostWallByRole?: Partial<Record<BoothWallRole, HostWallContextMm>>,
): CompiledBoothScultaTask[] {
  const { spec, clearWallSpansMm } = normalizeBoothSpecWithLayout(rawSpec);
  const W = spec.footprintMm.width;
  const D = spec.footprintMm.depth;
  const H = spec.footprintMm.height;
  const wallLenByRole: Partial<Record<BoothWallRole, number>> = {};
  for (const w of spec.pascal.walls ?? []) {
    if (w.role) {
      wallLenByRole[w.role] = Math.hypot(w.endMm[0] - w.startMm[0], w.endMm[1] - w.startMm[1]);
    }
  }

  return spec.sculta.map((item, idx): CompiledBoothScultaTask => {
    if (item.kind === 'structure-addon') {
      const design: StructureDesign = { kind: item.structureKind as StructureKind, params: item.params };
      const cad = structureCad(design);
      return {
        kind: 'structure-addon',
        label: item.label ?? (item.structureKind === 'canopy' ? 'Slatted canopy' : 'Sculpted shell'),
        hostWallRole: item.hostWall,
        side: item.side,
        offsetXmm: item.offsetXmm,
        design: { kind: item.structureKind, params: cad.params },
        script: cad.script,
      };
    }

    if (item.kind === 'floor-unit') {
      const floorSpec: FloorInstallationSpec = {
        kind: 'floor-installation',
        title: item.spec.title || item.label || `Booth Unit ${idx + 1}`,
        widthMm: item.spec.widthMm,
        depthMm: item.spec.depthMm,
        heightMm: item.spec.heightMm,
        fullCeilingHeight: item.spec.fullCeilingHeight,
        baseDeck: item.spec.baseDeck ?? null,
        modules: item.spec.modules,
      };
      const script = compileFloorInstallationSpecToSculta(floorSpec, {
        spaceScale: {
          ceilingHeightMm: H,
          footprintMm: [W, D],
          wallCount: spec.pascal.walls?.length ?? 2,
          curvedWallCount: 0,
        },
        siteNature: 'exhibition booth',
        paletteHints: [],
        nearbyElements: [],
      });
      return {
        kind: 'floor-unit',
        label: item.label ?? floorSpec.title,
        positionM: [toM(item.xMm), toM(item.elevationMm ?? 0), toM(item.yMm)],
        rotationY: (item.rotationDeg * Math.PI) / 180,
        script,
        spec: floorSpec,
      };
    }

    // wall-feature: merge storage-occupied spans into hostWall openingsMm so Sculta
    // wall layout stays clear of any storage partition corner on the same wall.
    const baseCtx: HostWallContextMm = hostWallByRole?.[item.hostWall] ?? {
      wallId: `wall_${item.hostWall}`,
      wallLengthMm: Math.round(wallLenByRole[item.hostWall] ?? W),
      wallHeightMm: H,
      wallThicknessMm: 200,
      side: item.side === 'back' ? 'exterior' : 'interior',
      openingsMm: [],
    };
    const blocked = clearWallSpansMm[item.hostWall]?.blockedIntervals ?? [];
    const hostCtx: HostWallContextMm =
      blocked.length > 0
        ? {
            ...baseCtx,
            openingsMm: [
              ...(baseCtx.openingsMm ?? []),
              ...blocked.map(([u0, u1], bi) => ({
                id: `storage_block_${bi}`,
                kind: 'door' as const,
                u0,
                u1,
                z0: 0,
                z1: baseCtx.wallHeightMm,
              })),
            ],
          }
        : baseCtx;
    const wallSpec: WallElevationSpec = {
      kind: 'wall-elevation',
      title: item.spec.title || item.label || `Feature Wall ${idx + 1}`,
      backingColorRgb: item.spec.backingColorRgb,
      coveTopLed: item.spec.coveTopLed,
      elements: item.spec.elements,
    };
    const script = compileWallElevationSpecToSculta(wallSpec, hostCtx);
    return {
      kind: 'wall-feature',
      label: item.label ?? wallSpec.title,
      hostWallRole: item.hostWall,
      side: item.side,
      script,
      spec: wallSpec,
    };
  });
}

// ------------------------------------------------------------------ Presets & Deterministic Brief Synthesizer

export const BOOTH_PRESETS: Record<string, BoothSpec> = {
  'sweeping-canopy-corner': parseAndNormalizeBoothSpec({
    version: 1,
    title: '6x4m Sweeping Timber Canopy Corner Booth',
    footprintMm: { width: 6000, depth: 4000, height: 3000 },
    boothType: 'corner-2-open',
    platform: { heightMm: 100, toeKickLed: true },
    pascal: {
      storageRoom: { corner: 'back-left', widthMm: 1600, depthMm: 1300, doorSide: 'east' },
      furniture: [
        { kind: 'coffee-table', label: 'VIP Coffee Table', xMm: 2200, yMm: 2700, rotationDeg: 0 },
        { kind: 'lounge-chair', label: 'Lounge Chair L', xMm: 1450, yMm: 2700, rotationDeg: 90 },
        { kind: 'lounge-chair', label: 'Lounge Chair R', xMm: 2950, yMm: 2700, rotationDeg: 270 },
      ],
    },
    sculta: [
      {
        kind: 'structure-addon',
        label: 'Sweeping Timber Canopy',
        hostWall: 'back',
        side: 'front',
        structureKind: 'canopy',
        offsetXmm: 800,
        params: {
          W: 4000,
          D: 2100,
          H: 3000,
          T: 56,
          RIBS: 13,
          SWEEPING_RIBS: 1,
          WAVE: 520,
          PEAK: 48,
          LED: 1,
          PLATFORM_H: 100,
          PLATFORM_LED: 1,
        },
      },
      {
        kind: 'floor-unit',
        label: 'Fluted Reception Counter',
        xMm: 4600,
        yMm: 3100,
        rotationDeg: 0,
        spec: {
          kind: 'floor-installation',
          title: 'Fluted Reception Counter',
          widthMm: 1800,
          depthMm: 680,
          heightMm: 1050,
          modules: [
            {
              kind: 'counter-unit',
              label: 'Reception Counter',
              widthMm: 1800,
              depthMm: 680,
              heightMm: 1050,
              fluted: true,
              ledToeKick: true,
              bodyColorRgb: [0.54, 0.38, 0.24],
              topColorRgb: [0.92, 0.9, 0.86],
            },
          ],
        },
      },
    ],
  }),

  'monolithic-shell-pavilion': parseAndNormalizeBoothSpec({
    version: 1,
    title: '7x5m Monolithic Shell Pavilion',
    footprintMm: { width: 7000, depth: 5000, height: 3000 },
    boothType: 'inline-1-open',
    platform: { heightMm: 0, toeKickLed: false },
    pascal: {
      storageRoom: null,
      furniture: [
        { kind: 'meeting-table', label: 'Consultation Table', xMm: 3500, yMm: 3100, rotationDeg: 0 },
        { kind: 'office-chair', label: 'Chair 1', xMm: 2700, yMm: 3100, rotationDeg: 90 },
        { kind: 'office-chair', label: 'Chair 2', xMm: 4300, yMm: 3100, rotationDeg: 270 },
        { kind: 'office-chair', label: 'Chair 3', xMm: 3500, yMm: 2450, rotationDeg: 180 },
        { kind: 'office-chair', label: 'Chair 4', xMm: 3500, yMm: 3750, rotationDeg: 0 },
      ],
    },
    sculta: [
      {
        kind: 'structure-addon',
        label: 'Biomorphic Monolithic Shell',
        hostWall: 'back',
        side: 'front',
        structureKind: 'shell',
        offsetXmm: 0,
        params: {
          W: 5800,
          D: 2200,
          H: 3000,
          T: 220,
          WAVE: 480,
          PEAK: 54,
          RADIUS: 460,
          LED: 1,
          OCULUS: 360,
          RING_LED: 1,
        },
      },
      {
        kind: 'wall-feature',
        label: 'Left Fluted Feature Wall',
        hostWall: 'left',
        side: 'front',
        spec: {
          kind: 'wall-elevation',
          title: 'Left Fluted Feature Wall',
          coveTopLed: true,
          elements: [
            { kind: 'fluted-niche', label: 'Timber Flutes', u0: 0.08, u1: 0.42, v0: 0.08, v1: 0.92, slatCount: 12, recessed: true, ledPerimeter: true },
            { kind: 'focal-frame', label: 'Brand Medallion', u0: 0.52, u1: 0.88, v0: 0.24, v1: 0.84, shape: 'circle', surface: 'artwork', ledHalo: true },
          ],
        },
      },
    ],
  }),

  'island-expo-stand': parseAndNormalizeBoothSpec({
    version: 1,
    title: '6x6m Island Expo Stand',
    footprintMm: { width: 6000, depth: 6000, height: 3400 },
    boothType: 'island-4-open',
    platform: { heightMm: 100, toeKickLed: true },
    pascal: {
      storageRoom: null,
      furniture: [
        { kind: 'coffee-table', label: 'Lounge Table', xMm: 2100, yMm: 4200, rotationDeg: 0 },
        { kind: 'lounge-chair', label: 'Chair A', xMm: 1400, yMm: 4200, rotationDeg: 90 },
        { kind: 'lounge-chair', label: 'Chair B', xMm: 2800, yMm: 4200, rotationDeg: 270 },
        { kind: 'display-pedestal', label: 'Product Plinth 1', xMm: 4700, yMm: 1600, rotationDeg: 0 },
        { kind: 'display-pedestal', label: 'Product Plinth 2', xMm: 4700, yMm: 2900, rotationDeg: 0 },
      ],
    },
    sculta: [
      {
        kind: 'structure-addon',
        label: 'Central Canopy Spine',
        hostWall: 'spine',
        side: 'front',
        structureKind: 'canopy',
        offsetXmm: 0,
        params: {
          W: 3600,
          D: 1800,
          H: 3200,
          T: 52,
          RIBS: 12,
          SWEEPING_RIBS: 1,
          WAVE: 420,
          PEAK: 50,
          LED: 1,
          PLATFORM_H: 100,
          PLATFORM_LED: 1,
        },
      },
      {
        kind: 'floor-unit',
        label: 'Reception & Halo Counter',
        xMm: 3900,
        yMm: 4600,
        rotationDeg: 0,
        spec: {
          kind: 'floor-installation',
          title: 'Island Reception Counter',
          widthMm: 1900,
          depthMm: 700,
          heightMm: 1050,
          modules: [
            {
              kind: 'counter-unit',
              label: 'Fluted Counter',
              widthMm: 1900,
              depthMm: 700,
              heightMm: 1050,
              fluted: true,
              ledToeKick: true,
            },
          ],
        },
      },
    ],
  }),
};

/**
 * Deterministic natural-language brief parser so users can generate or iterate
 * on a valid `BoothSpec` JSON immediately even when no AI API key is configured.
 */
export function synthesizeBoothSpecFromBrief(prompt: string, currentSpec?: BoothSpec | null): BoothSpec {
  const t = prompt.toLowerCase();

  // Start from currentSpec for iterative editing, or choose closest preset for new booths
  const base: BoothSpec = currentSpec
    ? structuredClone(parseAndNormalizeBoothSpec(currentSpec))
    : /\bisland\b/.test(t)
      ? structuredClone(BOOTH_PRESETS['island-expo-stand'])
      : /\bshell\b|\bmonolith|\bmodon\b|\boculus\b/.test(t)
        ? structuredClone(BOOTH_PRESETS['monolithic-shell-pavilion'])
        : structuredClone(BOOTH_PRESETS['sweeping-canopy-corner']);

  // Parse explicit dimensions such as "8m x 5m", "6x4", "7000x4500mm", "height 3.5m"
  const dimMatch = t.match(/(\d+(?:\.\d+)?)\s*(mm|m)?\s*[x×by]+\s*(\d+(?:\.\d+)?)\s*(mm|m)?/i);
  if (dimMatch) {
    const rawW = Number(dimMatch[1]);
    const rawD = Number(dimMatch[3]);
    const unit = (dimMatch[4] || dimMatch[2] || '').toLowerCase();
    const isMm = unit === 'mm' || rawW >= 100 || rawD >= 100;
    if (Number.isFinite(rawW) && Number.isFinite(rawD) && rawW > 0 && rawD > 0) {
      base.footprintMm.width = roundMm(isMm ? rawW : rawW * 1000);
      base.footprintMm.depth = roundMm(isMm ? rawD : rawD * 1000);
      base.pascal.walls = undefined; // regenerate walls cleanly to new footprint
    }
  }
  const hMatch = t.match(/(?:height|tall|ceiling|h\s*[:=])\s*(\d+(?:\.\d+)?)\s*(mm|m)?/i);
  if (hMatch) {
    const rawH = Number(hMatch[1]);
    const isMm = (hMatch[2] || '').toLowerCase() === 'mm' || rawH >= 100;
    if (Number.isFinite(rawH) && rawH > 0) {
      base.footprintMm.height = roundMm(isMm ? rawH : rawH * 1000);
      base.pascal.walls = undefined;
    }
  }

  // Booth layout type
  if (/\bisland\b/.test(t)) {
    base.boothType = 'island-4-open';
    base.pascal.walls = undefined;
  } else if (/\bpeninsula\b|3[- ]?open/.test(t)) {
    base.boothType = 'peninsula-3-open';
    base.pascal.walls = undefined;
  } else if (/\binline\b|\b3[- ]?wall|u[- ]?shape/.test(t)) {
    base.boothType = 'inline-1-open';
    base.pascal.walls = undefined;
  } else if (/\bcorner\b|2[- ]?open|l[- ]?shape/.test(t)) {
    base.boothType = 'corner-2-open';
    base.pascal.walls = undefined;
  }

  // Platform / plinth
  if (/no platform|without platform|flat floor/.test(t)) {
    base.platform = { heightMm: 0, toeKickLed: false };
  } else if (/platform|plinth|raised/.test(t)) {
    const pMatch = t.match(/(\d{2,3})\s*mm\s*(?:raised\s*)?(?:platform|plinth)/);
    base.platform = {
      heightMm: pMatch ? clamp(Number(pMatch[1]), 60, 220) : 100,
      toeKickLed: !/no (?:toe[- ]?kick )?led/.test(t),
    };
  }

  // Storage room
  if (/no storage|remove storage/.test(t)) {
    base.pascal.storageRoom = null;
  } else if (/storage|back[- ]?of[- ]?house|store\s*room/.test(t)) {
    const corner = /right/.test(t) ? 'back-right' : /center/.test(t) ? 'center-back' : 'back-left';
    base.pascal.storageRoom = {
      corner,
      widthMm: 1600,
      depthMm: 1300,
      doorSide: corner === 'back-right' ? 'west' : 'east',
    };
  }

  // Update primary structure add-on if requested
  const primaryStructure = base.sculta.find((s): s is BoothStructureAddonItem => s.kind === 'structure-addon');
  const wantsShell = /\bshell\b|\bmonolith|\bmodon\b|\boculus\b/.test(t);
  const wantsCanopy = /\bcanopy\b|\brib|\bsweep|\btimber\b|\bmind spirit\b/.test(t);
  if (primaryStructure) {
    if (wantsShell && !wantsCanopy) {
      primaryStructure.structureKind = 'shell';
      primaryStructure.label = 'Biomorphic Monolithic Shell';
      primaryStructure.params = {
        ...primaryStructure.params,
        T: 220,
        LED: 1,
        OCULUS: /no oculus/.test(t) ? 0 : 360,
        RING_LED: /no oculus/.test(t) ? 0 : 1,
      };
      delete primaryStructure.params.SWEEPING_RIBS;
      delete primaryStructure.params.RIBS;
    } else if (wantsCanopy) {
      primaryStructure.structureKind = 'canopy';
      primaryStructure.label = /post|rail/.test(t) ? 'Slatted Timber Canopy' : 'Sweeping Timber Canopy';
      primaryStructure.params = {
        ...primaryStructure.params,
        SWEEPING_RIBS: /post|rail/.test(t) ? 0 : 1,
        LED: 1,
      };
    }
    if (base.platform.heightMm > 0) {
      primaryStructure.params.PLATFORM_H = base.platform.heightMm;
      primaryStructure.params.PLATFORM_LED = base.platform.toeKickLed ? 1 : 0;
    } else {
      primaryStructure.params.PLATFORM_H = 0;
      primaryStructure.params.PLATFORM_LED = 0;
    }
    // Scale primary structure cleanly to updated booth width
    const targetW = Math.round(base.footprintMm.width * (base.pascal.storageRoom ? 0.66 : 0.8));
    primaryStructure.params.W = clamp(targetW, 1800, base.footprintMm.width - 400);
    primaryStructure.params.D = clamp(Math.round(base.footprintMm.depth * 0.52), 1100, base.footprintMm.depth - 400);
    primaryStructure.params.H = base.footprintMm.height;
    primaryStructure.offsetXmm = base.pascal.storageRoom?.corner === 'back-left' ? Math.round(base.pascal.storageRoom.widthMm * 0.45) : 0;
  }

  // Title refresh
  if (prompt.trim()) {
    const wStr = (base.footprintMm.width / 1000).toFixed(base.footprintMm.width % 1000 === 0 ? 0 : 1);
    const dStr = (base.footprintMm.depth / 1000).toFixed(base.footprintMm.depth % 1000 === 0 ? 0 : 1);
    const styleLabel =
      primaryStructure?.structureKind === 'shell' ? 'Monolithic Shell' : 'Sweeping Canopy';
    base.title = `${wStr}x${dStr}m ${styleLabel} Booth`;
  }

  return parseAndNormalizeBoothSpec(base);
}

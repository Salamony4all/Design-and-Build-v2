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
import {
  UniversalCadPrimitiveSchema,
  compileUniversalCadPrimitiveToSculta,
  type UniversalCadPrimitive,
} from './booth-cad-primitives';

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
    style: z.enum(['rect', 'fluted', 'sculpted', 'curved']).optional(),
    fluted: z.boolean().optional(),
    glassShowcase: z.boolean().optional(),
    bodyColorRgb: Rgb01Schema.optional(),
    topColorRgb: Rgb01Schema.optional(),
    ledToeKick: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('sculpted-pavilion'),
    label: z.string().max(80).optional(),
    widthMm: z.number().finite().min(2400).max(10000).optional(),
    depthMm: z.number().finite().min(2000).max(8000).optional(),
    heightMm: z.number().finite().min(2400).max(4500).optional(),
    cornerRadiusMm: z.number().finite().min(180).max(1200).optional(),
    roofThicknessMm: z.number().finite().min(160).max(420).optional(),
    pierWidthMm: z.number().finite().min(180).max(520).optional(),
    pierLayout: z.enum(['left-portal-and-back', 'four-corners', 'three-piers', 'back-wall-and-flank']).optional(),
    oculusDiameterMm: z.number().finite().min(0).max(2000).optional(),
    oculusOffsetXFrac: z.number().finite().min(-0.38).max(0.38).optional(),
    oculusOffsetFrontFrac: z.number().finite().min(-0.38).max(0.38).optional(),
    oculusRingLed: z.boolean().optional(),
    organicLobe: z.boolean().optional(),
    plinthHeightMm: z.number().finite().min(0).max(220).optional(),
    plinthLed: z.boolean().optional(),
    fasciaLedBand: z.boolean().optional(),
    shellColorRgb: Rgb01Schema.optional(),
    plinthColorRgb: Rgb01Schema.optional(),
  }),
  z.object({
    kind: z.literal('arch-portal'),
    label: z.string().max(80).optional(),
    xMm: z.number().finite().optional(),
    yMm: z.number().finite().optional(),
    rotationDeg: z.number().finite().optional(),
    widthMm: z.number().finite().min(800).max(3600).optional(),
    depthMm: z.number().finite().min(140).max(600).optional(),
    heightMm: z.number().finite().min(1900).max(4200).optional(),
    frameThicknessMm: z.number().finite().min(80).max(260).optional(),
    ledPerimeter: z.boolean().optional(),
    colorRgb: Rgb01Schema.optional(),
  }),
  z.object({
    kind: z.literal('slat-screen'),
    label: z.string().max(80).optional(),
    xMm: z.number().finite().optional(),
    yMm: z.number().finite().optional(),
    rotationDeg: z.number().finite().optional(),
    widthMm: z.number().finite().min(450).max(5000).optional(),
    heightMm: z.number().finite().min(1200).max(4200).optional(),
    slatCount: z.number().int().min(3).max(28).optional(),
    slatWidthMm: z.number().finite().min(24).max(150).optional(),
    slatDepthMm: z.number().finite().min(24).max(150).optional(),
    slatShape: z.enum(['round', 'rect']).optional(),
    includeRails: z.boolean().optional(),
    colorRgb: Rgb01Schema.optional(),
  }),
  z.object({
    kind: z.literal('stepped-plinth'),
    label: z.string().max(80).optional(),
    xMm: z.number().finite().optional(),
    yMm: z.number().finite().optional(),
    shape: z.enum(['circle', 'rounded-rect']).optional(),
    outerDiameterMm: z.number().finite().min(700).max(3400).optional(),
    tiers: z.number().int().min(1).max(3).optional(),
    totalHeightMm: z.number().finite().min(140).max(950).optional(),
    tierColorRgb: Rgb01Schema.optional(),
    topColorRgb: Rgb01Schema.optional(),
    ledRings: z.boolean().optional(),
    featureTop: z.enum(['none', 'planter-tree', 'pedestal', 'sculpture']).optional(),
    featureHeightMm: z.number().finite().min(400).max(3600).optional(),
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
    widthMm: z.number().finite().min(40).max(10000).optional(),
    depthMm: z.number().finite().min(40).max(10000).optional(),
    heightMm: z.number().finite().min(400).max(4800).optional(),
    fullCeilingHeight: z.boolean().optional(),
    baseDeck: z
      .object({
        shape: z.enum(['rect', 'circle']),
        widthMm: z.number().finite().min(600).max(10000),
        depthMm: z.number().finite().min(600).max(10000),
        heightMm: z.number().finite().min(30).max(240),
        colorRgb: Rgb01Schema.optional(),
        ledEdge: z.boolean().optional(),
      })
      .nullable()
      .optional(),
    modules: z.array(FloorModuleSchema).min(1).max(8),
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
    radialSpokes: z.number().int().min(4).max(16).optional(),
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

export const BoothCadModuleItemSchema = z.object({
  kind: z.literal('cad-module'),
  label: z.string().min(1).max(80).optional(),
  xMm: z.number().finite(),
  yMm: z.number().finite(),
  zBottomMm: z.number().finite().min(0).max(6000).default(0),
  rotationDeg: z.number().finite().default(0),
  primitive: UniversalCadPrimitiveSchema,
});
export type BoothCadModuleItem = z.infer<typeof BoothCadModuleItemSchema>;

export const BoothScultaItemSchema = z.discriminatedUnion('kind', [
  BoothStructureAddonItemSchema,
  BoothFloorUnitItemSchema,
  BoothWallFeatureItemSchema,
  BoothCadModuleItemSchema,
]);
export type BoothScultaItem = z.infer<typeof BoothScultaItemSchema>;

export const BoothObservedArchitectureSchema = z
  .object({
    roofType: z
      .enum([
        'none-open-top',
        'hanging-rings',
        'hanging-beams',
        'solid-flat-roof',
        'solid-organic-roof',
        'ribbed-canopy',
        'monolithic-tunnel',
      ])
      .optional(),
    hasSolidRoof: z.boolean().optional(),
    hasFloorPlinth: z.boolean().optional(),
    visibleLayers: z.array(z.string().max(120)).max(24).optional(),
  })
  .optional();

export const BoothSpecSchema = z.object({
  version: z.literal(1).default(1),
  title: z.string().min(1).max(100).default('Exhibition Booth'),
  observedArchitecture: BoothObservedArchitectureSchema,
  footprintMm: z.object({
    width: z.number().finite().min(2500).max(20000).default(6000),
    depth: z.number().finite().min(2000).max(16000).default(4000),
    height: z.number().finite().min(2400).max(6500).default(3200),
  }),
  boothType: BoothTypeSchema.default('corner-2-open'),
  platform: z
    .object({
      heightMm: z.number().finite().min(0).max(250).default(0),
      toeKickLed: z.boolean().default(false),
    })
    .default({ heightMm: 0, toeKickLed: false }),
  pascal: z
    .object({
      walls: z.array(BoothWallSchema).max(12).optional(),
      storageRoom: BoothStorageRoomSchema.nullable().optional(),
      furniture: z.array(BoothFurnitureItemSchema).max(24).default([]),
    })
    .default({ furniture: [] }),
  sculta: z.array(BoothScultaItemSchema).max(16).default([]),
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
  // island-4-open: only create an interior spine wall when a wall-feature or structure-addon
  // actually mounts to a wall; self-supporting sculpted/arch pavilions stay cleanly open on all 4 sides!
  const needsWall = spec.sculta.some((s) => s.kind === 'structure-addon' || s.kind === 'wall-feature');
  if (!needsWall) return [];
  const marginX = Math.round(W * 0.16);
  const spineY = Math.round(D * 0.28);
  return [
    {
      id: 'wall_spine',
      role: 'spine',
      startMm: [marginX, spineY],
      endMm: [W - marginX, spineY],
      heightMm: H,
      thicknessMm: 200,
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
  ownerKind: 'structure-addon' | 'floor-unit' | 'cad-module';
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
  const H = roundMm(clamp(parsed.footprintMm.height, 2400, 6500));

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
  const rawWalls = parsed.pascal.walls?.length ? parsed.pascal.walls : buildDefaultBoothWalls({ ...normalized, sculta: parsed.sculta });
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
  normalized.pascal.walls = cleanWalls;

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

  let deckOwnerKind: 'structure-addon' | 'floor-unit' | 'cad-module' | null = null;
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
    // No structure-addon exists (Gap 1B): allow at most ONE floor-level extruded-slab plinth
    // OR floor-unit (sculpted-pavilion plinth / baseDeck) to own the booth deck.
    const firstSlabPlinthIdx = parsed.sculta.findIndex(
      (it) =>
        it.kind === 'cad-module' &&
        it.zBottomMm <= 5 &&
        it.primitive.kind === 'extruded-slab' &&
        it.primitive.thicknessMm >= 40 &&
        it.primitive.thicknessMm <= 250 &&
        it.primitive.widthMm >= W * 0.45 &&
        it.primitive.depthMm >= D * 0.45,
    );
    const findPavilionPlinthMod = (it: BoothScultaItem) =>
      it.kind === 'floor-unit'
        ? it.spec.modules.find((m) => m.kind === 'sculpted-pavilion' && (m.plinthHeightMm ?? 0) >= 40)
        : undefined;
    const firstPavIdx = parsed.sculta.findIndex((it) => Boolean(findPavilionPlinthMod(it)));
    const firstDeckUnitIdx =
      firstPavIdx >= 0
        ? firstPavIdx
        : parsed.sculta.findIndex((it) => it.kind === 'floor-unit' && (it.spec.baseDeck?.heightMm ?? 0) > 0);
    if (firstSlabPlinthIdx >= 0) {
      const cm = parsed.sculta[firstSlabPlinthIdx] as BoothCadModuleItem;
      const slab = cm.primitive as Extract<UniversalCadPrimitive, { kind: 'extruded-slab' }>;
      deckOwnerKind = 'cad-module';
      deckOwnerIdx = firstSlabPlinthIdx;
      deckHeightMm = roundMm(clamp(slab.thicknessMm, 40, 250));
      deckLed = slab.perimeterLed === 'bottom' || slab.perimeterLed === 'top';
      normalized.platform = { heightMm: deckHeightMm, toeKickLed: deckLed };
    } else if (firstDeckUnitIdx >= 0) {
      const fu = parsed.sculta[firstDeckUnitIdx] as BoothFloorUnitItem;
      const pavMod = findPavilionPlinthMod(fu);
      deckOwnerKind = 'floor-unit';
      deckOwnerIdx = firstDeckUnitIdx;
      if (pavMod && pavMod.kind === 'sculpted-pavilion') {
        deckHeightMm = roundMm(clamp(pavMod.plinthHeightMm ?? 100, 40, 220));
        deckLed = Boolean(pavMod.plinthLed);
      } else {
        deckHeightMm = roundMm(clamp(fu.spec.baseDeck!.heightMm, 30, 240));
        deckLed = Boolean(fu.spec.baseDeck!.ledEdge);
      }
      normalized.platform = { heightMm: deckHeightMm, toeKickLed: deckLed };
    } else if (normalized.platform.heightMm > 0) {
      notes.push(
        `Normalized platform.heightMm from ${normalized.platform.heightMm} mm to 0 mm: no Sculta canopy/shell or floor plinth exists to own a raised deck.`,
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

    if (item.kind === 'cad-module') {
      return item;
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

  // Pass 2A: If a cad-module slab plinth or floor-unit owns the raised deck, establish deckRectMm first
  if (deckOwnerKind === 'cad-module' && deckOwnerIdx >= 0) {
    const owner = intermediateSculta[deckOwnerIdx] as BoothCadModuleItem;
    const rot = Math.round(((owner.rotationDeg % 360) + 360) % 360);
    const slab = owner.primitive as Extract<UniversalCadPrimitive, { kind: 'extruded-slab' }>;
    const dw = clamp(slab.widthMm, 400, W);
    const dd = clamp(slab.depthMm, 400, D);
    const cx = roundMm(clamp(owner.xMm, dw / 2, Math.max(dw / 2, W - dw / 2)));
    const cy = roundMm(clamp(owner.yMm, dd / 2, Math.max(dd / 2, D - dd / 2)));
    const [hx, hy] = rotatedHalfExtentsMm(dw, dd, rot);
    deckRectMm = {
      x0: cx - hx,
      y0: cy - hy,
      x1: cx + hx,
      y1: cy + hy,
      heightMm: deckHeightMm,
      ownerKind: 'cad-module',
      ownerIndex: deckOwnerIdx,
    };
    intermediateSculta[deckOwnerIdx] = {
      ...owner,
      xMm: cx,
      yMm: cy,
      zBottomMm: 0,
      rotationDeg: rot,
    };
  } else if (deckOwnerKind === 'floor-unit' && deckOwnerIdx >= 0) {
    const owner = intermediateSculta[deckOwnerIdx] as BoothFloorUnitItem;
    const rot = Math.round(((owner.rotationDeg % 360) + 360) % 360);
    const pavMod = owner.spec.modules.find((m) => m.kind === 'sculpted-pavilion');
    const dw =
      (pavMod && pavMod.kind === 'sculpted-pavilion' ? pavMod.widthMm : undefined) ??
      owner.spec.baseDeck?.widthMm ??
      owner.spec.widthMm ??
      1800;
    const dd =
      (pavMod && pavMod.kind === 'sculpted-pavilion' ? pavMod.depthMm : undefined) ??
      owner.spec.baseDeck?.depthMm ??
      owner.spec.depthMm ??
      1200;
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

  // Pass 2B: Place all other floor-units and cad-modules cleanly
  normalized.sculta = intermediateSculta.map((item, idx) => {
    if (item.kind === 'cad-module') {
      if (deckOwnerKind === 'cad-module' && idx === deckOwnerIdx) return item;
      const rot = Math.round(((item.rotationDeg % 360) + 360) % 360);
      // Suspended / elevated architectural assemblies (hanging rings, cantilevered roofs, upper beams)
      // keep their exact 3D placement coordinates inside booth bounds (never pushed sideways by floor boxes).
      const isElevated = item.zBottomMm > 10;
      const isThinCarpet =
        item.primitive.kind === 'extruded-slab' && item.zBottomMm <= 5 && item.primitive.thicknessMm <= 38;
      if (isElevated || isThinCarpet) {
        return {
          ...item,
          xMm: roundMm(clamp(item.xMm, 0, W)),
          yMm: roundMm(clamp(item.yMm, 0, D)),
          zBottomMm: roundMm(clamp(item.zBottomMm, 0, Math.max(0, H - 100))),
          rotationDeg: rot,
        };
      }
      // Floor-resting universal cad-modules: clamp clear of storage and elevate if sitting on raised deck
      let fw = 1200;
      let fd = 600;
      const p = item.primitive;
      if (p.kind === 'extruded-slab' || p.kind === 'shelf-rack' || p.kind === 'counter-kiosk') {
        fw = p.widthMm;
        fd = p.depthMm;
      } else if (p.kind === 'partition-panel') {
        fw = p.form === 'cylinder-core' ? (p.radiusMm ?? p.widthMm / 2) * 2 : p.widthMm;
        fd = p.form === 'cylinder-core' ? fw : p.thicknessMm;
      } else if (p.kind === 'linear-array') {
        fw = p.spanMm;
        fd = p.depthMm;
      } else if (p.kind === 'sculpted-monolith') {
        fw = p.outerDiameterMm;
        fd = p.outerDiameterMm;
      } else if (p.kind === 'hanging-ring') {
        fw = p.outerRadiusMm * 2;
        fd = p.outerRadiusMm * 2;
      } else if (p.kind === 'light-feature') {
        fw = p.radiusMm ? p.radiusMm * 2 : p.widthMm;
        fd = p.radiusMm ? p.radiusMm * 2 : p.depthMm;
      } else if (p.kind === 'post-and-beam') {
        // Post-and-beam coordinates are author-relative to (xMm, yMm); only clamp center inside booth
        const elev =
          deckRectMm &&
          item.xMm >= deckRectMm.x0 &&
          item.xMm <= deckRectMm.x1 &&
          item.yMm >= deckRectMm.y0 &&
          item.yMm <= deckRectMm.y1
            ? deckRectMm.heightMm
            : 0;
        return {
          ...item,
          xMm: roundMm(clamp(item.xMm, 100, W - 100)),
          yMm: roundMm(clamp(item.yMm, 100, D - 100)),
          zBottomMm: elev,
          rotationDeg: rot,
        };
      }
      const placed = pushClearOfBoxes(item.xMm, item.yMm, fw, fd, rot, true);
      return {
        ...item,
        xMm: placed.xMm,
        yMm: placed.yMm,
        zBottomMm: placed.elevationMm,
        rotationDeg: rot,
      };
    }
    if (item.kind !== 'floor-unit') return item;
    if (deckOwnerKind === 'floor-unit' && idx === deckOwnerIdx) return item;
    const rot = Math.round(((item.rotationDeg % 360) + 360) % 360);
    const firstMod = item.spec.modules[0] as
      | { widthMm?: number; depthMm?: number; outerRadiusMm?: number; outerDiameterMm?: number; slatDepthMm?: number }
      | undefined;
    const fw =
      item.spec.widthMm ??
      firstMod?.widthMm ??
      firstMod?.outerDiameterMm ??
      (firstMod?.outerRadiusMm ? firstMod.outerRadiusMm * 2 : 1600);
    const fd =
      item.spec.depthMm ??
      firstMod?.depthMm ??
      firstMod?.outerDiameterMm ??
      firstMod?.slatDepthMm ??
      (firstMod?.outerRadiusMm ? firstMod.outerRadiusMm * 2 : 700);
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
      kind: 'cad-module';
      label: string;
      positionM: [number, number, number];
      rotationY: number;
      script: string;
      primitive: UniversalCadPrimitive;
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

    if (item.kind === 'cad-module') {
      const label = item.label ?? `${item.primitive.kind} ${idx + 1}`;
      const script = compileUniversalCadPrimitiveToSculta(item.primitive, label);
      return {
        kind: 'cad-module',
        label,
        positionM: [toM(item.xMm), toM(item.zBottomMm ?? 0), toM(item.yMm)],
        rotationY: (item.rotationDeg * Math.PI) / 180,
        script,
        primitive: item.primitive,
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

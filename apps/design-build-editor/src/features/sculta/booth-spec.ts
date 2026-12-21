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

/**
 * Validates and deterministically normalizes any AI-produced or user-edited JSON
 * into a safe, clash-free `BoothSpec` bounded to physical booth dimensions.
 */
export function parseAndNormalizeBoothSpec(input: unknown): BoothSpec {
  const parsed = BoothSpecSchema.parse(input);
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

  // Map available wall roles & lengths so Sculta attachments always target an existing wall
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
  const pushClearOfStorage = (x: number, y: number, pad = 450): [number, number] => {
    let cx = clamp(roundMm(x), 450, Math.max(450, W - 450));
    let cy = clamp(roundMm(y), 450, Math.max(450, D - 450));
    if (
      storageBox &&
      cx >= storageBox.x0 - pad &&
      cx <= storageBox.x1 + pad &&
      cy >= storageBox.y0 - pad &&
      cy <= storageBox.y1 + pad
    ) {
      // Push south into open booth floor first, or east/west if depth is tight
      if (storageBox.y1 + pad + 350 <= D - 350) {
        cy = storageBox.y1 + pad + 200;
      } else if (storageBox.x1 + pad + 350 <= W - 350) {
        cx = storageBox.x1 + pad + 200;
      } else if (storageBox.x0 - pad - 350 >= 350) {
        cx = storageBox.x0 - pad - 200;
      }
    }
    return [cx, cy];
  };

  normalized.pascal.furniture = parsed.pascal.furniture.map((f) => {
    const meta = FURNITURE_CATALOG_META[f.kind];
    const [cx, cy] = pushClearOfStorage(f.xMm, f.yMm, 380);
    return {
      ...f,
      xMm: cx,
      yMm: cy,
      rotationDeg: Math.round(((f.rotationDeg % 360) + 360) % 360),
      widthMm: roundMm(f.widthMm ?? meta.widthMm),
      depthMm: roundMm(f.depthMm ?? meta.depthMm),
      heightMm: roundMm(f.heightMm ?? meta.heightMm),
    };
  });

  // Normalize Sculta items safely within host wall / booth bounds
  let platformAssignedToStructure = false;
  normalized.sculta = parsed.sculta.map((item) => {
    if (item.kind === 'structure-addon') {
      const targetRole = wallLenByRole.has(item.hostWall) ? item.hostWall : fallbackRole;
      const wallLen = wallLenByRole.get(targetRole) ?? W;
      const maxSpan = Math.max(1800, roundMm(wallLen - 400));
      const maxProj = Math.max(1100, roundMm(Math.min(D - 400, 3800)));
      const p: Record<string, number> = { ...item.params };
      p.W = roundMm(clamp(p.W ?? Math.min(maxSpan, Math.round(wallLen * 0.78)), 1600, maxSpan));
      p.H = roundMm(clamp(p.H ?? H, 2200, H));
      p.D = roundMm(clamp(p.D ?? Math.min(maxProj, Math.round(D * 0.52)), 900, maxProj));
      if (normalized.platform.heightMm > 0 && !platformAssignedToStructure && p.PLATFORM_H === undefined) {
        p.PLATFORM_H = normalized.platform.heightMm;
        p.PLATFORM_LED = normalized.platform.toeKickLed ? 1 : 0;
        platformAssignedToStructure = true;
      } else if ((p.PLATFORM_H ?? 0) > 0) {
        platformAssignedToStructure = true;
      }
      // Validate through structureCad so all parameters are guaranteed deterministic & clamped
      const checked = structureCad({ kind: item.structureKind, params: p });
      return {
        ...item,
        hostWall: targetRole,
        params: checked.params,
      };
    }

    if (item.kind === 'floor-unit') {
      const [cx, cy] = pushClearOfStorage(item.xMm, item.yMm, 450);
      return {
        ...item,
        xMm: cx,
        yMm: cy,
        rotationDeg: Math.round(((item.rotationDeg % 360) + 360) % 360),
      };
    }

    // wall-feature
    const targetRole = wallLenByRole.has(item.hostWall) ? item.hostWall : fallbackRole;
    return {
      ...item,
      hostWall: targetRole,
    };
  });

  return normalized;
}

/**
 * Compiles a normalized `BoothSpec` into a valid Pascal `ExtractionResult`
 * (slab, perimeter walls, optional storage room walls + door, and catalog furniture).
 */
export function compileBoothSpecToPascalExtraction(rawSpec: BoothSpec): {
  spec: BoothSpec;
  extraction: ExtractionResult;
  wallRoleToId: Record<string, string>;
} {
  const spec = parseAndNormalizeBoothSpec(rawSpec);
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
    return {
      id: `booth_furn_${idx + 1}`,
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
      thicknessM: spec.platform.heightMm > 0 ? toM(Math.max(100, spec.platform.heightMm)) : 0.2,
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
      notes: [`booth-spec v1: ${spec.title} (${W}x${D}x${H}mm, ${spec.boothType})`],
    },
  };

  return { spec, extraction, wallRoleToId };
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
  const spec = parseAndNormalizeBoothSpec(rawSpec);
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
        positionM: [toM(item.xMm), 0, toM(item.yMm)],
        rotationY: (item.rotationDeg * Math.PI) / 180,
        script,
        spec: floorSpec,
      };
    }

    // wall-feature
    const hostCtx: HostWallContextMm = hostWallByRole?.[item.hostWall] ?? {
      wallId: `wall_${item.hostWall}`,
      wallLengthMm: Math.round(wallLenByRole[item.hostWall] ?? W),
      wallHeightMm: H,
      wallThicknessMm: 200,
      side: item.side === 'back' ? 'exterior' : 'interior',
      openingsMm: [],
    };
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

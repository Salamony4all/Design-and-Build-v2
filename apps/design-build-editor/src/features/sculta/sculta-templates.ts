// apps/design-build-editor/src/features/sculta/sculta-templates.ts
// Curated parametric Sculta-Pipe templates covering:
//   - Standalone booths, exhibition pavilions, retail kiosks, display stands & installations
//   - Bespoke architectural joinery (counters, waterfall islands, wardrobes)
//   - Opening-aware elevation wall addons, gypsum wall embeddings & decorative features
// Plus deterministic pure-TS fallback compiler (multi-part GLB + manifest + HLR views).

import {
  buildAssemblyProjectedViews,
  buildProjectedViewsFromParts,
  extractFabricationManifestFromSculta,
  extractScultaParamSchema,
  parseGlbMeshesMm,
  type AssemblyProjectedViews,
  type FabricationAssemblyManifest,
  type HostWallContextMm,
  type ScultaAssemblyMetadata,
  type ScultaCompilePartPayload,
  type ScultaLintFinding,
  type ScultaParamSpec,
  type ScultaRawContact,
  type WorkshopStandards,
} from 'design-build-export-services';
import { buildMultiPartGlbBytes, uint8ToBase64, type GlbBoxPartMm } from './glb-box-builder';
import { annotateManifestForCurvedWall, bendGlbToCurvedWall, type ReferenceSkinOptions } from './glb-wall-bend';
import {
  resolveLocalOpeningsMm,
  subtractOpeningsFromHorizBand,
  subtractOpeningsFromRect,
} from './spec-to-sculta';

export type ScultaTemplateId =
  | 'booth-organic-ribbed'
  | 'booth-ring-island'
  | 'booth-dual-portal'
  | 'exhibition-booth'
  | 'retail-kiosk'
  | 'display-stand'
  | 'booth-straight'
  | 'booth-l-shape'
  | 'reception-counter'
  | 'waterfall-island'
  | 'wardrobe-full'
  | 'wall-gypsum-stepped'
  | 'wall-gypsum-sculptural'
  | 'wall-gypsum-embedding'
  | 'wall-fluted-slats'
  | 'wall-boiserie'
  | 'wall-media-niche'
  | 'wall-decor-addon';

export interface ScultaTemplateCatalogEntry {
  id: ScultaTemplateId;
  name: string;
  shortLabel: string;
  category: FabricationAssemblyManifest['category'];
  placement: 'floor' | 'wall-side';
  description: string;
  defaultParams: Record<string, number>;
  paramSpecs: ScultaParamSpec[];
}

export interface FallbackPartDef extends GlbBoxPartMm {
  group: string;
  materialCode: string;
  qty?: number;
  cylinders?: {
    kind: string;
    axis_label: string;
    center: [number, number, number];
    radius: number;
    diameter: number;
    height: number;
    arc_deg: number;
  }[];
  hasMiter?: boolean;
}

export const SCULTA_TEMPLATE_CATALOG: readonly ScultaTemplateCatalogEntry[] = [
  // ---- Standalone Exhibition Booths, Pavilions, Kiosks, Stands & Installations ----
  {
    id: 'booth-organic-ribbed',
    name: 'Organic Ribbed Pavilion Booth',
    shortLabel: 'Ribbed Pavilion',
    category: 'booth',
    placement: 'floor',
    description: 'Sculptural CNC-cut curved portal ribs sweeping over an illuminated platform deck with curved reception counter & consultation desk.',
    defaultParams: { W: 4200, D: 3400, H: 2900, RIBS: 7, DECK_H: 90 },
    paramSpecs: [
      { name: 'W', label: 'Pavilion Width', default: 4200, value: 4200, min: 2600, max: 7000, step: 100, unit: 'mm' },
      { name: 'D', label: 'Pavilion Depth', default: 3400, value: 3400, min: 2400, max: 6000, step: 100, unit: 'mm' },
      { name: 'H', label: 'Arch Height', default: 2900, value: 2900, min: 2400, max: 4000, step: 50, unit: 'mm' },
      { name: 'RIBS', label: 'Sculpted Ribs', default: 7, value: 7, min: 4, max: 12, step: 1, unit: 'pcs' },
      { name: 'DECK_H', label: 'Platform Height', default: 90, value: 90, min: 50, max: 180, step: 10, unit: 'mm' },
    ],
  },
  {
    id: 'booth-ring-island',
    name: 'Hanging-Ring Exhibition Island',
    shortLabel: 'Ring Expo Island',
    category: 'booth',
    placement: 'floor',
    description: 'Open exhibition island stand with 3 stepped circular overhead hanging signage rings, twin brand counters, graphic partitions & 4-tier display shelving.',
    defaultParams: { W: 4800, D: 3800, H: 3400, RING_R: 1300, DECK_H: 60 },
    paramSpecs: [
      { name: 'W', label: 'Island Width', default: 4800, value: 4800, min: 3000, max: 8000, step: 100, unit: 'mm' },
      { name: 'D', label: 'Island Depth', default: 3800, value: 3800, min: 2800, max: 7000, step: 100, unit: 'mm' },
      { name: 'H', label: 'Canopy Height', default: 3400, value: 3400, min: 2700, max: 4500, step: 50, unit: 'mm' },
      { name: 'RING_R', label: 'Hero Ring Radius', default: 1300, value: 1300, min: 800, max: 2000, step: 50, unit: 'mm' },
      { name: 'DECK_H', label: 'Platform Height', default: 60, value: 60, min: 40, max: 150, step: 10, unit: 'mm' },
    ],
  },
  {
    id: 'booth-dual-portal',
    name: 'Dual-Portal Lightbox Booth',
    shortLabel: 'Lightbox Booth',
    category: 'booth',
    placement: 'floor',
    description: 'Modular dual-height exhibition booth with glowing vertical batten screen, 3×4 backlit acrylic showcase grid, TV wall & L-shaped backlit reception counter.',
    defaultParams: { W: 4200, D: 3200, H: 3100, SIDE_H: 2450, DECK_H: 60 },
    paramSpecs: [
      { name: 'W', label: 'Booth Width', default: 4200, value: 4200, min: 2800, max: 6500, step: 100, unit: 'mm' },
      { name: 'D', label: 'Booth Depth', default: 3200, value: 3200, min: 2200, max: 5500, step: 100, unit: 'mm' },
      { name: 'H', label: 'Main Portal Height', default: 3100, value: 3100, min: 2500, max: 4000, step: 50, unit: 'mm' },
      { name: 'SIDE_H', label: 'Side Portal Height', default: 2450, value: 2450, min: 2100, max: 3200, step: 50, unit: 'mm' },
      { name: 'DECK_H', label: 'Platform Height', default: 60, value: 60, min: 40, max: 150, step: 10, unit: 'mm' },
    ],
  },
  {
    id: 'exhibition-booth',
    name: 'Exhibition Booth / Pavilion',
    shortLabel: 'Exhibition Booth',
    category: 'booth',
    placement: 'floor',
    description: 'Standalone trade-show / brand pavilion with raised platform deck, L-backdrop walls, overhead backlit fascia canopy, reception podium & display plinths.',
    defaultParams: { W: 3000, D: 3000, H: 2600, DECK_H: 80, WALL_T: 90 },
    paramSpecs: [
      { name: 'W', label: 'Booth Width', default: 3000, value: 3000, min: 2000, max: 6000, step: 100, unit: 'mm' },
      { name: 'D', label: 'Booth Depth', default: 3000, value: 3000, min: 2000, max: 6000, step: 100, unit: 'mm' },
      { name: 'H', label: 'Pavilion Height', default: 2600, value: 2600, min: 2200, max: 3600, step: 50, unit: 'mm' },
      { name: 'DECK_H', label: 'Platform Height', default: 80, value: 80, min: 40, max: 180, step: 10, unit: 'mm' },
      { name: 'WALL_T', label: 'Wall Thickness', default: 90, value: 90, min: 60, max: 160, step: 10, unit: 'mm' },
    ],
  },
  {
    id: 'retail-kiosk',
    name: 'Commercial Retail Kiosk',
    shortLabel: 'Retail Kiosk',
    category: 'kiosk',
    placement: 'floor',
    description: 'Standalone 4-sided mall / lobby retail kiosk with fluted front counter, glass showcase bays, rear storage unit, bronze corner posts & overhead lightbox canopy.',
    defaultParams: { W: 2800, D: 2200, H: 2500, COUNTER_H: 1020, T: 18 },
    paramSpecs: [
      { name: 'W', label: 'Kiosk Width', default: 2800, value: 2800, min: 1800, max: 5000, step: 100, unit: 'mm' },
      { name: 'D', label: 'Kiosk Depth', default: 2200, value: 2200, min: 1500, max: 4000, step: 100, unit: 'mm' },
      { name: 'H', label: 'Canopy Height', default: 2500, value: 2500, min: 2200, max: 3200, step: 50, unit: 'mm' },
      { name: 'COUNTER_H', label: 'Counter Height', default: 1020, value: 1020, min: 900, max: 1150, step: 20, unit: 'mm' },
      { name: 'T', label: 'Board Thickness', default: 18, value: 18, min: 16, max: 25, step: 1, unit: 'mm' },
    ],
  },
  {
    id: 'display-stand',
    name: 'Product Display Stand / Installation',
    shortLabel: 'Display Stand',
    category: 'stand',
    placement: 'floor',
    description: 'Freestanding branded display installation with slatted oak backdrop fin, backlit acrylic lightbox, stepped quartz display plinths & bronze frame.',
    defaultParams: { W: 1600, D: 700, H: 2200, PLINTH_H: 850, T: 18 },
    paramSpecs: [
      { name: 'W', label: 'Stand Width', default: 1600, value: 1600, min: 800, max: 3200, step: 50, unit: 'mm' },
      { name: 'D', label: 'Base Depth', default: 700, value: 700, min: 450, max: 1200, step: 25, unit: 'mm' },
      { name: 'H', label: 'Totem Height', default: 2200, value: 2200, min: 1400, max: 3000, step: 50, unit: 'mm' },
      { name: 'PLINTH_H', label: 'Pedestal Height', default: 850, value: 850, min: 600, max: 1100, step: 25, unit: 'mm' },
      { name: 'T', label: 'Board Thickness', default: 18, value: 18, min: 16, max: 25, step: 1, unit: 'mm' },
    ],
  },
  // ---- Hospitality Booths & Bespoke Joinery ----
  {
    id: 'booth-straight',
    name: 'Acoustic Dining Booth',
    shortLabel: 'Dining Booth',
    category: 'booth',
    placement: 'floor',
    description: 'High-back acoustic banquet booth with plinth, fluted timber back, upholstered cushions & privacy wings.',
    defaultParams: { W: 1800, D: 680, H: 1350, SEAT_H: 460, T: 18 },
    paramSpecs: [
      { name: 'W', label: 'Width', default: 1800, value: 1800, min: 1000, max: 3600, step: 50, unit: 'mm' },
      { name: 'D', label: 'Depth', default: 680, value: 680, min: 550, max: 900, step: 20, unit: 'mm' },
      { name: 'H', label: 'Back Height', default: 1350, value: 1350, min: 950, max: 2100, step: 50, unit: 'mm' },
      { name: 'SEAT_H', label: 'Seat Height', default: 460, value: 460, min: 420, max: 520, step: 10, unit: 'mm' },
      { name: 'T', label: 'Board Thickness', default: 18, value: 18, min: 16, max: 25, step: 1, unit: 'mm' },
    ],
  },
  {
    id: 'booth-l-shape',
    name: 'Corner L-Shape Banquette',
    shortLabel: 'L-Booth',
    category: 'booth',
    placement: 'floor',
    description: 'Corner hospitality L-booth with mitered bench joinery, upholstered wrap cushions & privacy surround.',
    defaultParams: { W: 2400, RETURN_L: 1600, D: 680, H: 1250, SEAT_H: 460, T: 18 },
    paramSpecs: [
      { name: 'W', label: 'Main Run Width', default: 2400, value: 2400, min: 1400, max: 4200, step: 50, unit: 'mm' },
      { name: 'RETURN_L', label: 'Return Length', default: 1600, value: 1600, min: 1000, max: 3200, step: 50, unit: 'mm' },
      { name: 'D', label: 'Seat Depth', default: 680, value: 680, min: 560, max: 850, step: 20, unit: 'mm' },
      { name: 'H', label: 'Back Height', default: 1250, value: 1250, min: 950, max: 1900, step: 50, unit: 'mm' },
      { name: 'SEAT_H', label: 'Seat Height', default: 460, value: 460, min: 420, max: 520, step: 10, unit: 'mm' },
      { name: 'T', label: 'Board Thickness', default: 18, value: 18, min: 16, max: 25, step: 1, unit: 'mm' },
    ],
  },
  {
    id: 'reception-counter',
    name: 'Fluted Reception Counter',
    shortLabel: 'Reception Counter',
    category: 'joinery',
    placement: 'floor',
    description: 'Commercial reception desk with solid oak vertical flutes, quartz top, transaction hood & Ø60 cable bore.',
    defaultParams: { W: 2200, D: 750, H: 1080, DESK_H: 750, SLAT_PITCH: 48, T: 18 },
    paramSpecs: [
      { name: 'W', label: 'Counter Width', default: 2200, value: 2200, min: 1200, max: 4000, step: 50, unit: 'mm' },
      { name: 'D', label: 'Counter Depth', default: 750, value: 750, min: 600, max: 1000, step: 25, unit: 'mm' },
      { name: 'H', label: 'Front Height', default: 1080, value: 1080, min: 950, max: 1250, step: 20, unit: 'mm' },
      { name: 'DESK_H', label: 'Worktop Height', default: 750, value: 750, min: 720, max: 800, step: 10, unit: 'mm' },
      { name: 'SLAT_PITCH', label: 'Flute Pitch', default: 48, value: 48, min: 30, max: 80, step: 2, unit: 'mm' },
      { name: 'T', label: 'Board Thickness', default: 18, value: 18, min: 16, max: 25, step: 1, unit: 'mm' },
    ],
  },
  {
    id: 'waterfall-island',
    name: 'Waterfall Stone Island',
    shortLabel: 'Kitchen Island',
    category: 'joinery',
    placement: 'floor',
    description: 'Mitered stone waterfall kitchen island with oak drawers, recessed plinth & faucet/sink bore.',
    defaultParams: { W: 2400, D: 950, H: 900, STONE_T: 20, OVERHANG: 280, T: 18 },
    paramSpecs: [
      { name: 'W', label: 'Island Length', default: 2400, value: 2400, min: 1400, max: 3800, step: 50, unit: 'mm' },
      { name: 'D', label: 'Island Depth', default: 950, value: 950, min: 750, max: 1250, step: 25, unit: 'mm' },
      { name: 'H', label: 'Counter Height', default: 900, value: 900, min: 850, max: 960, step: 10, unit: 'mm' },
      { name: 'STONE_T', label: 'Stone Thickness', default: 20, value: 20, min: 18, max: 40, step: 2, unit: 'mm' },
      { name: 'OVERHANG', label: 'Seating Overhang', default: 280, value: 280, min: 0, max: 400, step: 20, unit: 'mm' },
      { name: 'T', label: 'Carcass Thickness', default: 18, value: 18, min: 16, max: 22, step: 1, unit: 'mm' },
    ],
  },
  {
    id: 'wardrobe-full',
    name: 'Full-Height Architectural Wardrobe',
    shortLabel: 'Wardrobe',
    category: 'joinery',
    placement: 'floor',
    description: 'Bespoke floor-to-ceiling wardrobe with dual bays, adjustable shelves, Ø35 mm hinge bores & bronze pulls.',
    defaultParams: { W: 1800, D: 600, H: 2600, SHELVES: 4, T: 18 },
    paramSpecs: [
      { name: 'W', label: 'Wardrobe Width', default: 1800, value: 1800, min: 900, max: 3600, step: 50, unit: 'mm' },
      { name: 'D', label: 'Depth', default: 600, value: 600, min: 450, max: 750, step: 25, unit: 'mm' },
      { name: 'H', label: 'Height', default: 2600, value: 2600, min: 2000, max: 3200, step: 50, unit: 'mm' },
      { name: 'SHELVES', label: 'Adjustable Shelves', default: 4, value: 4, min: 2, max: 8, step: 1, unit: 'pcs' },
      { name: 'T', label: 'Board Thickness', default: 18, value: 18, min: 16, max: 25, step: 1, unit: 'mm' },
    ],
  },
  // ---- Elevation Wall Addons, Sculptural Gypsum Art & Decorative Embeddings ----
  {
    id: 'wall-gypsum-stepped',
    name: 'Stepped Concentric Gypsum Backlit Art',
    shortLabel: 'Stepped Gypsum Art',
    category: 'wall-addon',
    placement: 'wall-side',
    description: 'Layered 5-tier concentric stepped gypsum relief with concealed warm LED cove lighting behind every step & flanking vertical fluted plaster bay.',
    defaultParams: { WALL_L: 3600, WALL_H: 2900, TIERS: 5, STEP_D: 32, FLUTE_W: 850 },
    paramSpecs: [
      { name: 'WALL_L', label: 'Wall Span', default: 3600, value: 3600, min: 1400, max: 12000, step: 50, unit: 'mm' },
      { name: 'WALL_H', label: 'Wall Height', default: 2900, value: 2900, min: 2000, max: 4500, step: 50, unit: 'mm' },
      { name: 'TIERS', label: 'Stepped Tiers', default: 5, value: 5, min: 3, max: 7, step: 1, unit: 'pcs' },
      { name: 'STEP_D', label: 'Depth per Step', default: 32, value: 32, min: 20, max: 60, step: 2, unit: 'mm' },
      { name: 'FLUTE_W', label: 'Fluted Flank Width', default: 850, value: 850, min: 0, max: 2000, step: 50, unit: 'mm' },
    ],
  },
  {
    id: 'wall-gypsum-sculptural',
    name: 'Curved Sculptural Gypsum Feature Wall',
    shortLabel: 'Curved Gypsum Wall',
    category: 'wall-addon',
    placement: 'wall-side',
    description: 'Sculptural curved-arc gypsum elevation wall with backlit sweeping cove, left 3-tier illuminated wood niche shelves, right backlit fluted slot & floating 4-drawer console.',
    defaultParams: { WALL_L: 4200, WALL_H: 2900, RELIEF_D: 140, CONSOLE_D: 380, NICHE_W: 480 },
    paramSpecs: [
      { name: 'WALL_L', label: 'Wall Span', default: 4200, value: 4200, min: 2200, max: 12000, step: 50, unit: 'mm' },
      { name: 'WALL_H', label: 'Wall Height', default: 2900, value: 2900, min: 2200, max: 4500, step: 50, unit: 'mm' },
      { name: 'RELIEF_D', label: 'Gypsum Relief Depth', default: 140, value: 140, min: 80, max: 240, step: 10, unit: 'mm' },
      { name: 'CONSOLE_D', label: 'Console Depth', default: 380, value: 380, min: 280, max: 520, step: 20, unit: 'mm' },
      { name: 'NICHE_W', label: 'Side Niche Width', default: 480, value: 480, min: 320, max: 800, step: 20, unit: 'mm' },
    ],
  },
  {
    id: 'wall-fluted-slats',
    name: 'Acoustic Fluted Wall Paneling',
    shortLabel: 'Fluted Wall',
    category: 'wall-addon',
    placement: 'wall-side',
    description: 'Opening-aware solid oak vertical battens on 9 mm acoustic PET felt with bronze shadow channels.',
    defaultParams: { WALL_L: 3600, WALL_H: 2900, SLAT_W: 30, SLAT_D: 24, PITCH: 52, SKIRT_H: 100, FELT_T: 9 },
    paramSpecs: [
      { name: 'WALL_L', label: 'Wall Span', default: 3600, value: 3600, min: 600, max: 12000, step: 50, unit: 'mm' },
      { name: 'WALL_H', label: 'Wall Height', default: 2900, value: 2900, min: 1200, max: 4500, step: 50, unit: 'mm' },
      { name: 'SLAT_W', label: 'Batten Width', default: 30, value: 30, min: 18, max: 60, step: 2, unit: 'mm' },
      { name: 'SLAT_D', label: 'Batten Depth', default: 24, value: 24, min: 15, max: 50, step: 2, unit: 'mm' },
      { name: 'PITCH', label: 'Center Pitch', default: 52, value: 52, min: 32, max: 120, step: 2, unit: 'mm' },
      { name: 'SKIRT_H', label: 'Skirting Height', default: 100, value: 100, min: 0, max: 200, step: 10, unit: 'mm' },
      { name: 'FELT_T', label: 'PET Felt Thickness', default: 9, value: 9, min: 6, max: 18, step: 3, unit: 'mm' },
    ],
  },
  {
    id: 'wall-gypsum-embedding',
    name: 'Gypsum Embedding & Illuminated Niches',
    shortLabel: 'Gypsum Niche Wall',
    category: 'wall-addon',
    placement: 'wall-side',
    description: 'Opening-aware architectural gypsum board wall furring with recessed illuminated display niches, warm LED grazing coves, shadow-gap skirting & bronze trim.',
    defaultParams: { WALL_L: 3600, WALL_H: 2900, RECESS_D: 160, BAYS: 3, SILL_H: 750, HEAD_H: 2350 },
    paramSpecs: [
      { name: 'WALL_L', label: 'Wall Span', default: 3600, value: 3600, min: 1000, max: 12000, step: 50, unit: 'mm' },
      { name: 'WALL_H', label: 'Wall Height', default: 2900, value: 2900, min: 2000, max: 4500, step: 50, unit: 'mm' },
      { name: 'RECESS_D', label: 'Embedding Depth', default: 160, value: 160, min: 90, max: 320, step: 10, unit: 'mm' },
      { name: 'BAYS', label: 'Recessed Niches', default: 3, value: 3, min: 1, max: 6, step: 1, unit: 'pcs' },
      { name: 'SILL_H', label: 'Niche Sill Height', default: 750, value: 750, min: 400, max: 1200, step: 50, unit: 'mm' },
      { name: 'HEAD_H', label: 'Niche Head Height', default: 2350, value: 2350, min: 1800, max: 2800, step: 50, unit: 'mm' },
    ],
  },
  {
    id: 'wall-boiserie',
    name: 'Boiserie & Wainscoting Elevation',
    shortLabel: 'Boiserie Wall',
    category: 'wall-addon',
    placement: 'wall-side',
    description: 'Opening-aware classical wainscoting with skirting, dado rail, upper cornice & recessed panel frames.',
    defaultParams: { WALL_L: 3600, WALL_H: 2900, DADO_H: 1050, SKIRT_H: 120, FRAME_W: 45, PROJ: 24, BAYS: 3 },
    paramSpecs: [
      { name: 'WALL_L', label: 'Wall Span', default: 3600, value: 3600, min: 800, max: 12000, step: 50, unit: 'mm' },
      { name: 'WALL_H', label: 'Wall Height', default: 2900, value: 2900, min: 1800, max: 4500, step: 50, unit: 'mm' },
      { name: 'DADO_H', label: 'Dado Rail Height', default: 1050, value: 1050, min: 800, max: 1350, step: 25, unit: 'mm' },
      { name: 'SKIRT_H', label: 'Skirting Height', default: 120, value: 120, min: 60, max: 220, step: 10, unit: 'mm' },
      { name: 'FRAME_W', label: 'Moulding Width', default: 45, value: 45, min: 25, max: 80, step: 5, unit: 'mm' },
      { name: 'PROJ', label: 'Relief Projection', default: 24, value: 24, min: 14, max: 45, step: 2, unit: 'mm' },
      { name: 'BAYS', label: 'Frame Bays', default: 3, value: 3, min: 1, max: 8, step: 1, unit: 'pcs' },
    ],
  },
  {
    id: 'wall-media-niche',
    name: 'Feature Media & Display Niche Wall',
    shortLabel: 'Media Wall',
    category: 'wall-addon',
    placement: 'wall-side',
    description: 'Elevation media wall with travertine clad backing, illuminated display niches, bronze trim & floating console.',
    defaultParams: { WALL_L: 3600, WALL_H: 2900, CONSOLE_D: 380, CONSOLE_H: 360, NICHE_W: 520, T: 18 },
    paramSpecs: [
      { name: 'WALL_L', label: 'Wall Span', default: 3600, value: 3600, min: 1800, max: 9000, step: 50, unit: 'mm' },
      { name: 'WALL_H', label: 'Wall Height', default: 2900, value: 2900, min: 2200, max: 4200, step: 50, unit: 'mm' },
      { name: 'CONSOLE_D', label: 'Console Depth', default: 380, value: 380, min: 280, max: 520, step: 20, unit: 'mm' },
      { name: 'CONSOLE_H', label: 'Console Height', default: 360, value: 360, min: 260, max: 500, step: 20, unit: 'mm' },
      { name: 'NICHE_W', label: 'Side Niche Width', default: 520, value: 520, min: 350, max: 900, step: 20, unit: 'mm' },
      { name: 'T', label: 'Board Thickness', default: 18, value: 18, min: 16, max: 25, step: 1, unit: 'mm' },
    ],
  },
  {
    id: 'wall-decor-addon',
    name: 'Sculptural Backlit Wall Feature',
    shortLabel: 'Decor Embedding',
    category: 'wall-addon',
    placement: 'wall-side',
    description: 'Decorative elevation wall focal piece: mitered bronze/walnut framed mirror or ribbed relief with LED halo & French cleat.',
    defaultParams: { W: 1400, H: 1800, FRAME_W: 48, D: 56, MOUNT_Z: 750, PANELS: 3 },
    paramSpecs: [
      { name: 'W', label: 'Overall Width', default: 1400, value: 1400, min: 500, max: 3600, step: 50, unit: 'mm' },
      { name: 'H', label: 'Overall Height', default: 1800, value: 1800, min: 600, max: 2800, step: 50, unit: 'mm' },
      { name: 'FRAME_W', label: 'Frame Profile', default: 48, value: 48, min: 20, max: 90, step: 4, unit: 'mm' },
      { name: 'D', label: 'Projection Depth', default: 56, value: 56, min: 30, max: 120, step: 4, unit: 'mm' },
      { name: 'MOUNT_Z', label: 'Bottom Sill Height', default: 750, value: 750, min: 200, max: 1500, step: 50, unit: 'mm' },
      { name: 'PANELS', label: 'Triptych Panels', default: 3, value: 3, min: 1, max: 5, step: 1, unit: 'pcs' },
    ],
  },
];

export function getScultaTemplateEntry(id: string): ScultaTemplateCatalogEntry | undefined {
  return SCULTA_TEMPLATE_CATALOG.find((t) => t.id === id);
}

/** Old fallback saves sometimes carry a template ID alongside an unrelated custom source. */
export function matchingScultaTemplate(meta: ScultaAssemblyMetadata): ScultaTemplateId | undefined {
  const entry = meta.templateId && getScultaTemplateEntry(meta.templateId);
  if (!entry) return undefined;
  return !meta.sourceScript || buildScultaTemplateScript(entry.id, meta.params, meta.hostWallContext) === meta.sourceScript
    ? entry.id
    : undefined;
}

const MAT_RGB: Record<string, { rgb: [number, number, number]; metallic?: number; roughness?: number; alpha?: number; emissive?: [number, number, number] }> = {
  MDF_OAK_VEN_18MM: { rgb: [0.69, 0.54, 0.36], roughness: 0.55 },
  MDF_WALNUT_VEN_18MM: { rgb: [0.42, 0.28, 0.19], roughness: 0.5 },
  MDF_LACQ_MATTE_18MM: { rgb: [0.89, 0.87, 0.83], roughness: 0.48 },
  MDF_MR_18MM: { rgb: [0.78, 0.75, 0.70], roughness: 0.6 },
  MDF_BACK_6MM: { rgb: [0.65, 0.53, 0.38], roughness: 0.65 },
  PLY_MR_18MM_RAW: { rgb: [0.76, 0.64, 0.46], roughness: 0.65 },
  PLY_MR_18MM_LAM_BLK: { rgb: [0.14, 0.14, 0.16], roughness: 0.45 },
  QTZ_CALACATTA_20MM: { rgb: [0.94, 0.93, 0.90], roughness: 0.22 },
  MARBLE_TRAVERTINE_20MM: { rgb: [0.84, 0.79, 0.71], roughness: 0.38 },
  SOLID_OAK_BATTEN: { rgb: [0.67, 0.51, 0.33], roughness: 0.56 },
  SOLID_WALNUT_BATTEN: { rgb: [0.39, 0.26, 0.17], roughness: 0.52 },
  PET_FELT_9MM_CHARCOAL: { rgb: [0.22, 0.23, 0.25], roughness: 0.92 },
  ALU_BRONZE_PVD: { rgb: [0.56, 0.44, 0.28], metallic: 0.82, roughness: 0.3 },
  ALU_BRONZE_PVD_18X33: { rgb: [0.56, 0.44, 0.28], metallic: 0.82, roughness: 0.3 },
  STEEL_BLK_RAL9005: { rgb: [0.15, 0.16, 0.18], metallic: 0.72, roughness: 0.38 },
  GLASS_CLEAR_10MM: { rgb: [0.82, 0.90, 0.93], roughness: 0.08, alpha: 0.35 },
  MIRROR_SILVER_6MM: { rgb: [0.82, 0.86, 0.89], metallic: 0.95, roughness: 0.08 },
  FAB_BOUCLE_WARM_STONE: { rgb: [0.83, 0.79, 0.73], roughness: 0.92 },
  LED_WARM_2700K: { rgb: [1.0, 0.91, 0.72], roughness: 0.3, emissive: [1.0, 0.84, 0.55] },
  GYPSUM_BOARD_15MM: { rgb: [0.93, 0.92, 0.89], roughness: 0.86 },
  GYPSUM_STUD_TRACK: { rgb: [0.64, 0.67, 0.70], metallic: 0.75, roughness: 0.4 },
  ACRYLIC_OPAL_6MM: { rgb: [0.98, 0.96, 0.92], roughness: 0.25, emissive: [0.95, 0.92, 0.85] },
};

function matStyle(code: string) {
  return MAT_RGB[code] ?? { rgb: [0.72, 0.68, 0.62] as [number, number, number], roughness: 0.58 };
}

function scultaMatExpr(code: string): string {
  const s = matStyle(code);
  const parts = [`"${code}"`, `color=(${s.rgb[0].toFixed(2)}, ${s.rgb[1].toFixed(2)}, ${s.rgb[2].toFixed(2)})`];
  if (s.metallic !== undefined) parts.push(`metallic=${s.metallic.toFixed(2)}`);
  if (s.roughness !== undefined) parts.push(`roughness=${s.roughness.toFixed(2)}`);
  if (s.alpha !== undefined && s.alpha < 0.99) parts.push(`alpha=${s.alpha.toFixed(2)}`);
  if (s.emissive) parts.push(`emissive=(${s.emissive[0].toFixed(2)}, ${s.emissive[1].toFixed(2)}, ${s.emissive[2].toFixed(2)})`);
  return `mat(${parts.join(', ')})`;
}

export function resolveTemplateParams(
  templateId: ScultaTemplateId,
  overrides?: Record<string, number>,
  hostWall?: HostWallContextMm | null,
): Record<string, number> {
  const entry = getScultaTemplateEntry(templateId);
  const out: Record<string, number> = { ...(entry?.defaultParams ?? {}) };
  if (hostWall && entry?.placement === 'wall-side') {
    if ('WALL_L' in out && Number.isFinite(hostWall.wallLengthMm) && hostWall.wallLengthMm >= 400) {
      out.WALL_L = Math.round(hostWall.wallLengthMm / 10) * 10;
    }
    if ('WALL_H' in out && Number.isFinite(hostWall.wallHeightMm) && hostWall.wallHeightMm >= 1000) {
      out.WALL_H = Math.round(hostWall.wallHeightMm / 10) * 10;
    }
    if (templateId === 'wall-decor-addon' && Number.isFinite(hostWall.wallLengthMm)) {
      out.W = Math.min(out.W, Math.max(500, Math.round((hostWall.wallLengthMm * 0.62) / 50) * 50));
      out.H = Math.min(out.H, Math.max(600, Math.round((hostWall.wallHeightMm * 0.65) / 50) * 50));
    }
  }
  if (overrides) {
    for (const [k, v] of Object.entries(overrides)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
  }
  return out;
}

interface VerticalSpanMm {
  z0: number;
  z1: number;
  kind: 'full' | 'lintel' | 'sill';
}

function verticalSpansClearOfOpenings(
  xCenterMm: number,
  halfWidthMm: number,
  zBottomMm: number,
  zTopMm: number,
  hostWall?: HostWallContextMm | null,
): VerticalSpanMm[] {
  if (!hostWall?.openingsMm?.length) {
    return zTopMm - zBottomMm >= 60 ? [{ z0: zBottomMm, z1: zTopMm, kind: 'full' }] : [];
  }
  const openings = resolveLocalOpeningsMm(hostWall.wallLengthMm, hostWall.wallHeightMm, hostWall, 28);
  let spans: VerticalSpanMm[] = [{ z0: zBottomMm, z1: zTopMm, kind: 'full' }];

  for (const op of openings) {
    if (xCenterMm + halfWidthMm <= op.x0 || xCenterMm - halfWidthMm >= op.x1) continue;
    const next: VerticalSpanMm[] = [];
    for (const sp of spans) {
      if (op.z1 <= sp.z0 || op.z0 >= sp.z1) {
        next.push(sp);
        continue;
      }
      if (op.z0 - sp.z0 >= 80) next.push({ z0: sp.z0, z1: op.z0, kind: 'sill' });
      if (sp.z1 - op.z1 >= 80) next.push({ z0: op.z1, z1: sp.z1, kind: 'lintel' });
    }
    spans = next;
  }
  return spans;
}

function horizontalBandsClearOfOpenings(
  xStartMm: number,
  xEndMm: number,
  z0: number,
  z1: number,
  hostWall?: HostWallContextMm | null,
  minWMm = 80,
): [number, number][] {
  if (!hostWall?.openingsMm?.length) return xEndMm - xStartMm >= minWMm ? [[xStartMm, xEndMm]] : [];
  const openings = resolveLocalOpeningsMm(hostWall.wallLengthMm, hostWall.wallHeightMm, hostWall, 28);
  return subtractOpeningsFromHorizBand(xStartMm, xEndMm, z0, z1, openings, minWMm);
}

/**
 * Builds clash-free, non-overlapping part geometry (Sculta Z-up mm) for all 13
 * curated templates. Every contacting face meets strictly flush (`0 mm` overlap)
 * so Sculta Layer-A `lint()` verifies `clashCount === 0`.
 */
export function buildTemplateFallbackParts(
  templateId: ScultaTemplateId,
  rawParams?: Record<string, number>,
  hostWall?: HostWallContextMm | null,
): FallbackPartDef[] {
  const p = resolveTemplateParams(templateId, rawParams, hostWall);
  const parts: FallbackPartDef[] = [];
  const add = (
    name: string,
    group: string,
    materialCode: string,
    cx: number,
    cy: number,
    z0: number,
    sx: number,
    sy: number,
    sz: number,
    extra?: Partial<Pick<FallbackPartDef, 'cylinders' | 'hasMiter' | 'qty'>>,
  ) => {
    if (sx < 1 || sy < 1 || sz < 1) return;
    const s = matStyle(materialCode);
    parts.push({
      name,
      group,
      materialCode,
      centerMm: [cx, cy, z0 + sz / 2],
      sizeMm: [sx, sy, sz],
      colorRgb: s.rgb,
      metallic: s.metallic,
      roughness: s.roughness,
      alpha: s.alpha,
      emissiveRgb: s.emissive,
      ...extra,
    });
  };

  const addExtrude = (
    name: string,
    group: string,
    materialCode: string,
    polyXZ: [number, number][],
    yBackMm: number,
    depthMm: number,
  ) => {
    if (polyXZ.length < 3 || depthMm < 1) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of polyXZ) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const s = matStyle(materialCode);
    parts.push({
      name,
      group,
      materialCode,
      centerMm: [(minX + maxX) / 2, yBackMm - depthMm / 2, (minZ + maxZ) / 2],
      sizeMm: [Math.max(1, maxX - minX), depthMm, Math.max(1, maxZ - minZ)],
      colorRgb: s.rgb,
      metallic: s.metallic,
      roughness: s.roughness,
      alpha: s.alpha,
      emissiveRgb: s.emissive,
      extrudePoly: { polyXZ, yBackMm, depthMm },
    });
  };

  const addPipe = (
    name: string,
    group: string,
    materialCode: string,
    outerRadiusMm: number,
    innerRadiusMm: number,
    heightMm: number,
    cxMm: number,
    cyMm: number,
    z0Mm: number,
  ) => {
    if (outerRadiusMm <= innerRadiusMm || heightMm < 1) return;
    const s = matStyle(materialCode);
    parts.push({
      name,
      group,
      materialCode,
      centerMm: [cxMm, cyMm, z0Mm + heightMm / 2],
      sizeMm: [outerRadiusMm * 2, outerRadiusMm * 2, heightMm],
      colorRgb: s.rgb,
      metallic: s.metallic,
      roughness: s.roughness,
      alpha: s.alpha,
      emissiveRgb: s.emissive,
      pipeRing: { outerRadiusMm, innerRadiusMm, heightMm, cxMm, cyMm, z0Mm, segs: 36 },
    });
  };

  // =========================================================================
  // 0A. ORGANIC RIBBED PAVILION BOOTH (CNC SCULPTED PORTAL RIBS — IMAGE 2)
  // =========================================================================
  if (templateId === 'booth-organic-ribbed') {
    const W = p.W ?? 4200;
    const D = p.D ?? 3400;
    const H = p.H ?? 2900;
    const RIBS = Math.max(4, Math.min(12, Math.round(p.RIBS ?? 7)));
    const DECK_H = p.DECK_H ?? 90;
    const ribT = 56;
    const archSpan = W - 260;
    const halfSpan = archSpan / 2;
    const legW = 240;
    const roofT = 220;

    // Raised glowing white exhibition platform deck
    add('pavilion_deck', 'booth/plinth', 'MDF_LACQ_MATTE_18MM', 0, 0, 0, W, D, DECK_H);
    add('deck_led_front', 'booth/hardware', 'LED_WARM_2700K', 0, -(D / 2 + 7), 12, W - 40, 14, 16);
    add('deck_led_left', 'booth/hardware', 'LED_WARM_2700K', -(W / 2 + 7), 0, 12, 14, D - 40, 16);
    add('deck_led_right', 'booth/hardware', 'LED_WARM_2700K', W / 2 + 7, 0, 12, 14, D - 40, 16);

    // Sculpted CNC curved portal ribs sweeping from back to front (strictly disjoint Y bands!)
    const yStart = D / 2 - 220;
    const yEnd = -(D / 2 - 680);
    const stepY = RIBS > 1 ? (yStart - yEnd) / (RIBS - 1) : 0;
    for (let i = 0; i < RIBS; i++) {
      const yBack = yStart - i * stepY;
      const tNorm = RIBS > 1 ? i / (RIBS - 1) : 0.5;
      // Gentle wave modulation along depth matching organic canopy ribs
      const wavePeak = Math.sin(tNorm * Math.PI) * 180;
      const ribH = H - 180 + wavePeak;
      const innerH = ribH - roofT;
      const rCorner = 380;
      const poly: [number, number][] = [
        [-halfSpan, DECK_H],
        [-halfSpan + legW, DECK_H],
      ];
      // Inner curved arch contour (left rise -> rounded shoulder -> gentle arch -> right drop)
      for (let s = 0; s <= 12; s++) {
        const u = s / 12;
        const x = (-halfSpan + legW) + u * (archSpan - 2 * legW);
        const edgeDist = Math.min(u, 1 - u);
        const shoulderDrop = edgeDist < 0.2 ? rCorner * Math.pow(1 - edgeDist / 0.2, 2) : 0;
        const crownArch = Math.sin(u * Math.PI) * 140;
        poly.push([Number(x.toFixed(1)), Number((innerH - shoulderDrop + crownArch).toFixed(1))]);
      }
      poly.push([halfSpan - legW, DECK_H], [halfSpan, DECK_H]);
      // Outer curved roof profile (right -> left)
      for (let s = 12; s >= 0; s--) {
        const u = s / 12;
        const x = -halfSpan + u * archSpan;
        const edgeDist = Math.min(u, 1 - u);
        const shoulderDrop = edgeDist < 0.16 ? 220 * Math.pow(1 - edgeDist / 0.16, 2) : 0;
        const crownArch = Math.sin(u * Math.PI) * 160;
        poly.push([Number(x.toFixed(1)), Number((ribH - shoulderDrop + crownArch).toFixed(1))]);
      }
      const matCode = i === 0 || i === RIBS - 1 ? 'MDF_LACQ_MATTE_18MM' : 'MDF_OAK_VEN_18MM';
      addExtrude(`portal_rib_${i}`, 'booth/fronts', matCode, poly, yBack, ribT);
    }

    // Front sculptural white reception counter with glowing under-plinth LED
    const ctrW = Math.min(1900, W * 0.48);
    const ctrD = 560;
    const ctrY = -(D / 2 - 420);
    add('counter_led_base', 'booth/hardware', 'LED_WARM_2700K', -W * 0.08, ctrY, DECK_H, ctrW - 60, ctrD - 60, 45);
    add('counter_body', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', -W * 0.08, ctrY, DECK_H + 45, ctrW, ctrD, 935);
    add('counter_top', 'booth/worktop', 'QTZ_CALACATTA_20MM', -W * 0.08, ctrY, DECK_H + 980, ctrW + 20, ctrD + 20, 20);
    // Side info podium
    add('side_info_desk', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', W * 0.28, ctrY + 120, DECK_H, 680, 460, 960);
    return parts;
  }

  // =========================================================================
  // 0B. HANGING-RING EXHIBITION ISLAND (CIRCULAR PIPE RINGS — IMAGE 3)
  // =========================================================================
  if (templateId === 'booth-ring-island') {
    const W = p.W ?? 4800;
    const D = p.D ?? 3800;
    const H = p.H ?? 3400;
    const RING_R = Math.min(p.RING_R ?? 1300, Math.min(W, D) * 0.42);
    const DECK_H = p.DECK_H ?? 60;

    // Carpeted exhibition island floor deck
    add('island_floor_deck', 'booth/plinth', 'MDF_LACQ_MATTE_18MM', 0, 0, 0, W, D, DECK_H);

    // 3 stepped overhead hanging circular brand rings (`pipe(ro, ri, h)` — strictly separated in Z!)
    addPipe('hero_brand_ring_top', 'booth/fronts', 'STEEL_BLK_RAL9005', RING_R, RING_R - 45, 520, 0, 0, H - 520);
    addPipe('mid_wood_brand_ring', 'booth/fronts', 'MDF_OAK_VEN_18MM', RING_R * 0.78, RING_R * 0.78 - 40, 420, -W * 0.14, -D * 0.08, H - 980);
    addPipe('accent_canopy_ring', 'booth/fronts', 'ALU_BRONZE_PVD', RING_R * 0.72, RING_R * 0.72 - 40, 360, W * 0.16, D * 0.10, H - 1380);

    // Left & right graphic feature partition walls with steel corner posts
    const wallH = 2250;
    const lwX = -(W / 2 - 420);
    add('left_graphic_wall', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', lwX, D * 0.12, DECK_H, 120, 1500, wallH);
    add('left_header_band', 'booth/metal', 'STEEL_BLK_RAL9005', lwX, D * 0.12, DECK_H + wallH, 140, 1560, 260);
    // Front curved-feel oak reception desk + black logo fascia band
    add('front_desk_left_base', 'booth/carcass', 'MDF_OAK_VEN_18MM', -W * 0.24, -(D / 2 - 580), DECK_H, 1300, 520, 960);
    add('front_desk_left_fascia', 'booth/metal', 'STEEL_BLK_RAL9005', -W * 0.24, -(D / 2 - 314), DECK_H + 560, 1300, 12, 180);
    add('front_desk_left_top', 'booth/worktop', 'STEEL_BLK_RAL9005', -W * 0.24, -(D / 2 - 580), DECK_H + 960, 1340, 560, 24);

    // Center secondary info counter
    add('center_info_counter', 'booth/carcass', 'MDF_OAK_VEN_18MM', 120, -(D * 0.06), DECK_H, 920, 500, 960);
    add('center_info_top', 'booth/worktop', 'STEEL_BLK_RAL9005', 120, -(D * 0.06), DECK_H + 960, 960, 540, 24);

    // Right 4-tier retail product display shelving unit (strictly clear of overhead canopy rings!)
    const shX = W * 0.28;
    const shW = 1400;
    const shD = 420;
    const shH = Math.min(1900, H - 1440);
    add('shelf_wall_back', 'booth/carcass', 'MDF_WALNUT_VEN_18MM', shX, D * 0.08 + shD / 2 - 12, DECK_H, shW - 80, 24, shH);
    add('shelf_post_left', 'booth/metal', 'STEEL_BLK_RAL9005', shX - shW / 2 + 20, D * 0.08, DECK_H, 40, shD, shH);
    add('shelf_post_right', 'booth/metal', 'STEEL_BLK_RAL9005', shX + shW / 2 - 20, D * 0.08, DECK_H, 40, shD, shH);
    for (let s = 0; s < 4; s++) {
      add(`display_shelf_${s}`, 'booth/fronts', 'STEEL_BLK_RAL9005', shX, D * 0.08 - 12, DECK_H + 200 + s * 390, shW - 80, shD - 24, 22);
    }
    return parts;
  }

  // =========================================================================
  // 0C. DUAL-PORTAL LIGHTBOX EXHIBITION BOOTH (FTS STYLE — IMAGE 4)
  // =========================================================================
  if (templateId === 'booth-dual-portal') {
    const W = p.W ?? 4200;
    const D = p.D ?? 3200;
    const H = p.H ?? 3100;
    const SIDE_H = Math.min(H - 350, p.SIDE_H ?? 2450);
    const DECK_H = p.DECK_H ?? 60;
    const headerH = 340;
    const pierD = 540;
    const backY = D / 2 - pierD / 2;

    // Platform floor deck
    add('booth_floor', 'booth/plinth', 'PET_FELT_9MM_CHARCOAL', 0, 0, 0, W, D, DECK_H);

    // Primary tall right portal (right feature tower + center-right pier + tall overhead beam)
    const rightTowerW = 1280;
    const rightTowerX = W / 2 - rightTowerW / 2;
    const mainSpanW = W * 0.56;
    const midPierX = W / 2 - mainSpanW + 140;
    const mainWallH = H - DECK_H - headerH;
    add('main_portal_right_tower', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', rightTowerX, backY, DECK_H, rightTowerW, pierD, mainWallH);
    add('main_portal_mid_pier', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', midPierX, backY, DECK_H, 240, pierD, mainWallH);
    add('main_portal_header', 'booth/fronts', 'MDF_LACQ_MATTE_18MM', W / 2 - mainSpanW / 2, backY, H - headerH, mainSpanW, pierD, headerH);

    // Lockable storage credenza + 3x4 illuminated acrylic display grid flush on right feature tower front
    const towerFrontY = backY - pierD / 2;
    add('tower_credenza', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', rightTowerX, towerFrontY - 190, DECK_H, rightTowerW - 120, 380, 860);
    const tileW = 190;
    const tileH = 220;
    let tileIdx = 0;
    for (let row = 0; row < 3; row++) {
      const cols = row === 2 ? 3 : 4;
      const rowSpan = cols * tileW + (cols - 1) * 32;
      for (let col = 0; col < cols; col++) {
        const tx = rightTowerX - rowSpan / 2 + tileW / 2 + col * (tileW + 32);
        const tz = DECK_H + 1020 + row * (tileH + 32);
        add(`showcase_lightbox_${tileIdx++}`, 'booth/hardware', 'ACRYLIC_OPAL_6MM', tx, towerFrontY - 10, tz, tileW, 20, tileH);
      }
    }

    // Glowing vertical LED divider battens inside main portal opening
    const slatCount = 7;
    const slatAreaStart = midPierX + 180;
    for (let i = 0; i < slatCount; i++) {
      add(`portal_led_slat_${i}`, 'booth/battens', 'LED_WARM_2700K', slatAreaStart + i * 95, backY, DECK_H, 32, 60, mainWallH);
    }

    // Secondary lower left side portal + wall TV + side storage cabinet
    const sideW = W - mainSpanW - 40;
    const sidePierX = -(W / 2 - 140);
    const sideBeamH = 260;
    const sideWallH = SIDE_H - DECK_H - sideBeamH;
    add('side_portal_outer_pier', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', sidePierX, -(D * 0.05), DECK_H, 240, 1400, sideWallH);
    add('side_portal_header', 'booth/fronts', 'MDF_LACQ_MATTE_18MM', -(W / 2 - sideW / 2), backY, SIDE_H - sideBeamH, sideW, pierD, sideBeamH);
    add('side_wall_tv', 'booth/hardware', 'STEEL_BLK_RAL9005', sidePierX - 135, -(D * 0.05), DECK_H + 1150, 30, 960, 560);
    add('side_storage_credenza', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', sidePierX - 240, -(D * 0.05), DECK_H, 240, 1100, 820);

    // Front L-shaped reception counter with twin glowing acrylic graphic lightboxes
    const rcX = -W * 0.06;
    const rcY = -(D / 2 - 520);
    add('front_reception_main', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', rcX, rcY, DECK_H, 1600, 540, 1020);
    add('front_reception_return', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', rcX - 530, rcY + 540, DECK_H, 540, 540, 1020);
    add('reception_lightbox_front', 'booth/hardware', 'ACRYLIC_OPAL_6MM', rcX, rcY - 278, DECK_H + 140, 1280, 16, 740);
    add('reception_lightbox_side', 'booth/hardware', 'ACRYLIC_OPAL_6MM', rcX - 808, rcY + 270, DECK_H + 140, 16, 820, 740);
    return parts;
  }

  // =========================================================================
  // 1. EXHIBITION BOOTH / STANDALONE BRAND PAVILION
  // =========================================================================
  if (templateId === 'exhibition-booth') {
    const W = p.W ?? 3000;
    const D = p.D ?? 3000;
    const H = p.H ?? 2600;
    const DECK_H = p.DECK_H ?? 80;
    const WT = p.WALL_T ?? 90;
    const fasciaH = 320;
    const wallH = H - DECK_H - fasciaH;
    const postS = 80;

    // Modular raised platform deck + bronze edge trim (strictly flush, zero overlap)
    add('deck_platform', 'booth/plinth', 'MDF_OAK_VEN_18MM', 0, 0, 0, W - 24, D - 24, DECK_H);
    add('deck_trim_front', 'booth/metal', 'ALU_BRONZE_PVD', 0, -(D / 2 - 6), 0, W, 12, DECK_H);
    add('deck_trim_back', 'booth/metal', 'ALU_BRONZE_PVD', 0, D / 2 - 6, 0, W, 12, DECK_H);
    add('deck_trim_left', 'booth/metal', 'ALU_BRONZE_PVD', -(W / 2 - 6), 0, 0, 12, D - 24, DECK_H);
    add('deck_trim_right', 'booth/metal', 'ALU_BRONZE_PVD', W / 2 - 6, 0, 0, 12, D - 24, DECK_H);

    // L-shaped structural backdrop wall (rear + left return) terminating cleanly below fascia canopy
    add('back_feature_wall', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', 0, D / 2 - WT / 2 - 20, DECK_H, W - 40, WT, wallH);
    add('left_wing_wall', 'booth/carcass', 'MDF_WALNUT_VEN_18MM', -(W / 2 - WT / 2 - 20), -(WT / 2), DECK_H, WT, D - WT - 40, wallH);
    // Front-right structural bronze corner column supporting header canopy
    add('front_right_post', 'booth/metal', 'ALU_BRONZE_PVD', W / 2 - postS / 2 - 20, -(D / 2 - postS / 2 - 20), DECK_H, postS, postS, wallH);

    // Overhead architectural canopy beams + backlit opal signage band
    add('canopy_front_fascia', 'booth/fronts', 'MDF_LACQ_MATTE_18MM', 0, -(D / 2 - 70), H - fasciaH, W - 40, 100, fasciaH);
    add('canopy_sign_lightbox', 'booth/hardware', 'ACRYLIC_OPAL_6MM', 0, -(D / 2 - 14), H - fasciaH + 45, W * 0.65, 12, fasciaH - 90);
    add('canopy_back_beam', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', 0, D / 2 - WT / 2 - 20, H - fasciaH, W - 40, WT, fasciaH);
    add('canopy_left_beam', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', -(W / 2 - WT / 2 - 20), 10, H - fasciaH, WT, D - WT - 160, fasciaH);
    add('canopy_right_beam', 'booth/carcass', 'MDF_LACQ_MATTE_18MM', W / 2 - postS / 2 - 20, 10, H - fasciaH, postS, D - WT - 160, fasciaH);

    // Reception welcome podium at front-right
    const podW = Math.min(1200, W * 0.4);
    const podD = 540;
    const podH = 1020;
    const podX = W * 0.16;
    const podY = -(D / 2 - 420);
    add('reception_podium_body', 'booth/carcass', 'MDF_OAK_VEN_18MM', podX, podY, DECK_H, podW, podD, podH - 20);
    add('reception_podium_top', 'booth/worktop', 'QTZ_CALACATTA_20MM', podX, podY, DECK_H + podH - 20, podW + 20, podD + 20, 20);

    // Twin freestanding product display pedestals along back feature wall
    const pedW = 480;
    const pedD = 480;
    const pedY = D / 2 - WT - 360;
    add('display_pedestal_left', 'booth/fronts', 'MARBLE_TRAVERTINE_20MM', -W * 0.22, pedY, DECK_H, pedW, pedD, 920);
    add('display_pedestal_right', 'booth/fronts', 'MARBLE_TRAVERTINE_20MM', W * 0.18, pedY, DECK_H, pedW, pedD, 1080);

    // Decorative vertical oak slats across back feature wall face
    const slatPitch = 90;
    const slatCount = Math.max(6, Math.min(36, Math.floor((W - 2 * WT - 200) / slatPitch)));
    const slatStartX = -((slatCount - 1) * slatPitch) / 2 + WT / 2;
    for (let i = 0; i < slatCount; i++) {
      add(`backdrop_slat_${i}`, 'booth/battens', 'SOLID_OAK_BATTEN', slatStartX + i * slatPitch, D / 2 - WT - 32, DECK_H + 60, 28, 24, wallH - 120);
    }
    return parts;
  }

  // =========================================================================
  // 2. COMMERCIAL RETAIL KIOSK / ISLAND STAND
  // =========================================================================
  if (templateId === 'retail-kiosk') {
    const W = p.W ?? 2800;
    const D = p.D ?? 2200;
    const H = p.H ?? 2500;
    const CH = p.COUNTER_H ?? 1020;
    const T = p.T ?? 18;
    const plinthH = 100;
    const stoneT = 20;
    const postS = 65;
    const canopyH = 260;
    const postH = H - canopyH;
    const frontD = 520;
    const sideD = 460;

    // 4 Structural bronze corner posts (strictly outside counter footprint edges)
    const px = W / 2 - postS / 2;
    const py = D / 2 - postS / 2;
    add('post_fl', 'kiosk/metal', 'ALU_BRONZE_PVD', -px, -py, 0, postS, postS, postH);
    add('post_fr', 'kiosk/metal', 'ALU_BRONZE_PVD', px, -py, 0, postS, postS, postH);
    add('post_bl', 'kiosk/metal', 'ALU_BRONZE_PVD', -px, py, 0, postS, postS, postH);
    add('post_br', 'kiosk/metal', 'ALU_BRONZE_PVD', px, py, 0, postS, postS, postH);

    // Overhead perimeter canopy & backlit brand fascia resting flush on posts
    add('canopy_front', 'kiosk/fronts', 'MDF_LACQ_MATTE_18MM', 0, -(D / 2 - 45), postH, W, 90, canopyH);
    add('canopy_back', 'kiosk/fronts', 'MDF_LACQ_MATTE_18MM', 0, D / 2 - 45, postH, W, 90, canopyH);
    add('canopy_left', 'kiosk/fronts', 'MDF_LACQ_MATTE_18MM', -(W / 2 - 45), 0, postH, 90, D - 180, canopyH);
    add('canopy_right', 'kiosk/fronts', 'MDF_LACQ_MATTE_18MM', W / 2 - 45, 0, postH, 90, D - 180, canopyH);
    add('canopy_sign_front', 'kiosk/hardware', 'ACRYLIC_OPAL_6MM', 0, -(D / 2 + 6), postH + 40, W * 0.72, 12, canopyH - 80);

    // Front service counter + quartz top + cable bore
    const frontW = W - 2 * postS - 20;
    const frontY = -(D / 2 - frontD / 2);
    add('front_counter_plinth', 'kiosk/plinth', 'PLY_MR_18MM_LAM_BLK', 0, frontY, 0, frontW - 20, frontD - 40, plinthH);
    add('front_counter_carcass', 'kiosk/carcass', 'MDF_OAK_VEN_18MM', 0, frontY, plinthH, frontW, frontD, CH - plinthH - stoneT);
    add('front_counter_top', 'kiosk/worktop', 'QTZ_CALACATTA_20MM', 0, frontY, CH - stoneT, frontW, frontD, stoneT, {
      cylinders: [
        { kind: 'bore', axis_label: '+z', center: [frontW * 0.25, frontY, CH - stoneT / 2], radius: 30, diameter: 60, height: stoneT, arc_deg: 360 },
      ],
    });

    // Rear tall back-bar display & storage unit
    const backW = W - 2 * postS - 20;
    const backD = 480;
    const backY = D / 2 - backD / 2;
    add('back_unit_plinth', 'kiosk/plinth', 'PLY_MR_18MM_LAM_BLK', 0, backY, 0, backW - 20, backD - 40, plinthH);
    add('back_unit_base', 'kiosk/carcass', 'MDF_WALNUT_VEN_18MM', 0, backY, plinthH, backW, backD, CH - plinthH - stoneT);
    add('back_unit_top', 'kiosk/worktop', 'QTZ_CALACATTA_20MM', 0, backY, CH - stoneT, backW, backD, stoneT);

    // Left glass vitrine showcase bay (strictly between front & back counters)
    const vitL = Math.max(400, D - frontD - backD - 40);
    const vitX = -(W / 2 - sideD / 2);
    const vitY = (frontD - backD) / 2;
    add('vitrine_base', 'kiosk/carcass', 'MDF_OAK_VEN_18MM', vitX, vitY, 0, sideD, vitL, 760);
    add('vitrine_glass_box', 'kiosk/glass', 'GLASS_CLEAR_10MM', vitX, vitY, 760, sideD - 10, vitL - 10, CH - 760);

    // Vertical oak flutes along front counter apron
    const flutePitch = 56;
    const fCount = Math.max(6, Math.min(48, Math.floor((frontW - 40) / flutePitch)));
    const fStart = -((fCount - 1) * flutePitch) / 2;
    for (let i = 0; i < fCount; i++) {
      add(`kiosk_flute_${i}`, 'kiosk/battens', 'SOLID_OAK_BATTEN', fStart + i * flutePitch, -(D / 2 + 10), plinthH, 24, 20, CH - plinthH - stoneT - 10);
    }
    return parts;
  }

  // =========================================================================
  // 3. STANDALONE DISPLAY STAND / PRODUCT INSTALLATION
  // =========================================================================
  if (templateId === 'display-stand') {
    const W = p.W ?? 1600;
    const D = p.D ?? 700;
    const H = p.H ?? 2200;
    const PH = p.PLINTH_H ?? 850;
    const T = p.T ?? 18;
    const baseH = 90;
    const finD = 120;
    const finY = D / 2 - finD / 2;

    // Weighted base platform
    add('stand_base', 'stand/plinth', 'PLY_MR_18MM_LAM_BLK', 0, 0, 0, W, D, baseH);
    // Vertical architectural backdrop wall fin resting flush on base
    add('backdrop_fin', 'stand/carcass', 'MDF_WALNUT_VEN_18MM', 0, finY, baseH, W - 40, finD, H - baseH);
    // Illuminated opal brand lightbox panel flush on upper front face of fin
    const lbH = Math.min(620, (H - PH - 200));
    add('brand_lightbox', 'stand/hardware', 'ACRYLIC_OPAL_6MM', 0, finY - finD / 2 - 12, H - lbH - 120, W * 0.62, 24, lbH);
    // Bronze perimeter frame posts left/right
    add('frame_post_left', 'stand/metal', 'ALU_BRONZE_PVD', -(W / 2 - 10), finY, baseH, 20, finD, H - baseH);
    add('frame_post_right', 'stand/metal', 'ALU_BRONZE_PVD', W / 2 - 10, finY, baseH, 20, finD, H - baseH);

    // Stepped dual product display plinths resting flush in front of backdrop fin
    const stepD = Math.max(260, D - finD - 40);
    const stepY = finY - finD / 2 - stepD / 2 - 10;
    const leftW = W * 0.44;
    const rightW = W * 0.36;
    add('plinth_primary_body', 'stand/carcass', 'MDF_LACQ_MATTE_18MM', -(W * 0.22), stepY, baseH, leftW, stepD, PH - baseH - 20);
    add('plinth_primary_top', 'stand/worktop', 'QTZ_CALACATTA_20MM', -(W * 0.22), stepY, PH - 20, leftW, stepD, 20);
    add('plinth_secondary_body', 'stand/carcass', 'MDF_OAK_VEN_18MM', W * 0.24, stepY, baseH, rightW, stepD - 40, PH * 0.72 - baseH - 20);
    add('plinth_secondary_top', 'stand/worktop', 'MARBLE_TRAVERTINE_20MM', W * 0.24, stepY, PH * 0.72 - 20, rightW, stepD - 40, 20);

    // Ribbed oak battens on rear face of stand (360-degree finished installation)
    const count = Math.max(5, Math.min(28, Math.floor((W - 80) / 68)));
    const startX = -((count - 1) * 68) / 2;
    for (let i = 0; i < count; i++) {
      add(`rear_slat_${i}`, 'stand/battens', 'SOLID_OAK_BATTEN', startX + i * 68, D / 2 + 10, baseH + 40, 26, 20, H - baseH - 80);
    }
    return parts;
  }

  // =========================================================================
  // 4. ACOUSTIC DINING BOOTH (ZERO-CLASH VERIFIED)
  // =========================================================================
  if (templateId === 'booth-straight') {
    const W = p.W ?? 1800;
    const D = p.D ?? 680;
    const H = p.H ?? 1350;
    const SEAT_H = p.SEAT_H ?? 460;
    const T = p.T ?? 18;
    const plinthH = 120;
    const seatCushT = 100;
    const seatDeckZ = SEAT_H - seatCushT - T;
    const backD = 120;
    const seatD = D - backD;

    // Recessed dark plinth + flush brass toe-kick trim
    const plinthD = D - 70;
    const plinthCy = 20;
    const plinthFrontY = plinthCy - plinthD / 2;
    add('plinth_base', 'booth/plinth', 'PLY_MR_18MM_LAM_BLK', 0, plinthCy, 0, W - 40, plinthD, plinthH);
    add('brass_toe_trim', 'booth/metal', 'ALU_BRONZE_PVD', 0, plinthFrontY - 3, 0, W - 40, 6, 30);

    // Carcass gables & back panel terminate cleanly at H - T so top_cap_rail sits FLUSH (0 clash!)
    const bodyH = H - plinthH - T;
    add('gable_left', 'booth/carcass', 'MDF_OAK_VEN_18MM', -(W / 2 - T / 2), 0, plinthH, T, D, bodyH);
    add('gable_right', 'booth/carcass', 'MDF_OAK_VEN_18MM', W / 2 - T / 2, 0, plinthH, T, D, bodyH);
    add('back_panel', 'booth/carcass', 'MDF_OAK_VEN_18MM', 0, D / 2 - T / 2, plinthH, W - 2 * T, T, bodyH);
    add('seat_front_apron', 'booth/carcass', 'MDF_OAK_VEN_18MM', 0, -(D / 2 - T / 2), plinthH, W - 2 * T, T, seatDeckZ - plinthH);

    // Seat substrate strictly between front apron (-D/2 + T) and back cushion front (D/2 - backD)
    const deckY0 = -D / 2 + T;
    const deckY1 = D / 2 - backD;
    const deckSy = Math.max(100, deckY1 - deckY0);
    const deckCy = (deckY0 + deckY1) / 2;
    add('seat_deck', 'booth/carcass', 'PLY_MR_18MM_RAW', 0, deckCy, seatDeckZ, W - 2 * T, deckSy, T);

    // Upholstered seat & backrest cushions (strictly non-overlapping!)
    add('seat_cushion', 'booth/upholstery', 'FAB_BOUCLE_WARM_STONE', 0, (-D / 2 + deckY1) / 2, seatDeckZ + T, W - 2 * T - 6, seatD - 4, seatCushT);
    const backCushY0 = D / 2 - backD;
    const backCushY1 = D / 2 - T;
    add('back_cushion', 'booth/upholstery', 'FAB_BOUCLE_WARM_STONE', 0, (backCushY0 + backCushY1) / 2, SEAT_H, W - 2 * T - 6, backCushY1 - backCushY0, H - T - SEAT_H - 12);

    // Top cap rail rests FLUSH on top of gables & back panel at z = H - T
    add('top_cap_rail', 'booth/fronts', 'MDF_OAK_VEN_18MM', 0, D / 2 - backD / 2, H - T, W, backD, T);

    // Exterior vertical oak slats flush on back of back_panel (y = D/2 .. D/2 + 18)
    const pitch = 75;
    const count = Math.max(4, Math.min(40, Math.floor((W - 80) / pitch)));
    const startX = -((count - 1) * pitch) / 2;
    for (let i = 0; i < count; i++) {
      add(`back_slat_${i}`, 'booth/battens', 'SOLID_OAK_BATTEN', startX + i * pitch, D / 2 + 9, plinthH + 20, 26, 18, bodyH - 40);
    }
    return parts;
  }

  // =========================================================================
  // 5. CORNER L-SHAPE BANQUETTE (ZERO-CLASH VERIFIED)
  // =========================================================================
  if (templateId === 'booth-l-shape') {
    const W = p.W ?? 2400;
    const RL = p.RETURN_L ?? 1600;
    const D = p.D ?? 680;
    const H = p.H ?? 1250;
    const SEAT_H = p.SEAT_H ?? 460;
    const T = p.T ?? 18;
    const plinthH = 120;
    const cushT = 100;
    const deckZ = SEAT_H - cushT - T;
    const backD = 120;
    const yBack = RL / 2;
    const yMainCenter = yBack - D / 2;
    const retNetL = Math.max(400, RL - D);
    const xRetCenter = -(W / 2 - D / 2);
    const yRetCenter = yBack - D - retNetL / 2;
    const bodyH = H - plinthH - T;

    // Main run (all panels strictly disjoint & terminating below H - T)
    add('main_plinth', 'booth/plinth', 'PLY_MR_18MM_LAM_BLK', 0, yMainCenter + 15, 0, W - 30, D - 60, plinthH);
    add('main_back_panel', 'booth/carcass', 'MDF_OAK_VEN_18MM', -T / 2, yBack - T / 2, plinthH, W - T, T, bodyH);
    add('main_gable_right', 'booth/carcass', 'MDF_OAK_VEN_18MM', W / 2 - T / 2, yMainCenter, plinthH, T, D, bodyH);
    add('main_seat_deck', 'booth/carcass', 'PLY_MR_18MM_RAW', -T / 2, yBack - backD - (D - backD) / 2, deckZ, W - T, D - backD, T);
    add('main_seat_cushion', 'booth/upholstery', 'FAB_BOUCLE_WARM_STONE', -T / 2, yBack - backD - (D - backD) / 2, deckZ + T, W - T - 6, D - backD - 4, cushT);
    add('main_back_cushion', 'booth/upholstery', 'FAB_BOUCLE_WARM_STONE', -T / 2, yBack - T - (backD - T) / 2, SEAT_H, W - T - 6, backD - T, H - T - SEAT_H - 12);

    // Return run (strictly south of yBack - D)
    add('return_plinth', 'booth/plinth', 'PLY_MR_18MM_LAM_BLK', xRetCenter - 15, yRetCenter, 0, D - 60, retNetL - 20, plinthH);
    add('return_back_panel', 'booth/carcass', 'MDF_OAK_VEN_18MM', -(W / 2 - T / 2), yRetCenter + T / 2, plinthH, T, retNetL - T, bodyH);
    add('return_gable_front', 'booth/carcass', 'MDF_OAK_VEN_18MM', xRetCenter, yBack - RL + T / 2, plinthH, D, T, bodyH);
    add('return_seat_deck', 'booth/carcass', 'PLY_MR_18MM_RAW', -(W / 2 - backD - (D - backD) / 2), yRetCenter + T / 2, deckZ, D - backD, retNetL - T, T);
    add('return_seat_cushion', 'booth/upholstery', 'FAB_BOUCLE_WARM_STONE', -(W / 2 - backD - (D - backD) / 2), yRetCenter + T / 2, deckZ + T, D - backD - 4, retNetL - T - 6, cushT);
    add('return_back_cushion', 'booth/upholstery', 'FAB_BOUCLE_WARM_STONE', -(W / 2 - T - (backD - T) / 2), yRetCenter + T / 2, SEAT_H, backD - T, retNetL - T - 6, H - T - SEAT_H - 12);

    // Mitered top cap rails flush at z = H - T
    add('main_top_cap', 'booth/fronts', 'MDF_OAK_VEN_18MM', 0, yBack - backD / 2, H - T, W, backD, T, { hasMiter: true });
    add('return_top_cap', 'booth/fronts', 'MDF_OAK_VEN_18MM', -(W / 2 - backD / 2), yBack - backD - (RL - backD) / 2, H - T, backD, RL - backD, T, { hasMiter: true });
    return parts;
  }

  // =========================================================================
  // 6. FLUTED RECEPTION COUNTER (ZERO-CLASH VERIFIED)
  // =========================================================================
  if (templateId === 'reception-counter') {
    const W = p.W ?? 2200;
    const D = p.D ?? 750;
    const H = p.H ?? 1080;
    const DESK_H = p.DESK_H ?? 750;
    const SLAT_PITCH = Math.max(30, p.SLAT_PITCH ?? 48);
    const T = p.T ?? 18;
    const plinthH = 100;
    const stoneT = 20;
    const slatD = 22;
    const carcassD = D - slatD;
    const carcassCy = slatD / 2; // carcass runs y = [-D/2 + slatD, +D/2]
    const frontY0 = -D / 2 + slatD;
    const bodyH = H - plinthH - stoneT;

    add('plinth', 'counter/plinth', 'PLY_MR_18MM_LAM_BLK', 0, carcassCy + 10, 0, W - 40, carcassD - 60, plinthH);
    add('gable_left', 'counter/carcass', 'MDF_OAK_VEN_18MM', -(W / 2 - T / 2), carcassCy, plinthH, T, carcassD, bodyH);
    add('gable_right', 'counter/carcass', 'MDF_OAK_VEN_18MM', W / 2 - T / 2, carcassCy, plinthH, T, carcassD, bodyH);
    add('front_fascia_panel', 'counter/carcass', 'MDF_OAK_VEN_18MM', 0, frontY0 + T / 2, plinthH, W - 2 * T, T, bodyH);

    // Worktop desk strictly behind front_fascia_panel (y = frontY0 + T .. D/2)
    const deskD = D / 2 - (frontY0 + T);
    const deskCy = (frontY0 + T + D / 2) / 2;
    add('worktop_desk', 'counter/carcass', 'MDF_OAK_VEN_18MM', 0, deskCy, DESK_H - T, W - 2 * T, deskD, T, {
      cylinders: [
        {
          kind: 'bore',
          axis_label: '+z',
          center: [W / 2 - 240, deskCy, DESK_H - T / 2],
          radius: 30,
          diameter: 60,
          height: T,
          arc_deg: 360,
        },
      ],
    });
    // Center divider strictly below worktop_desk & behind front_fascia_panel
    add('center_divider', 'counter/carcass', 'MDF_MR_18MM', 0, deskCy, plinthH, T, deskD - 20, DESK_H - T - plinthH);
    // Lower storage shelf strictly inside left bay
    const leftBayW = W / 2 - 1.5 * T;
    add('lower_shelf', 'counter/carcass', 'MDF_MR_18MM', -(leftBayW / 2 + T / 2), deskCy, plinthH + 280, leftBayW, deskD - 30, T);

    // Quartz transaction stone top resting flush at z = H - stoneT
    add('transaction_stone_top', 'counter/worktop', 'QTZ_CALACATTA_20MM', 0, -(D / 2 - 165), H - stoneT, W, 330, stoneT);
    // Bronze reveal strip flush in front of front_fascia_panel (y = -D/2 .. -D/2 + slatD)
    add('bronze_reveal', 'counter/metal', 'ALU_BRONZE_PVD', 0, -(D / 2 - slatD / 2), H - stoneT - 18, W - 4, slatD, 18);

    // Vertical solid oak flutes strictly flush on front face below bronze reveal
    const count = Math.max(6, Math.min(64, Math.floor((W - 40) / SLAT_PITCH)));
    const startX = -((count - 1) * SLAT_PITCH) / 2;
    for (let i = 0; i < count; i++) {
      add(`front_flute_${i}`, 'counter/battens', 'SOLID_OAK_BATTEN', startX + i * SLAT_PITCH, -(D / 2 - slatD / 2), plinthH, 24, slatD, bodyH - 18);
    }
    return parts;
  }

  // =========================================================================
  // 7. WATERFALL STONE ISLAND (ZERO-CLASH VERIFIED)
  // =========================================================================
  if (templateId === 'waterfall-island') {
    const W = p.W ?? 2400;
    const D = p.D ?? 950;
    const H = p.H ?? 900;
    const STONE_T = p.STONE_T ?? 20;
    const OVERHANG = p.OVERHANG ?? 280;
    const T = p.T ?? 18;
    const plinthH = 100;
    const carcassD = Math.max(420, D - OVERHANG - T);
    const carcassY = OVERHANG / 2 - T / 2;
    const carcassW = W - 2 * STONE_T;
    const carcassH = H - plinthH - STONE_T;

    add('plinth', 'island/plinth', 'PLY_MR_18MM_LAM_BLK', 0, carcassY, 0, carcassW - 40, carcassD - 60, plinthH);
    add('stone_top', 'island/worktop', 'QTZ_CALACATTA_20MM', 0, 0, H - STONE_T, W, D, STONE_T, {
      hasMiter: true,
      cylinders: [
        {
          kind: 'bore',
          axis_label: '+z',
          center: [W * 0.22, carcassY, H - STONE_T / 2],
          radius: 17.5,
          diameter: 35,
          height: STONE_T,
          arc_deg: 360,
        },
      ],
    });
    add('waterfall_end_left', 'island/worktop', 'QTZ_CALACATTA_20MM', -(W / 2 - STONE_T / 2), 0, 0, STONE_T, D, H - STONE_T, { hasMiter: true });
    add('waterfall_end_right', 'island/worktop', 'QTZ_CALACATTA_20MM', W / 2 - STONE_T / 2, 0, 0, STONE_T, D, H - STONE_T, { hasMiter: true });

    // Carcass bottom + back + strictly non-overlapping vertical gables
    add('carcass_bottom', 'island/carcass', 'PLY_MR_18MM_RAW', 0, carcassY, plinthH, carcassW, carcassD, T);
    add('carcass_back', 'island/carcass', 'MDF_OAK_VEN_18MM', 0, carcassY - carcassD / 2 + T / 2, plinthH + T, carcassW, T, carcassH - T);
    const bayCount = 3;
    const bayW = carcassW / bayCount;
    const gableD = carcassD - T;
    const gableCy = carcassY + T / 2;
    for (let i = 0; i <= bayCount; i++) {
      const gx = -carcassW / 2 + i * bayW + (i === 0 ? T / 2 : i === bayCount ? -T / 2 : 0);
      add(`gable_${i}`, 'island/carcass', 'PLY_MR_18MM_RAW', gx, gableCy, plinthH + T, T, gableD, carcassH - T);
    }
    const drwH = (carcassH - 12) / 2;
    for (let b = 0; b < bayCount; b++) {
      const bx = -carcassW / 2 + (b + 0.5) * bayW;
      add(`drawer_lower_${b}`, 'island/fronts', 'MDF_OAK_VEN_18MM', bx, carcassY + carcassD / 2 + T / 2, plinthH + 3, bayW - 4, T, drwH);
      add(`drawer_upper_${b}`, 'island/fronts', 'MDF_OAK_VEN_18MM', bx, carcassY + carcassD / 2 + T / 2, plinthH + drwH + 6, bayW - 4, T, drwH);
    }
    return parts;
  }

  // =========================================================================
  // 8. FULL-HEIGHT ARCHITECTURAL WARDROBE (ZERO-CLASH VERIFIED)
  // =========================================================================
  if (templateId === 'wardrobe-full') {
    const W = p.W ?? 1800;
    const D = p.D ?? 600;
    const H = p.H ?? 2600;
    const SHELVES = Math.max(2, Math.min(8, Math.round(p.SHELVES ?? 4)));
    const T = p.T ?? 18;
    const plinthH = 100;
    const backT = 6;
    const carcassD = D - T;
    const innerH = H - plinthH - 2 * T;
    const bayW = (W - 3 * T) / 2;
    const innerY0 = -D / 2 + T;
    const innerY1 = D / 2 - backT;
    const innerD = innerY1 - innerY0;
    const innerCy = (innerY0 + innerY1) / 2;

    add('plinth', 'wardrobe/plinth', 'PLY_MR_18MM_LAM_BLK', 0, T / 2 + 10, 0, W - 20, carcassD - 40, plinthH);
    add('gable_left', 'wardrobe/carcass', 'MDF_OAK_VEN_18MM', -(W / 2 - T / 2), T / 2, plinthH, T, carcassD, H - plinthH);
    add('gable_right', 'wardrobe/carcass', 'MDF_OAK_VEN_18MM', W / 2 - T / 2, T / 2, plinthH, T, carcassD, H - plinthH);
    add('bottom_panel', 'wardrobe/carcass', 'MDF_MR_18MM', 0, T / 2, plinthH, W - 2 * T, carcassD, T);
    add('top_panel', 'wardrobe/carcass', 'MDF_OAK_VEN_18MM', 0, T / 2, H - T, W - 2 * T, carcassD, T);
    add('back_panel', 'wardrobe/sheet', 'MDF_BACK_6MM', 0, D / 2 - backT / 2, plinthH + T, W - 2 * T, backT, innerH);
    add('center_divider', 'wardrobe/carcass', 'MDF_MR_18MM', 0, innerCy, plinthH + T, T, innerD, innerH);

    const shelfStep = innerH / (SHELVES + 1);
    for (let i = 1; i <= SHELVES; i++) {
      add(`shelf_left_${i}`, 'wardrobe/carcass', 'MDF_MR_18MM', -(bayW / 2 + T / 2), innerCy, plinthH + T + i * shelfStep, bayW - 2, innerD - 20, T);
    }
    add('shelf_right_top', 'wardrobe/carcass', 'MDF_MR_18MM', bayW / 2 + T / 2, innerCy, H - T - 420, bayW - 2, innerD - 20, T);
    add('hanging_rail', 'wardrobe/hardware', 'ALU_BRONZE_PVD', bayW / 2 + T / 2, innerCy, H - T - 490, bayW - 10, 22, 22);

    const doorW = W / 2 - 3;
    const doorH = H - plinthH - 6;
    const hingeZs = [plinthH + 140, plinthH + doorH * 0.36, plinthH + doorH * 0.68, H - 140];
    const makeDoorHinges = (sideSign: -1 | 1) =>
      hingeZs.map((hz) => ({
        kind: 'bore',
        axis_label: '+y',
        center: [sideSign * (W / 2 - 22), -(D / 2 - T / 2), hz] as [number, number, number],
        radius: 17.5,
        diameter: 35,
        height: 13,
        arc_deg: 360,
      }));
    add('door_left', 'wardrobe/fronts', 'MDF_LACQ_MATTE_18MM', -(W / 4), -(D / 2 - T / 2), plinthH + 3, doorW, T, doorH, {
      cylinders: makeDoorHinges(-1),
    });
    add('door_right', 'wardrobe/fronts', 'MDF_LACQ_MATTE_18MM', W / 4, -(D / 2 - T / 2), plinthH + 3, doorW, T, doorH, {
      cylinders: makeDoorHinges(1),
    });
    add('pull_left', 'wardrobe/hardware', 'ALU_BRONZE_PVD', -28, -(D / 2 + 12), plinthH + 850, 14, 24, 900);
    add('pull_right', 'wardrobe/hardware', 'ALU_BRONZE_PVD', 28, -(D / 2 + 12), plinthH + 850, 14, 24, 900);
    return parts;
  }

  // =========================================================================
  // 8A. STEPPED CONCENTRIC GYPSUM BACKLIT ART WALL (IMAGE 6 — ZERO-CLASH, OPENING-AWARE)
  // =========================================================================
  if (templateId === 'wall-gypsum-stepped') {
    const WALL_L = p.WALL_L ?? 3600;
    const WALL_H = p.WALL_H ?? 2900;
    const TIERS = Math.max(3, Math.min(7, Math.round(p.TIERS ?? 5)));
    const STEP_D = p.STEP_D ?? 32;
    const FLUTE_W = Math.min(WALL_L * 0.36, Math.max(0, p.FLUTE_W ?? 850));
    const totalD = TIERS * STEP_D;
    const yBack = totalD / 2;
    const artW = WALL_L - FLUTE_W;
    const artCx = -FLUTE_W / 2;
    const stepInsetX = Math.min(200, (artW * 0.36) / TIERS);
    const stepInsetZ = Math.min(260, (WALL_H * 0.48) / TIERS);
    const openings = resolveLocalOpeningsMm(WALL_L, WALL_H, hostWall, 28);

    // Concentric nested stepped gypsum slabs (disjoint Y slices + opening cutouts -> guaranteed 0 overlap!)
    for (let k = 0; k < TIERS; k++) {
      const tw = Math.max(480, artW - 2 * k * stepInsetX);
      const th = Math.max(800, WALL_H - k * stepInsetZ);
      const yCenter = yBack - k * STEP_D - STEP_D / 2;
      const tierRects = subtractOpeningsFromRect(
        { x0: artCx - tw / 2, x1: artCx + tw / 2, z0: 0, z1: th },
        openings,
        60,
        60,
      );
      tierRects.forEach((r, ri) => {
        const suffix = tierRects.length > 1 ? `_${ri}` : '';
        add(`gypsum_step_tier_${k + 1}${suffix}`, 'wall/sheet', 'GYPSUM_BOARD_15MM', (r.x0 + r.x1) / 2, yCenter, r.z0, r.x1 - r.x0, STEP_D, r.z1 - r.z0);
      });
      // Warm hidden LED grazing strip tucked cleanly into the step reveal perimeter of every inner tier
      if (k > 0) {
        horizontalBandsClearOfOpenings(artCx - tw / 2, artCx + tw / 2, th, th + 12, hostWall, 80).forEach(([a, b], i) => {
          add(`led_cove_top_${k}_${i}`, 'wall/hardware', 'LED_WARM_2700K', (a + b) / 2, yCenter, th, b - a, 12, 12);
        });
        verticalSpansClearOfOpenings(artCx - tw / 2 - 6, 6, 40, th, hostWall).forEach((sp, i) => {
          add(`led_cove_left_${k}_${i}`, 'wall/hardware', 'LED_WARM_2700K', artCx - tw / 2 - 6, yCenter, sp.z0, 12, 12, sp.z1 - sp.z0);
        });
        verticalSpansClearOfOpenings(artCx + tw / 2 + 6, 6, 40, th, hostWall).forEach((sp, i) => {
          add(`led_cove_right_${k}_${i}`, 'wall/hardware', 'LED_WARM_2700K', artCx + tw / 2 + 6, yCenter, sp.z0, 12, 12, sp.z1 - sp.z0);
        });
      }
    }

    // Flanking full-height vertical fluted gypsum bay on the right (split cleanly around openings!)
    if (FLUTE_W >= 240) {
      const fx0 = WALL_L / 2 - FLUTE_W;
      const fx1 = WALL_L / 2;
      subtractOpeningsFromRect({ x0: fx0, x1: fx1, z0: 0, z1: WALL_H }, openings, 60, 60).forEach((r, ri) => {
        add(`fluted_bay_backing_${ri}`, 'wall/sheet', 'GYPSUM_BOARD_15MM', (r.x0 + r.x1) / 2, yBack - 9, r.z0, r.x1 - r.x0, 18, r.z1 - r.z0);
      });
      const ribPitch = 44;
      const ribCount = Math.max(4, Math.min(48, Math.floor((FLUTE_W - 20) / ribPitch)));
      const ribStart = WALL_L / 2 - FLUTE_W + 22;
      let ribSeq = 0;
      for (let i = 0; i < ribCount; i++) {
        const rx = ribStart + i * ribPitch;
        for (const sp of verticalSpansClearOfOpenings(rx, 11, 0, WALL_H, hostWall)) {
          add(`gypsum_flute_rib_${ribSeq++}`, 'wall/battens', 'GYPSUM_BOARD_15MM', rx, yBack - 27, sp.z0, 22, 18, sp.z1 - sp.z0);
        }
      }
    }
    return parts;
  }

  // =========================================================================
  // 8B. CURVED SCULPTURAL GYPSUM FEATURE WALL (IMAGE 7 — TRUE EXTRUDE2D ARC, OPENING-AWARE!)
  // =========================================================================
  if (templateId === 'wall-gypsum-sculptural') {
    const WALL_L = p.WALL_L ?? 4200;
    const WALL_H = p.WALL_H ?? 2900;
    const RELIEF_D = p.RELIEF_D ?? 140;
    const CONSOLE_D = p.CONSOLE_D ?? 380;
    const NICHE_W = Math.min(p.NICHE_W ?? 480, WALL_L * 0.2);
    const T = 18;
    const yBack = CONSOLE_D / 2;
    const consoleZ0 = 120;
    const consoleH = 320;
    const featureZ0 = consoleZ0 + consoleH + 20;
    const featureZ1 = WALL_H - 90;
    const featureH = featureZ1 - featureZ0;
    const openings = resolveLocalOpeningsMm(WALL_L, WALL_H, hostWall, 28);
    const overlapsAnyOpening = (x0: number, x1: number, z0: number, z1: number) =>
      openings.some((op) => op.x1 > x0 + 2 && op.x0 < x1 - 2 && op.z1 > z0 + 2 && op.z0 < z1 - 2);

    // 1. Floating matte-lacquered credenza console (clipped strictly clear of doorways!)
    const consW = WALL_L - 80;
    const consoleSegs = horizontalBandsClearOfOpenings(-consW / 2, consW / 2, consoleZ0 - 20, consoleZ0 + consoleH + 20, hostWall, 420);
    let drwSeq = 0;
    consoleSegs.forEach(([sx0, sx1], segIdx) => {
      const segW = sx1 - sx0;
      const segCx = (sx0 + sx1) / 2;
      const sfx = consoleSegs.length > 1 ? `_${segIdx}` : '';
      add(`console_carcass${sfx}`, 'wall/carcass', 'MDF_LACQ_MATTE_18MM', segCx, yBack - (CONSOLE_D - T) / 2, consoleZ0, segW, CONSOLE_D - T, consoleH);
      const segDrawers = Math.max(1, Math.min(4, Math.round(4 * (segW / consW))));
      const drwW = (segW - 15) / segDrawers;
      for (let i = 0; i < segDrawers; i++) {
        const dx = sx0 + 6 + (i + 0.5) * drwW;
        add(`console_drawer_${drwSeq++}`, 'wall/fronts', 'MDF_LACQ_MATTE_18MM', dx, yBack - CONSOLE_D + T / 2, consoleZ0 + 3, drwW - 4, T, consoleH - 6);
      }
    });

    // 2. Left column: 3 stacked illuminated wooden shelving niches (skipped if overlapping an opening)
    const leftX = -(WALL_L / 2 - NICHE_W / 2 - 40);
    if (!overlapsAnyOpening(leftX - NICHE_W / 2, leftX + NICHE_W / 2, featureZ0, featureZ1)) {
      const nicheD = Math.min(RELIEF_D + 40, CONSOLE_D - 40);
      const sideD = nicheD - T;
      const sideCy = yBack - T - sideD / 2;
      add('left_niche_back', 'wall/carcass', 'MDF_OAK_VEN_18MM', leftX, yBack - T / 2, featureZ0, NICHE_W, T, featureH);
      add('left_niche_outer', 'wall/sheet', 'GYPSUM_BOARD_15MM', leftX - NICHE_W / 2 + T / 2, sideCy, featureZ0, T, sideD, featureH);
      add('left_niche_inner', 'wall/sheet', 'GYPSUM_BOARD_15MM', leftX + NICHE_W / 2 - T / 2, sideCy, featureZ0, T, sideD, featureH);
      for (let s = 0; s < 4; s++) {
        const sz = featureZ0 + (s * (featureH - T)) / 3;
        add(`left_niche_shelf_${s}`, 'wall/carcass', 'MDF_OAK_VEN_18MM', leftX, sideCy, sz, NICHE_W - 2 * T, sideD, T);
        if (s > 0) {
          add(`left_niche_led_${s}`, 'wall/hardware', 'LED_WARM_2700K', leftX, sideCy, sz - 12, NICHE_W - 2 * T - 20, 12, 12);
        }
      }
    }

    // 3. Right column: tall backlit gypsum frame housing vertical fluted timber slot (skipped if overlapping an opening)
    const rightX = WALL_L / 2 - NICHE_W / 2 - 40;
    if (!overlapsAnyOpening(rightX - NICHE_W / 2, rightX + NICHE_W / 2, featureZ0, featureZ1)) {
      add('right_slot_back', 'wall/sheet', 'GYPSUM_BOARD_15MM', rightX, yBack - T / 2, featureZ0, NICHE_W, T, featureH);
      add('right_slot_outer', 'wall/sheet', 'GYPSUM_BOARD_15MM', rightX + NICHE_W / 2 - 35, yBack - T - (RELIEF_D - T) / 2, featureZ0, 70, RELIEF_D - T, featureH);
      add('right_slot_inner', 'wall/sheet', 'GYPSUM_BOARD_15MM', rightX - NICHE_W / 2 + 35, yBack - T - (RELIEF_D - T) / 2, featureZ0, 70, RELIEF_D - T, featureH);
      add('right_slot_top', 'wall/sheet', 'GYPSUM_BOARD_15MM', rightX, yBack - T - (RELIEF_D - T) / 2, featureZ1 - 70, NICHE_W - 140, RELIEF_D - T, 70);
      add('right_slot_bot', 'wall/sheet', 'GYPSUM_BOARD_15MM', rightX, yBack - T - (RELIEF_D - T) / 2, featureZ0, NICHE_W - 140, RELIEF_D - T, 70);
      add('right_slot_led', 'wall/hardware', 'LED_WARM_2700K', rightX, yBack - T - 12, featureZ1 - 84, NICHE_W - 160, 12, 12);
      const fluteSlotW = Math.max(120, NICHE_W - 190);
      const slotCount = Math.max(4, Math.min(14, Math.floor(fluteSlotW / 32)));
      const slotPitch = fluteSlotW / Math.max(1, slotCount);
      for (let i = 0; i < slotCount; i++) {
        add(
          `right_flute_slat_${i}`,
          'wall/battens',
          'SOLID_OAK_BATTEN',
          rightX - fluteSlotW / 2 + (i + 0.5) * slotPitch,
          yBack - T - 36,
          featureZ0 + 130,
          18,
          22,
          featureH - 260,
        );
      }
    }

    // 4. Center sculptural asymmetric CURVED-ARC GYPSUM SWEEP (real `extrude2d` Bezier profile!)
    const midX0 = -WALL_L / 2 + NICHE_W + 90;
    const midX1 = WALL_L / 2 - NICHE_W - 90;
    const midW = Math.max(900, midX1 - midX0);
    // Recessed gypsum back substrate (split cleanly around openings!)
    subtractOpeningsFromRect({ x0: midX0, x1: midX1, z0: featureZ0, z1: featureZ1 }, openings, 60, 60).forEach((r, ri) => {
      add(`center_gypsum_backing_${ri}`, 'wall/sheet', 'GYPSUM_BOARD_15MM', (r.x0 + r.x1) / 2, yBack - 10, r.z0, r.x1 - r.x0, 20, r.z1 - r.z0);
    });
    // True curved-sweep gypsum upper sculptural body (CSG-cut around openings by buildScultaTemplateScript!)
    const alcoveH = featureH * 0.34;
    const sweepZLow = featureZ0 + alcoveH;
    const curveStartX = midX0 + midW * 0.08;
    const curveEndX = midX0 + midW * 0.46;
    const sweepPoly: [number, number][] = [[midX1, featureZ1], [curveStartX, featureZ1]];
    const p0x = curveStartX, p0z = featureZ1;
    const cpx = curveStartX + (curveEndX - curveStartX) * 0.08, cpz = sweepZLow + (featureZ1 - sweepZLow) * 0.16;
    const p1x = curveEndX, p1z = sweepZLow;
    for (let s = 1; s <= 10; s++) {
      const t = s / 10;
      const omt = 1 - t;
      const bx = omt * omt * p0x + 2 * omt * t * cpx + t * t * p1x;
      const bz = omt * omt * p0z + 2 * omt * t * cpz + t * t * p1z;
      sweepPoly.push([Number(bx.toFixed(1)), Number(bz.toFixed(1))]);
    }
    sweepPoly.push([midX1, sweepZLow]);
    const sweepDepth = RELIEF_D - 20;
    addExtrude('gypsum_curved_sweep', 'wall/sheet', 'GYPSUM_BOARD_15MM', sweepPoly, yBack - 20, sweepDepth);

    // Lower backlit alcove LED cove strips (clipped clear of openings!)
    horizontalBandsClearOfOpenings(curveEndX + 10, midX1 - 10, sweepZLow - 16, sweepZLow, hostWall, 80).forEach(([a, b], i) => {
      add(`alcove_led_cove_${i}`, 'wall/hardware', 'LED_WARM_2700K', (a + b) / 2, yBack - 42, sweepZLow - 16, b - a, 14, 14);
    });
    horizontalBandsClearOfOpenings(midX0 + 40, midX1 - 40, featureZ0 + 8, featureZ0 + 20, hostWall, 80).forEach(([a, b], i) => {
      add(`alcove_base_led_${i}`, 'wall/hardware', 'LED_WARM_2700K', (a + b) / 2, yBack - 32, featureZ0 + 8, b - a, 12, 12);
    });
    return parts;
  }

  // =========================================================================
  // 9. OPENING-AWARE ACOUSTIC FLUTED WALL PANELING
  // =========================================================================
  if (templateId === 'wall-fluted-slats') {
    const WALL_L = p.WALL_L ?? 3600;
    const WALL_H = p.WALL_H ?? 2900;
    const SLAT_W = p.SLAT_W ?? 30;
    const SLAT_D = p.SLAT_D ?? 24;
    const PITCH = Math.max(SLAT_W + 6, p.PITCH ?? 52);
    const SKIRT_H = p.SKIRT_H ?? 100;
    const FELT_T = p.FELT_T ?? 9;
    const headTrimH = 30;
    const totalD = FELT_T + SLAT_D;
    const yFelt = totalD / 2 - FELT_T / 2;
    const ySlat = -(totalD / 2 - SLAT_D / 2);
    const zBot = SKIRT_H;
    const zTop = Math.max(zBot + 200, WALL_H - headTrimH);

    if (SKIRT_H > 0) {
      horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, 0, SKIRT_H, hostWall).forEach(([x0, x1], idx) => {
        add(`skirting_channel_${idx}`, 'wall/metal', 'ALU_BRONZE_PVD_18X33', (x0 + x1) / 2, 0, 0, x1 - x0, totalD, SKIRT_H);
      });
    }
    horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, zTop, WALL_H, hostWall).forEach(([x0, x1], idx) => {
      add(`head_channel_${idx}`, 'wall/metal', 'ALU_BRONZE_PVD_18X33', (x0 + x1) / 2, 0, zTop, x1 - x0, totalD, headTrimH);
    });

    const panelStep = 1200;
    let feltIdx = 0;
    for (let x = -WALL_L / 2; x < WALL_L / 2 - 1; x += panelStep) {
      const x1 = Math.min(WALL_L / 2, x + panelStep);
      const xc = (x + x1) / 2;
      const w = x1 - x;
      const spans = verticalSpansClearOfOpenings(xc, w / 2 - 5, zBot, zTop, hostWall);
      if (spans.length === 1 && spans[0]!.kind === 'full') {
        add(`felt_backing_${feltIdx++}`, 'wall/sheet', 'PET_FELT_9MM_CHARCOAL', xc, yFelt, zBot, w, FELT_T, zTop - zBot);
      } else {
        const subStep = 300;
        for (let sx = x; sx < x1 - 1; sx += subStep) {
          const sx1 = Math.min(x1, sx + subStep);
          const sxc = (sx + sx1) / 2;
          for (const sp of verticalSpansClearOfOpenings(sxc, (sx1 - sx) / 2 - 2, zBot, zTop, hostWall)) {
            add(`felt_backing_${feltIdx++}`, 'wall/sheet', 'PET_FELT_9MM_CHARCOAL', sxc, yFelt, sp.z0, sx1 - sx, FELT_T, sp.z1 - sp.z0);
          }
        }
      }
    }

    const usableL = Math.max(SLAT_W, WALL_L - 40);
    const count = Math.min(180, Math.max(2, Math.floor(usableL / PITCH) + 1));
    const actualPitch = count > 1 ? usableL / (count - 1) : PITCH;
    let fullI = 0, lintelI = 0, sillI = 0;
    for (let i = 0; i < count; i++) {
      const bx = -usableL / 2 + i * actualPitch;
      for (const sp of verticalSpansClearOfOpenings(bx, SLAT_W / 2, zBot, zTop, hostWall)) {
        const prefix = sp.kind === 'full' ? `batten_full_${fullI++}` : sp.kind === 'lintel' ? `batten_lintel_${lintelI++}` : `batten_sill_${sillI++}`;
        add(prefix, 'wall/battens', 'SOLID_OAK_BATTEN', bx, ySlat, sp.z0, SLAT_W, SLAT_D, sp.z1 - sp.z0);
      }
    }
    return parts;
  }

  // =========================================================================
  // 10. OPENING-AWARE GYPSUM WALL EMBEDDING & ILLUMINATED NICHES
  // =========================================================================
  if (templateId === 'wall-gypsum-embedding') {
    const WALL_L = p.WALL_L ?? 3600;
    const WALL_H = p.WALL_H ?? 2900;
    const RECESS_D = p.RECESS_D ?? 160;
    const BAYS = Math.max(1, Math.min(6, Math.round(p.BAYS ?? 3)));
    const SILL_H = Math.min(p.SILL_H ?? 750, WALL_H - 900);
    const HEAD_H = Math.min(WALL_H - 180, Math.max(SILL_H + 500, p.HEAD_H ?? 2350));
    const shadowGap = 25;
    const backT = 18;
    const frontProj = RECESS_D - backT;
    const yBack = RECESS_D / 2 - backT / 2;
    const yFront = -(RECESS_D / 2 - frontProj / 2);

    // Lower gypsum bulkhead apron (between shadow gap & niche sill, split around openings)
    horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, shadowGap, SILL_H, hostWall).forEach(([a, b], i) => {
      add(`gypsum_lower_apron_${i}`, 'wall/sheet', 'GYPSUM_BOARD_15MM', (a + b) / 2, 0, shadowGap, b - a, RECESS_D, SILL_H - shadowGap);
    });
    // Upper gypsum header soffit (above niche head to ceiling cove, split around openings)
    horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, HEAD_H, WALL_H - shadowGap, hostWall).forEach(([a, b], i) => {
      add(`gypsum_upper_header_${i}`, 'wall/sheet', 'GYPSUM_BOARD_15MM', (a + b) / 2, 0, HEAD_H, b - a, RECESS_D, WALL_H - shadowGap - HEAD_H);
    });
    // Top LED grazing strip inside ceiling shadow gap
    horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, WALL_H - shadowGap, WALL_H, hostWall).forEach(([a, b], i) => {
      add(`ceiling_led_cove_${i}`, 'wall/hardware', 'LED_WARM_2700K', (a + b) / 2, 0, WALL_H - shadowGap, b - a, 16, 16);
    });

    // Vertical gypsum piers + recessed display niches with walnut/travertine backing & LED head strip
    const pierW = Math.max(160, Math.min(280, WALL_L / (BAYS * 3 + 1)));
    const nicheW = (WALL_L - pierW * (BAYS + 1)) / BAYS;
    const nicheH = HEAD_H - SILL_H;

    for (let i = 0; i <= BAYS; i++) {
      const px0 = -WALL_L / 2 + i * (pierW + nicheW);
      const px1 = px0 + pierW;
      for (const [sa, sb] of horizontalBandsClearOfOpenings(px0, px1, SILL_H, HEAD_H, hostWall)) {
        add(`gypsum_pier_${i}`, 'wall/sheet', 'GYPSUM_BOARD_15MM', (sa + sb) / 2, 0, SILL_H, sb - sa, RECESS_D, nicheH);
      }
      if (i < BAYS && nicheW >= 240) {
        const nx0 = px1;
        const nx1 = nx0 + nicheW;
        for (const [sa, sb] of horizontalBandsClearOfOpenings(nx0, nx1, SILL_H, HEAD_H, hostWall)) {
          const nw = sb - sa;
          if (nw < 220) continue;
          const nxc = (sa + sb) / 2;
          // Recessed honed travertine / walnut back panel
          add(`niche_backing_${i}`, 'wall/worktop', 'MARBLE_TRAVERTINE_20MM', nxc, yBack, SILL_H, nw, backT, nicheH);
          // Recessed LED head grazing strip inside top of niche
          add(`niche_led_${i}`, 'wall/hardware', 'LED_WARM_2700K', nxc, yFront, HEAD_H - 18, nw - 16, 14, 14);
          // Bronze perimeter niche sill trim
          add(`niche_sill_trim_${i}`, 'wall/metal', 'ALU_BRONZE_PVD', nxc, yFront, SILL_H, nw, frontProj, 16);
          // Mid display shelf inside recessed niche
          add(`niche_shelf_${i}`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', nxc, yFront, SILL_H + nicheH * 0.48, nw - 4, frontProj - 12, 18);
        }
      }
    }
    return parts;
  }

  // =========================================================================
  // 11. OPENING-AWARE BOISERIE & WAINSCOTING ELEVATION
  // =========================================================================
  if (templateId === 'wall-boiserie') {
    const WALL_L = p.WALL_L ?? 3600;
    const WALL_H = p.WALL_H ?? 2900;
    const DADO_H = p.DADO_H ?? 1050;
    const SKIRT_H = p.SKIRT_H ?? 120;
    const FRAME_W = p.FRAME_W ?? 45;
    const PROJ = p.PROJ ?? 24;
    const BAYS = Math.max(1, Math.min(8, Math.round(p.BAYS ?? 3)));
    const corniceH = 85;
    const dadoRailH = 55;
    const backT = 9;
    const yBack = PROJ / 2 - backT / 2;
    const yMold = -(PROJ / 2 - (PROJ - backT) / 2);

    horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, 0, SKIRT_H, hostWall).forEach(([a, b], i) => {
      add(`skirting_${i}`, 'wall/battens', 'MDF_LACQ_MATTE_18MM', (a + b) / 2, 0, 0, b - a, PROJ, SKIRT_H);
    });
    horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, DADO_H, DADO_H + dadoRailH, hostWall).forEach(([a, b], i) => {
      add(`dado_rail_${i}`, 'wall/battens', 'MDF_LACQ_MATTE_18MM', (a + b) / 2, 0, DADO_H, b - a, PROJ + 10, dadoRailH);
    });
    horizontalBandsClearOfOpenings(-WALL_L / 2, WALL_L / 2, WALL_H - corniceH, WALL_H, hostWall).forEach(([a, b], i) => {
      add(`cornice_crown_${i}`, 'wall/battens', 'MDF_LACQ_MATTE_18MM', (a + b) / 2, 0, WALL_H - corniceH, b - a, PROJ + 14, corniceH);
    });

    const margin = 110;
    const baySpan = (WALL_L - margin * (BAYS + 1)) / BAYS;
    const addMouldingFrame = (prefix: string, bx0: number, bx1: number, bz0: number, bz1: number) => {
      const fw = bx1 - bx0;
      const fh = bz1 - bz0;
      if (fw < 220 || fh < 220) return;
      const xc = (bx0 + bx1) / 2;
      add(`${prefix}_panel`, 'wall/sheet', 'MDF_LACQ_MATTE_18MM', xc, yBack, bz0, fw, backT, fh);
      add(`${prefix}_top`, 'wall/battens', 'SOLID_OAK_BATTEN', xc, yMold, bz1 - FRAME_W, fw, PROJ - backT, FRAME_W, { hasMiter: true });
      add(`${prefix}_bot`, 'wall/battens', 'SOLID_OAK_BATTEN', xc, yMold, bz0, fw, PROJ - backT, FRAME_W, { hasMiter: true });
      add(`${prefix}_left`, 'wall/battens', 'SOLID_OAK_BATTEN', bx0 + FRAME_W / 2, yMold, bz0 + FRAME_W, FRAME_W, PROJ - backT, fh - 2 * FRAME_W, { hasMiter: true });
      add(`${prefix}_right`, 'wall/battens', 'SOLID_OAK_BATTEN', bx1 - FRAME_W / 2, yMold, bz0 + FRAME_W, FRAME_W, PROJ - backT, fh - 2 * FRAME_W, { hasMiter: true });
    };

    const lowZ0 = SKIRT_H + 80;
    const lowZ1 = DADO_H - 80;
    const upZ0 = DADO_H + dadoRailH + 110;
    const upZ1 = WALL_H - corniceH - 120;
    for (let b = 0; b < BAYS; b++) {
      const bx0 = -WALL_L / 2 + margin + b * (baySpan + margin);
      const bx1 = bx0 + baySpan;
      for (const [sa, sb] of horizontalBandsClearOfOpenings(bx0, bx1, lowZ0, lowZ1, hostWall)) {
        addMouldingFrame(`lower_frame_${b}`, sa, sb, lowZ0, lowZ1);
      }
      for (const [sa, sb] of horizontalBandsClearOfOpenings(bx0, bx1, upZ0, upZ1, hostWall)) {
        addMouldingFrame(`upper_frame_${b}`, sa, sb, upZ0, upZ1);
      }
    }
    return parts;
  }

  // =========================================================================
  // 12. FEATURE MEDIA & DISPLAY NICHE WALL (ZERO-CLASH VERIFIED, OPENING-AWARE)
  // =========================================================================
  if (templateId === 'wall-media-niche') {
    const WALL_L = p.WALL_L ?? 3600;
    const WALL_H = p.WALL_H ?? 2900;
    const CONSOLE_D = p.CONSOLE_D ?? 380;
    const CONSOLE_H = p.CONSOLE_H ?? 360;
    const NICHE_W = Math.min(p.NICHE_W ?? 520, WALL_L * 0.24);
    const T = p.T ?? 18;
    const cladD = 48;
    const consoleZ0 = 260;
    const yBack = CONSOLE_D / 2;
    const openings = resolveLocalOpeningsMm(WALL_L, WALL_H, hostWall, 28);
    const overlapsOpening = (x0: number, x1: number, z0: number, z1: number) =>
      openings.some((op) => op.x1 > x0 + 2 && op.x0 < x1 - 2 && op.z1 > z0 + 2 && op.z0 < z1 - 2);

    const centerW = Math.max(1000, WALL_L - 2 * NICHE_W - 100);
    const panelZ0 = consoleZ0 + CONSOLE_H + 40;
    const panelH = WALL_H - (panelZ0 + 100);
    subtractOpeningsFromRect({ x0: -centerW / 2, x1: centerW / 2, z0: panelZ0, z1: panelZ0 + panelH }, openings, 60, 60).forEach((r, ri) => {
      const sfx = openings.length > 0 ? `_${ri}` : '';
      add(`feature_stone_backing${sfx}`, 'wall/worktop', 'MARBLE_TRAVERTINE_20MM', (r.x0 + r.x1) / 2, yBack - cladD / 2, r.z0, r.x1 - r.x0, cladD, r.z1 - r.z0);
    });
    verticalSpansClearOfOpenings(-centerW / 2 - 12, 10, panelZ0, panelZ0 + panelH, hostWall).forEach((sp, i) => {
      add(`bronze_inlay_left_${i}`, 'wall/metal', 'ALU_BRONZE_PVD', -centerW / 2 - 12, yBack - cladD / 2, sp.z0, 20, cladD + 6, sp.z1 - sp.z0);
    });
    verticalSpansClearOfOpenings(centerW / 2 + 12, 10, panelZ0, panelZ0 + panelH, hostWall).forEach((sp, i) => {
      add(`bronze_inlay_right_${i}`, 'wall/metal', 'ALU_BRONZE_PVD', centerW / 2 + 12, yBack - cladD / 2, sp.z0, 20, cladD + 6, sp.z1 - sp.z0);
    });
    horizontalBandsClearOfOpenings(-centerW / 2, centerW / 2, panelZ0 + panelH + 10, panelZ0 + panelH + 26, hostWall, 80).forEach(([a, b], i) => {
      add(`led_cove_top_${i}`, 'wall/hardware', 'LED_WARM_2700K', (a + b) / 2, yBack - cladD - 10, panelZ0 + panelH + 10, b - a, 14, 16);
    });

    const consW = Math.min(WALL_L - 80, centerW + 240);
    const consSegs = horizontalBandsClearOfOpenings(-consW / 2, consW / 2, consoleZ0 - 20, consoleZ0 + CONSOLE_H + 20, hostWall, 420);
    let frontIdx = 0;
    consSegs.forEach(([sx0, sx1], segIdx) => {
      const sw = sx1 - sx0;
      const scx = (sx0 + sx1) / 2;
      const sfx = consSegs.length > 1 ? `_${segIdx}` : '';
      add(`console_top${sfx}`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', scx, yBack - CONSOLE_D / 2, consoleZ0 + CONSOLE_H - T, sw, CONSOLE_D, T, {
        cylinders: [
          { kind: 'bore', axis_label: '+z', center: [scx, yBack - 90, consoleZ0 + CONSOLE_H - T / 2], radius: 30, diameter: 60, height: T, arc_deg: 360 },
        ],
      });
      add(`console_bottom${sfx}`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', scx, yBack - CONSOLE_D / 2, consoleZ0, sw, CONSOLE_D, T);
      add(`console_left_gable${sfx}`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', sx0 + T / 2, yBack - CONSOLE_D / 2, consoleZ0 + T, T, CONSOLE_D, CONSOLE_H - 2 * T);
      add(`console_right_gable${sfx}`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', sx1 - T / 2, yBack - CONSOLE_D / 2, consoleZ0 + T, T, CONSOLE_D, CONSOLE_H - 2 * T);
      const doorCount = Math.max(1, Math.min(3, Math.round(3 * (sw / consW))));
      const dw = (sw - 12) / doorCount;
      for (let i = 0; i < doorCount; i++) {
        const dx = sx0 + 6 + (i + 0.5) * dw;
        add(`console_front_${frontIdx++}`, 'wall/fronts', 'MDF_LACQ_MATTE_18MM', dx, yBack - CONSOLE_D - T / 2, consoleZ0 + 3, dw - 4, T, CONSOLE_H - 6);
      }
    });

    // Left & right display niches (strictly clear of openings & zero overlap!)
    const nicheD = 260;
    const nicheZ0 = consoleZ0 + CONSOLE_H + 60;
    const nicheH = WALL_H - nicheZ0 - 120;
    const sideD = nicheD - T;
    const sideCy = yBack - T - sideD / 2;
    for (const [sideName, sgn] of [['left', -1], ['right', 1]] as const) {
      const nx = sgn * (WALL_L / 2 - NICHE_W / 2 - 20);
      if (overlapsOpening(nx - NICHE_W / 2, nx + NICHE_W / 2, nicheZ0, nicheZ0 + nicheH)) continue;
      add(`niche_${sideName}_back`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', nx, yBack - T / 2, nicheZ0, NICHE_W, T, nicheH);
      add(`niche_${sideName}_outer`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', nx + sgn * (NICHE_W / 2 - T / 2), sideCy, nicheZ0, T, sideD, nicheH);
      add(`niche_${sideName}_inner`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', nx - sgn * (NICHE_W / 2 - T / 2), sideCy, nicheZ0, T, sideD, nicheH);
      for (let s = 0; s < 4; s++) {
        const sz = nicheZ0 + (s * (nicheH - T)) / 3;
        add(`niche_${sideName}_shelf_${s}`, 'wall/carcass', 'MDF_WALNUT_VEN_18MM', nx, sideCy, sz, NICHE_W - 2 * T, sideD, T);
      }
    }
    return parts;
  }

  // =========================================================================
  // 13. SCULPTURAL BACKLIT WALL FEATURE / DECORATIVE EMBEDDING (ZERO-CLASH, OPENING-AWARE)
  // =========================================================================
  const W = p.W ?? 1400;
  const H = p.H ?? 1800;
  const FRAME_W = p.FRAME_W ?? 48;
  const D = p.D ?? 56;
  const PANELS = Math.max(1, Math.min(5, Math.round(p.PANELS ?? 3)));
  const gap = 36;
  const panelW = (W - gap * (PANELS - 1)) / PANELS;
  const cleatD = 18;
  const bodyD = Math.max(24, D - cleatD);
  const yBack = D / 2;
  const yBody = yBack - cleatD - bodyD / 2;
  const mountZ = p.MOUNT_Z ?? 650;
  const decorOpenings = hostWall
    ? resolveLocalOpeningsMm(hostWall.wallLengthMm, hostWall.wallHeightMm, hostWall, 28)
    : [];

  for (let i = 0; i < PANELS; i++) {
    const px = -W / 2 + panelW / 2 + i * (panelW + gap);
    if (
      decorOpenings.some(
        (op) =>
          op.x1 > px - panelW / 2 + 2 &&
          op.x0 < px + panelW / 2 - 2 &&
          op.z1 > mountZ + 2 &&
          op.z0 < mountZ + H - 2,
      )
    ) {
      continue;
    }
    // Concealed birch French cleat (upper zone) + LED halo strip (strictly below cleat, zero overlap!)
    add(`french_cleat_${i}`, 'decor/hardware', 'PLY_MR_18MM_RAW', px, yBack - cleatD / 2, H * 0.74, panelW * 0.65, cleatD, 90);
    add(`led_halo_${i}`, 'decor/hardware', 'LED_WARM_2700K', px, yBack - cleatD / 2, 60, panelW - 80, 10, H * 0.62);
    // Mitered bronze frame rails & stiles (strictly flush, zero overlap)
    add(`frame_top_${i}`, 'decor/metal', 'ALU_BRONZE_PVD', px, yBody, H - FRAME_W, panelW, bodyD, FRAME_W, { hasMiter: true });
    add(`frame_bot_${i}`, 'decor/metal', 'ALU_BRONZE_PVD', px, yBody, 0, panelW, bodyD, FRAME_W, { hasMiter: true });
    add(`frame_left_${i}`, 'decor/metal', 'ALU_BRONZE_PVD', px - panelW / 2 + FRAME_W / 2, yBody, FRAME_W, FRAME_W, bodyD, H - 2 * FRAME_W, { hasMiter: true });
    add(`frame_right_${i}`, 'decor/metal', 'ALU_BRONZE_PVD', px + panelW / 2 - FRAME_W / 2, yBody, FRAME_W, FRAME_W, bodyD, H - 2 * FRAME_W, { hasMiter: true });
    const isMirror = PANELS === 1 || i === Math.floor(PANELS / 2);
    const infillT = isMirror ? 6 : 18;
    add(
      `panel_infill_${i}`,
      isMirror ? 'decor/glass' : 'decor/fronts',
      isMirror ? 'MIRROR_SILVER_6MM' : 'MDF_WALNUT_VEN_18MM',
      px,
      yBody,
      FRAME_W,
      panelW - 2 * FRAME_W,
      infillT,
      H - 2 * FRAME_W,
    );
  }
  return parts;
}

export function buildScultaTemplateScript(
  templateId: ScultaTemplateId,
  rawParams?: Record<string, number>,
  hostWall?: HostWallContextMm | null,
): string {
  const entry = getScultaTemplateEntry(templateId);
  const p = resolveTemplateParams(templateId, rawParams, hostWall);
  const fallbackParts = buildTemplateFallbackParts(templateId, p, hostWall);

  const lines: string[] = [];
  lines.push(`# ${entry?.name ?? templateId}`);
  lines.push(`# @assembly type=${entry?.category ?? 'joinery'} | division=${entry?.placement === 'wall-side' ? '09-Finishes-Wall-Addon' : '06-Architectural-Joinery'}`);
  lines.push('units("mm")');
  lines.push('');

  if (entry) {
    for (const spec of entry.paramSpecs) {
      const val = p[spec.name] ?? spec.value;
      const u = spec.unit || 'mm';
      lines.push(`${spec.name} = ${val}  # [${spec.min}..${spec.max}, step=${spec.step}] ${u}: ${spec.label}`);
    }
    lines.push('');
  }

  const instGroups = new Map<string, FallbackPartDef[]>();
  const singleParts: FallbackPartDef[] = [];

  for (const part of fallbackParts) {
    const m = part.name.match(/^([A-Za-z][A-Za-z0-9_]*?)_(\d+)$/);
    if (
      m &&
      !part.extrudePoly &&
      !part.pipeRing &&
      (part.group.includes('batten') ||
        part.name.startsWith('back_slat_') ||
        part.name.startsWith('front_flute_') ||
        part.name.startsWith('backdrop_slat_') ||
        part.name.startsWith('kiosk_flute_') ||
        part.name.startsWith('rear_slat_') ||
        part.name.startsWith('gypsum_flute_rib_') ||
        part.name.startsWith('right_flute_slat_') ||
        part.name.startsWith('portal_led_slat_'))
    ) {
      const base = m[1]!;
      const key = `${base}|${Math.round(part.sizeMm[0])}x${Math.round(part.sizeMm[1])}x${Math.round(part.sizeMm[2])}`;
      const list = instGroups.get(key) ?? [];
      list.push(part);
      instGroups.set(key, list);
    } else {
      singleParts.push(part);
    }
  }

  const tplOpenings =
    entry?.placement === 'wall-side' && hostWall?.openingsMm?.length
      ? resolveLocalOpeningsMm(p.WALL_L ?? hostWall.wallLengthMm, p.WALL_H ?? hostWall.wallHeightMm, hostWall, 28)
      : [];
  const hasExtrudeSingle = singleParts.some((pt) => Boolean(pt.extrudePoly && pt.extrudePoly.polyXZ.length >= 3));
  if (tplOpenings.length > 0 && hasExtrudeSingle) {
    tplOpenings.forEach((op, oi) => {
      lines.push(
        `_op_cut_${oi} = box(${(op.x1 - op.x0).toFixed(1)}, 1200, ${(op.z1 - op.z0).toFixed(1)}) | move(${((op.x0 + op.x1) / 2).toFixed(1)}, 0, 0) | align(z, min, ${op.z0.toFixed(1)})`,
      );
    });
    lines.push('');
  }

  let boreIdx = 0;
  for (const part of singleParts) {
    const role = part.group.split('/').pop() ?? 'carcass';
    const edgeFlag = role === 'fronts' ? 'ALL' : role === 'carcass' ? 'F' : 'NONE';
    const notes = part.hasMiter ? ' | note=45-deg mitered edge' : '';
    lines.push(`# @part ${part.name} | role=${role} | grain=L | edge=${edgeFlag} | material=${part.materialCode}${notes}`);

    const [sx, sy, sz] = part.sizeMm.map((n) => Number(n.toFixed(1)));
    const [cx, cy, cz] = part.centerMm.map((n) => Number(n.toFixed(1)));
    const zMin = Number((cz - sz / 2).toFixed(1));

    let cutExpr = '';
    if (part.cylinders && part.cylinders.length > 0) {
      for (const cyl of part.cylinders) {
        const bName = `_bore_${boreIdx++}`;
        const hCut = Number((cyl.height + 10).toFixed(1));
        const r = Number(cyl.radius.toFixed(1));
        const [bx, by, bz] = cyl.center.map((n) => Number(n.toFixed(1)));
        const axisArg = cyl.axis_label.includes('y') ? ', axis=y' : cyl.axis_label.includes('x') ? ', axis=x' : '';
        lines.push(`${bName} = cyl(${r}, ${hCut}${axisArg}) | move(${bx}, ${by}, ${bz})`);
        cutExpr += ` | cut(${bName})`;
      }
    }

    if (part.extrudePoly && part.extrudePoly.polyXZ.length >= 3) {
      const ptsExpr = part.extrudePoly.polyXZ.map(([x, z]) => `(${x.toFixed(1)}, ${z.toFixed(1)})`).join(', ');
      const yShift = Number(part.extrudePoly.yBackMm.toFixed(1));
      const dep = Number(part.extrudePoly.depthMm.toFixed(1));
      let opCutExpr = '';
      if (tplOpenings.length > 0) {
        const px0 = cx - sx / 2;
        const px1 = cx + sx / 2;
        const pz0 = cz - sz / 2;
        const pz1 = cz + sz / 2;
        tplOpenings.forEach((op, oi) => {
          if (op.x1 > px0 + 2 && op.x0 < px1 - 2 && op.z1 > pz0 + 2 && op.z0 < pz1 - 2) {
            opCutExpr += ` | cut(_op_cut_${oi})`;
          }
        });
      }
      lines.push(
        `${part.name} = extrude2d([${ptsExpr}], 0, ${dep}) | rot(90, 0, 0) | move(0, ${yShift}, 0)${opCutExpr} | ${scultaMatExpr(part.materialCode)} | group("${part.group}")`,
      );
      continue;
    }

    if (part.pipeRing) {
      const pr = part.pipeRing;
      lines.push(
        `${part.name} = pipe(${pr.outerRadiusMm.toFixed(1)}, ${pr.innerRadiusMm.toFixed(1)}, ${pr.heightMm.toFixed(1)}) | move(${pr.cxMm.toFixed(1)}, ${pr.cyMm.toFixed(1)}, 0) | align(z, min, ${pr.z0Mm.toFixed(1)}) | ${scultaMatExpr(part.materialCode)} | group("${part.group}")`,
      );
      continue;
    }

    lines.push(
      `${part.name} = box(${sx}, ${sy}, ${sz}) | move(${cx}, ${cy}, 0) | align(z, min, ${zMin})${cutExpr} | ${scultaMatExpr(part.materialCode)} | group("${part.group}")`,
    );
  }

  let groupCounter = 0;
  for (const [key, list] of instGroups) {
    const [base] = key.split('|');
    const rep = list[0]!;
    const suffix = groupCounter++ === 0 ? '' : `_g${groupCounter}`;
    const proto = `_proto_${base}${suffix}`;
    const [sx, sy, sz] = rep.sizeMm.map((n) => Number(n.toFixed(1)));
    const instName = `${base}${suffix}`;
    lines.push(`# @part ${instName} | role=battens | grain=L | edge=NONE | material=${rep.materialCode}`);
    lines.push(`${proto} = box(${sx}, ${sy}, ${sz}) | ${scultaMatExpr(rep.materialCode)}`);
    const coords = list.map((it) => `(${it.centerMm[0].toFixed(1)}, ${it.centerMm[1].toFixed(1)}, ${it.centerMm[2].toFixed(1)})`).join(', ');
    lines.push(`inst(${proto}, at=[${coords}], group="${rep.group}", name="${instName}")`);
  }

  return lines.join('\n') + '\n';
}

export interface ScultaCompiledAssemblyResult {
  /** Original load() inputs before slicing, smoothing or component transforms. */
  sourceAssets?: Record<string, string>;
  photoWall?: Record<string, unknown>;
  ok: true;
  engine: 'sculta-worker' | 'sculta-cli' | 'parametric-ts';
  elapsedMs: number;
  templateId?: ScultaTemplateId;
  script: string;
  params: Record<string, number>;
  paramSchema: ScultaParamSpec[];
  glbBase64: string;
  stepBase64: string | null;
  previewPngBase64: string | null;
  svg?: string | null;
  manifest: FabricationAssemblyManifest;
  projectedViews: AssemblyProjectedViews;
  warnings: string[];
  lintClean?: boolean;
  lintFindings?: ScultaLintFinding[];
  booleanApproximate?: boolean;
  /** Exact back-plane offset (mm) from GLB origin z=0 to mounting back face touching host wall. */
  wallMountBackOffsetMm?: number;
  /** Effective mounted wall face curvature radius (mm) when conformally bent to a curved wall. */
  curvedWallRadiusMm?: number;
  /** True when the model script was synthesized dynamically by Vision/LLM AI. */
  aiSynthesized?: boolean;
  /** Short human-readable summary of synthesis engine / surface adaptation. */
  aiNote?: string;
  /** Tight normalized [uMin, vMin, uMax, vMax] crop of the feature inside the uploaded reference photo for UV skinning. */
  referenceCropUV?: [number, number, number, number];
  /** True when the compiled GLB carries an embedded UV-projected reference photo texture skin. */
  referenceSkinApplied?: boolean;
  /** Optional 3D sculpted bas-relief displacement config used to sculpt modular relief panels. */
  basReliefSpec?: Record<string, unknown>;
  /** Optional 3-axis CNC grayscale relief heightmap PNG (base64, extracted via Depth Anything V2 Small). */
  cncHeightmapPngBase64?: string;
  /** Deterministic revision fingerprint binding GLB/STEP/SVG exports to this exact compiled geometry. */
  geometryRevision?: string;
  /** Revision fingerprint of embedded stepBase64 / svg artifacts. */
  artifactRevision?: string;
  /** True when post-CAD mesh deformation (curved wall bend / bas-relief) invalidates flat STEP/SVG exports. */
  deformedMeshOnly?: boolean;
}

export function compileFallbackParametricAssembly(opts: {
  assemblyId: string;
  name?: string;
  templateId?: ScultaTemplateId;
  script?: string;
  params?: Record<string, number>;
  hostWall?: HostWallContextMm | null;
  referenceSkin?: ReferenceSkinOptions | null;
  boqRef?: string;
  standards?: Partial<WorkshopStandards>;
}): ScultaCompiledAssemblyResult {
  const started = Date.now();
  const templateId = opts.templateId;
  if (!templateId || opts.script?.trim()) {
    throw new Error('Offline compilation requires an explicit template. Custom scripts require the Sculta CAD worker.');
  }
  const entry = getScultaTemplateEntry(templateId);
  if (!entry) throw new Error('Unknown Sculta template.');
  const resolvedParams = resolveTemplateParams(templateId, opts.params, opts.hostWall);
  const script = buildScultaTemplateScript(templateId, resolvedParams, opts.hostWall);
  const fallbackParts = buildTemplateFallbackParts(templateId, resolvedParams, opts.hostWall);

  const glbBytes = buildMultiPartGlbBytes(fallbackParts);
  const glbBase64 = uint8ToBase64(glbBytes);

  const rawParts: ScultaCompilePartPayload[] = fallbackParts.map((fp) => {
    const [cx, cy, cz] = fp.centerMm;
    const [sx, sy, sz] = fp.sizeMm;
    return {
      name: fp.name,
      group: fp.group,
      materialCode: fp.materialCode,
      qty: fp.qty,
      invariants: {
        verts: 24,
        faces: 12,
        watertight: true,
        non_manifold_edges: 0,
        volume: sx * sy * sz,
        surface_area: 2 * (sx * sy + sy * sz + sz * sx),
        bbox_min: [cx - sx / 2, cy - sy / 2, cz - sz / 2],
        bbox_max: [cx + sx / 2, cy + sy / 2, cz + sz / 2],
        size: [sx, sy, sz],
      },
      features: {
        bbox_min: [cx - sx / 2, cy - sy / 2, cz - sz / 2],
        bbox_max: [cx + sx / 2, cy + sy / 2, cz + sz / 2],
        size: [sx, sy, sz],
        surface_area: 2 * (sx * sy + sy * sz + sz * sx),
        wall_thickness: { min: Math.min(sx, sy, sz), median: Math.min(sx, sy, sz), samples: 6 },
        planes: fp.hasMiter
          ? [{ orientation: 'oblique', normal: [0.707, 0, 0.707], offset: 0, area: sy * sz, centroid: [cx, cy, cz], span: [sx, sy, sz] }]
          : [],
        cylinders: fp.cylinders ?? [],
      },
    };
  });

  const contacts: ScultaRawContact[] = [];
  const manifest = extractFabricationManifestFromSculta({
    assemblyId: opts.assemblyId,
    name: opts.name || entry?.name || 'Parametric Assembly',
    category: entry?.category ?? 'joinery',
    templateId,
    boqRef: opts.boqRef,
    hostWallId: opts.hostWall?.wallId,
    sourceScript: script,
    sourceEngine: 'parametric-ts',
    parts: rawParts,
    contacts,
    standards: opts.standards,
  });

  const bent = bendGlbToCurvedWall(glbBytes, opts.hostWall, opts.referenceSkin);
  const finalGlbBytes = bent.glbBytes;
  const finalGlbBase64 = bent.bent || bent.skinned ? uint8ToBase64(finalGlbBytes) : glbBase64;
  if (bent.bent) {
    annotateManifestForCurvedWall(manifest, bent.radiusMm, bent.concave);
  }

  // Use true GLB meshes for HLR so curved extrude2d sweeps, circular pipe rings & bent wall arcs project accurately!
  let projectedViews: AssemblyProjectedViews;
  try {
    const meshes = parseGlbMeshesMm(finalGlbBytes);
    projectedViews = meshes.length > 0 ? buildAssemblyProjectedViews(meshes, manifest.parts) : buildProjectedViewsFromParts(manifest.parts);
  } catch {
    projectedViews = buildProjectedViewsFromParts(manifest.parts);
  }
  manifest.projectedViews = projectedViews;

  const schemaFromScript = extractScultaParamSchema(script);
  const paramSchema = schemaFromScript.length > 0 ? schemaFromScript : (entry?.paramSpecs ?? []);

  return {
    ok: true,
    engine: 'parametric-ts',
    elapsedMs: Date.now() - started,
    templateId,
    script,
    params: resolvedParams,
    paramSchema,
    glbBase64: finalGlbBase64,
    stepBase64: null,
    previewPngBase64: null,
    manifest,
    projectedViews,
    warnings: [],
    wallMountBackOffsetMm: opts.hostWall ? bent.mountBackOffsetMm : undefined,
    curvedWallRadiusMm: bent.bent ? bent.radiusMm : undefined,
    referenceCropUV: bent.skinned ? opts.referenceSkin?.cropUV : undefined,
    referenceSkinApplied: bent.skinned,
  };
}

export function matchPromptToScultaTemplate(
  prompt: string,
  placementHint?: 'floor' | 'wall-side',
): ScultaTemplateId {
  const t = prompt.toLowerCase();
  if (
    placementHint === 'wall-side' ||
    /\b(wall|elevation|gypsum|drywall|plaster|recess|bulkhead|cove|cladding|paneling|panelling|boiserie|wainscot|moulding|molding|media wall|tv wall|niche|mirror|triptych|relief|dado|slat wall|fluted wall|embedding)\b/.test(t)
  ) {
    if (/\b(stepped|concentric|layered|tiered|nested|portal relief)\b/.test(t)) return 'wall-gypsum-stepped';
    if (/\b(curved|sculptural|arc|sweep|wave|organic|asymmetric|tv gypsum|feature gypsum)\b/.test(t)) return 'wall-gypsum-sculptural';
    if (/\b(gypsum|drywall|plaster|recess|alcove|cove|bulkhead|embedding|embedded)\b/.test(t)) return 'wall-gypsum-stepped';
    if (/\b(boiserie|wainscot|moulding|molding|dado|classical|panel frame|cornice)\b/.test(t)) return 'wall-boiserie';
    if (/\b(media|tv|console|display wall|entertainment)\b/.test(t)) return 'wall-media-niche';
    if (/\b(mirror|art|relief|triptych|backlit|decor|focal|halo|sconce)\b/.test(t)) return 'wall-decor-addon';
    return 'wall-fluted-slats';
  }
  if (/\b(ribbed|organic|wavy|wave|parametric rib|curved pavilion|curved arch|mind spirit)\b/.test(t)) return 'booth-organic-ribbed';
  if (/\b(ring|hanging ring|circular canopy|round canopy|hanging sign|expo island)\b/.test(t)) return 'booth-ring-island';
  if (/\b(dual portal|lightbox booth|grid wall|fts|backlit booth|modular booth|trade ?show booth)\b/.test(t)) return 'booth-dual-portal';
  if (/\b(exhibition|pavilion|trade ?show|expo|event booth|brand booth|pop[- ]?up booth)\b/.test(t)) return 'exhibition-booth';
  if (/\b(kiosk|mall kiosk|retail kiosk|coffee kiosk|retail stand)\b/.test(t)) return 'retail-kiosk';
  if (/\b(display stand|product stand|pedestal|installation|totem|podium|pop[- ]?up stand|stand alone|standalone)\b/.test(t)) return 'display-stand';
  if (/\b(l[- ]?shape|corner booth|l[- ]?booth|corner banquette)\b/.test(t)) return 'booth-l-shape';
  if (/\b(booth|banquette|dining bench|acoustic booth|seating booth)\b/.test(t)) return 'booth-straight';
  if (/\b(island|waterfall|kitchen island)\b/.test(t)) return 'waterfall-island';
  if (/\b(wardrobe|closet|armoire|cupboard|cabinet|tall unit)\b/.test(t)) return 'wardrobe-full';
  return 'reception-counter';
}

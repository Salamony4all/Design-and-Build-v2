// 1-Shot Unbiased Symbolic CAD Blueprint schema & multi-backend Vision extractor.
// The VLM acts purely as a shape-agnostic 3D architectural surveyor:
//   - identifies EVERY visible physical element across ANY architectural style
//     (open islands, sculpted organic pavilions, ribbed/truss canopies, inline
//     alcoves, retail kiosks, portals, arches, oculus roofs, timber slat screens,
//     planters/trees, sculpted counters, shelving bays, seating, medallions, 3D signage)
//   - emits normalized image `bbox2d` boxes (passed directly to SAM 2.1 + MoGe-2)
//   - specifies symbolic constraints (`on-floor`, `on-walls`, `suspended`, `on-top-of`, `mounted-front-of`)
// It NEVER writes raw Sculta code or guesses fragile XYZ millimeter coordinates!

import { z } from 'zod';
import {
  callBoothAi,
  extractJsonObject,
  parseDataImageUrl,
  type ResolvedBoothAiProvider,
} from './booth-ai-provider';
import type { Rgb01 } from './divine-eye';

const HexColorSchema = z
  .string()
  .trim()
  .regex(/^#?[0-9a-fA-F]{6}$/)
  .transform((s) => (s.startsWith('#') ? s.toLowerCase() : `#${s.toLowerCase()}`));

const BBox2DSchema = z
  .tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()])
  .transform(([x0, y0, x1, y1]): [number, number, number, number] => {
    const maxV = Math.max(Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1));
    const div = maxV > 1.5 ? 1000 : 1;
    const sx0 = x0 / div;
    const sy0 = y0 / div;
    const sx1 = x1 / div;
    const sy1 = y1 / div;
    const cx0 = Math.max(0, Math.min(0.96, Math.min(sx0, sx1)));
    const cy0 = Math.max(0, Math.min(0.96, Math.min(sy0, sy1)));
    const cx1 = Math.max(cx0 + 0.03, Math.min(1, Math.max(sx0, sx1)));
    const cy1 = Math.max(cy0 + 0.03, Math.min(1, Math.max(sy0, sy1)));
    return [cx0, cy0, cx1, cy1];
  });

const RoofCutoutSchema = z.object({
  shape: z.enum(['circle', 'rect']).default('circle'),
  offsetXFrac: z.number().finite().min(-0.4).max(0.4).default(0),
  offsetYFrac: z.number().finite().min(-0.4).max(0.4).default(0),
  radiusMm: z.number().finite().min(180).max(2200).optional(),
  widthMm: z.number().finite().min(300).max(4000).optional(),
  depthMm: z.number().finite().min(300).max(4000).optional(),
  rimLed: z.boolean().optional(),
});

const RoofCanopySchema = z.object({
  kind: z.literal('roof-canopy'),
  shape: z.enum(['flat-rect', 'rounded-rect', 'organic-lobed', 'circle']).default('rounded-rect'),
  widthMm: z.number().finite().min(1200).max(16000).default(5600),
  depthMm: z.number().finite().min(1000).max(14000).default(4400),
  thicknessMm: z.number().finite().min(120).max(420).default(240),
  cutouts: z.array(RoofCutoutSchema).max(3).optional(),
  colorHex: HexColorSchema.default('#d8d0c4'),
  ledUnderside: z.boolean().optional(),
  ledColorHex: HexColorSchema.optional(),
});

const HangingRingSchema = z.object({
  kind: z.literal('hanging-ring'),
  outerRadiusMm: z.number().finite().min(350).max(4500).default(1800),
  thicknessMm: z.number().finite().min(48).max(420).default(110),
  heightMm: z.number().finite().min(160).max(1600).default(720),
  arcDeg: z.number().finite().min(30).max(360).default(360),
  colorHex: HexColorSchema.default('#1e2024'),
  innerColorHex: HexColorSchema.optional(),
  ledTop: z.boolean().optional(),
  ledBottom: z.boolean().optional(),
});

const PartitionOpeningSchema = z.object({
  shape: z.enum(['rect', 'arch', 'circle']).default('arch'),
  offsetXFrac: z.number().finite().min(-0.4).max(0.4).default(0),
  widthMm: z.number().finite().min(260).max(4200).default(1100),
  heightMm: z.number().finite().min(260).max(3600).default(2200),
  zBottomMm: z.number().finite().min(0).max(3200).default(0),
});

const PartitionPanelSchema = z.object({
  kind: z.literal('partition-panel'),
  form: z.enum(['straight', 'curved-arc', 'cylinder-core', 'arch-frame']).default('straight'),
  structuralRole: z.enum(['perimeter-wall', 'interior-partition']).optional(),
  widthMm: z.number().finite().min(350).max(9000).default(2400),
  thicknessMm: z.number().finite().min(45).max(420).default(180),
  heightMm: z.number().finite().min(700).max(5200).default(2600),
  radiusMm: z.number().finite().min(280).max(5000).optional(),
  arcDeg: z.number().finite().min(25).max(220).optional(),
  frameThicknessMm: z.number().finite().min(100).max(360).optional(),
  openings: z.array(PartitionOpeningSchema).max(3).optional(),
  ledPerimeter: z.boolean().optional(),
  ledColorHex: HexColorSchema.optional(),
  headerFascia: z
    .object({
      heightMm: z.number().finite().min(140).max(900).default(340),
      colorHex: HexColorSchema.default('#1b1c20'),
      ledStrip: z.boolean().optional(),
    })
    .nullable()
    .optional(),
  framePosts: z.boolean().optional(),
  postColorHex: HexColorSchema.optional(),
  colorHex: HexColorSchema.default('#d8d4ca'),
});

const ShelfRackSchema = z.object({
  kind: z.literal('shelf-rack'),
  widthMm: z.number().finite().min(600).max(5200).default(2200),
  depthMm: z.number().finite().min(260).max(900).default(440),
  heightMm: z.number().finite().min(1000).max(3600).default(2400),
  shelfCount: z.number().int().min(2).max(7).default(4),
  curvedArcDeg: z.number().finite().min(0).max(160).optional(),
  radiusMm: z.number().finite().min(600).max(5500).optional(),
  hasBackPanel: z.boolean().default(true),
  headerHeightMm: z.number().finite().min(0).max(700).optional(),
  frameColorHex: HexColorSchema.default('#1e2024'),
  shelfColorHex: HexColorSchema.default('#34363c'),
  shelfColorsHex: z.array(HexColorSchema).max(7).optional(),
  headerColorHex: HexColorSchema.optional(),
  ledUnderShelves: z.boolean().optional(),
});

const CounterKioskSchema = z.object({
  kind: z.literal('counter-kiosk'),
  style: z.enum(['rect', 'curved-arc', 'pill', 'fluted', 'sculpted']).default('rect'),
  widthMm: z.number().finite().min(650).max(4600).default(1600),
  depthMm: z.number().finite().min(420).max(1300).default(620),
  heightMm: z.number().finite().min(720).max(1250).default(1000),
  bodyColorHex: HexColorSchema.default('#4e4c44'),
  topColorHex: HexColorSchema.default('#dcd8d0'),
  accentBandHex: HexColorSchema.nullable().optional(),
  ledToeKick: z.boolean().optional(),
});

const SculptedMonolithSchema = z.object({
  kind: z.literal('sculpted-monolith'),
  outerDiameterMm: z.number().finite().min(320).max(3600).default(900),
  heightMm: z.number().finite().min(160).max(4500).default(900),
  tiers: z.number().int().min(1).max(4).default(2),
  colorHex: HexColorSchema.default('#8c7356'),
  topColorHex: HexColorSchema.optional(),
  ledRings: z.boolean().optional(),
  hasTree: z.boolean().optional(),
  treeHeightMm: z.number().finite().min(900).max(4800).optional(),
  foliageColorHex: HexColorSchema.optional(),
  foliageStyle: z.enum(['olive-canopy', 'cactus', 'shrub']).optional(),
});

const PostAndBeamSchema = z.object({
  kind: z.literal('post-and-beam'),
  widthMm: z.number().finite().min(400).max(9000).default(3000),
  depthMm: z.number().finite().min(400).max(9000).default(2400),
  heightMm: z.number().finite().min(1800).max(5600).default(2800),
  postSizeMm: z.number().finite().min(60).max(320).default(140),
  beamHeightMm: z.number().finite().min(120).max(600).default(280),
  postColorHex: HexColorSchema.default('#202226'),
  beamColorHex: HexColorSchema.default('#1c1d21'),
});

const ExtrudedSlabSchema = z.object({
  kind: z.literal('extruded-slab'),
  shape: z.enum(['rect', 'rounded-rect', 'circle']).default('rounded-rect'),
  widthMm: z.number().finite().min(400).max(14000).default(3600),
  depthMm: z.number().finite().min(400).max(12000).default(2800),
  thicknessMm: z.number().finite().min(40).max(420).default(180),
  colorHex: HexColorSchema.default('#dedad2'),
  perimeterLed: z.boolean().optional(),
});

const LinearArraySchema = z.object({
  kind: z.literal('linear-array'),
  mode: z.enum(['vertical-screen', 'overhead-baffles', 'sweeping-canopy']).default('vertical-screen'),
  spanMm: z.number().finite().min(500).max(8500).default(2000),
  depthMm: z.number().finite().min(60).max(4200).default(120),
  heightMm: z.number().finite().min(400).max(4200).default(2400),
  count: z.number().int().min(3).max(24).default(9),
  memberShape: z.enum(['rect', 'round']).default('rect'),
  waveAmplitudeMm: z.number().finite().min(0).max(800).optional(),
  colorHex: HexColorSchema.default('#9d7146'),
});

const LightFeatureSchema = z.object({
  kind: z.literal('light-feature'),
  form: z.enum(['ring', 'linear-bar', 'lightbox-panel', 'halo-disc', 'medallion']).default('lightbox-panel'),
  widthMm: z.number().finite().min(180).max(4200).default(900),
  heightMm: z.number().finite().min(80).max(2400).default(900),
  depthMm: z.number().finite().min(30).max(220).default(48),
  radiusMm: z.number().finite().min(160).max(2200).optional(),
  spokes: z.number().int().min(3).max(12).optional(),
  colorHex: HexColorSchema.default('#f5efe0'),
  frameColorHex: HexColorSchema.default('#1e2024'),
});

const BrandSignSchema = z.object({
  kind: z.literal('brand-sign'),
  text: z.string().min(1).max(28).default('BRAND'),
  letterHeightMm: z.number().finite().min(110).max(560).default(260),
  depthMm: z.number().finite().min(24).max(85).default(42),
  colorHex: HexColorSchema.default('#fff8ec'),
  emissive: z.boolean().optional(),
  mountOn: z.enum(['roof-front', 'wall-front', 'header']).default('roof-front'),
});

const SeatingGroupSchema = z.object({
  kind: z.literal('seating-group'),
  style: z.enum(['sofa', 'curved-banquette', 'armchair-pair']).default('sofa'),
  widthMm: z.number().finite().min(700).max(3400).default(1650),
  depthMm: z.number().finite().min(600).max(1200).default(820),
  heightMm: z.number().finite().min(700).max(960).default(780),
  colorHex: HexColorSchema.default('#ece7df'),
  baseColorHex: HexColorSchema.optional(),
});

export const BlueprintPrimitiveSchema = z.discriminatedUnion('kind', [
  RoofCanopySchema,
  HangingRingSchema,
  PartitionPanelSchema,
  ShelfRackSchema,
  CounterKioskSchema,
  SculptedMonolithSchema,
  PostAndBeamSchema,
  ExtrudedSlabSchema,
  LinearArraySchema,
  LightFeatureSchema,
  BrandSignSchema,
  SeatingGroupSchema,
]);

export const BlueprintModuleSchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(80).default('Booth Module'),
  bbox2d: BBox2DSchema.optional(),
  placement: z.object({
    xFrac: z.number().finite().min(-0.5).max(0.5).default(0),
    yFrac: z.number().finite().min(-0.5).max(0.5).default(0),
    yawDeg: z.number().finite().min(-180).max(180).default(0),
    verticalAnchor: z
      .enum(['on-floor', 'on-walls', 'suspended', 'on-top-of', 'mounted-front-of'])
      .default('on-floor'),
    anchorTargetId: z.string().max(40).optional(),
    zBottomFrac: z.number().finite().min(0).max(0.92).optional(),
  }),
  primitive: BlueprintPrimitiveSchema,
});

export const CadBoothBlueprintSchema = z.object({
  title: z.string().min(1).max(100).default('Exhibition Pavilion'),
  topology: z
    .enum(['open-island', 'sculpted-pavilion', 'canopy-pavilion', 'peninsula', 'inline-alcove'])
    .default('canopy-pavilion'),
  overallMm: z.object({
    W: z.number().finite().min(1600).max(16000).default(6000),
    D: z.number().finite().min(1400).max(14000).default(4800),
    H: z.number().finite().min(2200).max(6500).default(3600),
  }),
  floor: z
    .object({
      shape: z.enum(['rect', 'rounded-rect', 'circle', 'organic-lobed']).default('rect'),
      thicknessMm: z.number().finite().min(18).max(240).default(30),
      raisedPlinth: z.boolean().default(false),
      perimeterLed: z.boolean().default(false),
      ledColorHex: HexColorSchema.optional(),
      colorHex: HexColorSchema.default('#d8d0c2'),
      bbox2d: BBox2DSchema.optional(),
    })
    .default({
      shape: 'rect',
      thicknessMm: 30,
      raisedPlinth: false,
      perimeterLed: false,
      colorHex: '#d8d0c2',
    }),
  modules: z.array(BlueprintModuleSchema).min(1).max(18),
});

export type BlueprintPrimitive = z.infer<typeof BlueprintPrimitiveSchema>;
export type BlueprintModule = z.infer<typeof BlueprintModuleSchema>;
export type CadBoothBlueprint = z.infer<typeof CadBoothBlueprintSchema>;

export function hexToRgb01(hex?: string | null, fallback: Rgb01 = [0.76, 0.74, 0.7]): Rgb01 {
  if (!hex) return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    Math.max(0.03, Math.min(0.98, parseInt(clean.slice(0, 2), 16) / 255)),
    Math.max(0.03, Math.min(0.98, parseInt(clean.slice(2, 4), 16) / 255)),
    Math.max(0.03, Math.min(0.98, parseInt(clean.slice(4, 6), 16) / 255)),
  ];
}

// 100% shape-agnostic surveyor prompt — ZERO photo- or brand-specific examples!
export const CAD_BLUEPRINT_SYSTEM_PROMPT = `You are a principal exhibition architect acting as a 3D CAD surveyor. Inspect the photo carefully and return ONLY one strict valid JSON object (no markdown fences, no prose, no comments) describing the floor/plinth, true architectural topology, and 6 to 14 DISTINCT physical modules visible in the photo.

HUMAN-SCALE ESTIMATION:
- Standing person ≈ 1720 mm tall; reception desk ≈ 980..1050 mm; lounge sofa ≈ 780 mm; arched portal opening ≈ 2500..3100 mm; enclosed pavilion ≈ 3400..4600 mm tall; open-top expo hall stand with high suspended rings ≈ 4500..6000 mm tall.

TOPOLOGY OPTIONS (pick the one that ACTUALLY matches the photo):
- "sculpted-pavilion": organic clay/plaster/curved walls, arched portals, solid or organic roof canopy (often with oculus skylight or glowing plinth).
- "canopy-pavilion": rectilinear, timber, ribbed, or truss canopy/roof supported by walls, columns, or portal frames.
- "open-island": open-top expo stand with NO solid roof and NO enclosing perimeter walls (may have suspended hanging rings/drums floating in hall air).
- "peninsula": open on 3 sides with 1 main back feature wall.
- "inline-alcove": enclosed 2- or 3-sided recessed stall/boutique bay.

STRUCTURAL LOAD-PATH RULE (CRITICAL):
- If the photo shows a SOLID ROOF, ORGANIC CANOPY, or RIBBED CEILING:
  * Emit ONE "roof-canopy" module with verticalAnchor:"on-walls" (include "cutouts" for any circular skylight/oculus hole with rimLed:true!).
  * Emit thick load-bearing "partition-panel" walls, corner piers, or "arch-frame" portals spanning floor-to-roof so the roof is PHYSICALLY supported!
  * NEVER misclassify a roof oculus/skylight hole or a decorative wall medallion as a "hanging-ring"!
- Use "hanging-ring" (verticalAnchor:"suspended") ONLY for open-air suspended expo drums/rings visibly hanging in hall space with NO solid roof around them.

PRIMITIVE KINDS (use exact fields):
- "roof-canopy": {kind, shape:"flat-rect"|"rounded-rect"|"organic-lobed"|"circle", widthMm, depthMm, thicknessMm, cutouts?:[{shape:"circle"|"rect", offsetXFrac, offsetYFrac, radiusMm?, widthMm?, depthMm?, rimLed?}], colorHex, ledUnderside?, ledColorHex?}
- "partition-panel": {kind, form:"straight"|"curved-arc"|"cylinder-core"|"arch-frame", structuralRole?:"perimeter-wall"|"interior-partition", widthMm, thicknessMm, heightMm, radiusMm?, arcDeg?, frameThicknessMm?, openings?:[{shape:"rect"|"arch"|"circle", offsetXFrac?, widthMm, heightMm, zBottomMm?}], ledPerimeter?, ledColorHex?, headerFascia?:{heightMm, colorHex, ledStrip?}, framePosts?, colorHex}
- "hanging-ring": {kind, outerRadiusMm, thicknessMm, heightMm, arcDeg (360 full or 60..160 arc), colorHex, innerColorHex?, ledBottom?, ledTop?}
- "linear-array": {kind, mode:"vertical-screen"|"overhead-baffles"|"sweeping-canopy", spanMm, depthMm, heightMm, count, memberShape:"rect"|"round", waveAmplitudeMm?, colorHex}
- "counter-kiosk": {kind, style:"rect"|"curved-arc"|"pill"|"fluted"|"sculpted", widthMm, depthMm, heightMm, bodyColorHex, topColorHex, accentBandHex?, ledToeKick?}
- "shelf-rack": {kind, widthMm, depthMm, heightMm, shelfCount, curvedArcDeg?, radiusMm?, hasBackPanel?, headerHeightMm?, frameColorHex, shelfColorHex, shelfColorsHex?, headerColorHex?}
- "sculpted-monolith": {kind, outerDiameterMm, heightMm, tiers, colorHex, topColorHex?, ledRings?, hasTree?, treeHeightMm?, foliageColorHex?, foliageStyle?:"olive-canopy"|"cactus"|"shrub"}
- "seating-group": {kind, style:"sofa"|"curved-banquette"|"armchair-pair", widthMm, depthMm, heightMm, colorHex, baseColorHex?}
- "light-feature": {kind, form:"medallion"|"halo-disc"|"lightbox-panel"|"ring"|"linear-bar", widthMm, heightMm, depthMm, radiusMm?, spokes?, colorHex, frameColorHex}
- "brand-sign": {kind, text, letterHeightMm, depthMm, colorHex, emissive?, mountOn:"roof-front"|"wall-front"|"header"}
- "post-and-beam": {kind, widthMm, depthMm, heightMm, postSizeMm, beamHeightMm, postColorHex, beamColorHex}
- "extruded-slab": {kind, shape:"rect"|"rounded-rect"|"circle", widthMm, depthMm, thicknessMm, colorHex, perimeterLed?}

JSON OUTPUT FORMAT:
{
  "title": "Concise descriptive title",
  "topology": "one of the 5 topologies above",
  "overallMm": {"W": number, "D": number, "H": number},
  "floor": {"shape": "rect|rounded-rect|circle|organic-lobed", "thicknessMm": number, "raisedPlinth": boolean, "perimeterLed": boolean, "ledColorHex": "#rrggbb", "colorHex": "#rrggbb", "bbox2d": [x0,y0,x1,y1]},
  "modules": [
    {
      "id": "unique_snake_case_id",
      "label": "Short description",
      "bbox2d": [x0, y0, x1, y1],
      "placement": {"xFrac": -0.5..0.5, "yFrac": -0.5..0.5, "yawDeg": -180..180, "verticalAnchor": "on-floor|on-walls|suspended|on-top-of|mounted-front-of", "anchorTargetId": "optional_id", "zBottomFrac": 0..0.9},
      "primitive": { ... }
    }
  ]
}

COORDINATES & COLORS:
- Booth local frame: X = -0.5 (left) .. +0.5 (right); Y = -0.5 (front facing viewer) .. +0.5 (back).
- Include tight bbox2d [x0,y0,x1,y1] (normalized 0..1 or 0..1000) for every visible module and floor.
- Sample EXACT visible #rrggbb hex colors directly from the photo (do NOT invent colors or omit visible signage text, trees/planters, arch portals, vertical slat screens, medallions, seating, or glowing LED strips!).`;

function sanitizeId(raw: string, idx: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  return cleaned && !/^\d/.test(cleaned) ? cleaned : `mod_${idx + 1}`;
}

function sanitizeSignText(raw: unknown): string {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9 ._\-:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28);
  return cleaned || 'BRAND';
}

function normalizeHex(raw: unknown, fallback?: string): string | undefined {
  if (typeof raw !== 'string') return fallback;
  const s = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toLowerCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[0]}${s[0]}${s[1]}${s[1]}${s[2]}${s[2]}`.toLowerCase();
  }
  return fallback;
}

function clampNum(raw: unknown, lo: number, hi: number, fallback: number = lo): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function mapKindAlias(raw: unknown, hint = ''): string {
  const s = String(raw ?? '').toLowerCase().trim();
  const h = `${s} ${hint}`.toLowerCase();
  // Oculus / skylight cutouts always belong to roof-canopy.
  if (/oculus|skylight/.test(h)) return 'roof-canopy';
  // Explicit hanging/canopy/overhead ring phrases MUST match BEFORE generic /canopy/!
  if (/^(hanging-ring|hanging_ring)$/.test(s) || /hanging.?ring|suspended.?ring|overhead.?ring|canopy.?ring|sign.?ring|drum|accent.?arc/.test(h)) {
    return 'hanging-ring';
  }
  if (/^(roof-canopy|roof_canopy)$/.test(s) || /roof|canopy|ceiling/.test(s)) {
    if (/sweeping|ribbed|wave.?canopy/.test(h)) return 'linear-array';
    return 'roof-canopy';
  }
  if (/^(brand-sign|brand_sign)$/.test(s) || /brand.?sign|signage|letter|text3d|logo/.test(s)) return 'brand-sign';
  if (/^(seating-group|seating_group)$/.test(s) || /sofa|chair|seat|lounge|banquette|bench/.test(s)) return 'seating-group';
  if (/^(light-feature|light_feature)$/.test(s) || /medallion|emblem|halo.?disc|lightbox|light.?feature|led.?panel|sconce/.test(s)) return 'light-feature';
  if (/^(sculpted-monolith|sculpted_monolith)$/.test(s) || /tree|planter|cactus|plant|pedestal|monolith/.test(s)) return 'sculpted-monolith';
  if (/^(linear-array|linear_array)$/.test(s) || /slat|baffle|screen|ribbed|wave.?canopy|array/.test(s)) return 'linear-array';
  if (/^(counter-kiosk|counter_kiosk)$/.test(s) || /counter|reception|desk|kiosk|bar|table/.test(s)) return 'counter-kiosk';
  if (/^(shelf-rack|shelf_rack)$/.test(s) || /shelf|shelves|shelving|rack|display.?bay|merch/.test(s)) return 'shelf-rack';
  if (/^(post-and-beam|post_and_beam)$/.test(s) || /post.?and.?beam|truss|gantry/.test(s)) return 'post-and-beam';
  if (/^(partition-panel|partition_panel)$/.test(s) || /wall|partition|column|tower|core|portal|arch|panel|pier/.test(s)) return 'partition-panel';
  if (/\bring\b|\bhalo\b/.test(s)) return 'hanging-ring';
  if (/^(extruded-slab|extruded_slab)$/.test(s) || /slab|deck/.test(s)) return 'extruded-slab';
  // Secondary check against module label/id when kind is vague
  if (/medallion|emblem/.test(hint)) return 'light-feature';
  if (/tree|planter|cactus/.test(hint)) return 'sculpted-monolith';
  if (/sofa|chair|seat|lounge/.test(hint)) return 'seating-group';
  if (/sign|logo|text/.test(hint)) return 'brand-sign';
  if (/slat|baffle|screen/.test(hint)) return 'linear-array';
  if (/arch|portal|wall|pier/.test(hint)) return 'partition-panel';
  if (/counter|desk|reception/.test(hint)) return 'counter-kiosk';
  if (/shelf|rack/.test(hint)) return 'shelf-rack';
  return s || 'counter-kiosk';
}

export function normalizeRawBlueprint(obj: Record<string, unknown>): Record<string, unknown> {
  const rawOverall: Record<string, unknown> = Array.isArray(obj.overallMm)
    ? { W: obj.overallMm[0], D: obj.overallMm[1], H: obj.overallMm[2] }
    : obj.overallMm && typeof obj.overallMm === 'object'
      ? (obj.overallMm as Record<string, unknown>)
      : {};
  const overallMm = {
    W: clampNum(rawOverall.W ?? rawOverall.width ?? rawOverall.widthMm, 1600, 16000, 6400),
    D: clampNum(rawOverall.D ?? rawOverall.depth ?? rawOverall.depthMm, 1400, 14000, 5000),
    H: clampNum(rawOverall.H ?? rawOverall.height ?? rawOverall.heightMm, 2200, 6500, 3800),
  };

  const rawFloor = (obj.floor && typeof obj.floor === 'object'
    ? { ...(obj.floor as Record<string, unknown>) }
    : {}) as Record<string, unknown>;
  const floorShapeRaw = String(rawFloor.shape ?? 'rect');
  const floorShape = ['rect', 'rounded-rect', 'circle', 'organic-lobed'].includes(floorShapeRaw)
    ? floorShapeRaw
    : /organic|lobed|curved/.test(floorShapeRaw)
      ? 'organic-lobed'
      : 'rect';
  const floorHex = normalizeHex(rawFloor.colorHex, '#d8d0c2')!;
  const floorLedHex = normalizeHex(rawFloor.ledColorHex);
  const floor = {
    shape: floorShape,
    thicknessMm: clampNum(rawFloor.thicknessMm, 18, 240, rawFloor.raisedPlinth ? 120 : 30),
    raisedPlinth: Boolean(rawFloor.raisedPlinth),
    perimeterLed: Boolean(rawFloor.perimeterLed),
    ...(floorLedHex ? { ledColorHex: floorLedHex } : {}),
    colorHex: floorHex,
    ...(Array.isArray(rawFloor.bbox2d) && rawFloor.bbox2d.length === 4 ? { bbox2d: rawFloor.bbox2d.map(Number) } : {}),
  };

  const rawMods = Array.isArray(obj.modules) ? obj.modules : [];
  const seenIds = new Set<string>();
  const convertedOculi: Array<{
    offsetXFrac: number;
    offsetYFrac: number;
    radiusMm: number;
    rimLed: boolean;
  }> = [];

  const modules: Record<string, unknown>[] = [];
  for (let idx = 0; idx < Math.min(rawMods.length, 18); idx++) {
    const rec = (rawMods[idx] && typeof rawMods[idx] === 'object' ? rawMods[idx] : {}) as Record<string, unknown>;
    const labelStr = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim().slice(0, 80) : `Module ${idx + 1}`;
    const rawIdStr = String(rec.id ?? `mod_${idx + 1}`);
    const hintStr = `${rawIdStr} ${labelStr}`.toLowerCase();

    const pRaw = (rec.primitive && typeof rec.primitive === 'object'
      ? { ...(rec.primitive as Record<string, unknown>) }
      : { kind: 'counter-kiosk' }) as Record<string, unknown>;

    const rawPlace = (rec.placement && typeof rec.placement === 'object'
      ? { ...(rec.placement as Record<string, unknown>) }
      : {}) as Record<string, unknown>;

    // Convert misclassified roof oculus / skylight "hanging-ring" modules into a real roof cutout!
    const isOculusRing =
      /oculus|skylight/.test(hintStr) &&
      !/wall/.test(hintStr) &&
      (String(pRaw.kind ?? '').includes('ring') || String(pRaw.kind ?? '').includes('roof') || String(pRaw.kind ?? '').includes('light'));
    if (isOculusRing) {
      convertedOculi.push({
        offsetXFrac: clampNum(rawPlace.xFrac, -0.35, 0.35, 0),
        offsetYFrac: clampNum(rawPlace.yFrac, -0.35, 0.35, 0),
        radiusMm: clampNum(pRaw.outerRadiusMm ?? pRaw.radiusMm ?? (Number(pRaw.widthMm) / 2 || 780), 260, 1800, 780),
        rimLed: true,
      });
      continue;
    }

    let id = sanitizeId(rawIdStr, idx);
    while (seenIds.has(id)) id = `${id}_${idx + 1}`;
    seenIds.add(id);

    const kind = mapKindAlias(pRaw.kind, hintStr);
    const p: Record<string, unknown> = { ...pRaw, kind };

    for (const key of [
      'colorHex',
      'innerColorHex',
      'frameColorHex',
      'shelfColorHex',
      'headerColorHex',
      'bodyColorHex',
      'topColorHex',
      'accentBandHex',
      'postColorHex',
      'beamColorHex',
      'ledColorHex',
      'foliageColorHex',
      'baseColorHex',
    ]) {
      if (p[key] !== undefined && p[key] !== null) {
        const norm = normalizeHex(p[key]);
        if (norm) p[key] = norm;
        else delete p[key];
      }
    }
    if (Array.isArray(p.shelfColorsHex)) {
      p.shelfColorsHex = p.shelfColorsHex
        .map((s) => normalizeHex(s))
        .filter((s): s is string => Boolean(s))
        .slice(0, 7);
    }
    if (p.headerFascia && typeof p.headerFascia === 'object') {
      const hf = { ...(p.headerFascia as Record<string, unknown>) };
      hf.heightMm = clampNum(hf.heightMm, 140, 900, 340);
      hf.colorHex = normalizeHex(hf.colorHex, '#1b1c20')!;
      p.headerFascia = hf;
    }

    if (kind === 'roof-canopy') {
      if (!['flat-rect', 'rounded-rect', 'organic-lobed', 'circle'].includes(String(p.shape))) {
        p.shape = /organic|lobed|freeform|clay/.test(`${p.shape ?? ''} ${hintStr}`) ? 'organic-lobed' : 'rounded-rect';
      }
      p.widthMm = clampNum(p.widthMm, 1200, 16000, overallMm.W * 0.96);
      p.depthMm = clampNum(p.depthMm, 1000, 14000, overallMm.D * 0.96);
      p.thicknessMm = clampNum(p.thicknessMm, 120, 420, 240);
      if (Array.isArray(p.cutouts)) {
        p.cutouts = p.cutouts.slice(0, 3).map((co) => {
          const c = (co && typeof co === 'object' ? co : {}) as Record<string, unknown>;
          return {
            shape: c.shape === 'rect' ? 'rect' : 'circle',
            offsetXFrac: clampNum(c.offsetXFrac, -0.4, 0.4, 0),
            offsetYFrac: clampNum(c.offsetYFrac, -0.4, 0.4, 0),
            ...(c.radiusMm !== undefined ? { radiusMm: clampNum(c.radiusMm, 180, 2200, 750) } : {}),
            ...(c.widthMm !== undefined ? { widthMm: clampNum(c.widthMm, 300, 4000, 1200) } : {}),
            ...(c.depthMm !== undefined ? { depthMm: clampNum(c.depthMm, 300, 4000, 1200) } : {}),
            rimLed: c.rimLed !== false,
          };
        });
      }
    } else if (kind === 'hanging-ring') {
      p.outerRadiusMm = clampNum(p.outerRadiusMm, 350, 4500, 1800);
      p.thicknessMm = clampNum(p.thicknessMm, 48, 420, 110);
      p.heightMm = clampNum(p.heightMm, 160, 1600, 720);
      p.arcDeg = clampNum(p.arcDeg, 30, 360, 360);
    } else if (kind === 'partition-panel') {
      if (!['straight', 'curved-arc', 'cylinder-core', 'arch-frame'].includes(String(p.form))) {
        if (/arch|portal/.test(hintStr)) p.form = 'arch-frame';
        else if (/column|core|cyl/.test(hintStr)) p.form = 'cylinder-core';
        else if (/curve|organic|shell|arc/.test(hintStr)) p.form = 'curved-arc';
        else p.form = 'straight';
      }
      if (p.structuralRole !== 'perimeter-wall' && p.structuralRole !== 'interior-partition') {
        delete p.structuralRole;
      }
      p.widthMm = clampNum(p.widthMm, 350, 9000, 2400);
      p.thicknessMm = clampNum(p.thicknessMm, 45, 420, p.form === 'arch-frame' ? 220 : 180);
      p.heightMm = clampNum(p.heightMm, 700, 5200, 2600);
      if (p.radiusMm !== undefined) p.radiusMm = clampNum(p.radiusMm, 280, 5000, 1200);
      if (p.arcDeg !== undefined) p.arcDeg = clampNum(p.arcDeg, 25, 220, 95);
      if (p.frameThicknessMm !== undefined) p.frameThicknessMm = clampNum(p.frameThicknessMm, 100, 360, 200);
      if (Array.isArray(p.openings)) {
        p.openings = p.openings.slice(0, 3).map((op) => {
          const o = (op && typeof op === 'object' ? op : {}) as Record<string, unknown>;
          return {
            shape: o.shape === 'rect' || o.shape === 'circle' ? o.shape : 'arch',
            offsetXFrac: clampNum(o.offsetXFrac, -0.4, 0.4, 0),
            widthMm: clampNum(o.widthMm, 260, 4200, 1100),
            heightMm: clampNum(o.heightMm, 260, 3600, 2200),
            zBottomMm: clampNum(o.zBottomMm, 0, 3200, 0),
          };
        });
      }
    } else if (kind === 'shelf-rack') {
      p.widthMm = clampNum(p.widthMm, 600, 5200, 2200);
      p.depthMm = clampNum(p.depthMm, 260, 900, 440);
      p.heightMm = clampNum(p.heightMm, 1000, 3600, 2400);
      p.shelfCount = Math.round(clampNum(p.shelfCount, 2, 7, 4));
      if (p.curvedArcDeg !== undefined) p.curvedArcDeg = clampNum(p.curvedArcDeg, 0, 160, 0);
      if (p.radiusMm !== undefined) p.radiusMm = clampNum(p.radiusMm, 600, 5500, 1600);
      if (p.headerHeightMm !== undefined) p.headerHeightMm = clampNum(p.headerHeightMm, 0, 700, 280);
    } else if (kind === 'counter-kiosk') {
      if (!['rect', 'curved-arc', 'pill', 'fluted', 'sculpted'].includes(String(p.style))) {
        if (/sculpt|organic|clay/.test(hintStr)) p.style = 'sculpted';
        else if (/curve|arc/.test(hintStr)) p.style = 'curved-arc';
        else if (/flut|rib/.test(hintStr)) p.style = 'fluted';
        else if (/pill|oval|round/.test(hintStr)) p.style = 'pill';
        else p.style = 'rect';
      }
      p.widthMm = clampNum(p.widthMm, 650, 4600, 1600);
      p.depthMm = clampNum(p.depthMm, 420, 1300, 620);
      p.heightMm = clampNum(p.heightMm, 720, 1250, 1000);
    } else if (kind === 'sculpted-monolith') {
      p.outerDiameterMm = clampNum(p.outerDiameterMm, 320, 3600, 1100);
      p.heightMm = clampNum(p.heightMm, 160, 4500, /tree|planter/.test(hintStr) ? 580 : 900);
      p.tiers = Math.round(clampNum(p.tiers, 1, 4, 2));
      if (p.hasTree === undefined && /tree|olive|cactus|plant/.test(hintStr)) p.hasTree = true;
      if (p.treeHeightMm !== undefined) p.treeHeightMm = clampNum(p.treeHeightMm, 900, 4800, 2800);
      if (p.foliageStyle !== undefined && !['olive-canopy', 'cactus', 'shrub'].includes(String(p.foliageStyle))) {
        p.foliageStyle = /cactus/.test(hintStr) ? 'cactus' : /shrub/.test(hintStr) ? 'shrub' : 'olive-canopy';
      }
    } else if (kind === 'post-and-beam') {
      p.widthMm = clampNum(p.widthMm, 400, 9000, 3000);
      p.depthMm = clampNum(p.depthMm, 400, 9000, 2400);
      p.heightMm = clampNum(p.heightMm, 1800, 5600, 2800);
      p.postSizeMm = clampNum(p.postSizeMm, 60, 320, 140);
      p.beamHeightMm = clampNum(p.beamHeightMm, 120, 600, 280);
    } else if (kind === 'extruded-slab') {
      p.widthMm = clampNum(p.widthMm, 400, 14000, 3600);
      p.depthMm = clampNum(p.depthMm, 400, 12000, 2800);
      p.thicknessMm = clampNum(p.thicknessMm, 40, 420, 180);
    } else if (kind === 'linear-array') {
      if (!['vertical-screen', 'overhead-baffles', 'sweeping-canopy'].includes(String(p.mode))) {
        p.mode = /sweep|rib|wave|canopy/.test(hintStr)
          ? 'sweeping-canopy'
          : /baffle|ceiling|overhead/.test(hintStr)
            ? 'overhead-baffles'
            : 'vertical-screen';
      }
      p.spanMm = clampNum(p.spanMm, 500, 8500, 2000);
      p.depthMm = clampNum(p.depthMm, 60, 4200, p.mode === 'vertical-screen' ? 120 : 1800);
      p.heightMm = clampNum(p.heightMm, 400, 4200, 2400);
      p.count = Math.round(clampNum(p.count, 3, 24, 9));
      if (p.waveAmplitudeMm !== undefined) p.waveAmplitudeMm = clampNum(p.waveAmplitudeMm, 0, 800, 240);
    } else if (kind === 'light-feature') {
      if (!['ring', 'linear-bar', 'lightbox-panel', 'halo-disc', 'medallion'].includes(String(p.form))) {
        p.form = /medallion|emblem|spoke/.test(hintStr)
          ? 'medallion'
          : /halo/.test(hintStr)
            ? 'halo-disc'
            : /ring/.test(hintStr)
              ? 'ring'
              : /linear|bar|strip/.test(hintStr)
                ? 'linear-bar'
                : 'lightbox-panel';
      }
      p.widthMm = clampNum(p.widthMm, 180, 4200, 900);
      p.heightMm = clampNum(p.heightMm, 80, 2400, 900);
      p.depthMm = clampNum(p.depthMm, 30, 220, 48);
      if (p.radiusMm !== undefined) p.radiusMm = clampNum(p.radiusMm, 160, 2200, 480);
      if (p.spokes !== undefined) p.spokes = Math.round(clampNum(p.spokes, 3, 12, 6));
    } else if (kind === 'brand-sign') {
      p.text = sanitizeSignText(p.text ?? labelStr);
      p.letterHeightMm = clampNum(p.letterHeightMm, 110, 560, 260);
      p.depthMm = clampNum(p.depthMm, 24, 85, 42);
      p.colorHex = normalizeHex(p.colorHex, '#fff8ec')!;
      if (!['roof-front', 'wall-front', 'header'].includes(String(p.mountOn))) p.mountOn = 'roof-front';
    } else if (kind === 'seating-group') {
      if (!['sofa', 'curved-banquette', 'armchair-pair'].includes(String(p.style))) p.style = 'sofa';
      p.widthMm = clampNum(p.widthMm, 700, 3400, 1650);
      p.depthMm = clampNum(p.depthMm, 600, 1200, 820);
      p.heightMm = clampNum(p.heightMm, 700, 960, 780);
      p.colorHex = normalizeHex(p.colorHex, '#ece7df')!;
    }

    const validAnchors = ['on-floor', 'on-walls', 'suspended', 'on-top-of', 'mounted-front-of'];
    const vAnchor = validAnchors.includes(String(rawPlace.verticalAnchor))
      ? String(rawPlace.verticalAnchor)
      : kind === 'roof-canopy'
        ? 'on-walls'
        : kind === 'hanging-ring'
          ? 'suspended'
          : kind === 'brand-sign' || (kind === 'light-feature' && (p.form === 'medallion' || p.form === 'halo-disc'))
            ? 'mounted-front-of'
            : 'on-floor';

    const placement = {
      xFrac: clampNum(rawPlace.xFrac, -0.5, 0.5, 0),
      yFrac: clampNum(rawPlace.yFrac, -0.5, 0.5, 0),
      yawDeg: clampNum(rawPlace.yawDeg, -180, 180, 0),
      verticalAnchor: vAnchor,
      ...(typeof rawPlace.anchorTargetId === 'string' && rawPlace.anchorTargetId.trim()
        ? { anchorTargetId: sanitizeId(rawPlace.anchorTargetId, idx) }
        : {}),
      ...(rawPlace.zBottomFrac !== undefined ? { zBottomFrac: clampNum(rawPlace.zBottomFrac, 0, 0.92, 0.65) } : {}),
    };

    const bbox2d =
      Array.isArray(rec.bbox2d) && rec.bbox2d.length === 4
        ? (rec.bbox2d.map((v) => Number(v)) as [number, number, number, number])
        : undefined;

    modules.push({
      id,
      label: labelStr,
      ...(bbox2d && bbox2d.every((n) => Number.isFinite(n)) ? { bbox2d } : {}),
      placement,
      primitive: p,
    });
  }

  // Attach any rescued oculus ring(s) to the roof-canopy as real circular cutouts
  const roofMod = modules.find((m) => (m.primitive as Record<string, unknown>)?.kind === 'roof-canopy');
  if (convertedOculi.length > 0 && roofMod) {
    const rp = roofMod.primitive as Record<string, unknown>;
    const existing = Array.isArray(rp.cutouts) ? (rp.cutouts as unknown[]) : [];
    rp.cutouts = [
      ...existing,
      ...convertedOculi.map((oc) => ({ shape: 'circle', ...oc })),
    ].slice(0, 3);
  }

  // Normalize topology — infer neutrally from modules when omitted or legacy
  const rawTopo = String(obj.topology ?? '').toLowerCase();
  const mappedTopo = rawTopo === 'sculpted-shell' ? 'sculpted-pavilion' : rawTopo;
  const validTopos = ['open-island', 'sculpted-pavilion', 'canopy-pavilion', 'peninsula', 'inline-alcove'];
  let topology = validTopos.includes(mappedTopo) ? mappedTopo : '';
  if (!topology) {
    const hasRoof = modules.some((m) => (m.primitive as Record<string, unknown>).kind === 'roof-canopy');
    const hasOrganicOrArch = modules.some((m) => {
      const prim = m.primitive as Record<string, unknown>;
      return prim.shape === 'organic-lobed' || prim.form === 'arch-frame' || prim.style === 'sculpted';
    });
    const hasHangingRing = modules.some((m) => (m.primitive as Record<string, unknown>).kind === 'hanging-ring');
    if (hasRoof && (hasOrganicOrArch || floor.shape === 'organic-lobed')) topology = 'sculpted-pavilion';
    else if (hasRoof) topology = 'canopy-pavilion';
    else if (hasHangingRing) topology = 'open-island';
    else topology = 'inline-alcove';
  }

  return {
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 100) : 'Exhibition Pavilion',
    topology,
    overallMm,
    floor,
    modules,
  };
}

export const ArchitecturalSurveySchema = z.object({
  title: z.string().min(1).max(100).default('Exhibition Booth'),
  hasSolidRoof: z.boolean().default(false),
  hasEnclosingWalls: z.boolean().default(false),
  architectureStyle: z
    .enum(['organic-sculpted', 'rectilinear-modern', 'timber-ribbed', 'open-expo-island'])
    .default('rectilinear-modern'),
  overallMm: z
    .object({
      W: z.number().finite().min(1600).max(16000).default(7200),
      D: z.number().finite().min(1400).max(14000).default(5600),
      H: z.number().finite().min(2400).max(6500).default(4000),
    })
    .default({ W: 7200, D: 5600, H: 4000 }),
  floor: z
    .object({
      style: z.enum(['flat-carpet', 'raised-rect-plinth', 'raised-organic-plinth']).default('flat-carpet'),
      colorHex: HexColorSchema.default('#ded4c4'),
      perimeterLed: z.boolean().default(false),
      bbox2d: BBox2DSchema.optional(),
    })
    .default({ style: 'flat-carpet', colorHex: '#ded4c4', perimeterLed: false }),
  overhead: z
    .object({
      kind: z
        .enum(['none', 'solid-organic-roof', 'solid-flat-roof', 'ribbed-wave-canopy', 'hanging-rings', 'truss-gantry'])
        .default('none'),
      colorHex: HexColorSchema.default('#ded4c4'),
      secondaryColorHex: HexColorSchema.optional(),
      hasOculusCutout: z.boolean().optional(),
      oculusRimLed: z.boolean().optional(),
      ringCount: z.number().int().min(0).max(3).optional(),
      hasAccentArc: z.boolean().optional(),
      accentArcHex: HexColorSchema.optional(),
      bbox2d: BBox2DSchema.optional(),
    })
    .default({ kind: 'none', colorHex: '#ded4c4' }),
  perimeterElements: z
    .array(
      z.object({
        side: z
          .enum(['back', 'left', 'right', 'back-left', 'back-right', 'front-left', 'front-right', 'center-core'])
          .default('back'),
        kind: z
          .enum([
            'curved-wall',
            'straight-wall',
            'arch-portal',
            'timber-slat-screen',
            'cylinder-column',
            'curved-kiosk-partition',
            'curved-shelf-bay',
          ])
          .default('straight-wall'),
        colorHex: HexColorSchema.default('#d8d0c4'),
        headerColorHex: HexColorSchema.optional(),
        shelfColorsHex: z.array(HexColorSchema).max(7).optional(),
        hasGlowingArchLed: z.boolean().optional(),
        hasMedallionOnFront: z.boolean().optional(),
        bbox2d: BBox2DSchema.optional(),
      }),
    )
    .max(6)
    .default([]),
  interiorItems: z
    .array(
      z.object({
        zone: z
          .enum(['center', 'front-left', 'front-center', 'front-right', 'mid-left', 'mid-right', 'back-left', 'back-right'])
          .default('center'),
        kind: z
          .enum([
            'tree-planter',
            'cactus-planter',
            'sculpted-counter',
            'curved-counter',
            'rect-counter',
            'fluted-counter',
            'lounge-sofa',
            'shelf-rack',
            'pedestal',
          ])
          .default('rect-counter'),
        colorHex: HexColorSchema.default('#cfc6b8'),
        topColorHex: HexColorSchema.optional(),
        foliageColorHex: HexColorSchema.optional(),
        ledBase: z.boolean().optional(),
        bbox2d: BBox2DSchema.optional(),
      }),
    )
    .max(5)
    .default([]),
  brandSign: z
    .object({
      text: z.string().max(48).default(''),
      position: z
        .enum(['roof-front-left', 'roof-front-center', 'roof-front-right', 'wall-front', 'none'])
        .default('none'),
      colorHex: HexColorSchema.optional(),
    })
    .default({ text: '', position: 'none' }),
});

export type ArchitecturalSurvey = z.infer<typeof ArchitecturalSurveySchema>;

// Compact, slot-based, 100% photo-agnostic prompt — NO concrete numbers or hex examples to prevent echoing!
export const ARCHITECTURAL_SURVEY_PROMPT = `You are a principal exhibition architect surveying a booth or pavilion photo for 3D CAD reconstruction.
Return ONLY one compact valid JSON object (no prose, no markdown, no duplicate entries).

CRITICAL DISTINCTIONS:
1. Solid roof vs Suspended open-air hanging rings:
   - If the structure has a SOLID ROOF, ORGANIC CANOPY, or RIBBED CANOPY resting on walls/arches/columns -> hasSolidRoof: true, overhead.kind: "solid-organic-roof" | "solid-flat-roof" | "ribbed-wave-canopy". If there is a circular skylight hole cut through the solid roof, set hasOculusCutout: true, oculusRimLed: true (NEVER call a roof skylight "hanging-rings"!).
   - If it is an OPEN-TOP expo island with NO solid roof and circular drums/rings suspended in open hall air -> hasSolidRoof: false, hasEnclosingWalls: false, architectureStyle: "open-expo-island", overhead.kind: "hanging-rings", ringCount: 1..3.
2. Assign each visible element to its TRUE viewer-perspective side/zone (left = viewer's left, right = viewer's right, back = rear wall, front = nearest viewer). No repeats!
3. Set hasMedallionOnFront: true ONLY when a circular glowing decorative emblem is visibly mounted on a solid back wall.
4. Set brandSign.text to ONLY the short primary brand name visible on the solid roof fascia or back wall (1..16 chars), or "" if none.
5. Sample exact visible #rrggbb hex colors directly from the photo (foliage/trees/cacti MUST be real sampled green hex; floor MUST match floor surface, NOT foliage!).

SCHEMA (replace placeholders with actual observations from the photo):
{
  "title": "<short title>",
  "hasSolidRoof": <boolean>,
  "hasEnclosingWalls": <boolean>,
  "architectureStyle": "organic-sculpted | rectilinear-modern | timber-ribbed | open-expo-island",
  "overallMm": {"W": <mm>, "D": <mm>, "H": <mm>},
  "floor": {"style": "flat-carpet | raised-rect-plinth | raised-organic-plinth", "colorHex": "#rrggbb", "perimeterLed": <boolean>, "bbox2d": [<x0>,<y0>,<x1>,<y1>]},
  "overhead": {"kind": "none | solid-organic-roof | solid-flat-roof | ribbed-wave-canopy | hanging-rings | truss-gantry", "colorHex": "#rrggbb", "secondaryColorHex": "#rrggbb", "hasOculusCutout": <boolean>, "oculusRimLed": <boolean>, "ringCount": <0..3>, "hasAccentArc": <boolean>, "accentArcHex": "#rrggbb", "bbox2d": [<x0>,<y0>,<x1>,<y1>]},
  "perimeterElements": [
    {"side": "back | left | right | back-left | back-right | front-left | front-right | center-core", "kind": "curved-wall | straight-wall | arch-portal | timber-slat-screen | cylinder-column | curved-kiosk-partition | curved-shelf-bay", "colorHex": "#rrggbb", "headerColorHex": "#rrggbb", "shelfColorsHex": [], "hasGlowingArchLed": <boolean>, "hasMedallionOnFront": <boolean>, "bbox2d": [<x0>,<y0>,<x1>,<y1>]}
  ],
  "interiorItems": [
    {"zone": "center | front-left | front-center | front-right | mid-left | mid-right | back-left | back-right", "kind": "tree-planter | cactus-planter | sculpted-counter | curved-counter | rect-counter | fluted-counter | lounge-sofa | shelf-rack | pedestal", "colorHex": "#rrggbb", "topColorHex": "#rrggbb", "foliageColorHex": "#rrggbb", "ledBase": <boolean>, "bbox2d": [<x0>,<y0>,<x1>,<y1>]}
  ],
  "brandSign": {"text": "<short brand or empty>", "position": "roof-front-left | roof-front-center | roof-front-right | wall-front | none", "colorHex": "#rrggbb"}
}
Keep perimeterElements <= 6 and interiorItems <= 5. Estimate bbox2d in normalized 0..1000 image coordinates.`;

function isSaturatedGreenHex(hex: string): boolean {
  const [r, g, b] = hexToRgb01(hex, [0.8, 0.8, 0.8]);
  return g > r + 0.06 && g > b + 0.06;
}

function normalizeSurveyRaw(obj: Record<string, unknown>): Record<string, unknown> {
  const out = { ...obj };
  const rawOv = (obj.overallMm && typeof obj.overallMm === 'object' ? obj.overallMm : {}) as Record<string, unknown>;
  out.overallMm = {
    W: clampNum(rawOv.W, 1600, 16000, 7200),
    D: clampNum(rawOv.D, 1400, 14000, 5600),
    H: clampNum(rawOv.H, 2400, 6500, 4000),
  };
  if (obj.floor && typeof obj.floor === 'object') {
    const fl = { ...(obj.floor as Record<string, unknown>) };
    fl.colorHex = normalizeHex(fl.colorHex, '#ded4c4')!;
    if (!['flat-carpet', 'raised-rect-plinth', 'raised-organic-plinth'].includes(String(fl.style))) {
      fl.style = /organic/.test(String(fl.style ?? '')) ? 'raised-organic-plinth' : /raised|plinth/.test(String(fl.style ?? '')) ? 'raised-rect-plinth' : 'flat-carpet';
    }
    out.floor = fl;
  }
  if (obj.overhead && typeof obj.overhead === 'object') {
    const ov = { ...(obj.overhead as Record<string, unknown>) };
    ov.colorHex = normalizeHex(ov.colorHex, '#ded4c4')!;
    if (ov.secondaryColorHex !== undefined) {
      const h = normalizeHex(ov.secondaryColorHex);
      if (h) ov.secondaryColorHex = h;
      else delete ov.secondaryColorHex;
    }
    if (ov.accentArcHex !== undefined) {
      const h = normalizeHex(ov.accentArcHex);
      if (h) ov.accentArcHex = h;
      else delete ov.accentArcHex;
    }
    if (ov.ringCount !== undefined) ov.ringCount = Math.round(clampNum(ov.ringCount, 0, 3, 2));
    if (!['none', 'solid-organic-roof', 'solid-flat-roof', 'ribbed-wave-canopy', 'hanging-rings', 'truss-gantry'].includes(String(ov.kind))) {
      const ks = String(ov.kind ?? '').toLowerCase();
      ov.kind = /ring/.test(ks) ? 'hanging-rings' : /rib|wave/.test(ks) ? 'ribbed-wave-canopy' : /organic/.test(ks) ? 'solid-organic-roof' : /roof|canopy/.test(ks) ? 'solid-flat-roof' : /truss|gantry/.test(ks) ? 'truss-gantry' : 'none';
    }
    out.overhead = ov;
  }
  if (Array.isArray(obj.perimeterElements)) {
    out.perimeterElements = obj.perimeterElements.slice(0, 6).map((item) => {
      const e = (item && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : {}) as Record<string, unknown>;
      e.colorHex = normalizeHex(e.colorHex, '#d8d0c4')!;
      if (e.headerColorHex !== undefined) {
        const h = normalizeHex(e.headerColorHex);
        if (h) e.headerColorHex = h;
        else delete e.headerColorHex;
      }
      if (Array.isArray(e.shelfColorsHex)) {
        e.shelfColorsHex = e.shelfColorsHex.map((s) => normalizeHex(s)).filter((s): s is string => Boolean(s)).slice(0, 7);
      }
      if (!['back', 'left', 'right', 'back-left', 'back-right', 'front-left', 'front-right', 'center-core'].includes(String(e.side))) {
        e.side = 'back';
      }
      if (!['curved-wall', 'straight-wall', 'arch-portal', 'timber-slat-screen', 'cylinder-column', 'curved-kiosk-partition', 'curved-shelf-bay'].includes(String(e.kind))) {
        const ks = String(e.kind ?? '').toLowerCase();
        e.kind = /arch|portal/.test(ks) ? 'arch-portal' : /slat|screen/.test(ks) ? 'timber-slat-screen' : /cyl|col/.test(ks) ? 'cylinder-column' : /shelf|bay/.test(ks) ? 'curved-shelf-bay' : /kiosk/.test(ks) ? 'curved-kiosk-partition' : /curve/.test(ks) ? 'curved-wall' : 'straight-wall';
      }
      return e;
    });
  }
  if (Array.isArray(obj.interiorItems)) {
    out.interiorItems = obj.interiorItems.slice(0, 5).map((item) => {
      const it = (item && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : {}) as Record<string, unknown>;
      it.colorHex = normalizeHex(it.colorHex, '#cfc6b8')!;
      for (const k of ['topColorHex', 'foliageColorHex']) {
        if (it[k] !== undefined) {
          const h = normalizeHex(it[k]);
          if (h) it[k] = h;
          else delete it[k];
        }
      }
      if (!['center', 'front-left', 'front-center', 'front-right', 'mid-left', 'mid-right', 'back-left', 'back-right'].includes(String(it.zone))) {
        it.zone = 'center';
      }
      if (!['tree-planter', 'cactus-planter', 'sculpted-counter', 'curved-counter', 'rect-counter', 'fluted-counter', 'lounge-sofa', 'shelf-rack', 'pedestal'].includes(String(it.kind))) {
        const ks = String(it.kind ?? '').toLowerCase();
        it.kind = /tree/.test(ks) ? 'tree-planter' : /cactus/.test(ks) ? 'cactus-planter' : /sofa|seat/.test(ks) ? 'lounge-sofa' : /shelf|rack/.test(ks) ? 'shelf-rack' : /pedestal/.test(ks) ? 'pedestal' : /sculpt/.test(ks) ? 'sculpted-counter' : /curve/.test(ks) ? 'curved-counter' : /flut/.test(ks) ? 'fluted-counter' : 'rect-counter';
      }
      return it;
    });
  }
  if (obj.brandSign && typeof obj.brandSign === 'object') {
    const bs = { ...(obj.brandSign as Record<string, unknown>) };
    bs.text = typeof bs.text === 'string' ? bs.text.trim().slice(0, 48) : '';
    if (bs.colorHex !== undefined) {
      const h = normalizeHex(bs.colorHex);
      if (h) bs.colorHex = h;
      else delete bs.colorHex;
    }
    if (!['roof-front-left', 'roof-front-center', 'roof-front-right', 'wall-front', 'none'].includes(String(bs.position))) {
      bs.position = bs.text ? 'roof-front-left' : 'none';
    }
    out.brandSign = bs;
  }
  if (!['organic-sculpted', 'rectilinear-modern', 'timber-ribbed', 'open-expo-island'].includes(String(out.architectureStyle))) {
    out.architectureStyle = out.hasSolidRoof ? 'rectilinear-modern' : 'open-expo-island';
  }
  return out;
}

/**
 * Deterministically converts a compact semantic `ArchitecturalSurvey` into a
 * spatially-spread, zero-cluster, zero-duplicate `CadBoothBlueprint`!
 */
export function surveyToCadBlueprint(rawInput: Record<string, unknown>): CadBoothBlueprint {
  const s = ArchitecturalSurveySchema.parse(normalizeSurveyRaw(rawInput));
  const isHangingOpen = s.overhead.kind === 'hanging-rings' || (s.architectureStyle === 'open-expo-island' && !s.hasSolidRoof);
  const hasSolidRoof =
    !isHangingOpen && (s.overhead.kind === 'solid-organic-roof' || s.overhead.kind === 'solid-flat-roof' || s.hasSolidRoof);

  // Smart realistic scale normalization
  let W = Math.round(s.overallMm.W);
  let D = Math.round(s.overallMm.D);
  let H = Math.round(s.overallMm.H);
  if (isHangingOpen) {
    W = Math.round(clampNum(W < 7600 ? 8600 : W, 7200, 14000));
    D = Math.round(clampNum(D < 5800 ? 6600 : D, 5600, 12000));
    H = Math.round(clampNum(H < 4800 ? 5400 : H, 4800, 6200));
  } else if (hasSolidRoof) {
    W = Math.round(clampNum(W, 4800, 11000));
    D = Math.round(clampNum(D, 4000, 8500));
    H = Math.round(clampNum(H, 3400, 4800));
  }

  // Floor normalization + foliage-bleed color guard
  let floorHex = s.floor.colorHex;
  if (s.architectureStyle === 'organic-sculpted' && isSaturatedGreenHex(floorHex)) {
    floorHex = !isSaturatedGreenHex(s.overhead.colorHex) ? s.overhead.colorHex : '#ded4c4';
  }
  const hasAnyGlow =
    s.floor.perimeterLed || Boolean(s.overhead.oculusRimLed) || s.perimeterElements.some((e) => e.hasGlowingArchLed);
  const floorShape = isHangingOpen
    ? 'rect'
    : s.floor.style === 'raised-organic-plinth' || s.architectureStyle === 'organic-sculpted'
      ? 'organic-lobed'
      : s.floor.style === 'raised-rect-plinth'
        ? 'rounded-rect'
        : 'rect';
  const raisedPlinth = !isHangingOpen && (s.floor.style !== 'flat-carpet' || s.architectureStyle === 'organic-sculpted');
  const floorThicknessMm = raisedPlinth ? 140 : Math.max(28, Math.ceil(Math.max(W, D) / 145));

  const topology: CadBoothBlueprint['topology'] = isHangingOpen
    ? 'open-island'
    : s.overhead.kind === 'solid-organic-roof' || s.architectureStyle === 'organic-sculpted'
      ? 'sculpted-pavilion'
      : hasSolidRoof || s.overhead.kind === 'ribbed-wave-canopy' || s.overhead.kind === 'truss-gantry'
        ? 'canopy-pavilion'
        : 'inline-alcove';

  const modules: BlueprintModule[] = [];
  const usedIds = new Set<string>();
  const uniq = (raw: string) => {
    const base = sanitizeId(raw, modules.length);
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    let k = 2;
    while (usedIds.has(`${base}_${k}`)) k++;
    usedIds.add(`${base}_${k}`);
    return `${base}_${k}`;
  };

  // 1. Overhead
  if (s.overhead.kind === 'solid-organic-roof' || s.overhead.kind === 'solid-flat-roof') {
    const hasOculus = Boolean(s.overhead.hasOculusCutout);
    const roofShape = s.overhead.kind === 'solid-organic-roof' ? 'organic-lobed' : 'rounded-rect';
    modules.push({
      id: uniq('main_roof'),
      label: hasOculus ? 'Canopy Roof with Oculus' : 'Canopy Roof',
      bbox2d: s.overhead.bbox2d,
      placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'on-walls' },
      primitive: {
        kind: 'roof-canopy',
        shape: roofShape,
        widthMm: Math.round(W * 0.96),
        depthMm: Math.round(D * 0.96),
        thicknessMm: 250,
        ...(hasOculus
          ? {
              cutouts: [
                {
                  shape: 'circle' as const,
                  offsetXFrac: 0,
                  offsetYFrac: -0.02,
                  radiusMm: Math.round(clampNum(Math.min(W, D) * 0.145, 520, 1100)),
                  rimLed: s.overhead.oculusRimLed !== false,
                },
              ],
            }
          : {}),
        colorHex: s.overhead.colorHex,
        ledColorHex: '#ffebbf',
      },
    });
  } else if (s.overhead.kind === 'ribbed-wave-canopy') {
    modules.push({
      id: uniq('wave_canopy'),
      label: 'Sweeping Ribbed Canopy',
      bbox2d: s.overhead.bbox2d,
      placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'on-walls' },
      primitive: {
        kind: 'linear-array',
        mode: 'sweeping-canopy',
        spanMm: Math.round(W * 0.9),
        depthMm: Math.round(D * 0.86),
        heightMm: 640,
        count: 9,
        memberShape: 'rect',
        waveAmplitudeMm: 320,
        colorHex: s.overhead.colorHex,
      },
    });
  } else if (isHangingOpen) {
    const rCount = Math.max(1, Math.min(3, s.overhead.ringCount || 2));
    const outerR = Math.round(Math.min(W, D) * 0.3);
    modules.push({
      id: uniq('outer_ring'),
      label: 'Outer Hanging Ring',
      bbox2d: s.overhead.bbox2d,
      placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'suspended', zBottomFrac: 0.72 },
      primitive: {
        kind: 'hanging-ring',
        outerRadiusMm: outerR,
        thicknessMm: 120,
        heightMm: 920,
        arcDeg: 360,
        colorHex: s.overhead.colorHex,
        innerColorHex: s.overhead.secondaryColorHex ?? '#e8e2d8',
        ledBottom: true,
      },
    });
    if (rCount >= 2) {
      modules.push({
        id: uniq('inner_ring'),
        label: 'Inner Hanging Ring',
        placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'suspended', zBottomFrac: 0.56 },
        primitive: {
          kind: 'hanging-ring',
          outerRadiusMm: Math.round(outerR * 0.71),
          thicknessMm: 95,
          heightMm: 560,
          arcDeg: 360,
          colorHex: s.overhead.secondaryColorHex ?? '#c8b08a',
          ledBottom: false,
        },
      });
    }
    if (s.overhead.hasAccentArc) {
      modules.push({
        id: uniq('accent_arc'),
        label: 'Curved Accent Arc',
        placement: { xFrac: 0.24, yFrac: 0.06, yawDeg: 135, verticalAnchor: 'suspended', zBottomFrac: 0.6 },
        primitive: {
          kind: 'hanging-ring',
          outerRadiusMm: Math.round(outerR * 0.56),
          thicknessMm: 78,
          heightMm: 360,
          arcDeg: 85,
          colorHex: s.overhead.accentArcHex ?? '#1b6f7a',
          ledBottom: false,
        },
      });
    }
  } else if (s.overhead.kind === 'truss-gantry') {
    modules.push({
      id: uniq('truss_frame'),
      label: 'Structural Truss Gantry',
      bbox2d: s.overhead.bbox2d,
      placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'on-floor' },
      primitive: {
        kind: 'post-and-beam',
        widthMm: Math.round(W * 0.88),
        depthMm: Math.round(D * 0.84),
        heightMm: Math.round(H * 0.9),
        postSizeMm: 160,
        beamHeightMm: 300,
        postColorHex: s.overhead.colorHex,
        beamColorHex: s.overhead.colorHex,
      },
    });
  }

  // 2. Perimeter Elements — deduplicated strictly per side slot (eliminates wall sandwiching!)
  const sideSlots: Record<string, { xFrac: number; yFrac: number; yawDeg: number }> = {
    back: { xFrac: 0, yFrac: 0.36, yawDeg: 0 },
    'back-left': { xFrac: -0.25, yFrac: 0.32, yawDeg: hasSolidRoof ? 0 : -18 },
    'back-right': { xFrac: 0.25, yFrac: 0.32, yawDeg: hasSolidRoof ? 0 : 18 },
    left: { xFrac: hasSolidRoof ? -0.38 : -0.3, yFrac: hasSolidRoof ? 0 : -0.04, yawDeg: hasSolidRoof ? 90 : -38 },
    right: { xFrac: hasSolidRoof ? 0.38 : 0.3, yFrac: hasSolidRoof ? 0 : -0.04, yawDeg: hasSolidRoof ? -90 : 38 },
    'front-left': { xFrac: -0.3, yFrac: -0.2, yawDeg: -32 },
    'front-right': { xFrac: 0.3, yFrac: -0.2, yawDeg: 32 },
    'center-core': { xFrac: 0, yFrac: 0.04, yawDeg: 0 },
  };
  const usedSides = new Set<string>();
  let medallionAdded = false;
  let hasBackSolidWall = false;

  for (const el of s.perimeterElements) {
    if (usedSides.has(el.side)) continue;
    usedSides.add(el.side);
    const slot = sideSlots[el.side] ?? sideSlots.back!;
    const isRear = el.side === 'back' || el.side === 'back-left' || el.side === 'back-right';
    const wallH = hasSolidRoof ? Math.round(H - 250 - floorThicknessMm) : Math.round(clampNum(H * 0.56, 2200, 2900));
    const hasDistinctHeader =
      !hasSolidRoof &&
      el.headerColorHex &&
      el.headerColorHex.toLowerCase() !== el.colorHex.toLowerCase();

    if (el.kind === 'cylinder-column' || el.side === 'center-core') {
      modules.push({
        id: uniq('center_core'),
        label: 'Central Column Core',
        bbox2d: el.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'partition-panel',
          form: 'cylinder-core',
          structuralRole: 'interior-partition',
          widthMm: Math.round(Math.min(1300, W * 0.16)),
          thicknessMm: 140,
          heightMm: Math.round(clampNum(H * 0.56, 2400, 3100)),
          radiusMm: Math.round(Math.min(640, W * 0.085)),
          colorHex: el.colorHex,
        },
      });
    } else if (
      el.kind === 'arch-portal' ||
      (el.kind === 'curved-wall' && el.hasGlowingArchLed && (el.side === 'left' || el.side === 'right' || el.side === 'back-right'))
    ) {
      modules.push({
        id: uniq(`${el.side}_arch`),
        label: `${el.side} Arched Portal`,
        bbox2d: el.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'partition-panel',
          form: 'arch-frame',
          structuralRole: 'perimeter-wall',
          widthMm: Math.round(Math.min(2300, D * 0.42)),
          thicknessMm: 240,
          heightMm: wallH,
          frameThicknessMm: 220,
          ledPerimeter: Boolean(el.hasGlowingArchLed),
          ledColorHex: '#ffebbf',
          colorHex: el.colorHex,
        },
      });
    } else if (el.kind === 'timber-slat-screen') {
      modules.push({
        id: uniq(`${el.side}_slats`),
        label: 'Timber Slat Screen',
        bbox2d: el.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'linear-array',
          mode: 'vertical-screen',
          spanMm: Math.round(clampNum(W * 0.2, 950, 1800)),
          depthMm: 100,
          heightMm: wallH,
          count: 8,
          memberShape: 'rect',
          colorHex: el.colorHex,
        },
      });
    } else if (el.kind === 'curved-shelf-bay') {
      modules.push({
        id: uniq(`${el.side}_shelves`),
        label: 'Curved Display Shelf Bay',
        bbox2d: el.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'shelf-rack',
          widthMm: Math.round(clampNum(W * 0.24, 1500, 2200)),
          depthMm: 440,
          heightMm: Math.round(clampNum(wallH * 0.92, 2000, 2500)),
          shelfCount: 4,
          curvedArcDeg: 76,
          radiusMm: 1500,
          hasBackPanel: true,
          headerHeightMm: 280,
          frameColorHex: el.headerColorHex ?? '#1b1d22',
          shelfColorHex: el.colorHex,
          ...(el.shelfColorsHex?.length ? { shelfColorsHex: el.shelfColorsHex } : {}),
          headerColorHex: el.headerColorHex ?? '#1b1d22',
        },
      });
    } else {
      const useStraight = hasSolidRoof || el.kind === 'straight-wall';
      if (isRear) hasBackSolidWall = true;
      modules.push({
        id: uniq(`${el.side}_wall`),
        label: `${el.side} Wall`,
        bbox2d: el.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'partition-panel',
          form: useStraight ? 'straight' : 'curved-arc',
          structuralRole: hasSolidRoof ? 'perimeter-wall' : 'interior-partition',
          widthMm: Math.round(
            isRear ? clampNum(W * 0.44, 1800, 3800) : clampNum(D * 0.38, 1600, 2600),
          ),
          thicknessMm: hasSolidRoof ? 220 : 100,
          heightMm: wallH,
          ...(!useStraight ? { radiusMm: 1450, arcDeg: 86 } : {}),
          ...(hasDistinctHeader ? { headerFascia: { heightMm: 320, colorHex: el.headerColorHex! } } : {}),
          colorHex: el.colorHex,
        },
      });
    }

    if (
      !medallionAdded &&
      (hasSolidRoof || s.hasEnclosingWalls) &&
      isRear &&
      el.hasMedallionOnFront
    ) {
      medallionAdded = true;
      modules.push({
        id: uniq('wall_medallion'),
        label: 'Wall Glowing Medallion',
        placement: { xFrac: slot.xFrac, yFrac: slot.yFrac - 0.05, yawDeg: 0, verticalAnchor: 'mounted-front-of' },
        primitive: {
          kind: 'light-feature',
          form: 'medallion',
          widthMm: 920,
          heightMm: 920,
          depthMm: 46,
          radiusMm: 440,
          spokes: 6,
          colorHex: '#fff3d6',
          frameColorHex: el.colorHex,
        },
      });
    }
  }

  // 3. Interior Items — assigned to distinct free zones (no overlapping piles!)
  const zoneOrder: Array<[string, { xFrac: number; yFrac: number; yawDeg: number }]> = [
    ['center', { xFrac: 0, yFrac: -0.02, yawDeg: 0 }],
    ['front-left', { xFrac: -0.23, yFrac: -0.2, yawDeg: 12 }],
    ['front-center', { xFrac: 0, yFrac: -0.25, yawDeg: 0 }],
    ['front-right', { xFrac: 0.23, yFrac: -0.2, yawDeg: -12 }],
    ['mid-left', { xFrac: -0.22, yFrac: 0.06, yawDeg: 15 }],
    ['mid-right', { xFrac: 0.22, yFrac: 0.06, yawDeg: -15 }],
    ['back-left', { xFrac: -0.2, yFrac: 0.16, yawDeg: 0 }],
    ['back-right', { xFrac: 0.2, yFrac: 0.16, yawDeg: 0 }],
  ];
  const zoneMap = new Map(zoneOrder);
  const usedZones = new Set<string>();

  for (const it of s.interiorItems) {
    let zoneKey = it.zone;
    if (usedZones.has(zoneKey)) {
      const free = zoneOrder.find(([k]) => !usedZones.has(k));
      if (!free) continue;
      zoneKey = free[0] as typeof it.zone;
    }
    usedZones.add(zoneKey);
    const slot = zoneMap.get(zoneKey)!;

    if (it.kind === 'tree-planter' || it.kind === 'cactus-planter') {
      const isCactus = it.kind === 'cactus-planter';
      const folHex =
        it.foliageColorHex && isSaturatedGreenHex(it.foliageColorHex)
          ? it.foliageColorHex
          : '#4f6b40';
      modules.push({
        id: uniq(isCactus ? 'cactus_planter' : 'tree_planter'),
        label: isCactus ? 'Cactus Planter' : 'Tree Planter',
        bbox2d: it.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'sculpted-monolith',
          outerDiameterMm: isCactus ? 640 : Math.round(clampNum(Math.min(W, D) * 0.22, 1100, 1550)),
          heightMm: isCactus ? 420 : 480,
          tiers: isCactus ? 1 : 2,
          ledRings: Boolean(it.ledBase || !isCactus),
          hasTree: true,
          treeHeightMm: isCactus ? 1450 : Math.round(H * 0.92),
          foliageStyle: isCactus ? 'cactus' : 'olive-canopy',
          foliageColorHex: folHex,
          colorHex: it.colorHex,
          topColorHex: it.topColorHex ?? '#4a3d2e',
        },
      });
    } else if (it.kind === 'lounge-sofa') {
      modules.push({
        id: uniq('lounge_sofa'),
        label: 'Lounge Sofa',
        bbox2d: it.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'seating-group',
          style: 'sofa',
          widthMm: 1380,
          depthMm: 740,
          heightMm: 780,
          colorHex: it.colorHex,
          baseColorHex: it.topColorHex ?? '#524b42',
        },
      });
    } else if (it.kind === 'shelf-rack') {
      modules.push({
        id: uniq('shelf_rack'),
        label: 'Display Shelf Rack',
        bbox2d: it.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'shelf-rack',
          widthMm: 1450,
          depthMm: 440,
          heightMm: 2150,
          shelfCount: 4,
          hasBackPanel: true,
          headerHeightMm: 240,
          frameColorHex: it.topColorHex ?? '#1b1d22',
          shelfColorHex: it.colorHex,
          headerColorHex: it.topColorHex ?? '#1b1d22',
        },
      });
    } else if (it.kind === 'pedestal') {
      modules.push({
        id: uniq('pedestal'),
        label: 'Display Pedestal',
        bbox2d: it.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'sculpted-monolith',
          outerDiameterMm: 620,
          heightMm: 950,
          tiers: 1,
          colorHex: it.colorHex,
          topColorHex: it.topColorHex ?? '#ece7df',
        },
      });
    } else {
      const styleMap = {
        'sculpted-counter': 'sculpted',
        'curved-counter': 'curved-arc',
        'fluted-counter': 'fluted',
        'rect-counter': 'rect',
      } as const;
      modules.push({
        id: uniq('counter'),
        label: 'Reception Counter',
        bbox2d: it.bbox2d,
        placement: { ...slot, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'counter-kiosk',
          style: styleMap[it.kind] ?? 'rect',
          widthMm: 1480,
          depthMm: 600,
          heightMm: 980,
          bodyColorHex: it.colorHex,
          topColorHex: it.topColorHex ?? '#efe8dd',
        },
      });
    }
  }

  // 4. Brand Sign (only mounted on solid roof or solid back wall!)
  const signTxt = sanitizeSignText(s.brandSign.text).split(/\s+/).slice(0, 2).join(' ').slice(0, 16);
  if (s.brandSign.text.trim() && s.brandSign.position !== 'none' && (hasSolidRoof || hasBackSolidWall)) {
    const xFrac =
      s.brandSign.position === 'roof-front-left'
        ? -0.16
        : s.brandSign.position === 'roof-front-right'
          ? 0.16
          : 0;
    modules.push({
      id: uniq('brand_sign'),
      label: `${signTxt} Sign`,
      placement: { xFrac, yFrac: -0.46, yawDeg: 0, verticalAnchor: 'mounted-front-of' },
      primitive: {
        kind: 'brand-sign',
        text: signTxt,
        letterHeightMm: hasSolidRoof ? 210 : 220,
        depthMm: 42,
        colorHex: s.brandSign.colorHex ?? '#fff8ec',
        emissive: true,
        mountOn: hasSolidRoof ? 'roof-front' : 'wall-front',
      },
    });
  }

  if (modules.length === 0) {
    modules.push({
      id: 'default_counter',
      label: 'Reception Counter',
      placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'on-floor' },
      primitive: { kind: 'counter-kiosk', style: 'rect', widthMm: 1600, depthMm: 620, heightMm: 980, bodyColorHex: '#d8d0c4', topColorHex: '#f0eae0' },
    });
  }

  return CadBoothBlueprintSchema.parse({
    title: s.title,
    topology,
    overallMm: { W, D, H },
    floor: {
      shape: floorShape,
      thicknessMm: floorThicknessMm,
      raisedPlinth,
      perimeterLed: Boolean(raisedPlinth && hasAnyGlow),
      ...(raisedPlinth && hasAnyGlow ? { ledColorHex: '#ffebbf' } : {}),
      colorHex: floorHex,
      ...(s.floor.bbox2d ? { bbox2d: s.floor.bbox2d } : {}),
    },
    modules,
  });
}

function parseSurveyOrBlueprint(rawObj: Record<string, unknown>): CadBoothBlueprint | null {
  if (Array.isArray(rawObj.modules) && rawObj.modules.length > 0) {
    const parsed = CadBoothBlueprintSchema.safeParse(normalizeRawBlueprint(rawObj));
    return parsed.success ? parsed.data : null;
  }
  try {
    return surveyToCadBlueprint(rawObj);
  } catch {
    return null;
  }
}

export interface BlueprintExtractionResult {
  ok: boolean;
  blueprint?: CadBoothBlueprint;
  engine?: 'ollama-qwen3-vl' | 'cloud-1shot';
  modelUsed?: string;
  elapsedMs: number;
  error?: string;
}

/**
 * Extracts a structured unbiased symbolic CAD blueprint from one photo using:
 *   1. Local Ollama (`qwen3-vl:8b-instruct` with fast health probe + `keep_alive: 0` so VRAM frees for MoGe-2 + SAM 2.1!)
 *   2. Optional 1-shot cloud VLM fallback ONLY when Ollama is unavailable and a cloud key is configured.
 */
export async function extractCadBlueprintFromPhoto(opts: {
  imageDataUrl: string;
  topologyHint?: string;
  userPrompt?: string;
  cloudProvider?: ResolvedBoothAiProvider | null;
  allowCloudFallback?: boolean;
  onProgress?: (message: string, progressPct?: number) => void;
  signal?: AbortSignal;
}): Promise<BlueprintExtractionResult> {
  const started = Date.now();
  const img = parseDataImageUrl(opts.imageDataUrl);
  if (!img) {
    return { ok: false, elapsedMs: 0, error: 'Invalid reference image.' };
  }

  const userMsg = [
    'Survey this booth/pavilion photo into the compact JSON schema.',
    opts.topologyHint && opts.topologyHint !== 'auto'
      ? `User topology hint: ${opts.topologyHint}.`
      : '',
    opts.userPrompt ? `Notes: ${opts.userPrompt}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // 1. Local Ollama Vision (skip instantly on Vercel unless OLLAMA_URL explicitly configured)
  const shouldProbeOllama = process.env.VERCEL !== '1' || Boolean(process.env.OLLAMA_URL?.trim());
  const ollamaUrl = (process.env.OLLAMA_URL?.trim() || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const ollamaModel = process.env.OLLAMA_VISION_MODEL?.trim() || 'qwen3-vl:8b-instruct';
  let ollamaError = '';

  if (shouldProbeOllama) {
    let ollamaReachable = false;
    try {
      const probe = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(1200) });
      ollamaReachable = probe.ok;
    } catch {
      ollamaError = 'Local Ollama unreachable.';
    }

    if (ollamaReachable) {
      try {
        opts.onProgress?.(`Surveying structure with ${ollamaModel}…`, 12);
        const timeoutSig = AbortSignal.timeout(120_000);
        const sig =
          opts.signal && typeof AbortSignal.any === 'function'
            ? AbortSignal.any([opts.signal, timeoutSig])
            : timeoutSig;
        const res = await fetch(`${ollamaUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: sig,
          body: JSON.stringify({
            model: ollamaModel,
            stream: true,
            format: 'json',
            keep_alive: 0,
            options: {
              temperature: 0.2,
              repeat_penalty: 1.18,
              top_p: 0.9,
              num_ctx: 6144,
              num_predict: 1400,
            },
            messages: [
              { role: 'system', content: ARCHITECTURAL_SURVEY_PROMPT },
              { role: 'user', content: userMsg, images: [img.base64] },
            ],
          }),
        });
        if (res.ok && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          let content = '';
          let tokenCount = 0;
          let lastEmitAt = Date.now();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() ?? '';
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                const chunk = JSON.parse(trimmed) as { message?: { content?: string }; done?: boolean };
                if (chunk.message?.content) {
                  content += chunk.message.content;
                  tokenCount++;
                }
              } catch {
                // Skip partial frame
              }
            }
            const now = Date.now();
            if (tokenCount > 0 && (tokenCount % 35 === 0 || now - lastEmitAt >= 750)) {
              lastEmitAt = now;
              const pct = Math.min(62, 14 + Math.round(tokenCount / 28));
              opts.onProgress?.(`Surveying structure with ${ollamaModel}… (${tokenCount} tokens)`, pct);
            }
          }
          if (buf.trim()) {
            try {
              const chunk = JSON.parse(buf.trim()) as { message?: { content?: string } };
              if (chunk.message?.content) content += chunk.message.content;
            } catch {
              // ignore trailing noise
            }
          }
          const rawObj = extractJsonObject(content);
          if (rawObj) {
            const bp = parseSurveyOrBlueprint(rawObj);
            if (bp) {
              return {
                ok: true,
                blueprint: bp,
                engine: 'ollama-qwen3-vl',
                modelUsed: ollamaModel,
                elapsedMs: Date.now() - started,
              };
            }
            ollamaError = 'Survey JSON failed validation.';
          } else {
            ollamaError = 'Ollama returned non-JSON output.';
          }
        } else {
          ollamaError = `Ollama HTTP ${res.status}`;
        }
      } catch (err) {
        opts.signal?.throwIfAborted();
        ollamaError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  // 2. Optional 1-shot cloud VLM fallback (single JSON call — NEVER loops!)
  if (opts.allowCloudFallback !== false && opts.cloudProvider) {
    try {
      const aiRes = await callBoothAi(
        opts.cloudProvider,
        ARCHITECTURAL_SURVEY_PROMPT,
        userMsg,
        [img],
        {
          jsonMode: true,
          thinkingBudget: 384,
          maxOutputTokens: 2048,
          timeoutMs: 45_000,
          signal: opts.signal,
        },
      );
      if (aiRes.text) {
        const rawObj = extractJsonObject(aiRes.text);
        if (rawObj) {
          const bp = parseSurveyOrBlueprint(rawObj);
          if (bp) {
            return {
              ok: true,
              blueprint: bp,
              engine: 'cloud-1shot',
              modelUsed: aiRes.modelUsed ?? 'cloud',
              elapsedMs: Date.now() - started,
            };
          }
        }
      }
    } catch (err) {
      opts.signal?.throwIfAborted();
      ollamaError = `${ollamaError}; cloud fallback failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  return {
    ok: false,
    elapsedMs: Date.now() - started,
    error: ollamaError || 'No local or cloud vision backend available for CAD blueprint extraction.',
  };
}

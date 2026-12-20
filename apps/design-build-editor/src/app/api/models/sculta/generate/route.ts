// apps/design-build-editor/src/app/api/models/sculta/generate/route.ts
// Multimodal Vision-AI + Natural-Language generator for bespoke Sculta-Pipe v0.4.6
// models, booths, kiosks, sculptural architectural features, and surface-adaptive
// elevation wall addons. Uses live scene scale, selected item dimensions, site
// nature, finish palette, and reference photo analysis with automatic compile-repair.

import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { type HostWallContextMm } from 'design-build-export-services';
import { readRequestProvider, type RequestProvider } from '../../../../../features/providers/request-provider';
import { compileScultaServerRequest, tryExtractDepthReliefHeightmap } from '../../../../../features/sculta/compile-sculta-server';
import type { ReferenceSkinOptions } from '../../../../../features/sculta/glb-wall-bend';
import {
  formatSceneContextForPrompt,
  type SceneDesignContext,
} from '../../../../../features/sculta/scene-context';
import {
  compileFloorInstallationSpecToSculta,
  compileWallElevationSpecToSculta,
  extractBasReliefDisplacement,
  type FloorInstallationSpec,
  type WallElevationSpec,
} from '../../../../../features/sculta/spec-to-sculta';
import {
  getScultaTemplateEntry,
  matchPromptToScultaTemplate,
  resolveTemplateParams,
  type ScultaTemplateId,
} from '../../../../../features/sculta/sculta-templates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const VALID_SCULTA_PRIMITIVE_RE = /\b(box|cyl|pipe|cone|sphere|extrude2d|loft|revolve|tube|arc_tube)\s*\(/;

const SCULTA_SYSTEM_PROMPT = `You are a bespoke architectural joinery, sculptural gypsum art, retail installation & exhibition stand CAD engineer writing Sculta-Pipe v0.4.6 scripts.
Output ONLY raw Sculta-Pipe code (no markdown fences, no prose, no explanations).

CRITICAL LANGUAGE RULES (Sculta-Pipe is a declarative CAD DSL, NOT Python!):
- NEVER write \`import\`, \`def\`, \`for\`, \`while\`, \`if\`, \`elif\`, \`else\`, \`class\`, or ANY colon \`:\`!
- Allowed syntax ONLY: comments \`#\`, variable assignments, arithmetic, built-in math (\`sin\`, \`cos\`, \`pi\`, \`sqrt\`, \`abs\`, \`min\`, \`max\`), list comprehensions \`[expr for i in range(N)]\`, tuples/lists, and \`|\` pipeline ops.
- Always begin with:
  # @assembly type=<booth|kiosk|stand|installation|wall-addon|joinery> | division=<06-Architectural-Joinery|09-Finishes-Wall-Addon>
  units("mm")
- Declare editable numeric parameters at the top with slider ranges & labels:
  W = 3600  # [1200..6000, step=50] mm: Width
  H = 3000  # [1800..4500, step=50] mm: Height

COORDINATE CONVENTION (Z-up in mm):
- X is width centered at 0 ([-W/2, +W/2]).
- Y is depth centered at 0:
  - For wall addons: back plane touching the host wall is at +D/2 (yBack = D/2), front decorative face protrudes toward -Y (room side at -D/2).
  - For floor items: centered at X=0, Y=0.
- Z is height resting on floor at z=0 (use \`| align(z, min, z0)\`).

FABRICATION & CLASH-FREE PARTS:
- Every fabrication part MUST be a separate named variable with ZERO unintended overlaps (parts touch strictly flush in disjoint X/Y/Z slices so lint() stays clash-free).
- Prefix helper/prototype/cutter variables with underscore (\`_proto\`, \`_cut\`) so they do not pollute the parts list.
- Always include at least one named solid part variable (not only \`inst(...)\`).
- Annotate each part on the line above it:
  # @part <name> | role=<carcass|fronts|worktop|battens|sheet|upholstery|metal|glass|hardware|plinth|decor> | grain=<L|W|N> | edge=<F|ALL|NONE> | material=<CODE>
- Material codes: GYPSUM_BOARD_15MM, MDF_OAK_VEN_18MM, MDF_WALNUT_VEN_18MM, MDF_LACQ_MATTE_18MM, MDF_MR_18MM, PLY_MR_18MM_RAW, PLY_MR_18MM_LAM_BLK, QTZ_CALACATTA_20MM, MARBLE_TRAVERTINE_20MM, SOLID_OAK_BATTEN, SOLID_WALNUT_BATTEN, PET_FELT_9MM_CHARCOAL, ALU_BRONZE_PVD, STEEL_BLK_RAL9005, GLASS_CLEAR_10MM, MIRROR_SILVER_6MM, FAB_BOUCLE_WARM_STONE, LED_WARM_2700K, ACRYLIC_OPAL_6MM.
- Apply \`| mat("<CODE>", color=(r,g,b)) | group("<group>/<role>")\` to every part (color values 0.0..1.0).

VERIFIED SCULTA-PIPE v0.4.6 PRIMITIVES & IDIOMS (use ONLY these):
1. \`box(sx, sy, sz)\` — rectangular panel, carcass, plinth, bulkhead, shelf, console.
2. \`cyl(r, h, axis="z")\` — round column core, plinth drum, brass dowel (\`axis="x"|"y"|"z"\`).
3. \`cone(r_bot, r_top, h)\` — tapered/flared drum or capital.
4. \`sphere(r)\` — sculptural accent / lighting globe.
5. \`pipe(outer_r, inner_r, h)\` — hollow circular ring, hanging expo canopy, halo frame.
6. \`extrude2d([(x, y), ...], z0, z1)\` — arbitrary 2D simple CCW polygon extruded along Z!
   - FOR WALL ELEVATIONS (curved gypsum sweeps, arches, scalloped relief panels, organic pavilion ribs):
     ALWAYS apply \`| rot(90, 0, 0) | move(0, yStart, 0)\`!
     Exact math: 2D \`(x, z)\` maps to 3D \`(X, +Z height)\`, and \`z0..z1\` (e.g. \`0, 50\`) extrudes FORWARD from \`y = yStart\` toward the room to \`y = yStart - 50\`!
     NEVER omit \`| rot(90, 0, 0)\` on wall-elevation polygons (without it, the polygon lies flat on the floor!).
7. \`revolve([(r, z), ...], segs=28)\` — solid of revolution from (radius, height) profile points! Ideal for flared lotus/tulip columns, turned pedestals, architectural capitals.
8. \`loft([(z0, [(x, y), ...]), (z1, [(x, y), ...]), ...])\` — organic lofted form! Each section MUST be a 2-tuple \`(z, [(x, y), ...])\` with identical point counts per ring. Ideal for sculptural flared tulip gates, organic columns, fluted hourglass piers.
9. \`tube([(x, y, z), ...], r)\` — 3D swept round tube along 3D polyline! Ideal for curving LED light arcs, brass petal arches, tubular canopies, organic frames.
10. \`inst(_proto, at=[(x, y, z) for i in range(N)], rot=[(0, 0, 360*i/N) for i in range(N)], group="...", name="...")\` — radial or linear arrays (flutes, tulip ribs, vertical slats, radial fins).
11. Valid pipeline ops ONLY: \`add(b)\`, \`cut(b)\`, \`intersect(b)\`, \`move(x, y, z)\`, \`rot(rx, ry, rz)\`, \`scale(sx, sy, sz)\`, \`align(x|y|z, min|center|max, val)\`, \`mat(...)\`, \`group(...)\`. NEVER call nonexistent ops like \`polar()\`, \`array()\`, \`fillet()\`, or \`bevel()\` on lofts.

MANDATORY DISJOINT Y-LAYERING FOR WALL FEATURES (ZERO CLASHES, ZERO Z-FIGHTING!):
For elevation wall features (\`placement=wall-side\`), ALWAYS divide depth into strictly non-overlapping Y slabs from \`y_wall = D/2\` (back against wall) forward toward \`-Y\` (room):
- Keep total wall relief depth compact (\`D = 160..240 mm\`, or \`D = 360..420 mm\` ONLY when a low base TV/credenza console is present at \`z in [80..420]\`).
- Keep ALL parts strictly within \`X in [-W/2, +W/2]\` and \`Z in [0, H]\` (NO floating parts extending past the wall edges or below floor!).
- If a base console exists (\`z = 80..420\`), ALL upper wall panels/niches/gypsum sweeps start strictly ABOVE it at \`z >= 420\` so console and upper wall NEVER collide!
- Partition upper wall horizontally into clean non-overlapping X zones (e.g., left niche band \`[-W/2, x1]\`, center sculptural gypsum band \`[x1, x2]\`, right fluted/niche band \`[x2, +W/2]\`) AND vertically/in-depth into strict Y layers:
  - Layer A (wall backing / niche backs): \`y in [y_wall - 18, y_wall]\` (\`| align(y, max, y_wall)\`)
  - Layer B (niche dividers, inner shelves, vertical flutes): \`y in [y_wall - 110, y_wall - 18]\` (\`| align(y, max, y_wall - 18)\`) — shelves sit strictly between their niche jambs (\`xL + 18 .. xR - 18\`)!
  - Layer C (glowing warm LED coves \`LED_WARM_2700K\`): \`14 mm\` thick bright warm accent strips (\`color=(1.0, 0.90, 0.68)\`) placed strictly flush in gaps (never overlapping gypsum!).
  - Layer D (front sculpted gypsum relief sweeps using \`extrude2d(..., 0, 55) | rot(90, 0, 0) | move(0, y_wall - 110, 0)\`): occupies \`y in [y_wall - 165, y_wall - 110]\`, strictly in front of Layer B!

CONCRETE WORKED EXAMPLE (curved backlit gypsum + recessed shelf niche + console, 0 clashes):
  W = 3400  # [1800..6000, step=50] mm: Width
  H = 2900  # [2200..4000, step=50] mm: Height
  D = 380   # [220..480, step=10] mm: Total Depth
  y_wall = D / 2
  # Base floating console (z: 80..420)
  console = box(W - 40, D - 18, 340) | align(y, max, y_wall) | align(z, min, 80) | mat("MDF_LACQ_MATTE_18MM", color=(0.82, 0.79, 0.75)) | group("wall/console")
  # Upper backing (z: 420..H, y: y_wall-18..y_wall)
  backing = box(W, 18, H - 420) | align(y, max, y_wall) | align(z, min, 420) | mat("GYPSUM_BOARD_15MM", color=(0.91, 0.89, 0.85)) | group("wall/backing")
  # Curved gypsum sweep strictly in front of backing (y: y_wall-90..y_wall-18, z: 420..H)
  sweep = extrude2d([(-W*0.18, H), (W*0.24, H), (W*0.24, 1320), (-W*0.04, 1320), (-W*0.14, 1750), (-W*0.18, 2250)], 0, 72) | rot(90, 0, 0) | move(0, y_wall - 18, 0) | mat("GYPSUM_BOARD_15MM", color=(0.94, 0.92, 0.88)) | group("wall/gypsum")

DESIGN FIDELITY:
- Aim for 10–24 richly detailed, clash-free fabrication parts that FAITHFULLY recreate every major architectural element visible in the reference photo (recessed shelving niches with framed housings, curved gypsum reliefs, glowing LED coves, vertical fluted accents, consoles, flared tulip petals, canopies, proportions, and warm/neutral material tones)!
- Respect the LIVE ARCHITECTURAL SITE & SCALE CONTEXT (full ceiling height for floor-to-ceiling gates/columns/walls, exact host wall arc width & height, matching wood/bronze/gypsum palette).`;

function stripCodeFences(raw: string): string {
  const m = raw.match(/```(?:sculta|python|dsl|text)?\s*\n([\s\S]*?)```/i);
  return (m ? m[1]! : raw).trim();
}

/** Extracts user-mentioned dimensions (mm or m) from a prompt for template fallback sizing. */
function extractPromptDimOverrides(
  prompt: string,
  templateId: ScultaTemplateId,
): Record<string, number> {
  const out: Record<string, number> = {};
  const t = prompt.toLowerCase();
  const readDim = (re: RegExp): number | undefined => {
    const m = t.match(re);
    if (!m) return undefined;
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val <= 0) return undefined;
    const unit = (m[2] || '').toLowerCase();
    return unit === 'm' || unit === 'meter' || unit === 'meters'
      ? Math.round(val * 1000)
      : unit === 'cm'
        ? Math.round(val * 10)
        : Math.round(val);
  };

  const w = readDim(/(?:width|wide|w\s*=|long|length)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|meters?)?\b/);
  const d = readDim(/(?:depth|deep|d\s*=)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|meters?)?\b/);
  const h = readDim(/(?:height|high|tall|h\s*=)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(mm|cm|m|meters?)?\b/);
  const entry = getScultaTemplateEntry(templateId);
  const clampSpec = (name: string, val: number) => {
    const sp = entry?.paramSpecs.find((s) => s.name === name);
    if (!sp) return val;
    return Math.max(sp.min, Math.min(sp.max, Math.round(val / sp.step) * sp.step));
  };

  if (w !== undefined) {
    if (entry?.defaultParams.W !== undefined) out.W = clampSpec('W', w);
    else if (entry?.defaultParams.WALL_L !== undefined) out.WALL_L = clampSpec('WALL_L', w);
  }
  if (d !== undefined && entry?.defaultParams.D !== undefined) out.D = clampSpec('D', d);
  if (h !== undefined) {
    if (entry?.defaultParams.H !== undefined) out.H = clampSpec('H', h);
    else if (entry?.defaultParams.WALL_H !== undefined) out.WALL_H = clampSpec('WALL_H', h);
  }
  return out;
}

function parseDataImageUrl(dataUrl?: string): { mimeType: string; base64: string } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const mimeType = m[1]!.toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1]!.toLowerCase();
  const base64 = m[2]!.replace(/\s+/g, '');
  if (!base64 || base64.length > 8_000_000) return null;
  return { mimeType, base64 };
}

interface LlmSynthesisResult {
  script: string | null;
  modelUsed?: string;
  error?: string;
}

// Deterministic server-side LRU cache keyed by SHA-256 of (reference photo + prompt + target scale/placement)
// so rebuilding the same reference on the same target location ALWAYS produces identical geometry & cut list.
const VISION_BLUEPRINT_CACHE = new Map<
  string,
  { spec: WallElevationSpec | FloorInstallationSpec; modelUsed: string }
>();
const MAX_BLUEPRINT_CACHE = 128;

function computeBlueprintCacheKey(opts: {
  imageDataUrl?: string;
  prompt: string;
  placement?: 'floor' | 'wall-side';
  hostWall?: HostWallContextMm | null;
  sceneContext?: SceneDesignContext | null;
}): string {
  const hash = createHash('sha256');
  hash.update('v7|');
  hash.update(opts.placement ?? 'floor');
  hash.update('|');
  hash.update(opts.prompt.trim().toLowerCase().replace(/\s+/g, ' '));
  hash.update('|');
  if (opts.imageDataUrl) hash.update(opts.imageDataUrl);
  hash.update('|');
  if (opts.hostWall) {
    // Bucket aspect ratio slightly so same wall gets exact cache hit, including openings & side
    const wB = Math.round(opts.hostWall.wallLengthMm / 100);
    const hB = Math.round(opts.hostWall.wallHeightMm / 100);
    const opsSig = (opts.hostWall.openingsMm ?? [])
      .map((o) => `${o.kind[0]}:${Math.round(o.u0 / 100)}-${Math.round(o.u1 / 100)}:${Math.round(o.z0 / 100)}-${Math.round(o.z1 / 100)}`)
      .join(',');
    hash.update(`wall:${wB}x${hB}|side:${opts.hostWall.side ?? 'interior'}|ops:${opsSig}`);
  } else if (opts.sceneContext?.selectedItem) {
    const [w, d, h] = opts.sceneContext.selectedItem.dimensionsMm;
    hash.update(
      `item:${Math.round(w / 100)}x${Math.round(d / 100)}x${Math.round(h / 100)}|ceil:${opts.sceneContext.selectedItem.spansCeilingHeight ? 1 : 0}`,
    );
  }
  return hash.digest('hex');
}

const VISION_WALL_SPEC_PROMPT = `You are a senior architectural interior & joinery CAD director.
Analyze the attached reference photograph/sketch and live space context, and output ONLY a single valid JSON object matching this exact TypeScript schema (NO markdown fences, NO prose):

{
  "kind": "wall-elevation",
  "title": "Short Architectural Title",
  "referenceCropUV": [0.06, 0.12, 0.94, 0.88], // CRITICAL: tight [uMin, vMin, uMax, vMax] in 0..1 of ONLY the feature wall itself inside the photo (STRICTLY exclude ceiling, floor tiles, furniture in foreground, and left/right return walls!)
  "referenceAspectRatio": 1.08, // CRITICAL: true architectural width / height ratio of the cropped feature wall in the photo (e.g. ~1.0-1.15 for square 3-bay or S-curve+circle walls, ~1.4-1.6 for wide TV/console walls)
  "distributionMode": "focal-composition" | "continuous-relief", // Use "continuous-relief" ONLY for seamless all-over carved bas-relief/ripple walls; use "focal-composition" for framed bays, niches, sconces, S-curves, circles & consoles!
  "backingColorRgb": [0.91, 0.89, 0.85], // 0..1 sRGB sampled from photo
  "coveTopLed": true,
  "baseConsole": null | {
    "u0": 0.015, "u1": 0.83,             // normalized left..right [0..1] across the cropped feature wall
    "heightMm": 340, "floatMm": 75, "depthMm": 380, "drawerCount": 4,
    "colorRgb": [0.80, 0.77, 0.72], "topColorRgb": [0.87, 0.85, 0.81],
    "underLed": true, "topLed": true
  },
  "elements": [
    // Include EVERY distinct architectural element visible on the feature wall using normalized u (0=left..1=right) and v (0=floor..1=ceiling) INSIDE referenceCropUV:
    { "kind": "recessed-shelf-niche", "label": "...", "u0": 0.03, "u1": 0.15, "v0": 0.16, "v1": 0.95, "shelfCount": 2, "frameWidthMm": 28, "backColorRgb": [0.64,0.48,0.32], "frameColorRgb": [0.92,0.90,0.86], "shelfColorRgb": [0.58,0.42,0.27], "ledPerShelf": true },
    { "kind": "fluted-niche", "label": "...", "u0": 0.85, "u1": 0.97, "v0": 0.08, "v1": 0.95, "slatCount": 14, "recessed": true, "frameWidthMm": 28, "slatColorRgb": [0.66,0.50,0.32], "backColorRgb": [0.24,0.18,0.13], "frameColorRgb": [0.93,0.91,0.87], "ledPerimeter": true },
    { "kind": "vertical-channel", "label": "...", "u0": 0.19, "u1": 0.27, "v0": 0.16, "v1": 0.95, "colorRgb": [0.93,0.91,0.87], "ledSide": "right" },
    { "kind": "curved-gypsum-sweep", "label": "...", "contourUV": [[0.31,0.96],[0.31,0.78],[0.35,0.62],[0.42,0.48],[0.48,0.44],[0.76,0.44],[0.76,0.96]], "ledCurveUV": [[0.295,0.95],[0.30,0.76],[0.34,0.60],[0.41,0.46],[0.47,0.39]], "horizontalGroovesV": [0.68], "ledHorizontalBar": [0.47,0.78,0.435], "thicknessMm": 56, "colorRgb": [0.94,0.92,0.88] },
    { "kind": "stepped-relief", "label": "...", "u0": 0.15, "u1": 0.85, "v0": 0.05, "v1": 0.96, "tiers": 3, "archTop": false, "colorRgb": [0.93,0.91,0.87], "trimColorRgb": [0.76,0.64,0.42], "ledCove": true },
    { "kind": "focal-frame", "label": "...", "u0": 0.35, "u1": 0.65, "v0": 0.35, "v1": 0.80, "shape": "rect" | "circle", "surface": "mirror" | "stone" | "artwork" | "plaster" | "tv-screen", "colorRgb": [0.85,0.84,0.82], "frameColorRgb": [0.72,0.58,0.38], "ledHalo": true },
    { "kind": "wall-sconce", "label": "Brass Vertical Sconce", "u": 0.15, "v": 0.50, "heightMm": 480, "widthMm": 56, "colorRgb": [0.78,0.64,0.38] },
    { "kind": "sculpted-bas-relief", "label": "3D Carved Organic Swirl Gypsum Relief", "u0": 0.01, "u1": 0.99, "v0": 0.02, "v1": 0.98, "pattern": "organic-swirl" | "flowing-waves" | "dune-ripples" | "geometric-facets" | "radial-burst", "reliefCropUV": [0.02, 0.02, 0.82, 0.64], "vortexCentersUV": [[0.22,0.48],[0.78,0.80]], "waveFrequency": 4.2, "waveAngleDeg": 18, "reliefDepthMm": 65, "horizontalSeams": false, "colorRgb": [0.93,0.90,0.85], "ledTopBottom": true }
  ]
}

CRITICAL RULES:
- STRICTLY IGNORE foreground room furniture in the reference photo (sofas, tables, chairs, flower vases, plants, rugs, lamps). Model ONLY the architectural wall feature itself!
- MEASURE EVERY element's [u0..u1, v0..v1] strictly in the REFERENCE PHOTO's own [0..1 × 0..1] composition space and set accurate "referenceAspectRatio" (refWidth / refHeight). Do NOT manually delete or warp bays around destination doors — our CAD layout compiler automatically places your complete undistorted composition into the destination wall's clear solid zone(s) and extends harmonious wings/backing around doors!
- If the photo shows a continuous 3D carved sculptural plaster/gypsum bas-relief wall (organic swirls, vortices, ripples, dunes, flowing 3D waves, faceted relief tiles, floral/mashrabiya carvings), ALWAYS use "distributionMode": "continuous-relief" + "sculpted-bas-relief" with a tight "reliefCropUV": [uMin, vMin, uMax, vMax] isolating ONLY the unobstructed carved wall area (STRICTLY cropping out bottom dining tables, sofas, vases, chairs, right-side curtains/lamps, and ceiling soffits so our 3D Depth Anything V2 extractor captures pure carved relief!) — NEVER fake a swirl/wave relief wall using a single diagonal "curved-gypsum-sweep" wedge!
- If the photo shows an S-curved or wavy backlit gypsum panel flanked by fluted wood wings and a backlit circular relief medallion / tree disk (and optional curved stone lower dado), faithfully model ALL distinct layers: left & right "fluted-niche" panels with sampled wood colors, center "curved-gypsum-sweep" with smooth 8-12 point S-curve contourUV & ledCurveUV, optional lower curved stone "curved-gypsum-sweep", AND the circular "focal-frame" ("shape": "circle", "ledHalo": true) — NEVER flatten curved backlit designs into plain rectangular "stepped-relief" blocks!
- Measure "referenceCropUV": [uMin, vMin, uMax, vMax] carefully so ONLY the feature wall itself is cropped (zero ceiling, zero floor, zero foreground furniture).
- Use "wall-sconce" for wall-mounted light fixtures sitting on top of fluted panels or frames (never use focal-frame for small sconces).
- For architectural recessed backlit curved cutouts/sweeps (like modern TV walls with niches/console), use "curved-gypsum-sweep" with 6-10 accurate control points in contourUV and trace the glowing cove edge in ledCurveUV.`;

const VISION_FLOOR_SPEC_PROMPT = `You are a senior exhibition architecture, sculptural installation & bespoke joinery CAD director.
Analyze the attached reference photograph/sketch, user request, and live site/scale context, and output ONLY a single valid JSON object matching this exact TypeScript schema (NO markdown fences, NO prose):

{
  "kind": "floor-installation",
  "title": "Short Architectural Title",
  "referenceCropUV": [0.10, 0.08, 0.90, 0.92], // tight [uMin, vMin, uMax, vMax] of the standalone unit inside the photo
  "widthMm": 1400,
  "depthMm": 1400,
  "heightMm": 3000,
  "fullCeilingHeight": true,
  "baseDeck": null | { "shape": "circle" | "rect", "widthMm": 1400, "depthMm": 1400, "heightMm": 80, "colorRgb": [0.70,0.57,0.36], "ledEdge": true },
  "modules": [
    // Pick the module(s) that match the reference photo & request:
    { "kind": "sculpted-column", "label": "Tulip / Fluted Sculptural Feature", "profileRV": [[320,0.0],[215,0.38],[260,0.62],[460,0.84],[610,1.0]], "petalCount": 14, "ribDepthMm": 85, "ribThickMm": 20, "coreColorRgb": [0.44,0.29,0.18], "ribColorRgb": [0.54,0.36,0.21], "trimColorRgb": [0.74,0.60,0.38], "materialCode": "MDF_WALNUT_VEN_18MM", "crownHaloLed": true, "verticalAccentLeds": true },
    { "kind": "arch-pavilion", "label": "Curved Ribbed Pavilion", "ribCount": 7, "widthMm": 4000, "depthMm": 3200, "heightMm": 2900, "ribColorRgb": [0.88,0.84,0.78], "ledStrips": true },
    { "kind": "canopy-ring", "label": "Hanging Ring Signage", "outerRadiusMm": 1200, "innerRadiusMm": 1120, "heightMm": 420, "zBottomMm": 2400, "xMm": 0, "yMm": 0, "colorRgb": [0.22,0.22,0.24], "ledUnderside": true },
    { "kind": "counter-unit", "label": "Reception / Display Counter", "xMm": 0, "yMm": 0, "widthMm": 2000, "depthMm": 720, "heightMm": 1050, "fluted": true, "bodyColorRgb": [0.52,0.36,0.22], "topColorRgb": [0.92,0.90,0.86], "ledToeKick": true },
    { "kind": "backdrop-tower", "label": "Backlit Showcase Wall", "xMm": 0, "yMm": 1100, "widthMm": 2600, "depthMm": 280, "heightMm": 2800, "lightboxPanel": true, "colorRgb": [0.92,0.90,0.87] }
  ]
}

CRITICAL RULES:
- Match the live space scale & palette! If replacing a full floor-to-ceiling column/gate/portal, set "fullCeilingHeight": true and heightMm to the space ceilingHeightMm (~3000 mm).
- Sample realistic material colors (0..1 sRGB) matching the uploaded reference photo & surrounding interior palette (walnut/oak timber, bronze PVD, matte gypsum, travertine, warm 2700K LED accents).`;

async function callGeminiOnce(
  apiKey: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  img: { mimeType: string; base64: string } | null,
  useThinkingBudget: boolean,
  jsonMode = false,
  useDeterministicSeed = true,
): Promise<{ ok: boolean; status: number; script: string | null; errorText?: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const userParts: Record<string, unknown>[] = [{ text: userPrompt }];
  if (img) {
    userParts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
  }
  const generationConfig: Record<string, unknown> = {
    temperature: jsonMode ? 0.0 : 0.15,
    maxOutputTokens: jsonMode ? 4096 : 6144,
    ...(jsonMode && useDeterministicSeed ? { topK: 1, seed: 42 } : {}),
    ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
  };
  if (useThinkingBudget && /^gemini-(?:2\.5|3)/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: jsonMode ? 512 : 1024 };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: userParts }],
      generationConfig,
    }),
    signal: AbortSignal.timeout(35_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    return { ok: false, status: res.status, script: null, errorText: errText.slice(0, 260) };
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text ?? '')
    .join('\n');
  return {
    ok: true,
    status: res.status,
    script: text ? stripCodeFences(text) : null,
  };
}

async function callLlmForScultaScript(
  provider: RequestProvider | null,
  userPrompt: string,
  referenceImageDataUrl?: string,
  opts?: { systemPrompt?: string; jsonMode?: boolean },
): Promise<LlmSynthesisResult> {
  const systemPrompt = opts?.systemPrompt ?? SCULTA_SYSTEM_PROMPT;
  const jsonMode = opts?.jsonMode === true;
  const providerType = provider?.providerType ?? 'gemini';
  const apiKey =
    provider?.apiKey ||
    (providerType === 'gemini' ? process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '' : '');
  if (!apiKey) return { script: null, error: 'No AI API key configured' };

  const img = parseDataImageUrl(referenceImageDataUrl);

  if (providerType === 'openai-compatible' && provider?.baseUrl) {
    const base = provider.baseUrl.replace(/\/+$/, '');
    const model = provider.modelId || 'gpt-4o-mini';
    const userContent = img
      ? [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } },
        ]
      : userPrompt;
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...(provider.headers ?? {}),
      },
      body: JSON.stringify({
        model,
        temperature: 0.22,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userContent },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      return { script: null, modelUsed: model, error: `OpenAI-compatible HTTP ${res.status}` };
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const content = data.choices?.[0]?.message?.content;
    return { script: content ? stripCodeFences(content) : null, modelUsed: model };
  }

  // Gemini REST API: always put battle-tested fast multimodal gemini-2.5-flash FIRST
  // (avoids 30s+ timeouts on experimental preview or slow Pro models), then fall back
  // through the user's configured model & candidates.
  const candidates = [
    'gemini-2.5-flash',
    ...(provider?.modelId ? [provider.modelId] : []),
    ...(provider?.modelCandidates ?? []),
    'gemini-2.0-flash',
  ].filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

  let lastErr = '';
  for (const model of candidates) {
    try {
      let resp = await callGeminiOnce(apiKey, model, systemPrompt, userPrompt, img, true, jsonMode, true);
      // If a model rejects thinkingConfig or seed with 400, immediately retry cleanly without those flags
      if (!resp.ok && resp.status === 400 && /thinking|seed|topK/i.test(resp.errorText ?? '')) {
        resp = await callGeminiOnce(apiKey, model, systemPrompt, userPrompt, img, false, jsonMode, false);
      }
      if (resp.ok && resp.script) {
        return { script: resp.script, modelUsed: model };
      }
      lastErr = `${model}: ${resp.errorText || `HTTP ${resp.status}`}`;
      console.warn('[Sculta Generate] Gemini candidate failed:', lastErr);
      // Stop cycling on authentication failures (401/403)
      if (resp.status === 401 || resp.status === 403) break;
    } catch (err) {
      lastErr = `${model}: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[Sculta Generate] Gemini candidate error:', lastErr);
    }
  }
  return { script: null, error: lastErr || 'Gemini returned empty output' };
}

function tryParseStructuredSpec(
  raw: string | null,
  placement: 'floor' | 'wall-side' | undefined,
): WallElevationSpec | FloorInstallationSpec | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1)) as Record<string, unknown>;
    if (
      placement === 'wall-side' &&
      parsed.kind === 'wall-elevation' &&
      Array.isArray(parsed.elements) &&
      parsed.elements.length > 0
    ) {
      return parsed as unknown as WallElevationSpec;
    }
    if (
      placement !== 'wall-side' &&
      parsed.kind === 'floor-installation' &&
      Array.isArray(parsed.modules) &&
      parsed.modules.length > 0
    ) {
      return parsed as unknown as FloorInstallationSpec;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Generates a scale-accurate floor-to-ceiling sculptural tulip/fluted architectural
 * feature script when fallback must preserve full ceiling height (e.g. replacing a
 * 3m feature column with a tulip gate or sculptural architectural pier).
 */
function buildScaleMatchedFullHeightFallbackScript(
  prompt: string,
  sceneContext?: SceneDesignContext | null,
): string {
  const H = Math.max(2400, Math.min(4500, Math.round(sceneContext?.spaceScale?.ceilingHeightMm ?? 3000)));
  const baseW = sceneContext?.selectedItem?.dimensionsMm?.[0] ?? 900;
  const R_BASE = Math.max(240, Math.min(600, Math.round(baseW * 0.42)));
  const R_WAIST = Math.max(170, Math.round(R_BASE * 0.72));
  const R_CROWN = Math.max(480, Math.min(1100, Math.round(R_BASE * 1.9)));
  const PETALS = /\b(tulip|lotus|petal|fluted|rib|gate)\b/i.test(prompt) ? 12 : 8;
  const isWarmWood = /walnut|oak|wood|timber|rotunda|duty free/i.test(
    `${prompt} ${sceneContext?.siteNature ?? ''} ${(sceneContext?.paletteHints ?? []).join(' ')}`,
  );
  const ribMat = isWarmWood ? 'MDF_WALNUT_VEN_18MM' : 'GYPSUM_BOARD_15MM';
  const ribCol = isWarmWood ? '(0.46, 0.31, 0.19)' : '(0.92, 0.90, 0.87)';

  return `# @assembly type=installation | division=06-Architectural-Joinery
units("mm")
H = ${H}  # [2400..4500, step=50] mm: Full Ceiling Height
R_BASE = ${R_BASE}  # [220..650, step=20] mm: Base Radius
R_WAIST = ${R_WAIST}  # [160..500, step=20] mm: Waist Radius
R_CROWN = ${R_CROWN}  # [420..1200, step=20] mm: Crown Flare Radius
PETALS = ${PETALS}  # [6..18, step=2] pcs: Sculpted Ribs

# @part plinth_ring | role=plinth | grain=N | edge=ALL | material=ALU_BRONZE_PVD
plinth_ring = cyl(R_BASE + 55, 80) | align(z, min, 0) | mat("ALU_BRONZE_PVD", color=(0.68, 0.56, 0.36)) | group("feature/plinth")

# @part sculptural_core | role=carcass | grain=N | edge=NONE | material=${ribMat}
sculptural_core = revolve([(R_BASE - 30, 80), (R_WAIST - 30, H * 0.42), (R_WAIST + 5, H * 0.65), (R_CROWN * 0.72, H - 90)], segs=32) | mat("${ribMat}", color=${ribCol}) | group("feature/core")

# @part crown_halo_led | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K
crown_halo_led = pipe(R_CROWN * 0.96, R_CROWN * 0.80, 36) | align(z, min, H - 90) | mat("LED_WARM_2700K", color=(1.0, 0.88, 0.65)) | group("feature/lighting")

# @part crown_cap_ring | role=metal | grain=N | edge=ALL | material=ALU_BRONZE_PVD
crown_cap_ring = pipe(R_CROWN + 30, R_CROWN * 0.68, 54) | align(z, min, H - 54) | mat("ALU_BRONZE_PVD", color=(0.68, 0.56, 0.36)) | group("feature/crown")

# @part tulip_petal_rib | role=battens | grain=L | edge=ALL | material=${ribMat}
_petal = extrude2d([(R_BASE - 28, 80), (R_BASE + 40, 80), (R_WAIST + 48, H * 0.42), (R_CROWN * 0.78, H * 0.76), (R_CROWN + 12, H - 90), (R_CROWN * 0.74, H - 90), (R_CROWN * 0.62, H * 0.76), (R_WAIST - 28, H * 0.42)], -12, 12) | rot(90, 0, 0) | mat("${ribMat}", color=${ribCol})
inst(_petal, at=[(0, 0, 0) for i in range(PETALS)], rot=[(0, 0, 360 * i / PETALS) for i in range(PETALS)], group="feature/petals", name="tulip_petal_rib")
`;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      prompt?: string;
      assemblyId?: string;
      placement?: 'floor' | 'wall-side';
      hostWall?: HostWallContextMm | null;
      sceneContext?: SceneDesignContext | null;
      baseScript?: string;
      referenceImageDataUrl?: string;
      referenceImageTitle?: string;
      applyReferenceSkin?: boolean;
      forceDepthRelief?: boolean;
      includeStep?: boolean;
    };

    const rawPrompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
    const hasRefImage = Boolean(parseDataImageUrl(body?.referenceImageDataUrl));
    // Opt-in photo skinning only: default renders true 3D sculpted CAD geometry & PBR materials
    // without printing foreground furniture (tables/vases/sofas) from room reference photos!
    const wantPhotoSkin = hasRefImage && body.applyReferenceSkin === true;
    const makeRefSkin = (
      cropUV?: [number, number, number, number],
      projection: 'planar-front' | 'cylindrical' = 'planar-front',
    ): ReferenceSkinOptions | null =>
      wantPhotoSkin && body.referenceImageDataUrl
        ? { imageDataUrl: body.referenceImageDataUrl, cropUV, projection }
        : null;
    const prompt =
      rawPrompt ||
      (hasRefImage
        ? body.placement === 'wall-side'
          ? `Faithfully reproduce the attached elevation wall architectural reference (${body.referenceImageTitle || 'uploaded photo'}): exact gypsum curves/reliefs, recessed shelving niches, fluted accents, LED light coves & console joinery`
          : `Faithfully reproduce the attached architectural reference (${body.referenceImageTitle || 'uploaded photo'}) as a bespoke fabricated 3D installation / unit matching the space scale and palette`
        : '');
    if (!prompt) {
      return NextResponse.json(
        { ok: false, error: 'Provide a `prompt` description or a reference photo.' },
        { status: 400 },
      );
    }

    const assemblyId = body.assemblyId?.trim() || `sculta_${Date.now().toString(36)}`;
    const hasLiveScultaEngine =
      Boolean(process.env.SCULTA_WORKER_URL?.trim()) ||
      (!process.env.VERCEL && Boolean(process.env.SCULTA_CLI_PATH?.trim()));

    const provider = readRequestProvider(req);
    const hasAiKey = Boolean(provider?.apiKey || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
    let aiFailureReason: string | null = null;

    // When both a live Sculta engine AND an LLM key are available (and caller did not
    // explicitly force direct Depth Anything V2 photo relief), synthesize bespoke CAD!
    const forceDepthRelief = body.forceDepthRelief === true && body.placement === 'wall-side' && hasRefImage;
    if (hasLiveScultaEngine && hasAiKey && !forceDepthRelief) {
      const wallContextText = body.hostWall
        ? `\nHost elevation wall dimensions (mm): width/developed_arc=${body.hostWall.wallLengthMm}, height=${body.hostWall.wallHeightMm}, thickness=${body.hostWall.wallThicknessMm}${
            body.hostWall.curveOffsetMm && Math.abs(body.hostWall.curveOffsetMm) >= 15
              ? `, curved_offset=${body.hostWall.curveOffsetMm}mm (author smoothly across X in [-${Math.round(body.hostWall.wallLengthMm / 2)}, +${Math.round(body.hostWall.wallLengthMm / 2)}]; our pipeline bends wide panels onto the curved wall face automatically!)`
              : ' (straight flat wall)'
          }. Openings to keep clear (u0..u1 along wall from start, z0..z1 vertically): ${JSON.stringify(body.hostWall.openingsMm)}.`
        : '';
      const sceneContextText = body.sceneContext ? `\n${formatSceneContextForPrompt(body.sceneContext)}` : '';
      const baseContext = body.baseScript
        ? `\nRefine/modify this existing Sculta-Pipe script while keeping valid Sculta-Pipe v0.4.6 syntax:\n${body.baseScript}`
        : '';
      const refHint = hasRefImage
        ? '\nA reference photograph / architectural sketch is attached. Carefully analyze its exact geometry, curves, layered gypsum sweeps, glowing LED coves, vertical niches/ribs, flared organic forms, proportions, and material tones, and sculpt a faithful multi-part Sculta-Pipe model that matches BOTH the reference design AND the live space scale/look-and-feel.'
        : '';
      const fullPrompt = `Design and author a workshop-fabricatable Sculta-Pipe v0.4.6 script for a ${
        body.placement === 'wall-side'
          ? 'custom elevation wall feature / sculptural gypsum art / decorative cladding addon'
          : 'bespoke standalone architectural installation, booth, kiosk, sculptural feature, or joinery unit'
      }:\nRequest: "${prompt}"${refHint}${wallContextText}${sceneContextText}${baseContext}`;

      const startedAi = Date.now();
      try {
        // ---- PRIMARY PATH: Deterministic Vision-AI Architectural Blueprint JSON -> Precision Sculta Compiler ----
        // Only skipped when refining an existing raw `baseScript` without a new reference photo.
        if (!body.baseScript || hasRefImage) {
          const cacheKey = computeBlueprintCacheKey({
            imageDataUrl: body.referenceImageDataUrl,
            prompt,
            placement: body.placement,
            hostWall: body.hostWall,
            sceneContext: body.sceneContext,
          });
          const cached = VISION_BLUEPRINT_CACHE.get(cacheKey);
          let structuredSpec: WallElevationSpec | FloorInstallationSpec | null = cached?.spec ?? null;
          let modelUsed = cached?.modelUsed ?? provider?.modelId ?? 'gemini-2.5-flash';
          const fromCache = Boolean(cached);

          if (!structuredSpec) {
            const specSystemPrompt =
              body.placement === 'wall-side' ? VISION_WALL_SPEC_PROMPT : VISION_FLOOR_SPEC_PROMPT;
            const specWallHint =
              body.placement === 'wall-side' && body.hostWall
                ? `\nDestination ceiling/wall height: ${body.hostWall.wallHeightMm}mm (total wall width ${body.hostWall.wallLengthMm}mm). Measure ALL u0..u1 and v0..v1 strictly inside the REFERENCE PHOTO's own [0..1 × 0..1] space and report its true "referenceAspectRatio" — do NOT manually crop or shift bays around destination doors; our CAD compiler automatically places your complete undistorted composition into the destination wall's clear solid zone(s) and cuts openings cleanly.`
                : wallContextText;
            const specUserPrompt = `Analyze the ${hasRefImage ? 'attached reference photo and ' : ''}request below and produce the exact deterministic structured architectural JSON blueprint:\nRequest: "${prompt}"${specWallHint}${sceneContextText}`;
            const specLlm = await callLlmForScultaScript(provider, specUserPrompt, body.referenceImageDataUrl, {
              systemPrompt: specSystemPrompt,
              jsonMode: true,
            });
            structuredSpec = tryParseStructuredSpec(specLlm.script, body.placement);
            modelUsed = specLlm.modelUsed ?? modelUsed;
            if (structuredSpec) {
              if (VISION_BLUEPRINT_CACHE.size >= MAX_BLUEPRINT_CACHE) {
                const oldestKey = VISION_BLUEPRINT_CACHE.keys().next().value;
                if (oldestKey) VISION_BLUEPRINT_CACHE.delete(oldestKey);
              }
              VISION_BLUEPRINT_CACHE.set(cacheKey, { spec: structuredSpec, modelUsed });
            }
          }

          if (structuredSpec) {
            const compiledScript =
              structuredSpec.kind === 'wall-elevation'
                ? compileWallElevationSpecToSculta(structuredSpec, body.hostWall)
                : compileFloorInstallationSpecToSculta(structuredSpec, body.sceneContext);
            const displayName = (
              structuredSpec.title ||
              rawPrompt ||
              body.referenceImageTitle ||
              'Custom Architectural Model'
            )
              .replace(/[-_]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 56);
            const isCylindrical =
              structuredSpec.kind === 'floor-installation' &&
              structuredSpec.modules.some((m) => m.kind === 'sculpted-column');
            const refSkin = makeRefSkin(
              structuredSpec.referenceCropUV,
              isCylindrical ? 'cylindrical' : 'planar-front',
            );
            const basRelief =
              structuredSpec.kind === 'wall-elevation' ? extractBasReliefDisplacement(structuredSpec) : null;
            if (basRelief && hasRefImage && body.referenceImageDataUrl) {
              const extractedHm = await tryExtractDepthReliefHeightmap(
                body.referenceImageDataUrl,
                basRelief.reliefCropUV ?? structuredSpec.referenceCropUV,
              );
              if (extractedHm) {
                basRelief.heightmap = extractedHm;
              }
            }
            const specAttempt = await compileScultaServerRequest({
              assemblyId,
              name: displayName,
              category: body.placement === 'wall-side' ? 'wall-addon' : 'installation',
              script: compiledScript,
              hostWall: body.hostWall,
              referenceSkin: refSkin,
              basRelief,
              includeStep: body.includeStep === true,
              includePng: true,
            });
            if (specAttempt.engine === 'sculta-worker' || specAttempt.engine === 'sculta-cli') {
              const curveInfo = specAttempt.curvedWallRadiusMm
                ? ` · curved R=${(specAttempt.curvedWallRadiusMm / 1000).toFixed(2)}m`
                : '';
              const opCount = body.hostWall?.openingsMm?.length ?? 0;
              const openingInfo =
                opCount > 0 ? ` · ${opCount} ${opCount === 1 ? 'opening' : 'openings'} cut out` : '';
              const reliefInfo = basRelief
                ? basRelief.heightmap
                  ? ` · exact photo 3D relief (Depth Anything V2)`
                  : ` · 3D sculpted ${basRelief.pattern}`
                : '';
              const skinInfo = specAttempt.referenceSkinApplied ? ' · photo-skinned' : '';
              const detInfo = fromCache ? ' · cached deterministic' : '';
              console.info(
                `[Sculta Generate] Vision Blueprint -> Sculta CAD synthesized ${specAttempt.manifest.parts.length} parts (${specAttempt.manifest.clashCount} clashes) via ${modelUsed} in ${Date.now() - startedAi}ms${detInfo}${reliefInfo}${openingInfo}${skinInfo}`,
              );
              return NextResponse.json({
                ...specAttempt,
                referenceCropUV: structuredSpec.referenceCropUV ?? specAttempt.referenceCropUV,
                aiSynthesized: true,
                aiNote: `AI Vision Blueprint (${modelUsed}) -> Sculta CAD (${specAttempt.manifest.parts.length} parts${reliefInfo}${openingInfo}${curveInfo}${skinInfo})`,
              });
            }
          }
        }

        // ---- SECONDARY PATH: Direct Raw Sculta-Pipe Synthesis + 2-Pass Syntax/Clash Repair ----
        const firstLlm = await callLlmForScultaScript(provider, fullPrompt, body.referenceImageDataUrl);
        let generated = firstLlm.script;
        let modelUsed = firstLlm.modelUsed ?? provider?.modelId ?? 'gemini';
        if (!generated) {
          aiFailureReason = firstLlm.error || 'AI returned empty script';
        } else if (!VALID_SCULTA_PRIMITIVE_RE.test(generated)) {
          aiFailureReason = 'AI output contained no valid Sculta geometry primitives';
          generated = null;
        }

        if (generated) {
          const prettyTitle = (rawPrompt || body.referenceImageTitle || 'Custom Reference Model')
            .replace(/[-_]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/\b\w/g, (ch) => (rawPrompt ? ch : ch.toUpperCase()))
            .slice(0, 56);
          const displayName = prettyTitle || 'Custom Reference Model';
          const rawSkin = makeRefSkin(undefined, body.placement === 'wall-side' ? 'planar-front' : 'planar-front');
          let attempt = await compileScultaServerRequest({
            assemblyId,
            name: displayName,
            script: generated,
            hostWall: body.hostWall,
            referenceSkin: rawSkin,
            includeStep: body.includeStep === true,
            includePng: true,
          });
          let bestCompiled =
            attempt.engine === 'sculta-worker' || attempt.engine === 'sculta-cli' ? attempt : null;

          // Up to 2 automatic compile + clash-repair passes:
          //   - Repairs syntax/DSL compilation errors
          //   - Repairs overlapping/z-fighting clashes (`clashCount > 0`) or under-detailed geometry (`parts < 5`)
          for (let repairPass = 0; repairPass < 2; repairPass++) {
            const compiledOk = attempt.engine === 'sculta-worker' || attempt.engine === 'sculta-cli';
            const clashes = compiledOk
              ? attempt.manifest.contacts.filter((c) => c.kind === 'Intersecting' && !c.allowedJoint)
              : [];
            const needsSyntaxFix = !compiledOk && Boolean(attempt.workerError);
            const needsQualityFix = compiledOk && (clashes.length > 0 || attempt.manifest.parts.length < 5);

            if (!needsSyntaxFix && !needsQualityFix) break;

            let diagnostic = '';
            if (needsSyntaxFix) {
              console.warn(`[Sculta Generate] Compile repair pass ${repairPass + 1} (${modelUsed}):`, attempt.workerError);
              diagnostic = `Your previous Sculta-Pipe script failed CAD compilation with error:\n${attempt.workerError}\n\nRemember: NO Python keywords (def/for/if/import/colons), loft() sections MUST be (z, [(x,y),...]), and include at least one named solid part!`;
            } else {
              const clashSummary = clashes
                .slice(0, 12)
                .map((c) => `${c.a} <-> ${c.b}`)
                .join(', ');
              const partBounds = attempt.manifest.parts
                .slice(0, 16)
                .map((p) => `${p.name}: X[${Math.round(p.bboxMinMm[0])}..${Math.round(p.bboxMaxMm[0])}] Y[${Math.round(p.bboxMinMm[1])}..${Math.round(p.bboxMaxMm[1])}] Z[${Math.round(p.bboxMinMm[2])}..${Math.round(p.bboxMaxMm[2])}]`)
                .join('\n');
              console.warn(
                `[Sculta Generate] Clash/detail repair pass ${repairPass + 1} (${modelUsed}): ${clashes.length} clashes, ${attempt.manifest.parts.length} parts`,
              );
              diagnostic =
                clashes.length > 0
                  ? `Your previous script compiled with ${clashes.length} OVERLAPPING PART CLASHES causing visible z-fighting:\nClashing pairs: ${clashSummary}\nCurrent part bounds (mm):\n${partBounds}\n\nFix ALL clashes by placing every part in strictly DISJOINT X, Y, or Z ranges (touching flush with zero overlap), keeping all parts inside X in [-W/2, +W/2] and Z in [0, H], and ensuring all major architectural elements from the reference photo (framed niches, shelves, curved gypsum layers, glowing LED strips, flutes, console) are richly detailed.`
                  : `Your previous script only produced ${attempt.manifest.parts.length} simple parts. Enrich it into 10–20 clash-free fabrication parts faithfully capturing all architectural details from the reference photo (framed niches, shelves, curved gypsum sweeps, warm LED coves, fluted accents, console/plinth).`;
            }

            const repairPrompt = `${fullPrompt}\n\n${diagnostic}\n\nPrevious script:\n${generated}\n\nOutput ONLY the fixed raw Sculta-Pipe v0.4.6 code (no markdown fences, no prose).`;
            const repairedLlm = await callLlmForScultaScript(provider, repairPrompt, body.referenceImageDataUrl);
            if (repairedLlm.script && VALID_SCULTA_PRIMITIVE_RE.test(repairedLlm.script)) {
              generated = repairedLlm.script;
              modelUsed = repairedLlm.modelUsed ?? modelUsed;
              attempt = await compileScultaServerRequest({
                assemblyId,
                name: displayName,
                script: generated,
                hostWall: body.hostWall,
                referenceSkin: rawSkin,
                includeStep: body.includeStep === true,
                includePng: true,
              });
              if (attempt.engine === 'sculta-worker' || attempt.engine === 'sculta-cli') {
                if (
                  !bestCompiled ||
                  attempt.manifest.clashCount < bestCompiled.manifest.clashCount ||
                  (attempt.manifest.clashCount === bestCompiled.manifest.clashCount &&
                    attempt.manifest.parts.length >= bestCompiled.manifest.parts.length)
                ) {
                  bestCompiled = attempt;
                }
              }
            } else {
              aiFailureReason = repairedLlm.error || attempt.workerError || null;
              break;
            }
          }

          if (bestCompiled) {
            const curveInfo = bestCompiled.curvedWallRadiusMm
              ? ` · curved R=${(bestCompiled.curvedWallRadiusMm / 1000).toFixed(2)}m`
              : '';
            console.info(
              `[Sculta Generate] AI Vision synthesized ${bestCompiled.manifest.parts.length} parts (${bestCompiled.manifest.clashCount} clashes) via ${modelUsed} in ${Date.now() - startedAi}ms`,
            );
            return NextResponse.json({
              ...bestCompiled,
              aiSynthesized: true,
              aiNote: `Dynamically modeled by AI Vision (${modelUsed}) + Sculta CAD${curveInfo}`,
            });
          }
          aiFailureReason = attempt.workerError || 'Sculta compiler rejected AI script';
        }
      } catch (err) {
        aiFailureReason = err instanceof Error ? err.message : String(err);
        console.warn('[Sculta Generate] AI script synthesis error:', aiFailureReason);
      }
    } else if (!hasAiKey) {
      aiFailureReason = 'No AI Studio API key connected';
    } else {
      aiFailureReason = 'Live Sculta CAD worker not configured';
    }

    // Direct Depth Anything V2 Small Photo-to-3D Bas-Relief path (requires ZERO AI Studio key!):
    // Whenever a user uploads a reference photo for an elevation wall and Vision-AI did not
    // produce a multi-zone blueprint (e.g. no AI key connected), run our live Depth Anything V2
    // worker directly to sculpt the actual 3D relief & CNC heightmap from their photo instead
    // of falling back to a generic rectangular wall template.
    if (
      body.placement === 'wall-side' &&
      hasRefImage &&
      body.referenceImageDataUrl &&
      hasLiveScultaEngine &&
      process.env.DEPTH_WORKER_URL?.trim()
    ) {
      const extractedHm = await tryExtractDepthReliefHeightmap(body.referenceImageDataUrl);
      if (extractedHm) {
        const directTitle = (
          rawPrompt ||
          body.referenceImageTitle ||
          '3D Photo Bas-Relief Wall'
        )
          .replace(/[-_]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 56);
        const directSpec: WallElevationSpec = {
          kind: 'wall-elevation',
          title: directTitle || '3D Photo Bas-Relief Wall',
          referenceAspectRatio: Math.max(0.75, Math.min(2.2, extractedHm.sourceAspect || 1.35)),
          distributionMode: 'continuous-relief',
          backingColorRgb: [0.93, 0.91, 0.87],
          coveTopLed: true,
          elements: [
            {
              kind: 'sculpted-bas-relief',
              label: directTitle || '3D Photo Bas-Relief',
              u0: 0.01,
              u1: 0.99,
              v0: 0.02,
              v1: 0.98,
              pattern: 'organic-swirl',
              reliefDepthMm: 64,
              colorRgb: [0.93, 0.91, 0.87],
              ledTopBottom: true,
            },
          ],
        };
        const directScript = compileWallElevationSpecToSculta(directSpec, body.hostWall);
        const directRelief = extractBasReliefDisplacement(directSpec);
        if (directRelief) {
          directRelief.heightmap = extractedHm;
        }
        const directAttempt = await compileScultaServerRequest({
          assemblyId,
          name: directSpec.title,
          category: 'wall-addon',
          script: directScript,
          hostWall: body.hostWall,
          referenceSkin: makeRefSkin(undefined, 'planar-front'),
          basRelief: directRelief,
          includeStep: false,
          includePng: true,
        });
        if (directAttempt.engine === 'sculta-worker' || directAttempt.engine === 'sculta-cli') {
          const curveInfo = directAttempt.curvedWallRadiusMm
            ? ` · curved R=${(directAttempt.curvedWallRadiusMm / 1000).toFixed(2)}m`
            : '';
          const opCount = body.hostWall?.openingsMm?.length ?? 0;
          const openingInfo =
            opCount > 0 ? ` · ${opCount} ${opCount === 1 ? 'opening' : 'openings'} cut out` : '';
          return NextResponse.json({
            ...directAttempt,
            aiSynthesized: false,
            aiNote: `Direct 3D Photo Relief via Depth Anything V2 (${extractedHm.width}×${extractedHm.height} heightfield${openingInfo}${curveInfo}) — connect AI Studio for full multi-zone joinery decomposition`,
          });
        }
      }
    }

    if (forceDepthRelief) {
      return NextResponse.json({ok:false,error:'No relief was generated. Check both workers and try a clearer photo.'}, {status:422});
    }

    // Scale-aware fallback: NEVER shrink a full floor-to-ceiling column/gate into a 1m reception counter!
    const needsFullHeightFeature =
      body.placement !== 'wall-side' &&
      (body.sceneContext?.selectedItem?.spansCeilingHeight === true ||
        /\b(floor[- ]?to[- ]?ceiling|tulip|lotus|petal|column|pillar|gate|portal|arch|canopy support)\b/i.test(
          `${prompt} ${body.sceneContext?.selectedItem?.name ?? ''}`,
        ));

    if (needsFullHeightFeature && hasLiveScultaEngine) {
      const fallbackScript = buildScaleMatchedFullHeightFallbackScript(prompt, body.sceneContext);
      const compiled = await compileScultaServerRequest({
        assemblyId,
        name: (rawPrompt || body.referenceImageTitle || 'Sculptural Architectural Feature').slice(0, 56),
        script: fallbackScript,
        category: 'installation',
        referenceSkin: makeRefSkin(undefined, 'cylindrical'),
        includeStep: body.includeStep === true,
        includePng: true,
      });
      return NextResponse.json({
        ...compiled,
        aiSynthesized: false,
        aiNote: `Scale-matched full-height sculptural feature (${aiFailureReason || 'fallback'})`,
      });
    }

    // Deterministic curated template compilation (runs through Sculta worker if configured, else pure-TS fallback)
    const matchedTemplate = matchPromptToScultaTemplate(prompt, body.placement);
    const dimOverrides = extractPromptDimOverrides(prompt, matchedTemplate);
    if (body.sceneContext?.selectedItem && body.placement !== 'wall-side') {
      const [selW, selD, selH] = body.sceneContext.selectedItem.dimensionsMm;
      const entry = getScultaTemplateEntry(matchedTemplate);
      if (dimOverrides.W === undefined && entry?.defaultParams.W !== undefined && selW >= 400) {
        const sp = entry.paramSpecs.find((s) => s.name === 'W');
        dimOverrides.W = sp ? Math.max(sp.min, Math.min(sp.max, Math.round(selW / sp.step) * sp.step)) : selW;
      }
      if (dimOverrides.D === undefined && entry?.defaultParams.D !== undefined && selD >= 300) {
        const sp = entry.paramSpecs.find((s) => s.name === 'D');
        dimOverrides.D = sp ? Math.max(sp.min, Math.min(sp.max, Math.round(selD / sp.step) * sp.step)) : selD;
      }
      if (dimOverrides.H === undefined && entry?.defaultParams.H !== undefined && selH >= 700) {
        const sp = entry.paramSpecs.find((s) => s.name === 'H');
        dimOverrides.H = sp ? Math.max(sp.min, Math.min(sp.max, Math.round(selH / sp.step) * sp.step)) : selH;
      }
    }

    const params = resolveTemplateParams(matchedTemplate, dimOverrides, body.hostWall);
    const compiled = await compileScultaServerRequest({
      assemblyId,
      name:
        rawPrompt && rawPrompt.length <= 56
          ? rawPrompt
          : body.referenceImageTitle || getScultaTemplateEntry(matchedTemplate)?.name,
      templateId: matchedTemplate,
      params,
      hostWall: body.hostWall,
      referenceSkin: makeRefSkin(undefined, 'planar-front'),
      includeStep: body.includeStep === true,
      includePng: true,
    });

    const curveInfo = compiled.curvedWallRadiusMm
      ? ` · curved R=${(compiled.curvedWallRadiusMm / 1000).toFixed(2)}m`
      : '';
    return NextResponse.json({
      ...compiled,
      aiSynthesized: false,
      aiNote: `Parametric template fallback${curveInfo} (${aiFailureReason || 'offline'})`,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Sculta model generation failed.' },
      { status: 500 },
    );
  }
}

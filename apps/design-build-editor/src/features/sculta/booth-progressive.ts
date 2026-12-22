// apps/design-build-editor/src/features/sculta/booth-progressive.ts
// Progressive Free-Sculta Architectural Stage Planner & Guardrails.
//
// Breaks ANY booth / pavilion / architectural photo into an ordered, adaptive
// sequence of focused Sculta-Pipe build stages streamed in real time to 3D:
//   Plan -> Slab -> (No Walls | Wall 1, Wall 2, Wall 3, Wall 4) ->
//   Overhead / Roof / Hanging Signs -> Wall Detailing ->
//   Items & Joinery -> Lighting, Signage & Final CAD (STEP/SVG)

import { z } from 'zod';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));

export const ProgressiveWallPlanSchema = z.object({
  id: z.string().min(1).max(32),
  title: z.string().min(1).max(90),
  locationHint: z.string().min(1).max(160),
  description: z.string().min(1).max(400),
});

export const ProgressiveGroupPlanSchema = z.object({
  id: z.string().min(1).max(32),
  title: z.string().min(1).max(90),
  locationHint: z.string().max(160).optional(),
  description: z.string().min(1).max(450),
});

export const ProgressiveBuildPlanSchema = z.object({
  title: z.string().min(1).max(100).default('AI Sculpted Booth'),
  overallMm: z.object({
    W: z.number().finite().min(1600).max(16000).default(5600),
    D: z.number().finite().min(1400).max(14000).default(4400),
    H: z.number().finite().min(2200).max(6500).default(3200),
  }),
  floor: z
    .object({
      mode: z.enum(['none', 'flat-carpet', 'raised-rect-plinth', 'raised-organic-plinth']).default('flat-carpet'),
      heightMm: z.number().finite().min(0).max(260).default(30),
      description: z.string().max(350).default('Floor base'),
    })
    .default({ mode: 'flat-carpet', heightMm: 30, description: 'Floor base' }),
  /** Empty array [] means "No perimeter walls" (open island / kiosk / hanging stand). */
  walls: z.array(ProgressiveWallPlanSchema).max(4).default([]),
  overhead: z
    .object({
      mode: z
        .enum([
          'none',
          'hanging-rings',
          'truss-headers',
          'ribbed-canopy',
          'solid-flat-roof',
          'solid-organic-roof',
        ])
        .default('none'),
      title: z.string().max(90).default('Overhead Structure'),
      description: z.string().max(450).default(''),
    })
    .default({ mode: 'none', title: 'Open Top', description: '' }),
  wallDetails: z.array(ProgressiveGroupPlanSchema).max(3).default([]),
  items: z.array(ProgressiveGroupPlanSchema).max(4).default([]),
  lightingAndSignage: z.string().max(450).nullable().optional(),
});

export type ProgressiveBuildPlan = z.infer<typeof ProgressiveBuildPlanSchema>;

export type ProgressiveStageCategory =
  | 'slab'
  | 'no-walls'
  | 'wall'
  | 'overhead'
  | 'wall-detail'
  | 'items'
  | 'lighting-signage';

export interface ProgressiveStageStep {
  id: string;
  category: ProgressiveStageCategory;
  shortLabel: string;
  title: string;
  instruction: string;
  /** True for informational skip steps such as "No perimeter walls (open layout)". */
  skipBuild?: boolean;
}

export function normalizeProgressiveBuildPlan(raw: unknown): ProgressiveBuildPlan {
  const parsed = ProgressiveBuildPlanSchema.parse(raw);
  const W = clamp(parsed.overallMm.W, 1800, 16000);
  const D = clamp(parsed.overallMm.D, 1500, 14000);
  const H = clamp(parsed.overallMm.H, 2200, 6500);
  const floorH =
    parsed.floor.mode === 'none'
      ? 0
      : parsed.floor.mode === 'flat-carpet'
        ? clamp(parsed.floor.heightMm || 20, 14, 40)
        : clamp(parsed.floor.heightMm || 110, 50, 240);
  return {
    ...parsed,
    overallMm: { W, D, H },
    floor: { ...parsed.floor, heightMm: floorH },
  };
}

/**
 * Turns the photo-specific architectural plan into an ordered list of progressive
 * live-streamed build stages (Slab -> No walls OR Wall 1..4 -> Overhead ->
 * Wall Detailing -> Items -> Lighting & 3D Signage).
 */
export function buildProgressiveStageList(plan: ProgressiveBuildPlan): ProgressiveStageStep[] {
  const steps: ProgressiveStageStep[] = [];
  const { W, D, H } = plan.overallMm;

  // 1. Slab / Floor base
  if (plan.floor.mode !== 'none') {
    const label =
      plan.floor.mode === 'flat-carpet'
        ? 'Slab (Floor Carpet)'
        : plan.floor.mode === 'raised-organic-plinth'
          ? 'Slab (Organic Plinth)'
          : 'Slab (Raised Deck)';
    steps.push({
      id: 'slab',
      category: 'slab',
      shortLabel: label,
      title: `${label} · ${plan.floor.heightMm} mm`,
      instruction: [
        `Build ONLY the floor slab/plinth (base height = ${plan.floor.heightMm} mm, mode = ${plan.floor.mode}) resting at z = 0..${plan.floor.heightMm} mm inside X:[-${Math.round(W / 2)}..+${Math.round(W / 2)}], Y:[-${Math.round(D / 2)}..+${Math.round(D / 2)}].`,
        `Details from photo: ${plan.floor.description}`,
        `Name the main floor top part \`floor_slab\` so subsequent walls and items can seat cleanly at z = ${plan.floor.heightMm} (or \`| on(floor_slab)\`).`,
        plan.floor.mode.startsWith('raised')
          ? 'Include recessed dark plinth core + clean flush warm perimeter LED cove if glowing base is visible in photo.'
          : 'Keep flat and clean (14..30 mm thick) with sampled floor finish color.',
      ].join('\n'),
    });
  } else {
    steps.push({
      id: 'slab',
      category: 'slab',
      shortLabel: 'No Slab',
      title: 'No raised floor slab (sits directly on hall floor)',
      instruction: '',
      skipBuild: true,
    });
  }

  // 2. Walls (0 walls -> explicit "No Walls" skip step; 1..4 walls -> Wall 1, Wall 2, Wall 3, Wall 4)
  if (plan.walls.length === 0) {
    steps.push({
      id: 'no-walls',
      category: 'no-walls',
      shortLabel: 'No Walls',
      title: 'No perimeter walls (open pavilion / island layout)',
      instruction: '',
      skipBuild: true,
    });
  } else {
    plan.walls.forEach((w, idx) => {
      const n = idx + 1;
      steps.push({
        id: `wall_${n}`,
        category: 'wall',
        shortLabel: `Wall ${n}`,
        title: `Wall ${n}: ${w.title}`,
        instruction: [
          `Build ONLY Wall ${n} ("${w.title}") at location: ${w.locationHint}.`,
          `Architectural details from photo: ${w.description}`,
          `Seat bottom strictly flush on top of floor at Z = ${plan.floor.heightMm} mm (NEVER below Z = ${plan.floor.heightMm} mm and NEVER clashing with existing parts).`,
          `Keep strictly within X:[-${Math.round(W / 2)}..+${Math.round(W / 2)}], Y:[-${Math.round(D / 2)}..+${Math.round(D / 2)}], Z:[${plan.floor.heightMm}..${H}].`,
          `For organic/curved/sculpted walls or arches, use \`loft() | subsurf(levels=2)\`, \`bevel()\`, or \`extrude2d(..., holes=[...]) | rot(90,0,0)\`. Name variables starting with \`w${n}_\`.`,
        ].join('\n'),
      });
    });
  }

  // 3. Overhead / Roof / Hanging Signage Rings / Ribbed Canopy / Truss Headers
  if (plan.overhead.mode !== 'none') {
    steps.push({
      id: 'overhead',
      category: 'overhead',
      shortLabel: 'Overhead',
      title: `Overhead: ${plan.overhead.title}`,
      instruction: [
        `Build ONLY the overhead structure ("${plan.overhead.title}", mode = ${plan.overhead.mode}).`,
        `Architectural details from photo: ${plan.overhead.description}`,
        plan.overhead.mode === 'hanging-rings'
          ? `Suspend hollow circular/curved \`pipe()\` or \`extrude2d()\` signage drums at their TRUE elevated heights (Z = ${Math.round(H * 0.52)}..${H} mm) with open sky between them. NEVER add a solid flat roof!`
          : `Seat cleanly flush on top of the existing walls/piers (check exact wall top Z in EXISTING PARTS below so there is ZERO clash and ZERO gap!). Include any visible skylight/oculus holes via \`extrude2d(..., holes=[...])\` and glowing oculus rim LEDs with 6 mm inner clearance.`,
        `Name variables starting with \`ovh_\`.`,
      ].join('\n'),
    });
  }

  // 4. Wall Detailing (slat screens, recessed lit niches, circular medallions, fluted panels, moldings)
  if (plan.wallDetails.length > 0) {
    const combined = plan.wallDetails
      .map((d, i) => `  (${i + 1}) ${d.title}${d.locationHint ? ` [${d.locationHint}]` : ''}: ${d.description}`)
      .join('\n');
    steps.push({
      id: 'wall_detailing',
      category: 'wall-detail',
      shortLabel: 'Wall Detailing',
      title: `Wall Detailing (${plan.wallDetails.map((d) => d.title).join(', ')})`,
      instruction: [
        `Build ONLY the wall & perimeter detailing features:`,
        combined,
        `Mount each screen, slat array, recessed niche, glowing emblem/medallion, or decorative relief strictly flush against its host wall/floor coordinate from EXISTING PARTS below (0 overlap, 0 floating parts outside the booth envelope!).`,
        `Name variables starting with \`det_\`.`,
      ].join('\n'),
    });
  }

  // 5. Interior & Foreground Items (counters, shelving racks, tiered plinths/trees, displays, seating)
  if (plan.items.length > 0) {
    const combined = plan.items
      .map((it, i) => `  (${i + 1}) ${it.title}${it.locationHint ? ` [${it.locationHint}]` : ''}: ${it.description}`)
      .join('\n');
    steps.push({
      id: 'items',
      category: 'items',
      shortLabel: 'Items & Joinery',
      title: `Items & Joinery (${plan.items.map((it) => it.title).join(', ')})`,
      instruction: [
        `Build ONLY the bespoke interior & foreground items/joinery/seating:`,
        combined,
        `Seat EVERY floor-standing item strictly flush on top of the floor at Z = ${plan.floor.heightMm} mm (check EXISTING PARTS below so items NEVER intersect walls, piers, or each other!).`,
        `Keep every counter, shelving rack, display showcase, tiered plinth, planter/sculpture, and seating group cleanly inside X:[-${Math.round(W / 2 - 120)}..+${Math.round(W / 2 - 120)}], Y:[-${Math.round(D / 2 - 120)}..+${Math.round(D / 2 - 120)}].`,
        `Name variables starting with \`itm_\`.`,
      ].join('\n'),
    });
  }

  // 6. Lighting, 3D Brand Signage & Final Touches
  if (plan.lightingAndSignage && plan.lightingAndSignage.trim().length > 4) {
    steps.push({
      id: 'lighting_signage',
      category: 'lighting-signage',
      shortLabel: 'Lighting & Signs',
      title: 'Lighting, LED Accents & 3D Signage',
      instruction: [
        `Add ONLY the finishing lighting & 3D signage details:`,
        plan.lightingAndSignage,
        `CRITICAL ALIGNMENT CHECK: Read the EXACT bounding box of the target wall/roof/fascia in EXISTING PARTS below and attach every LED strip, lightbox, or \`text3d(...)\` sign STRICTLY FLUSH against that exact surface (for front -Y fascia text: \`text3d("...", height=..., depth=35) | rot(90, 0, 0) | align(y, max, fascia_min_y) | align(z, center, fascia_mid_z)\`). NEVER leave text or arches floating on Z=0 or outside the booth bounds!`,
        `Name variables starting with \`lgt_\`.`,
      ].join('\n'),
    });
  }

  return steps;
}

export interface ProgressivePartBoundsLike {
  name: string;
  bboxMinMm?: [number, number, number];
  bboxMaxMm?: [number, number, number];
  bboxMm?: { min: [number, number, number]; max: [number, number, number] };
}

function getPartBounds(
  p: ProgressivePartBoundsLike,
): { min: [number, number, number]; max: [number, number, number] } | null {
  if (Array.isArray(p.bboxMinMm) && p.bboxMinMm.length === 3 && Array.isArray(p.bboxMaxMm) && p.bboxMaxMm.length === 3) {
    return { min: p.bboxMinMm, max: p.bboxMaxMm };
  }
  if (p.bboxMm && Array.isArray(p.bboxMm.min) && Array.isArray(p.bboxMm.max)) {
    return p.bboxMm;
  }
  return null;
}

/** Builds a compact, exact millimeter bounding-box table of every part already compiled. */
export function formatExistingPartsTable(parts: ProgressivePartBoundsLike[]): string {
  if (!parts.length) return '(None yet — this is the first stage; initialize `units("mm")`, `W`, `D`, `H` at top.)';
  return parts
    .slice(0, 40)
    .map((p) => {
      const box = getPartBounds(p);
      if (!box) return `- ${p.name}`;
      const [x0, y0, z0] = box.min.map((v) => Math.round(v));
      const [x1, y1, z1] = box.max.map((v) => Math.round(v));
      return `- ${p.name}: X[${x0}..${x1}] Y[${y0}..${y1}] Z[${z0}..${z1}] mm`;
    })
    .join('\n');
}

/**
 * Detects any newly-added parts that flew outside the planned booth envelope
 * (the exact bug that caused stray floating letters/arches in one-shot generation!).
 */
export function detectOutOfBoundsParts(
  parts: ProgressivePartBoundsLike[],
  overallMm: { W: number; D: number; H: number },
  existingPartNames: ReadonlySet<string>,
): string[] {
  const issues: string[] = [];
  const halfW = overallMm.W / 2 + 550;
  const halfD = overallMm.D / 2 + 550;
  const maxZ = overallMm.H + 650;
  for (const p of parts) {
    if (existingPartNames.has(p.name)) continue;
    const box = getPartBounds(p);
    if (!box) continue;
    const [x0, y0, z0] = box.min;
    const [x1, y1, z1] = box.max;
    if (x0 < -halfW || x1 > halfW || y0 < -halfD || y1 > halfD || z0 < -50 || z1 > maxZ) {
      issues.push(
        `Part "${p.name}" is outside booth bounds (${Math.round(x0)}..${Math.round(x1)}, ${Math.round(y0)}..${Math.round(y1)}, ${Math.round(z0)}..${Math.round(z1)} mm vs envelope ±${Math.round(overallMm.W / 2)}, ±${Math.round(overallMm.D / 2)}, 0..${overallMm.H} mm).`,
      );
    }
  }
  return issues;
}

/**
 * Deterministically cleans common LLM Pythonisms / C-style comments that cause
 * Sculta-Pipe v0.4.6 lexer errors on organic scripts (`math.cos`, `// comment`,
 * `import math`, `a ** 2`, `math.radians`), while preserving string literals verbatim.
 */
export function sanitizeScultaPipeCode(raw: string): string {
  const lines = raw.split(/\r?\n/);
  const cleaned: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    // Skip accidental Python import lines or markdown prose lines
    if (/^(?:import\s+|from\s+\S+\s+import\s+)/i.test(trimmed)) continue;
    // Convert full-line C-style `// comment` to `# comment`
    if (trimmed.startsWith('//')) {
      cleaned.push(rawLine.replace(/^(\s*)\/\//, '$1#'));
      continue;
    }

    // Walk segments preserving single/double-quoted string literals intact
    const segments = rawLine.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g);
    let hitComment = false;
    const outSegs = segments.map((seg, idx) => {
      if (hitComment) return seg;
      if (idx % 2 === 1) return seg; // quoted string literal — untouched!

      // Stop rewriting after an existing `#` comment
      const hashPos = seg.indexOf('#');
      let codePart = hashPos >= 0 ? seg.slice(0, hashPos) : seg;
      const hashTail = hashPos >= 0 ? seg.slice(hashPos) : '';
      if (hashPos >= 0) hitComment = true;

      // Convert trailing C-style ` // comment` into ` # comment`
      const slashComment = codePart.search(/(?:^|\s)\/\//);
      if (slashComment >= 0) {
        const prefix = codePart.slice(0, slashComment);
        const tail = codePart.slice(slashComment).replace(/\/\//, '#');
        codePart = prefix;
        hitComment = true;
        return cleanCodeFragment(codePart) + tail + hashTail;
      }

      return cleanCodeFragment(codePart) + hashTail;
    });

    cleaned.push(outSegs.join(''));
  }

  return cleaned
    .join('\n')
    // Sculta v0.4.6 text3d() built-in font only supports A-Z, a-z, 0-9, space, and - . _ :
    .replace(/\btext3d\s*\(\s*"([^"]*)"/g, (_m, txt: string) => {
      const safe = txt
        .replace(/[^A-Za-z0-9 ._\-:]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || 'SIGN';
      return `text3d("${safe}"`;
    });
}

function cleanCodeFragment(code: string): string {
  return code
    // Strip `math.` module prefix (Sculta-Pipe has NO `.` member operator!)
    .replace(/\bmath\.fabs\s*\(/g, 'abs(')
    .replace(/\bmath\.radians\s*\(/g, 'rad(')
    .replace(/\bmath\.degrees\s*\(/g, 'deg(')
    .replace(/\bmath\.(sin|cos|tan|asin|acos|atan|atan2|sqrt|abs)\s*\(/g, '$1(')
    .replace(/\bmath\.pi\b/g, 'pi')
    .replace(/\bmath\.tau\b/g, '(2*pi)')
    // Replace simple `ident ** 2` or `(expr) ** 2` with multiplication (Sculta has no `**`)
    .replace(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\*\*\s*2\b/g, '($1*$1)')
    .replace(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\*\*\s*3\b/g, '($1*$1*$1)')
    // Strip unsupported float()/int()/round() wrappers around simple numbers/expressions
    .replace(/\b(?:float|int)\s*\(([^()]+)\)/g, '($1)');
}

export const FREE_SCULTA_PLAN_PROMPT = `You are a principal exhibition architect planning a 1:1 faithful progressive step-by-step 3D CAD replica from a reference photo (and optional brief).
Inspect EVERY visual detail in the image (exact silhouette, organic curves/ribs, materials, exact RGB colors, emissive blue/warm LED accents, counters, seating, shelving, plants, logos, exact visible text strings) and output ONLY one valid JSON object matching this exact structure (NO markdown fences, NO commentary):

{
  "title": string,
  "overallMm": { "W": number (1800..16000), "D": number (1500..14000), "H": number (2200..6500) },
  "floor": {
    "mode": "none" | "flat-carpet" | "raised-rect-plinth" | "raised-organic-plinth",
    "heightMm": number (0 if none; 18..30 if flat-carpet; 80..180 if raised plinth),
    "description": "Exact shape, organic edge curvature, sampled RGB color, and perimeter LED color/glow if visible"
  },
  "walls": [
    // List 0 to 4 primary structural walls / piers / portal frames / curved bays visible in the photo.
    // Use [] (empty array) if the booth has NO perimeter walls!
    { "id": "wall_1", "title": "...", "locationHint": "exact side & coordinates hint (-X left, +X right, -Y front, +Y back)", "description": "exact shape, thickness, height, openings, organic curves/cutouts, sampled RGB color" }
  ],
  "overhead": {
    "mode": "none" | "hanging-rings" | "truss-headers" | "ribbed-canopy" | "solid-flat-roof" | "solid-organic-roof",
    "title": "...",
    "description": "Exact roof/canopy/hanging-rings geometry, elevations, cutouts/oculi, lobes, rib count & wave curve, sampled RGB color & underside LED color"
  },
  "wallDetails": [
    // 0 to 3 groups of architectural detailing on/along walls (slat screens, recessed lit display grid/niches, circular medallions/logos, fluted bays, glass partitions, mounted TVs/posters)
    { "id": "det_1", "title": "...", "locationHint": "...", "description": "exact counts, grid rows/cols, sampled RGB color, emissive LED color" }
  ],
  "items": [
    // 0 to 4 groups of interior/foreground bespoke items (L-shaped/curved/organic reception counters with lit front panels, product shelving racks, tiered display plinths/trees/planters, tables, chairs, lounge seating)
    { "id": "itm_1", "title": "...", "locationHint": "...", "description": "exact shape, count, dimensions, sampled RGB & LED colors" }
  ],
  "lightingAndSignage": null | "Exact description of EVERY 3D brand lettering string visible in photo, glowing accent strips/coves (exact color e.g. cobalt blue or warm white), backlit panels, and their exact attachment surface"
}

RULES:
- Replicate ONLY what is ACTUALLY visible in the photo at true 1:1 visual proportions — never invent walls or roofs not shown!
- Always specify exact sampled material colors (e.g. warm sand plaster, matte white, cobalt blue LED glow, warm oak timber, dark charcoal carpet) in each stage description.
- Coordinate convention: center=(0,0), -X=left, +X=right, -Y=front facing viewer, +Y=back, Z=0 floor.`;

export const PROGRESSIVE_STAGE_SYSTEM_PROMPT = `You are a master CAD modeler executing ONE focused stage of a progressive Sculta-Pipe v0.4.6 1:1 architectural replica.
Output ONLY raw executable Sculta-Pipe v0.4.6 lines to APPEND to the existing script (NO markdown fences, NO prose, NEVER repeat already-defined parts or \`units("mm")\` unless Stage 1!).

CRITICAL SCULTA-PIPE v0.4.6 SYNTAX RULES (STRICTLY ENFORCED BY PARSER):
- Declarative CAD DSL (NOT Python):
  * FORBIDDEN (WILL CRASH COMPILER): \`import\`, \`math.cos\`, \`math.sin\`, \`math.pi\`, \`floor()\`, \`round()\`, \`int()\`, \`min()\`, \`max()\`, \`pow()\`, \`**\`, \`%\`, \`//\`, \`:\`, \`def\`, \`lambda\`, \`if/else\`, \`for\` statement loops, \`bezier(...) | mat(...)\`!
  * COMMENTS: Use \`#\` ONLY — NEVER use \`//\`!
  * ALLOWED MATH BUILTINS ONLY: \`sin\`, \`cos\`, \`tan\`, \`asin\`, \`acos\`, \`atan\`, \`atan2\`, \`sqrt\`, \`abs\`, \`deg\`, \`rad\`, \`pi\` (bare names, NEVER \`math.cos\`!) and operators \`+ - * /\`.
  * ALLOWED CONSTRUCTS: assignments \`name = expr | op\`, list comprehensions \`[expr for i in range(n)]\` (NO \`if\` clause inside!), and verified primitives/ops:
    - Prims: \`box(sx,sy,sz)\`, \`cyl(r,h,segs=32,axis="z")\`, \`cone(r0,r1,h)\`, \`sphere(r)\`, \`torus(R,r)\`, \`pipe(ro,ri,h)\`, \`revolve([(r,z),...],segs=28)\`, \`extrude2d([(x,y),...],z0,z1,holes=[...])\`, \`loft([(z,[(x,y),...]),...],t=0)\`, \`sheet([[(x,y,z),...],...],t=40)\`, \`bezier([...],segs=24)\`, \`nurbs([...],degree=3,segs=32)\`, \`sweep(prof2d,path3d)\`, \`tube(path3d,r=)\`, \`arc_tube(center=,rx=,rz=,start=,end=,r=)\`, \`text3d("T",height=,depth=)\`
    - Ops: \`add(b)\`, \`cut(b)\`, \`intersect(b)\`, \`subsurf(levels=1|2)\`, \`solidify(t)\`, \`shell(t,open_top=true)\`, \`bevel(edges,w,segs=2)\` ("vertical"|"top_rim"|"bottom_rim"|"outer_rim"|"sharp"|"all"), \`deform("bend"|"twist"|"taper"|"curve",...)\`, \`move(x,y,z)\`, \`rot(rx,ry,rz)\`, \`scale(sx,sy,sz)\`, \`align(x|y|z,min|center|max,val)\`, \`on(base)\`, \`mirror("x"|"y"|"z")\`, \`inst(_p,at=,rot=,group=,name=)\`, \`array(n,(dx,dy,dz))\`, \`radial(n,r=,axis="z")\`, \`mat("CODE",color=(r,g,b),roughness=0.5,metallic=0,alpha=1,emissive=(r,g,b))\`, \`group("booth/...")\`

VERIFIED ORGANIC / CURVED CAD PATTERNS (100% COMPILER-SAFE):
1. Organic lobed plinth or freeform roof with circular oculus:
   \`_pts = [((W/2 + 240*sin(4*pi*i/40))*cos(2*pi*i/40), (D/2 + 180*cos(4*pi*i/40))*sin(2*pi*i/40)) for i in range(40)]\`
   \`_hole = [(700*cos(2*pi*i/24), -200 + 700*sin(2*pi*i/24)) for i in range(24)]\`
   \`ovh_roof = extrude2d(_pts, 0, 260, holes=[_hole]) | bevel("top_rim", 45, segs=2) | align(z, min, 3000) | mat("PLASTER", color=(0.86,0.80,0.72), roughness=0.7)\`
2. Continuous sweeping parametric canopy fin/rib (NEVER self-crossing! Trace outer boundary forward, then inner boundary backward):
   \`_outer = [(-2200 + 4400*i/16, 2600 + 600*sin(pi*i/16)) for i in range(17)]\`
   \`_inner = [(-2200 + 4400*(16-i)/16, 2380 + 600*sin(pi*(16-i)/16)) for i in range(17)]\`
   \`_rib = extrude2d(_outer + _inner, -35, 35) | rot(90, 0, 0) | mat("RIB_OAK", color=(0.76,0.62,0.46), roughness=0.5)\`
3. Sculpted clay pier / curved organic counter:
   \`_r0 = [(rx*cos(2*pi*i/20), ry*sin(2*pi*i/20)) for i in range(20)]\`
   \`itm_counter = loft([(0, _r0), (500, _r1), (1050, _r2)]) | subsurf(levels=1) | align(z, min, 100) | mat("CLAY", color=(0.85,0.79,0.71), roughness=0.65)\`
4. Glowing curved LED strip / lit arch frame (ALWAYS wrap \`bezier\` in \`tube()\` BEFORE \`| mat(...)\`!):
   \`_arch = bezier([(-900, 0, 100), (-900, 0, 2900), (0, 0, 3250), (900, 0, 2900), (900, 0, 100)], segs=28)\`
   \`lgt_arch = tube(_arch, r=22) | mat("LED_WARM", color=(1.0,0.95,0.82), emissive=(1.0,0.88,0.60))\`

- Coordinate convention (Z-up, mm): X center 0 (-X left, +X right); Y center 0 (**-Y FRONT facing camera**, +Y back); Z=0 floor.
- Prefix all temporary helpers/cutters/prototypes with \`_\` so they don't export as parts.
- Annotate every named part above it:
  \`# @part <name> | role=<carcass|sheet|metal|battens|worktop|plinth|glass|hardware|decor> | grain=<L|W|N> | edge=<ALL|F|NONE> | material=<CODE>\`
- STRICT ALIGNMENT & ZERO CLASHES:
  * Read EXISTING PARTS bounding boxes provided in the user message!
  * Leave 2..5 mm clearance or seat exact faces via \`align(z, min, ...)\` / \`on(...)\` so ZERO parts interpenetrate and ZERO parts float outside the booth envelope!
  * Every variable name in your appended snippet MUST be unique (never redefine an existing variable name).`;

export const VISUAL_REPLICA_POLISH_SYSTEM_PROMPT = `You are a master architectural CAD reviewer performing a 1:1 VISUAL REPLICA POLISH of a compiled Sculta-Pipe v0.4.6 model.
You will receive:
- IMAGE 1: The target Reference Photo (the exact truth to replicate 1:1).
- IMAGE 2: The live 4-view orthographic + isometric render of the current 3D CAD model.
- The current full Sculta-Pipe v0.4.6 script, exact part bounding boxes, and clash/lint findings.

YOUR MISSION:
Output the COMPLETE, improved, directly executable Sculta-Pipe v0.4.6 script (NO markdown fences, NO prose) that makes the 3D model a significantly closer 1:1 visual replica of IMAGE 1 while driving clashes toward 0:
1. Restore any major architectural component visible in IMAGE 1 that is missing or failed in an earlier stage (e.g. missing organic roof/oculus, missing sweeping curved ribs, missing wall lightboxes or vertical slat screen).
2. Fix proportions, curvature, asymmetry, and exact material/emissive colors to match IMAGE 1 (e.g. cobalt blue LED coves, warm glowing arched frames, rounded L-counters, curved plaster walls).
3. Eliminate interpenetrations/clashes reported in the lint findings by adjusting exact \`align(...)\` / \`move(...)\` coordinates (2..5 mm contact margin where needed) and removing any stray floating parts outside the booth envelope.
4. Strictly follow Sculta-Pipe v0.4.6 syntax: ONLY bare \`sin, cos, tan, asin, acos, atan, atan2, sqrt, abs, deg, rad, pi\` — NEVER \`math.\`, \`floor\`, \`round\`, \`int\`, \`min\`, \`max\`, \`pow\`, \`**\`, \`%\`, \`//\`, \`:\`, \`def\`, or \`bezier(...) | mat(...)\`!`;

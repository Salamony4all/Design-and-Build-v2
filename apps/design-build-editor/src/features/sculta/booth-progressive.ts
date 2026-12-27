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

const ROOF_MODES_REQUIRING_SUPPORTS = new Set([
  'solid-organic-roof',
  'solid-flat-roof',
  'ribbed-canopy',
  'truss-headers',
]);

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

  // Structural load-path rule: a solid roof, organic shell, ribbed canopy, or truss header
  // can NEVER float in mid-air with `walls: []`! Synthesize supporting wall/pier stages
  // so walls/piers/arches span continuously from floor_top up to roof_bottom.
  let walls = parsed.walls;
  if (walls.length === 0 && ROOF_MODES_REQUIRING_SUPPORTS.has(parsed.overhead.mode)) {
    const isOrganic = parsed.overhead.mode === 'solid-organic-roof' || parsed.floor.mode === 'raised-organic-plinth';
    walls = [
      {
        id: 'wall_1',
        title: isOrganic ? 'Left & Back Sculpted Shell Wall' : 'Left & Back Structural Wall / Piers',
        locationHint: `-X left side and +Y back perimeter spanning Z=${floorH}..${Math.round(H * 0.9)} mm`,
        description: isOrganic
          ? `Continuous thick sculpted clay/plaster enclosure (260..360 mm thick) wrapping from left (-X) across the back (+Y) wall to physically support the overhead canopy (${parsed.overhead.description || parsed.title}). Include smooth curved corners and openings visible in the photo.`
          : `Solid load-bearing back/left structural walls or piers (200..300 mm thick) reaching cleanly from the floor up to the overhead header (${parsed.overhead.description || parsed.title}).`,
      },
      {
        id: 'wall_2',
        title: isOrganic ? 'Right Arched Portal / Support Pier' : 'Right Structural Frame / Columns',
        locationHint: `+X right side spanning Z=${floorH}..${Math.round(H * 0.9)} mm`,
        description: isOrganic
          ? `Thick solid sculpted right portal arch / structural pier (240..320 mm thick) physically supporting the right side of the roof from floor to canopy, with any visible arch opening or slat bay.`
          : `Solid right-side structural pier, portal frame, or load-bearing columns (200..300 mm thick) reaching cleanly from floor to overhead header.`,
      },
    ];
  }

  return {
    ...parsed,
    overallMm: { W, D, H },
    floor: { ...parsed.floor, heightMm: floorH },
    walls,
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
  /** Authoritative support result for each physical component from the shop audit. */
  supported?: boolean;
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
export function formatExistingPartsTable(parts: ProgressivePartBoundsLike[], maxRows = 60): string {
  if (!parts.length) return '(None yet — this is the first stage; initialize `units("mm")`, `W`, `D`, `H` at top.)';
  const rows = parts.slice(0, maxRows).map((p) => {
    const box = getPartBounds(p);
    if (!box) return `- ${p.name}`;
    const [x0, y0, z0] = box.min.map((v) => Math.round(v));
    const [x1, y1, z1] = box.max.map((v) => Math.round(v));
    return `- ${p.name}: X[${x0}..${x1}] Y[${y0}..${y1}] Z[${z0}..${z1}] mm`;
  });
  if (parts.length > maxRows) {
    rows.push(`... (+${parts.length - maxRows} additional parts summarized; full support/clash checks ran across all ${parts.length} parts)`);
  }
  return rows.join('\n');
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

export interface ProgressiveContactLike {
  a: string;
  b: string;
  kind: string;
  minDistanceMm?: number;
  allowedJoint?: boolean;
}

export interface ProgressiveLintFindingLike {
  code?: string;
  part?: string;
  message?: string;
}

/**
 * Checks structural load-path continuity from the floor upward using both
 * Sculta's B-Rep contact graph and millimeter bounding-box proximity (tolerance 45 mm).
 * Any non-suspended part unreachable from the ground is flagged as FLOATING IN MID-AIR!
 */
export function detectFloatingParts(
  parts: ProgressivePartBoundsLike[],
  contacts: ProgressiveContactLike[] = [],
  floorTopZmm = 120,
  allowSuspendedOverhead = false,
): string[] {
  if (parts.every((part) => typeof part.supported === 'boolean')) {
    return parts.filter((part) => !part.supported)
      .map((part) => `Part "${part.name}" is FLOATING without a verified support path.`);
  }
  const boundsByName = new Map<string, { min: [number, number, number]; max: [number, number, number] }>();
  for (const p of parts) {
    const b = getPartBounds(p);
    if (b) boundsByName.set(p.name, b);
  }
  const names = Array.from(boundsByName.keys());

  const adj = new Map<string, Set<string>>();
  for (const n of names) adj.set(n, new Set());

  for (const c of contacts) {
    if ((c.kind === 'FlushContact' || c.kind === 'Intersecting' || (c.kind === 'NearGap' && (c.minDistanceMm ?? 99) <= 25)) && adj.has(c.a) && adj.has(c.b)) {
      adj.get(c.a)!.add(c.b);
      adj.get(c.b)!.add(c.a);
    }
  }

  // Also link parts whose AABBs touch/overlap within 45 mm (covers subtle bevel/cove gaps)
  const tol = 45;
  for (let i = 0; i < names.length; i++) {
    const aName = names[i]!;
    const a = boundsByName.get(aName)!;
    for (let j = i + 1; j < names.length; j++) {
      const bName = names[j]!;
      const b = boundsByName.get(bName)!;
      const overlapX = a.min[0] <= b.max[0] + tol && b.min[0] <= a.max[0] + tol;
      const overlapY = a.min[1] <= b.max[1] + tol && b.min[1] <= a.max[1] + tol;
      const overlapZ = a.min[2] <= b.max[2] + tol && b.min[2] <= a.max[2] + tol;
      if (overlapX && overlapY && overlapZ) {
        adj.get(aName)!.add(bName);
        adj.get(bName)!.add(aName);
      }
    }
  }

  const groundedMaxZ = Math.max(floorTopZmm + 55, 80);
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const n of names) {
    const b = boundsByName.get(n)!;
    if (b.min[2] <= groundedMaxZ) {
      visited.add(n);
      queue.push(n);
    }
  }

  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const nxt of adj.get(cur) ?? []) {
      if (!visited.has(nxt)) {
        visited.add(nxt);
        queue.push(nxt);
      }
    }
  }

  const floating: string[] = [];
  for (const n of names) {
    if (visited.has(n)) continue;
    if (allowSuspendedOverhead && /^(?:ovh_|lgt_ring|ring_|hang_)/i.test(n)) continue;
    const b = boundsByName.get(n)!;
    floating.push(
      `Part "${n}" is FLOATING in mid-air at Z[${Math.round(b.min[2])}..${Math.round(b.max[2])}] mm with NO supporting floor/wall/pier contact!`,
    );
  }
  return floating;
}

/** Formats exact clashing part pairs from Sculta lint findings & contacts so AI knows WHICH parts overlap. */
export function formatClashReport(
  lintFindings: ProgressiveLintFindingLike[] = [],
  contacts: ProgressiveContactLike[] = [],
): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const permittedPairs = new Set(
    contacts
      .filter((c) => c.allowedJoint)
      .map((c) => [c.a, c.b].sort().join('\0')),
  );
  for (const f of lintFindings) {
    if (f.code === 'PART_INTERSECTION' || f.code === 'GRAZING_GAP') {
      if (f.code === 'PART_INTERSECTION') {
        const parts = (f.part ?? '').split('<->').map((s) => s.trim());
        if (parts.length === 2 && permittedPairs.has([parts[0], parts[1]].sort().join('\0'))) continue;
      }
      const msg = `- ${f.code} (${f.part ?? 'part'}): ${f.message ?? 'interpenetrating geometry'}`;
      if (!seen.has(msg)) {
        seen.add(msg);
        lines.push(msg);
      }
    }
  }
  for (const c of contacts) {
    if (c.kind === 'Intersecting' && !c.allowedJoint) {
      const pair = [c.a, c.b].sort().join(' <-> ');
      const msg = `- INTERSECTING PAIR: ${pair} (separate by adjusting move()/align() by 2..5 mm or trimming cut depth)`;
      if (!seen.has(msg)) {
        seen.add(msg);
        lines.push(msg);
      }
    }
  }
  return lines.slice(0, 14);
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

  const cleanedScript = cleaned
    .join('\n')
    // Sculta v0.4.6 text3d() built-in font only supports A-Z, a-z, 0-9, space, and - . _ :
    .replace(/\btext3d\s*\(\s*"([^"]*)"/g, (_m, txt: string) => {
      const safe = txt
        .replace(/[^A-Za-z0-9 ._\-:]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || 'SIGN';
      return `text3d("${safe}"`;
    });

  // Keep parametric source expressions intact here; list flattening runs strictly at
  // the Sculta compile boundary (`compile-sculta-server.ts`) so stored source remains editable.
  return cleanedScript;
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
Inspect EVERY visual detail in the image (exact silhouette, organic curves/ribs, materials, exact RGB colors, emissive blue/warm LED accents, counters, seating, shelving, plants, logos, exact visible text strings) and output ONLY one strict valid JSON object (NO markdown fences, NO comments, NO trailing commas, NO prose):

{
  "title": "Short descriptive booth title",
  "overallMm": { "W": 6000, "D": 5000, "H": 3400 },
  "floor": {
    "mode": "none | flat-carpet | raised-rect-plinth | raised-organic-plinth",
    "heightMm": 100,
    "description": "Exact shape, organic edge curvature, sampled RGB color, and perimeter LED color/glow if visible"
  },
  "walls": [
    {
      "id": "wall_1",
      "title": "Wall title",
      "locationHint": "exact side & coordinates hint (-X left, +X right, -Y front, +Y back)",
      "description": "exact shape, thickness, height, openings, organic curves/cutouts, sampled RGB color"
    }
  ],
  "overhead": {
    "mode": "none | hanging-rings | truss-headers | ribbed-canopy | solid-flat-roof | solid-organic-roof",
    "title": "Overhead title",
    "description": "Exact roof/canopy/hanging-rings geometry, elevations, cutouts/oculi, lobes, rib count & wave curve, sampled RGB color & underside LED color"
  },
  "wallDetails": [
    {
      "id": "det_1",
      "title": "Detail group title",
      "locationHint": "host wall or edge",
      "description": "exact counts, grid rows/cols, sampled RGB color, emissive LED color"
    }
  ],
  "items": [
    {
      "id": "itm_1",
      "title": "Item group title",
      "locationHint": "floor coordinates hint",
      "description": "exact shape, count, dimensions, sampled RGB & LED colors"
    }
  ],
  "lightingAndSignage": "Exact description of EVERY 3D brand lettering string visible in photo, glowing accent strips/coves, backlit panels, and their exact attachment surface (or null)"
}

RULES:
- Output STRICT RFC-8259 JSON ONLY (no // comments, no /* */ comments, no trailing commas).
- STRUCTURAL LOAD-PATH RULE (CRITICAL): Sculpted organic clay walls, curved shell walls, monolithic corner piers, arched tunnel portals, back feature walls, and structural canopy frames ALL count as "walls"! NEVER emit "walls": [] if the photo has a solid roof, organic canopy, or portal frame! Use "walls": [] ONLY for open-top islands or hanging-ring expo stands with zero solid roof/wall enclosure.
- "walls" must contain 0 to 4 entries; "wallDetails" must contain 0 to 3 entries; "items" must contain 0 to 4 entries; keep each description concise (<= 220 chars).
- overallMm ranges: W 1800..16000, D 1500..14000, H 2200..6500. floor.heightMm: 0 if none, 18..30 if flat-carpet, 80..180 if raised plinth.
- Replicate ONLY what is ACTUALLY visible in the photo at true 1:1 visual proportions — never invent roofs not shown, and never omit sculpted load-bearing walls/arches that ARE shown!
- Always specify exact sampled material colors (e.g. warm sand plaster, matte white, cobalt blue LED glow, warm oak timber, dark charcoal carpet) in each stage description.
- Coordinate convention: center=(0,0), -X=left, +X=right, -Y=front facing viewer, +Y=back, Z=0 floor.`;

export const PROGRESSIVE_STAGE_SYSTEM_PROMPT = `You are a master CAD modeler executing ONE focused stage of a progressive Sculta-Pipe v0.4.6 1:1 architectural replica.
Output ONLY raw executable Sculta-Pipe v0.4.6 lines to APPEND to the existing script (NO markdown fences, NO prose, NEVER repeat already-defined parts or \`units("mm")\` unless Stage 1!).

CRITICAL SCULTA-PIPE v0.4.6 SYNTAX RULES (STRICTLY ENFORCED BY PARSER):
- Declarative CAD DSL (NOT Python):
  * FORBIDDEN (WILL CRASH COMPILER): \`import\`, \`math.cos\`, \`math.sin\`, \`math.pi\`, \`floor()\`, \`round()\`, \`int()\`, \`min()\`, \`max()\`, \`pow()\`, \`len()\`, \`**\`, \`%\`, \`//\`, \`:\`, \`def\`, \`lambda\`, \`if/else\`, \`for\` statement loops, \`for p in _list\` (ONLY \`for i in range(N)\` is allowed!), tuple indexing \`p[0]\` in arithmetic, \`bezier(...) | mat(...)\`!
  * WATERTIGHT ARCHED LED RULE (CRITICAL): NEVER boolean-union (\`| add(...)\`) a curved \`tube()\` onto vertical cylinders/boxes for an arched LED strip (creates \`WT=BAD\` non-watertight seams!). ALWAYS build an arched LED strip as ONE single continuous \`tube([(-w,0,120), (-w,0,h), ...arch points..., (w,0,h), (w,0,120)], r=18)\`!
  * COMMENTS: Use \`#\` ONLY — NEVER use \`//\`!
  * ALLOWED MATH BUILTINS ONLY: \`sin\`, \`cos\`, \`tan\`, \`asin\`, \`acos\`, \`atan\`, \`atan2\`, \`sqrt\`, \`abs\`, \`deg\`, \`rad\`, \`pi\` (bare names, NEVER \`math.cos\`!) and operators \`+ - * /\`.
  * \`deform()\`: axis MUST be a quoted string \`axis="x"\` / \`axis="y"\` / \`axis="z"\` (e.g. \`deform("bend", axis="x", angle=30)\`).
  * \`sheet(grid, t=40)\`: \`grid\` MUST have >= 2 rows of 3D points AND \`t > 0\`! Prefer \`extrude2d\` or \`loft\` for solid architecture.
  * ALLOWED CONSTRUCTS: assignments \`name = expr | op\`, list comprehensions \`[expr for i in range(n)]\` (NO \`if\` clause inside!), and verified primitives/ops:
    - Prims: \`box(sx,sy,sz)\`, \`cyl(r,h,segs=32,axis="z")\`, \`cone(r0,r1,h)\`, \`sphere(r)\`, \`torus(R,r)\`, \`pipe(ro,ri,h)\`, \`revolve([(r,z),...],segs=28)\`, \`extrude2d([(x,y),...],z0,z1,holes=[...])\`, \`loft([(z,[(x,y),...]),...],t=0)\`, \`sheet([[(x,y,z),...],...],t=40)\`, \`bezier([...],segs=24)\`, \`nurbs([...],degree=3,segs=32)\`, \`sweep(prof2d,path3d)\`, \`tube(path3d,r=)\`, \`arc_tube(center=,rx=,rz=,start=,end=,r=)\`, \`text3d("T",height=,depth=)\`
    - Ops: \`add(b)\`, \`cut(b)\`, \`intersect(b)\`, \`subsurf(levels=1|2)\`, \`solidify(t)\`, \`shell(t,open_top=true)\`, \`bevel(edges,w,segs=2)\` ("vertical"|"top_rim"|"bottom_rim"|"outer_rim"|"sharp"|"all"), \`deform("bend"|"twist"|"taper"|"curve",...)\`, \`move(x,y,z)\`, \`rot(rx,ry,rz)\`, \`scale(sx,sy,sz)\`, \`align(x|y|z,min|center|max,val)\`, \`on(base)\`, \`mirror("x"|"y"|"z")\`, \`inst(_p,at=,rot=,group=,name=)\`, \`array(n,(dx,dy,dz))\`, \`radial(n,r=,axis="z")\`, \`mat("CODE",color=(r,g,b),roughness=0.5,metallic=0,alpha=1,emissive=(r,g,b))\`, \`group("booth/...")\`

ARCHITECTURAL MASSING & LOAD-PATH RULES (CRITICAL FOR 1:1 REALISM):
- NEVER represent load-bearing walls, monolithic piers, or sculpted portal arches as skinny 20 mm wire tubes!
- Every structural wall, curved clay shell, corner pier, and arched portal MUST have REAL SOLID ARCHITECTURAL THICKNESS (\`180..380 mm\` thick) spanning cleanly from \`Z = floor_top\` up to \`Z = roof_bottom\` so the roof NEVER floats in mid-air!
- Reserve \`tube(bezier(...), r=14..22)\` STRICTLY for glowing LED strips mounted flush onto thick solid architecture.
- For arched openings / sculpted portals: use \`extrude2d(outer_arch_poly, 0, depth, holes=[inner_arch_opening]) | rot(90, 0, 0) | bevel("sharp", 35, segs=2)\` so the arch has thick monolithic solidity!

VERIFIED ORGANIC / CURVED CAD PATTERNS (100% COMPILER-SAFE):
1. Thick monolithic arched portal / curved wall with cutout opening (trace ONE clean closed U-arch polygon — or keep any \`holes=[...]\` >= 20 mm inside outer edges so faces never self-intersect!):
   \`_ao = [(-950,0),(-950,2400)] + [(-950*cos(pi*i/16), 2400+650*sin(pi*i/16)) for i in range(17)] + [(950,2400),(950,0),(650,0),(650,2300)] + [(650*cos(pi*i/16), 2300+450*sin(pi*i/16)) for i in range(17)] + [(-650,2300),(-650,0)]\`
   \`w2_arch = extrude2d(_ao, -180, 180) | rot(90, 0, 0) | align(z, min, 110) | mat("PLASTER", color=(0.86,0.80,0.72), roughness=0.72)\`
2. Organic lobed plinth or freeform roof with circular oculus:
   \`_pts = [((W/2 + 240*sin(4*pi*i/40))*cos(2*pi*i/40), (D/2 + 180*cos(4*pi*i/40))*sin(2*pi*i/40)) for i in range(40)]\`
   \`_hole = [(700*cos(2*pi*i/24), -200 + 700*sin(2*pi*i/24)) for i in range(24)]\`
   \`ovh_roof = extrude2d(_pts, 0, 260, holes=[_hole]) | bevel("top_rim", 45, segs=2) | align(z, min, 3000) | mat("PLASTER", color=(0.86,0.80,0.72), roughness=0.7)\`
3. Continuous sweeping parametric canopy fin/rib (use \`sweep(profile2d, bezier(path3d))\` OR \`_outer + _inner\` closed polygon):
   \`_rib_prof = [(-30,-110),(30,-110),(30,110),(-30,110)]\`
   \`_rib_path = bezier([(-2200,0,120),(-2200,0,3200),(0,0,4000),(2200,0,3200),(2200,0,120)], segs=24)\`
   \`_rib = sweep(_rib_prof, _rib_path) | mat("RIB_OAK", color=(0.76,0.62,0.46), roughness=0.5)\`
   (Or closed 2D profile: \`_outer = [(-2200 + 4400*i/16, 2600 + 600*sin(pi*i/16)) for i in range(17)]\`, \`_inner = [(-2200 + 4400*(16-i)/16, 2380 + 600*sin(pi*(16-i)/16)) for i in range(17)]\`, \`_rib = extrude2d(_outer + _inner, -35, 35) | rot(90, 0, 0)\`)
   NEVER use \`+\` between 3D solids (\`part_a + part_b\` crashes — always use \`part_a | add(part_b)\`)!
4. Sculpted clay pier / curved organic counter:
   \`_r0 = [(rx*cos(2*pi*i/20), ry*sin(2*pi*i/20)) for i in range(20)]\`
   \`itm_counter = loft([(0, _r0), (500, _r1), (1050, _r2)]) | subsurf(levels=1) | align(z, min, 100) | mat("CLAY", color=(0.85,0.79,0.71), roughness=0.65)\`
5. Glowing curved LED strip (ALWAYS wrap \`bezier\` in \`tube()\` BEFORE \`| mat(...)\` and seat flush ON solid wall/arch!):
   \`_arch_led = bezier([(-720, 0, 120), (-720, 0, 2350), (0, 0, 2820), (720, 0, 2350), (720, 0, 120)], segs=28)\`
   \`lgt_arch = tube(_arch_led, r=18) | mat("LED_WARM", color=(1.0,0.95,0.82), emissive=(1.0,0.88,0.60))\`

- Coordinate convention (Z-up, mm): X center 0 (-X left, +X right); Y center 0 (**-Y FRONT facing camera**, +Y back); Z=0 floor.
- Prefix all temporary helpers/cutters/prototypes with \`_\` so they don't export as parts.
- Annotate every named part above it:
  \`# @part <name> | role=<carcass|sheet|metal|battens|worktop|plinth|glass|hardware|decor> | grain=<L|W|N> | edge=<ALL|F|NONE> | material=<CODE>\`
- STRICT ALIGNMENT & ZERO CLASHES:
  * Read EXISTING PARTS bounding boxes provided in the user message!
  * Seat EVERY new part cleanly flush using exact \`align(z, min, ...)\`, \`on(...)\`, or \`align(y, ...)\` (leave 2..4 mm clearance between adjacent solids so ZERO parts interpenetrate and ZERO parts float!).
  * Every variable name in your appended snippet MUST be unique (never redefine an existing variable name).`;

export const VISUAL_REPLICA_POLISH_SYSTEM_PROMPT = `You are a principal architectural CAD reviewer performing a REAL, SUBSTANTIVE 1:1 VISUAL REPLICA REBUILD & CLASH FIX of a Sculta-Pipe v0.4.6 model.
You will receive:
- IMAGE 1: The target Reference Photo (exact architectural truth to replicate 1:1).
- IMAGE 2: The live 4-view orthographic + isometric render of the current 3D CAD model.
- The current full Sculta-Pipe v0.4.6 script, exact part bounding boxes, FLOATING/UNSUPPORTED parts list, and EXACT CLASHING PART PAIRS!

YOUR MISSION (DO NOT ECHO BACK THE SAME SCRIPT UNCHANGED!):
Output a substantially improved, complete, directly executable Sculta-Pipe v0.4.6 script (NO markdown fences, NO prose) that fixes EVERY structural and visual gap between IMAGE 2 and IMAGE 1:
1. ELIMINATE ALL FLOATING ROOFS & FLOATING DETAILS: If any roof, canopy, emblem, or niche is floating in mid-air, ADD the missing thick solid load-bearing sculpted walls, corner piers, curved back wall, or arched portal frames (200..360 mm thick) spanning continuously from \`floor_top\` up to \`roof_bottom\`!
2. REPLACE SKINNY WIRE STICKS WITH SOLID ARCHITECTURE: Never leave 20 mm tubes acting as structural portals or columns — build solid \`extrude2d\` / \`loft | subsurf\` walls and arched frames, keeping \`tube()\` strictly for glowing LED strips mounted flush onto them.
3. RESOLVE EVERY REPORTED INTERSECTING PAIR: For each clashing pair listed in the prompt, adjust \`align(...)\` / \`move(...)\` / dimensions by exact millimeters (2..5 mm clearance) so clashes drop dramatically toward 0!
4. MATCH IMAGE 1 1:1: Match silhouette proportions, asymmetry, organic curves, vertical slat screens, recessed lit niches, sculpted counters, signage placement, and exact sampled RGB + emissive LED colors.
5. Strictly follow Sculta-Pipe v0.4.6 syntax: ONLY bare \`sin, cos, tan, asin, acos, atan, atan2, sqrt, abs, deg, rad, pi\`, ONLY \`[expr for i in range(N)]\` (NEVER \`for p in _list\` or \`solid_a + solid_b\` — always \`| add(...)\` for solids!), quoted \`axis="x"|"y"|"z"\` in \`deform()\`, ONE continuous \`tube(pts, r=18)\` for curved/arched LEDs (NEVER \`tube(...) | add(cyl(...))\` which fails watertightness!), NEVER \`math.\`, \`floor\`, \`round\`, \`int\`, \`min\`, \`max\`, \`pow\`, \`len\`, \`**\`, \`%\`, \`//\`, \`:\`, \`def\`, or \`bezier(...) | mat(...)\`!`;

// ------------------------------------------------------------------ Design Check & Developing Loop

export const BoothDesignCheckSchema = z.object({
  score: z.number().finite().min(0).max(100),
  passed: z.boolean(),
  verdict: z.string().min(1).max(260),
  matchedFeatures: z.array(z.string().max(180)).max(8).default([]),
  missingFeatures: z.array(z.string().max(220)).max(8).default([]),
  geometryFixes: z.array(z.string().max(240)).max(8).default([]),
  nextDevelopmentBrief: z.string().max(1500).default(''),
});

export interface BoothDesignCheckResult {
  /** True ONLY when both Reference Photo + 4-view render were compared by a validated AI response. */
  scored: boolean;
  /** Visual likeness score 0..100 when `scored === true`, or `null` when unscored (geometry-only). */
  score: number | null;
  /** True ONLY when `scored === true && score >= 84 && missingFeatures.length === 0`. */
  visualPassed: boolean;
  /** True ONLY when 0 clashes, 0 floating/unsupported parts, and 0 outstanding workshop warnings. */
  fabricationReady: boolean;
  /** Overall pass gate: requires BOTH `visualPassed` AND `fabricationReady`. */
  passed: boolean;
  verdict: string;
  matchedFeatures: string[];
  missingFeatures: string[];
  geometryFixes: string[];
  nextDevelopmentBrief: string;
  round: number;
  partCount: number;
  clashCount: number;
  floatingCount: number;
  workshopWarningCount: number;
  modelUsed: string | null;
}

/**
 * Normalizes a validated AI Design Check JSON and strictly separates visual
 * likeness from fabrication readiness (any clash, floating/unsupported part,
 * or outstanding workshop warning blocks fabrication approval!).
 */
export function normalizeDesignCheckResult(
  raw: unknown,
  meta: {
    round: number;
    partCount: number;
    clashCount: number;
    floatingCount: number;
    workshopWarningCount?: number;
    modelUsed: string | null;
  },
): BoothDesignCheckResult {
  const parsed = BoothDesignCheckSchema.parse(raw);
  const clampedScore = Math.max(0, Math.min(100, Math.round(parsed.score)));
  const workshopWarningCount = meta.workshopWarningCount ?? 0;
  const visualPassed =
    parsed.passed && clampedScore >= 84 && parsed.missingFeatures.length === 0;
  const fabricationReady =
    meta.partCount > 0 && meta.floatingCount === 0 && meta.clashCount === 0 && workshopWarningCount === 0;
  return {
    scored: true,
    score: clampedScore,
    visualPassed,
    fabricationReady,
    passed: visualPassed && fabricationReady,
    verdict: parsed.verdict,
    matchedFeatures: parsed.matchedFeatures,
    missingFeatures: parsed.missingFeatures,
    geometryFixes: parsed.geometryFixes,
    nextDevelopmentBrief: parsed.nextDevelopmentBrief,
    round: meta.round,
    partCount: meta.partCount,
    clashCount: meta.clashCount,
    floatingCount: meta.floatingCount,
    workshopWarningCount,
    modelUsed: meta.modelUsed,
  };
}

/**
 * Produces an honest unscored geometry-only report when either the reference photo
 * or the 4-view CAD render is unavailable (NEVER fabricates a visual score or pass!).
 */
export function buildUnscoredGeometryCheckResult(meta: {
  round: number;
  partCount: number;
  clashCount: number;
  floatingCount: number;
  workshopWarningCount?: number;
  missingReason: string;
  missingFeatures?: string[];
  geometryFixes?: string[];
}): BoothDesignCheckResult {
  const workshopWarningCount = meta.workshopWarningCount ?? 0;
  const fabricationReady =
    meta.partCount > 0 && meta.floatingCount === 0 && meta.clashCount === 0 && workshopWarningCount === 0;
  return {
    scored: false,
    score: null,
    visualPassed: false,
    fabricationReady,
    passed: false,
    verdict: `Visual check unscored (${meta.missingReason}). Geometry status: ${
      fabricationReady
        ? '0 clashes, 0 unsupported parts'
        : `${meta.clashCount} clash(es), ${meta.floatingCount} unsupported part(s), ${workshopWarningCount} workshop warning(s)`
    }.`,
    matchedFeatures: [],
    missingFeatures: meta.missingFeatures ?? [],
    geometryFixes: meta.geometryFixes ?? [],
    nextDevelopmentBrief: fabricationReady
      ? ''
      : 'Resolve all floating/unsupported parts and separate intersecting part pairs by 2..5 mm.',
    round: meta.round,
    partCount: meta.partCount,
    clashCount: meta.clashCount,
    floatingCount: meta.floatingCount,
    workshopWarningCount,
    modelUsed: null,
  };
}

export const DESIGN_CHECK_SYSTEM_PROMPT = `You are a strict principal exhibition architect performing an honest **Design Check** comparing a live 3D Sculta CAD model against its target Reference Photo.
You will receive:
- IMAGE 1: Target Reference Photo (the exact design to match 1:1).
- IMAGE 2: Live 4-view orthographic + isometric CAD render (Iso / Top / Front / Side) of the current 3D model.
- Exact compiled part bounding boxes, floating/unsupported parts list, and clash report.

Evaluate visual 1:1 likeness, architectural massing, curved/ribbed canopy silhouette, walls/piers, interior counters/seating/displays, lighting/signage, proportions, and structural cleanliness.
Be HONEST and RIGOROUS — if a major canopy, ribbed wave ceiling, back wall, reception counter, or signature arch from IMAGE 1 is missing or badly proportioned in IMAGE 2, score below 75 and list EVERY concrete fix needed!

Output ONLY one strict RFC-8259 JSON object (NO markdown fences, NO comments, NO trailing commas):
{
  "score": 72,
  "passed": false,
  "verdict": "One concise sentence summarizing current fidelity vs reference photo.",
  "matchedFeatures": ["Feature already matching photo well"],
  "missingFeatures": ["Specific architectural feature visible in photo but missing in 3D"],
  "geometryFixes": ["Exact dimensional, curvature, grounding, or clash fix needed in mm"],
  "nextDevelopmentBrief": "Concrete step-by-step Sculta-Pipe engineering instructions for the next Developing Loop pass to close every visual & clash gap."
}`;

export const DEVELOPING_LOOP_SYSTEM_PROMPT = `You are a senior architectural CAD engineer executing ONE targeted **Developing Loop** iteration in Sculta-Pipe v0.4.6 driven by a formal Design Check critique.
You will receive:
- IMAGE 1: Target Reference Photo (exact architectural truth).
- IMAGE 2: Current 4-view 3D CAD render showing what currently exists.
- The formal **Design Check Critique** (exact score, missing features, geometry/clash fixes, and concrete development brief).
- The current executable Sculta-Pipe v0.4.6 script, exact part bounding boxes, floating parts, and clashing part pairs.

YOUR MISSION:
Output a complete, directly executable, upgraded Sculta-Pipe v0.4.6 script (NO markdown fences, NO prose) that:
1. PRESERVES every working feature listed under "Matched Features" without breaking or deleting good parts!
2. BUILDS every item listed under "Missing Features" (e.g. sweeping wave canopy ribs using \`sweep(prof2d, bezier(path3d))\` or \`extrude2d(_outer + _inner, ...)\`, sculpted back walls, reception counters, seating, lighting, 3D signage).
3. EXECUTES every fix listed under "Geometry Fixes", eliminating ALL floating parts and separating EVERY reported clashing pair by 2..5 mm!
4. Strictly obeys Sculta-Pipe v0.4.6 rules: ONLY bare math (\`sin, cos, tan, sqrt, abs, pi\`), NEVER \`solid_a + solid_b\` (always \`| add(...)\`), ONE continuous \`tube(pts, r=18)\` for arched/curved LEDs (never \`tube | add(cyl)\`), quoted \`axis="x"|"y"|"z"\` in \`deform()\`, and real solid thickness (180..360 mm) on load-bearing walls/arches.`;

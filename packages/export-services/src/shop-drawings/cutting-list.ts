// packages/export-services/src/shop-drawings/cutting-list.ts
// Working fabrication cutting-list engine:
//   - Sculta-Pipe `# [min..max, step=s]` parametric schema extractor & rewriter
//   - `# @part` / `# @assembly` workshop metadata parser
//   - Part-local OBB cut dimensions + edge-banding deductions + CNC feature extraction
//   - Contact-graph clash gate (from `sculta lint`)
//   - 2D Guillotine / Shelf sheet-goods nesting (grain-locked) & 1D linear stock packing
//   - Tier-2 schematic fallback for legacy procedural `custom-model-builder` specs

import {
  DEFAULT_WORKSHOP_STANDARDS,
  type FabricationAssemblyManifest,
  type FabricationCncOp,
  type FabricationContact,
  type FabricationEdgeBanding,
  type FabricationInstanceSpec,
  type FabricationPartRole,
  type FabricationPartSpec,
  type HardwareScheduleRow,
  type LinearBarCut,
  type LinearMaterialNesting,
  type ProjectCuttingListReport,
  type ScultaLintFinding,
  type ScultaParamSpec,
  type SheetMaterialNesting,
  type SheetPlacement,
  type SurfaceMaterialTakeoff,
  type UnnestedSheetPart,
  type WorkshopStandards,
} from './fabrication-types';
import { buildProjectedViewsFromParts } from './hlr-projection';

// ------------------------------------------------------------------ Sculta Param Schema (mirrors sculta-cad/params.rs)

const RESERVED_IDENT = new Set(['units', 'def', 'for', 'in', 'range', 'if', 'else', 'true', 'false', 'inst', 'group', 'del', 'pivot', 'smooth', 'flat', 'section', 'clearance']);

function humanizeIdent(name: string): string {
  return name
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function inferDefaultRange(v: number): [number, number, number] {
  if (v <= 0) return [0, 1000, 10];
  if (v <= 30) return [Math.max(1, Math.round(v * 0.5)), Math.round(v * 2.5), 1];
  if (v <= 300) return [Math.max(10, Math.round(v * 0.4)), Math.round(v * 2.0), 5];
  return [Math.max(100, Math.round(v * 0.4)), Math.round(v * 2.0), 25];
}

/**
 * Extracts top-level numeric parameter specs from a `.sculta` script, parsing
 * `# [min..max, step=s] unit: Label` inline annotations identically to `sculta-cad/params.rs`.
 */
export function extractScultaParamSchema(script: string): ScultaParamSpec[] {
  const params: ScultaParamSpec[] = [];
  const lines = script.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.startsWith(' ') || raw.startsWith('\t')) continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('def ') || trimmed.startsWith('units(')) continue;
    const hashIdx = trimmed.indexOf('#');
    const codePart = (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).trim();
    const commentPart = hashIdx >= 0 ? trimmed.slice(hashIdx + 1).trim() : '';
    const eqIdx = codePart.indexOf('=');
    if (eqIdx <= 0) continue;
    const lhs = codePart.slice(0, eqIdx).trim();
    const rhs = codePart.slice(eqIdx + 1).trim().replace(/;$/, '').trim();
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(lhs) || lhs.startsWith('_') || RESERVED_IDENT.has(lhs)) continue;
    if (!/^-?\d+(?:\.\d+)?$/.test(rhs)) continue;
    const defVal = Number(rhs);
    if (!Number.isFinite(defVal)) continue;

    let min: number | undefined;
    let max: number | undefined;
    let step: number | undefined;
    let unit: string | undefined;
    let description: string | undefined;

    if (commentPart) {
      let rest = commentPart;
      const bracketMatch = rest.match(/^\[([^\]]+)\]\s*(.*)$/);
      if (bracketMatch) {
        const inner = bracketMatch[1]!;
        rest = bracketMatch[2]!.trim();
        for (const tok of inner.split(',')) {
          const t = tok.trim();
          const rangeM = t.match(/^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)$/);
          if (rangeM) {
            min = Number(rangeM[1]);
            max = Number(rangeM[2]);
          } else {
            const stepM = t.match(/^step\s*=\s*(-?\d+(?:\.\d+)?)$/i);
            if (stepM) step = Number(stepM[1]);
          }
        }
      }
      const unitDesc = rest.match(/^([a-zA-Z%°]+)\s*:\s*(.+)$/);
      if (unitDesc) {
        unit = unitDesc[1]!.trim();
        description = unitDesc[2]!.trim();
      } else if (rest) {
        description = rest;
      }
    }

    const inferredUnit =
      unit ||
      (/^(?:SHELVES|BAYS|PANELS|TIERS|SLOTS|DOORS|DRAWERS|COUNT|QTY|N_)/i.test(lhs)
        ? 'pcs'
        : /(?:ANGLE|DEG|TILT)/i.test(lhs)
          ? '°'
          : 'mm');

    const [autoLo, autoHi, autoStep] = inferDefaultRange(defVal);
    params.push({
      name: lhs,
      label: description && description.length <= 40 ? description : humanizeIdent(lhs),
      default: defVal,
      value: defVal,
      min: min ?? autoLo,
      max: max ?? autoHi,
      step: step ?? autoStep,
      unit: inferredUnit,
      ...(description ? { description } : {}),
      line: i + 1,
      drifted: false,
    });
  }
  return params;
}

/**
 * Applies bounded scalar overrides to a `.sculta` script while preserving
 * all inline `# [min..max, step=s]` annotations.
 */
export function applyScultaParamOverrides(
  script: string,
  overrides: Readonly<Record<string, number>>,
): { script: string; params: ScultaParamSpec[] } {
  const schema = extractScultaParamSchema(script);
  const byLine = new Map<number, { name: string; value: number }>();
  for (const p of schema) {
    const ov = overrides[p.name];
    if (typeof ov === 'number' && Number.isFinite(ov)) {
      const clamped = Math.max(p.min, Math.min(p.max, ov));
      p.value = clamped;
      p.drifted = Math.abs(clamped - p.default) > 1e-6;
      if (p.line) byLine.set(p.line, { name: p.name, value: clamped });
    }
  }
  const lines = script.split(/\r?\n/).map((raw, idx) => {
    const hit = byLine.get(idx + 1);
    if (!hit) return raw;
    const hashIdx = raw.indexOf('#');
    const comment = hashIdx >= 0 ? `  ${raw.slice(hashIdx)}` : '';
    const formatted = Number.isInteger(hit.value) ? String(hit.value) : Number(hit.value.toFixed(3)).toString();
    return `${hit.name} = ${formatted}${comment}`;
  });
  return { script: lines.join('\n'), params: schema };
}

// ------------------------------------------------------------------ Workshop Annotation Parser

export interface ScultaPartAnnotation {
  partName: string;
  role?: FabricationPartRole;
  grain?: 'L' | 'W' | 'H' | 'N';
  edges?: string[]; // F, B, L, R, T, ALL, NONE
  edgeBandMm?: number;
  materialCode?: string;
  materialName?: string;
  stockLenMm?: number;
  lengthMm?: number;
  allowedJoint?: boolean;
  support?: string;
  notes?: string;
}

export interface ScultaAssemblyAnnotations {
  assemblyType?: string;
  division?: string;
  parts: Map<string, ScultaPartAnnotation>;
  /** Material codes parsed from `mat("CODE", ...)` per part variable or global order. */
  materialByPart: Map<string, string>;
  /** Group paths parsed from `group("path")` per part variable. */
  groupByPart: Map<string, string>;
}

const VALID_ROLES = new Set<FabricationPartRole>([
  'carcass', 'fronts', 'worktop', 'battens', 'sheet', 'linear',
  'upholstery', 'metal', 'glass', 'hardware', 'plinth', 'decor',
]);

const ROLE_ALIASES: Record<string, FabricationPartRole> = {
  rib: 'battens',
  rail: 'linear',
  post: 'linear',
  shell: 'decor',
  branch: 'decor',
  leaf: 'decor',
  medallion: 'decor',
};

export function parseScultaAnnotations(script: string): ScultaAssemblyAnnotations {
  const parts = new Map<string, ScultaPartAnnotation>();
  const materialByPart = new Map<string, string>();
  const groupByPart = new Map<string, string>();
  let assemblyType: string | undefined;
  let division: string | undefined;

  let currentPartVar: string | null = null;

  for (const rawLine of script.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('# @assembly')) {
      const kv = line.slice('# @assembly'.length).split('|');
      for (const seg of kv) {
        const [k, v] = seg.split('=').map((s) => s.trim());
        if (k === 'type' && v) assemblyType = v;
        if (k === 'division' && v) division = v;
      }
      continue;
    }
    if (line.startsWith('# @part')) {
      const rest = line.slice('# @part'.length).trim();
      const segs = rest.split('|').map((s) => s.trim()).filter(Boolean);
      const partName = segs[0]?.split(/\s+/)[0];
      if (partName) {
        const ann: ScultaPartAnnotation = { partName };
        for (const seg of segs.slice(1)) {
          const [k, v] = seg.split('=').map((s) => s.trim());
          if (!k || v === undefined) continue;
          if (k === 'role') {
            const mapped = VALID_ROLES.has(v as FabricationPartRole)
              ? (v as FabricationPartRole)
              : ROLE_ALIASES[v.toLowerCase()];
            if (mapped) ann.role = mapped;
          }
          else if (k === 'grain' && ['L', 'W', 'H', 'N'].includes(v.toUpperCase())) ann.grain = v.toUpperCase() as ScultaPartAnnotation['grain'];
          else if (k === 'edge') ann.edges = v.toUpperCase().split(',').map((s) => s.trim()).filter(Boolean);
          else if (k === 'eb_mm') ann.edgeBandMm = Number(v);
          else if (k === 'material') ann.materialCode = v;
          else if (k === 'material_name') ann.materialName = v;
          else if (k === 'stock_len') ann.stockLenMm = Number(v);
          else if (k === 'lengthMm' && Number.isFinite(Number(v)) && Number(v) > 0) ann.lengthMm = Number(v);
          else if (k === 'joint') ann.allowedJoint = v !== 'none';
          else if (k === 'support' && v) ann.support = v.toLowerCase();
          else if (k === 'note' || k === 'notes') ann.notes = v;
        }
        parts.set(partName, ann);
      }
      continue;
    }

    // Track active part assignment & inst(...) declarations to infer material/group names.
    const assignM = line.match(/^([A-Za-z][A-Za-z0-9_]*)\s*=/);
    if (assignM && !line.startsWith('def ')) {
      currentPartVar = assignM[1]!;
    }
    const instM = line.match(/^inst\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\b.*name\s*=\s*"([^"]+)"/);
    if (instM) {
      const protoVar = instM[1]!;
      const instName = instM[2]!;
      if (materialByPart.has(protoVar)) materialByPart.set(instName, materialByPart.get(protoVar)!);
      const grpM = line.match(/group\s*=\s*"([^"]+)"/);
      if (grpM) groupByPart.set(instName, grpM[1]!);
    }
    const matM = line.match(/mat\s*\(\s*"([^"]+)"/);
    if (matM && currentPartVar) {
      materialByPart.set(currentPartVar, matM[1]!);
    }
    const grpPipeM = line.match(/\|\s*group\s*\(\s*"([^"]+)"/);
    if (grpPipeM && currentPartVar) {
      groupByPart.set(currentPartVar, grpPipeM[1]!);
    }
  }

  return { assemblyType, division, parts, materialByPart, groupByPart };
}

// ------------------------------------------------------------------ Sculta Raw Inputs -> FabricationAssemblyManifest

export interface ScultaRawPartInvariants {
  verts: number;
  faces: number;
  watertight: boolean;
  non_manifold_edges: number;
  volume: number;
  surface_area: number;
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
  size: [number, number, number];
}

export interface ScultaRawFeatures {
  bbox_min: [number, number, number];
  bbox_max: [number, number, number];
  size: [number, number, number];
  surface_area: number;
  wall_thickness?: { min: number; p01?: number; median: number; samples: number } | null;
  planes?: {
    orientation: string;
    normal: [number, number, number];
    offset: number;
    area: number;
    centroid: [number, number, number];
    span: [number, number, number];
  }[];
  cylinders?: {
    kind: string;
    axis_label: string;
    center: [number, number, number];
    radius: number;
    diameter: number;
    height: number;
    arc_deg: number;
  }[];
}

export interface ScultaRawContact {
  a: string;
  b: string;
  kind: 'Intersecting' | 'FlushContact' | 'NearGap' | 'Disjoint';
  min_distance: number;
}

export interface ScultaCompilePartPayload {
  name: string;
  group?: string;
  materialCode?: string;
  qty?: number;
  invariants: ScultaRawPartInvariants;
  features?: ScultaRawFeatures | null;
}

const MATERIAL_HUMAN_NAMES: Record<string, string> = {
  MDF_OAK_VEN_18MM: '18 mm Crown-Cut Oak Veneered MDF',
  MDF_WALNUT_VEN_18MM: '18 mm American Walnut Veneered MDF',
  MDF_LACQ_MATTE_18MM: '18 mm Matte Lacquered MDF',
  MDF_MR_18MM: '18 mm Moisture-Resistant MDF',
  MDF_BACK_6MM: '6 mm Veneered MDF Back Panel',
  PLY_MR_18MM_RAW: '18 mm Moisture-Resistant Birch Plywood',
  PLY_MR_18MM_LAM_BLK: '18 mm Matte Black HPL Plywood',
  PLY_FLEX_9MM: '9 mm Kerf-Bendable Flexi Plywood',
  QTZ_CALACATTA_20MM: '20 mm Calacatta Engineered Quartz',
  MARBLE_TRAVERTINE_20MM: '20 mm Honed Travertine Stone',
  SOLID_OAK_BATTEN: 'Solid White Oak Timber Batten',
  BOOTH_PLATFORM_DECK: 'Raised Modular Booth Platform Deck',
  BOOTH_PLINTH_RECESS: 'Recessed Matte Booth Plinth Base',
  SOLID_WALNUT_BATTEN: 'Solid American Walnut Batten',
  GLULAM_OAK: 'Glulam White Oak Structural Timber',
  SOLID_SURFACE_IVORY: 'Thermoformed Ivory Solid Surface',
  PET_FELT_9MM_CHARCOAL: '9 mm Acoustic Charcoal PET Felt',
  ALU_BRONZE_PVD: 'Brushed Bronze PVD Aluminium Profile',
  ALU_BRONZE_PVD_18X33: '18×33 mm Brushed Bronze PVD Channel',
  STEEL_BLK_RAL9005: 'Powder-Coated Matte Black Steel (RAL 9005)',
  GLASS_SMOKED_6MM: '6 mm Toughened Smoked Grey Glass',
  GLASS_CLEAR_10MM: '10 mm Toughened Clear Acoustic Glass',
  MIRROR_SILVER_6MM: '6 mm Copper-Free Silver Mirror',
  FAB_BOUCLE_WARM_STONE: 'Commercial Bouclé Upholstery + FR Foam',
  LED_WARM_2700K: '2700K Recessed Linear LED Strip & Diffuser',
  GYPSUM_BOARD_15MM: '15 mm Architectural Gypsum Board (Paint Grade)',
  GYPSUM_STUD_TRACK: '50 mm Galvanized Steel Furring Channel / Track',
  ACRYLIC_OPAL_6MM: '6 mm Backlit Opal Acrylic Signage Fascia',
};

export function humanizeMaterialCode(code: string): string {
  const up = code.toUpperCase().trim();
  if (MATERIAL_HUMAN_NAMES[up]) return MATERIAL_HUMAN_NAMES[up]!;
  return code
    .replace(/[_-]+/g, ' ')
    .replace(/\b(\d+)MM\b/gi, '$1 mm')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function inferRoleFromGroupAndMaterial(group: string, name: string, matCode: string, dims: [number, number, number]): FabricationPartRole {
  const hay = `${group} ${name} ${matCode}`.toLowerCase();
  if (/hardware|pull|handle|hinge|foot|cleat|led/.test(hay)) return 'hardware';
  if (/wall\/(?:branch|leaf)|medallion|botanical/.test(hay)) return 'decor';
  if (/shell|solid_surface/.test(hay)) return 'decor';
  if (/post|glulam/.test(hay) || (/rail/.test(hay) && /oak|walnut|wood|timber|glulam/.test(hay))) return 'linear';
  if (/rail/.test(hay)) return 'hardware';
  if (/upholst|cushion|foam|fabric|boucle|velvet|leather|channel/.test(hay)) return 'upholstery';
  if (/glass|vitrine|mirror/.test(hay)) return 'glass';
  if (/metal|alu|pvd|steel|brass|bronze|trim|inlay/.test(hay)) return 'metal';
  if (/worktop|countertop|marble|quartz|stone|waterfall|slab/.test(hay)) return 'worktop';
  if (/plinth|kick|skirting/.test(hay)) return 'plinth';
  if (/batten|slat|flute|rib|moulding|dado|crown|frame|stile/.test(hay)) return 'battens';
  if (/door|front|drawer|leaf|apron|fascia/.test(hay)) return 'fronts';
  if (/felt|backing|panel/.test(hay)) return 'sheet';
  // Heuristic: slender rod/batten (two small axes <= 65 mm, long axis >= 250 mm)
  const [L, W, T] = dims;
  if (L >= 250 && W <= 65 && T <= 65) return 'linear';
  return 'carcass';
}

function roundHalfMm(v: number): number {
  return Math.round(v * 2) / 2;
}

function computeEdgeBanding(
  role: FabricationPartRole,
  ann: ScultaPartAnnotation | undefined,
  standards: WorkshopStandards,
): FabricationEdgeBanding {
  const isBoard = role === 'carcass' || role === 'fronts' || role === 'plinth' || role === 'sheet';
  if (!isBoard) return {};
  const eb = ann?.edgeBandMm ?? standards.defaultEdgeBandMm;
  if (ann?.edges) {
    if (ann.edges.includes('NONE')) return {};
    if (ann.edges.includes('ALL')) return { L1: eb, L2: eb, W1: eb, W2: eb, material: `${eb} mm matching ABS` };
    const out: FabricationEdgeBanding = { material: `${eb} mm matching ABS` };
    if (ann.edges.includes('F') || ann.edges.includes('L1')) out.L1 = eb;
    if (ann.edges.includes('B') || ann.edges.includes('L2')) out.L2 = eb;
    if (ann.edges.includes('T') || ann.edges.includes('L') || ann.edges.includes('W1')) out.W1 = eb;
    if (ann.edges.includes('R') || ann.edges.includes('W2')) out.W2 = eb;
    return out;
  }
  // Default workshop convention: fronts banded all 4 sides, carcass exposed front + top edge
  if (role === 'fronts') return { L1: eb, L2: eb, W1: eb, W2: eb, material: `${eb} mm matching ABS` };
  if (role === 'carcass') return { L1: eb, material: `${eb} mm matching ABS` };
  return {};
}

/** Strip extrusions consist of a forward edge followed by its reversed offset.
 * Pair corresponding vertices to measure the physical centreline (including bends)
 * and ribbon cross-section (extrusion width × ribbon depth) so curved LED strips
 * report consistent workshop dimensions rather than 3D AABB arch heights or single facets. */
interface StripProfileMetric {
  lengthMm: number;
  widthMm: number;
  thicknessMm: number;
}
function stripMetrics(script: string): Map<string, StripProfileMetric> {
  const metrics = new Map<string, StripProfileMetric>();
  for (const line of script.split(/\r?\n/)) {
    const m = line.match(
      /^\s*(led_\d+|cove_led|curved_cove_led_\d+)\s*=\s*extrude2d\(\s*\[([^\]]+)\]\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/,
    );
    if (!m) continue;
    const pts = Array.from(m[2]!.matchAll(/\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/g), (p) => [+p[1]!, +p[2]!]);
    if (pts.length < 4 || pts.length % 2) continue;
    let length = 0;
    let thicknessSum = 0;
    let prevX = 0;
    let prevY = 0;
    const half = pts.length / 2;
    for (let i = 0; i < half; i++) {
      const a = pts[i]!;
      const b = pts[pts.length - 1 - i]!;
      const x = (a[0]! + b[0]!) / 2;
      const y = (a[1]! + b[1]!) / 2;
      thicknessSum += Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
      if (i) length += Math.hypot(x - prevX, y - prevY);
      prevX = x;
      prevY = y;
    }
    const extrudeDepth = Math.abs(Number(m[4]) - Number(m[3]));
    const ribbonThick = thicknessSum / half;
    const widthMm = Math.max(extrudeDepth, ribbonThick);
    const thicknessMm = Math.min(extrudeDepth, ribbonThick);
    if (Number.isFinite(length) && length > 0) {
      metrics.set(m[1]!, {
        lengthMm: length,
        widthMm: roundHalfMm(widthMm > 0 ? widthMm : 12),
        thicknessMm: roundHalfMm(thicknessMm > 0 ? thicknessMm : 7),
      });
    }
  }
  return metrics;
}

/** Validate individual instances before the cutting list merges equal-sized parts.
 * Checks BOTH strict botanical backing contact AND general structural load-path
 * continuity (floor-grounded, wall-mounted, ceiling-mounted, or explicit support
 * annotation) so hovering roofs and disconnected parts fail `verified` everywhere. */
function evaluatePhysicalSupport(
  rawEntries: ReadonlyArray<{
    instanceId: string;
    scriptTarget: string;
    baseName: string;
    part: ScultaCompilePartPayload;
    ann?: ScultaPartAnnotation;
  }>,
  contacts: readonly FabricationContact[],
  opts: {
    category: FabricationAssemblyManifest['category'];
    hostWallId?: string;
    assemblyType?: string;
    overallMaxZ: number;
  },
): {
  supportByInstance: Map<string, { supported: boolean; reason: string }>;
  unsupportedIds: string[];
  warnings: string[];
} {
  const supportByInstance = new Map<string, { supported: boolean; reason: string }>();
  const unsupportedIds: string[] = [];
  const warnings: string[] = [];
  if (rawEntries.length === 0) return { supportByInstance, unsupportedIds, warnings };

  const eps = 0.01;
  const botanical = (target: string) => /^(branch|leaf)(?:_\d+)?$/.test(target);
  const isWall = opts.category === 'wall-addon' || Boolean(opts.hostWallId) || opts.assemblyType === 'wall-addon';
  const declaredSupports = new Set(['suspended', 'suspension', 'hanger', 'cable', 'ceiling', 'wall', 'bracket', 'backing']);
  const byTarget = new Map<string, string | null>();
  const edges = new Map<string, Set<string>>();
  const excluded = new Set<string>();
  for (const { instanceId, scriptTarget, part } of rawEntries) {
    edges.set(instanceId, new Set());
    if (byTarget.has(scriptTarget)) {
      if (byTarget.get(scriptTarget)) warnings.push(`Ambiguous part name ${scriptTarget}. Assign unique script names before issue.`);
      byTarget.set(scriptTarget, null);
    } else {
      byTarget.set(scriptTarget, instanceId);
    }
    if ((part.qty ?? 1) > 1) {
      warnings.push(`Part ${instanceId} has several units but only one recorded position. Verify each support separately.`);
    }
  }
  const connect = (a: string, b: string) => {
    edges.get(a)!.add(b);
    edges.get(b)!.add(a);
  };
  const pair = (a: string, b: string) => a < b ? a + '\0' + b : b + '\0' + a;
  for (const c of contacts) {
    const a = byTarget.get(c.a), b = byTarget.get(c.b);
    if (!a || !b) continue;
    if (c.kind === 'FlushContact' || (c.kind === 'Intersecting' && c.allowedJoint && !botanical(c.a) && !botanical(c.b))) {
      connect(a, b);
    } else {
      excluded.add(pair(a, b));
    }
  }
  // GLB-only boxes (e.g. instanced slats) are absent from CAD lint. Infer
  // contacts only between solid cuboids with a coincident face. Overlapping
  // envelopes of curved parts and near-gaps do not establish support.
  const boxes = rawEntries.filter(({ scriptTarget, part: { invariants: v } }) => {
    const volume = v.size[0] * v.size[1] * v.size[2];
    return !botanical(scriptTarget) && v.watertight && v.faces === 12 && volume > 0 && Math.abs(v.volume - volume) <= volume * 1e-5;
  });
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i]!;
    const va = a.part.invariants;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]!;
      const vb = b.part.invariants;
      let faces = 0;
      for (let axis = 0; axis < 3; axis++) {
        const overlap = Math.min(va.bbox_max[axis]!, vb.bbox_max[axis]!) - Math.max(va.bbox_min[axis]!, vb.bbox_min[axis]!);
        if (overlap < -eps) { faces = 0; break; }
        if (overlap <= eps) faces++;
      }
      if (faces === 1 && !excluded.has(pair(a.instanceId, b.instanceId))) connect(a.instanceId, b.instanceId);
    }
  }

  // A named backing must itself have a path to the wall or other support.
  const queue: string[] = [];
  const byId = new Map(rawEntries.map(e => [e.instanceId, e]));
  const anchor = (id: string, reason: string) => {
    supportByInstance.set(id, { supported: true, reason });
    queue.push(id);
  };
  for (const { instanceId, scriptTarget, part, ann } of rawEntries) {
    const { bbox_min: min, bbox_max: max } = part.invariants;
    if (isWall && (Math.abs(max[1]) <= eps || Math.abs(min[1]) <= eps)) {
      anchor(instanceId, botanical(scriptTarget) ? 'backing-contact' : 'wall-mounted');
    } else if (!botanical(scriptTarget)) {
      if (ann?.support && declaredSupports.has(ann.support)) anchor(instanceId, `annotated:${ann.support}`);
      else if (Math.abs(min[2]) <= eps) anchor(instanceId, 'floor-grounded');
      else if (opts.category === 'ceiling-feature' && Math.abs(opts.overallMaxZ - max[2]) <= eps) {
        anchor(instanceId, 'ceiling-mounted');
      }
    }
  }
  for (const id of queue) {
    const from = byId.get(id)!;
    for (const other of edges.get(id)!) {
      if (supportByInstance.has(other)) continue;
      const to = byId.get(other)!;
      if (botanical(to.scriptTarget)) {
        if (!botanical(from.scriptTarget) && !/^(medallion_disk|backing|panel|fluted_slat|custom_face|custom_slat|gypsum_sweep)(_|$)/.test(from.scriptTarget)) continue;
        anchor(other, 'backing-contact');
      } else if (!botanical(from.scriptTarget)) {
        anchor(other, 'contact-path');
      }
    }
  }
  for (const { instanceId, scriptTarget, part } of rawEntries) {
    if (supportByInstance.has(instanceId)) continue;
    const detail = botanical(scriptTarget);
    supportByInstance.set(instanceId, { supported: false, reason: detail ? 'no-backing-contact' : 'floating' });
    unsupportedIds.push(instanceId);
    warnings.push(detail
      ? `Unsupported botanical piece ${instanceId} has no continuous backing contact.`
      : `Unsupported / floating part ${instanceId} (Z ${Math.round(part.invariants.bbox_min[2])}..${Math.round(part.invariants.bbox_max[2])} mm) has no support path to floor, wall or suspension.`);
  }
  return { supportByInstance, unsupportedIds, warnings };
}

/**
 * Extracts a workshop-ready `FabricationAssemblyManifest` from Sculta part
 * invariants, compiled CAD features, contact graph, and `# @part` annotations.
 */
export function extractFabricationManifestFromSculta(input: {
  assemblyId: string;
  name: string;
  category: FabricationAssemblyManifest['category'];
  templateId?: string;
  boqRef?: string;
  hostWallId?: string;
  sourceScript: string;
  sourceEngine: FabricationAssemblyManifest['sourceEngine'];
  parts: readonly ScultaCompilePartPayload[];
  contacts?: readonly ScultaRawContact[];
  warnings?: readonly string[];
  lintClean?: boolean;
  lintFindings?: readonly ScultaLintFinding[];
  booleanApproximate?: boolean;
  standards?: Partial<WorkshopStandards>;
}): FabricationAssemblyManifest {
  const standards: WorkshopStandards = { ...DEFAULT_WORKSHOP_STANDARDS, ...(input.standards ?? {}) };
  const ann = parseScultaAnnotations(input.sourceScript);
  const strips = stripMetrics(input.sourceScript);
  const warnings = [...(input.warnings ?? [])];

  // Collapse instanced names (e.g. `back_channel_0`, `back_channel_1`) into deduplicated fabrication rows.
  interface Bucket {
    rep: ScultaCompilePartPayload;
    baseName: string;
    group: string;
    role: FabricationPartRole;
    materialCode: string;
    finishedMm: [number, number, number];
    cutMm: [number, number, number];
    edgeBanding: FabricationEdgeBanding;
    grainLock: boolean;
    grainAxis: 'L' | 'W' | 'H' | 'N';
    cncOps: FabricationCncOp[];
    isCurved: boolean;
    linearLengthMm?: number;
    watertight: boolean;
    qty: number;
    bboxMinMm: [number, number, number];
    bboxMaxMm: [number, number, number];
    notes?: string;
  }

  const buckets = new Map<string, Bucket>();
  const rawInstanceDrafts: Array<{
    instanceId: string;
    scriptTarget: string;
    baseName: string;
    sig: string;
    group: string;
    materialCode: string;
    part: ScultaCompilePartPayload;
    ann?: ScultaPartAnnotation;
    watertight: boolean;
  }> = [];
  const seenInstanceNames = new Map<string, number>();
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  for (const p of input.parts) {
    const inv = p.invariants;
    minX = Math.min(minX, inv.bbox_min[0]);
    minY = Math.min(minY, inv.bbox_min[1]);
    minZ = Math.min(minZ, inv.bbox_min[2]);
    maxX = Math.max(maxX, inv.bbox_max[0]);
    maxY = Math.max(maxY, inv.bbox_max[1]);
    maxZ = Math.max(maxZ, inv.bbox_max[2]);

    const baseName = p.name.replace(/_\d+$/, '');
    const pAnn = ann.parts.get(p.name) ?? ann.parts.get(baseName);
    const group = p.group ?? ann.groupByPart.get(p.name) ?? ann.groupByPart.get(baseName) ?? 'assembly';
    const materialCode =
      pAnn?.materialCode ??
      p.materialCode ??
      ann.materialByPart.get(p.name) ??
      ann.materialByPart.get(baseName) ??
      'MDF_MR_18MM';

    // Part-local principal dimensions [L, W, T] from largest planar face normal + wall_thickness cross-check
    const rawAxes = [Math.abs(inv.size[0]), Math.abs(inv.size[1]), Math.abs(inv.size[2])].sort((a, b) => b - a);
    let L = roundHalfMm(rawAxes[0]!);
    let W = roundHalfMm(rawAxes[1]!);
    let T = roundHalfMm(rawAxes[2]!);

    const feat = p.features;
    const isLed = materialCode === 'LED_WARM_2700K';
    const stripMetric = isLed ? strips.get(p.name) : undefined;
    const linearLengthMm = isLed ? (stripMetric?.lengthMm ?? pAnn?.lengthMm) : undefined;
    // An oblique facet is not a board face. Keep the complete profile envelope
    // and extrusion width, even where a single steep segment dominates the mesh.
    const profiled = isLed || /^(branch|leaf|rib|continuous_shell)$/.test(baseName);
    if (isLed && linearLengthMm !== undefined) {
      // Use true curved centerline arc length and consistent ribbon cross-section
      // for curved LED strips (canopy strips, shell cove, oculus ring, platform toe-kick)
      // so all strips report accurate, consistent dimensions instead of angled-facet spans.
      L = roundHalfMm(linearLengthMm);
      if (stripMetric) {
        W = stripMetric.widthMm;
        T = stripMetric.thicknessMm;
      } else if (baseName === 'oculus_ring_led') {
        W = 10;
        T = 10;
      } else if (baseName === 'platform_led') {
        W = 14;
        T = 12;
      }
    } else if (!profiled && feat?.planes?.length) {
      const largest = feat.planes[0]!;
      const planeSpans = [largest.span[0], largest.span[1], largest.span[2]].filter((s) => s > 1).sort((a, b) => b - a);
      if (planeSpans.length >= 2 && feat.wall_thickness && feat.wall_thickness.median > 0.5) {
        const wt = roundHalfMm(feat.wall_thickness.median);
        // When the largest plane spans match an angled/rotated board, prefer its true planar L/W + wall thickness!
        if (Math.abs(wt - T) <= 3 || largest.orientation === 'oblique') {
          L = roundHalfMm(planeSpans[0]!);
          W = roundHalfMm(planeSpans[1]!);
          T = wt;
        }
      }
    }

    const finishedMm: [number, number, number] = [L, W, T];
    const role = pAnn?.role ?? inferRoleFromGroupAndMaterial(group, baseName, materialCode, finishedMm);
    const edgeBanding = computeEdgeBanding(role, pAnn, standards);

    const deductL = standards.deductEdgeBanding ? (edgeBanding.L1 ?? 0) + (edgeBanding.L2 ?? 0) : 0;
    const deductW = standards.deductEdgeBanding ? (edgeBanding.W1 ?? 0) + (edgeBanding.W2 ?? 0) : 0;
    const cutMm: [number, number, number] = [
      Math.max(1, roundHalfMm(L - deductL)),
      Math.max(1, roundHalfMm(W - deductW)),
      T,
    ];

    const cncOps: FabricationCncOp[] = [];
    if (feat?.cylinders?.length) {
      for (const cyl of feat.cylinders) {
        if (cyl.kind === 'bore') {
          cncOps.push({
            kind: 'bore',
            label: `Ø${roundHalfMm(cyl.diameter)} × ${roundHalfMm(cyl.height)} mm bore (${cyl.axis_label})`,
            diameterMm: roundHalfMm(cyl.diameter),
            depthMm: roundHalfMm(cyl.height),
            xMm: roundHalfMm(cyl.center[0] - inv.bbox_min[0]),
            yMm: roundHalfMm(cyl.center[1] - inv.bbox_min[1]),
            face: cyl.axis_label,
          });
        }
      }
    }
    if (!profiled && feat?.planes?.length) {
      for (const pl of feat.planes) {
        if (pl.orientation === 'oblique') {
          const nz = Math.abs(pl.normal[2]);
          const deg = Math.round((Math.acos(Math.min(1, nz)) * 180) / Math.PI);
          if (deg >= 40 && deg <= 50) {
            cncOps.push({ kind: 'miter', label: `${deg}° Mitered edge`, angleDeg: deg });
            break;
          }
        }
      }
    }
    const planarArea = (feat?.planes ?? []).reduce((s, pl) => s + (pl.area || 0), 0);
    const surfArea = Math.max(1, inv.surface_area || feat?.surface_area || 1);
    const nonPlanarRatio = feat?.planes?.length ? Math.max(0, 1 - planarArea / surfArea) : 0;
    const isCurved = Boolean(
      feat?.cylinders?.some((c) => c.kind === 'boss' && c.radius > 120) ||
      (nonPlanarRatio > 0.18 && inv.faces > 24 && role !== 'hardware' && role !== 'upholstery'),
    );
    if (isCurved) {
      cncOps.push({ kind: 'curved', label: 'Curved / CNC-Template panel (verify radius)' });
    }

    const grainAxis = pAnn?.grain ?? (/oak|walnut|ven|wood|timber|flute/i.test(materialCode) ? 'L' : 'N');
    const grainLock = grainAxis !== 'N';

    const sig = [
      baseName,
      group,
      role,
      materialCode,
      finishedMm.join('x'),
      linearLengthMm?.toFixed(5) ?? '',
      JSON.stringify(edgeBanding),
      cncOps.map((o) => o.label).join(';'),
    ].join('|');

    const existing = buckets.get(sig);
    const incQty = Math.max(1, p.qty ?? 1);
    const isWatertight = inv.watertight && inv.non_manifold_edges === 0;
    const dupCount = seenInstanceNames.get(p.name) ?? 0;
    seenInstanceNames.set(p.name, dupCount + 1);
    const instanceId = dupCount === 0 ? p.name : `${p.name}#${dupCount + 1}`;
    rawInstanceDrafts.push({
      instanceId,
      scriptTarget: p.name,
      baseName,
      sig,
      group,
      materialCode,
      part: p,
      ann: pAnn,
      watertight: isWatertight,
    });
    if (existing) {
      existing.qty += incQty;
      existing.watertight &&= isWatertight;
    } else {
      buckets.set(sig, {
        rep: p,
        baseName,
        group,
        role,
        materialCode,
        finishedMm,
        cutMm,
        edgeBanding,
        grainLock,
        grainAxis,
        cncOps,
        isCurved,
        linearLengthMm,
        watertight: isWatertight,
        qty: incQty,
        bboxMinMm: [...inv.bbox_min] as [number, number, number],
        bboxMaxMm: [...inv.bbox_max] as [number, number, number],
        notes: pAnn?.notes,
      });
    }
  }

  let tagIdx = 0;
  const tagBySig = new Map<string, string>();
  const partsOut: FabricationPartSpec[] = [...buckets.entries()].map(([sig, b]) => {
    tagIdx += 1;
    const partTag = `P${String(tagIdx).padStart(2, '0')}`;
    tagBySig.set(sig, partTag);
    return {
      partTag,
      name: b.baseName,
      group: b.group,
      role: b.role,
      materialCode: b.materialCode,
      materialName: humanizeMaterialCode(b.materialCode),
      qty: b.qty,
      finishedMm: b.finishedMm,
      cutMm: b.cutMm,
      edgeBanding: b.edgeBanding,
      grainLock: b.grainLock,
      grainAxis: b.grainAxis,
      volumeMm3: Math.round(b.rep.invariants.volume),
      surfaceAreaMm2: Math.round(b.rep.invariants.surface_area),
      bboxMinMm: b.bboxMinMm,
      bboxMaxMm: b.bboxMaxMm,
      cncOps: b.cncOps,
      isCurved: b.isCurved,
      watertight: b.watertight,
      ...(b.linearLengthMm !== undefined ? { linearLengthMm: b.linearLengthMm } : {}),
      ...(b.notes ? { notes: b.notes } : {}),
    };
  });

  const contacts: FabricationContact[] = (input.contacts ?? []).map((c) => {
    const annA = ann.parts.get(c.a) ?? ann.parts.get(c.a.replace(/_\d+$/, ''));
    const annB = ann.parts.get(c.b) ?? ann.parts.get(c.b.replace(/_\d+$/, ''));
    const allowedJoint = Boolean(annA?.allowedJoint || annB?.allowedJoint);
    return {
      a: c.a,
      b: c.b,
      kind: c.kind,
      minDistanceMm: Number(c.min_distance.toFixed(2)),
      allowedJoint,
    };
  });

  const clashCount = contacts.filter((c) => c.kind === 'Intersecting' && !c.allowedJoint).length;
  if (clashCount > 0) {
    warnings.push(`${clashCount} unpermitted panel intersection(s) detected — review before workshop issue.`);
  }
  const lintFindings = input.lintFindings ? [...input.lintFindings] : [];
  const supportAudit = evaluatePhysicalSupport(rawInstanceDrafts, contacts, {
    category: input.category,
    hostWallId: input.hostWallId,
    assemblyType: ann.assemblyType,
    overallMaxZ: Number.isFinite(maxZ) ? maxZ : 0,
  });
  warnings.push(...supportAudit.warnings);
  const instancesOut: FabricationInstanceSpec[] = rawInstanceDrafts.map((d) => {
    const sup = supportAudit.supportByInstance.get(d.instanceId)!;
    return {
      instanceId: d.instanceId,
      scriptTarget: d.scriptTarget,
      baseName: d.baseName,
      partTag: tagBySig.get(d.sig) ?? 'P01',
      group: d.group,
      materialCode: d.materialCode,
      bboxMinMm: [...d.part.invariants.bbox_min] as [number, number, number],
      bboxMaxMm: [...d.part.invariants.bbox_max] as [number, number, number],
      sizeMm: [...d.part.invariants.size] as [number, number, number],
      watertight: d.watertight,
      supported: sup.supported,
      supportReason: sup.reason,
    };
  });
  const rail = input.parts.find(p => /^rail_\d+$/.test(p.name) && /canopy/.test(p.group ?? ann.groupByPart.get(p.name) ?? ''));
  if (rail && rail.invariants.bbox_min[2] < 2100) {
    warnings.push('Canopy clear headroom ' + Math.round(rail.invariants.bbox_min[2]) + ' mm is below 2100 mm.');
  }
  for (const c of contacts) {
    if (c.kind !== 'NearGap' || c.allowedJoint) continue;
    if (!lintFindings.some(f => f.code === 'GRAZING_GAP' && f.part.includes(c.a) && f.part.includes(c.b))) {
      warnings.push('NearGap between ' + c.a + ' and ' + c.b + ' (' + c.minDistanceMm + ' mm).');
    }
  }
  if (input.booleanApproximate) {
    warnings.push('Sculta boolean fell back to approximate mesh evaluation — verify geometry before workshop issue.');
  }
  for (const f of lintFindings) {
    if (f.severity === 'warn') {
      warnings.push(`CAD lint (${f.part || f.code}): ${f.message}`);
    }
  }
  if (input.lintClean === false && !lintFindings.some(f => f.severity === 'warn')) warnings.push('CAD lint did not pass.');
  const allWatertight = partsOut.length > 0 && partsOut.every((p) => p.watertight);
  if (!allWatertight) warnings.push('No complete set of watertight parts.');
  const overallMm: [number, number, number] = Number.isFinite(minX)
    ? [Math.round(maxX - minX), Math.round(maxY - minY), Math.round(maxZ - minZ)]
    : [0, 0, 0];

  return {
    assemblyId: input.assemblyId,
    name: input.name,
    category: input.category,
    ...(input.templateId ? { templateId: input.templateId } : {}),
    ...(input.boqRef ? { boqRef: input.boqRef } : {}),
    ...(input.hostWallId ? { hostWallId: input.hostWallId } : {}),
    overallMm,
    parts: partsOut,
    instances: instancesOut,
    ...(supportAudit.unsupportedIds.length ? { unsupportedParts: supportAudit.unsupportedIds } : {}),
    contacts,
    clashCount,
    warnings,
    ...(typeof input.lintClean === 'boolean' ? { lintClean: input.lintClean } : {}),
    ...(lintFindings.length ? { lintFindings } : {}),
    ...(input.booleanApproximate ? { booleanApproximate: true } : {}),
    verified:
      allWatertight &&
      clashCount === 0 &&
      supportAudit.unsupportedIds.length === 0 &&
      warnings.length === 0,
    sourceEngine: input.sourceEngine,
  };
}

// ------------------------------------------------------------------ Tier-2 Schematic Fallback (custom-model-builder)

export function extractSchematicManifestFromItem(item: {
  id: string;
  label: string;
  kind: string;
  subtype: string;
  wMm: number;
  dMm: number;
  hMm: number;
  refSn?: string;
}): FabricationAssemblyManifest {
  const W = Math.max(300, Math.round(item.wMm));
  const D = Math.max(200, Math.round(item.dMm));
  const H = Math.max(300, Math.round(item.hMm));
  const t = 18;
  const plinthH = 100;
  const parts: FabricationPartSpec[] = [];
  const addPart = (
    name: string,
    role: FabricationPartRole,
    mat: string,
    qty: number,
    minMm: [number, number, number],
    maxMm: [number, number, number],
    notes?: string,
  ) => {
    const sx = Math.max(1, Math.round(maxMm[0] - minMm[0]));
    const sy = Math.max(1, Math.round(maxMm[1] - minMm[1]));
    const sz = Math.max(1, Math.round(maxMm[2] - minMm[2]));
    const sorted = [sx, sy, sz].sort((a, b) => b - a) as [number, number, number];
    const eb = computeEdgeBanding(role, undefined, DEFAULT_WORKSHOP_STANDARDS);
    const dL = (eb.L1 ?? 0) + (eb.L2 ?? 0);
    const dW = (eb.W1 ?? 0) + (eb.W2 ?? 0);
    parts.push({
      partTag: `P${String(parts.length + 1).padStart(2, '0')}`,
      name,
      group: `schematic/${role}`,
      role,
      materialCode: mat,
      materialName: humanizeMaterialCode(mat),
      qty,
      finishedMm: sorted,
      cutMm: [Math.max(1, sorted[0] - dL), Math.max(1, sorted[1] - dW), sorted[2]],
      edgeBanding: eb,
      grainLock: /oak|walnut|ven/i.test(mat),
      volumeMm3: sx * sy * sz,
      surfaceAreaMm2: 2 * (sx * sy + sy * sz + sx * sz),
      bboxMinMm: minMm,
      bboxMaxMm: maxMm,
      cncOps: [],
      isCurved: false,
      watertight: true,
      schematic: true,
      notes: notes ?? 'Schematic estimate — convert to Sculta assembly for workshop cut verification',
    });
  };

  if (/booth|banquette/i.test(`${item.subtype} ${item.label}`)) {
    const seatH = 450;
    addPart('plinth_base', 'plinth', 'PLY_MR_18MM_LAM_BLK', 1, [30, 30, 0], [W - 30, D - 30, plinthH]);
    addPart('gable_end', 'carcass', 'MDF_WALNUT_VEN_18MM', 2, [0, 0, plinthH], [t, D, H]);
    addPart('back_shroud', 'carcass', 'MDF_WALNUT_VEN_18MM', 1, [t, D - t, plinthH], [W - t, D, H]);
    addPart('seat_deck', 'carcass', 'PLY_MR_18MM_RAW', 1, [t, 0, seatH - 90 - t], [W - t, D - t, seatH - 90]);
    addPart('seat_cushion', 'upholstery', 'FAB_BOUCLE_WARM_STONE', 1, [t, 40, seatH - 90], [W - t, D - 100, seatH]);
    addPart('back_cushion', 'upholstery', 'FAB_BOUCLE_WARM_STONE', 1, [t, D - 105, seatH], [W - t, D - t, H - 30]);
  } else if (/wardrobe|cabinet|credenza/i.test(`${item.subtype} ${item.label}`)) {
    const doors = Math.max(2, Math.min(8, Math.round(W / 550)));
    const doorW = Math.round((W - 2 * (doors + 1)) / doors);
    addPart('plinth_front', 'plinth', 'MDF_WALNUT_VEN_18MM', 1, [0, 35, 0], [W, 35 + t, plinthH]);
    addPart('carcass_gable', 'carcass', 'MDF_WALNUT_VEN_18MM', 2, [0, 0, plinthH], [t, D - t, H]);
    addPart('top_bottom_deck', 'carcass', 'MDF_WALNUT_VEN_18MM', 2, [t, 0, plinthH], [W - t, D - t, plinthH + t]);
    addPart('back_panel', 'sheet', 'MDF_BACK_6MM', 1, [t, D - 24, plinthH], [W - t, D - 18, H]);
    addPart('internal_shelf', 'carcass', 'MDF_OAK_VEN_18MM', Math.max(2, Math.floor((H - 400) / 420)), [t, 20, 600], [W - t, D - 30, 600 + t]);
    addPart('door_leaf', 'fronts', 'MDF_WALNUT_VEN_18MM', doors, [2, 0, plinthH + 2], [2 + doorW, t, H - 2]);
  } else {
    // Counter / Island / Reception / Joinery fallback
    const topT = 20;
    addPart('plinth_recessed', 'plinth', 'PLY_MR_18MM_LAM_BLK', 1, [40, 40, 0], [W - 40, D - 40, plinthH]);
    addPart('carcass_gable', 'carcass', 'MDF_OAK_VEN_18MM', 2, [0, 0, plinthH], [t, D, H - topT]);
    addPart('front_apron', 'fronts', 'MDF_OAK_VEN_18MM', 1, [t, 0, plinthH], [W - t, t, H - topT]);
    addPart('internal_shelf', 'carcass', 'PLY_MR_18MM_RAW', 2, [t, t, Math.round(H * 0.45)], [W - t, D - t, Math.round(H * 0.45) + t]);
    addPart('worktop_slab', 'worktop', 'QTZ_CALACATTA_20MM', 1, [0, 0, H - topT], [W, D, H]);
  }

  const manifest: FabricationAssemblyManifest = {
    assemblyId: item.id,
    nodeId: item.id,
    name: item.label,
    category: /booth|banquette/i.test(item.subtype) ? 'booth' : 'joinery',
    ...(item.refSn ? { boqRef: item.refSn } : {}),
    overallMm: [W, D, H],
    parts,
    contacts: [],
    clashCount: 0,
    warnings: ['Schematic Tier-2 breakdown — compile with Sculta for verified workshop cut list'],
    verified: false,
    sourceEngine: 'schematic',
  };
  manifest.projectedViews = buildProjectedViewsFromParts(parts);
  return manifest;
}

// ------------------------------------------------------------------ 2D Sheet Goods & 1D Linear Stock Nesting

interface NestRect {
  assemblyId: string;
  partTag: string;
  partName: string;
  w: number;
  h: number;
  grainLock: boolean;
}

/**
 * 2D Shelf/Guillotine sheet-goods nesting respecting grain-direction lock,
 * perimeter board trim, and saw-blade kerf.
 */
export function nestSheetParts(
  materialCode: string,
  materialName: string,
  thicknessMm: number,
  items: readonly NestRect[],
  standards: WorkshopStandards,
): SheetMaterialNesting {
  const [sheetL, sheetW] = standards.sheetSizeMm;
  const usableL = Math.max(0, sheetL - 2 * standards.sheetTrimMm);
  const usableW = Math.max(0, sheetW - 2 * standards.sheetTrimMm);
  const thicknessCode = materialCode.match(/(?:^|_)(\d+(?:\.\d+)?)MM(?:_|$)/i);
  const nominalMm = thicknessCode ? Number(thicknessCode[1]) : undefined;
  const kerf = standards.kerfMm;

  const sorted = [...items].sort((a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h) || b.w * b.h - a.w * a.h);

  interface Shelf {
    y: number;
    height: number;
    cursorX: number;
  }
  interface Sheet {
    shelves: Shelf[];
    usedY: number;
  }

  const sheets: Sheet[] = [];
  const placements: SheetPlacement[] = [];
  const unnested: UnnestedSheetPart[] = [];

  for (const item of sorted) {
    // Allow 90-degree rotation only when grainLock is false
    const orientations: { w: number; h: number; rotated: boolean }[] = item.grainLock
      ? [{ w: item.w, h: item.h, rotated: false }]
      : [
          { w: item.w, h: item.h, rotated: false },
          ...(item.w !== item.h ? [{ w: item.h, h: item.w, rotated: true }] : []),
        ];

    const fitting = orientations.find((o) => o.w <= usableL && o.h <= usableW);
    const reasons = [];
    if (!fitting) reasons.push(`OVERSIZE for ${sheetL}×${sheetW} mm stock after trim`);
    if (nominalMm != null && Math.abs(thicknessMm - nominalMm) > 0.001) {
      reasons.push(`THICKNESS MISMATCH (${thicknessMm} mm cut vs ${nominalMm} mm stock)`);
    }
    if (!fitting || reasons.length) {
      unnested.push({
        assemblyId: item.assemblyId, partTag: item.partTag, partName: item.partName,
        materialCode, thicknessMm, lengthMm: item.w, widthMm: item.h, qty: 1,
        reason: reasons.join(' / '),
      });
      continue;
    }
    let placed = false;
    for (let si = 0; si < sheets.length && !placed; si++) {
      const sh = sheets[si]!;
      for (const shelf of sh.shelves) {
        for (const ori of orientations) {
          if (ori.h <= shelf.height && shelf.cursorX + ori.w <= usableL) {
            placements.push({
              sheetIndex: si + 1,
              assemblyId: item.assemblyId,
              partTag: item.partTag,
              partName: item.partName,
              xMm: standards.sheetTrimMm + shelf.cursorX,
              yMm: standards.sheetTrimMm + shelf.y,
              wMm: ori.w,
              hMm: ori.h,
              rotated: ori.rotated,
            });
            shelf.cursorX += ori.w + kerf;
            placed = true;
            break;
          }
        }
        if (placed) break;
      }
      if (!placed) {
        // Try opening a new shelf on this sheet
        for (const ori of orientations) {
          if (ori.w <= usableL && sh.usedY + ori.h <= usableW) {
            const shelf: Shelf = { y: sh.usedY, height: ori.h, cursorX: ori.w + kerf };
            sh.shelves.push(shelf);
            sh.usedY += ori.h + kerf;
            placements.push({
              sheetIndex: si + 1,
              assemblyId: item.assemblyId,
              partTag: item.partTag,
              partName: item.partName,
              xMm: standards.sheetTrimMm,
              yMm: standards.sheetTrimMm + shelf.y,
              wMm: ori.w,
              hMm: ori.h,
              rotated: ori.rotated,
            });
            placed = true;
            break;
          }
        }
      }
    }

    if (!placed) {
      const ori = fitting;
      const newSheet: Sheet = {
        shelves: [{ y: 0, height: ori.h, cursorX: ori.w + kerf }],
        usedY: ori.h + kerf,
      };
      sheets.push(newSheet);
      placements.push({
        sheetIndex: sheets.length,
        assemblyId: item.assemblyId,
        partTag: item.partTag,
        partName: item.partName,
        xMm: standards.sheetTrimMm,
        yMm: standards.sheetTrimMm,
        wMm: ori.w,
        hMm: ori.h,
        rotated: ori.rotated,
      });
    }
  }

  const netAreaM2 = placements.reduce((s, r) => s + (r.wMm * r.hMm) / 1e6, 0);
  const grossAreaM2 = sheets.length * ((sheetL * sheetW) / 1e6);
  const utilizationPct = grossAreaM2 > 0 ? Math.min(100, (netAreaM2 / grossAreaM2) * 100) : 0;
  const wastePct = Math.max(0, 100 - utilizationPct);

  return {
    materialCode,
    materialName,
    thicknessMm,
    sheetSizeMm: [sheetL, sheetW],
    sheetsRequired: sheets.length,
    partCount: placements.length,
    netAreaM2: Number(netAreaM2.toFixed(2)),
    grossAreaM2: Number(grossAreaM2.toFixed(2)),
    utilizationPct: Number(utilizationPct.toFixed(1)),
    wastePct: Number(wastePct.toFixed(1)),
    placements,
    unnested,
  };
}

/**
 * 1D Best-Fit Decreasing cutting-stock optimization for timber battens,
 * PVD channels, mouldings, and framing rails.
 */
export function nestLinearStock(
  materialCode: string,
  materialName: string,
  sectionMm: [number, number],
  cuts: readonly { assemblyId: string; partTag: string; partName: string; lengthMm: number }[],
  standards: WorkshopStandards,
): LinearMaterialNesting {
  const stockLen = standards.linearStockMm;
  const kerf = standards.kerfMm;
  const sorted = [...cuts].sort((a, b) => b.lengthMm - a.lengthMm);
  const bars: LinearBarCut[] = [];
  const oversizeCuts: LinearBarCut['cuts'] = [];

  for (const cut of sorted) {
    if (cut.lengthMm > stockLen) {
      oversizeCuts.push(cut);
      continue;
    }
    let bestIdx = -1;
    let bestRem = Infinity;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i]!;
      const need = b.cuts.length > 0 ? cut.lengthMm + kerf : cut.lengthMm;
      const rem = b.stockLengthMm - b.usedMm - need;
      if (rem >= 0 && rem < bestRem) {
        bestRem = rem;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      const b = bars[bestIdx]!;
      const need = b.cuts.length > 0 ? cut.lengthMm + kerf : cut.lengthMm;
      b.usedMm += need;
      b.offcutMm = Math.max(0, b.stockLengthMm - b.usedMm);
      b.cuts.push(cut);
    } else {
      bars.push({
        barIndex: bars.length + 1,
        stockLengthMm: stockLen,
        usedMm: cut.lengthMm,
        offcutMm: stockLen - cut.lengthMm,
        cuts: [cut],
      });
    }
  }

  const totalNetMm = cuts.reduce((s, c) => s + c.lengthMm, 0);
  const packedNetMm = totalNetMm - oversizeCuts.reduce((s, c) => s + c.lengthMm, 0);
  const totalGrossMm = bars.reduce((s, b) => s + b.stockLengthMm, 0);

  return {
    materialCode,
    materialName,
    sectionMm,
    stockLengthMm: stockLen,
    barsRequired: bars.length,
    totalLinearM: totalNetMm / 1000,
    stockLinearM: totalGrossMm / 1000,
    wastePct: totalGrossMm > 0 ? Number((((totalGrossMm - packedNetMm) / totalGrossMm) * 100).toFixed(1)) : null,
    oversizeCuts,
    bars,
  };
}

/**
 * Aggregates every fabrication assembly in a project into a unified working
 * Cutting List, 2D Sheet Nesting Plan, 1D Linear Stock Plan, Surface Takeoff,
 * and Hardware Schedule.
 */
export function buildProjectCuttingList(
  assemblies: readonly FabricationAssemblyManifest[],
  standardsOverride?: Partial<WorkshopStandards>,
  parity?: {
    /** Expected BOQ LED linear meters keyed by assemblyId (triggers warning if > 1% mismatch). */
    expectedBoqLedLmByAssembly?: ReadonlyMap<string, number>;
  },
): ProjectCuttingListReport {
  const standards: WorkshopStandards = { ...DEFAULT_WORKSHOP_STANDARDS, ...(standardsOverride ?? {}) };
  const sheetGroups = new Map<string, { code: string; name: string; t: number; rects: NestRect[] }>();
  const linearGroups = new Map<string, { code: string; name: string; sec: [number, number]; cuts: { assemblyId: string; partTag: string; partName: string; lengthMm: number }[] }>();
  const surfaceGroups = new Map<string, SurfaceMaterialTakeoff>();
  const hardwareSchedule: HardwareScheduleRow[] = [];
  const unnestedSheetParts: UnnestedSheetPart[] = [];
  const reviewed = assemblies.map((asm) => {
    const mult = Math.max(1, Math.round(asm.placementCount ?? 1));
    const warnings = [...asm.warnings];
    if (asm.instances) {
      // Instance records describe one design. Validate them before extending
      // the quantities across placements of that design in the project.
      const ids = new Set<string>();
      const qtyByTag = new Map<string, number>();
      for (const inst of asm.instances) {
        if (ids.has(inst.instanceId)) warnings.push(`Duplicate physical part ID ${inst.instanceId}. Verify the cut list.`);
        ids.add(inst.instanceId);
        qtyByTag.set(inst.partTag, (qtyByTag.get(inst.partTag) ?? 0) + 1);
      }
      for (const p of asm.parts) {
        const actual = qtyByTag.get(p.partTag) ?? 0;
        if (p.qty !== actual) warnings.push(`${p.partTag} quantity mismatch — ${p.qty} cuts for ${actual} physical parts per assembly.`);
        qtyByTag.delete(p.partTag);
      }
      for (const tag of qtyByTag.keys()) warnings.push(`Physical parts for ${tag} are missing from the cut list.`);
    }
    return {
      ...asm,
      placementCount: mult,
      parts: asm.parts.map((p) => (mult > 1 ? { ...p, qty: p.qty * mult } : { ...p })),
      warnings,
      verified: asm.verified && asm.clashCount === 0 && warnings.length === 0,
    };
  });
  const byAssembly = new Map(reviewed.map((asm) => [asm.assemblyId, asm]));
  const warn = (assemblyId: string, message: string) => {
    const asm = byAssembly.get(assemblyId);
    if (!asm) return;
    if (!asm.warnings.includes(message)) asm.warnings.push(message);
    asm.verified = false;
  };

  let totalParts = 0;
  let totalClashes = 0;

  for (const asm of reviewed) {
    const mult = Math.max(1, Math.round(asm.placementCount ?? 1));
    totalClashes += asm.clashCount * mult;
    const unsupported = new Set(asm.unsupportedParts ?? []);
    for (const p of asm.instances ?? []) if (!p.supported) unsupported.add(p.instanceId);
    if (unsupported.size) {
      asm.unsupportedParts = [...unsupported];
      asm.verified = false;
      if (!asm.warnings.some(w => /unsupported|floating/i.test(w))) {
        asm.warnings.push(`Unsupported parts require review — ${asm.unsupportedParts.join(', ')}.`);
      }
    }
    let hingedDoors = 0;
    let maxDoorH = 0;
    const ledRuns = new Map<string, { mm: number; pieces: number; estimated: boolean }>();
    const postSupported = asm.parts.some((p) => /^canopy\//i.test(p.group) || /^(?:left_|right_)?post(?:_|$)/i.test(p.name));
    for (const part of asm.parts) {
      totalParts += part.qty;
      const [L, W, T] = part.cutMm;

      if (part.role === 'hardware') {
        if (/(?:^|[ _-])(?:led|strip)(?:[ _-]|$)/i.test(`${part.name} ${part.materialCode}`)) {
          // Sum the modeled centerlines in mm, then round once per assembly and product.
          const run = ledRuns.get(part.materialCode) ?? { mm: 0, pieces: 0, estimated: false };
          const length = part.linearLengthMm;
          const modeled = length != null && Number.isFinite(length) && length > 0;
          run.mm += part.qty * (modeled ? length : L);
          run.pieces += part.qty;
          if (!modeled && (part.isCurved || /^(canopy|shell)\//i.test(part.group))) run.estimated = true;
          ledRuns.set(part.materialCode, run);
          continue;
        }
        const isLinearUnit = /rail/i.test(`${part.name} ${part.materialCode}`);
        hardwareSchedule.push({
          assemblyId: asm.assemblyId,
          assemblyName: asm.name,
          code: part.materialCode,
          description: `${part.name} (${Math.round(L)}×${Math.round(W)}×${Math.round(T)} mm)`,
          qty: part.qty,
          unit: isLinearUnit ? 'lm' : 'Nos',
          notes: part.notes,
        });
        continue;
      }

      if (part.role === 'fronts' && /door|leaf/i.test(part.name)) {
        hingedDoors += part.qty;
        maxDoorH = Math.max(maxDoorH, L);
      }

      // Irregular appliqués require a profile layout. Keep them out of both
      // rectangular sheet utilization and linear-bar allocation.
      if (part.materialCode === 'ALU_BRONZE_PVD' && (part.role === 'decor' || part.role === 'sheet' || (part.role === 'metal' && T <= 3))) {
        const reason = 'UNNESTED PROFILE / CNC LAYOUT REQUIRED';
        unnestedSheetParts.push({
          assemblyId: asm.assemblyId, partTag: part.partTag, partName: part.name,
          materialCode: part.materialCode, thicknessMm: T, lengthMm: L, widthMm: W,
          qty: part.qty, reason,
        });
        warn(asm.assemblyId, `${part.materialCode} ${T} mm — ${reason}`);
        continue;
      }

      if (part.role === 'battens' || part.role === 'linear' || (part.role === 'metal' && W <= 80 && T <= 80)) {
        const key = `${part.materialCode}|${W}x${T}`;
        const g = linearGroups.get(key) ?? {
          code: part.materialCode,
          name: part.materialName,
          sec: [W, T] as [number, number],
          cuts: [],
        };
        for (let q = 0; q < part.qty; q++) {
          g.cuts.push({ assemblyId: asm.assemblyId, partTag: part.partTag, partName: part.name, lengthMm: L });
        }
        linearGroups.set(key, g);
        continue;
      }

      if (part.role === 'carcass' || part.role === 'fronts' || part.role === 'plinth' || part.role === 'sheet' ||
          (part.role === 'decor' && /medallion_dis[ck]/i.test(part.name))) {
        const key = `${part.materialCode}|${T}`;
        const g = sheetGroups.get(key) ?? {
          code: part.materialCode,
          name: part.materialName,
          t: T,
          rects: [],
        };
        for (let q = 0; q < part.qty; q++) {
          g.rects.push({
            assemblyId: asm.assemblyId,
            partTag: part.partTag,
            partName: part.name,
            w: L,
            h: W,
            grainLock: part.grainLock,
          });
        }
        sheetGroups.set(key, g);
        continue;
      }

      // Surface materials (stone worktops, upholstery, glass, mirrors, sculptural decor)
      const sKey = `${part.materialCode}|${part.role}`;
      const netM2 = ((L * W) / 1e6) * part.qty;
      const wasteFactor = part.role === 'worktop' ? 1.15 : part.role === 'upholstery' ? 1.2 : 1.1;
      const cur = surfaceGroups.get(sKey);
      if (cur) {
        cur.partCount += part.qty;
        cur.netAreaM2 = Number((cur.netAreaM2 + netM2).toFixed(2));
        cur.grossAreaM2 = Number((cur.grossAreaM2 + netM2 * wasteFactor).toFixed(2));
      } else {
        surfaceGroups.set(sKey, {
          materialCode: part.materialCode,
          materialName: part.materialName,
          role: part.role,
          partCount: part.qty,
          netAreaM2: Number(netM2.toFixed(2)),
          grossAreaM2: Number((netM2 * wasteFactor).toFixed(2)),
        });
      }
    }

    let assemblyLedTotalLm = 0;
    for (const [code, run] of ledRuns) {
      const estimate = 'Missing LED centerline. Recompile before ordering.';
      if (run.estimated) warn(asm.assemblyId, `${code} — ${estimate}`);
      const roundedLm = Number((run.mm / 1000).toFixed(2));
      assemblyLedTotalLm += roundedLm;
      hardwareSchedule.push({
        assemblyId: asm.assemblyId, assemblyName: asm.name, code,
        description: `LED strip (${run.pieces} ${run.pieces === 1 ? 'run' : 'runs'})`,
        qty: roundedLm, unit: 'lm',
        ...(run.estimated ? { notes: estimate } : {}),
      });
    }
    const expectedBoqLed = parity?.expectedBoqLedLmByAssembly?.get(asm.assemblyId);
    if (expectedBoqLed !== undefined && (expectedBoqLed > 0 || assemblyLedTotalLm > 0)) {
      const denom = Math.max(expectedBoqLed, assemblyLedTotalLm, 0.01);
      const diffPct = (Math.abs(assemblyLedTotalLm - expectedBoqLed) / denom) * 100;
      if (diffPct > 1.0) {
        warn(
          asm.assemblyId,
          `BOQ vs Excel LED mismatch: BOQ ${expectedBoqLed.toFixed(2)} lm vs Excel ${assemblyLedTotalLm.toFixed(2)} lm (${diffPct.toFixed(1)}% diff).`,
        );
      }
    }

    // Auto-derive concealed cup hinges from hinged doors (Blum standard: 2 <= 900mm, 3 <= 1600mm, 4 <= 2100mm)
    if (hingedDoors > 0) {
      const hingesPerDoor = maxDoorH > 2100 ? 5 : maxDoorH > 1600 ? 4 : maxDoorH > 900 ? 3 : 2;
      hardwareSchedule.push({
        assemblyId: asm.assemblyId,
        assemblyName: asm.name,
        code: 'HW-HINGE-110-SC',
        description: `110° Soft-Close Concealed Cup Hinge Ø35 mm (${hingesPerDoor}/door)`,
        qty: hingedDoors * hingesPerDoor,
        unit: 'Nos',
      });
    }
    if (asm.category === 'wall-addon' && !postSupported) {
      hardwareSchedule.push({
        assemblyId: asm.assemblyId,
        assemblyName: asm.name,
        code: 'HW-ZCLIP-ALU',
        description: 'Interlocking Aluminium French Cleat / Z-Clip Wall Mounting Rail',
        qty: Math.max(2, Math.ceil((asm.overallMm[0] / 1000) * 2)) * mult,
        unit: 'lm',
      });
    }
  }

  const sheetPlans = [...sheetGroups.values()]
    .map((g) => nestSheetParts(g.code, g.name, g.t, g.rects, standards))
    .sort((a, b) => b.sheetsRequired - a.sheetsRequired);
  for (const plan of sheetPlans) {
    for (const item of plan.unnested) {
      unnestedSheetParts.push(item);
      warn(item.assemblyId, `${item.partTag} ${item.partName} — ${item.reason}`);
    }
  }
  const sheetNesting = sheetPlans.filter((plan) => plan.sheetsRequired > 0);

  const linearNesting = [...linearGroups.values()]
    .map((g) => nestLinearStock(g.code, g.name, g.sec, g.cuts, standards))
    .sort((a, b) => b.barsRequired - a.barsRequired);
  for (const plan of linearNesting) {
    for (const cut of plan.oversizeCuts) {
      warn(cut.assemblyId, `${cut.partTag} ${cut.partName} — OVERSIZE / SPLICE REQUIRED (${cut.lengthMm} mm vs ${plan.stockLengthMm} mm stock)`);
    }
  }

  return {
    standards,
    generatedAt: new Date().toISOString(),
    assemblies: reviewed,
    totalParts,
    totalClashes,
    sheetNesting,
    unnestedSheetParts,
    linearNesting,
    surfaceTakeoffs: [...surfaceGroups.values()],
    hardwareSchedule,
  };
}

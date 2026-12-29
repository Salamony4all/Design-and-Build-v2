// Pure-TypeScript, Vercel-safe Hybrid 1:1 Sculta Mesh + Pascal Swaps Compiler.
// Emit fitted architectural profiles before considering voxel reconstruction.
// Shared assets are trimmed in the original coordinate frame so adjoining
// cuts are coincident and independently editable.
//   - Real selectable Pascal Commercial Library GLB furniture/tree/display swaps
//
// Zero heavy dependencies; gracefully falls back when Sculta worker is offline.

import { z } from 'zod';
import { fitHybridEnvelope } from './hybrid-dimension-lock';
import { cleanPolygonCCW } from './spec-to-sculta';
import { fmtPolyRound, sanitizeScultaId } from './booth-sculta-helpers';
import { BoothLibraryFurnitureSchema, type BoothLibraryFurnitureItem } from './clean-cad-booth';
import { CLAY_PALETTE, type StagedClayLogEntry } from './staged-clay-booth';
import type { BoothReconstructionSpec } from './deterministic-booth-scene';
import type { ScultaCompiledAssemblyResult } from './sculta-templates';
import type { HybridFit } from './reconstruct-3d-client';

const Pt2Schema = z.tuple([z.number().finite(), z.number().finite()]);
const Box2Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);
const BBox3Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const HybridScultaPartSchema = z.object({
  id: z.string().min(1).max(64),
  role: z.enum([
    'pavilion_shell',
    'overhead_canopy',
    'wall_panel',
    'counter',
    'planter_plinth',
    'kiosk',
    'column',
  ]),
  group: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_./ -]+$/),
  kind: z.enum(['planar_box', 'sculpted_mesh', 'profile', 'cylinder']),
  assetName: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/).optional(),
  preserveMesh: z.boolean().optional(),
  profileMm: z.array(Pt2Schema).min(3).max(96).optional(),
  holesMm: z.array(z.array(Pt2Schema).min(3).max(96)).max(8).optional(),
  profilePlane: z.enum(['xy', 'vertical']).optional(),
  originMm: Pt2Schema.optional(),
  yawDeg: z.number().finite().optional(),
  thicknessMm: z.number().finite().positive().optional(),
  centerMm: Pt2Schema.optional(),
  bearingMm: Box2Schema.optional(),
  divisionMm: z.tuple([z.number().int().min(0).max(2), z.number().finite().min(-20000).max(20000)]).optional(),
  returns: z.array(z.object({
    upper: z.boolean(),
    axis: z.number().int().min(0).max(2),
    offset: z.number().finite().min(-20000).max(20000),
    confidence: z.number().min(0).max(1),
  })).max(2).optional(),
  radiusMm: z.number().finite().positive().optional(),
  sharedAsset: z.boolean().optional(),
  bisectMinZ: z.number().finite().optional(),
  bisectMaxZ: z.number().finite().optional(),
  floorSeated: z.boolean().default(true),
  boxMm: Box2Schema.optional(),
  bboxMm: BBox3Schema.optional(),
  zBottomMm: z.number().finite(),
  zTopMm: z.number().finite(),
  voxelSizeMm: z.number().int().min(8).max(80).optional(),
  decimateRatio: z.number().finite().min(0.05).max(1.0).optional(),
  planarity: z.number().finite().min(0).max(1).optional(),
  fillRatio: z.number().finite().min(0).max(1).optional(),
  faceCount: z.number().int().nonnegative().optional(),
}).refine((p) => {
  if (p.kind === 'sculpted_mesh') return !!p.assetName;
  if (p.kind === 'planar_box') return !!p.boxMm;
  if (p.kind === 'cylinder') return !!p.centerMm && !!p.radiusMm;
  return !!p.profileMm && (p.profilePlane === 'xy' ||
    (p.profilePlane === 'vertical' && !!p.originMm && !!p.thicknessMm));
}, 'Incomplete hybrid component');

export const HybridStrippedObjectSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(32),
  removedFaces: z.number().int().nonnegative(),
  bboxMm: BBox3Schema,
});

export const HybridScultaCadSchema = z.object({
  overallMm: z.object({
    W: z.number().finite().min(800).max(20000),
    D: z.number().finite().min(800).max(20000),
    H: z.number().finite().min(1200).max(8000),
  }),
  slab: z.object({
    polygonMm: z.array(Pt2Schema).min(3).max(48),
    heightMm: z.number().finite().min(40).max(600).default(90),
  }),
  parts: z.array(HybridScultaPartSchema).min(1).max(64),
  assets: z.record(z.string(), z.string()).default({}),
  furniture: z.array(BoothLibraryFurnitureSchema).max(16).default([]),
  strippedObjects: z.array(HybridStrippedObjectSchema).max(24).default([]),
  stats: z
    .object({
      inputFaces: z.number().int().nonnegative().optional(),
      archFacesRemaining: z.number().int().nonnegative().optional(),
      strippedCount: z.number().int().nonnegative().optional(),
      furnitureSwapCount: z.number().int().nonnegative().optional(),
      planarPartCount: z.number().int().nonnegative().optional(),
      sculptedPartCount: z.number().int().nonnegative().optional(),
      detectedBoxes: z.number().int().nonnegative().optional(),
      photoMasks: z.number().int().nonnegative().optional(),
      blockedPlacements: z.number().int().nonnegative().optional(),
      photoLabels: z.array(z.string().min(1).max(32)).max(48).optional(),
    })
    .optional(),
});

export type HybridScultaPart = z.infer<typeof HybridScultaPartSchema>;
export type HybridScultaCad = z.infer<typeof HybridScultaCadSchema>;

const roundMm = (v: number) => Math.round(v);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fmtRgb = (c: readonly [number, number, number]) =>
  `[${c.map((v) => clamp(v, 0.03, 0.98).toFixed(3)).join(', ')}]`;
const clayMat = (rgb: readonly [number, number, number]) => `mat("plaster", color=${fmtRgb(rgb)})`;
const fmtPoly = fmtPolyRound;
const sanitizeId = sanitizeScultaId;

function roleColor(role: HybridScultaPart['role']): readonly [number, number, number] {
  switch (role) {
    case 'overhead_canopy':
      return CLAY_PALETTE.CANOPY;
    case 'wall_panel':
      return CLAY_PALETTE.WALL;
    case 'column':
      return CLAY_PALETTE.COLUMN;
    case 'counter':
    case 'kiosk':
      return CLAY_PALETTE.COUNTER;
    case 'planter_plinth':
      return CLAY_PALETTE.PLANTER;
    default:
      return CLAY_PALETTE.WALL;
  }
}

function partVolumeEstimate(p: HybridScultaPart): number {
  const h = Math.max(100, p.zTopMm - p.zBottomMm);
  if (p.kind === 'planar_box' && p.boxMm) {
    const [x0, y0, x1, y1] = p.boxMm;
    return Math.max(1, Math.abs(x1 - x0) * Math.abs(y1 - y0) * h);
  }
  if (p.bboxMm) {
    const [x0, y0, z0, x1, y1, z1] = p.bboxMm;
    return Math.max(1, Math.abs(x1 - x0) * Math.abs(y1 - y0) * Math.max(100, Math.abs(z1 - z0)));
  }
  if (p.kind === 'cylinder' && p.radiusMm) {
    return Math.max(1, Math.PI * p.radiusMm * p.radiusMm * h);
  }
  if (p.kind === 'profile' && p.profileMm?.length) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of p.profileMm) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const span = Math.max(1, (maxX - minX) * (maxY - minY));
    return p.profilePlane === 'vertical'
      ? Math.max(1, span * Math.max(20, p.thicknessMm ?? 120))
      : Math.max(1, span * h);
  }
  return Math.max(1, p.faceCount ?? 1);
}

/**
 * Signed winding matters for actual apertures. Round only after fitting and
 * reject a collapsed hole instead of silently turning the part into a solid.
 */
function fittedLoop(points: [number, number][], hole = false): string {
  const loop = cleanPolygonCCW(points.map(([x, y]) => [roundMm(x), roundMm(y)]));
  if (loop.length < 3) throw new Error('Invalid fitted profile or opening.');
  return fmtPoly(hole ? loop.reverse() : loop);
}

function fittedSolid(p: HybridScultaPart, floorH: number): string {
  const bottom = p.floorSeated ? floorH : roundMm(p.zBottomMm);
  const top = roundMm(p.zTopMm);
  if (top <= bottom) throw new Error('Invalid height for ' + p.id);
  if (p.kind === 'cylinder') {
    const [x, y] = p.centerMm!;
    return `cyl(${roundMm(p.radiusMm!)}, ${top - bottom}) | move(${roundMm(x)}, ${roundMm(y)}, 0) | align(z, min, ${bottom})`;
  }
  const holes = p.holesMm?.length ? `, holes=[${p.holesMm.map(h => fittedLoop(h, true)).join(', ')}]` : '';
  const outer = fittedLoop(p.profileMm!);
  if (p.profilePlane === 'vertical') {
    // The worker supplies local U and absolute elevation. Sculta rotates about the origin.
    const [x, y] = p.originMm!;
    const half = roundMm(p.thicknessMm!) / 2;
    // Rounding rotated reveals separately can open a millimetre-wide seam.
    const origin = (v: number) => p.group === 'booth/arches' ? Number(v.toFixed(5)) : roundMm(v);
    return `extrude2d(${outer}, ${-half}, ${half}${holes}) | rot(90, 0, ${p.yawDeg ?? 0}) | move(${origin(x)}, ${origin(y)}, 0)`;
  }
  return `extrude2d(${outer}, ${bottom}, ${top}${holes})`;
}

export function buildHybridScultaScript(
  cad: HybridScultaCad,
  opts?: {
    cutPairs?: Array<[string, string]>;
    voxelOverrides?: Record<string, number>;
    skipPartIds?: Set<string>;
  },
): string {
  const W = roundMm(cad.overallMm.W);
  const D = roundMm(cad.overallMm.D);
  const H = roundMm(cad.overallMm.H);
  const floorH = Math.max(40, roundMm(cad.slab.heightMm));
  const slabCutZ = floorH;
  // The top includes the structural deck. Keep both layers inside the
  // measured plinth and avoid a wafer-thin finish on long platforms.
  // A thin measured platform cannot accommodate a separate skirt and deck.
  // Keep floor_top as the seating datum even when it is the entire slab.
  const minLayer = Math.max(12, Math.ceil(Math.hypot(W,D)/190));
  const deckH = floorH >= 2 * minLayer ? minLayer : floorH;
  const skirtH = floorH - deckH;

  const lines: string[] = [
    `W = ${W}`,
    `D = ${D}`,
    `H = ${H}`,
    `FLOOR_H = ${floorH}`,
    '',
    '# Stage 1: Crisp parametric floor plinth (unrotated booth frame)',
  ];

  const hw = roundMm(W / 2);
  const hd = roundMm(D / 2);
  const fallbackRect: [number, number][] = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ];
  const cleanedPoly = cleanPolygonCCW(
    cad.slab.polygonMm.map(([x, y]) => [roundMm(x), roundMm(y)] as [number, number]),
  );
  const slabPoly = cleanedPoly.length >= 3 ? cleanedPoly : fallbackRect;
  const polyLit = fmtPoly(slabPoly);

  if (skirtH > 0) {
    lines.push(`floor_plinth = extrude2d(${polyLit}, 0, ${skirtH}) | ${clayMat(CLAY_PALETTE.SLAB_SKIRT)} | group("booth/slab")`);
  }
  lines.push(
    `floor_top = extrude2d(${polyLit}, ${skirtH}, ${floorH}) | ${clayMat(CLAY_PALETTE.SLAB_TOP)} | group("booth/slab")`,
    '',
    '# Stage 2: Clutter-free hybrid architectural solids',
  );

  // Build map of target -> list of blockers to subtract via `cut(...)`
  const cutMap = new Map<string, string[]>();
  for (const [target, blocker] of opts?.cutPairs ?? []) {
    const t = sanitizeId(target);
    const b = sanitizeId(blocker);
    if (t === b || opts?.skipPartIds?.has(t) || opts?.skipPartIds?.has(b)) continue;
    const arr = cutMap.get(t) ?? [];
    if (!arr.includes(b)) arr.push(b);
    cutMap.set(t, arr);
  }

  const skipSet = opts?.skipPartIds ?? new Set<string>();
  const activeParts = cad.parts.filter((p) => !skipSet.has(sanitizeId(p.id)));

  // Emit blockers first (larger structural parts first so cut() references are always defined)
  const ordered = [...activeParts].sort((a, b) =>
    partVolumeEstimate(b) - partVolumeEstimate(a) || a.id.localeCompare(b.id));

  // Detect sculpted assets shared across multiple derived parts (e.g. overhead_canopy + pavilion_walls)
  // so Sculta runs `remesh() | smooth() | decimate()` ONCE per shared GLB asset!
  const assetCounts = new Map<string, number>();
  for (const p of ordered) {
    if (p.kind === 'sculpted_mesh' && p.assetName) {
      assetCounts.set(p.assetName, (assetCounts.get(p.assetName) ?? 0) + 1);
    }
  }
  const sharedVarByAsset = new Map<string, string>();
  const emittedShared = new Set<string>();
  for (const [assetName, count] of assetCounts.entries()) {
    if (count > 1) {
      const stem = sanitizeId(assetName.replace(/\.glb$/i, ''));
      sharedVarByAsset.set(assetName, `_src_${stem}`);
    }
  }

  for (const part of ordered) {
    const id = sanitizeId(part.id);
    const mat = clayMat(roleColor(part.role));
    const blockers = cutMap.get(id) ?? [];

    if (part.kind === 'profile' || part.kind === 'cylinder') {
      const steps = [fittedSolid(part, floorH), ...blockers.map(b => `cut(${b})`), mat, `group("${part.group}")`];
      lines.push(`${id} = ${steps.join(' | ')}`);
      continue;
    }

    if (part.kind === 'planar_box' && part.boxMm) {
      const [x0, y0, x1, y1] = part.boxMm;
      const bw = Math.max(1, roundMm(x1) - roundMm(x0));
      const bd = Math.max(1, roundMm(y1) - roundMm(y0));
      const zBot = part.floorSeated ? floorH : roundMm(part.zBottomMm);
      const zTop = Math.max(zBot + 1, roundMm(part.zTopMm));
      const poly: [number, number][] = [
        [roundMm(x0), roundMm(y0)],
        [roundMm(x0 + bw), roundMm(y0)],
        [roundMm(x0 + bw), roundMm(y0 + bd)],
        [roundMm(x0), roundMm(y0 + bd)],
      ];
      const segs = [
        `extrude2d(${fmtPoly(poly)}, ${zBot}, ${zTop})`,
        ...blockers.map((b) => `cut(${b})`),
        mat,
        `group("${part.group}")`,
      ];
      lines.push(`${id} = ${segs.join(' | ')}`);
      continue;
    }

    if (part.kind === 'sculpted_mesh' && part.assetName) {
      const override = ordered.filter(p => p.assetName === part.assetName)
        .map(p => opts?.voxelOverrides?.[sanitizeId(p.id)]).filter((v): v is number => v !== undefined);
      const vs = clamp(override.length ? Math.min(...override) : part.voxelSizeMm ?? 42, 4, 80);
      const preserve = part.preserveMesh && !override.length;
      const dr = clamp(part.decimateRatio ?? 0.42, 0.05, 1.0).toFixed(2);
      const sharedVar = sharedVarByAsset.get(part.assetName);
      const minZ =
        part.bisectMinZ !== undefined
          ? roundMm(part.bisectMinZ)
          : part.floorSeated
            ? slabCutZ
            : undefined;
      const maxZ = part.bisectMaxZ !== undefined ? roundMm(part.bisectMaxZ) : undefined;

      if (sharedVar) {
        if (!emittedShared.has(part.assetName)) {
          emittedShared.add(part.assetName);
          const process = preserve ? '' : ` | remesh(voxel_size=${roundMm(vs)}) | smooth(angle=42) | decimate(ratio=${dr})`;
          lines.push(`${sharedVar} = load("${part.assetName}")${process}`);
        }
        const segs: string[] = [sharedVar];
        if (minZ !== undefined) segs.push(`bisect(normal=(0, 0, -1), offset=-${minZ})`);
        if (maxZ !== undefined) segs.push(`bisect(normal=(0, 0, 1), offset=${maxZ})`);
        if (preserve && (part.faceCount ?? 0) > 1000) segs.push('smooth(angle=36, weighted=true)');
        segs.push(mat, `group("${part.group}")`);
        lines.push(`${id} = ${segs.join(' | ')}`);
      } else {
        // NEVER emit CSG cut() on sculpted_mesh parts — bisect() only!
        const segs = [`load("${part.assetName}")`];
        if (!preserve) segs.push(`remesh(voxel_size=${roundMm(vs)})`);
        if (minZ !== undefined) segs.push(`bisect(normal=(0, 0, -1), offset=-${minZ})`);
        if (maxZ !== undefined) segs.push(`bisect(normal=(0, 0, 1), offset=${maxZ})`);
        if (!preserve) segs.push('smooth(angle=42)', `decimate(ratio=${dr})`);
        else if ((part.faceCount ?? 0) > 1000) segs.push('smooth(angle=36, weighted=true)');
        segs.push(mat, `group("${part.group}")`);
        lines.push(`${id} = ${segs.join(' | ')}`);
      }
    }
  }

  return lines.join('\n') + '\n';
}

export interface HybridScultaPipelineResult {
  compiled: ScultaCompiledAssemblyResult;
  script: string;
  params: Record<string, number>;
  sceneSpec: BoothReconstructionSpec;
  furniture: BoothLibraryFurnitureItem[];
  stageLog: StagedClayLogEntry[];
  notes: string[];
  totalParts: number;
  clashCount: number;
  verified: boolean;
  repairsApplied: number;
  fit?: HybridFit | null;
  omittedPartIds: string[];
}

const SLAB_NAMES = new Set(['floor_plinth', 'floor_top']);

function isFittedCadKind(kind: HybridScultaPart['kind']): boolean {
  return kind === 'planar_box' || kind === 'profile' || kind === 'cylinder';
}

export type HybridScultaCompileResult =
  | (ScultaCompiledAssemblyResult & { workerError?: string })
  | { ok: false; glbBase64?: ''; warnings?: string[]; workerError?: string };

/**
 * Compiles the hybrid multi-part booth assembly with up to `maxPasses` auto-repair passes:
 *   - If compile fails mentioning a sculpted part: switch `preserveMesh` to watertight remesh
 *     or refine `voxelSizeMm` (down to 8 mm), then skip non-primary fragments as a last resort.
 *   - If non-slab parts overlap (`clashCount > 0`), subtract the earlier/larger part from the
 *     later fitted CAD part via `cut()` (and skip secondary colliding sculpted fragments).
 *   - Scores the final compiled GLB against the photo via `evaluateFit` when provided.
 */
export async function runHybridScultaBoothPipeline(
  cad: HybridScultaCad,
  compileWithAssets: (
    script: string,
    assets: Record<string, string>,
  ) => Promise<HybridScultaCompileResult | null>,
  opts?: {
    maxPasses?: number;
    lockedMm?: HybridScultaCad['overallMm'];
    cameraYawDeg?: number;
    onLockFailure?: (reason: string) => void;
    onProgress?: (message: string, progressPct?: number) => void;
    evaluateFit?: (glbBase64: string) => Promise<HybridFit | null>;
  },
): Promise<HybridScultaPipelineResult | null> {
  const maxPasses = Math.max(1, opts?.maxPasses ?? 3);
  if (opts?.lockedMm) cad = { ...cad, overallMm: opts.lockedMm };
  const partsById = new Map(cad.parts.map((p) => [sanitizeId(p.id), p]));
  const sortedAll = [...cad.parts].sort(
    (a, b) => partVolumeEstimate(b) - partVolumeEstimate(a) || a.id.localeCompare(b.id),
  );
  const rankById = new Map(sortedAll.map((p, idx) => [sanitizeId(p.id), idx]));
  const primaryId = sanitizeId(sortedAll[0]!.id);
  const cutPairs: Array<[string, string]> = [];
  const failedCuts = new Set<string>();
  const voxelOverrides: Record<string, number> = {};
  const skipPartIds = new Set<string>();
  const refinedOnce = new Set<string>();
  let repairsApplied = 0;

  opts?.onProgress?.('Building crisp parametric floor plinth…', 70);

  let lastCompiled: ScultaCompiledAssemblyResult | null = null;
  let lastScript = '';
  let acceptedSkips = new Set<string>();
  let acceptedRepairs = 0;

  const tryRefineSculptedPart = (sid: string, part: HybridScultaPart, emptySurface = false): boolean => {
    if (part.kind !== 'sculpted_mesh' || skipPartIds.has(sid)) return false;
    if (part.preserveMesh && voxelOverrides[sid] === undefined) {
      voxelOverrides[sid] = clamp(part.voxelSizeMm ?? 24, 8, 48);
      refinedOnce.add(sid);
      return true;
    }
    if (!refinedOnce.has(sid)) {
      const cur = voxelOverrides[sid] ?? part.voxelSizeMm ?? 42;
      const bbox = part.bboxMm;
      const maxSpan = bbox
        ? Math.max(
            Math.abs(bbox[3] - bbox[0]),
            Math.abs(bbox[4] - bbox[1]),
            Math.abs(bbox[5] - bbox[2]),
          )
        : 3000;
      const minVoxel = emptySurface && maxSpan <= 2200 ? 4 : 8;
      if (cur > minVoxel) {
        voxelOverrides[sid] = emptySurface
          ? Math.max(minVoxel, Math.floor(cur / 2))
          : Math.max(minVoxel, cur - 8);
        refinedOnce.add(sid);
        return true;
      }
    }
    return false;
  };

  for (let pass = 0; pass <= maxPasses; pass++) {
    const script = buildHybridScultaScript(cad, { cutPairs, voxelOverrides, skipPartIds });
    const activeCount = cad.parts.filter((p) => !skipPartIds.has(sanitizeId(p.id))).length;
    opts?.onProgress?.(
      pass === 0
        ? `Compiling ${activeCount} hybrid Sculta solid(s)…`
        : `Auto-repairing hybrid assembly (pass ${pass}/${maxPasses})…`,
      pass === 0 ? 80 : 88,
    );

    const res = await compileWithAssets(script, cad.assets);
    if (!res) break;

    if (!res.ok || !res.glbBase64) {
      if (pass >= maxPasses) break;
      const errText = String(res.workerError || res.warnings?.join(' ') || '');
      const isEmptySurface = /empty surface|voxel_size may be too large/i.test(errText);
      let adjusted = false;
      // A Boolean may consume a fragment entirely. The worker also prints
      // the names of every successful solid. Never remesh those by mistake.
      const consumed = new Set<string>();
      for (const match of errText.matchAll(/part\s+'([^']+)'\s+is empty:\s*no geometry is left/gi)) {
        const id = sanitizeId(match[1]!);
        if (id !== primaryId && cutPairs.some(([target]) => target === id)) consumed.add(id);
      }
      if (consumed.size && consumed.size < activeCount) {
        for (const id of consumed) skipPartIds.add(id);
        repairsApplied += consumed.size;
        continue;
      }
      // Parse explicit `part '<id>' invalid solid (WT=false...)` and `line N:` diagnostics
      const invalidIds = new Set<string>();
      for (const m of errText.matchAll(/part\s+'([^']+)'\s+invalid\s+solid/gi)) {
        invalidIds.add(sanitizeId(m[1]!));
      }
      const scriptLines = script.split('\n');
      for (const m of errText.matchAll(/\bline\s+(\d+):/gi)) {
        const lineIdx = Number(m[1]) - 1;
        const lineText = scriptLines[lineIdx];
        if (!lineText) continue;
        const assignMatch = lineText.match(/^\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*=/);
        if (assignMatch) {
          const lhs = sanitizeId(assignMatch[1]!);
          if (partsById.has(lhs)) {
            invalidIds.add(lhs);
          } else {
            const loadMatch = lineText.match(/load\("([^"]+)"\)/);
            if (loadMatch) {
              const assetName = loadMatch[1]!;
              for (const p of cad.parts) {
                if (p.assetName === assetName) invalidIds.add(sanitizeId(p.id));
              }
            }
          }
        }
      }

      for (const invId of invalidIds) {
        const part = partsById.get(invId);
        if (!part || skipPartIds.has(invId)) continue;
        if (tryRefineSculptedPart(invId, part, isEmptySurface)) {
          adjusted = true;
          repairsApplied++;
          continue;
        }
        // If a fitted CAD part failed after adding a CSG cut(), remove its cuts before skipping it
        const hadCut = cutPairs.some(([t]) => sanitizeId(t) === invId);
        if (hadCut) {
          for (let i = cutPairs.length - 1; i >= 0; i--) {
            if (sanitizeId(cutPairs[i]![0]) === invId) {
              failedCuts.add(cutPairs[i]!.join('/'));
              cutPairs.splice(i, 1);
            }
          }
          adjusted = true;
          repairsApplied++;
          continue;
        }
        if (invId !== primaryId && activeCount > 1) {
          skipPartIds.add(invId);
          adjusted = true;
          repairsApplied++;
        }
      }

      if (!adjusted) {
        for (const p of cad.parts) {
          if (p.kind !== 'sculpted_mesh') continue;
          const sid = sanitizeId(p.id);
          if (skipPartIds.has(sid)) continue;
          if (errText.includes(sid) || errText.includes(p.assetName ?? '__none__')) {
            if (tryRefineSculptedPart(sid, p, isEmptySurface)) {
              adjusted = true;
              repairsApplied++;
            } else if (sid !== primaryId && activeCount > 1) {
              skipPartIds.add(sid);
              adjusted = true;
              repairsApplied++;
            }
          }
        }
      }

      if (!adjusted) {
        for (const p of cad.parts) {
          if (p.kind !== 'sculpted_mesh') continue;
          const sid = sanitizeId(p.id);
          if (skipPartIds.has(sid)) continue;
          if (p.preserveMesh && voxelOverrides[sid] === undefined) {
            voxelOverrides[sid] = clamp(p.voxelSizeMm ?? 24, 8, 48);
            adjusted = true;
            continue;
          }
          const cur = voxelOverrides[sid] ?? p.voxelSizeMm ?? 42;
          if (cur > 16) {
            voxelOverrides[sid] = Math.max(12, cur - 8);
            adjusted = true;
          }
        }
        if (adjusted) repairsApplied++;
      }
      if (!adjusted) break;
      continue;
    }
    lastCompiled = res;
    lastScript = script;
    acceptedSkips = new Set(skipPartIds);
    acceptedRepairs = repairsApplied;

    const contacts = res.manifest?.contacts ?? [];
    const clashPairs = contacts.filter((c) => {
      if (c.kind !== 'Intersecting') return false;
      if ((c as { allowedJoint?: boolean }).allowedJoint) return false;
      if (SLAB_NAMES.has(c.a) || SLAB_NAMES.has(c.b)) return false;
      if (skipPartIds.has(c.a) || skipPartIds.has(c.b)) return false;
      return partsById.has(c.a) && partsById.has(c.b);
    });

    if (clashPairs.length === 0 || pass >= maxPasses) {
      break;
    }

    let repaired = false;
    for (const c of clashPairs) {
      const pa = partsById.get(c.a)!;
      const pb = partsById.get(c.b)!;
      // Pick the part emitted LATER in `buildHybridScultaScript` as target so `cut(blocker)` is always defined
      const ra = rankById.get(c.a) ?? 0;
      const rb = rankById.get(c.b) ?? 0;
      const targetId = ra >= rb ? c.a : c.b;
      const blockerId = ra >= rb ? c.b : c.a;
      const targetPart = ra >= rb ? pa : pb;

      if (isFittedCadKind(targetPart.kind)) {
        const exists = cutPairs.some(
          ([t, b]) => (t === targetId && b === blockerId) || (t === blockerId && b === targetId),
        );
        if ((exists || failedCuts.has([targetId, blockerId].join('/'))) &&
            targetPart.kind === 'planar_box' && targetPart.boxMm && targetId !== primaryId) {
          const [x, y, u, v] = targetPart.boxMm;
          // A knife-thin scan remnant can still overlap after a boolean cut.
          // Keep the host intact and report the rejected sliver for review.
          if (Math.min(u - x, v - y) < 25 && activeCount > 1) {
            skipPartIds.add(targetId);
            repaired = true;
            repairsApplied++;
          }
        } else if (!exists && !failedCuts.has([targetId, blockerId].join('/'))) {
          cutPairs.push([targetId, blockerId]);
          repaired = true;
          repairsApplied++;
        }
      } else if (targetId !== primaryId && activeCount > 1) {
        // NEVER use CSG cut() between sculpted_mesh parts — skip colliding secondary fragment instead
        skipPartIds.add(targetId);
        repaired = true;
        repairsApplied++;
      }
    }
    if (!repaired) break;
  }

  if (!lastCompiled || !lastCompiled.ok || !lastCompiled.glbBase64) return null;
  const repairFailed = repairsApplied !== acceptedRepairs;
  repairsApplied = acceptedRepairs;
  let furniture = cad.furniture;
  const locked = opts?.lockedMm;
  if (locked) {
    const fail = (reason: string) => {
      opts?.onLockFailure?.(reason);
      return null;
    };
    const correction = fitHybridEnvelope(lastScript, lastCompiled.manifest, locked, cad.slab.heightMm, furniture);
    if (!correction.ok) return fail(correction.error);
    if (correction.changed) {
      opts?.onProgress?.('Checking finished dimensions…', 90);
      const rebuilt = await compileWithAssets(correction.script, cad.assets);
      if (!rebuilt?.ok || !rebuilt.glbBase64) return fail('The resized assembly could not be compiled.');
      const check = fitHybridEnvelope(correction.script, rebuilt.manifest, locked, cad.slab.heightMm);
      if (!check.ok) return fail(check.error);
      if (check.changed) return fail('The finished solids exceed the 0.05 mm size tolerance.');
      lastCompiled = rebuilt;
      lastScript = correction.script;
      furniture = correction.furniture;
      repairsApplied++;
    }
  }

  const clashes = (build: ScultaCompiledAssemblyResult) => (build.manifest.contacts ?? []).filter(
    c => c.kind === 'Intersecting' && !(c as { allowedJoint?: boolean }).allowedJoint &&
      !SLAB_NAMES.has(c.a) && !SLAB_NAMES.has(c.b),
  ).length;
  let fit: HybridFit | null = null;
  let refined = false;
  if (opts?.evaluateFit) {
    opts.onProgress?.('Scoring compiled 3D fit against photo…', 91);
    try {
      fit = await opts.evaluateFit(lastCompiled.glbBase64!);
    } catch {
      fit = null;
    }
  }

  // Try one finer sampling of the main organic shell. Keep the original
  // geometry if an edge, opening or collision check gets worse.
  const primary = partsById.get(primaryId)!;
  const voxel = voxelOverrides[primaryId] ?? primary.voxelSizeMm ?? 42;
  if (fit && opts?.evaluateFit && fit.score < 0.85 && !locked && !clashes(lastCompiled) &&
      primary.kind === 'sculpted_mesh' && !primary.preserveMesh && voxel >= 20 &&
      !repairFailed) {
    const trialScript = buildHybridScultaScript(cad, {
      cutPairs, skipPartIds: acceptedSkips,
      voxelOverrides: { ...voxelOverrides, [primaryId]: Math.round(voxel * 0.8) },
    });
    const trial = await compileWithAssets(trialScript, cad.assets).catch(() => null);
    if (trial?.ok && trial.glbBase64 && trial.glbBase64 !== lastCompiled.glbBase64 &&
        (!lastCompiled.manifest.verified || trial.manifest.verified) &&
        !clashes(trial) && trial.manifest.parts.length === lastCompiled.manifest.parts.length) {
      const score = await opts.evaluateFit(trial.glbBase64).catch(() => null);
      if (score && score.score > fit.score + 0.0005 && score.silhouetteIoU >= fit.silhouetteIoU &&
          score.blockedOpeningFraction <= fit.blockedOpeningFraction && score.edgeErrorPx <= fit.edgeErrorPx) {
        lastCompiled = trial;
        lastScript = trialScript;
        fit = score;
        refined = true;
      }
    }
  }
  // A proposed bearing is only needed when the compiled contact graph has
  // no path to ground. Trim each end against its actual mating surface.
  let bearingCount = 0;
  if (!locked && !clashes(lastCompiled) && !repairFailed) {
    const floating = lastCompiled.manifest.unsupportedParts ?? [];
    const proposals: string[] = [];
    for (const id of floating) {
      const part = partsById.get(id);
      if (!part?.bearingMm || acceptedSkips.has(id) || partsById.has('bearing_' + id)) continue;
      const [x, y, top, bottom] = part.bearingMm;
      if (bottom < cad.slab.heightMm - 0.01 || top <= bottom || top > cad.overallMm.H ||
          proposals.length + cad.parts.length >= 64 || Math.max(Math.abs(x), Math.abs(y)) > 20000) continue;
      const path = [[-37,-37],[37,-37],[37,37],[-37,37]].map(([u,v]) => `(${roundMm(x)+u}, ${roundMm(y)+v})`).join(', ');
      proposals.push(`bearing_${id} = extrude2d([${path}], ${bottom.toFixed(10)}, ${top.toFixed(10)}) | mat("plaster", color=[0.740, 0.730, 0.710]) | group("booth/inferred_supports")`);
    }
    if (proposals.length) {
      const script = lastScript + '\n# Inferred supports. Confirm load paths before fabrication.\n' + proposals.join('\n') + '\n';
      const result = await compileWithAssets(script, cad.assets).catch(() => null);
      if (result?.ok && result.glbBase64 && !clashes(result) &&
          (result.manifest.unsupportedParts ?? []).every(id => floating.includes(id)) &&
          (result.manifest.unsupportedParts ?? []).length < floating.length &&
          result.manifest.parts.length >= lastCompiled.manifest.parts.length) {
        lastCompiled = result;
        lastScript = script;
        bearingCount = proposals.length;
        repairsApplied += bearingCount;
        fit = opts?.evaluateFit ? await opts.evaluateFit(result.glbBase64).catch(() => null) : null;
      }
    }
  }
  // Preserve the accepted assembly until complementary cuts have been
  // verified. A narrow section alone cannot prove a valid physical joint.
  let divisions = 0;
  if (!locked && !clashes(lastCompiled) && !repairFailed) {
    const joints: Array<{ id: string; axis: number; offset: number; confidence: number }> = [];
    const returns: typeof joints = [];
    for (const [id, part] of partsById) {
      if (part.kind !== 'sculpted_mesh' || !part.preserveMesh || acceptedSkips.has(id)) continue;
      if (part.divisionMm) {
        const [axis, offset] = part.divisionMm;
        joints.push({ id, axis, offset, confidence: 1 });
      }
      for (const cut of part.returns ?? []) {
        if (cut.upper && !part.divisionMm) continue;
        returns.push({ ...cut, id: cut.upper ? id + '_section' : id });
      }
    }
    // Keep a successful first separation if a subsequent cut through a
    // return, attached counter or header produces an invalid surface.
    const split = async (batch: typeof joints, primary: boolean) => {
      if (!lastCompiled) return false;
      let trialCode = lastScript;
      let count = 0;
      for (const { id, axis, offset } of batch) {
        const other = id + (primary ? '_section' : '_return');
        if (partsById.has(other) || other.length > 64 || trialCode.includes('\n' + other + ' = ') ||
            cad.parts.length + bearingCount + count + divisions >= 64) continue;
        const line = trialCode.split('\n').find(s => s.startsWith(id + ' = '));
        if (!line || line.includes('remesh(')) continue;
        const at = line.search(/ \| (?:smooth|mat|group)\(/);
        if (at < 0) continue;
        const source = line.slice(id.length + 3, at);
        const section = (name: string, sign: number) => {
          const normal = [0, 0, 0];
          normal[axis] = sign;
          return `${name} = ${source} | bisect(normal=(${normal.join(', ')}), offset=${roundMm(sign * offset)})${line.slice(at)}`;
        };
        trialCode = trialCode.replace(line, section(id, 1) + '\n' + section(other, -1))
          .split(`cut(${id})`).join(`cut(${id}) | cut(${other})`);
        count++;
      }
      if (count) {
        const trial = await compileWithAssets(trialCode, cad.assets).catch(() => null);
        if (trial?.ok && trial.glbBase64 && !clashes(trial) &&
            trial.manifest.parts.length === lastCompiled.manifest.parts.length + count &&
            !(trial.manifest.unsupportedParts ?? []).length &&
            !(trial.manifest.warnings ?? []).some(w => /disconnected shells|self-intersect/i.test(w)) &&
            (!lastCompiled.manifest.verified || trial.manifest.verified)) {
          const score = opts?.evaluateFit ? await opts.evaluateFit(trial.glbBase64).catch(() => null) : null;
          if (!fit || (score && score.silhouetteIoU >= fit.silhouetteIoU - 0.0001 &&
              score.edgeErrorPx <= fit.edgeErrorPx + 0.05 &&
              score.blockedOpeningFraction <= fit.blockedOpeningFraction + 0.0001)) {
            lastScript = trialCode;
            lastCompiled = trial;
            fit = score;
            divisions += count;
            return true;
          }
        }
      }
      return false;
    };
    // A failed cut through one part should not veto unrelated joints.
    // Bound retries and keep the same structural and photo checks on each.
    for (const batch of [joints, returns.sort((a, b) => b.confidence - a.confidence)]) {
      const primary = batch === joints;
      const eligible = primary ? batch : batch.filter(({ id }) =>
        !partsById.get(id)?.divisionMm || lastScript.includes('\n' + id + '_section = '));
      if (!eligible.length || await split(eligible, primary)) continue;
      if (eligible.length > 1) {
        for (const joint of eligible.slice(0, 3)) await split([joint], primary);
      }
    }
  }
  opts?.onProgress?.(`Installing ${cad.furniture.length} Pascal element swap(s)…`, 94);
  const nonSlabClashes = clashes(lastCompiled);
  const deckLayers = /^floor_plinth\s*=/m.test(lastScript) ? 2 : 1;
  const totalParts =
    lastCompiled.manifest?.instances?.length ||
    lastCompiled.manifest?.parts?.reduce((sum, p) => sum + (p.qty ?? 1), 0) ||
    cad.parts.length - acceptedSkips.size + deckLayers + bearingCount + divisions;
  const verified = Boolean(lastCompiled.manifest.verified) && nonSlabClashes === 0 && !acceptedSkips.size;

  const keptParts = cad.parts.filter((p) => !acceptedSkips.has(sanitizeId(p.id)));
  const fittedCadCount = bearingCount + keptParts.filter((p) => isFittedCadKind(p.kind)).length;
  const sculptedCount = divisions + keptParts.filter((p) => p.kind === 'sculpted_mesh').length;
  const strippedCount = cad.strippedObjects.length;
  const maskCount = cad.stats?.photoMasks;
  const blocked = cad.stats?.blockedPlacements ?? 0;
  const placementWarning = blocked > 0
    ? `Skipped ${blocked} inferred item placement${blocked === 1 ? '' : 's'} without enough clearance.`
    : '';
  const labels = [...new Set(cad.stats?.photoLabels ?? [])];
  const evidence = maskCount === undefined ? '' : maskCount === 0
    ? 'No photo masks passed validation. Geometry estimates remain in use.'
    : `${maskCount} photo masks passed validation${labels.length ? ' (' + labels.join(', ') + ')' : ''}.`;

  const stageLog: StagedClayLogEntry[] = [
    {
      stage: 'slab',
      label: '1:1 3D Geometry',
      partCount: 1,
      clashCount: 0,
      verified: true,
      note: `${Math.round((cad.stats?.inputFaces ?? 0) / 1000)}k tris captured`,
    },
    {
      stage: 'walls',
      label: 'Photo analysis',
      partCount: strippedCount,
      clashCount: 0,
      verified: maskCount !== 0,
      note: [evidence, strippedCount > 0
        ? `Removed scan surfaces for ${cad.strippedObjects.map(o => o.label).join(', ')}.`
        : 'No scan surfaces removed.'].filter(Boolean).join(' '),
    },
    {
      stage: 'openings',
      label: 'Floor Plinth',
      partCount: deckLayers,
      clashCount: 0,
      verified: true,
      note: `${roundMm(cad.overallMm.W)}×${roundMm(cad.overallMm.D)}×${roundMm(cad.slab.heightMm)} mm`,
    },
    {
      stage: 'overhead',
      label: 'Hybrid Sculta Solids',
      partCount: keptParts.length + bearingCount + divisions,
      clashCount: nonSlabClashes,
      verified,
      note: `${sculptedCount} sculpted + ${fittedCadCount} fitted CAD (WT)`,
    },
    {
      stage: 'items',
      label: 'Pascal Element Swaps',
      partCount: cad.furniture.length,
      clashCount: 0,
      verified: !blocked,
      note: [`${cad.furniture.length} catalog items placed.`, placementWarning].filter(Boolean).join(' '),
    },
  ];

  const notes: string[] = [
    ...(divisions ? [`Separated ${divisions} narrow connection(s) into independently editable solids.`] : []),
    ...(bearingCount ? [`Review ${bearingCount} inferred support(s) before fabrication.`] : []),
    ...(acceptedSkips.size ? [`Review omitted parts — ${[...acceptedSkips].join(', ')}.`] : []),
    ...(!lastCompiled.manifest.verified
      ? [`Assembly needs review. ${lastCompiled.manifest.warnings?.[0] ?? 'Check the component supports and joints.'}`]
      : []),
    ...(refined ? ['Finer shell sampling improved the measured photo fit.'] : []),
    ...(locked ? ['Finished structural dimensions checked within 0.05 mm.'] : []),
    ...(!fit && opts?.evaluateFit ? ['Photo comparison unavailable.'] : []),
    ...(evidence ? [evidence] : []),
    ...(placementWarning ? [placementWarning] : []),
    `Hybrid 1:1 includes ${sculptedCount} sculpted component(s), ${fittedCadCount} fitted CAD part(s) and a floor plinth.`,
    ...(fit
      ? [
          `Photo fit: ${Math.round(fit.score * 100)}% (IoU ${Math.round(fit.silhouetteIoU * 100)}%, edge ${fit.edgeErrorPx.toFixed(1)} px${
            fit.openingCount > 0 ? `, openings ${Math.round((1 - fit.blockedOpeningFraction) * 100)}% open` : ''
          }).`,
        ]
      : []),
    ...(strippedCount > 0
      ? [`Stripped ${strippedCount} noisy object(s) (${cad.strippedObjects.map((o) => o.label).join(', ')}) before remeshing.`]
      : []),
    ...(cad.furniture.length > 0
      ? [`Mapped ${cad.furniture.length} crisp Pascal Commercial Library swap(s).`]
      : []),
    ...(repairsApplied > 0
      ? [`Auto-repair applied ${repairsApplied} adjustment(s) -> ${nonSlabClashes} clash(es).`]
      : []),
  ];

  const sceneSpec: BoothReconstructionSpec = {
    topology: 'sculpted-shell',
    topologyConfidence: 0,
    cameraYawDeg: opts?.cameraYawDeg ?? 0,
    sizeMm: {
      W: roundMm(cad.overallMm.W),
      D: roundMm(cad.overallMm.D),
      H: roundMm(cad.overallMm.H),
    },
    floorSlabHeightMm: roundMm(cad.slab.heightMm),
    openAirMidFrac: 0.35,
    overheadDetachedFrac: cad.parts.some((p) => !p.floorSeated && p.role === 'overhead_canopy') ? 0.5 : 0,
    paletteBands: {
      overhead: [...CLAY_PALETTE.CANOPY],
      mid: [...CLAY_PALETTE.WALL],
      lower: [...CLAY_PALETTE.COUNTER],
      floor: [...CLAY_PALETTE.SLAB_TOP],
    },
    components: [],
    usedRawDepth: true,
    clutteredBackground: false,
    notes,
    promptEvidenceSummary: `Hybrid 1:1 Sculta (${sculptedCount} sculpted + ${fittedCadCount} fitted CAD) · ${roundMm(cad.overallMm.W)}×${roundMm(cad.overallMm.D)}×${roundMm(cad.overallMm.H)} mm`,
  };

  return {
    compiled: lastCompiled,
    script: lastScript,
    params: {
      W: roundMm(cad.overallMm.W),
      D: roundMm(cad.overallMm.D),
      H: roundMm(cad.overallMm.H),
      FLOOR_H: roundMm(cad.slab.heightMm),
    },
    sceneSpec,
    furniture,
    omittedPartIds: [...acceptedSkips],
    stageLog,
    notes,
    totalParts,
    clashCount: nonSlabClashes,
    verified,
    repairsApplied,
    fit,
  };
}

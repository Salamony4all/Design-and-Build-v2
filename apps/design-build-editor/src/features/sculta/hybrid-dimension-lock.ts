import type { FabricationAssemblyManifest } from 'design-build-export-services';
import type { BoothLibraryFurnitureItem } from './clean-cad-booth';
import { findPartAssignmentSpan, resolveBoothEditParts, tryEditBoothPartInScript } from './booth-geometry-edit';

type Vec3 = [number, number, number];
type LockResult =
  | { ok: true; script: string; furniture: BoothLibraryFurnitureItem[]; changed: boolean }
  | { ok: false; error: string };

const axes = [0, 1, 2] as const;
const toleranceMm = 0.05;

/**
 * Enforce explicit W/D/H on compiled solids after fitting, clipping and remeshing.
 * Sculta coordinates are Z-up millimetres. Keep the slab thickness and use the
 * slab surface as the height datum. The caller recompiles and rechecks once.
 */
export function fitHybridEnvelope(
  script: string,
  manifest: Pick<FabricationAssemblyManifest, 'instances' | 'parts'>,
  lockedMm: { W: number; D: number; H: number },
  floorHeightMm: number,
  furniture: BoothLibraryFurnitureItem[] = [],
): LockResult {
  const target: Vec3 = [lockedMm.W, lockedMm.D, lockedMm.H];
  const parts = resolveBoothEditParts(manifest);
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  if (!parts.length || !target.every(n => Number.isFinite(n) && n > 0) ||
      !Number.isFinite(floorHeightMm) || floorHeightMm <= 0 || floorHeightMm >= target[2]) {
    return { ok: false, error: 'Cannot lock an empty booth or invalid dimensions.' };
  }
  if (manifest.parts.length && parts.length !== manifest.parts.reduce((sum, p) => sum + p.qty, 0)) {
    return { ok: false, error: 'The compiled part list is incomplete.' };
  }
  const cylinders = new Set<string>();
  for (const part of parts) {
    const span = findPartAssignmentSpan(script, part.scriptTarget);
    if (!span) return { ok: false, error: 'A dimension lock requires unique editable parts.' };
    if (/^\s*cyl(?:inder)?\s*\(/.test(script.slice(span.rhsStart, span.end))) {
      cylinders.add(part.scriptTarget);
    }
    for (const i of axes) {
      const a = part.bboxMinMm?.[i], b = part.bboxMaxMm?.[i];
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) {
        return { ok: false, error: 'Invalid bounds for ' + part.scriptTarget };
      }
      lo[i] = Math.min(lo[i], a);
      hi[i] = Math.max(hi[i], b);
    }
  }
  if (Math.abs(lo[2]) > toleranceMm || hi[2] <= floorHeightMm) {
    return { ok: false, error: 'Cannot lock a booth without a grounded structure above its slab.' };
  }
  if (axes.every(i => Math.abs(hi[i] - lo[i] - target[i]) <= toleranceMm)) {
    return { ok: true, script, furniture, changed: false };
  }

  const sx = target[0] / (hi[0] - lo[0]);
  const sy = target[1] / (hi[1] - lo[1]);
  const sz = (target[2] - floorHeightMm) / (hi[2] - floorHeightMm);
  const tx = -(lo[0] + hi[0]) * sx / 2;
  const ty = -(lo[1] + hi[1]) * sy / 2;
  const tz = (1 - sz) * floorHeightMm;
  let corrected = script;

  for (const { scriptTarget: id, bboxMinMm: a, bboxMaxMm: b } of parts) {
    const slab = id === 'floor_plinth' || id === 'floor_top';
    const scale: Vec3 = [sx, sy, slab ? 1 : sz];
    const moveMm: Vec3 = [tx, ty, slab ? 0 : tz];
    // Interior posts can move with the footprint without turning circles
    // into ellipses. Keep each inside its mapped clearance envelope.
    if (cylinders.has(id) &&
        a[0] > lo[0] && a[1] > lo[1] && b[0] < hi[0] && b[1] < hi[1]) {
      const radiusScale = Math.min(1, sx, sy);
      moveMm[0] += (sx - radiusScale) * (a[0] + b[0]) / 2;
      moveMm[1] += (sy - radiusScale) * (a[1] + b[1]) / 2;
      scale[0] = scale[1] = radiusScale;
    }
    if (scale.every(n => Math.abs(n - 1) < 1e-10) && moveMm.every(n => Math.abs(n) < 1e-6)) continue;
    const edit = tryEditBoothPartInScript(corrected, id, { scale, moveMm }, 'fit');
    if (!edit.ok) return { ok: false, error: edit.error ?? 'Could not fit ' + id };
    corrected = edit.script;
  }

  // Catalog objects have their own scale. Only transport their placement anchors.
  const placed = furniture.map(item => ({
    ...item, xMm: item.xMm * sx + tx, yMm: item.yMm * sy + ty, zMm: item.zMm * sz + tz,
  }));
  return { ok: true, script: corrected, furniture: placed, changed: true };
}

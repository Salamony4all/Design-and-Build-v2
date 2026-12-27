// apps/design-build-editor/src/features/sculta/booth-geometry-edit.ts
// Pure-TS deterministic geometry editing helpers for built Sculta AI booths:
//   - Stretch overall booth envelope (W / D / H)
//   - Move, stretch/scale, or delete any individual compiled booth part
//   - Parse and drag individual straight or curved control points inside
//     `extrude2d([(x,y),...])`, `bezier([(x,y,z),...])`, `nurbs([(x,y,z),...])`,
//     `tube([(x,y,z),...])`, and assigned point lists `_pts = [(x,y),...]`!

import type { FabricationAssemblyManifest, FabricationInstanceSpec } from 'design-build-export-services';

export type EditableBoothPart = Pick<FabricationInstanceSpec,
  'instanceId' | 'scriptTarget' | 'partTag' | 'materialCode' | 'bboxMinMm' | 'bboxMaxMm'> & { supported?: boolean };

/** A legacy cut row is editable only if it identifies exactly one target.
 * Keep ambiguous rows visible, but never change several parts as a side effect. */
export function resolveBoothEditParts(
  manifest: Pick<FabricationAssemblyManifest, 'instances' | 'parts'>,
): EditableBoothPart[] {
  const targets = new Map<string, number>();
  const rows: EditableBoothPart[] = manifest.instances?.length ? manifest.instances : manifest.parts.map(p => ({
    instanceId: p.name,
    scriptTarget: p.qty === 1 ? p.name : '',
    partTag: p.partTag,
    materialCode: p.materialCode,
    bboxMinMm: p.bboxMinMm,
    bboxMaxMm: p.bboxMaxMm,
  }));
  const expected = new Map(manifest.parts.map(p => [p.partTag, p.qty]));
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.partTag, (counts.get(row.partTag) ?? 0) + 1);
  for (const row of rows) targets.set(row.scriptTarget, (targets.get(row.scriptTarget) ?? 0) + 1);
  return rows.map(row => {
    const complete = (expected.get(row.partTag) ?? 1) <= counts.get(row.partTag)!;
    if (complete && row.scriptTarget && targets.get(row.scriptTarget) === 1) return row;
    const instanceId = manifest.instances?.length ? row.instanceId : `${row.instanceId} [${row.partTag}]`;
    return { ...row, instanceId, scriptTarget: '' };
  });
}

export interface EditableBoothCurve {
  id: string;
  label: string;
  kind: 'polygon2d' | 'curve3d';
  /** Character span `[start, end)` of the literal `[(...), ...]` array in the script. */
  start: number;
  end: number;
  points: Array<[number, number] | [number, number, number]>;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function codeOnly(script: string) {
  return script.replace(/"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|#[^\r\n]*/g, value => ' '.repeat(value.length));
}

/**
 * Finds the exact statement span (handling multi-line parentheses/brackets)
 * for a top-level Sculta assignment `partName = ...`.
 */
export function findPartAssignmentSpan(
  script: string,
  partName: string,
): { start: number; end: number; lineStart: number; rhsStart: number } | null {
  if (!/^[A-Za-z_]\w*$/.test(partName)) return null;
  const re = new RegExp(`^[ \\t]*${escapeRe(partName)}[ \\t]*=(?!=)`, 'gm');
  const lastMatch = re.exec(script);
  if (!lastMatch || re.exec(script)) return null;
  let nesting = 0;
  for (const char of codeOnly(script.slice(0, lastMatch.index))) {
    if ('([{'.includes(char)) nesting++;
    if (')]}'.includes(char)) nesting--;
  }
  if (nesting !== 0) return null;

  const lineStart = lastMatch.index;
  const rhsStart = lastMatch.index + lastMatch[0].length;
  let depth = 0;
  let inStr: '"' | "'" | null = null;
  let escaped = false;
  let i = rhsStart;

  while (i < script.length) {
    const ch = script[i]!;
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === inStr) inStr = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      i++;
      continue;
    }
    if (ch === '#') {
      while (i < script.length && script[i] !== '\n') i++;
      if (depth === 0) break;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === '\n' && depth === 0) break;
    i++;
  }

  return depth === 0 && !inStr ? { start: lineStart, end: i, lineStart, rhsStart } : null;
}

export interface BoothPartEditResult {
  ok: boolean;
  script: string;
  error?: string;
}

// A Hybrid repair can use a visible part as the cutter for one or more
// neighbours. Freeze that original cutter in a private Sculta assignment so
// moving or deleting the visible part cannot silently reshape its neighbours.
// The extra statement follows the original, preserving editor character spans.
function separateCutDependencies(
  script: string,
  partName: string,
  span: NonNullable<ReturnType<typeof findPartAssignmentSpan>>,
): string | null {
  const rest = script.slice(span.end);
  const masked = codeOnly(rest);
  const token = new RegExp(`\\b${escapeRe(partName)}\\b`, 'g');
  const refs = Array.from(masked.matchAll(token));
  if (!refs.length) return script;
  if (!refs.every(m => /\|\s*cut\s*\(\s*$/.test(masked.slice(0, m.index)) &&
      /^\s*\)/.test(masked.slice(m.index! + partName.length)))) return null;

  let index = 0;
  while (script.includes(`_saved_cut_${index}`)) index++;
  const local = `_saved_cut_${index}`;
  let remainder = rest;
  for (const ref of refs.reverse()) {
    remainder = remainder.slice(0, ref.index) + local + remainder.slice(ref.index! + partName.length);
  }
  return script.slice(0, span.end) + `\n${local} =` + script.slice(span.rhsStart, span.end) + remainder;
}

type Vec3 = [number, number, number];
export type PartTransform = { moveMm?: Vec3; scale?: Vec3; pivotMm?: Vec3; rotateDeg?: number };

/** Size and position are in booth coordinates. Height edits leave the base seated. */
export function boothPartTransform(
  part: EditableBoothPart,
  sizeMm: Vec3,
  moveMm: Vec3,
  rotateDeg: number,
): PartTransform {
  const lo = part.bboxMinMm;
  const hi = part.bboxMaxMm;
  const scale = sizeMm.map((target, i) => {
    const extent = hi[i]! - lo[i]!;
    // Leave untouched fields exact, even if the worker returned a fractional mm.
    if (target === r1(extent)) return 1;
    return target / extent;
  }) as Vec3;
  const pivotMm: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]];
  return { scale, moveMm, pivotMm, rotateDeg };
}

/** Keep the next drag's pivot aligned with the staged script before a recompile. */
export function previewBoothTransform(
  part: EditableBoothPart,
  { moveMm = [0, 0, 0], scale = [1, 1, 1], pivotMm = [0, 0, 0], rotateDeg = 0 }: PartTransform,
): EditableBoothPart {
  const point = (p: Vec3) => p.map((n, i) => {
    const pivot = r1(pivotMm[i]!);
    return (n - pivot) * Number(scale[i]!.toFixed(4)) + pivot + r1(moveMm[i]!);
  }) as Vec3;
  const min = point(part.bboxMinMm);
  const max = point(part.bboxMaxMm);
  if (rotateDeg) {
    // Project the four corners for the plan preview. Apply replaces these
    // conservative bounds with the worker's exact bounds of the actual solid.
    const rad = r1(rotateDeg) * Math.PI / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const [px, py] = point(pivotMm.map(r1) as Vec3);
    const corners = [min[0], max[0]].flatMap(x => [min[1], max[1]].map(y => [
      px + c * (x - px) - s * (y - py),
      py + s * (x - px) + c * (y - py),
    ] as const));
    for (const i of [0, 1] as const) {
      min[i] = Math.min(...corners.map(p => p[i]));
      max[i] = Math.max(...corners.map(p => p[i]));
    }
  }
  return { ...part, bboxMinMm: min, bboxMaxMm: max, supported: undefined };
}

/**
 * Moves, stretches/scales (around its bounding-box center), or deletes a single
 * named part in a Sculta-Pipe booth script without using any AI credits.
 * Explicitly fails (`ok: false`) if the script has no direct top-level assignment
 * for `partName` so the UI never fakes a successful edit on an instanced/arrayed part.
 */
export function tryEditBoothPartInScript(
  script: string,
  partName: string,
  op: PartTransform & { deletePart?: boolean },
  precision: 'editor' | 'fit' = 'editor',
): BoothPartEditResult {
  if (!partName) {
    return { ok: false, script, error: 'This row represents multiple parts. Recompile with unique part names before editing.' };
  }
  const span = findPartAssignmentSpan(script, partName);
  if (!span) {
    return {
      ok: false,
      script,
      error: `Part "${partName}" needs one unambiguous top-level script assignment to edit.`,
    };
  }

  const prepared = separateCutDependencies(script, partName, span);
  if (prepared === null) {
    return { ok: false, script, error: `Other geometry depends on "${partName}". Give it an independent script assignment first.` };
  }
  if (op.deletePart) {
    // Also remove immediately preceding `# @part <partName> ...` annotation line if present
    let cutStart = span.lineStart;
    const before = script.slice(0, span.lineStart);
    const prevNl = before.lastIndexOf('\n', before.length - 2);
    const prevLine = before.slice(prevNl + 1);
    if (new RegExp(`^\\s*#\\s*@part\\s+${escapeRe(partName)}\\b`).test(prevLine)) {
      cutStart = prevNl + 1;
    }
    const cutEnd = prepared[span.end] === '\n' ? span.end + 1 : span.end;
    return { ok: true, script: prepared.slice(0, cutStart) + prepared.slice(cutEnd) };
  }

  const stmt = script.slice(span.start, span.end);
  const hashIdx = findTrailingCommentIndex(stmt);
  const codePart = (hashIdx >= 0 ? stmt.slice(0, hashIdx) : stmt).trimEnd();
  const commentTail = hashIdx >= 0 ? ' ' + stmt.slice(hashIdx) : '';

  const ops: string[] = [];
  // Preserve sub-millimetre corrections on metre-scale generated assemblies.
  const scale = (op.scale ?? [1, 1, 1]).map(n => Number(n.toFixed(precision === 'fit' ? 10 : 4)));
  const pivot = (op.pivotMm ?? [0, 0, 0]).map(r1);
  const rotate = r1(op.rotateDeg ?? 0) % 360;
  if (scale.some(n => n <= 0) || ![...scale, ...pivot, rotate, ...(op.moveMm ?? [])].every(Number.isFinite)) {
    return { ok: false, script, error: 'Enter finite offsets and positive dimensions for this part.' };
  }
  const resize = scale.some(n => n !== 1);
  if (resize || rotate) {
    const offset = pivot.some(n => n !== 0);
    if (offset) ops.push(`move(${pivot.map(n => -n).join(', ')})`);
    if (resize) ops.push(`scale(${scale.join(', ')})`);
    if (rotate) ops.push(`rot(0, 0, ${rotate})`);
    if (offset) ops.push(`move(${pivot.join(', ')})`);
  }
  if (op.moveMm) {
    const move = op.moveMm.map(n => precision === 'fit' ? Number(n.toFixed(6)) : r1(n));
    if (move.some(n => n !== 0)) {
      ops.push(`move(${move.join(', ')})`);
    }
  }
  if (ops.length === 0) return { ok: false, script, error: 'No geometry change to apply.' };

  const updated = `${codePart} | ${ops.join(' | ')}${commentTail}`;
  return { ok: true, script: prepared.slice(0, span.start) + updated + prepared.slice(span.end) };
}

/**
 * Moves, stretches/scales (around its bounding-box center), or deletes a single
 * named part in a Sculta-Pipe booth script without using any AI credits.
 */
export function editBoothPartInScript(
  script: string,
  partName: string,
  op: PartTransform & { deletePart?: boolean },
): string {
  return tryEditBoothPartInScript(script, partName, op).script;
}

/**
 * Stretches the entire booth proportionally along X (Width), Y (Depth), and Z (Height)
 * only if all script targets can be edited together.
 */
export function tryStretchBoothEnvelopeInScript(
  script: string,
  partNames: readonly string[],
  scaleX: number,
  scaleY: number,
  scaleZ: number,
): { ok: boolean; script: string; editedCount: number; skippedTargets: string[]; error?: string } {
  if (
    Math.abs(scaleX - 1) <= 1e-4 &&
    Math.abs(scaleY - 1) <= 1e-4 &&
    Math.abs(scaleZ - 1) <= 1e-4
  ) {
    return { ok: true, script, editedCount: 0, skippedTargets: [] };
  }
  let next = script;
  let editedCount = 0;
  const skippedTargets: string[] = [];
  const uniqueNames = Array.from(new Set(partNames));
  for (const name of uniqueNames) {
    const res = tryEditBoothPartInScript(next, name, {
      scale: [scaleX, scaleY, scaleZ],
      pivotMm: [0, 0, 0],
    });
    if (res.ok && res.script !== next) {
      next = res.script;
      editedCount++;
    } else if (!res.ok) {
      skippedTargets.push(name);
    }
  }
  if (editedCount === 0 || skippedTargets.length > 0) {
    return {
      ok: false,
      script,
      editedCount: 0,
      skippedTargets,
      error: `Cannot stretch the whole booth. Resolve ${skippedTargets.length} missing or shared script targets first.`,
    };
  }
  return { ok: true, script: next, editedCount, skippedTargets };
}

/**
 * Stretches the entire booth proportionally along X (Width), Y (Depth), and Z (Height)
 * while preserving every part's relative alignment and grounding at Z = 0.
 */
export function stretchBoothEnvelopeInScript(
  script: string,
  partNames: readonly string[],
  scaleX: number,
  scaleY: number,
  scaleZ: number,
): string {
  return tryStretchBoothEnvelopeInScript(script, partNames, scaleX, scaleY, scaleZ).script;
}

function findTrailingCommentIndex(line: string): number {
  let inStr: '"' | "'" | null = null;
  let escaped = false;
  for (let i = line.lastIndexOf('\n') + 1; i < line.length; i++) {
    const ch = line[i]!;
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === '#') return i;
  }
  return -1;
}

/**
 * Extracts explicit editable straight & curved vertex arrays from a Sculta-Pipe script:
 *   - 2D polygons: `[(x, y), (x2, y2), ...]` (used by `extrude2d`, `loft`, helpers)
 *   - 3D curves:   `[(x, y, z), (x2, y2, z2), ...]` (used by `bezier`, `nurbs`, `tube`)
 * Skips tiny/normalized lists (e.g. colors or fewer than 3 numeric tuples).
 */
export function extractEditableBoothCurves(script: string): EditableBoothCurve[] {
  const curves: EditableBoothCurve[] = [];
  const listRe = /\[\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)?\s*\)(?:\s*,\s*\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?)?\s*\)){2,}\s*\]/g;
  let m: RegExpExecArray | null = null;

  while ((m = listRe.exec(script)) !== null) {
    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;
    // Private cutters mirror the original profile and must remain immutable.
    if (/^\s*_saved_cut_\d+\s*=/.test(script.slice(script.lastIndexOf('\n', start) + 1, start))) continue;
    const tupleRe = /\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?:\s*,\s*(-?\d+(?:\.\d+)?))?\s*\)/g;
    const pts: Array<[number, number] | [number, number, number]> = [];
    let is3d = false;
    let is2d = false;
    let tm: RegExpExecArray | null = null;
    while ((tm = tupleRe.exec(raw)) !== null) {
      const x = Number(tm[1]);
      const y = Number(tm[2]);
      if (tm[3] !== undefined) {
        is3d = true;
        pts.push([x, y, Number(tm[3])]);
      } else {
        is2d = true;
        pts.push([x, y]);
      }
    }
    if (pts.length < 3 || (is2d && is3d)) continue;
    // Ignore tiny normalized 0..1 tuples (e.g. color swatches)
    const maxAbs = Math.max(...pts.flatMap((p) => p.map((v) => Math.abs(v))));
    if (maxAbs < 15) continue;

    // Infer readable label from nearest preceding assignment name
    const before = script.slice(Math.max(0, start - 160), start);
    const assignMatches = [...before.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*=/g)];
    const varName = assignMatches.at(-1)?.[1] ?? `curve_${curves.length + 1}`;
    const callMatches = [...before.matchAll(/\b(bezier|nurbs|tube|extrude2d|loft|revolve)\s*\(/g)];
    const callName = callMatches.at(-1)?.[1];
    const label = callName ? `${varName} (${callName})` : varName;

    curves.push({
      id: `curve_${curves.length}`,
      label,
      kind: is3d ? 'curve3d' : 'polygon2d',
      start,
      end,
      points: pts,
    });
  }

  return curves;
}

/** Updates one straight or curved control vertex inside a parsed booth curve/polygon. */
export function updateBoothCurvePoint(
  script: string,
  curve: EditableBoothCurve,
  pointIndex: number,
  nextPoint: [number, number] | [number, number, number],
): string {
  if (pointIndex < 0 || pointIndex >= curve.points.length) return script;
  const updatedPoints = curve.points.map((pt, idx) =>
    idx === pointIndex
      ? nextPoint.map((v) => r1(v))
      : pt.map((v) => r1(v)),
  );
  const serialized =
    '[' + updatedPoints.map((pt) => `(${pt.join(', ')})`).join(', ') + ']';
  const prefix = script.slice(script.lastIndexOf('\n', curve.start) + 1, curve.start);
  const name = /^\s*([a-zA-Z]\w*)\s*=/.exec(prefix)?.[1];
  const span = name && findPartAssignmentSpan(script, name);
  const prepared = name && span ? separateCutDependencies(script, name, span) ?? script : script;
  return prepared.slice(0, curve.start) + serialized + prepared.slice(curve.end);
}

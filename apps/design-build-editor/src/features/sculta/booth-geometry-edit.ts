// apps/design-build-editor/src/features/sculta/booth-geometry-edit.ts
// Pure-TS deterministic geometry editing helpers for built Sculta AI booths:
//   - Stretch overall booth envelope (W / D / H)
//   - Move, stretch/scale, or delete any individual compiled booth part
//   - Parse and drag individual straight or curved control points inside
//     `extrude2d([(x,y),...])`, `bezier([(x,y,z),...])`, `nurbs([(x,y,z),...])`,
//     `tube([(x,y,z),...])`, and assigned point lists `_pts = [(x,y),...]`!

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

/**
 * Finds the exact statement span (handling multi-line parentheses/brackets)
 * for a top-level Sculta assignment `partName = ...`.
 */
export function findPartAssignmentSpan(
  script: string,
  partName: string,
): { start: number; end: number; lineStart: number; rhsStart: number } | null {
  const re = new RegExp(`^([ \\t]*)(${escapeRe(partName)})[ \\t]*=`, 'gm');
  let match: RegExpExecArray | null = null;
  let lastMatch: RegExpExecArray | null = null;
  while ((match = re.exec(script)) !== null) {
    lastMatch = match;
  }
  if (!lastMatch) return null;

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

  return { start: lineStart, end: i, lineStart, rhsStart };
}

/**
 * Moves, stretches/scales (around its bounding-box center), or deletes a single
 * named part in a Sculta-Pipe booth script without using any AI credits.
 */
export function editBoothPartInScript(
  script: string,
  partName: string,
  op: {
    moveMm?: [number, number, number];
    scale?: [number, number, number];
    pivotMm?: [number, number, number];
    deletePart?: boolean;
  },
): string {
  const span = findPartAssignmentSpan(script, partName);
  if (!span) return script;

  if (op.deletePart) {
    // Also remove immediately preceding `# @part <partName> ...` annotation line if present
    let cutStart = span.lineStart;
    const before = script.slice(0, span.lineStart);
    const prevNl = before.lastIndexOf('\n', before.length - 2);
    const prevLine = before.slice(prevNl + 1);
    if (new RegExp(`^\\s*#\\s*@part\\s+${escapeRe(partName)}\\b`).test(prevLine)) {
      cutStart = prevNl + 1;
    }
    const cutEnd = script[span.end] === '\n' ? span.end + 1 : span.end;
    return script.slice(0, cutStart) + script.slice(cutEnd);
  }

  const stmt = script.slice(span.start, span.end);
  const hashIdx = findTrailingCommentIndex(stmt);
  const codePart = (hashIdx >= 0 ? stmt.slice(0, hashIdx) : stmt).trimEnd();
  const commentTail = hashIdx >= 0 ? ' ' + stmt.slice(hashIdx) : '';

  const ops: string[] = [];
  if (op.scale) {
    const [sx, sy, sz] = op.scale;
    if (Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4 || Math.abs(sz - 1) > 1e-4) {
      const [px, py, pz] = op.pivotMm ?? [0, 0, 0];
      if (Math.abs(px) > 0.1 || Math.abs(py) > 0.1 || Math.abs(pz) > 0.1) {
        ops.push(`move(${r1(-px)}, ${r1(-py)}, ${r1(-pz)})`);
        ops.push(`scale(${Number(sx.toFixed(4))}, ${Number(sy.toFixed(4))}, ${Number(sz.toFixed(4))})`);
        ops.push(`move(${r1(px)}, ${r1(py)}, ${r1(pz)})`);
      } else {
        ops.push(`scale(${Number(sx.toFixed(4))}, ${Number(sy.toFixed(4))}, ${Number(sz.toFixed(4))})`);
      }
    }
  }
  if (op.moveMm) {
    const [dx, dy, dz] = op.moveMm;
    if (Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1 || Math.abs(dz) > 0.1) {
      ops.push(`move(${r1(dx)}, ${r1(dy)}, ${r1(dz)})`);
    }
  }
  if (ops.length === 0) return script;

  const updated = `${codePart} | ${ops.join(' | ')}${commentTail}`;
  return script.slice(0, span.start) + updated + script.slice(span.end);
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
  if (
    Math.abs(scaleX - 1) <= 1e-4 &&
    Math.abs(scaleY - 1) <= 1e-4 &&
    Math.abs(scaleZ - 1) <= 1e-4
  ) {
    return script;
  }
  let next = script;
  // Scale every exported part uniformly around origin (0, 0, 0) without mutating
  // top-level W/D/H constants (preventing double-scaling on parametric parts).
  const uniqueNames = Array.from(new Set(partNames));
  for (const name of uniqueNames) {
    next = editBoothPartInScript(next, name, {
      scale: [scaleX, scaleY, scaleZ],
      pivotMm: [0, 0, 0],
    });
  }
  return next;
}

function findTrailingCommentIndex(line: string): number {
  let inStr: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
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
  return script.slice(0, curve.start) + serialized + script.slice(curve.end);
}

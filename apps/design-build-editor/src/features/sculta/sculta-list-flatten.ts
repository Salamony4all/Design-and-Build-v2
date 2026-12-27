// apps/design-build-editor/src/features/sculta/sculta-list-flatten.ts
// Deterministic, sandbox-safe (zero eval / Function) compile-boundary pre-compiler
// for Sculta-Pipe v0.4.6.
//
// Sculta-Pipe v0.4.6 does NOT natively support Python list concatenation (`_a + _b`),
// list reversal (`_b[::-1]` / `reversed(_b)`), `for p in _list`, `len(_list)`, or
// tuple indexing (`_pts[0][0]`).
//
// Guarantees:
//   - Runs strictly at the compile boundary (never mutating stored parametric source).
//   - Preserves exact stored list length, order, and closing vertices (`len(closed) == 4`,
//     `closed[-1][1] == 0`), stripping closing duplicates ONLY inside `extrude2d(...)`
//     polygon/hole boundaries.
//   - Uses balanced-delimiter, string-aware token scanning (never regex stealing outer `)`
//     from nested calls like `bezier(reversed(_pts))`).

type TuplePoint = [number, number] | [number, number, number];

const MATH_FUNCS: Record<string, (...args: number[]) => number> = {
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  asin: (x) => Math.asin(Math.max(-1, Math.min(1, x))),
  acos: (x) => Math.acos(Math.max(-1, Math.min(1, x))),
  atan: (x) => Math.atan(x),
  atan2: (y, x) => Math.atan2(y, x),
  sqrt: (x) => Math.sqrt(Math.max(0, x)),
  abs: (x) => Math.abs(x),
  deg: (x) => (x * 180) / Math.PI,
  rad: (x) => (x * Math.PI) / 180,
  min: (...xs) => Math.min(...xs),
  max: (...xs) => Math.max(...xs),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  round: (x) => Math.round(x),
  pow: (a, b) => Math.pow(a, b),
};

const r1 = (n: number) => {
  const v = Math.round(n * 10) / 10;
  return Object.is(v, -0) ? 0 : v;
};

function pointsEqual(a: TuplePoint, b: TuplePoint): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]! - b[i]!) >= 0.05) return false;
  }
  return true;
}

/**
 * Strips consecutive duplicate vertices and any redundant closing vertex
 * strictly for 2D polygons passed into `extrude2d(...)` (never mutating stored list variables).
 */
function dedupPolygonForExtrude2d(pts: readonly TuplePoint[]): TuplePoint[] {
  const out: TuplePoint[] = [];
  for (const pt of pts) {
    const prev = out[out.length - 1];
    if (prev && pointsEqual(prev, pt)) continue;
    out.push(pt);
  }
  if (
    out.length >= 4 &&
    out[0]!.length === 2 &&
    pointsEqual(out[0]!, out[out.length - 1]!)
  ) {
    out.pop();
  }
  return out;
}

function hasExtrude2dDuplicates(pts: readonly TuplePoint[]): boolean {
  for (let i = 1; i < pts.length; i++) {
    if (pointsEqual(pts[i - 1]!, pts[i]!)) return true;
  }
  if (pts.length >= 4 && pts[0]!.length === 2 && pointsEqual(pts[0]!, pts[pts.length - 1]!)) {
    return true;
  }
  return false;
}

/** Safe recursive-descent arithmetic parser supporting scalars, math builtins, and `pi`. */
export function evalSafeNumericExpr(
  expr: string,
  env: Record<string, number>,
  listEnv?: Record<string, TuplePoint[]>,
): number | null {
  let s = expr.trim();
  if (!s) return null;

  // Resolve `len(var)` and `var[idx][coord]` against known listEnv before parsing
  if (listEnv) {
    s = replaceListScalarLookups(s, listEnv);
  }

  let pos = 0;
  const skipWs = () => {
    while (pos < s.length && /\s/.test(s[pos]!)) pos++;
  };

  function parseExpr(): number | null {
    let left = parseTerm();
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = s[pos];
      if (ch === '+' || ch === '-') {
        pos++;
        const right = parseTerm();
        if (right === null) return null;
        left = ch === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): number | null {
    let left = parsePower();
    if (left === null) return null;
    while (true) {
      skipWs();
      const ch = s[pos];
      if (ch === '*' && s[pos + 1] !== '*') {
        pos++;
        const right = parsePower();
        if (right === null) return null;
        left = left * right;
      } else if (ch === '/' && s[pos + 1] !== '/') {
        pos++;
        const right = parsePower();
        if (right === null || Math.abs(right) < 1e-12) return null;
        left = left / right;
      } else {
        break;
      }
    }
    return left;
  }

  function parsePower(): number | null {
    const base = parseUnary();
    if (base === null) return null;
    skipWs();
    if (s[pos] === '*' && s[pos + 1] === '*') {
      pos += 2;
      const exp = parsePower();
      if (exp === null) return null;
      return Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number | null {
    skipWs();
    if (s[pos] === '+') {
      pos++;
      return parseUnary();
    }
    if (s[pos] === '-') {
      pos++;
      const v = parseUnary();
      return v === null ? null : -v;
    }
    return parsePrimary();
  }

  function parsePrimary(): number | null {
    skipWs();
    if (pos >= s.length) return null;
    if (s[pos] === '(') {
      pos++;
      const v = parseExpr();
      skipWs();
      if (v === null || s[pos] !== ')') return null;
      pos++;
      return v;
    }
    const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(pos));
    if (numMatch) {
      pos += numMatch[0].length;
      const val = Number(numMatch[0]);
      return Number.isFinite(val) ? val : null;
    }
    const idMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(pos));
    if (idMatch) {
      const name = idMatch[0];
      pos += name.length;
      skipWs();
      if (s[pos] === '(') {
        if (!Object.prototype.hasOwnProperty.call(MATH_FUNCS, name)) return null;
        const fn = MATH_FUNCS[name]!;
        pos++;
        const args: number[] = [];
        skipWs();
        if (s[pos] !== ')') {
          while (true) {
            const arg = parseExpr();
            if (arg === null) return null;
            args.push(arg);
            skipWs();
            if (s[pos] === ',') {
              pos++;
              continue;
            }
            break;
          }
        }
        if (s[pos] !== ')') return null;
        pos++;
        const res = fn(...args);
        return Number.isFinite(res) ? res : null;
      }
      if (name === 'pi') return Math.PI;
      if (Object.prototype.hasOwnProperty.call(env, name)) return env[name]!;
      return null;
    }
    return null;
  }

  const out = parseExpr();
  skipWs();
  if (out === null || !Number.isFinite(out) || pos !== s.length) return null;
  return out;
}

/** Splits a string by a top-level delimiter outside `()`, `[]`, `{}`, and quotes. */
function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr: '"' | "'" | null = null;
  let esc = false;
  let start = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && input.slice(i, i + sep.length) === sep) {
      parts.push(input.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

/** Finds the matching closing delimiter (`)`, `]`, `}`) starting at `openIdx`, respecting strings. */
function findMatchingDelim(input: string, openIdx: number): number {
  const open = input[openIdx];
  const close = open === '(' ? ')' : open === '[' ? ']' : open === '{' ? '}' : null;
  if (!close) return -1;
  let depth = 0;
  let inStr: '"' | "'" | null = null;
  let esc = false;
  for (let i = openIdx; i < input.length; i++) {
    const ch = input[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseTupleExpr(
  rawTuple: string,
  env: Record<string, number>,
  listEnv: Record<string, TuplePoint[]>,
): TuplePoint | null {
  const t = rawTuple.trim();
  if (!t.startsWith('(') || !t.endsWith(')')) return null;
  const inner = t.slice(1, -1);
  const coords = splitTopLevel(inner, ',').filter((c) => c.trim().length > 0);
  if (coords.length !== 2 && coords.length !== 3) return null;
  const nums: number[] = [];
  for (const c of coords) {
    const v = evalSafeNumericExpr(c, env, listEnv);
    if (v === null) return null;
    nums.push(r1(v));
  }
  return nums.length === 2 ? [nums[0]!, nums[1]!] : [nums[0]!, nums[1]!, nums[2]!];
}

function evalSingleListAtom(
  rawAtom: string,
  scalars: Record<string, number>,
  lists: Record<string, TuplePoint[]>,
): TuplePoint[] | null {
  const atom = rawAtom.trim();
  if (!atom) return null;

  // 1. Reversed variable: strict balanced forms ONLY (`list(reversed(_a))`, `reversed(_a)`, `_a[::-1]`)
  const listRevFn = /^list\s*\(\s*reversed\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\)$/.exec(atom);
  if (listRevFn) {
    const src = lists[listRevFn[1]!];
    return src ? [...src].reverse() : null;
  }
  const revFn = /^reversed\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)$/.exec(atom);
  if (revFn) {
    const src = lists[revFn[1]!];
    return src ? [...src].reverse() : null;
  }
  const revSlice = /^([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*::\s*-1\s*\]$/.exec(atom);
  if (revSlice) {
    const src = lists[revSlice[1]!];
    return src ? [...src].reverse() : null;
  }

  // 2. Bare list variable reference `_outer`
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(atom)) {
    return lists[atom] ? [...lists[atom]!] : null;
  }

  // 3. Bracketed list literal OR list comprehension
  if (atom.startsWith('[') && atom.endsWith(']')) {
    const inner = atom.slice(1, -1).trim();
    if (!inner) return [];

    // 3a. List comprehension: `expr for var in range(...)` or `expr for var in _list`
    const forIdx = findTopLevelForKeyword(inner);
    if (forIdx >= 0) {
      const bodyExpr = inner.slice(0, forIdx).trim();
      const iterClause = inner.slice(forIdx + 4).trim();

      const rangeMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s+in\s+range\s*\(([\s\S]+)\)$/.exec(iterClause);
      if (rangeMatch) {
        const iterVar = rangeMatch[1]!;
        const rArgs = splitTopLevel(rangeMatch[2]!, ',').map((a) => evalSafeNumericExpr(a, scalars, lists));
        if (rArgs.some((v) => v === null)) return null;
        let start = 0;
        let stop = 0;
        let step = 1;
        if (rArgs.length === 1) {
          stop = Math.round(rArgs[0]!);
        } else if (rArgs.length === 2) {
          start = Math.round(rArgs[0]!);
          stop = Math.round(rArgs[1]!);
        } else if (rArgs.length === 3) {
          start = Math.round(rArgs[0]!);
          stop = Math.round(rArgs[1]!);
          step = Math.round(rArgs[2]!);
        } else {
          return null;
        }
        if (step === 0) return null;
        const count = step > 0 ? Math.ceil((stop - start) / step) : Math.ceil((start - stop) / -step);
        if (count <= 0 || count > 200) return null;
        const pts: TuplePoint[] = [];
        for (let k = 0; k < count; k++) {
          const val = start + k * step;
          const pt = parseTupleExpr(bodyExpr, { ...scalars, [iterVar]: val }, lists);
          if (!pt) return null;
          pts.push(pt);
        }
        return pts;
      }

      const listIterMatch = /^([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(iterClause);
      if (listIterMatch) {
        const itemVar = listIterMatch[1]!;
        const srcList = lists[listIterMatch[2]!];
        if (!srcList || srcList.length === 0 || srcList.length > 200) return null;
        const pts: TuplePoint[] = [];
        for (const srcPt of srcList) {
          const rewritten = bodyExpr.replace(
            new RegExp(`\\b${itemVar}\\s*\\[\\s*([012])\\s*\\]`, 'g'),
            (m, cIdx: string) => {
              const ci = Number(cIdx);
              return ci < srcPt.length ? String(srcPt[ci]!) : m;
            },
          );
          const pt = parseTupleExpr(rewritten, scalars, lists);
          if (!pt) return null;
          pts.push(pt);
        }
        return pts;
      }

      return null;
    }

    // 3b. Literal list of tuples `[(x0, y0), (x1, y1), ...]`
    const elems = splitTopLevel(inner, ',').filter((e) => e.trim().length > 0);
    if (elems.length === 0 || elems.length > 200) return null;
    const pts: TuplePoint[] = [];
    for (const el of elems) {
      const pt = parseTupleExpr(el, scalars, lists);
      if (!pt) return null;
      pts.push(pt);
    }
    return pts;
  }

  return null;
}

function findTopLevelForKeyword(s: string): number {
  let depth = 0;
  let inStr: '"' | "'" | null = null;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (depth === 0 && s.slice(i, i + 4) === ' for' && /\s/.test(s[i + 4] ?? '')) {
      return i + 1;
    }
  }
  return -1;
}

function evalListConcatExpr(
  rhs: string,
  scalars: Record<string, number>,
  lists: Record<string, TuplePoint[]>,
): { points: TuplePoint[]; neededRewrite: boolean } | null {
  const atoms = splitTopLevel(rhs, '+');
  const isConcat = atoms.length > 1;
  const hasUnsupportedAtom = atoms.some(
    (a) =>
      /\breversed\s*\(/.test(a) ||
      /\[\s*::\s*-1\s*\]/.test(a) ||
      /\bfor\s+[A-Za-z_]\w*\s+in\s+(?!range\s*\()/.test(a),
  );

  const combined: TuplePoint[] = [];
  let expectedDim: number | null = null;

  for (let atomIdx = 0; atomIdx < atoms.length; atomIdx++) {
    const pts = evalSingleListAtom(atoms[atomIdx]!, scalars, lists);
    if (!pts) return null;
    for (let ptIdx = 0; ptIdx < pts.length; ptIdx++) {
      const pt = pts[ptIdx]!;
      if (expectedDim === null) expectedDim = pt.length;
      else if (pt.length !== expectedDim) return null;
      // A shared endpoint is still two entries until consumed as polygon geometry.
      if (combined.length >= 8192) throw new Error('Expanded Sculta point list exceeds 8192 points.');
      combined.push(pt);
    }
  }

  // Preserve exact stored list points & closing vertices (dedup happens ONLY at extrude2d boundary!)
  return {
    points: combined,
    neededRewrite: isConcat || hasUnsupportedAtom,
  };
}

function formatPointsLiteral(pts: readonly TuplePoint[]): string {
  return `[${pts.map((p) => `(${p.map(r1).join(',')})`).join(',')}]`;
}

function splitCodeAndComment(line: string): { code: string; comment: string } {
  let inStr: '"' | "'" | null = null;
  let esc = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === '#') return { code: line.slice(0, i), comment: line.slice(i) };
  }
  return { code: line, comment: '' };
}

/**
 * String-aware replacement for `len(knownList)` and `knownList[idx][coord]`.
 */
function replaceListScalarLookups(
  input: string,
  lists: Record<string, TuplePoint[]>,
): string {
  if (Object.keys(lists).length === 0) return input;
  let out = '';
  let i = 0;
  let inStr: '"' | "'" | null = null;
  let esc = false;

  while (i < input.length) {
    const ch = input[i]!;
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      out += ch;
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(input[i - 1]!))) {
      let j = i + 1;
      while (j < input.length && /[A-Za-z0-9_]/.test(input[j]!)) j++;
      const ident = input.slice(i, j);

      // `len(name)`
      if (ident === 'len') {
        let ws = j;
        while (ws < input.length && /\s/.test(input[ws]!)) ws++;
        if (input[ws] === '(') {
          const close = findMatchingDelim(input, ws);
          if (close > ws) {
            const inner = input.slice(ws + 1, close).trim();
            if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(inner) && lists[inner]) {
              out += String(lists[inner]!.length);
              i = close + 1;
              continue;
            }
          }
        }
      }

      // `knownList[idx][coord]`
      const arr = lists[ident];
      if (arr && arr.length > 0) {
        const subMatch = /^\s*\[\s*(-?\d+)\s*\]\s*\[\s*(\d+)\s*\]/.exec(input.slice(j));
        if (subMatch) {
          let idx = Number(subMatch[1]);
          if (idx < 0) idx += arr.length;
          const pt = arr[idx];
          const ci = Number(subMatch[2]);
          if (pt && ci >= 0 && ci < pt.length) {
            out += String(r1(pt[ci]!));
            i = j + subMatch[0].length;
            continue;
          }
        }
      }

      out += ident;
      i = j;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

/**
 * Parses one single list term starting at `startIdx` inside `expr`:
 *   - `list(reversed(known))`
 *   - `reversed(known)`
 *   - `known[::-1]`
 *   - `known` (bare known list identifier)
 *   - `[ ... ]` (bracketed literal/comprehension that evaluates to a TuplePoint[])
 * Returns `{ endIdx, points, needsSingleRewrite }` or `null`.
 */
function parseListTermAt(
  expr: string,
  startIdx: number,
  scalars: Record<string, number>,
  lists: Record<string, TuplePoint[]>,
): { endIdx: number; points: TuplePoint[]; needsSingleRewrite: boolean } | null {
  let i = startIdx;
  while (i < expr.length && /\s/.test(expr[i]!)) i++;
  if (i >= expr.length) return null;

  // Bracketed literal / comprehension `[...]`
  if (expr[i] === '[') {
    const close = findMatchingDelim(expr, i);
    if (close < 0) return null;
    const raw = expr.slice(i, close + 1);
    const pts = evalSingleListAtom(raw, scalars, lists);
    if (!pts) return null;
    const needs = /\bfor\s+[A-Za-z_]\w*\s+in\s+(?!range\s*\()/.test(raw);
    return { endIdx: close + 1, points: pts, needsSingleRewrite: needs };
  }

  // Identifier-led term
  if (/[A-Za-z_]/.test(expr[i]!)) {
    let j = i + 1;
    while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j]!)) j++;
    const ident = expr.slice(i, j);

    // `list(reversed(known))`
    if (ident === 'list') {
      let ws = j;
      while (ws < expr.length && /\s/.test(expr[ws]!)) ws++;
      if (expr[ws] === '(') {
        const close = findMatchingDelim(expr, ws);
        if (close > ws) {
          const raw = expr.slice(i, close + 1);
          const pts = evalSingleListAtom(raw, scalars, lists);
          if (pts) return { endIdx: close + 1, points: pts, needsSingleRewrite: true };
        }
      }
      return null;
    }

    // `reversed(known)`
    if (ident === 'reversed') {
      let ws = j;
      while (ws < expr.length && /\s/.test(expr[ws]!)) ws++;
      if (expr[ws] === '(') {
        const close = findMatchingDelim(expr, ws);
        if (close > ws) {
          const raw = expr.slice(i, close + 1);
          const pts = evalSingleListAtom(raw, scalars, lists);
          if (pts) return { endIdx: close + 1, points: pts, needsSingleRewrite: true };
        }
      }
      return null;
    }

    // `known[::-1]` or bare `known` (must NOT be followed by `(` or `[digit]`)
    const known = lists[ident];
    if (!known) return null;
    const sliceM = /^\s*\[\s*::\s*-1\s*\]/.exec(expr.slice(j));
    if (sliceM) {
      return {
        endIdx: j + sliceM[0].length,
        points: [...known].reverse(),
        needsSingleRewrite: true,
      };
    }
    let ws = j;
    while (ws < expr.length && /\s/.test(expr[ws]!)) ws++;
    if (expr[ws] === '(' || expr[ws] === '[') return null;
    return {
      endIdx: j,
      points: [...known],
      needsSingleRewrite: false,
    };
  }

  return null;
}

/**
 * Balanced, string-aware scanner rewriting inline list concatenations, reversals,
 * `len(...)`, `list[i][j]`, and `extrude2d(...)` closing-vertex cleanup WITHOUT
 * ever corrupting surrounding parentheses like `bezier(reversed(_pts))`!
 */
function rewriteInlineListExprs(
  expr: string,
  scalars: Record<string, number>,
  lists: Record<string, TuplePoint[]>,
  insideExtrude2dPolygonArg = false,
): string {
  // First resolve scalar lookups `len(...)` and `pts[i][j]` outside strings
  const withScalars = replaceListScalarLookups(expr, lists);
  if (Object.keys(lists).length === 0 && !withScalars.includes('[')) return withScalars;

  let out = '';
  let i = 0;
  let inStr: '"' | "'" | null = null;
  let esc = false;

  while (i < withScalars.length) {
    const ch = withScalars[i]!;
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      out += ch;
      i++;
      continue;
    }

    const atWordBoundary = i === 0 || !/[A-Za-z0-9_]/.test(withScalars[i - 1]!);

    // Special-case `extrude2d(...)` so closing-vertex deduplication happens STRICTLY on
    // its polygon & `holes=[...]` arguments rather than mutating stored list variables!
    if (atWordBoundary && withScalars.slice(i, i + 9) === 'extrude2d' && !/[A-Za-z0-9_]/.test(withScalars[i + 9] ?? '')) {
      let ws = i + 9;
      while (ws < withScalars.length && /\s/.test(withScalars[ws]!)) ws++;
      if (withScalars[ws] === '(') {
        const close = findMatchingDelim(withScalars, ws);
        if (close > ws) {
          const innerArgs = withScalars.slice(ws + 1, close);
          const args = splitTopLevel(innerArgs, ',');
          const rewrittenArgs = args.map((rawArg, idx) => {
            const trimmed = rawArg.trim();
            if (idx === 0) {
              const leadWs = rawArg.slice(0, rawArg.indexOf(trimmed));
              const trailWs = rawArg.slice(rawArg.indexOf(trimmed) + trimmed.length);
              const ev = evalListConcatExpr(trimmed, scalars, lists);
              if (ev && ev.points.length > 0 && (ev.neededRewrite || hasExtrude2dDuplicates(ev.points))) {
                return `${leadWs}${formatPointsLiteral(dedupPolygonForExtrude2d(ev.points))}${trailWs}`;
              }
              return `${leadWs}${rewriteInlineListExprs(trimmed, scalars, lists, true)}${trailWs}`;
            }
            const holesM = /^(\s*holes\s*=\s*)\[([\s\S]*)\](\s*)$/.exec(rawArg);
            if (holesM) {
              const holeElems = splitTopLevel(holesM[2]!, ',').map((h) => {
                const ht = h.trim();
                if (!ht) return h;
                const ev = evalListConcatExpr(ht, scalars, lists);
                if (ev && ev.points.length > 0 && (ev.neededRewrite || hasExtrude2dDuplicates(ev.points))) {
                  return formatPointsLiteral(dedupPolygonForExtrude2d(ev.points));
                }
                return rewriteInlineListExprs(h, scalars, lists, true);
              });
              return `${holesM[1]}[${holeElems.join(', ')}]${holesM[3]}`;
            }
            return rewriteInlineListExprs(rawArg, scalars, lists, false);
          });
          out += `extrude2d(${rewrittenArgs.join(',')})`;
          i = close + 1;
          continue;
        }
      }
    }

    // Try scanning a list term or `+`-chain starting here
    if ((atWordBoundary && /[A-Za-z_]/.test(ch)) || ch === '[') {
      const first = parseListTermAt(withScalars, i, scalars, lists);
      if (first) {
        let cursor = first.endIdx;
        const terms: TuplePoint[][] = [first.points];
        let anyRewrite = first.needsSingleRewrite;

        while (true) {
          let ws = cursor;
          while (ws < withScalars.length && /\s/.test(withScalars[ws]!)) ws++;
          if (withScalars[ws] !== '+') break;
          const nextTerm = parseListTermAt(withScalars, ws + 1, scalars, lists);
          if (!nextTerm) break;
          terms.push(nextTerm.points);
          cursor = nextTerm.endIdx;
          anyRewrite = true;
        }

        // Combine terms checking consistent point dimensionality
        let dimOk = true;
        const combined: TuplePoint[] = [];
        let expectedDim: number | null = null;
        for (let ti = 0; ti < terms.length && dimOk; ti++) {
          const pts = terms[ti]!;
          for (let pi = 0; pi < pts.length; pi++) {
            const pt = pts[pi]!;
            if (expectedDim === null) expectedDim = pt.length;
            else if (pt.length !== expectedDim) {
              dimOk = false;
              break;
            }
            if (combined.length >= 8192) throw new Error('Expanded Sculta point list exceeds 8192 points.');
            combined.push(pt);
          }
        }

        if (dimOk && combined.length > 0 && (anyRewrite || (insideExtrude2dPolygonArg && hasExtrude2dDuplicates(combined)))) {
          const finalPts = insideExtrude2dPolygonArg ? dedupPolygonForExtrude2d(combined) : combined;
          out += formatPointsLiteral(finalPts);
          i = cursor;
          continue;
        }
      }
    }

    out += ch;
    i++;
  }

  return out;
}

function delimiterDelta(code: string): number {
  let depth = 0;
  let inStr: '"' | "'" | null = null;
  let esc = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
  }
  return depth;
}

/**
 * Joins multi-line parenthesized / bracketed calls (e.g. multi-line `extrude2d(\n...\n)`)
 * into single logical lines at the compile boundary so balanced delimiter scanning and
 * polygon seam/closing deduplication work identically to single-line calls.
 */
function joinLogicalLines(lines: string[]): string[] {
  const joined: string[] = [];
  let buf = '';
  let depth = 0;
  for (const rawLine of lines) {
    if (depth === 0) {
      const { code } = splitCodeAndComment(rawLine);
      const d = delimiterDelta(code);
      if (d > 0) {
        buf = code.trimEnd();
        depth = d;
      } else {
        joined.push(rawLine);
      }
      continue;
    }
    const { code, comment } = splitCodeAndComment(rawLine);
    const trimmed = code.trim();
    const d = delimiterDelta(code);
    depth = Math.max(0, depth + d);
    if (trimmed) {
      buf = `${buf} ${trimmed}`;
    }
    if (depth === 0) {
      joined.push(`${buf}${comment}`);
      buf = '';
    }
  }
  if (buf) joined.push(buf);
  return joined;
}

/**
 * Deterministically tracks scalar variables and point-list variables through a
 * Sculta-Pipe script at compile time and flattens Python-only list concatenations
 * (`_a + _b`), reversals (`_b[::-1]` / `reversed(_b)`), `for p in _list`, `len(_list)`,
 * and `_pts[i][j]` into Sculta v0.4.6-native literal point arrays and numbers.
 */
export function flattenScultaListExpressions(script: string): string {
  const lines = joinLogicalLines(script.split(/\r?\n/));
  const scalars: Record<string, number> = Object.create(null);
  const lists: Record<string, TuplePoint[]> = Object.create(null);
  const out: string[] = [];

  for (const rawLine of lines) {
    const { code, comment } = splitCodeAndComment(rawLine);
    const trimmed = code.trim();
    if (!trimmed) {
      out.push(rawLine);
      continue;
    }

    // Check top-level assignment `ident = rhs` (excluding `==`)
    const assignMatch = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?!=)([\s\S]+)$/.exec(code);
    if (assignMatch) {
      const indent = assignMatch[1]!;
      const varName = assignMatch[2]!;
      const rhs = assignMatch[3]!.trimEnd();

      // 1. Try pure scalar evaluation (tracks W, D, H, _rx, _z0, len(_pts), _pts[-1][1], etc.)
      const scalarVal = evalSafeNumericExpr(rhs, scalars, lists);
      if (scalarVal !== null) {
        delete lists[varName];
        scalars[varName] = scalarVal;
        if (/\blen\s*\(/.test(rhs) || /\[\s*-?\d+\s*\]\s*\[\s*\d+\s*\]/.test(rhs)) {
          out.push(`${indent}${varName} = ${r1(scalarVal)}${comment ? ' ' + comment : ''}`);
        } else {
          out.push(rawLine);
        }
        continue;
      }

      // 2. Try point-list / comprehension / concatenation evaluation
      const listEval = evalListConcatExpr(rhs, scalars, lists);
      if (listEval && listEval.points.length > 0) {
        delete scalars[varName];
        // Store the EXACT unmodified point list (preserving closing vertices for len/indexing)
        lists[varName] = listEval.points;
        if (listEval.neededRewrite) {
          out.push(
            `${indent}${varName} = ${formatPointsLiteral(listEval.points)}${comment ? ' ' + comment : ''}`,
          );
        } else {
          out.push(rawLine);
        }
        continue;
      }

      // 3. Rewrite inline list expressions inside function calls (`bezier(reversed(_pts))`, `extrude2d(...)`, etc.)
      const inlineFixed = rewriteInlineListExprs(rhs, scalars, lists);
      delete scalars[varName];
      delete lists[varName];
      if (inlineFixed !== rhs) {
        out.push(`${indent}${varName} = ${inlineFixed}${comment ? ' ' + comment : ''}`);
      } else {
        out.push(rawLine);
      }
      continue;
    }

    // Non-assignment line (e.g. expression or call): rewrite any inline list expressions
    const inlineFixed = rewriteInlineListExprs(code, scalars, lists);
    if (inlineFixed !== code) {
      out.push(`${inlineFixed}${comment}`);
    } else {
      out.push(rawLine);
    }
  }

  return out.join('\n');
}

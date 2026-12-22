// apps/design-build-editor/src/features/sculta/sculta-list-flatten.ts
// Deterministic, sandbox-safe (zero eval / Function) pre-compiler for Sculta-Pipe v0.4.6.
//
// Sculta-Pipe v0.4.6 does NOT natively support Python list concatenation (`_a + _b`),
// list reversal (`_b[::-1]` / `reversed(_b)`), `for p in _list`, `len(_list)`, or
// tuple indexing (`_pts[0][0]`) — throwing `arithmetic: expected number` or parser
// errors when LLMs build curved arches, scalloped walls, or sweeping canopy ribs.
//
// This module tracks scalar constants and point-list variables line-by-line and
// deterministically flattens unsupported list expressions into native Sculta-Pipe
// literal point arrays `[(x0, y0), (x1, y1), ...]`, removing consecutive duplicates.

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
    s = s.replace(/\blen\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g, (m, name: string) => {
      const arr = listEnv[name];
      return arr ? String(arr.length) : m;
    });
    s = s.replace(
      /\b([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*(-?\d+)\s*\]\s*\[\s*(\d+)\s*\]/g,
      (m, name: string, idxStr: string, coordStr: string) => {
        const arr = listEnv[name];
        if (!arr || arr.length === 0) return m;
        let idx = Number(idxStr);
        if (idx < 0) idx += arr.length;
        const pt = arr[idx];
        const coord = Number(coordStr);
        if (!pt || coord < 0 || coord >= pt.length) return m;
        return String(pt[coord]!);
      },
    );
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
    // Number literal
    const numMatch = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(pos));
    if (numMatch) {
      pos += numMatch[0].length;
      const val = Number(numMatch[0]);
      return Number.isFinite(val) ? val : null;
    }
    // Identifier or function call
    const idMatch = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(pos));
    if (idMatch) {
      const name = idMatch[0];
      pos += name.length;
      skipWs();
      if (s[pos] === '(') {
        const fn = MATH_FUNCS[name];
        if (!fn) return null;
        pos++; // '('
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

  // 1. Reversed variable: `reversed(_a)`, `list(reversed(_a))`, or `_a[::-1]`
  const revFn = /^(?:list\s*\(\s*)?reversed\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*\)?$/.exec(atom);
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

      // `var in range(...)`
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

      // `p in _known_list` (with `p[0]`, `p[1]`, `p[2]`)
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

  for (const atom of atoms) {
    const pts = evalSingleListAtom(atom, scalars, lists);
    if (!pts) return null;
    for (const pt of pts) {
      if (expectedDim === null) expectedDim = pt.length;
      else if (pt.length !== expectedDim) return null;
      // Remove consecutive duplicate points (common at seam of `[...] + [arc]`)
      const prev = combined[combined.length - 1];
      if (
        prev &&
        prev.length === pt.length &&
        prev.every((v, idx) => Math.abs(v - pt[idx]!) < 0.05)
      ) {
        continue;
      }
      combined.push(pt);
    }
  }

  // Also strip closing duplicate if last point equals first point on a 2D polygon (>= 4 pts)
  if (
    combined.length >= 4 &&
    expectedDim === 2 &&
    Math.abs(combined[0]![0] - combined[combined.length - 1]![0]) < 0.05 &&
    Math.abs(combined[0]![1] - combined[combined.length - 1]![1]) < 0.05
  ) {
    combined.pop();
  }

  return {
    points: combined,
    neededRewrite: isConcat || hasUnsupportedAtom,
  };
}

function formatPointsLiteral(pts: TuplePoint[]): string {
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
 * Deterministically tracks scalar variables and point-list variables through a
 * Sculta-Pipe script and flattens Python-only list concatenations (`_a + _b`),
 * reversals (`_b[::-1]` / `reversed(_b)`), `for p in _list`, `len(_list)`, and
 * `_pts[i][j]` into Sculta v0.4.6-native literal point arrays and numbers.
 */
export function flattenScultaListExpressions(script: string): string {
  const lines = script.split(/\r?\n/);
  const scalars: Record<string, number> = {};
  const lists: Record<string, TuplePoint[]> = {};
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
      let rhs = assignMatch[3]!.trimEnd();

      // 1. Try pure scalar evaluation (tracks W, D, H, _rx, _z0, len(_pts), etc.)
      const scalarVal = evalSafeNumericExpr(rhs, scalars, lists);
      if (scalarVal !== null) {
        scalars[varName] = scalarVal;
        // Rewrite only if rhs used len(...) or var[idx][coord] which Sculta rejects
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

      // 3. Rewrite inline list concatenations inside function call arguments:
      //    e.g. `extrude2d(_outer + _inner, -35, 35)` or `tube(_a + _b[::-1], r=18)`
      const inlineFixed = rewriteInlineListExprs(rhs, scalars, lists);
      if (inlineFixed !== rhs) {
        out.push(`${indent}${varName} = ${inlineFixed}${comment ? ' ' + comment : ''}`);
      } else {
        out.push(rawLine);
      }
      continue;
    }

    // Non-assignment line (e.g. expression or call): rewrite any inline list concats
    const inlineFixed = rewriteInlineListExprs(code, scalars, lists);
    if (inlineFixed !== code) {
      out.push(`${inlineFixed}${comment}`);
    } else {
      out.push(rawLine);
    }
  }

  return out.join('\n');
}

/**
 * Rewrites inline `_a + _b`, `_b[::-1]`, `reversed(_b)`, `len(_a)`, and `_a[i][j]`
 * inside function arguments (e.g., `extrude2d(_outer + _inner, -35, 35)`).
 */
function rewriteInlineListExprs(
  expr: string,
  scalars: Record<string, number>,
  lists: Record<string, TuplePoint[]>,
): string {
  if (Object.keys(lists).length === 0) return expr;

  let result = expr;

  // Replace `len(knownList)` with integer count
  result = result.replace(/\blen\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g, (m, name: string) =>
    lists[name] ? String(lists[name]!.length) : m,
  );

  // Replace `knownList[i][j]` with literal coordinate number
  result = result.replace(
    /\b([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*(-?\d+)\s*\]\s*\[\s*(\d+)\s*\]/g,
    (m, name: string, idxStr: string, coordStr: string) => {
      const arr = lists[name];
      if (!arr || arr.length === 0) return m;
      let idx = Number(idxStr);
      if (idx < 0) idx += arr.length;
      const pt = arr[idx];
      const ci = Number(coordStr);
      if (!pt || ci < 0 || ci >= pt.length) return m;
      return String(r1(pt[ci]!));
    },
  );

  // Replace inline `extrude2d(...)`, `tube(...)`, `bezier(...)`, `nurbs(...)`, `sweep(...)`, `loft(...)`
  // first/argument list concats like `(_outer + _inner, ...)` or `holes=[_a + _b]`
  const listTermRe =
    /(?:(?:list\s*\(\s*)?reversed\s*\(\s*[A-Za-z_]\w*\s*\)\s*\)?|[A-Za-z_]\w*\s*\[\s*::\s*-1\s*\]|[A-Za-z_]\w*)(?:\s*\+\s*(?:(?:list\s*\(\s*)?reversed\s*\(\s*[A-Za-z_]\w*\s*\)\s*\)?|[A-Za-z_]\w*\s*\[\s*::\s*-1\s*\]|[A-Za-z_]\w*))+/g;
  result = result.replace(listTermRe, (m) => {
    const ev = evalListConcatExpr(m, scalars, lists);
    if (ev && ev.points.length > 0 && ev.neededRewrite) {
      return formatPointsLiteral(ev.points);
    }
    return m;
  });

  // Also replace standalone `reversed(_x)` or `_x[::-1]` for known lists
  result = result.replace(
    /(?:list\s*\(\s*)?reversed\s*\(\s*([A-Za-z_]\w*)\s*\)\s*\)?|\b([A-Za-z_]\w*)\s*\[\s*::\s*-1\s*\]/g,
    (m, n1?: string, n2?: string) => {
      const name = n1 ?? n2;
      if (!name || !lists[name]) return m;
      return formatPointsLiteral([...lists[name]!].reverse());
    },
  );

  return result;
}

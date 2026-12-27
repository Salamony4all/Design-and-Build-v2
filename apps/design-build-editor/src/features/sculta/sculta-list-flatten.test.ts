import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evalSafeNumericExpr, flattenScultaListExpressions } from './sculta-list-flatten';
import { normalizeDesignCheckResult, sanitizeScultaPipeCode } from './booth-progressive';

describe('sculta-list-flatten & deterministic pre-compiler', () => {
  it('evaluates safe scalar math expressions with variables, sin/cos, and pi', () => {
    expect(evalSafeNumericExpr('-W/2 + 120', { W: 7000 })).toBe(-3380);
    expect(evalSafeNumericExpr('round(950 * cos(pi) + 2400 * sin(pi/2))', {})).toBe(1450);
    expect(evalSafeNumericExpr('sqrt(900) + abs(-15)', {})).toBe(45);
  });

  it('flattens arched wall & sweeping wave canopy list concatenations (_outer + _inner) into Sculta-native literals', () => {
    const raw = `
units("mm")
W = 7000
D = 7000
H = 4800

_ao = [(-950,0),(950,0),(950,2400)] + [(950*cos(pi*i/8), 2400+650*sin(pi*i/8)) for i in range(9)] + [(-950,2400)]
_ai = [(-650,0),(-650,2300)] + [(-650*cos(pi*i/8), 2300+450*sin(pi*i/8)) for i in range(9)] + [(650,2300),(650,0)]
w1_arch = extrude2d(_ao, -180, 180, holes=[_ai]) | rot(90, 0, 0) | align(z, min, 120)

_outer = [(-2200 + 4400*i/8, 2600 + 600*sin(pi*i/8)) for i in range(9)]
_inner = [(-2200 + 4400*i/8, 2380 + 600*sin(pi*i/8)) for i in range(9)]
ovh_rib = extrude2d(_outer + _inner[::-1], -35, 35) | rot(90, 0, 0)
`.trim();

    const editable = sanitizeScultaPipeCode(raw);
    expect(editable).toContain('_outer + _inner[::-1]');
    const flattened = flattenScultaListExpressions(editable);
    // Zero remaining Python `+` list concatenation or `[::-1]` slices!
    expect(flattened).not.toContain('] + [');
    expect(flattened).not.toContain('_outer + _inner');
    expect(flattened).not.toContain('[::-1]');
    expect(flattened).toContain('_ao = [(-950,0),(950,0),(950,2400)');
    expect(flattened).toContain('ovh_rib = extrude2d([(-2200,2600)');
  });

  it('flattens `for p in _list`, `len(_pts)`, and `_pts[i][j]` tuple indexing cleanly', () => {
    const raw = `
_base = [(0, 0), (1000, 0), (1000, 500), (0, 500)]
_shifted = [(p[0] + 200, p[1] + 50) for p in _base]
_n = len(_shifted)
_x0 = _shifted[0][0] + 10
p = extrude2d(_shifted, 100)
`.trim();
    const out = flattenScultaListExpressions(raw);
    expect(out).toContain('_shifted = [(200,50),(1200,50),(1200,550),(200,550)]');
    expect(out).toContain('_n = 4');
    expect(out).toContain('_x0 = 210');
  });

  it('retains repeated seam and closing vertices for indexing and only removes them at the polygon boundary', () => {
    const out = flattenScultaListExpressions(`pts = [(0,0),(15,0)] + [(15,0),(15,15),(0,0)]
n = len(pts)
y = pts[-1][1]
seam = pts[2][1]
plate = extrude2d(pts,5,holes=[pts])`);
    expect(out).toContain('pts = [(0,0),(15,0),(15,0),(15,15),(0,0)]');
    expect(out).toContain('n = 5\ny = 0\nseam = 0');
    expect(out).toContain('plate = extrude2d([(0,0),(15,0),(15,15)],5,holes=[[(0,0),(15,0),(15,15)]])');
    expect(flattenScultaListExpressions('a = extrude2d([(0,0),(5,0),(5,5),(0,0)],3)'))
      .toBe('a = extrude2d([(0,0),(5,0),(5,5)],3)');
  });

  it('retains a closing point and nested delimiters without rewriting strings or comments', () => {
    const out = flattenScultaListExpressions(`pts = [(0,0),(15,0),(15,15),(0,0)]
n = len(pts)
y = pts[-1][1]
r = bezier(reversed(pts)) # len(pts)
t = "len(pts) # bezier(reversed(pts))"
c = path(bezier(list(reversed(pts))),pts[-2][1])`);
    expect(out).toContain('n = 4\ny = 0');
    expect(out).toContain('r = bezier([(0,0),(15,15),(15,0),(0,0)]) # len(pts)');
    expect(out).toContain('t = "len(pts) # bezier(reversed(pts))"');
    expect(out).toContain('c = path(bezier([(0,0),(15,15),(15,0),(0,0)]),15)');
  });

  it('does not resolve stale values after an unknown assignment or a type change', () => {
    expect(flattenScultaListExpressions('pts = [(1,2)]\npts = 4\nn = len(pts)')).toContain('n = len(pts)');
    expect(flattenScultaListExpressions('pts = [(1,2)]\npts = userCall()\nn = len(pts)')).toContain('n = len(pts)');
  });

  it('joins multi-line extrude2d calls and strips seam/closing vertices identically to single-line', () => {
    const multi = [
      '_outer = [(0,0),(15,0)]',
      '_inner = [(15,0),(15,15),(0,0)]',
      'plate = extrude2d(',
      '  _outer + _inner, # outer contour',
      '  -10,',
      '  10',
      ')',
    ].join('\n');
    const out = flattenScultaListExpressions(multi);
    expect(out).toContain('plate = extrude2d( [(0,0),(15,0),(15,15)], -10, 10 )');
    expect(out).not.toContain('_outer + _inner');
  });

  const worker = resolve(process.cwd(), '../../tools/sculta-worker');
  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))('compiles flattened arched portal + sweeping wave canopy rib live on sculta-worker v0.4.6 (watertight!)', async () => {
    const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);

    const llmRibCanopyScript = `
units("mm")
W = 7000
D = 7000
H = 4800

floor_slab = box(W, D, 120) | align(z, min, 0) | color(0.84, 0.80, 0.72)

_ao = [(-950,0),(-950,2400)] + [(-950*cos(pi*i/12), 2400+650*sin(pi*i/12)) for i in range(13)] + [(950,2400),(950,0),(650,0),(650,2300)] + [(650*cos(pi*i/12), 2300+450*sin(pi*i/12)) for i in range(13)] + [(-650,2300),(-650,0)]
w1_arch = extrude2d(_ao, -180, 180) | rot(90, 0, 0) | move(0, 2600, 0) | align(z, min, 120)

_outer = [(-2200 + 4400*i/12, 3200 + 550*sin(pi*i/12)) for i in range(13)]
_inner = [(-2200 + 4400*i/12, 2980 + 550*sin(pi*i/12)) for i in range(13)]
ovh_rib = extrude2d(_outer + _inner[::-1], -35, 35) | rot(90, 0, 0) | move(0, 0, 0)
`.trim();

    const sanitized = flattenScultaListExpressions(sanitizeScultaPipeCode(llmRibCanopyScript));
    const data = await compileScultaAssembly({ code: sanitized, includeGlb: true, includeStep: true, includePng: false });
    expect(data.ok, data.error).toBe(true);
    expect(data.parts?.length).toBe(3);
    for (const p of data.parts ?? []) {
      expect(p.invariants?.watertight).toBe(true);
    }
  });
});

describe('Design Check deterministic pass gate', () => {
  it('blocks false pass when floating parts, high clashes, or missing features exist', () => {
    // AI generously says passed:true & score:88, but 1 floating part remains -> MUST NOT PASS!
    const blockedFloat = normalizeDesignCheckResult(
      {
        score: 88,
        passed: true,
        verdict: 'Looks good',
        matchedFeatures: ['floor_slab'],
        missingFeatures: [],
        geometryFixes: [],
        nextDevelopmentBrief: '',
      },
      { round: 1, partCount: 8, clashCount: 0, floatingCount: 1, modelUsed: 'gemini-4-hydrogen' },
    );
    expect(blockedFloat.passed).toBe(false);

    const blockedClash = normalizeDesignCheckResult(
      {
        score: 89,
        passed: true,
        verdict: 'Faithful 1:1 silhouette with clean structural seating.',
        matchedFeatures: ['floor_slab', 'ovh_canopy', 'w1_back_wall'],
        missingFeatures: [],
        geometryFixes: [],
        nextDevelopmentBrief: '',
      },
      { round: 2, partCount: 24, clashCount: 1, floatingCount: 0, modelUsed: 'gemini-4-hydrogen' },
    );
    expect(blockedClash).toMatchObject({ score: 89, visualPassed: true, fabricationReady: false, passed: false });
    const cleanPass = normalizeDesignCheckResult(
      { ...blockedClash, passed: true },
      { round: 3, partCount: 24, clashCount: 0, floatingCount: 0, modelUsed: 'gemini-4-hydrogen' },
    );
    expect(cleanPass).toMatchObject({ score: 89, visualPassed: true, fabricationReady: true, passed: true });
  });
});

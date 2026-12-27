import { describe, expect, it } from 'vitest';
import {
  boothPartTransform,
  editBoothPartInScript,
  extractEditableBoothCurves,
  findPartAssignmentSpan,
  previewBoothTransform,
  resolveBoothEditParts,
  stretchBoothEnvelopeInScript,
  tryEditBoothPartInScript,
  tryStretchBoothEnvelopeInScript,
  updateBoothCurvePoint,
} from './booth-geometry-edit';

const SAMPLE_BOOTH_SCRIPT = `
W = 6000
D = 4800
H = 3400

_plinth_pts = [(-3000, -2400), (3000, -2400), (3000, 2400), (-3000, 2400)]
# @part floor_slab mat=TRAVERTINE_STONE
floor_slab = extrude2d(_plinth_pts, 120) | color(0.84, 0.80, 0.72)

# @part counter_body mat=VENETIAN_PLASTER
counter_body = box(1800, 700, 1050) | move(0, 600, 120) | color(0.86, 0.82, 0.75)

_arch_curve = bezier([(-1200, -2000, 120), (-1200, -2000, 2600), (1200, -2000, 2600), (1200, -2000, 120)], 24)
# @part arch_led mat=LED_WARM_2700K
arch_led = tube(_arch_curve, 18) | color(1.0, 0.92, 0.76) | mat(roughness=0.1)
`.trim();

describe('booth-geometry-edit', () => {
  it('sizes and turns one half of a shared sculpted mesh while leaving the sibling and source unchanged', () => {
    const script = [
      '_source = load("shell.glb") | remesh(voxel_size=16)',
      'roof = _source | bisect(normal=(0,0,-1), offset=-100)',
      'base = _source | bisect(normal=(0,0,1), offset=100)',
    ].join('\n');
    const roof = {
      instanceId: 'roof', scriptTarget: 'roof', partTag: 'P1', materialCode: 'plaster',
      bboxMinMm: [-140, 100, 100] as [number, number, number],
      bboxMaxMm: [260, 300, 250] as [number, number, number],
    };
    const transform = boothPartTransform(roof, [800, 100, 300], [10, -20, 35], 90);
    const edited = tryEditBoothPartInScript(script, roof.scriptTarget, transform);
    expect(edited.ok).toBe(true);
    expect(edited.script).toEqual(script.replace(
      'offset=-100)',
      'offset=-100) | move(-60, -200, -100) | scale(2, 0.5, 2) | rot(0, 0, 90) | move(60, 200, 100) | move(10, -20, 35)',
    ));
    const preview = previewBoothTransform(roof, transform);
    expect(preview.bboxMinMm.map(Math.round)).toEqual([20, -220, 135]);
    expect(preview.bboxMaxMm.map(Math.round)).toEqual([120, 580, 435]);
    expect(tryEditBoothPartInScript(script, 'roof', { scale: [0, 1, 1] }).ok).toBe(false);
    expect(tryEditBoothPartInScript(script, 'roof', { rotateDeg: NaN }).ok).toBe(false);
    expect(tryEditBoothPartInScript(script, 'base', { deletePart: true }).script).toBe(script.slice(0, script.indexOf('base =')));
  });

  it('freezes cut operands without changing neighbours, quoted labels or comments', () => {
    const profile = 'extrude2d([(0,0),(500,0),(500,100),(0,100)],0,800)';
    const source = [
      `wall = ${profile}`,
      'counter = box(700,400,500) | cut(wall) | group("wall") # wall',
      'shelf = box(600,200,50) | cut( wall )',
    ].join('\n');
    const moved = tryEditBoothPartInScript(source, 'wall', { moveMm: [100, 0, 0] });
    expect(moved.ok).toBe(true);
    expect(moved.script).toEqual([
      `wall = ${profile} | move(100, 0, 0)`,
      `_saved_cut_0 = ${profile}`,
      'counter = box(700,400,500) | cut(_saved_cut_0) | group("wall") # wall',
      'shelf = box(600,200,50) | cut( _saved_cut_0 )',
    ].join('\n'));
    expect(extractEditableBoothCurves(moved.script)).toHaveLength(1);
    const deleted = tryEditBoothPartInScript(source, 'wall', { deletePart: true });
    expect(deleted.script).toBe(moved.script.slice(moved.script.indexOf('\n') + 1));
    const reshape = updateBoothCurvePoint(source, extractEditableBoothCurves(source)[0]!, 0, [-200, 0]);
    expect(reshape).toContain('wall = extrude2d([(-200, 0)');
    expect(reshape).toContain(`_saved_cut_0 = ${profile}`);
    expect(tryEditBoothPartInScript(source + '\nalias = wall', 'wall', { deletePart: true }).ok).toBe(false);
  });

  const ribs = '# @part rib_0 | role=rib\nrib_0 = box(40, 60, 2400)\n' +
    '# @part rib_1 | role=rib\nrib_1 = box(40, 60, 2400) | move(500, 0, 0)';
  it('moves, stretches and deletes just one numbered rib even when both share the same balloon', () => {
    const parts = resolveBoothEditParts({
      parts: [],
      instances: ['rib_0', 'rib_1'].map((name, i) => ({
        instanceId: name, scriptTarget: name, baseName: 'rib', partTag: 'P01', materialCode: 'OAK',
        group: 'assembly', bboxMinMm: [i * 500, 0, 0], bboxMaxMm: [i * 500 + 40, 60, 2400],
        sizeMm: [40, 60, 2400], watertight: true, supported: true,
      })),
    });
    expect(parts.map(p => p.instanceId)).toEqual(['rib_0', 'rib_1']);
    const target = parts[1]!.scriptTarget;
    const moved = tryEditBoothPartInScript(ribs, target, { moveMm: [20, 0, 0] });
    expect(moved).toEqual({ ok: true, script: ribs + ' | move(20, 0, 0)' });
    const staged = previewBoothTransform(parts[1]!, { moveMm: [20, 0, 0] });
    expect(staged.bboxMinMm).toEqual([520, 0, 0]);
    expect(previewBoothTransform(staged, { scale: [2, 1, 1], pivotMm: [540, 30, 1200] }))
      .toMatchObject({ bboxMinMm: [500, 0, 0], bboxMaxMm: [580, 60, 2400] });
    expect(parts[1]!.bboxMinMm).toEqual([500, 0, 0]);
    const scaled = tryEditBoothPartInScript(ribs, target, { scale: [1, 1.5, 1] });
    expect(scaled.script).toBe(ribs + ' | scale(1, 1.5, 1)');
    const deleted = tryEditBoothPartInScript(ribs, target, { deletePart: true });
    expect(deleted.script).toBe(ribs.split('# @part rib_1')[0]);
  });

  it('renders duplicate script targets as read-only while preserving their separate bounds and IDs', () => {
    const rows = resolveBoothEditParts({
      parts: [],
      instances: ['rib', 'rib#2'].map((name, i) => ({
        instanceId: name, scriptTarget: 'rib', baseName: 'rib', partTag: 'P01', materialCode: 'OAK',
        group: 'assembly', bboxMinMm: [i * 500, 0, 0], bboxMaxMm: [i * 500 + 40, 60, 2400],
        sizeMm: [40, 60, 2400], watertight: true, supported: true,
      })),
    });
    expect(rows.map(p => p.instanceId)).toEqual(['rib', 'rib#2']);
    const source = 'rib = box(40, 60, 2400)';
    for (const row of rows) expect(tryEditBoothPartInScript(source, row.scriptTarget, { deletePart: true }))
      .toMatchObject({ ok: false, script: source });
  });

  it('rejects missing, grouped, repeated and indirectly shared targets without changing the script', () => {
    const errors = [
      [ribs, 'rib'], [ribs + '\nrib_1 = box(40,60,2)', 'rib_1'],
      [ribs + '\nmirror = rib_0 | move(10, 0, 0)', 'rib_0'],
      ['panel = box(10, 20, 30) | mat(\n name = "oak"\n)', 'name'],
      [ribs, ''],
    ] as const;
    for (const [script, target] of errors) {
      expect(tryEditBoothPartInScript(script, target, { moveMm: [100, 0, 0] }))
        .toMatchObject({ ok: false, script, error: expect.any(String) });
    }
    const whole = tryStretchBoothEnvelopeInScript(ribs, ['rib_0', 'rib_1', 'rib_2'], 2, 1, 1);
    expect(whole).toMatchObject({ ok: false, script: ribs, editedCount: 0, skippedTargets: ['rib_2'] });
  });

  it('appends a move after multiline geometry while preserving inline annotations and quoted hashes', () => {
    const script = 'rib_1 = box(\n 40, # thickness\n 60, 2400\n) | group("a#b") # output';
    const edit = tryEditBoothPartInScript(script, 'rib_1', { moveMm: [10, 0, 0] });
    expect(edit.script).toBe(script.replace(' # output', ' | move(10, 0, 0) # output'));
  });

  it('finds multi-line and single-line part assignment spans accurately', () => {
    const span = findPartAssignmentSpan(SAMPLE_BOOTH_SCRIPT, 'counter_body');
    expect(span).not.toBeNull();
    const slice = SAMPLE_BOOTH_SCRIPT.slice(span!.start, span!.end);
    expect(slice).toContain('counter_body = box(1800, 700, 1050)');
  });

  it('moves, center-pivot scales, and deletes parts (including # @part annotation)', () => {
    const moved = editBoothPartInScript(SAMPLE_BOOTH_SCRIPT, 'counter_body', {
      moveMm: [250, -100, 0],
    });
    expect(moved).toContain('| move(250, -100, 0)');

    const scaled = editBoothPartInScript(SAMPLE_BOOTH_SCRIPT, 'counter_body', {
      scale: [1.25, 1, 1.1],
      pivotMm: [0, 600, 645],
    });
    expect(scaled).toContain('move(0, -600, -645) | scale(1.25, 1, 1.1) | move(0, 600, 645)');

    const deleted = editBoothPartInScript(SAMPLE_BOOTH_SCRIPT, 'counter_body', {
      deletePart: true,
    });
    expect(deleted).not.toContain('counter_body');
    expect(deleted).not.toContain('# @part counter_body');
    expect(deleted).toContain('floor_slab');
    expect(deleted).toContain('arch_led');
  });

  it('stretches booth envelope cleanly without double-scaling top-level W/D/H constants', () => {
    const stretched = stretchBoothEnvelopeInScript(
      SAMPLE_BOOTH_SCRIPT,
      ['floor_slab', 'counter_body', 'arch_led'],
      1.2,
      1,
      1.15,
    );
    // W/D/H constants stay untouched so parametric box(W,D,H) expressions are not scaled twice
    expect(stretched).toContain('W = 6000');
    expect(stretched).toContain('H = 3400');
    // Every part receives exact uniform scale around origin
    expect(stretched).toContain('floor_slab = extrude2d(_plinth_pts, 120) | color(0.84, 0.80, 0.72) | scale(1.2, 1, 1.15)');
    expect(stretched).toContain('counter_body = box(1800, 700, 1050) | move(0, 600, 120) | color(0.86, 0.82, 0.75) | scale(1.2, 1, 1.15)');
  });

  it('extracts and drags both 2D polygon vertices and 3D bezier/tube curve control points', () => {
    const curves = extractEditableBoothCurves(SAMPLE_BOOTH_SCRIPT);
    expect(curves.length).toBe(2);

    const poly2d = curves.find((c) => c.kind === 'polygon2d');
    const curve3d = curves.find((c) => c.kind === 'curve3d');
    expect(poly2d).toBeDefined();
    expect(poly2d!.points).toHaveLength(4);
    expect(curve3d).toBeDefined();
    expect(curve3d!.points).toHaveLength(4);
    expect(curve3d!.label).toContain('bezier');

    // Drag vertex #1 on 2D plinth polygon
    const updatedPoly = updateBoothCurvePoint(SAMPLE_BOOTH_SCRIPT, poly2d!, 1, [3450, -2400]);
    expect(updatedPoly).toContain('(3450, -2400)');

    // Drag peak control point #2 on 3D bezier arch curve upward by +400 mm
    const updatedArch = updateBoothCurvePoint(SAMPLE_BOOTH_SCRIPT, curve3d!, 2, [1200, -2000, 3000]);
    expect(updatedArch).toContain('(1200, -2000, 3000)');
  });

  it('compiles an edited booth script (dragged bezier point + stretched envelope) live in sculta-worker when running', async () => {
    let workerUp = false;
    try {
      const h = await fetch('http://127.0.0.1:8788/health', { signal: AbortSignal.timeout(1500) });
      workerUp = h.ok;
    } catch {
      workerUp = false;
    }
    if (!workerUp) return;

    const curves = extractEditableBoothCurves(SAMPLE_BOOTH_SCRIPT);
    const curve3d = curves.find((c) => c.kind === 'curve3d')!;
    const bent = updateBoothCurvePoint(SAMPLE_BOOTH_SCRIPT, curve3d, 2, [1500, -2000, 2900]);
    const edited = stretchBoothEnvelopeInScript(bent, ['floor_slab', 'counter_body', 'arch_led'], 1.15, 1, 1);

    const res = await fetch('http://127.0.0.1:8788/v1/compile-assembly', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: edited,
        includeGlb: true,
        includeStep: true,
        includePng: false,
      }),
    });
    expect(res.ok).toBe(true);
    const data = (await res.json()) as {
      ok?: boolean;
      glbBase64?: string;
      stepBase64?: string;
      parts?: Array<{ name: string; invariants?: { bbox_min?: number[]; bbox_max?: number[]; size?: number[] } }>;
    };
    expect(data.ok).toBe(true);
    expect(data.glbBase64?.length).toBeGreaterThan(200);
    expect(data.stepBase64?.length).toBeGreaterThan(200);
    const slab = data.parts?.find((p) => p.name === 'floor_slab');
    expect(slab).toBeDefined();
    // 6000 mm * 1.15 = 6900 mm width!
    const widthMm =
      slab!.invariants?.size?.[0] ??
      ((slab!.invariants?.bbox_max?.[0] ?? 0) - (slab!.invariants?.bbox_min?.[0] ?? 0));
    expect(widthMm).toBeCloseTo(6900, -1);
  });
});

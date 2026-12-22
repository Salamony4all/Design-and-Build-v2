import { describe, expect, it } from 'vitest';
import {
  editBoothPartInScript,
  extractEditableBoothCurves,
  findPartAssignmentSpan,
  stretchBoothEnvelopeInScript,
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

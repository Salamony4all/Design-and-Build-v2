import { describe, expect, it } from 'vitest';
import { structureCad, type StructureDesign } from './structure-cad';

function boundsOf(paths: [number, number][][]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const poly of paths) {
    for (const [x, y] of poly) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, maxX, minY, maxY };
}

describe('structureCad', () => {
  it('generates deterministic scripts for fixed canopy and shell parameter sets', () => {
    const canopyDesign: StructureDesign = {
      kind: 'canopy',
      params: { W: 4200, D: 1800, H: 2800, T: 50, WAVE: 260, PEAK: 60, RADIUS: 420, LED: 1, RIBS: 10, SUPPORT: 2, rib5: -40 },
    };
    const shellDesign: StructureDesign = {
      kind: 'shell',
      params: { W: 3600, D: 1600, H: 2700, T: 220, WAVE: 240, PEAK: 50, RADIUS: 400, LED: 1, OCULUS: 360 },
    };

    const canopyA = structureCad(canopyDesign);
    const canopyB = structureCad(canopyDesign);
    expect(canopyA.script).toBe(canopyB.script);
    expect(canopyA.params).toEqual(canopyB.params);
    expect(canopyA.script).toContain('units("mm")');
    expect(canopyA.script).toContain('rail_0 = ');
    expect(canopyA.script).toContain('left_post_0 = ');
    expect(canopyA.script).toContain('right_post_0 = ');
    expect(canopyA.script).toContain('rib_9 = ');
    expect(canopyA.script).toContain('led_9 = ');

    const shellA = structureCad(shellDesign, 12);
    const shellB = structureCad(shellDesign, 12);
    expect(shellA.script).toBe(shellB.script);
    expect(shellA.params).toEqual(shellB.params);
    expect(shellA.script).toContain('_front_trim = ');
    expect(shellA.script).toContain('_skylight = cyl(180,2740)');
    expect(shellA.script).toContain('continuous_shell = ');
    expect(shellA.script).toContain(' | intersect(_front_trim) | cut(_skylight)');
    expect(shellA.script).toContain('cove_led = ');
  });

  it('resolves defaults and clamps out-of-range parameters cleanly', () => {
    const canopyDefaults = structureCad({ kind: 'canopy', params: {} });
    expect(canopyDefaults.params).toMatchObject({
      W: 4800,
      D: 2200,
      H: 3000,
      T: 48,
      WAVE: 320,
      PEAK: 55,
      RADIUS: 480,
      LED: 1,
      RIBS: 20,
      SUPPORT: 2,
    });
    expect(canopyDefaults.ribs).toHaveLength(20);

    const canopyClamped = structureCad({
      kind: 'canopy',
      params: { W: 100, D: 50, H: 100, T: 999, WAVE: 9999, PEAK: 200, RADIUS: 9999, LED: 5, RIBS: 999, SUPPORT: -3 },
    });
    expect(canopyClamped.params.W).toBe(800);
    expect(canopyClamped.params.D).toBe(300);
    expect(canopyClamped.params.H).toBe(650);
    expect(canopyClamped.params.T).toBe(75); // min(160, 800/6, 300/4, 650/6) = 75
    expect(canopyClamped.params.WAVE).toBe(Math.floor(650 * 0.32));
    expect(canopyClamped.params.PEAK).toBe(95);
    expect(canopyClamped.params.RADIUS).toBe(150); // min(1200, D/2)
    expect(canopyClamped.params.LED).toBe(1);
    expect(canopyClamped.params.RIBS).toBe(Math.floor((800 + 8) / (75 + 8)));
    expect(canopyClamped.params.SUPPORT).toBe(0);

    const shellDefaults = structureCad({ kind: 'shell', params: {} });
    expect(shellDefaults.params).toMatchObject({
      W: 4800,
      D: 2200,
      H: 3000,
      T: 260,
      WAVE: 220,
      PEAK: 55,
      RADIUS: 480,
      LED: 1,
      OCULUS: 0,
    });

    const shellClamped = structureCad({
      kind: 'shell',
      params: { W: 20000, D: 10000, H: 10000, T: 10, WAVE: -50, PEAK: 1, RADIUS: 5, LED: -1, OCULUS: 9999 },
    });
    expect(shellClamped.params.W).toBe(12000);
    expect(shellClamped.params.D).toBe(6000);
    expect(shellClamped.params.H).toBe(6000);
    expect(shellClamped.params.T).toBe(60);
    expect(shellClamped.params.WAVE).toBe(0);
    expect(shellClamped.params.PEAK).toBe(5);
    expect(shellClamped.params.RADIUS).toBe(40);
    expect(shellClamped.params.LED).toBe(0);
    expect(shellClamped.params.OCULUS).toBe(1800); // min(a*1.5, D*0.3) = 1800
  });

  it('produces accurate front/side/top 2D orthographic preview bounding boxes for canopy with rib offsets, rails, posts, and LED', () => {
    const W = 4000;
    const D = 1600;
    const H = 2800;
    const base = structureCad({
      kind: 'canopy',
      params: { W, D, H, T: 48, WAVE: 300, PEAK: 50, RADIUS: 400, RIBS: 8, SUPPORT: 2, LED: 1 },
    });

    const frontBox = boundsOf(base.paths.front);
    const sideBox = boundsOf(base.paths.side);
    const topBox = boundsOf(base.paths.top);

    expect(frontBox.minX).toBeCloseTo(0, 1);
    expect(frontBox.maxX).toBeCloseTo(W, 1);
    expect(frontBox.minY).toBeCloseTo(0, 1);
    expect(frontBox.maxY).toBeCloseTo(H, 1);

    expect(sideBox.minX).toBeCloseTo(0, 1);
    expect(sideBox.maxX).toBeCloseTo(D, 1);
    expect(sideBox.minY).toBeCloseTo(0, 1);
    expect(sideBox.maxY).toBeCloseTo(H, 1);

    expect(topBox.minX).toBeCloseTo(0, 1);
    expect(topBox.maxX).toBeCloseTo(W, 1);
    expect(topBox.minY).toBeCloseTo(0, 1);
    expect(topBox.maxY).toBeCloseTo(D, 1);

    // 2 rails + 4 posts + 8 ribs = 14 front/top paths; + 8 LED strips in side = 22 side paths
    expect(base.paths.front).toHaveLength(14);
    expect(base.paths.top).toHaveLength(14);
    expect(base.paths.side).toHaveLength(22);

    // Per-rib bow offset shifts the targeted rib's top Y while staying clamped within [min, max]
    const target = base.ribs[0];
    const raised = structureCad({
      kind: 'canopy',
      params: { W, D, H, T: 48, WAVE: 300, PEAK: 50, RADIUS: 400, RIBS: 8, SUPPORT: 2, LED: 0, rib1: target.max + 500 },
    });
    expect(raised.params.rib1).toBe(target.max);
    expect(raised.ribs[0].y).toBeLessThan(target.y);
    expect(raised.ribs[0].y).toBeCloseTo(0, 1);
    expect(raised.paths.side).toHaveLength(14); // LED off removes the 8 side LED paths
    expect(raised.script).not.toContain('led_0 = ');

    // SUPPORT=0 omits right posts; SUPPORT=1 omits left posts
    const leftOnly = structureCad({ kind: 'canopy', params: { W, D, H, RIBS: 6, SUPPORT: 0 } });
    expect(leftOnly.script).toContain('left_post_0');
    expect(leftOnly.script).not.toContain('right_post_0');
    const rightOnly = structureCad({ kind: 'canopy', params: { W, D, H, RIBS: 6, SUPPORT: 1 } });
    expect(rightOnly.script).not.toContain('left_post_0');
    expect(rightOnly.script).toContain('right_post_0');
  });

  it('produces accurate front/side/top 2D orthographic preview bounding boxes for shell with oculus skylight and cove LED', () => {
    const W = 4400;
    const D = 2000;
    const H = 2900;
    const oculus = 420;
    const out = structureCad({
      kind: 'shell',
      params: { W, D, H, T: 240, WAVE: 220, PEAK: 55, RADIUS: 440, LED: 1, OCULUS: oculus },
    });

    const frontBox = boundsOf(out.paths.front);
    const sideBox = boundsOf(out.paths.side);
    const topBox = boundsOf(out.paths.top);

    expect(frontBox.minX).toBeCloseTo(0, 1);
    expect(frontBox.maxX).toBeCloseTo(W, 1);
    expect(frontBox.minY).toBeCloseTo(0, 1);
    expect(frontBox.maxY).toBeCloseTo(H, 1);

    expect(sideBox.minX).toBeCloseTo(0, 1);
    expect(sideBox.maxX).toBeCloseTo(D, 1);
    expect(sideBox.minY).toBeCloseTo(0, 1);
    expect(sideBox.maxY).toBeCloseTo(H, 1);

    expect(topBox.minX).toBeCloseTo(0, 1);
    expect(topBox.maxX).toBeCloseTo(W, 1);
    expect(topBox.minY).toBeCloseTo(0, 1);
    expect(topBox.maxY).toBeCloseTo(D, 1);

    // Front has shell outline + cove LED; side has shell rect + cove LED rect; top has tapered silhouette + oculus circle
    expect(out.paths.front).toHaveLength(2);
    expect(out.paths.side).toHaveLength(2);
    expect(out.paths.top).toHaveLength(2);

    const oculusBox = boundsOf([out.paths.top[1]]);
    expect(oculusBox.maxX - oculusBox.minX).toBeCloseTo(oculus, 1);
    expect(oculusBox.maxY - oculusBox.minY).toBeCloseTo(oculus, 1);
    expect((oculusBox.minX + oculusBox.maxX) / 2).toBeCloseTo(W / 2, 1);
    expect((oculusBox.minY + oculusBox.maxY) / 2).toBeCloseTo(D * 0.31, 1);

    // Without LED or oculus, only the shell paths remain
    const plain = structureCad({
      kind: 'shell',
      params: { W, D, H, T: 240, WAVE: 0, LED: 0, OCULUS: 0 },
    });
    expect(plain.paths.front).toHaveLength(1);
    expect(plain.paths.side).toHaveLength(1);
    expect(plain.paths.top).toHaveLength(1);
    expect(plain.script).not.toContain('_front_trim');
    expect(plain.script).not.toContain('_skylight');
    expect(plain.script).not.toContain('cove_led');
  });

  it('supports continuous sweeping canopy ribs and integrated raised platform with toe-kick LED', () => {
    const sweeping = structureCad({
      kind: 'canopy',
      supportStyle: 'sweeping_ribs',
      platformHeightMm: 100,
      platformLed: true,
      params: { W: 4400, D: 1800, H: 3000, T: 48, WAVE: 280, PEAK: 50, RADIUS: 420, RIBS: 10, LED: 1 },
    });

    expect(sweeping.supportStyle).toBe('sweeping_ribs');
    expect(sweeping.platformHeightMm).toBe(100);
    expect(sweeping.platformLed).toBe(true);
    expect(sweeping.params.SWEEPING_RIBS).toBe(1);
    expect(sweeping.params.PLATFORM_H).toBe(100);
    expect(sweeping.params.PLATFORM_LED).toBe(1);

    // Sweeping ribs omit boxy rails & side posts while keeping continuous ribs, LEDs, and raised plinth
    expect(sweeping.script).not.toContain('rail_0 = ');
    expect(sweeping.script).not.toContain('left_post_0 = ');
    expect(sweeping.script).not.toContain('right_post_0 = ');
    expect(sweeping.script).toContain('rib_0 = ');
    expect(sweeping.script).toContain('rib_9 = ');
    expect(sweeping.script).toContain('led_9 = ');
    expect(sweeping.script).toContain('platform_plinth = ');
    expect(sweeping.script).toContain('platform_deck = ');
    expect(sweeping.script).toContain('platform_led = ');
    expect(sweeping.script).toMatch(/# @part platform_led \|.*lengthMm=\d+/);

    // Clear headroom accounts for the +100 mm platform lift
    const sweepingNoPlat = structureCad({
      kind: 'canopy',
      supportStyle: 'sweeping_ribs',
      params: { W: 4400, D: 1800, H: 3000, T: 48, WAVE: 280, PEAK: 50, RADIUS: 420, RIBS: 10, LED: 1 },
    });
    expect(sweepingNoPlat.headroomMm! - sweeping.headroomMm!).toBeCloseTo(100, 1);

    const frontBox = boundsOf(sweeping.paths.front);
    const sideBox = boundsOf(sweeping.paths.side);
    const topBox = boundsOf(sweeping.paths.top);
    expect(frontBox.minX).toBeCloseTo(0, 1);
    expect(frontBox.maxX).toBeCloseTo(4400, 1);
    expect(frontBox.maxY).toBeCloseTo(3000, 1);
    expect(sideBox.minX).toBeCloseTo(0, 1);
    expect(sideBox.maxX).toBeCloseTo(1800, 1);
    expect(sideBox.maxY).toBeCloseTo(3000, 1);
    expect(topBox.maxX).toBeCloseTo(4400, 1);
    expect(topBox.maxY).toBeCloseTo(1800, 1);

    // Shell with +100 mm raised platform and toe-kick LED lifts legs & reduces trough headroom by 100 mm
    const shellBase = structureCad({
      kind: 'shell',
      params: { W: 3600, D: 1600, H: 2800, T: 220, WAVE: 220, PEAK: 55, RADIUS: 380, OCULUS: 360, LED: 1 },
    });
    const shellPlat = structureCad({
      kind: 'shell',
      platformHeightMm: 100,
      platformLed: true,
      params: { W: 3600, D: 1600, H: 2800, T: 220, WAVE: 220, PEAK: 55, RADIUS: 380, OCULUS: 360, LED: 1 },
    });
    expect(shellPlat.platformHeightMm).toBe(100);
    expect(shellPlat.platformLed).toBe(true);
    expect(shellBase.headroomMm! - shellPlat.headroomMm!).toBeCloseTo(100, 1);
    expect(shellPlat.script).toContain('platform_deck = ');
    expect(shellPlat.script).toContain('platform_led = ');
  });
});

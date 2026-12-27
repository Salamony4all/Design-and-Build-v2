import { describe, expect, it } from 'vitest';
import {
  checkMultiAngleNonDegeneracy,
  ciede2000,
  classifyBoothMaterial,
  computeBandedInteriorScore,
  computeHogDescriptor,
  cosineSimilarity,
  deltaERgb,
  evaluateDivineEye,
  trimmedMedianRgb,
} from './divine-eye';

function paintFrame(
  width: number,
  height: number,
  fill: (x: number, y: number) => { rgb: [number, number, number]; fg: boolean },
) {
  const rgb = new Uint8Array(width * height * 3);
  const mask = new Uint8Array(width * height);
  const gray = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = fill(x, y);
      rgb[3 * i] = p.rgb[0];
      rgb[3 * i + 1] = p.rgb[1];
      rgb[3 * i + 2] = p.rgb[2];
      mask[i] = p.fg ? 1 : 0;
      gray[i] = 0.299 * p.rgb[0] + 0.587 * p.rgb[1] + 0.114 * p.rgb[2];
    }
  }
  return { width, height, rgb, mask, gray };
}

describe('divine-eye perceptual metrics (img2threejs port)', () => {
  it('matches Sharma et al. CIEDE2000 reference pairs accurately', () => {
    expect(ciede2000([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 3);
    expect(ciede2000([50, 0, 0], [50, 0, 0])).toBeCloseTo(0, 6);
    expect(deltaERgb([255, 255, 255], [255, 255, 255])).toBeCloseTo(0, 6);
    expect(deltaERgb([240, 240, 240], [45, 35, 25])).toBeGreaterThan(50);
  });

  it('rejects specular glare and shadow crevices via trimmedMedianRgb', () => {
    const pixels: Array<[number, number, number]> = [
      [0, 0, 0],
      [2, 2, 2],
      [180, 120, 60],
      [182, 118, 62],
      [178, 121, 59],
      [181, 119, 60],
      [180, 120, 60],
      [179, 122, 61],
      [255, 255, 255],
      [255, 255, 255],
    ];
    const med = trimmedMedianRgb(pixels);
    expect(med[0]).toBeCloseTo(180 / 255, 2);
    expect(med[1]).toBeCloseTo(120 / 255, 2);
    expect(med[2]).toBeCloseTo(60 / 255, 2);
  });

  it('classifies architectural materials from CIELAB hue and structural role', () => {
    expect(classifyBoothMaterial([0.62, 0.42, 0.24], 'column').material).toMatch(/GLULAM_OAK|MDF_WALNUT/);
    expect(classifyBoothMaterial([0.1, 0.1, 0.11], 'overhead').material).toBe('STEEL_BLK_RAL9005');
    expect(classifyBoothMaterial([0.92, 0.91, 0.89], 'wall').material).toBe('SOLID_SURFACE_IVORY');
    expect(classifyBoothMaterial([0.98, 0.96, 0.9], 'lightbox').material).toBe('ACRYLIC_OPAL_BACKLIT');
    expect(classifyBoothMaterial([1, 0.9, 0.6], 'led').emissiveStrength).toBeGreaterThan(1);
    expect(classifyBoothMaterial([0.2, 0.52, 0.78], 'counter').material).toBe('MDF_LACQ_MATTE_18MM');
  });

  it('keeps HOG objectness similarity high under brightness/contrast scaling', () => {
    const base = paintFrame(96, 96, (x, y) => {
      const inObj = x >= 20 && x < 76 && y >= 16 && y < 80;
      const onRing = inObj && y < 38;
      return { rgb: onRing ? [220, 220, 220] : inObj ? [110, 140, 160] : [20, 20, 20], fg: inObj };
    });
    const dimmed = paintFrame(96, 96, (x, y) => {
      const inObj = x >= 20 && x < 76 && y >= 16 && y < 80;
      const onRing = inObj && y < 38;
      return { rgb: onRing ? [120, 120, 120] : inObj ? [60, 76, 88] : [245, 245, 245], fg: inObj };
    });
    const h1 = computeHogDescriptor(base.gray, base.width, base.height, base.mask);
    const h2 = computeHogDescriptor(dimmed.gray, dimmed.width, dimmed.height, dimmed.mask);
    expect(cosineSimilarity(h1, h2)).toBeGreaterThan(0.95);
  });

  it('catches missing/monochrome interior features even when silhouettes match 100%', () => {
    const ref = paintFrame(96, 96, (x, y) => {
      const fg = x >= 16 && x < 80 && y >= 12 && y < 84;
      const rgb: [number, number, number] = !fg
        ? [10, 10, 10]
        : y < 36
          ? [235, 232, 225]
          : y < 60
            ? [40, 115, 175]
            : [190, 130, 70];
      return { rgb, fg };
    });
    const darkBox = paintFrame(96, 96, (x, y) => {
      const fg = x >= 16 && x < 80 && y >= 12 && y < 84;
      return { rgb: fg ? [42, 36, 30] : [10, 10, 10], fg };
    });
    const scored = computeBandedInteriorScore(ref, darkBox, 48);
    expect(scored.avgDeltaE00).toBeGreaterThan(25);
    expect(scored.score).toBeLessThan(0.65);

    const exact = evaluateDivineEye({
      reference: ref,
      render: ref,
      refOrbitAreaFrac: 0.5,
      orbitAreaFracs: [0.42, 0.4],
      grid: 48,
    });
    expect(exact.overallScore).toBeGreaterThan(95);
    expect(exact.verdict).toBe('pass');

    const bad = evaluateDivineEye({
      reference: ref,
      render: darkBox,
      refOrbitAreaFrac: 0.5,
      orbitAreaFracs: [0.42, 0.4],
      grid: 48,
    });
    expect(bad.defects).toContain('palette_drift');
    expect(bad.overallScore).toBeLessThan(exact.overallScore - 15);
  });

  it('fails degenerate flat cards on orbit angle check and passes real 3D volumes', () => {
    expect(checkMultiAngleNonDegeneracy(0.4, [0.03, 0.04]).nonDegenerate).toBe(false);
    expect(checkMultiAngleNonDegeneracy(0.4, [0.29, 0.31]).nonDegenerate).toBe(true);
  });
});

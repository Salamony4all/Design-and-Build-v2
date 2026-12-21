import { describe, expect, it } from 'vitest';
import type { PhotoSamples } from './photo-wall-fit';
import { fitStructure, traceStructureCrown } from './structure-fit';

function makePhoto(
  width: number,
  height: number,
  pixel: (x: number, y: number) => { r: number; g: number; b: number; depth?: number },
): PhotoSamples {
  const rgb = new Uint8Array(3 * width * height);
  const depth = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = pixel(x, y);
      rgb[3 * i] = p.r;
      rgb[3 * i + 1] = p.g;
      rgb[3 * i + 2] = p.b;
      depth[i] = p.depth ?? 0;
    }
  }
  return { width, height, rgb, depth };
}

function toGray(img: PhotoSamples) {
  return Float32Array.from(
    img.depth,
    (_, i) => img.rgb[3 * i] * 0.299 + img.rgb[3 * i + 1] * 0.587 + img.rgb[3 * i + 2] * 0.114,
  );
}

const scale = { width: 4200, height: 2800, depth: 1800 };

describe('structure-fit', () => {
  it('never picks row 0 in crown() on flat or low-contrast images', () => {
    const flat = makePhoto(160, 120, () => ({ r: 120, g: 120, b: 120, depth: 0.5 }));
    const traced = traceStructureCrown(flat, toGray(flat));
    expect(traced.start).toBeGreaterThanOrEqual(4);
    expect(Math.min(...traced.path)).toBeGreaterThanOrEqual(traced.start);
    expect(Math.max(...traced.path)).toBeLessThan(traced.stop);
    expect(traced.path.every((y) => y > 0)).toBe(true);
    expect(() => fitStructure(flat, 'auto', scale)).toThrow(/No continuous top edge/);

    // Subtle low-contrast gradient where DP scores remain negative across columns
    const lowContrast = makePhoto(160, 120, (x, y) => {
      const v = Math.round(118 + (y > 30 ? 4 : 0) + (x % 3));
      return { r: v, g: v, b: v, depth: 0.5 + (y > 30 ? 0.002 : 0) };
    });
    const lowTrace = traceStructureCrown(lowContrast, toGray(lowContrast));
    expect(Math.min(...lowTrace.path)).toBeGreaterThanOrEqual(lowTrace.start);
    expect(lowTrace.path.every((y) => y > 0)).toBe(true);
  });

  it('rejects invalid image dimensions, buffer lengths, and host scales upfront', () => {
    const tiny: PhotoSamples = {
      width: 16,
      height: 16,
      rgb: new Uint8Array(3 * 16 * 16),
      depth: new Float32Array(16 * 16),
    };
    expect(() => fitStructure(tiny, 'auto', scale)).toThrow(/Invalid photo buffer or dimensions/);

    const badRgb: PhotoSamples = {
      width: 128,
      height: 128,
      rgb: new Uint8Array(100),
      depth: new Float32Array(128 * 128),
    };
    expect(() => fitStructure(badRgb, 'auto', scale)).toThrow(/Invalid photo buffer or dimensions/);

    const badDepth: PhotoSamples = {
      width: 128,
      height: 128,
      rgb: new Uint8Array(3 * 128 * 128),
      depth: new Float32Array(50),
    };
    expect(() => fitStructure(badDepth, 'auto', scale)).toThrow(/Invalid photo buffer or dimensions/);

    const valid = makePhoto(128, 128, (_, y) =>
      y < 36 ? { r: 20, g: 20, b: 20, depth: 0.1 } : { r: 220, g: 220, b: 220, depth: 0.9 },
    );
    expect(() => fitStructure(valid, 'auto', { width: 0, height: 2800, depth: 1800 })).toThrow(
      /Invalid host dimensions/,
    );
  });

  it('classifies a smooth curved monolith as shell and a ribbed silhouette as canopy', () => {
    const w = 240;
    const h = 160;
    const crownRow = (x: number) => {
      const u = x / (w - 1);
      return Math.round(48 - 18 * Math.sin(Math.PI * u));
    };

    const shellPhoto = makePhoto(w, h, (x, y) => {
      if (y < crownRow(x)) return { r: 25, g: 28, b: 34, depth: 0.15 };
      return { r: 225, g: 220, b: 210, depth: 0.85 };
    });
    const shellFit = fitStructure(shellPhoto, 'auto', scale);
    expect(shellFit.detected).toBe('shell');
    expect(shellFit.kind).toBe('shell');
    expect(shellFit.params.W).toBe(scale.width);
    expect(shellFit.params.H).toBe(scale.height);
    expect(shellFit.params.D).toBe(scale.depth);
    expect(shellFit.params.PEAK).toBeGreaterThanOrEqual(35);
    expect(shellFit.params.PEAK).toBeLessThanOrEqual(65);
    expect(shellFit.params.WAVE).toBeGreaterThan(0);

    // Add 10 evenly spaced rounded lit timber ribs below the crown
    const canopyPhoto = makePhoto(w, h, (x, y) => {
      const top = crownRow(x);
      if (y < top) return { r: 22, g: 24, b: 30, depth: 0.12 };
      if (x >= 16 && x <= w - 16 && y < h * 0.8) {
        const phase = (((x - 16) % 20) / 20) * Math.PI * 2;
        const highlight = Math.max(0, Math.cos(phase)) ** 4;
        const r = Math.round(85 + 150 * highlight);
        const g = Math.round(65 + 135 * highlight);
        const b = Math.round(48 + 110 * highlight);
        return { r, g, b, depth: 0.72 + 0.16 * highlight };
      }
      return { r: 85, g: 65, b: 48, depth: 0.72 };
    });
    const canopyFit = fitStructure(canopyPhoto, 'auto', scale);
    expect(canopyFit.detected).toBe('canopy');
    expect(canopyFit.kind).toBe('canopy');
    expect(canopyFit.bands).toBeGreaterThanOrEqual(5);
    expect(canopyFit.params.RIBS).toBeGreaterThanOrEqual(5);

    // Explicit preferred kind overrides auto detection without losing measured crown parameters
    const forcedCanopy = fitStructure(shellPhoto, 'canopy', scale);
    expect(forcedCanopy.detected).toBe('shell');
    expect(forcedCanopy.kind).toBe('canopy');
    expect(forcedCanopy.params.RIBS).toBeGreaterThanOrEqual(4);
  });

  it('still detects a dark-on-light canopy silhouette when depth is flat (RGB-only estimation)', () => {
    const w = 240;
    const h = 160;
    const photo = makePhoto(w, h, (x, y) => {
      const u = x / (w - 1);
      const top = Math.round(46 - 16 * Math.sin(Math.PI * u));
      if (y < top) return { r: 242, g: 242, b: 245, depth: 0 };
      return { r: 92, g: 64, b: 42, depth: 0 };
    });
    const fit = fitStructure(photo, 'auto', scale);
    expect(fit.coverage).toBeGreaterThan(50);
    expect(fit.params.W).toBe(scale.width);
    expect(fit.params.WAVE).toBeGreaterThan(0);
  });

  it('suppresses floating overhead signage/wordmarks in the top band so canopy crown peak stays on the real arch', () => {
    const w = 320;
    const h = 240;
    const crownRow = (x: number) => {
      const u = x / (w - 1);
      // Real canopy crests near u = 0.50 (y ~ 34) and slopes down to y ~ 92 at the right edge
      return Math.round(92 - 58 * Math.sin(Math.PI * u));
    };

    const photo = makePhoto(w, h, (x, y) => {
      // Bright floating overhead wordmark/signage bars in top-right dark ceiling void
      if (x >= 210 && x <= 305 && y >= 14 && y <= 24) {
        const letterStroke = (x - 210) % 10 < 5;
        if (letterStroke) return { r: 245, g: 245, b: 248, depth: 0 };
      }
      if (y < crownRow(x)) return { r: 16, g: 18, b: 22, depth: 0 };
      return { r: 210, g: 205, b: 196, depth: 0 };
    });

    const fit = fitStructure(photo, 'canopy', scale);
    expect(fit.kind).toBe('canopy');
    // Peak stays near the true center arch (~50%), never pulled to the 75-95% signage band
    expect(fit.params.PEAK).toBeGreaterThanOrEqual(40);
    expect(fit.params.PEAK).toBeLessThanOrEqual(62);
  });

  it('does not misclassify a smooth shell with lower-interior vertical slats as a canopy and respects explicit Shell mode', () => {
    const w = 320;
    const h = 240;
    const crownRow = (x: number) => {
      const u = x / (w - 1);
      return Math.round(58 - 22 * Math.sin(Math.PI * u));
    };

    const shellWithLowerSlats = makePhoto(w, h, (x, y) => {
      if (y < crownRow(x)) return { r: 14, g: 16, b: 20, depth: 0 };
      // Smooth monolithic shell upper body (y < 58% of h)
      if (y < h * 0.58) return { r: 215, g: 206, b: 190, depth: 0 };
      // Vertical decorative wood slats strictly in the lower interior opening (y >= 58% of h)
      if (x >= 40 && x <= 280 && y < h * 0.9) {
        const stripe = (x % 14) < 6 ? 210 : 62;
        return { r: stripe, g: Math.round(stripe * 0.85), b: Math.round(stripe * 0.65), depth: 0 };
      }
      return { r: 190, g: 182, b: 170, depth: 0 };
    });

    const autoFit = fitStructure(shellWithLowerSlats, 'auto', scale);
    expect(autoFit.detected).toBe('shell');
    expect(autoFit.kind).toBe('shell');

    // Even on a strongly ribbed image, explicit preferred='shell' keeps kind='shell'
    const ribbedCanopy = makePhoto(w, h, (x, y) => {
      if (y < crownRow(x)) return { r: 16, g: 18, b: 22, depth: 0 };
      const phase = ((x % 22) / 22) * Math.PI * 2;
      const hi = Math.max(0, Math.cos(phase)) ** 4;
      const v = Math.round(78 + 155 * hi);
      return { r: v, g: Math.round(v * 0.9), b: Math.round(v * 0.78), depth: 0 };
    });
    const forcedShell = fitStructure(ribbedCanopy, 'shell', scale);
    expect(forcedShell.detected).toBe('canopy');
    expect(forcedShell.kind).toBe('shell');
  });

  it('uses real non-zero depth maps to strengthen Auto classification and projection while falling back cleanly on empty depth', () => {
    const w = 240;
    const h = 160;
    const crownRow = (x: number) => {
      const u = x / (w - 1);
      return Math.round(46 - 16 * Math.sin(Math.PI * u));
    };

    // 1. Empty depth -> usedDepth=false and exact host scale.depth preserved
    const rgbOnly = makePhoto(w, h, (x, y) =>
      y < crownRow(x) ? { r: 20, g: 22, b: 28, depth: 0 } : { r: 215, g: 210, b: 200, depth: 0 },
    );
    const rgbFit = fitStructure(rgbOnly, 'auto', scale);
    expect(rgbFit.usedDepth).toBe(false);
    expect(rgbFit.params.D).toBe(scale.depth);

    // 2. Real corrugated depth ridges over low-contrast RGB body -> depth strengthens Auto canopy detection
    const depthRibbed = makePhoto(w, h, (x, y) => {
      const top = crownRow(x);
      if (y < top) return { r: 24, g: 26, b: 32, depth: 0.1 };
      const phase = (((x - 16) % 20) / 20) * Math.PI * 2;
      const ribDepth = 0.55 + 0.35 * Math.max(0, Math.cos(phase)) ** 3;
      return { r: 165, g: 158, b: 148, depth: ribDepth };
    });
    const depthCanopyFit = fitStructure(depthRibbed, 'auto', scale);
    expect(depthCanopyFit.usedDepth).toBe(true);
    expect(depthCanopyFit.detected).toBe('canopy');
    expect(depthCanopyFit.kind).toBe('canopy');

    // 3. Smooth monolithic shell depth with foreground-to-interior recession stays 'shell' and nudges D safely within [0.80x..1.25x]
    const depthSmoothShell = makePhoto(w, h, (x, y) => {
      const top = crownRow(x);
      if (y < top) return { r: 18, g: 20, b: 24, depth: 0.08 };
      const v = (y - top) / Math.max(1, h - top);
      // Smooth curved monolithic roof in front (0.90) receding gently inside opening (0.42)
      const d = 0.9 - 0.48 * Math.min(1, v * 1.1);
      return { r: 218, g: 210, b: 196, depth: d };
    });
    const depthShellFit = fitStructure(depthSmoothShell, 'auto', scale);
    expect(depthShellFit.usedDepth).toBe(true);
    expect(depthShellFit.detected).toBe('shell');
    expect(depthShellFit.kind).toBe('shell');
    expect(depthShellFit.params.D).toBeGreaterThanOrEqual(Math.round(scale.depth * 0.8));
    expect(depthShellFit.params.D).toBeLessThanOrEqual(Math.round(scale.depth * 1.25));
  });

  it('keeps a MODON-like smooth monolithic shell as shell even when live depth emits interior upper-row corrugation ridges, while keeping Mind Spirit canopies as canopy', () => {
    const w = 384;
    const h = 300;
    const crownRow = (x: number) => {
      const u = x / (w - 1);
      return Math.round(74 - 28 * Math.sin(Math.PI * u));
    };

    // MODON-like monolithic shell: smooth ivory upper crown fascia with interior
    // wall slats & recessed cove lighting producing borderline RGB ridges (~8-9
    // votes) plus periodic depth corrugation ridges in upper interior rows (y ~ 38%..56%).
    const modonLike = makePhoto(w, h, (x, y) => {
      const top = crownRow(x);
      if (y < top) return { r: 16, g: 18, b: 22, depth: 0.08 };
      // Smooth monolithic shell fascia strip immediately below the roof silhouette
      if (y < top + Math.round(h * 0.14)) {
        return { r: 226, g: 220, b: 210, depth: 0.92 };
      }
      // Interior niche below fascia: recessed wall slats / lighting cause periodic
      // depth disparity ripples inside the upper scan rows (i = 30..44) and weak RGB ridges
      if (x >= 44 && x <= w - 44 && y >= h * 0.42 && y <= h * 0.56) {
        const phase = (((x - 44) % 28) / 28) * Math.PI * 2;
        const slat = Math.max(0, Math.cos(phase)) ** 4;
        const rgbVal = Math.round(145 + 70 * slat);
        return { r: rgbVal, g: Math.round(rgbVal * 0.96), b: Math.round(rgbVal * 0.9), depth: 0.52 + 0.16 * slat };
      }
      const v = (y - top) / Math.max(1, h - top);
      return { r: 196, g: 190, b: 180, depth: 0.82 - 0.36 * Math.min(1, v) };
    });

    const modonAuto = fitStructure(modonLike, 'auto', scale);
    expect(modonAuto.usedDepth).toBe(true);
    expect(modonAuto.detected).toBe('shell');
    expect(modonAuto.kind).toBe('shell');
    expect(modonAuto.params.D).toBeGreaterThanOrEqual(Math.round(scale.depth * 0.8));
    expect(modonAuto.params.D).toBeLessThanOrEqual(Math.round(scale.depth * 1.25));

    // Mind Spirit-like open ribbed canopy: must classify as 'canopy' both RGB-only
    // and when paired with live-like smooth or corrugated depth maps.
    const makeMindSpiritLike = (depthMode: 'empty' | 'smooth' | 'corrugated') =>
      makePhoto(w, h, (x, y) => {
        const top = crownRow(x);
        if (y < top) return { r: 18, g: 20, b: 24, depth: depthMode === 'empty' ? 0 : 0.1 };
        const inRibs = x >= 24 && x <= w - 24 && y < h * 0.72;
        const phase = (((x - 24) % 24) / 24) * Math.PI * 2;
        const hi = inRibs ? Math.max(0, Math.cos(phase)) ** 4 : 0;
        const r = Math.round(78 + 160 * hi);
        const g = Math.round(58 + 142 * hi);
        const b = Math.round(42 + 118 * hi);
        if (depthMode === 'empty') return { r, g, b, depth: 0 };
        if (depthMode === 'smooth') {
          const v = (y - top) / Math.max(1, h - top);
          return { r, g, b, depth: 0.88 - 0.35 * Math.min(1, v) };
        }
        return { r, g, b, depth: 0.62 + 0.28 * hi };
      });

    const mindRgb = fitStructure(makeMindSpiritLike('empty'), 'auto', scale);
    expect(mindRgb.usedDepth).toBe(false);
    expect(mindRgb.detected).toBe('canopy');
    expect(mindRgb.kind).toBe('canopy');

    const mindLiveSmoothDepth = fitStructure(makeMindSpiritLike('smooth'), 'auto', scale);
    expect(mindLiveSmoothDepth.usedDepth).toBe(true);
    expect(mindLiveSmoothDepth.detected).toBe('canopy');
    expect(mindLiveSmoothDepth.kind).toBe('canopy');

    const mindLiveCorrugatedDepth = fitStructure(makeMindSpiritLike('corrugated'), 'auto', scale);
    expect(mindLiveCorrugatedDepth.usedDepth).toBe(true);
    expect(mindLiveCorrugatedDepth.detected).toBe('canopy');
    expect(mindLiveCorrugatedDepth.kind).toBe('canopy');
  });
});

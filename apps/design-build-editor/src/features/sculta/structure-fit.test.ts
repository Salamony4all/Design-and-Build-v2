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
});

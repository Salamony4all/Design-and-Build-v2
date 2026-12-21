// apps/design-build-editor/src/features/sculta/vtracer-node.ts
// Node-only raster-to-vector organic tracer wrapping `@visioncortex/vtracer`.
// `@visioncortex/vtracer` is listed in `serverExternalPackages` in `next.config.mjs`
// so its Node WASM payload stays strictly out of Next.js client/edge bundles.
// NEVER import this file from `'use client'` components.

import { convertPixels, type Options as VtracerOptions } from '@visioncortex/vtracer';

export type VtracerDetailPreset = 'fine' | 'ultra';

export interface VtracerOrganicOptions {
  /** Overrides Bradley-Roth adaptive threshold sensitivity (percent below local mean). */
  adaptiveT?: number;
  /** Overrides adaptive window side length in px (0 = auto ~1/8 of shorter side). */
  adaptiveWindow?: number;
  /** Minimum speckle area in px^2 before discarding noise. */
  filterSpeckle?: number;
  /** Curve simplification tolerance in px. */
  simplify?: number;
  /** Tracing mode ('polygon' produces direct linear vertices; 'spline' emits cubic Beziers). */
  mode?: 'polygon' | 'spline';
  /** Clustering strategy ('bw' with adaptive thresholding is sharpest for bronze/plaster motifs). */
  clustering?: 'bw' | 'color-cluster' | 'watershed';
}

/**
 * Vectorizes a full-resolution RGBA8 buffer (`width * height * 4` bytes) into
 * SVG markup using `@visioncortex/vtracer` with adaptive contrast presets tuned
 * for fine organic botanical wall motifs (trunks, branches, and individual leaves).
 */
export function traceRgbaWithVtracer(
  rgba: Uint8Array,
  width: number,
  height: number,
  detail: VtracerDetailPreset = 'fine',
  overrides: VtracerOrganicOptions = {},
): string {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 8 || height < 8) {
    throw new Error('Invalid image dimensions for vtracer.');
  }
  if (rgba.length !== width * height * 4) {
    throw new Error(`Invalid RGBA buffer length: expected ${width * height * 4}, received ${rgba.length}.`);
  }

  const minSide = Math.min(width, height);
  const autoWindow = Math.max(15, Math.min(95, Math.round(minSide * 0.16) | 1));
  const ultra = detail === 'ultra';

  const opts: VtracerOptions = {
    clustering: overrides.clustering ?? 'bw',
    mode: overrides.mode ?? 'polygon',
    adaptive: (overrides.clustering ?? 'bw') === 'bw',
    adaptiveWindow: overrides.adaptiveWindow ?? autoWindow,
    adaptiveT: overrides.adaptiveT ?? (ultra ? 7 : 10),
    filterSpeckle: overrides.filterSpeckle ?? (ultra ? 2 : 4),
    cornerThreshold: ultra ? 50 : 60,
    lengthThreshold: ultra ? 2.5 : 3.5,
    spliceThreshold: 45,
    simplify: overrides.simplify ?? (ultra ? 0.55 : 0.95),
    pathPrecision: 2,
  };

  return convertPixels(rgba, width, height, opts);
}

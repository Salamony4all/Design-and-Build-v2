// Deterministic in-app outline recovery from a photo.
// RGB is required. Depth is optional and only helps separate foreground.
// No vision model, no image model, no random sampling.

import { cleanAndSimplifyPolygon, cleanNormalizedOutline, type Point2D } from './polygon-clean';
import type { Vertex } from './wall-shape';

export type ExtractMode = 'wall' | 'booth';
export type OutlineKind = 'silhouette' | 'opening' | 'detail';

export interface ExtractedOutline {
  kind: OutlineKind;
  points: Vertex[];
  color: [number, number, number];
  depth: number;
  area: number;
}

export interface DeterministicExtract {
  width: number;
  height: number;
  silhouette: ExtractedOutline;
  openings: ExtractedOutline[];
  details: ExtractedOutline[];
  floorBand: Vertex[];
  backing: [number, number, number];
  usedDepth: boolean;
  notes: string[];
}

export interface ExtractInput {
  width: number;
  height: number;
  rgb: Uint8Array;
  depth?: Float32Array;
  mode: ExtractMode;
}

const MAX_SIDE = 240;
const MIN_SILHOUETTE = 0.045;
const MAX_SILHOUETTE = 0.9;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const dist3 = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

function fail(message: string): never {
  throw new Error(message);
}

function downsample(input: ExtractInput): {
  width: number;
  height: number;
  rgb: Uint8Array;
  depth?: Float32Array;
} {
  const { width: sw, height: sh, rgb, depth } = input;
  const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  if (scale === 1) return { width: sw, height: sh, rgb, depth };
  const width = Math.max(32, Math.round(sw * scale));
  const height = Math.max(32, Math.round(sh * scale));
  const out = new Uint8Array(width * height * 3);
  const outDepth = depth ? new Float32Array(width * height) : undefined;
  for (let y = 0; y < height; y++) {
    const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / width));
      const si = (sy * sw + sx) * 3;
      const di = (y * width + x) * 3;
      out[di] = rgb[si];
      out[di + 1] = rgb[si + 1];
      out[di + 2] = rgb[si + 2];
      if (outDepth && depth) outDepth[y * width + x] = depth[sy * sw + sx];
    }
  }
  return { width, height, rgb: out, depth: outDepth };
}

function borderStats(width: number, height: number, rgb: Uint8Array, depth?: Float32Array) {
  const colors: number[][] = [];
  const depths: number[] = [];
  const push = (x: number, y: number) => {
    const i = y * width + x;
    colors.push([rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]]);
    if (depth) depths.push(depth[i]);
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    push(0, y);
    push(width - 1, y);
  }
  const mean = [0, 1, 2].map((k) => colors.reduce((s, c) => s + c[k], 0) / colors.length);
  const variance =
    colors.reduce((s, c) => s + dist3(c, mean) ** 2, 0) / Math.max(1, colors.length);
  const depthMean = depths.length ? depths.reduce((s, v) => s + v, 0) / depths.length : 0;
  return { mean, std: Math.sqrt(variance), depthMean };
}

function otsuThreshold(gray: Float32Array): number {
  const hist = new Float64Array(256);
  for (const v of gray) hist[Math.max(0, Math.min(255, Math.round(v)))]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0,
    wB = 0,
    best = 0,
    threshold = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      threshold = t;
    }
  }
  return threshold;
}

function morph(mask: Uint8Array, width: number, height: number, dilate: boolean): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let hit = dilate ? 0 : 1;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx,
            yy = y + dy;
          const v =
            xx < 0 || yy < 0 || xx >= width || yy >= height ? (dilate ? 0 : 1) : mask[yy * width + xx];
          if (dilate) hit = hit || v;
          else hit = hit && v;
        }
      }
      out[y * width + x] = hit ? 1 : 0;
    }
  }
  return out;
}

function floodFromBorder(open: Uint8Array, width: number, height: number): Uint8Array {
  const seen = new Uint8Array(open.length);
  const stack: number[] = [];
  const tryPush = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = y * width + x;
    if (seen[i] || !open[i]) return;
    seen[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < width; x++) {
    tryPush(x, 0);
    tryPush(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    tryPush(0, y);
    tryPush(width - 1, y);
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % width,
      y = (i / width) | 0;
    tryPush(x + 1, y);
    tryPush(x - 1, y);
    tryPush(x, y + 1);
    tryPush(x, y - 1);
  }
  return seen;
}

function largestComponent(mask: Uint8Array, width: number, height: number): { mask: Uint8Array; area: number } {
  const seen = new Uint8Array(mask.length);
  let best: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      cells.push(i);
      const x = i % width,
        y = (i / width) | 0;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const xx = x + dx,
          yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = yy * width + xx;
        if (!mask[j] || seen[j]) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (cells.length > best.length) best = cells;
  }
  const out = new Uint8Array(mask.length);
  for (const i of best) out[i] = 1;
  return { mask: out, area: best.length };
}

const MOORE: [number, number][] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

function traceContour(mask: Uint8Array, width: number, height: number): Point2D[] {
  let sx = -1,
    sy = -1;
  outer: for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x]) {
        sx = x;
        sy = y;
        break outer;
      }
    }
  }
  if (sx < 0) return [];
  const points: Point2D[] = [];
  let x = sx,
    y = sy,
    dir = 0;
  const limit = width * height * 4;
  for (let step = 0; step < limit; step++) {
    points.push([x + 0.5, y + 0.5]);
    let found = false;
    for (let k = 0; k < 8; k++) {
      const nd = (dir + 6 + k) % 8;
      const nx = x + MOORE[nd][0],
        ny = y + MOORE[nd][1];
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      if (!mask[ny * width + nx]) continue;
      x = nx;
      y = ny;
      dir = nd;
      found = true;
      break;
    }
    if (!found) break;
    if (x === sx && y === sy && points.length > 2) break;
  }
  return points;
}

function regionColor(
  mask: Uint8Array,
  rgb: Uint8Array,
  depth: Float32Array | undefined,
  width: number,
): { color: [number, number, number]; depth: number; area: number } {
  let r = 0,
    g = 0,
    b = 0,
    d = 0,
    n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    r += rgb[3 * i];
    g += rgb[3 * i + 1];
    b += rgb[3 * i + 2];
    if (depth) d += depth[i];
    n++;
  }
  if (!n) return { color: [0.7, 0.7, 0.7], depth: 0.3, area: 0 };
  return {
    color: [r / n / 255, g / n / 255, b / n / 255],
    depth: depth ? d / n : 0.32,
    area: n / (width * (mask.length / width)),
  };
}

function outlineFromMask(
  mask: Uint8Array,
  width: number,
  height: number,
  rgb: Uint8Array,
  depth: Float32Array | undefined,
  kind: OutlineKind,
): ExtractedOutline | null {
  const raw = traceContour(mask, width, height);
  if (raw.length < 8) return null;
  const norm: Vertex[] = raw.map(([x, y]) => [clamp01(x / width), clamp01(y / height)]);
  const cleaned = cleanNormalizedOutline(norm, { maxPoints: 48, tolerance: 0.004 });
  if (!cleaned || cleaned.points.length < 3) return null;
  const stats = regionColor(mask, rgb, depth, width);
  return { kind, points: cleaned.points, color: stats.color, depth: clamp01(stats.depth), area: stats.area };
}

function enclosedHoles(silhouette: Uint8Array, width: number, height: number): Uint8Array[] {
  const open = new Uint8Array(silhouette.length);
  for (let i = 0; i < silhouette.length; i++) open[i] = silhouette[i] ? 0 : 1;
  const exterior = floodFromBorder(open, width, height);
  const seen = new Uint8Array(silhouette.length);
  const holes: Uint8Array[] = [];
  const minArea = Math.max(12, Math.round(width * height * 0.004));
  for (let start = 0; start < open.length; start++) {
    if (!open[start] || exterior[start] || seen[start]) continue;
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      cells.push(i);
      const x = i % width,
        y = (i / width) | 0;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const xx = x + dx,
          yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = yy * width + xx;
        if (!open[j] || exterior[j] || seen[j]) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (cells.length < minArea) continue;
    const mask = new Uint8Array(silhouette.length);
    for (const i of cells) mask[i] = 1;
    holes.push(mask);
  }
  return holes.sort((a, b) => b.reduce((s, v) => s + v, 0) - a.reduce((s, v) => s + v, 0)).slice(0, 8);
}

function interiorDetails(
  silhouette: Uint8Array,
  rgb: Uint8Array,
  width: number,
  height: number,
  subject: [number, number, number],
): Uint8Array[] {
  const mask = new Uint8Array(silhouette.length);
  const subject255 = subject.map((v) => v * 255);
  for (let i = 0; i < silhouette.length; i++) {
    if (!silhouette[i]) continue;
    const color = [rgb[3 * i], rgb[3 * i + 1], rgb[3 * i + 2]];
    if (dist3(color, subject255) > 38) mask[i] = 1;
  }
  const closed = morph(morph(mask, width, height, true), width, height, false);
  const seen = new Uint8Array(closed.length);
  const details: { mask: Uint8Array; area: number }[] = [];
  const minArea = Math.max(10, Math.round(width * height * 0.003));
  const maxArea = Math.round(width * height * 0.38);
  for (let start = 0; start < closed.length; start++) {
    if (!closed[start] || seen[start]) continue;
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      cells.push(i);
      const x = i % width,
        y = (i / width) | 0;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const xx = x + dx,
          yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
        const j = yy * width + xx;
        if (!closed[j] || seen[j]) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    if (cells.length < minArea || cells.length > maxArea) continue;
    const region = new Uint8Array(closed.length);
    for (const i of cells) region[i] = 1;
    details.push({ mask: region, area: cells.length });
  }
  return details
    .sort((a, b) => b.area - a.area)
    .slice(0, 24)
    .map((d) => d.mask);
}

function floorBandFromSilhouette(points: Vertex[]): Vertex[] {
  if (points.length < 3) return [];
  const ys = points.map((p) => p[1]);
  const maxY = Math.max(...ys);
  const minY = Math.min(...ys);
  const cut = maxY - Math.max(0.04, (maxY - minY) * 0.12);
  const band = points.filter((p) => p[1] >= cut).sort((a, b) => a[0] - b[0]);
  if (band.length < 2) {
    const xs = points.map((p) => p[0]);
    return [
      [Math.min(...xs), maxY],
      [Math.max(...xs), maxY],
    ];
  }
  const cleaned = cleanAndSimplifyPolygon(
    band.map(([x, y]) => [x, y] as Point2D),
    { maxPoints: 24, scale: 1_000_000, minArea: 1e-8, minEdge: 1e-5, tolerance: 0.004, decimalPlaces: 5 },
  );
  if (cleaned && cleaned.length >= 2) return cleaned.map(([x, y]) => [clamp01(x), clamp01(y)]);
  return band.map(([x, y]) => [clamp01(x), clamp01(y)]);
}

export function extractDeterministicOutlines(input: ExtractInput): DeterministicExtract {
  const { width: sw, height: sh, rgb, depth } = input;
  if (
    !Number.isInteger(sw) ||
    !Number.isInteger(sh) ||
    sw < 32 ||
    sh < 32 ||
    sw > 1600 ||
    sh > 1600 ||
    rgb.length !== sw * sh * 3
  ) {
    fail('Use a clearer photo between 32 and 1600 pixels on each side.');
  }
  if (depth && depth.length !== sw * sh) fail('Depth grid does not match the photo.');

  const sampled = downsample(input);
  const { width, height } = sampled;
  const stats = borderStats(width, height, sampled.rgb, sampled.depth);
  const gray = new Float32Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = luma(sampled.rgb[3 * i], sampled.rgb[3 * i + 1], sampled.rgb[3 * i + 2]);
  }
  const colorGate = Math.max(26, stats.std * 2.1);
  const otsu = otsuThreshold(gray);
  const borderLuma = luma(stats.mean[0], stats.mean[1], stats.mean[2]);
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const color = [sampled.rgb[3 * i], sampled.rgb[3 * i + 1], sampled.rgb[3 * i + 2]];
    const colorFg = dist3(color, stats.mean) > colorGate;
    const lumaFg = Math.abs(gray[i] - borderLuma) > 18 && (borderLuma >= otsu ? gray[i] < otsu : gray[i] > otsu);
    const depthFg =
      !!sampled.depth && sampled.depth[i] > stats.depthMean + 0.07 && dist3(color, stats.mean) > colorGate * 0.45;
    mask[i] = colorFg || lumaFg || depthFg ? 1 : 0;
  }

  let closed = morph(morph(mask, width, height, true), width, height, false);
  closed = morph(morph(closed, width, height, true), width, height, false);
  const largest = largestComponent(closed, width, height);
  const holeMasks = enclosedHoles(largest.mask, width, height);
  const filled = new Uint8Array(largest.mask);
  for (const hole of holeMasks) {
    for (let i = 0; i < filled.length; i++) if (hole[i]) filled[i] = 1;
  }
  const coverage = largest.area / (width * height);
  if (coverage < MIN_SILHOUETTE) {
    fail('Could not separate the subject from the background. Crop closer around the object and try again.');
  }
  if (coverage > MAX_SILHOUETTE) {
    fail('The subject fills the frame. Leave a little background around the edges so the outline can close.');
  }

  const silhouette = outlineFromMask(filled, width, height, sampled.rgb, sampled.depth, 'silhouette');
  if (!silhouette) fail('No closed outline recovered. Use a clearer photo with stronger contrast.');

  const openings = holeMasks
    .map((hole) => outlineFromMask(hole, width, height, sampled.rgb, sampled.depth, 'opening'))
    .filter((item): item is ExtractedOutline => !!item);

  const details =
    input.mode === 'wall'
      ? interiorDetails(largest.mask, sampled.rgb, width, height, silhouette.color)
          .map((region) => outlineFromMask(region, width, height, sampled.rgb, sampled.depth, 'detail'))
          .filter((item): item is ExtractedOutline => !!item)
      : [];

  const notes = [
    sampled.depth ? 'Foreground used colour and local depth.' : 'Foreground used colour only.',
    input.mode === 'booth'
      ? `${openings.length} opening${openings.length === 1 ? '' : 's'} recovered.`
      : `${details.length} interior detail${details.length === 1 ? '' : 's'} recovered.`,
  ];
  if (input.mode === 'booth') {
    notes.push('Hidden back edges stay estimated from the entered depth.');
  }

  return {
    width: sw,
    height: sh,
    silhouette,
    openings,
    details,
    floorBand: floorBandFromSilhouette(silhouette.points),
    backing: [stats.mean[0] / 255, stats.mean[1] / 255, stats.mean[2] / 255],
    usedDepth: !!sampled.depth,
    notes,
  };
}

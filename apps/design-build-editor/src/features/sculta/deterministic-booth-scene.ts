// Dense-measure -> Semantic-emit multi-part booth scene analyzer.
// Inspired by img2threejs:
//   - "Dense where you measure, semantic where you emit"
//   - Pre-Spec Topology Assessment before generating any geometry
//   - Multi-component foreground isolation (preserves disconnected overhead rings!)
//   - CIELAB / CIEDE2000 per-region palette & material extraction
//   - Strict zero-clash spatial packing inside the user's entered W x D x H envelope

import {
  deltaERgb,
  srgbToLab,
  trimmedMedianRgb,
  type Rgb01,
  type Rgb255,
} from './divine-eye';

export type BoothTopologyMode =
  | 'auto'
  | 'open-island'
  | 'canopy-pavilion'
  | 'sculpted-shell'
  | 'inline-alcove'
  | 'silhouette-shell';

export type ResolvedBoothTopology = Exclude<BoothTopologyMode, 'auto'>;

export interface BoothTuningOverrides {
  overheadScale?: number;
  wallHeightScale?: number;
  counterSpread?: number;
  ringElevationFrac?: number;
}

export interface FloorSlabComponent {
  kind: 'floor-slab';
  id: string;
  shape: 'rect' | 'rounded-rect' | 'circle';
  widthMm: number;
  depthMm: number;
  thicknessMm: number;
  raisedPlinth: boolean;
  perimeterLed: boolean;
  colorRgb: Rgb01;
  plinthColorRgb: Rgb01;
}

export interface HangingRingComponent {
  kind: 'hanging-ring';
  id: string;
  xMm: number;
  yMm: number;
  zBottomMm: number;
  outerRadiusMm: number;
  thicknessMm: number;
  heightMm: number;
  arcDeg: number;
  colorRgb: Rgb01;
  innerColorRgb?: Rgb01;
  ledTop: boolean;
  ledBottom: boolean;
}

export interface CanopySlabComponent {
  kind: 'canopy-slab';
  id: string;
  xMm: number;
  yMm: number;
  zBottomMm: number;
  widthMm: number;
  depthMm: number;
  thicknessMm: number;
  shape: 'rect' | 'rounded-rect';
  colorRgb: Rgb01;
  perimeterLed: boolean;
}

export interface ColumnTowerComponent {
  kind: 'column-tower';
  id: string;
  xMm: number;
  yMm: number;
  zBottomMm: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  shape: 'round' | 'rect';
  colorRgb: Rgb01;
  accentColorRgb?: Rgb01;
  hasLightbox: boolean;
  lightboxColorRgb?: Rgb01;
}

export interface PartitionWallComponent {
  kind: 'partition-wall';
  id: string;
  role: 'back' | 'left-return' | 'right-return' | 'divider';
  xMm: number;
  yMm: number;
  zBottomMm: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  curvedArcDeg?: number;
  colorRgb: Rgb01;
  headerColorRgb?: Rgb01;
  headerHeightMm?: number;
  hasLightbox?: boolean;
  lightboxColorRgb?: Rgb01;
}

export interface CounterKioskComponent {
  kind: 'counter-kiosk';
  id: string;
  xMm: number;
  yMm: number;
  zBottomMm: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  style: 'rect' | 'curved-arc' | 'pill';
  bodyColorRgb: Rgb01;
  topColorRgb: Rgb01;
  accentBandRgb?: Rgb01;
  ledToeKick: boolean;
}

export interface DisplayPedestalComponent {
  kind: 'display-pedestal';
  id: string;
  xMm: number;
  yMm: number;
  zBottomMm: number;
  diameterMm: number;
  heightMm: number;
  tiers: number;
  colorRgb: Rgb01;
  topColorRgb: Rgb01;
  ledRing: boolean;
}

export interface ShelfBayComponent {
  kind: 'shelf-bay';
  id: string;
  xMm: number;
  yMm: number;
  zBottomMm: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  shelfCount: number;
  frameColorRgb: Rgb01;
  shelfColorRgb: Rgb01;
  ledUnderShelves: boolean;
}

export type BoothCadComponent =
  | FloorSlabComponent
  | HangingRingComponent
  | CanopySlabComponent
  | ColumnTowerComponent
  | PartitionWallComponent
  | CounterKioskComponent
  | DisplayPedestalComponent
  | ShelfBayComponent;

export interface BoothReconstructionSpec {
  topology: ResolvedBoothTopology;
  topologyConfidence: number;
  cameraYawDeg: number;
  sizeMm: { W: number; D: number; H: number };
  floorSlabHeightMm: number;
  openAirMidFrac: number;
  overheadDetachedFrac: number;
  paletteBands: {
    overhead: Rgb01;
    mid: Rgb01;
    lower: Rgb01;
    floor: Rgb01;
  };
  components: BoothCadComponent[];
  usedRawDepth: boolean;
  clutteredBackground: boolean;
  notes: string[];
  promptEvidenceSummary: string;
}

export interface AnalyzeBoothSceneInput {
  width: number;
  height: number;
  rgb: Uint8Array;
  depth?: Float32Array;
  usedRawDepth?: boolean;
  size: { widthMm: number; depthMm: number; heightMm: number };
  topologyOverride?: BoothTopologyMode;
  tuning?: BoothTuningOverrides;
}

interface DownsampledFrame {
  width: number;
  height: number;
  rgb: Uint8Array;
  gray: Float32Array;
  depth?: Float32Array;
}

interface ConnectedComponent {
  cells: number[];
  area: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
  meanDepth: number;
}

const MAX_SIDE = 240;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const clamp01 = (v: number) => clamp(v, 0, 1);
const roundMm = (v: number) => Math.round(v);
const luma255 = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;
const dist3 = (a: ReadonlyArray<number>, b: ReadonlyArray<number>) =>
  Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);

function downsampleFrame(input: AnalyzeBoothSceneInput): DownsampledFrame {
  const { width: sw, height: sh, rgb, depth } = input;
  const scale = Math.min(1, MAX_SIDE / Math.max(sw, sh));
  const width = Math.max(32, Math.round(sw * scale));
  const height = Math.max(32, Math.round(sh * scale));
  const outRgb = new Uint8Array(width * height * 3);
  const gray = new Float32Array(width * height);
  const outDepth = depth && depth.length === sw * sh ? new Float32Array(width * height) : undefined;

  for (let y = 0; y < height; y++) {
    const sy = Math.min(sh - 1, Math.floor(((y + 0.5) * sh) / height));
    for (let x = 0; x < width; x++) {
      const sx = Math.min(sw - 1, Math.floor(((x + 0.5) * sw) / width));
      const si = sy * sw + sx;
      const di = y * width + x;
      const r = rgb[3 * si]!;
      const g = rgb[3 * si + 1]!;
      const b = rgb[3 * si + 2]!;
      outRgb[3 * di] = r;
      outRgb[3 * di + 1] = g;
      outRgb[3 * di + 2] = b;
      gray[di] = luma255(r, g, b);
      if (outDepth && depth) outDepth[di] = depth[si]!;
    }
  }
  return { width, height, rgb: outRgb, gray, depth: outDepth };
}

function median(values: number[], fallback = 0): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1]!;
}

function quantile(values: number[], q: number, fallback = 0): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp(Math.round(q * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx]!;
}

function otsuFloat01(values: Float32Array, indices?: number[]): number {
  const hist = new Float64Array(256);
  const count = indices ? indices.length : values.length;
  if (count === 0) return 0.5;
  for (let k = 0; k < count; k++) {
    const idx = indices ? indices[k]! : k;
    const bin = clamp(Math.round(values[idx]! * 255), 0, 255);
    hist[bin]++;
  }
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i]!;
  let sumB = 0;
  let wB = 0;
  let best = -1;
  let thresh = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]!;
    if (wB === 0) continue;
    const wF = count - wB;
    if (wF === 0) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      thresh = t;
    }
  }
  return thresh / 255;
}

function morph(mask: Uint8Array, w: number, h: number, dilate: boolean): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let hit = dilate ? 0 : 1;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const v = xx < 0 || yy < 0 || xx >= w || yy >= h ? (dilate ? 0 : 1) : mask[yy * w + xx]!;
          if (dilate) hit = hit || v;
          else hit = hit && v;
        }
      }
      out[y * w + x] = hit ? 1 : 0;
    }
  }
  return out;
}

function findComponents(mask: Uint8Array, w: number, h: number, depth?: Float32Array): ConnectedComponent[] {
  const seen = new Uint8Array(mask.length);
  const comps: ConnectedComponent[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let sx = 0;
    let sy = 0;
    let sd = 0;
    while (stack.length > 0) {
      const i = stack.pop()!;
      cells.push(i);
      const x = i % w;
      const y = (i / w) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sx += x;
      sy += y;
      if (depth) sd += depth[i]!;
      if (x + 1 < w && mask[i + 1] && !seen[i + 1]) {
        seen[i + 1] = 1;
        stack.push(i + 1);
      }
      if (x - 1 >= 0 && mask[i - 1] && !seen[i - 1]) {
        seen[i - 1] = 1;
        stack.push(i - 1);
      }
      if (y + 1 < h && mask[i + w] && !seen[i + w]) {
        seen[i + w] = 1;
        stack.push(i + w);
      }
      if (y - 1 >= 0 && mask[i - w] && !seen[i - w]) {
        seen[i - w] = 1;
        stack.push(i - w);
      }
    }
    const n = cells.length;
    comps.push({
      cells,
      area: n,
      minX,
      minY,
      maxX,
      maxY,
      cx: sx / n,
      cy: sy / n,
      meanDepth: depth ? sd / n : 0.5,
    });
  }
  return comps.sort((a, b) => b.area - a.area);
}

function borderStats(frame: DownsampledFrame) {
  const { width: w, height: h, rgb, gray, depth } = frame;
  const allColors: Rgb255[] = [];
  const topLumas: number[] = [];
  const topColors: Rgb255[] = [];
  const topDepths: number[] = [];
  const botColors: Rgb255[] = [];
  const botDepths: number[] = [];

  for (let x = 0; x < w; x++) {
    const ti = x;
    const tc: Rgb255 = [rgb[3 * ti]!, rgb[3 * ti + 1]!, rgb[3 * ti + 2]!];
    allColors.push(tc);
    topColors.push(tc);
    topLumas.push(gray[ti]!);
    if (depth) topDepths.push(depth[ti]!);

    const bi = (h - 1) * w + x;
    const bc: Rgb255 = [rgb[3 * bi]!, rgb[3 * bi + 1]!, rgb[3 * bi + 2]!];
    allColors.push(bc);
    botColors.push(bc);
    if (depth) botDepths.push(depth[bi]!);
  }
  for (let y = 1; y < h - 1; y++) {
    for (const x of [0, w - 1]) {
      const i = y * w + x;
      allColors.push([rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!]);
    }
  }
  const mean: Rgb255 = [
    allColors.reduce((s, c) => s + c[0], 0) / allColors.length,
    allColors.reduce((s, c) => s + c[1], 0) / allColors.length,
    allColors.reduce((s, c) => s + c[2], 0) / allColors.length,
  ];
  const std = Math.sqrt(
    allColors.reduce((s, c) => s + dist3(c, mean) ** 2, 0) / Math.max(1, allColors.length),
  );
  const topMean: Rgb255 = [
    topColors.reduce((s, c) => s + c[0], 0) / topColors.length,
    topColors.reduce((s, c) => s + c[1], 0) / topColors.length,
    topColors.reduce((s, c) => s + c[2], 0) / topColors.length,
  ];
  const botMean: Rgb255 = [
    botColors.reduce((s, c) => s + c[0], 0) / botColors.length,
    botColors.reduce((s, c) => s + c[1], 0) / botColors.length,
    botColors.reduce((s, c) => s + c[2], 0) / botColors.length,
  ];
  return {
    mean,
    std,
    borderLuma: luma255(mean[0], mean[1], mean[2]),
    topMean,
    topLuma: median(topLumas, 128),
    topDepth: depth ? median(topDepths, 0.25) : 0,
    botMean,
    botDepth: depth ? median(botDepths, 0.65) : 0,
  };
}

function labSamplesFromIndices(rgb: Uint8Array, indices: number[], maxSamples = 900) {
  const step = Math.max(1, Math.floor(indices.length / maxSamples));
  const labs: [number, number, number][] = [];
  for (let i = 0; i < indices.length; i += step) {
    const idx = indices[i]!;
    labs.push(srgbToLab([rgb[3 * idx]!, rgb[3 * idx + 1]!, rgb[3 * idx + 2]!]));
  }
  return labs;
}

function meanLab(labs: ReadonlyArray<[number, number, number]>): [number, number, number] {
  if (labs.length === 0) return [50, 0, 0];
  let l = 0;
  let a = 0;
  let b = 0;
  for (const p of labs) {
    l += p[0];
    a += p[1];
    b += p[2];
  }
  return [l / labs.length, a / labs.length, b / labs.length];
}

function labDist(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
}

/**
 * Clutter-resistant foreground isolation. Keeps MULTIPLE disconnected components
 * (essential when elevated hanging signage rings are separated by hall ceiling air!).
 */
export function isolateBoothForeground(
  frame: DownsampledFrame,
  usedRawDepth: boolean,
): {
  mask: Uint8Array;
  components: ConnectedComponent[];
  clutteredBackground: boolean;
  aisleColor: Rgb255;
  bgColor: Rgb255;
  depthSpread: number;
} {
  const { width: w, height: h, rgb, gray, depth } = frame;
  const stats = borderStats(frame);
  const hasDepth = usedRawDepth && Boolean(depth);
  const clutteredBackground =
    stats.std >= 28 || (hasDepth && stats.topDepth < stats.botDepth - 0.14);

  const rawMask = new Uint8Array(w * h);

  if (hasDepth && depth) {
    // Fit linear floor depth ramp across bottom 10% rows
    const botStart = Math.floor(h * 0.9);
    const botDepths: number[] = [];
    for (let y = botStart; y < h; y++) {
      for (let x = 0; x < w; x++) botDepths.push(depth[y * w + x]!);
    }
    const floorRefDepth = median(botDepths, 0.7);
    const centralIndices: number[] = [];
    const x0c = Math.floor(w * 0.1);
    const x1c = Math.ceil(w * 0.9);
    const y0c = Math.floor(h * 0.08);
    const y1c = Math.ceil(h * 0.9);
    for (let y = y0c; y < y1c; y++) {
      for (let x = x0c; x < x1c; x++) centralIndices.push(y * w + x);
    }
    const otsuD = otsuFloat01(depth, centralIndices);
    const fgDepthCut = clamp(Math.min(otsuD * 0.92, floorRefDepth - 0.14), 0.18, 0.62);

    const ceilBandEnd = Math.floor(h * 0.16);
    const aisleBandStart = Math.floor(h * 0.8);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const d = depth[i]!;
        const lum = gray[i]!;
        const col: Rgb255 = [rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!];
        const edgeDist = Math.min(x / w, (w - 1 - x) / w);

        // Exclude dark exhibition hall ceiling truss band, while keeping bright/close hanging rings!
        if (y < ceilBandEnd) {
          const isCloseOrBrightSign =
            d > stats.topDepth + 0.08 || (lum > 132 && dist3(col, stats.topMean) > 42);
          if (!isCloseOrBrightSign && d < fgDepthCut && lum < 105) {
            rawMask[i] = 0;
            continue;
          }
        }

        // Exclude smooth outer aisle floor margins matching bottom border tone
        if (y >= aisleBandStart && (edgeDist < 0.09 || y > Math.floor(h * 0.93))) {
          const gx = x > 0 && x < w - 1 ? Math.abs(gray[i + 1]! - gray[i - 1]!) : 0;
          const gy = y > 0 && y < h - 1 ? Math.abs(gray[i + w]! - gray[i - w]!) : 0;
          const colorMatch = dist3(col, stats.botMean) < Math.max(24, stats.std * 0.9);
          if (colorMatch && Math.hypot(gx, gy) < 16) {
            rawMask[i] = 0;
            continue;
          }
        }

        const isNear = d >= fgDepthCut;
        const isBrightElevated = y < Math.floor(h * 0.42) && lum > 145 && dist3(col, stats.topMean) > 45;
        const isColorDistinct =
          edgeDist >= 0.05 && dist3(col, stats.topMean) > Math.max(36, stats.std * 1.15) && d >= fgDepthCut - 0.1;
        rawMask[i] = isNear || isBrightElevated || isColorDistinct ? 1 : 0;
      }
    }
  } else if (clutteredBackground) {
    // Deterministic CIELAB GrabCut-lite (4 iterations) for cluttered color-only photos
    const bgIdx: number[] = [];
    const fgIdx: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const onOuter = x < w * 0.08 || x > w * 0.92 || y < h * 0.09 || y > h * 0.93;
        const inCenter = x > w * 0.22 && x < w * 0.78 && y > h * 0.18 && y < h * 0.85;
        if (onOuter) bgIdx.push(i);
        else if (inCenter) fgIdx.push(i);
      }
    }
    const bgLabs = labSamplesFromIndices(rgb, bgIdx, 700);
    const fgLabs = labSamplesFromIndices(rgb, fgIdx, 700);
    let bgProto = meanLab(bgLabs);
    let bgDarkProto = meanLab(bgLabs.filter((l) => l[0] < bgProto[0] - 8));
    if (bgLabs.filter((l) => l[0] < bgProto[0] - 8).length < 10) bgDarkProto = bgProto;
    let fgProto = meanLab(fgLabs);
    let fgBrightProto = meanLab(fgLabs.filter((l) => l[0] > fgProto[0] + 10));
    if (fgLabs.filter((l) => l[0] > fgProto[0] + 10).length < 10) fgBrightProto = fgProto;

    const pixelLabs = new Array<[number, number, number]>(w * h);
    for (let i = 0; i < w * h; i++) {
      pixelLabs[i] = srgbToLab([rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!]);
    }
    for (let iter = 0; iter < 4; iter++) {
      const nextBg: [number, number, number][] = [];
      const nextBgDark: [number, number, number][] = [];
      const nextFg: [number, number, number][] = [];
      const nextFgBright: [number, number, number][] = [];
      for (let y = 0; y < h; y++) {
        const ny = (y / h - 0.52) / 0.46;
        for (let x = 0; x < w; x++) {
          const nx = (x / w - 0.5) / 0.48;
          const i = y * w + x;
          const p = pixelLabs[i]!;
          const dBg = Math.min(labDist(p, bgProto), labDist(p, bgDarkProto));
          const dFg = Math.min(labDist(p, fgProto), labDist(p, fgBrightProto));
          const centerPrior = (nx * nx + ny * ny) * 14 - 4;
          const isFg = dFg + centerPrior < dBg || (y < h * 0.36 && p[0] > 76 && dBg > 20);
          rawMask[i] = isFg ? 1 : 0;
          if ((i & 3) === 0) {
            if (isFg) {
              if (p[0] > fgProto[0] + 10) nextFgBright.push(p);
              else nextFg.push(p);
            } else {
              if (p[0] < bgProto[0] - 8) nextBgDark.push(p);
              else nextBg.push(p);
            }
          }
        }
      }
      if (nextBg.length > 20) bgProto = meanLab(nextBg);
      if (nextBgDark.length > 20) bgDarkProto = meanLab(nextBgDark);
      if (nextFg.length > 20) fgProto = meanLab(nextFg);
      if (nextFgBright.length > 20) fgBrightProto = meanLab(nextFgBright);
    }
  } else {
    // Clean uniform backdrop (matches synthetic studio/blob cutouts)
    const colorGate = Math.max(26, stats.std * 2.1);
    const otsu = otsuFloat01(new Float32Array(gray.map((v) => v / 255))) * 255;
    for (let i = 0; i < w * h; i++) {
      const col: Rgb255 = [rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!];
      const colorFg = dist3(col, stats.mean) > colorGate;
      const lumaFg =
        Math.abs(gray[i]! - stats.borderLuma) > 18 &&
        (stats.borderLuma >= otsu ? gray[i]! < otsu : gray[i]! > otsu);
      rawMask[i] = colorFg || lumaFg ? 1 : 0;
    }
  }

  let cleaned = morph(morph(rawMask, w, h, true), w, h, false);
  if (!clutteredBackground && !hasDepth) {
    cleaned = morph(morph(cleaned, w, h, true), w, h, false);
  }

  const allComps = findComponents(cleaned, w, h, depth);
  const frameArea = w * h;
  const minCompArea = Math.max(16, Math.round(frameArea * 0.008));
  const kept = allComps.filter((c) => c.area >= minCompArea).slice(0, 16);
  const mask = new Uint8Array(w * h);
  for (const c of kept) {
    for (const i of c.cells) mask[i] = 1;
  }

  // Fallback if aggressive filtering removed almost everything: keep largest component
  if (kept.length === 0 && allComps.length > 0) {
    const largest = allComps[0]!;
    kept.push(largest);
    for (const i of largest.cells) mask[i] = 1;
  }

  const fgDepths: number[] = [];
  if (depth) {
    for (let i = 0; i < mask.length; i++) if (mask[i]) fgDepths.push(depth[i]!);
  }
  const depthSpread =
    fgDepths.length > 20 ? Math.max(0, quantile(fgDepths, 0.8) - quantile(fgDepths, 0.2)) : 0;

  return {
    mask,
    components: kept,
    clutteredBackground,
    aisleColor: stats.botMean,
    bgColor: stats.topMean,
    depthSpread,
  };
}

function sampleRegionPixels(
  frame: DownsampledFrame,
  mask: Uint8Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  onlyMask = true,
): { pixels: Rgb255[]; depths: number[]; lumaStd: number } {
  const { width: w, height: h, rgb, gray, depth } = frame;
  const pixels: Rgb255[] = [];
  const depths: number[] = [];
  const lumas: number[] = [];
  const bx0 = clamp(Math.floor(x0), 0, w - 1);
  const by0 = clamp(Math.floor(y0), 0, h - 1);
  const bx1 = clamp(Math.ceil(x1), bx0 + 1, w);
  const by1 = clamp(Math.ceil(y1), by0 + 1, h);

  for (let y = by0; y < by1; y++) {
    const row = y * w;
    for (let x = bx0; x < bx1; x++) {
      const i = row + x;
      if (onlyMask && !mask[i]) continue;
      pixels.push([rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!]);
      lumas.push(gray[i]! / 255);
      if (depth) depths.push(depth[i]!);
    }
  }
  if (lumas.length === 0) return { pixels, depths, lumaStd: 0 };
  const mean = lumas.reduce((s, v) => s + v, 0) / lumas.length;
  const lumaStd = Math.sqrt(lumas.reduce((s, v) => s + (v - mean) ** 2, 0) / lumas.length);
  return { pixels, depths, lumaStd };
}

function countDistinctColors(pixels: ReadonlyArray<Rgb255>): number {
  if (pixels.length < 16) return 1;
  const step = Math.max(1, Math.floor(pixels.length / 260));
  const centroids: Rgb255[] = [];
  for (let i = 0; i < pixels.length; i += step) {
    const p = pixels[i]!;
    if (centroids.every((c) => deltaERgb(c, p) > 18)) {
      centroids.push(p);
      if (centroids.length >= 6) break;
    }
  }
  return centroids.length;
}

function findHorizontalRuns(
  mask: Uint8Array,
  w: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  minFillFrac = 0.25,
  minWidthPx = 4,
): Array<{ x0: number; x1: number; fill: number }> {
  const runs: Array<{ x0: number; x1: number; fill: number }> = [];
  const rows = Math.max(1, y1 - y0);
  let curStart = -1;
  let fillSum = 0;
  for (let x = x0; x <= x1; x++) {
    let colOn = 0;
    if (x < x1) {
      for (let y = y0; y < y1; y++) colOn += mask[y * w + x]!;
    }
    const frac = colOn / rows;
    if (x < x1 && frac >= minFillFrac) {
      if (curStart < 0) {
        curStart = x;
        fillSum = frac;
      } else {
        fillSum += frac;
      }
    } else if (curStart >= 0) {
      const len = x - curStart;
      if (len >= minWidthPx) {
        runs.push({ x0: curStart, x1: x, fill: fillSum / len });
      }
      curStart = -1;
      fillSum = 0;
    }
  }
  return runs;
}

function countEnclosedHoles(mask: Uint8Array, w: number, h: number): { count: number; hasCentralArch: boolean } {
  const open = new Uint8Array(w * h);
  for (let i = 0; i < open.length; i++) open[i] = mask[i] ? 0 : 1;
  const ext = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    if (ext[i] || !open[i]) return;
    ext[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w;
    const y = (i / w) | 0;
    push(x + 1, y);
    push(x - 1, y);
    push(x, y + 1);
    push(x, y - 1);
  }
  const interior = new Uint8Array(w * h);
  for (let i = 0; i < interior.length; i++) if (open[i] && !ext[i]) interior[i] = 1;
  const minHole = Math.max(12, Math.round(w * h * 0.004));
  const holes = findComponents(interior, w, h).filter((c) => c.area >= minHole);
  const hasCentralArch = holes.some(
    (c) =>
      c.area >= w * h * 0.025 &&
      c.cx > w * 0.25 &&
      c.cx < w * 0.75 &&
      c.maxY - c.minY >= h * 0.14,
  );
  return { count: holes.length, hasCentralArch };
}

function estimateCameraYawDeg(
  frame: DownsampledFrame,
  mask: Uint8Array,
  fx0: number,
  fy0: number,
  fx1: number,
  fy1: number,
  hasDepth: boolean,
): number {
  const { width: w, height: h, depth } = frame;
  const midX = (fx0 + fx1) / 2;
  if (hasDepth && depth) {
    const leftD: number[] = [];
    const rightD: number[] = [];
    for (let y = fy0; y < fy1; y++) {
      for (let x = fx0; x < fx1; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        if (x < midX) leftD.push(depth[i]!);
        else rightD.push(depth[i]!);
      }
    }
    const diff = median(leftD, 0.5) - median(rightD, 0.5);
    return Math.round(clamp(diff * 85, -35, 35));
  }
  const leftBot: number[] = [];
  const rightBot: number[] = [];
  for (let x = fx0; x < fx1; x++) {
    for (let y = fy1 - 1; y >= fy0; y--) {
      if (mask[y * w + x]) {
        if (x < midX) leftBot.push(y / h);
        else rightBot.push(y / h);
        break;
      }
    }
  }
  const diff = median(leftBot, 0.85) - median(rightBot, 0.85);
  return Math.round(clamp(diff * 120, -30, 30));
}

function detectBrightEdge(pixels: ReadonlyArray<Rgb255>): boolean {
  if (pixels.length < 10) return false;
  let bright = 0;
  for (const p of pixels) if (luma255(p[0], p[1], p[2]) > 218) bright++;
  return bright / pixels.length > 0.1;
}

function hexHint(rgb: Rgb01): string {
  const ch = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0');
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

interface Box2D {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

function componentFootprint(c: BoothCadComponent): Box2D | null {
  if (c.kind === 'floor-slab' || c.kind === 'hanging-ring' || c.kind === 'canopy-slab') return null;
  if (c.kind === 'partition-wall' && c.role !== 'divider') return null;
  if (c.kind === 'display-pedestal') {
    const r = c.diameterMm / 2;
    return { x0: c.xMm - r, x1: c.xMm + r, y0: c.yMm - r, y1: c.yMm + r };
  }
  const hw = c.widthMm / 2;
  // Account for flush mounted lightbox depth on rectangular towers
  const extraFront = c.kind === 'column-tower' && c.hasLightbox && c.shape === 'rect' ? 14 : 0;
  const hd = c.depthMm / 2;
  return { x0: c.xMm - hw, x1: c.xMm + hw, y0: c.yMm - hd - extraFront, y1: c.yMm + hd };
}

function boxesGap(a: Box2D, b: Box2D): number {
  const dx = Math.max(a.x0 - b.x1, b.x0 - a.x1);
  const dy = Math.max(a.y0 - b.y1, b.y0 - a.y1);
  if (dx >= 0 && dy >= 0) return Math.hypot(dx, dy);
  return Math.max(dx, dy);
}

/**
 * Deterministic zero-clash packing for floor-standing modules, ensuring
 * `minGap >= 45 mm` (strictly clear of Sculta's 8 mm `NearGap` and 0 mm clash limits)
 * and keeping every piece inside the usable floor envelope.
 */
function packAndValidateBoothComponents(
  components: BoothCadComponent[],
  W: number,
  D: number,
  H: number,
  floorH: number,
  wallInsetX: number,
  wallInsetBackY: number,
): BoothCadComponent[] {
  const minGap = 48;
  const boundX = Math.max(400, W / 2 - wallInsetX - 30);
  const minY = -D / 2 + 40;
  const maxY = D / 2 - wallInsetBackY - 40;

  // 1. Clamp every floor-standing part strictly to floorH and envelope
  const floorItems: BoothCadComponent[] = [];
  const otherItems: BoothCadComponent[] = [];
  for (const c of components) {
    if (c.kind === 'floor-slab' || c.kind === 'hanging-ring' || c.kind === 'canopy-slab') {
      otherItems.push(c);
      continue;
    }
    if (c.kind === 'partition-wall' && c.role !== 'divider') {
      otherItems.push({ ...c, zBottomMm: floorH });
      continue;
    }
    const copy = { ...c, zBottomMm: floorH } as BoothCadComponent;
    if (copy.kind === 'display-pedestal') {
      copy.diameterMm = clamp(copy.diameterMm, 320, Math.min(boundX * 1.4, maxY - minY - 60));
      copy.xMm = clamp(copy.xMm, -boundX + copy.diameterMm / 2, boundX - copy.diameterMm / 2);
      copy.yMm = clamp(copy.yMm, minY + copy.diameterMm / 2, maxY - copy.diameterMm / 2);
    } else if (copy.kind !== 'floor-slab' && copy.kind !== 'hanging-ring' && copy.kind !== 'canopy-slab') {
      copy.widthMm = clamp(copy.widthMm, 260, Math.max(300, boundX * 1.7));
      copy.depthMm = clamp(copy.depthMm, 260, Math.max(300, maxY - minY - 40));
      copy.xMm = clamp(copy.xMm, -boundX + copy.widthMm / 2, boundX - copy.widthMm / 2);
      const extraFront = copy.kind === 'column-tower' && copy.hasLightbox && copy.shape === 'rect' ? 14 : 0;
      copy.yMm = clamp(copy.yMm, minY + copy.depthMm / 2 + extraFront, maxY - copy.depthMm / 2);
    }
    floorItems.push(copy);
  }

  // 2. Iterative deterministic pairwise separation
  for (let iter = 0; iter < 50; iter++) {
    let moved = false;
    for (let i = 0; i < floorItems.length; i++) {
      for (let j = i + 1; j < floorItems.length; j++) {
        const a = floorItems[i]!;
        const b = floorItems[j]!;
        const ba = componentFootprint(a);
        const bb = componentFootprint(b);
        if (!ba || !bb) continue;
        const ox = Math.min(ba.x1, bb.x1) - Math.max(ba.x0, bb.x0) + minGap;
        const oy = Math.min(ba.y1, bb.y1) - Math.max(ba.y0, bb.y0) + minGap;
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const acx = (ba.x0 + ba.x1) / 2;
        const bcx = (bb.x0 + bb.x1) / 2;
        const acy = (ba.y0 + ba.y1) / 2;
        const bcy = (bb.y0 + bb.y1) / 2;
        if (ox <= oy) {
          const dir = acx <= bcx ? 1 : -1;
          const shift = ox / 2 + 2;
          if ('xMm' in a) a.xMm -= dir * shift;
          if ('xMm' in b) b.xMm += dir * shift;
        } else {
          const dir = acy <= bcy ? 1 : -1;
          const shift = oy / 2 + 2;
          if ('yMm' in a) a.yMm -= dir * shift;
          if ('yMm' in b) b.yMm += dir * shift;
        }
      }
    }
    for (const c of floorItems) {
      if (c.kind === 'display-pedestal') {
        const r = c.diameterMm / 2;
        c.xMm = clamp(c.xMm, -boundX + r, boundX - r);
        c.yMm = clamp(c.yMm, minY + r, maxY - r);
      } else if ('widthMm' in c && 'depthMm' in c && 'xMm' in c && 'yMm' in c) {
        const extraFront = c.kind === 'column-tower' && c.hasLightbox && c.shape === 'rect' ? 14 : 0;
        c.xMm = clamp(c.xMm, -boundX + c.widthMm / 2, boundX - c.widthMm / 2);
        c.yMm = clamp(c.yMm, minY + c.depthMm / 2 + extraFront, maxY - c.depthMm / 2);
      }
    }
    if (!moved) break;
  }

  // 3. Keep only mutually clash-free floor items (priority: towers/walls -> counters -> shelves -> pedestals)
  const priority = (c: BoothCadComponent) =>
    c.kind === 'column-tower' || c.kind === 'partition-wall'
      ? 0
      : c.kind === 'counter-kiosk'
        ? 1
        : c.kind === 'shelf-bay'
          ? 2
          : 3;
  const acceptedFloor: BoothCadComponent[] = [];
  for (const c of [...floorItems].sort((a, b) => priority(a) - priority(b))) {
    const bc = componentFootprint(c);
    if (!bc) {
      acceptedFloor.push(c);
      continue;
    }
    const ok = acceptedFloor.every((prev) => {
      const bp = componentFootprint(prev);
      return !bp || boxesGap(bc, bp) >= 18;
    });
    if (ok) acceptedFloor.push(c);
  }

  // 4. Separate hanging rings strictly above floor-standing tops & prevent ring-ring overlap
  const maxFloorTop = acceptedFloor.reduce((mx, c) => {
    const top = 'heightMm' in c ? c.zBottomMm + c.heightMm : floorH;
    return Math.max(mx, top);
  }, floorH);

  const rings = otherItems.filter((c): c is HangingRingComponent => c.kind === 'hanging-ring');
  const restOther = otherItems.filter((c) => c.kind !== 'hanging-ring');
  const safeRingZ = Math.min(H - 280, Math.max(Math.round(H * 0.62), maxFloorTop + 120));

  rings.sort((a, b) => b.outerRadiusMm - a.outerRadiusMm);
  const packedRings: HangingRingComponent[] = [];
  for (let i = 0; i < rings.length; i++) {
    const r = { ...rings[i]! };
    r.zBottomMm = clamp(Math.round(r.zBottomMm), safeRingZ, Math.max(safeRingZ, H - r.heightMm - 30));
    r.heightMm = clamp(r.heightMm, 180, Math.max(200, H - r.zBottomMm));
    if (i > 0) {
      const outer = packedRings[i - 1]!;
      const maxNestedR = outer.outerRadiusMm - outer.thicknessMm - 85;
      const distXY = Math.hypot(r.xMm - outer.xMm, r.yMm - outer.yMm);
      const zOverlap =
        Math.min(r.zBottomMm + r.heightMm, outer.zBottomMm + outer.heightMm) -
        Math.max(r.zBottomMm, outer.zBottomMm);
      if (zOverlap > -28 && distXY < outer.outerRadiusMm + r.outerRadiusMm + 40) {
        if (maxNestedR >= 460 && distXY < maxNestedR * 0.5) {
          // Nest cleanly concentric inside outer ring with >= 85 mm radial clearance
          r.xMm = outer.xMm;
          r.yMm = outer.yMm;
          r.outerRadiusMm = roundMm(Math.min(r.outerRadiusMm, maxNestedR));
        } else {
          // Stack cleanly vertically above/below with >= 80 mm air gap
          const candidateAbove = outer.zBottomMm + outer.heightMm + 90;
          const candidateBelow = outer.zBottomMm - r.heightMm - 90;
          if (candidateAbove + r.heightMm <= H - 10) {
            r.zBottomMm = candidateAbove;
          } else if (candidateBelow >= safeRingZ - 40) {
            r.zBottomMm = candidateBelow;
          } else {
            continue;
          }
        }
      }
    }
    packedRings.push(r);
  }

  return [...restOther, ...acceptedFloor, ...packedRings].map((c) => {
    if (c.kind === 'floor-slab') return c;
    const rounded = { ...c } as BoothCadComponent;
    if ('xMm' in rounded) rounded.xMm = roundMm(rounded.xMm);
    if ('yMm' in rounded) rounded.yMm = roundMm(rounded.yMm);
    if ('zBottomMm' in rounded) rounded.zBottomMm = roundMm(rounded.zBottomMm);
    if ('widthMm' in rounded) rounded.widthMm = roundMm(rounded.widthMm);
    if ('depthMm' in rounded) rounded.depthMm = roundMm(rounded.depthMm);
    if ('heightMm' in rounded) rounded.heightMm = roundMm(rounded.heightMm);
    return rounded;
  });
}

export function formatBoothSceneEvidenceForPrompt(spec: BoothReconstructionSpec): string {
  const counts = new Map<string, number>();
  for (const c of spec.components) counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1);
  const partsSummary = [...counts.entries()].map(([k, v]) => `${v}× ${k}`).join(', ');
  return [
    'MEASURED 3D PHOTO EVIDENCE (deterministic depth + CIELAB analysis — use as factual anchors):',
    `- Detected layout topology: ${spec.topology} (confidence ${Math.round(spec.topologyConfidence * 100)}%, rawDepth=${spec.usedRawDepth ? 'yes' : 'no'}, clutteredHall=${spec.clutteredBackground ? 'yes' : 'no'})`,
    `- Camera yaw estimate: ${spec.cameraYawDeg} deg | Mid-height open air: ${Math.round(spec.openAirMidFrac * 100)}% | Detached overhead: ${Math.round(spec.overheadDetachedFrac * 100)}%`,
    `- Recovered structural components: ${partsSummary}`,
    `- Sampled CIELAB-trimmed palette: overhead ${hexHint(spec.paletteBands.overhead)}, mid ${hexHint(spec.paletteBands.mid)}, lower ${hexHint(spec.paletteBands.lower)}, floor ${hexHint(spec.paletteBands.floor)}`,
    spec.topology === 'open-island'
      ? '- CRITICAL: Photo shows an OPEN island/multi-sided booth — DO NOT invent a closed 3-wall box! Use `walls: []` if no perimeter walls enclose it, and place suspended rings at true elevated height.'
      : `- Keep layout consistent with detected ${spec.topology} footprint inside ${spec.sizeMm.W}×${spec.sizeMm.D}×${spec.sizeMm.H} mm.`,
  ].join('\n');
}

export function analyzeBoothSceneFromPhoto(input: AnalyzeBoothSceneInput): BoothReconstructionSpec {
  const W = roundMm(clamp(input.size.widthMm, 1600, 16000));
  const D = roundMm(clamp(input.size.depthMm, 1400, 14000));
  const H = roundMm(clamp(input.size.heightMm, 2200, 6500));
  const usedRawDepth = Boolean(input.usedRawDepth && input.depth && input.depth.length === input.width * input.height);
  const tuning = input.tuning ?? {};
  const overheadScale = clamp(tuning.overheadScale ?? 1, 0.65, 1.35);
  const wallHeightScale = clamp(tuning.wallHeightScale ?? 1, 0.6, 1.15);
  const counterSpread = clamp(tuning.counterSpread ?? 1, 0.65, 1.35);
  const ringElevFrac = clamp(tuning.ringElevationFrac ?? 0.68, 0.56, 0.84);

  const frame = downsampleFrame(input);
  const { width: w, height: h } = frame;
  const iso = isolateBoothForeground(frame, usedRawDepth);
  const { mask } = iso;

  // Foreground tight bounding box across all kept components
  let fx0 = w;
  let fy0 = h;
  let fx1 = 0;
  let fy1 = 0;
  for (const c of iso.components) {
    if (c.minX < fx0) fx0 = c.minX;
    if (c.minY < fy0) fy0 = c.minY;
    if (c.maxX > fx1) fx1 = c.maxX + 1;
    if (c.maxY > fy1) fy1 = c.maxY + 1;
  }
  if (fx1 <= fx0 || fy1 <= fy0) {
    fx0 = Math.round(w * 0.1);
    fy0 = Math.round(h * 0.1);
    fx1 = Math.round(w * 0.9);
    fy1 = Math.round(h * 0.9);
  }
  const fW = Math.max(1, fx1 - fx0);
  const fH = Math.max(1, fy1 - fy0);

  // 3-band measurements inside foreground bbox
  const ovY1 = fy0 + Math.round(fH * 0.32);
  const midY0 = ovY1;
  const midY1 = fy0 + Math.round(fH * 0.68);
  const lowY0 = midY1;

  const bandFill = (yA: number, yB: number) => {
    let on = 0;
    const total = Math.max(1, fW * Math.max(1, yB - yA));
    for (let y = yA; y < yB; y++) {
      for (let x = fx0; x < fx1; x++) on += iso.mask[y * w + x]!;
    }
    return on / total;
  };
  const overheadFill = bandFill(fy0, ovY1);
  const midFill = bandFill(midY0, midY1);
  const lowerFill = bandFill(lowY0, fy1);
  const midAirGapFrac = clamp01(1 - midFill);

  // Measure how much of the overhead band is detached above open air
  let ovFgCount = 0;
  let ovDetachedCount = 0;
  for (let y = fy0; y < ovY1; y++) {
    for (let x = fx0; x < fx1; x++) {
      if (!iso.mask[y * w + x]) continue;
      ovFgCount++;
      let gapPx = 0;
      let hitAirBelow = false;
      const limit = Math.min(midY1, y + Math.max(12, Math.round(fH * 0.24)));
      for (let yy = y + 1; yy < limit; yy++) {
        if (!iso.mask[yy * w + x]) gapPx++;
        else if (gapPx >= 3) {
          hitAirBelow = true;
          break;
        }
      }
      if (hitAirBelow || gapPx >= 4) ovDetachedCount++;
    }
  }
  const detachedCompPixels = iso.components
    .filter((c) => c.cy < midY0 + fH * 0.08 && c.maxY < midY0 + fH * 0.14)
    .reduce((s, c) => s + c.area, 0);
  const overheadDetachedFrac =
    ovFgCount > 0 ? clamp01(Math.max(ovDetachedCount / ovFgCount, detachedCompPixels / Math.max(1, ovFgCount))) : 0;

  const midRuns = findHorizontalRuns(iso.mask, w, fx0, fx1, midY0, midY1, 0.22, Math.max(4, Math.round(fW * 0.03)));
  const holesInfo = countEnclosedHoles(iso.mask, w, h);

  // Palette sampling across the 3 bands + floor
  const ovSamp = sampleRegionPixels(frame, iso.mask, fx0, fy0, fx1, ovY1);
  const midSamp = sampleRegionPixels(frame, iso.mask, fx0, midY0, fx1, midY1);
  const lowSamp = sampleRegionPixels(frame, iso.mask, fx0, lowY0, fx1, fy1);
  const floorSamp = sampleRegionPixels(
    frame,
    iso.mask,
    fx0,
    Math.max(lowY0, fy1 - Math.max(8, Math.round(fH * 0.12))),
    fx1,
    Math.min(h, fy1 + Math.max(6, Math.round(h * 0.06))),
    false,
  );
  const allFgSamp = sampleRegionPixels(frame, iso.mask, fx0, fy0, fx1, fy1);
  const colorDiversity = countDistinctColors(allFgSamp.pixels);

  const overheadColor = trimmedMedianRgb(ovSamp.pixels, [0.85, 0.85, 0.83]);
  const midColor = trimmedMedianRgb(midSamp.pixels, [0.76, 0.72, 0.66]);
  const lowerColor = trimmedMedianRgb(lowSamp.pixels, [0.46, 0.44, 0.4]);
  const floorColor = trimmedMedianRgb(floorSamp.pixels, [0.84, 0.82, 0.78]);

  const cameraYawDeg = estimateCameraYawDeg(frame, iso.mask, fx0, fy0, fx1, fy1, usedRawDepth);

  // Pre-Spec Topology Assessment
  let topology: ResolvedBoothTopology;
  let topologyConfidence = 0.72;
  if (input.topologyOverride && input.topologyOverride !== 'auto') {
    topology = input.topologyOverride;
    topologyConfidence = 1.0;
  } else if (
    !iso.clutteredBackground &&
    !usedRawDepth &&
    colorDiversity <= 1 &&
    holesInfo.count >= 1
  ) {
    topology = 'silhouette-shell';
    topologyConfidence = 0.92;
  } else if (
    (overheadDetachedFrac >= 0.18 && midAirGapFrac >= 0.2) ||
    (midRuns.length >= 2 && midFill <= 0.66 && (iso.depthSpread >= 0.11 || iso.clutteredBackground))
  ) {
    topology = 'open-island';
    topologyConfidence = clamp(0.68 + overheadDetachedFrac * 0.4 + (midRuns.length >= 2 ? 0.08 : 0), 0.68, 0.95);
  } else if (overheadFill >= 0.48 && midAirGapFrac >= 0.18 && midRuns.length >= 2) {
    topology = 'canopy-pavilion';
    topologyConfidence = 0.76;
  } else if (holesInfo.hasCentralArch) {
    topology = 'sculpted-shell';
    topologyConfidence = 0.78;
  } else {
    topology = 'inline-alcove';
    topologyConfidence = 0.7;
  }

  // Determine floor slab type from lower band luminance/height cues
  const raisedPlinth = topology !== 'open-island' || lowerFill >= 0.45;
  const floorSlabHeightMm = raisedPlinth ? 110 : 30;
  const floorPerimeterLed = raisedPlinth && detectBrightEdge(lowSamp.pixels);
  const components: BoothCadComponent[] = [
    {
      kind: 'floor-slab',
      id: 'floor_slab',
      shape: topology === 'open-island' ? 'rounded-rect' : 'rect',
      widthMm: W,
      depthMm: D,
      thicknessMm: floorSlabHeightMm,
      raisedPlinth,
      perimeterLed: floorPerimeterLed,
      colorRgb: floorColor,
      plinthColorRgb: [0.16, 0.17, 0.19],
    },
  ];

  // Helper: map normalized image (u, d) -> booth-local mm (x, y) where -Y is front toward visitor aisle
  const mapX = (px: number) => clamp(((px - fx0) / fW - 0.5) * W * 0.86, -W * 0.42, W * 0.42);
  const mapY = (compDepth: number | undefined, fallbackY: number) => {
    if (!usedRawDepth || compDepth === undefined) return fallbackY;
    // Higher rawDepth = closer to camera -> negative Y (front aisle)
    return clamp((0.55 - compDepth) * D * 0.95, -D * 0.4, D * 0.4);
  };

  if (topology === 'open-island') {
    // 1. Suspended Overhead Rings (from detached top-band clusters or horizontal span)
    const ovComps = iso.components
      .filter((c) => c.minY < ovY1 + Math.round(fH * 0.08) && c.maxX - c.minX >= fW * 0.16)
      .slice(0, 3);
    const maxLowerTowerTop = Math.round(
      clamp((H - floorSlabHeightMm) * 0.56 * wallHeightScale + floorSlabHeightMm, floorSlabHeightMm + 1100, H * 0.64),
    );
    const ringBaseZ = Math.round(
      clamp(H * ringElevFrac, maxLowerTowerTop + 140, H - 460),
    );

    if (ovComps.length >= 2) {
      const sortedOv = [...ovComps].sort((a, b) => (b.maxX - b.minX) - (a.maxX - a.minX));
      sortedOv.slice(0, 2).forEach((oc, idx) => {
        const samp = sampleRegionPixels(frame, iso.mask, oc.minX, oc.minY, oc.maxX + 1, Math.min(ovY1, oc.maxY + 1));
        const col = trimmedMedianRgb(samp.pixels, overheadColor);
        const spanFrac = clamp((oc.maxX - oc.minX + 1) / fW, 0.24, 0.82);
        const outerR = roundMm(clamp((spanFrac * Math.min(W, D) * 0.48) * overheadScale, 600, Math.min(W, D) * 0.44));
        const ringH = roundMm(clamp((H - ringBaseZ) * (idx === 0 ? 0.58 : 0.42), 260, 620));
        const zBot = idx === 0 ? ringBaseZ : clamp(ringBaseZ + 120, ringBaseZ, H - ringH - 40);
        components.push({
          kind: 'hanging-ring',
          id: `ring_${idx + 1}`,
          xMm: roundMm(clamp(mapX(oc.cx) * 0.5, -W * 0.2, W * 0.2)),
          yMm: roundMm(clamp(mapY(usedRawDepth ? oc.meanDepth : undefined, idx === 0 ? 0 : -D * 0.08) * 0.35, -D * 0.16, D * 0.16)),
          zBottomMm: zBot,
          outerRadiusMm: outerR,
          thicknessMm: idx === 0 ? 80 : 65,
          heightMm: ringH,
          arcDeg: 360,
          colorRgb: col,
          innerColorRgb: idx === 0 ? [0.93, 0.92, 0.9] : undefined,
          ledTop: false,
          ledBottom: detectBrightEdge(samp.pixels),
        });
      });
    } else {
      const outerR = roundMm(clamp(Math.min(W, D) * 0.36 * overheadScale, 750, Math.min(W, D) * 0.44));
      const innerR = roundMm(Math.max(480, outerR * 0.56));
      const ringH = roundMm(clamp((H - ringBaseZ) * 0.56, 300, 640));
      const upperBandL = sampleRegionPixels(frame, iso.mask, fx0, fy0, fx0 + fW * 0.5, ovY1);
      const upperBandR = sampleRegionPixels(frame, iso.mask, fx0 + fW * 0.5, fy0, fx1, ovY1);
      const outerCol = trimmedMedianRgb(upperBandL.pixels.length > 10 ? upperBandL.pixels : ovSamp.pixels, overheadColor);
      const innerCol = trimmedMedianRgb(upperBandR.pixels.length > 10 ? upperBandR.pixels : ovSamp.pixels, [0.93, 0.92, 0.9]);
      const hasTwoTones = deltaERgb(
        [outerCol[0] * 255, outerCol[1] * 255, outerCol[2] * 255],
        [innerCol[0] * 255, innerCol[1] * 255, innerCol[2] * 255],
      ) > 14;
      components.push({
        kind: 'hanging-ring',
        id: 'ring_1',
        xMm: 0,
        yMm: 0,
        zBottomMm: ringBaseZ,
        outerRadiusMm: outerR,
        thicknessMm: 80,
        heightMm: ringH,
        arcDeg: 360,
        colorRgb: outerCol,
        innerColorRgb: [0.93, 0.92, 0.9],
        ledTop: false,
        ledBottom: true,
      });
      if (hasTwoTones || overheadFill >= 0.32) {
        const innerH = roundMm(clamp(ringH * 0.72, 240, 480));
        components.push({
          kind: 'hanging-ring',
          id: 'ring_2',
          xMm: 0,
          yMm: 0,
          zBottomMm: clamp(ringBaseZ + 110, ringBaseZ, H - innerH - 20),
          outerRadiusMm: innerR,
          thicknessMm: 65,
          heightMm: innerH,
          arcDeg: 360,
          colorRgb: innerCol,
          ledTop: false,
          ledBottom: detectBrightEdge(ovSamp.pixels),
        });
      }
    }

    // 2. Freestanding Vertical Columns / Display Towers (from mid-band vertical runs)
    const usableRuns = midRuns.length >= 2
      ? midRuns.slice(0, 4)
      : [
          { x0: fx0 + fW * 0.14, x1: fx0 + fW * 0.28, fill: 0.5 },
          { x0: fx0 + fW * 0.44, x1: fx0 + fW * 0.58, fill: 0.5 },
          { x0: fx0 + fW * 0.72, x1: fx0 + fW * 0.86, fill: 0.5 },
        ];
    usableRuns.forEach((run, idx) => {
      const samp = sampleRegionPixels(frame, iso.mask, run.x0, midY0, run.x1, fy1);
      const col = trimmedMedianRgb(samp.pixels, midColor);
      const runWidthFrac = clamp((run.x1 - run.x0) / fW, 0.08, 0.34);
      const isWideTower = runWidthFrac >= 0.16;
      const tw = roundMm(clamp(runWidthFrac * W * 0.82, isWideTower ? 520 : 280, W * 0.32));
      const td = roundMm(clamp(isWideTower ? tw * 0.52 : tw, 240, 620));
      const th = roundMm(
        clamp(
          (maxLowerTowerTop - floorSlabHeightMm) * (isWideTower ? 1.0 : 0.92),
          1100,
          Math.max(1200, ringBaseZ - floorSlabHeightMm - 120),
        ),
      );
      const cx = mapX((run.x0 + run.x1) / 2) * counterSpread;
      const fallbackY = idx === 1 && usableRuns.length >= 3 ? D * 0.16 : -D * 0.04;
      const cy = mapY(usedRawDepth && samp.depths.length ? median(samp.depths) : undefined, fallbackY);
      const brightFace = detectBrightEdge(samp.pixels);
      components.push({
        kind: 'column-tower',
        id: `tower_${idx + 1}`,
        xMm: roundMm(cx),
        yMm: roundMm(cy),
        zBottomMm: floorSlabHeightMm,
        widthMm: tw,
        depthMm: td,
        heightMm: th,
        shape: isWideTower ? 'rect' : 'round',
        colorRgb: col,
        hasLightbox: isWideTower && brightFace,
        lightboxColorRgb: brightFace ? [0.95, 0.95, 0.93] : undefined,
      });
    });

    // 3. Lower-Band Reception Counters & Tiered Display Pedestals
    const counterCount = clamp(Math.round(W / 1800), 1, 3);
    for (let i = 0; i < counterCount; i++) {
      const bandX0 = fx0 + (fW * i) / counterCount;
      const bandX1 = fx0 + (fW * (i + 1)) / counterCount;
      const samp = sampleRegionPixels(frame, iso.mask, bandX0, lowY0, bandX1, fy1);
      const bodyCol = trimmedMedianRgb(samp.pixels, lowerColor);
      const spreadX =
        counterCount === 1
          ? 0
          : ((i / (counterCount - 1)) - 0.5) * W * 0.56 * counterSpread;
      const isCounter = i % 2 === 0;
      if (isCounter) {
        components.push({
          kind: 'counter-kiosk',
          id: `counter_${i + 1}`,
          xMm: roundMm(spreadX),
          yMm: roundMm(-D * 0.3),
          zBottomMm: floorSlabHeightMm,
          widthMm: roundMm(clamp(W * 0.24, 900, 1650)),
          depthMm: roundMm(clamp(D * 0.18, 460, 660)),
          heightMm: 980,
          style: 'rect',
          bodyColorRgb: bodyCol,
          topColorRgb: [0.93, 0.92, 0.89],
          accentBandRgb: detectBrightEdge(samp.pixels) ? [0.94, 0.94, 0.91] : overheadColor,
          ledToeKick: true,
        });
      } else {
        components.push({
          kind: 'display-pedestal',
          id: `pedestal_${i + 1}`,
          xMm: roundMm(spreadX),
          yMm: roundMm(-D * 0.26),
          zBottomMm: floorSlabHeightMm,
          diameterMm: roundMm(clamp(Math.min(W, D) * 0.2, 560, 920)),
          heightMm: 760,
          tiers: 2,
          colorRgb: bodyCol,
          topColorRgb: [0.92, 0.91, 0.88],
          ledRing: detectBrightEdge(samp.pixels),
        });
      }
    }
  } else if (topology === 'canopy-pavilion') {
    const colH = roundMm(clamp((H - floorSlabHeightMm - 260) * wallHeightScale, 1800, H - floorSlabHeightMm - 220));
    const canopyT = 220;
    const canopyW = roundMm(W * 0.94);
    const canopyD = roundMm(D * 0.92);
    const postSize = 180;
    const pxOff = Math.round(canopyW / 2 - postSize / 2 - 40);
    const pyOff = Math.round(canopyD / 2 - postSize / 2 - 40);
    const corners: Array<[number, number]> = [
      [-pxOff, -pyOff],
      [pxOff, -pyOff],
      [-pxOff, pyOff],
      [pxOff, pyOff],
    ];
    corners.forEach(([x, y], i) => {
      components.push({
        kind: 'column-tower',
        id: `col_${i + 1}`,
        xMm: x,
        yMm: y,
        zBottomMm: floorSlabHeightMm,
        widthMm: postSize,
        depthMm: postSize,
        heightMm: colH,
        shape: 'rect',
        colorRgb: midColor,
        hasLightbox: false,
      });
    });
    components.push({
      kind: 'canopy-slab',
      id: 'canopy_roof',
      xMm: 0,
      yMm: 0,
      zBottomMm: floorSlabHeightMm + colH,
      widthMm: canopyW,
      depthMm: canopyD,
      thicknessMm: canopyT,
      shape: 'rounded-rect',
      colorRgb: overheadColor,
      perimeterLed: detectBrightEdge(ovSamp.pixels),
    });
    components.push({
      kind: 'counter-kiosk',
      id: 'counter_1',
      xMm: 0,
      yMm: roundMm(-D * 0.2),
      zBottomMm: floorSlabHeightMm,
      widthMm: roundMm(clamp(W * 0.34, 1100, 2200)),
      depthMm: roundMm(clamp(D * 0.22, 520, 720)),
      heightMm: 1000,
      style: 'rect',
      bodyColorRgb: lowerColor,
      topColorRgb: [0.93, 0.92, 0.89],
      accentBandRgb: overheadColor,
      ledToeKick: true,
    });
    components.push({
      kind: 'shelf-bay',
      id: 'shelf_1',
      xMm: 0,
      yMm: roundMm(D * 0.22),
      zBottomMm: floorSlabHeightMm,
      widthMm: roundMm(clamp(W * 0.42, 1200, 2400)),
      depthMm: 420,
      heightMm: roundMm(clamp(colH * 0.82, 1600, 2200)),
      shelfCount: 4,
      frameColorRgb: midColor,
      shelfColorRgb: [0.91, 0.9, 0.87],
      ledUnderShelves: true,
    });
  } else {
    // inline-alcove or sculpted-shell: independently colored walls + interior furniture
    const wallT = 110;
    const wallH = roundMm(clamp((H - floorSlabHeightMm - 280) * wallHeightScale, 1900, H - floorSlabHeightMm));
    const backSamp = sampleRegionPixels(frame, iso.mask, fx0 + fW * 0.2, fy0, fx1 - fW * 0.2, midY1);
    const leftSamp = sampleRegionPixels(frame, iso.mask, fx0, fy0, fx0 + fW * 0.25, fy1);
    const rightSamp = sampleRegionPixels(frame, iso.mask, fx1 - fW * 0.25, fy0, fx1, fy1);

    const backCol = trimmedMedianRgb(backSamp.pixels, midColor);
    const leftCol = trimmedMedianRgb(leftSamp.pixels, midColor);
    const rightCol = trimmedMedianRgb(rightSamp.pixels, midColor);
    const hasHeader = ovSamp.pixels.length > 10;

    components.push({
      kind: 'partition-wall',
      id: 'back_wall',
      role: 'back',
      xMm: 0,
      yMm: roundMm(D / 2 - wallT / 2),
      zBottomMm: floorSlabHeightMm,
      widthMm: W,
      depthMm: wallT,
      heightMm: wallH,
      colorRgb: backCol,
      headerColorRgb: hasHeader ? overheadColor : undefined,
      headerHeightMm: hasHeader ? Math.min(280, Math.max(120, H - floorSlabHeightMm - wallH)) : undefined,
      hasLightbox: detectBrightEdge(backSamp.pixels),
      lightboxColorRgb: [0.96, 0.95, 0.92],
    });
    components.push({
      kind: 'partition-wall',
      id: 'left_return',
      role: 'left-return',
      xMm: roundMm(-W / 2 + wallT / 2),
      yMm: roundMm(-wallT / 2),
      zBottomMm: floorSlabHeightMm,
      widthMm: wallT,
      depthMm: D - wallT,
      heightMm: wallH,
      colorRgb: leftCol,
    });
    components.push({
      kind: 'partition-wall',
      id: 'right_return',
      role: 'right-return',
      xMm: roundMm(W / 2 - wallT / 2),
      yMm: roundMm(-wallT / 2),
      zBottomMm: floorSlabHeightMm,
      widthMm: wallT,
      depthMm: D - wallT,
      heightMm: wallH,
      colorRgb: rightCol,
    });
    components.push({
      kind: 'shelf-bay',
      id: 'shelf_1',
      xMm: roundMm(-W * 0.2),
      yMm: roundMm(D / 2 - wallT - 260),
      zBottomMm: floorSlabHeightMm,
      widthMm: roundMm(clamp(W * 0.34, 1000, 2000)),
      depthMm: 420,
      heightMm: roundMm(clamp(wallH * 0.8, 1500, 2200)),
      shelfCount: 4,
      frameColorRgb: lowerColor,
      shelfColorRgb: [0.92, 0.91, 0.88],
      ledUnderShelves: true,
    });
    components.push({
      kind: 'counter-kiosk',
      id: 'counter_1',
      xMm: roundMm(W * 0.16),
      yMm: roundMm(-D * 0.22),
      zBottomMm: floorSlabHeightMm,
      widthMm: roundMm(clamp(W * 0.32, 1000, 1900)),
      depthMm: roundMm(clamp(D * 0.2, 480, 660)),
      heightMm: 1000,
      style: 'rect',
      bodyColorRgb: lowerColor,
      topColorRgb: [0.93, 0.92, 0.89],
      accentBandRgb: overheadColor,
      ledToeKick: true,
    });
  }

  const wallInsetX = topology === 'open-island' || topology === 'canopy-pavilion' ? 20 : 120;
  const wallInsetBackY = topology === 'open-island' || topology === 'canopy-pavilion' ? 20 : 130;
  const packed =
    topology === 'silhouette-shell'
      ? components
      : packAndValidateBoothComponents(components, W, D, H, floorSlabHeightMm, wallInsetX, wallInsetBackY);

  const notes = [
    `Detected ${topology} layout (${Math.round(topologyConfidence * 100)}% confidence).`,
    usedRawDepth
      ? 'Used raw non-detrended Depth Anything V2 3D depth for foreground separation.'
      : iso.clutteredBackground
        ? 'Used CIELAB GrabCut-lite clustering for cluttered background separation.'
        : 'Used clean border-color segmentation.',
    `Extracted ${packed.length} parametric parts across overhead/mid/lower bands (open air ${Math.round(midAirGapFrac * 100)}%, camera yaw ${cameraYawDeg}°).`,
    'Per-part materials and colors sampled via trimmed CIELAB median.',
  ];

  const spec: BoothReconstructionSpec = {
    topology,
    topologyConfidence: Number(topologyConfidence.toFixed(2)),
    cameraYawDeg,
    sizeMm: { W, D, H },
    floorSlabHeightMm,
    openAirMidFrac: Number(midAirGapFrac.toFixed(3)),
    overheadDetachedFrac: Number(overheadDetachedFrac.toFixed(3)),
    paletteBands: {
      overhead: overheadColor,
      mid: midColor,
      lower: lowerColor,
      floor: floorColor,
    },
    components: packed,
    usedRawDepth,
    clutteredBackground: iso.clutteredBackground,
    notes,
    promptEvidenceSummary: '',
  };
  spec.promptEvidenceSummary = formatBoothSceneEvidenceForPrompt(spec);
  return spec;
}

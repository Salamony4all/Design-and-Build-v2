import { z } from 'zod';
import { validShape, type Vertex } from './wall-shape';
import {
  cleanNormalizedOutline,
  isSimplePolygon,
  polygonPerimeter,
  signedArea,
  type Point2D,
} from './polygon-clean';
import type { Rgb01 } from './spec-to-sculta';

// Image coordinates throughout this file are normalized, measured from the top left.
const unit = z.number().min(0).max(1);
const color = z.tuple([unit, unit, unit]);
export const MAX_CUSTOM_SHAPES = 36;
export const MAX_WALL_SHAPES = 144;
export type TraceDetailMode = 'standard' | 'fine' | 'ultra';
export type RgbaTracer = (
  rgba: Uint8Array,
  width: number,
  height: number,
  detail: 'fine' | 'ultra',
) => string;
export interface FitPhotoWallOptions {
  framed?: boolean;
  detail?: TraceDetailMode;
  traceRgba?: RgbaTracer;
}
export const shapeSchema = z
  .object({
    kind: z.enum(['branch','leaf']).optional(),
    motif: z.number().int().min(0).max(1024).optional(),
    points: z
      .array(z.tuple([unit, unit]))
      .min(3)
      .max(48),
    smooth: z.array(z.boolean()).max(48).optional(),
    color,
    depth: unit,
    slats: z.number().int().min(0).max(160).optional(),
    horizontal: z.boolean().optional(),
  })
  .refine(validShape, 'Each shape must have one closed outline with no crossed edges.');
export type WallShape = z.infer<typeof shapeSchema>;
const photoBox = z
  .object({ left: unit, right: unit, top: unit, bottom: unit })
  .refine((r) => r.left < r.right && r.top < r.bottom);
export type PhotoBox = z.infer<typeof photoBox>;
const region = z
  .object({
    left: unit,
    right: unit,
    top: unit,
    bottom: unit,
    color,
    depth: unit,
    slats: z.number().int().min(0).max(160),
    horizontal: z.boolean().optional(),
  })
  .refine((r) => r.left < r.right && r.top < r.bottom);
export const photoWallSchema = z.object({
  version: z.literal(1),
  preservePaint: z.boolean().optional(),
  backing: color,
  panels: z.array(region).max(36),
  shapes: z.array(shapeSchema).max(MAX_WALL_SHAPES).optional(),
  referenceBox: photoBox.optional(),
  sourceCrop: photoBox.optional(),
  panelOrder: z.array(z.number().int().min(0).max(35)).max(36).optional(),
  sweepBox: photoBox.optional(),
  sweepEnds: z.object({ near: unit, far: unit }).optional(),
  reliefBox: photoBox.optional(),
  circle: z.object({ x: unit, y: unit, rx: unit, ry: unit, color, depth: unit }).optional(),
  sweep: z
    .object({
      horizontal: z.boolean(),
      start: unit,
      end: unit,
      nearStart: z.boolean(),
      color,
      depth: unit,
      samples: z.array(unit).length(17),
      led: z.boolean(),
    })
    .refine((s) => s.end - s.start >= 0.15)
    .optional(),
  relief: z
    .object({
      width: z.number().int().min(64).max(320),
      height: z.number().int().min(64).max(320),
      sourceAspect: z.number().positive().max(16),
      dataBase64: z.string().max(280000),
      cncHeightmapPngBase64: z.string().max(150000),
      color,
    })
    .optional(),
});
export type PhotoWall = z.infer<typeof photoWallSchema>;
export interface PhotoSamples {
  width: number;
  height: number;
  rgb: Uint8Array;
  depth: Float32Array;
}

const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1] ?? 0;
const rounded = (x: number) => Math.round(x * 10000) / 10000;

function edges({ width: w, height: h, rgb, depth }: PhotoSamples) {
  const gray = new Float32Array(w * h);
  const gx = new Float32Array(w * h),
    gy = new Float32Array(w * h);
  const cols = new Float32Array(w),
    rows = new Float32Array(h);
  const rising = new Float32Array(w);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = rgb[3 * i] * 0.299 + rgb[3 * i + 1] * 0.587 + rgb[3 * i + 2] * 0.114;
  }
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      // Central differences plus a wider depth baseline for shallow steps.
      const dx = gray[i + 1] - gray[i - 1],
        dy = gray[i + w] - gray[i - w];
      gx[i] = dx;
      gy[i] = dy;
      const ax = Math.abs(dx),
        ay = Math.abs(dy);
      // Repeated grooves in dark wood often differ by only a few gray levels.
      // Accept them only in the periodicity detector, never as individual seams.
      if (dx > 2 * ay && dx > 3) rising[x] += 1 / h;
      if (ax > 2 * ay && ax > 9) {
        cols[x] += (1 + Math.min(1, Math.abs(depth[i + 2] - depth[i - 2]) * 3)) / h;
      }
      if (ay > 2 * ax && ay > 9)
        rows[y] += (1 + Math.min(1, Math.abs(depth[i + 2 * w] - depth[i - 2 * w]) * 3)) / w;
    }
  return { gx, gy, cols, rows, rising, gray };
}

function peaks(a: Float32Array, min: number) {
  const result: number[] = [];
  for (let i = 2; i < a.length - 2; i++) {
    if (a[i] >= min && a[i] > a[i - 1] && a[i] >= a[i + 1]) result.push(i);
  }
  return result;
}

interface Run {
  left: number;
  right: number;
  count: number;
}
// Separate rising edges prevent counting both sides of each batten.
function flutes(profile: Float32Array) {
  const xs = peaks(profile, 0.31);
  const runs: Run[] = [];
  for (let i = 0; i + 4 < xs.length;) {
    let j = i + 1;
    const first = xs[j] - xs[i];
    if (first >= 3 && first <= profile.length * 0.065) {
      while (j + 1 < xs.length) {
        const pitch = (xs[j] - xs[i]) / (j - i);
        if (Math.abs(xs[j + 1] - xs[j] - pitch) > Math.max(1.6, pitch * 0.24)) break;
        j++;
      }
    }
    if (j - i < 4) {
      i++;
      continue;
    }
    const pitch = (xs[j] - xs[i]) / (j - i);
    const left = Math.max(runs.at(-1)?.right ?? 0, Math.round(xs[i] - 0.25 * pitch));
    const right = Math.min(profile.length, Math.round(xs[j] + 0.75 * pitch));
    const last = runs.at(-1);
    const previousPitch = last && (last.right - last.left) / last.count;
    // Bridge short fragments caused by interrupted or aliased grooves. Larger
    // bays with different pitches should retain independent counts.
    const fragment = last && Math.min(last.right - last.left, right - left) < profile.length * 0.08;
    if (
      last &&
      previousPitch &&
      left - last.right <= (fragment ? 2.6 : 1.5) * pitch &&
      Math.abs(previousPitch - pitch) < (fragment ? 0.3 : 0.15) * pitch
    ) {
      const missing = Math.round((left - last.right) / pitch);
      last.right = right;
      last.count = Math.min(160, last.count + j - i + 1 + missing);
    } else {
      runs.push({ left, right, count: Math.min(160, j - i + 1) });
    }
    i = j + 1;
  }
  // Snap narrow border gaps to the neighboring panels, keeping one shared seam.
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    if (i === 0 && run.left < profile.length * 0.035) run.left = 0;
    if (i === runs.length - 1 && run.right > profile.length * 0.965) run.right = profile.length;
    if (i > 0 && run.left - runs[i - 1].right < profile.length * 0.035) {
      const joint = Math.round((run.left + runs[i - 1].right) / 2);
      runs[i - 1].right = joint;
      run.left = joint;
    }
  }
  return runs;
}

// Vote along both image-gradient normals. Check angular coverage independently
// so parallel seams, the corners of rectangles and short arcs cannot win.
type Ring = { x: number; y: number; r: number; score: number };
function findCircle(w: number, h: number, edgesX: Float32Array, edgesY: Float32Array, secondary?: Ring[]) {
  // Rasterized arcs have staircase normals. Average a small neighborhood
  // before voting so that the normals converge at the center of the circle.
  const gx = new Float32Array(w * h),
    gy = new Float32Array(w * h);
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      for (let k = -2; k <= 2; k++)
        for (let j = -2; j <= 2; j++) {
          gx[i] += edgesX[i + k * w + j] / 10;
          gy[i] += edgesY[i + k * w + j] / 10;
        }
    }
  const size = Math.min(w, h),
    min = Math.max(9, Math.round(size * 0.065)),
    max = Math.floor(size * 0.39);
  const bins = Math.ceil(w / 4);
  const votes = new Uint32Array(bins * Math.ceil(h / 4));
  const points: number[] = [];
  for (let i = 0; i < gx.length; i++) {
    if (Math.abs(gx[i]) < 5 || Math.abs(gy[i]) < 5 || Math.hypot(gx[i], gy[i]) < 24) continue;
    points.push(i);
  }
  for (let k = 0; k < points.length; k += Math.max(1, Math.ceil(points.length / 18000))) {
    const i = points[k],
      len = Math.hypot(gx[i], gy[i]);
    const dx = gx[i] / len,
      dy = gy[i] / len;
    for (let r = min; r <= max; r += 3)
      for (const sign of [-1, 1]) {
        const x = (i % w) + sign * r * dx,
          y = Math.floor(i / w) + sign * r * dy;
        if (x >= min && y >= min && x < w - min && y < h - min) votes[(y >> 2) * bins + (x >> 2)]++;
      }
  }
  let best: Ring | undefined;
  const candidates: Ring[] = [];
  const centers = Array.from(votes.keys())
    .filter((i) => votes[i] >= 6)
    .sort((a, b) => votes[b] - votes[a])
    .slice(0, secondary ? 96 : 32);
  for (const c of centers) {
    const x = (c % bins) * 4 + 2,
      y = Math.floor(c / bins) * 4 + 2;
    const bound = Math.min(max, x - 2, w - 3 - x, y - 2, h - 3 - y);
    const radiusVotes = new Uint32Array(max + 3);
    for (const i of points) {
      const dx = (i % w) - x,
        dy = Math.floor(i / w) - y;
      const r = Math.round(Math.hypot(dx, dy));
      if (r < min || r > bound || Math.abs(dx * gy[i] - dy * gx[i]) > 0.3 * r * Math.hypot(gx[i], gy[i]))
        continue;
      for (let j = r - 2; j <= r + 2; j++) radiusVotes[j]++;
    }
    let r = min;
    for (let j = min + 1; j <= bound; j++) if (radiusVotes[j] > radiusVotes[r]) r = j;
    if (radiusVotes[r] < 24) continue;
    let score = 0,
      positive = 0;
    for (let k = 0; k < 64; k++) {
      const u = Math.cos((k * Math.PI) / 32),
        v = Math.sin((k * Math.PI) / 32);
      for (let dr = -2; dr <= 2; dr++) {
        const i = Math.round(y + (r + dr) * v) * w + Math.round(x + (r + dr) * u);
        const radial = Math.abs(gx[i] * u + gy[i] * v);
        if (radial > 16 && radial > 2.5 * Math.abs(gx[i] * v - gy[i] * u)) {
          score++;
          if (gx[i] * u + gy[i] * v > 0) positive++;
          break;
        }
      }
    }
    // Text, leaves and parallel strips can vote along a ring, but a real
    // medallion has coherent contrast on the majority of its perimeter.
    // An illuminated rim or a two-tone disc may reverse polarity along
    // its contour. In that case require either nearly complete coverage
    // or a dominant centre supported by a dense set of radial normals.
    const coherent = Math.max(positive, score - positive) >= 0.78 * score;
    const dominant = votes[c] >= Math.max(r * 4, votes[centers[0]] * 0.94);
    if (secondary && score >= 37 && Math.max(positive, score - positive) >= 0.94 * score && votes[c] >= r * 4)
      candidates.push({ x, y, r, score });
    if (score >= 49 && (coherent || score >= 58 || dominant) && (!best || score > best.score))
      best = { x, y, r, score };
  }
  // Require agreement between neighboring centre bins before admitting
  // another disc. Reflections at the rim of the first disc are excluded.
  if (best && secondary) {
    const main = best;
    for (const p of candidates.sort((a, b) => b.score - a.score)) {
      if ([main, ...secondary].some((a) => Math.hypot(a.x - p.x, a.y - p.y) < a.r + p.r)) continue;
      if (
        !candidates.some((a) => a !== p && Math.hypot(a.x - p.x, a.y - p.y) <= 6 && Math.abs(a.r - p.r) <= 3)
      )
        continue;
      secondary.push(p);
      if (secondary.length === 3) break;
    }
  }
  return best;
}

type DetectedCircle = ReturnType<typeof findCircle>;

// Track one continuous boundary, moving at most two pixels per scan line.
// Gaps at an occluding medallion are bridged by the continuity cost.
function traceSweep(
  img: PhotoSamples,
  e: ReturnType<typeof edges>,
  horizontal: boolean,
  runs: Run[],
  circle: DetectedCircle,
) {
  const { width: w, height: h, depth } = img;
  // Limit a horizontal sweep to the widest panel between fluted banks.
  let from = 0,
    to = horizontal ? w : h;
  if (horizontal && runs.length) {
    const gaps = runs.map((r, i) => [runs[i - 1]?.right ?? 0, r.left]);
    gaps.push([runs[runs.length - 1].right, w]);
    [from, to] = gaps.sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];
    if (to - from < w * 0.18) return;
  }
  const n = to - from,
    m = horizontal ? h : w;
  const index = (t: number, p: number) => (horizontal ? p * w + t + from : t * w + p);
  const axis = horizontal ? e.gy : e.gx;
  const profile = horizontal ? e.rows : e.cols;
  const stride = horizontal ? w : 1;
  const start = Math.max(3, Math.ceil(m * 0.055)),
    end = m - start;
  const evidence = new Float32Array(n * m);
  const prev = new Int8Array(n * m);
  let costs = new Float32Array(m);
  let next = new Float32Array(m);
  for (let t = 0; t < n; t++) {
    for (let p = start; p < end; p++) {
      const i = index(t, p),
        x = i % w,
        y = Math.floor(i / w);
      const blocked =
        profile[p] > 0.48 ||
        runs.some((r) => x >= r.left - 2 && x <= r.right + 2) ||
        (circle && Math.hypot(x - circle.x, y - circle.y) < circle.r + 5);
      const edge = Math.abs(axis[i]);
      const d = Math.abs(depth[i + 3 * stride] - depth[i - 3 * stride]);
      const power = blocked || edge < 10 ? 0 : Math.min(1, edge / 52) + Math.min(0.5, d * 1.8);
      evidence[t * m + p] = power;
      let score = costs[p],
        offset = 0;
      for (let j = -2; j <= 2; j++) {
        const s = costs[p + j] - 0.13 * Math.abs(j);
        if (s > score) {
          score = s;
          offset = j;
        }
      }
      next[p] = score + power;
      prev[t * m + p] = offset;
    }
    [next, costs] = [costs, next];
  }
  let p = costs.indexOf(Math.max(...costs));
  const path = new Array<number>(n);
  let support = 0,
    positive = 0,
    light = 0;
  const a: number[] = [],
    b: number[] = [];
  for (let t = n - 1; t >= 0; t--) {
    path[t] = p;
    if (evidence[t * m + p] > 0.32) {
      support++;
      const i = index(t, p);
      if (axis[i] > 0) positive++;
      if (
        Math.max(e.gray[i - stride], e.gray[i + stride]) > 232 &&
        Math.abs(e.gray[i - 3 * stride] - e.gray[i + 3 * stride]) > 28
      )
        light++;
      a.push(depth[i - 3 * stride]);
      b.push(depth[i + 3 * stride]);
    }
    p += prev[t * m + p];
  }
  if (support < n * 0.52 || Math.max(positive, support - positive) < 0.76 * support) return;
  const raw = Array.from({ length: 17 }, (_, j) => {
    const center = Math.round(((n - 1) * j) / 16),
      radius = Math.ceil(n / 36);
    return median(path.slice(Math.max(0, center - radius), center + radius + 1)) / m;
  });
  const samples = raw.map((x, i) => rounded((2 * x + (raw[i - 1] ?? x) + (raw[i + 1] ?? x)) / 4));
  const deviation = Math.max(
    ...samples.map((x, i) => Math.abs(x - samples[0] - ((samples[16] - samples[0]) * i) / 16)),
  );
  if (deviation < 0.045 || Math.max(...samples) - Math.min(...samples) < 0.065) return;
  const nearStart = median(a) > median(b);
  return {
    score: support / n,
    start: from / (horizontal ? w : h),
    end: to / (horizontal ? w : h),
    horizontal,
    nearStart,
    samples,
    led: light > support * 0.35,
  };
}

export function fitPhotoWall(
  img: PhotoSamples,
  framedOrOptions: boolean | FitPhotoWallOptions = false,
): PhotoWall {
  const opts: FitPhotoWallOptions =
    typeof framedOrOptions === 'boolean' ? { framed: framedOrOptions } : framedOrOptions;
  const framed = !!opts.framed;
  const detail: TraceDetailMode = opts.detail ?? 'standard';
  const { width: w, height: h, rgb, depth } = img;
  if (Math.min(w, h) < 64 || Math.max(w, h) > 768 || rgb.length !== 3 * w * h || depth.length !== w * h)
    throw new Error('Use a larger, tightly cropped wall photo.');
  const e = edges(img);
  const runs = flutes(e.rising);
  const secondary: Ring[] = [];
  const ring = findCircle(w, h, e.gx, e.gy, framed ? secondary : undefined);
  function sample(x: number, y: number, rx: number, ry: number, fluted = false) {
    const channels: number[][] = [[], [], [], []];
    for (let j = 0; j < 13; j++)
      for (let k = 0; k < 13; k++) {
        const i =
          Math.floor(clamp(y + (j / 6 - 1) * ry, 0, h - 1)) * w +
          Math.floor(clamp(x + (k / 6 - 1) * rx, 0, w - 1));
        for (let c = 0; c < 3; c++) channels[c].push(rgb[i * 3 + c]);
        channels[3].push(depth[i]);
      }
    // Sample the lit battens instead of the dark reveals between them.
    const tone = (a: number[]) => (fluted ? a.sort((a, b) => a - b)[Math.floor(a.length * 0.75)] : median(a));
    return {
      color: channels.slice(0, 3).map((a) => rounded(tone(a) / 255)) as Rgb01,
      depth: rounded(median(channels[3])),
    };
  }
  const fit: PhotoWall = { version: 1, panels: [], backing: sample(w / 2, h / 2, w * 0.48, h * 0.48).color };
  if (ring) {
    const { x, y, r } = ring;
    fit.circle = { x: x / w, y: y / h, rx: r / w, ry: r / h, ...sample(x, y, r * 0.45, r * 0.45) };
    if (secondary.length)
      fit.shapes = secondary.map(({ x, y, r }) => ({
        points: Array.from({ length: 12 }, (_, i): [number, number] => [
          (x + r * Math.cos((i * Math.PI) / 6)) / w,
          (y + r * Math.sin((i * Math.PI) / 6)) / h,
        ]),
        smooth: Array(12).fill(true),
        ...sample(x, y, r * 0.45, r * 0.45),
      }));
  }
  const path = [traceSweep(img, e, false, runs, ring), traceSweep(img, e, true, runs, ring)].sort(
    (a, b) => (b?.score ?? 0) - (a?.score ?? 0),
  )[0];
  if (path) {
    const { horizontal, nearStart, samples, led, start, end } = path;
    const midX = ((start + end) * w) / 2;
    const low = horizontal ? 0 : Math.max(0, ...runs.map((r) => r.right / w).filter((b) => b < samples[8]));
    const high = horizontal ? 1 : Math.min(1, ...runs.map((r) => r.left / w).filter((b) => b > samples[8]));
    const p = (samples[8] + (nearStart ? low : high)) / 2;
    const back = (samples[8] + (nearStart ? high : low)) / 2;
    fit.backing = sample(
      horizontal ? midX : back * w,
      horizontal ? back * h : h / 2,
      w * 0.03,
      h * 0.03,
    ).color;
    fit.sweep = {
      start,
      end,
      horizontal,
      nearStart,
      samples,
      led,
      ...sample(horizontal ? midX : p * w, horizontal ? p * h : h / 2, w * 0.025, h * 0.025),
    };
  }

  function breaks(profile: Float32Array, vertical: boolean) {
    const size = profile.length;
    const out = vertical ? [0, ...runs.flatMap((r) => [r.left, r.right]), size] : [0, size];
    for (const x of peaks(profile, 0.54).sort((a, b) => profile[b] - profile[a])) {
      if (out.length >= (vertical ? 10 : 5)) break;
      if (vertical && runs.some((r) => x >= r.left && x <= r.right)) continue;
      if (out.every((b) => Math.abs(x - b) > size * 0.055)) out.push(x);
    }
    return [...new Set(out)].sort((a, b) => a - b);
  }
  const xs = breaks(e.cols, true),
    ys = breaks(e.rows, false);
  if (xs.length > 2 || ys.length > 2 || runs.length) {
    for (let i = 1; i < xs.length; i++) {
      const left = xs[i - 1],
        right = xs[i];
      if (right - left < w * 0.025) continue;
      const run = runs.find((r) => left === r.left && right === r.right);
      for (let j = 1; j < ys.length; j++) {
        const top = ys[j - 1],
          bottom = ys[j];
        const finish = sample(
          (left + right) / 2,
          (top + bottom) / 2,
          (right - left) * 0.41,
          (bottom - top) * 0.41,
          !!run,
        );
        fit.panels.push({
          left: left / w,
          right: right / w,
          top: top / h,
          bottom: bottom / h,
          slats: run?.count ?? 0,
          ...finish,
        });
      }
    }
  }
  if (fit.panels.length > 36) fit.panels = fit.panels.slice(0, 36);
  if (detail === 'fine' || detail === 'ultra') {
    const organic = extractFineOrganicShapes(img, {
      detail,
      circle: fit.circle,
      panels: fit.panels,
      traceRgba: opts.traceRgba,
    });
    if (organic.length) {
      const existing = fit.shapes ?? [];
      const room = Math.max(0, MAX_WALL_SHAPES - existing.length);
      fit.shapes = [...existing, ...organic.slice(0, room)];
    }
  }
  return fit;
}

/**
 * Parses SVG `<path>` elements (such as output from `@visioncortex/vtracer`)
 * into closed 2D pixel polylines. Supports M/m, L/l, H/h, V/v, C/c, S/s, Q/q,
 * T/t, Z/z, compound subpaths, and `translate(tx, ty)` transforms.
 */
export function parseSvgPathsToPolygons(svg: string): Point2D[][] {
  const polygons: Point2D[][] = [];
  const pathTagRe = /<path\b([^>]*)\/?>/gi;
  let tagMatch: RegExpExecArray | null;

  while ((tagMatch = pathTagRe.exec(svg)) !== null) {
    const attrs = tagMatch[1];
    const fillMatch = /\bfill\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const fill = fillMatch?.[1]?.trim().toLowerCase() ?? '';
    if (fill === 'none' || fill === '#fff' || fill === '#ffffff' || fill === 'white') continue;

    const dMatch = /\bd\s*=\s*["']([^"']+)["']/i.exec(attrs);
    if (!dMatch) continue;

    let tx = 0;
    let ty = 0;
    const tfMatch = /\btransform\s*=\s*["'][^"']*translate\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(?:[\s,]+([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?))?\s*\)/i.exec(
      attrs,
    );
    if (tfMatch) {
      tx = Number(tfMatch[1]) || 0;
      ty = Number(tfMatch[2]) || 0;
    }

    const tokens = dMatch[1].match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/g);
    if (!tokens || !tokens.length) continue;

    let i = 0;
    let cmd = '';
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    let lastCtrlX = 0;
    let lastCtrlY = 0;
    let prevCmd = '';
    let current: Point2D[] = [];

    const pushPt = (x: number, y: number) => {
      const px = x + tx;
      const py = y + ty;
      const prev = current[current.length - 1];
      if (!prev || Math.hypot(prev[0] - px, prev[1] - py) > 1e-4) {
        current.push([px, py]);
      }
    };
    const flush = () => {
      if (current.length >= 3) {
        const first = current[0];
        const last = current[current.length - 1];
        if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-4) current.pop();
        if (current.length >= 3) polygons.push(current);
      }
      current = [];
    };
    const nextNum = () => (i < tokens.length ? Number(tokens[i++]) : 0);
    const isCmd = (tok?: string) => !!tok && /^[a-zA-Z]$/.test(tok);

    while (i < tokens.length) {
      if (isCmd(tokens[i])) {
        cmd = tokens[i++];
      }
      if (!cmd) break;

      if (cmd === 'Z' || cmd === 'z') {
        flush();
        cx = sx;
        cy = sy;
        prevCmd = cmd;
        cmd = '';
        continue;
      }

      if (cmd === 'M' || cmd === 'm') {
        flush();
        const x = nextNum();
        const y = nextNum();
        if (cmd === 'm') {
          cx += x;
          cy += y;
        } else {
          cx = x;
          cy = y;
        }
        sx = cx;
        sy = cy;
        pushPt(cx, cy);
        prevCmd = cmd;
        cmd = cmd === 'm' ? 'l' : 'L';
        continue;
      }

      if (cmd === 'L' || cmd === 'l') {
        const x = nextNum();
        const y = nextNum();
        cx = cmd === 'l' ? cx + x : x;
        cy = cmd === 'l' ? cy + y : y;
        pushPt(cx, cy);
        prevCmd = cmd;
        continue;
      }

      if (cmd === 'H' || cmd === 'h') {
        const x = nextNum();
        cx = cmd === 'h' ? cx + x : x;
        pushPt(cx, cy);
        prevCmd = cmd;
        continue;
      }

      if (cmd === 'V' || cmd === 'v') {
        const y = nextNum();
        cy = cmd === 'v' ? cy + y : y;
        pushPt(cx, cy);
        prevCmd = cmd;
        continue;
      }

      if (cmd === 'C' || cmd === 'c' || cmd === 'S' || cmd === 's') {
        const rel = cmd === 'c' || cmd === 's';
        const isSmooth = cmd === 'S' || cmd === 's';
        let x1: number;
        let y1: number;
        if (isSmooth) {
          if (prevCmd === 'C' || prevCmd === 'c' || prevCmd === 'S' || prevCmd === 's') {
            x1 = 2 * cx - lastCtrlX;
            y1 = 2 * cy - lastCtrlY;
          } else {
            x1 = cx;
            y1 = cy;
          }
        } else {
          const rx1 = nextNum();
          const ry1 = nextNum();
          x1 = rel ? cx + rx1 : rx1;
          y1 = rel ? cy + ry1 : ry1;
        }
        const rx2 = nextNum();
        const ry2 = nextNum();
        const rx = nextNum();
        const ry = nextNum();
        const x2 = rel ? cx + rx2 : rx2;
        const y2 = rel ? cy + ry2 : ry2;
        const x = rel ? cx + rx : rx;
        const y = rel ? cy + ry : ry;

        const chord = Math.hypot(x - cx, y - cy);
        const steps = Math.max(2, Math.min(6, Math.ceil(chord / 4)));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const u = 1 - t;
          const px =
            u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x;
          const py =
            u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y;
          pushPt(px, py);
        }
        lastCtrlX = x2;
        lastCtrlY = y2;
        cx = x;
        cy = y;
        prevCmd = cmd;
        continue;
      }

      if (cmd === 'Q' || cmd === 'q' || cmd === 'T' || cmd === 't') {
        const rel = cmd === 'q' || cmd === 't';
        const isSmooth = cmd === 'T' || cmd === 't';
        let x1: number;
        let y1: number;
        if (isSmooth) {
          if (prevCmd === 'Q' || prevCmd === 'q' || prevCmd === 'T' || prevCmd === 't') {
            x1 = 2 * cx - lastCtrlX;
            y1 = 2 * cy - lastCtrlY;
          } else {
            x1 = cx;
            y1 = cy;
          }
        } else {
          const rx1 = nextNum();
          const ry1 = nextNum();
          x1 = rel ? cx + rx1 : rx1;
          y1 = rel ? cy + ry1 : ry1;
        }
        const rx = nextNum();
        const ry = nextNum();
        const x = rel ? cx + rx : rx;
        const y = rel ? cy + ry : ry;
        const chord = Math.hypot(x - cx, y - cy);
        const steps = Math.max(2, Math.min(5, Math.ceil(chord / 4)));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const u = 1 - t;
          pushPt(u * u * cx + 2 * u * t * x1 + t * t * x, u * u * cy + 2 * u * t * y1 + t * t * y);
        }
        lastCtrlX = x1;
        lastCtrlY = y1;
        cx = x;
        cy = y;
        prevCmd = cmd;
        continue;
      }

      // Skip unsupported command arguments safely
      i++;
    }
    flush();
  }

  return polygons;
}

/**
 * Pure-TS full-resolution adaptive fallback contour tracer used only when a
 * Node `@visioncortex/vtracer` tracer callback is not injected (e.g. client-only calls).
 */
function fallbackTraceBinaryRgba(
  rgba: Uint8Array,
  w: number,
  h: number,
  detail: 'fine' | 'ultra',
): Point2D[][] {
  const n = w * h;
  const fg = new Uint8Array(n);
  const threshold = detail === 'ultra' ? 215 : 200;
  for (let i = 0; i < n; i++) {
    fg[i] = rgba[i * 4] < threshold ? 1 : 0;
  }
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const polygons: Point2D[][] = [];
  const minPixels = detail === 'ultra' ? 8 : 12;

  for (let start = 0; start < n; start++) {
    if (!fg[start] || visited[start]) continue;
    let count = 1;
    queue[0] = start;
    visited[start] = 1;
    for (let qi = 0; qi < count; qi++) {
      const p = queue[qi];
      const x = p % w;
      const y = (p / w) | 0;
      if (x > 0 && fg[p - 1] && !visited[p - 1]) {
        visited[p - 1] = 1;
        queue[count++] = p - 1;
      }
      if (x + 1 < w && fg[p + 1] && !visited[p + 1]) {
        visited[p + 1] = 1;
        queue[count++] = p + 1;
      }
      if (y > 0 && fg[p - w] && !visited[p - w]) {
        visited[p - w] = 1;
        queue[count++] = p - w;
      }
      if (y + 1 < h && fg[p + w] && !visited[p + w]) {
        visited[p + w] = 1;
        queue[count++] = p + w;
      }
    }
    if (count < minPixels) continue;

    // Trace outer boundary via directed pixel edges (same technique as trace-photo, no downsampling)
    const comp = new Uint8Array(n);
    for (let qi = 0; qi < count; qi++) comp[queue[qi]] = 1;
    const stride = w + 1;
    const next = new Map<number, number[]>();
    const addEdge = (a: number, b: number) => {
      const list = next.get(a);
      if (list) list.push(b);
      else next.set(a, [b]);
    };
    for (let qi = 0; qi < count; qi++) {
      const p = queue[qi];
      const x = p % w;
      const y = (p / w) | 0;
      const a = y * stride + x;
      if (y === 0 || !comp[p - w]) addEdge(a, a + 1);
      if (x === w - 1 || !comp[p + 1]) addEdge(a + 1, a + 1 + stride);
      if (y === h - 1 || !comp[p + w]) addEdge(a + 1 + stride, a + stride);
      if (x === 0 || !comp[p - 1]) addEdge(a + stride, a);
    }
    let bestLoop: Point2D[] = [];
    let bestArea = 0;
    while (next.size > 0) {
      const startVertex = next.keys().next().value as number;
      const loop: Point2D[] = [];
      let curr = startVertex;
      let guard = 0;
      while (guard++ < count * 4 + 16) {
        const targets = next.get(curr);
        if (!targets || !targets.length) break;
        const nxt = targets.pop()!;
        if (!targets.length) next.delete(curr);
        loop.push([curr % stride, Math.floor(curr / stride)]);
        curr = nxt;
        if (curr === startVertex) break;
      }
      if (loop.length >= 3) {
        const a = Math.abs(signedArea(loop));
        if (a > bestArea) {
          bestArea = a;
          bestLoop = loop;
        }
      }
    }
    if (bestLoop.length >= 3) polygons.push(bestLoop);
  }
  return polygons;
}

/**
 * Computes principal-axis elongation of a 2D polygon via 2x2 covariance eigenvalues.
 */
function polygonElongation(points: readonly Point2D[]): number {
  const n = points.length;
  if (n < 3) return 1;
  let mx = 0;
  let my = 0;
  for (const [x, y] of points) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of points) {
    const dx = x - mx;
    const dy = y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  sxx /= n;
  syy /= n;
  sxy /= n;
  const trace = sxx + syy;
  const disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
  const l1 = Math.max(1e-6, (trace + disc) * 0.5);
  const l2 = Math.max(1e-6, (trace - disc) * 0.5);
  return Math.sqrt(l1 / l2);
}

function pointInPolygon2D(px: number, py: number, poly: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface FineOrganicExtractOptions {
  detail: 'fine' | 'ultra';
  circle?: PhotoWall['circle'];
  panels?: PhotoWall['panels'];
  traceRgba?: RgbaTracer;
  motifStart?: number;
}

// A thin stem may cross a backlit disc and continue onto the bare wall.
// Follow narrow, high-contrast runs on both sides of the lower arc, keeping
// the exterior portion separate so it has its own flush mounting plane.
function lowerStemContours(
  img: PhotoSamples,
  cx: number, cy: number, rx: number, ry: number,
  signedContrast: (luma: number) => number, threshold: number,
): Point2D[][] {
  const { width: w, height: h, rgb } = img;
  const seedRow = Math.ceil(cy + ry);
  if (seedRow >= h - 3) return [];
  const active = (x: number, y: number) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return false;
    const k = 3 * (y * w + x);
    return signedContrast(0.299 * rgb[k] + 0.587 * rgb[k + 1] + 0.114 * rgb[k + 2]) >= threshold;
  };
  const maxWidth = Math.max(4, Math.ceil(rx * 0.14));
  const drift = Math.max(1, Math.ceil(rx * 0.02));
  function run(x: number, y: number) {
    let left = x, right = x + 1;
    while (active(left - 1, y) && right - left <= maxWidth) left--;
    while (active(right, y) && right - left <= maxWidth) right++;
    return { left, right, y };
  }
  const contours: Point2D[][] = [];
  for (let x = Math.max(0, Math.floor(cx - rx * 0.7)); x < Math.min(w, cx + rx * 0.7); x++) {
    if (!active(x, seedRow)) continue;
    const seed = run(x, seedRow);
    x = seed.right - 1;
    if (seed.right - seed.left > maxWidth) continue;
    const follow = (dir: 1 | -1) => {
      const rows = [];
      let center = Math.floor((seed.left + seed.right) / 2);
      for (let y = seedRow + dir; y >= Math.max(0, cy) && y < h; y += dir) {
        let candidate: number | undefined;
        for (let d = 0; d <= drift && candidate === undefined; d++) {
          if (active(center - d, y)) candidate = center - d;
          else if (active(center + d, y)) candidate = center + d;
        }
        if (candidate === undefined) break;
        const next = run(candidate, y);
        if (next.right - next.left > maxWidth) break;
        center = Math.floor((next.left + next.right) / 2);
        rows.push(next);
        if (dir < 0 && Math.hypot((center - cx) / rx, (y - cy) / ry) < 0.88) break;
      }
      return rows;
    };
    const inside = follow(-1), outside = follow(1);
    const top = inside.at(-1);
    if (!top || Math.hypot(((top.left + top.right) / 2 - cx) / rx, (top.y - cy) / ry) > 0.9) continue;
    if (outside.length < Math.max(5, ry * 0.16)) continue;
    const rows = [...inside.reverse(), seed, ...outside].filter(({ left, right, y }) => {
      const nearX = clamp(cx, left, right);
      return Math.hypot((nearX - cx) / rx, (y - cy) / ry) >= 1;
    });
    if (rows.length >= 3) {
      contours.push([
        ...rows.map(({ left, y }): Point2D => [left, y]),
        ...rows.reverse().map(({ right, y }): Point2D => [right, y]),
      ]);
    }
  }
  return contours;
}

/**
 * High-resolution regional organic botanical tracer (`Fine` / `Ultra` modes).
 * Runs `@visioncortex/vtracer` (when injected via `traceRgba`, or full-resolution
 * adaptive contour tracing otherwise) without downsampling to 223x223, cleans
 * every contour with `clipper2-ts` (`<= 48` points, strictly non-self-intersecting),
 * classifies components into `kind: 'branch' | 'leaf'`, and assigns shared `motif`
 * group IDs so trunks, branches, and small leaves inside medallions or murals are
 * preserved rather than eliminated by the 0.4% coarse area cutoff.
 */
export function extractFineOrganicShapes(
  img: PhotoSamples,
  options: FineOrganicExtractOptions,
): WallShape[] {
  const { width: w, height: h, rgb, depth } = img;
  if (Math.min(w, h) < 64 || rgb.length !== 3 * w * h || depth.length !== w * h) return [];

  const detail = options.detail;
  const circle = options.circle;
  const panels = options.panels ?? [];

  // Define high-resolution ROI (never downsample fine medallions or wall crops!)
  let roiX0 = 0;
  let roiY0 = 0;
  let roiX1 = w;
  let roiY1 = h;
  let cxPx = w * 0.5;
  let cyPx = h * 0.5;
  let rxPx = w * 0.5;
  let ryPx = h * 0.5;

  if (circle) {
    cxPx = circle.x * w;
    cyPx = circle.y * h;
    rxPx = circle.rx * w;
    ryPx = circle.ry * h;
    const pad = 4;
    roiX0 = Math.max(0, Math.floor(cxPx - rxPx - pad));
    roiY0 = Math.max(0, Math.floor(cyPx - ryPx - pad));
    roiX1 = Math.min(w, Math.ceil(cxPx + rxPx + pad));
    roiY1 = Math.min(h, Math.ceil(cyPx + ryPx + pad));
  }

  const roiW = roiX1 - roiX0;
  const roiH = roiY1 - roiY0;
  if (roiW < 24 || roiH < 24) return [];

  // Estimate ROI background RGB and luminance over valid interior samples
  const sampleR: number[] = [];
  const sampleG: number[] = [];
  const sampleB: number[] = [];
  const sampleL: number[] = [];
  const stride = Math.max(1, Math.floor(Math.min(roiW, roiH) / 48));
  for (let y = 0; y < roiH; y += stride) {
    for (let x = 0; x < roiW; x += stride) {
      const gx = roiX0 + x;
      const gy = roiY0 + y;
      if (circle) {
        const nr = Math.hypot((gx - cxPx) / Math.max(1, rxPx), (gy - cyPx) / Math.max(1, ryPx));
        if (nr > 0.82) continue;
      }
      const idx = (gy * w + gx) * 3;
      const r = rgb[idx];
      const g = rgb[idx + 1];
      const b = rgb[idx + 2];
      sampleR.push(r);
      sampleG.push(g);
      sampleB.push(b);
      sampleL.push(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }
  if (!sampleL.length) return [];
  const sortedL = sampleL.slice().sort((a, b) => a - b);
  const bgL = sortedL[sortedL.length >> 1];
  const bgR = median(sampleR);
  const bgG = median(sampleG);
  const bgB = median(sampleB);
  const tail = circle ? 0.02 : 0.05;
  const darkContrast = bgL - sortedL[Math.floor(sortedL.length * tail)];
  const lightContrast = sortedL[Math.floor(sortedL.length * (1 - tail))] - bgL;
  const preferBright = lightContrast > darkContrast * 1.15;
  const signedContrast = (l: number) => preferBright ? l - bgL : bgL - l;
  const peak = preferBright ? lightContrast : darkContrast;

  // Build contrast-enhanced, polarity-normalized full-res RGBA8 buffer for vtracer.
  // Foreground motifs become dark (low luminance) against clean white (255) background
  // so Bradley-Roth adaptive thresholding traces fine branches and leaves sharply.
  const rgba = new Uint8Array(roiW * roiH * 4);
  for (let y = 0; y < roiH; y++) {
    const gy = roiY0 + y;
    for (let x = 0; x < roiW; x++) {
      const gx = roiX0 + x;
      const out = (y * roiW + x) * 4;
      if (circle) {
        const nr = Math.hypot((gx - cxPx) / Math.max(1, rxPx), (gy - cyPx) / Math.max(1, ryPx));
        if (nr >= 1) {
          rgba[out] = 255;
          rgba[out + 1] = 255;
          rgba[out + 2] = 255;
          rgba[out + 3] = 255;
          continue;
        }
      }
      const idx = (gy * w + gx) * 3;
      const r = rgb[idx];
      const g = rgb[idx + 1];
      const b = rgb[idx + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      const lumaDiff = Math.max(0, signedContrast(luma));
      const colorDist = Math.hypot(r - bgR, g - bgG, b - bgB) * 0.65;
      // Preserve chromatic contrast (e.g. warm bronze/gold/colored motifs on neutral plaster discs)
      // while suppressing opposite-polarity neutral white rim halos.
      const dr = (r - luma) - (bgR - bgL);
      const dg = (g - luma) - (bgG - bgL);
      const db = (b - luma) - (bgB - bgL);
      const chromaDiff = Math.hypot(dr, dg, db) * 0.72;
      const fgStrength = circle
        ? Math.max(
            0,
            Math.max(lumaDiff - clamp(peak * 0.09, 6, 15), chromaDiff - 14),
          )
        : Math.max(lumaDiff, colorDist);
      const v = Math.round(clamp(255 - fgStrength * 2.2, 0, 255));
      rgba[out] = v;
      rgba[out + 1] = v;
      rgba[out + 2] = v;
      rgba[out + 3] = 255;
    }
  }

  // Vectorize full-resolution ROI via @visioncortex/vtracer (or full-res fallback)
  const rawPolys = options.traceRgba
    ? parseSvgPathsToPolygons(options.traceRgba(rgba, roiW, roiH, detail))
    : fallbackTraceBinaryRgba(rgba, roiW, roiH, detail);
  const exterior = new Set<Point2D[]>();
  if (circle && peak >= 22) {
    for (const path of lowerStemContours(img, cxPx, cyPx, rxPx, ryPx, signedContrast, Math.max(18, peak * 0.55))) {
      const poly = path.map(([x, y]): Point2D => [x - roiX0, y - roiY0]);
      exterior.add(poly);
      rawPolys.push(poly);
    }
  }

  if (!rawPolys.length) return [];

  const minNormArea = detail === 'ultra' ? 0.00004 : 0.0001;
  const maxNormArea = circle ? Math.PI * circle.rx * circle.ry * 0.72 : 0.36;
  const simplifyTol = detail === 'ultra' ? 0.0007 : 0.0012;
  const maxOrganicCount = detail === 'ultra' ? 96 : 64;
  const flutedPanels = panels.filter((p) => p.slats > 0);

  interface Candidate {
    points: Vertex[];
    pxPoly: Point2D[];
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    areaPx: number;
    spanPx: number;
    compactness: number;
    elongation: number;
    fillRatio: number;
    color: Rgb01;
    depth: number;
  }

  const candidates: Candidate[] = [];
  for (const poly of rawPolys) {
    if (poly.length < 3) continue;

    // Exclude contours that hug the unmasked ROI frame border when not inside a medallion
    if (!circle) {
      let touchesLeft = false;
      let touchesRight = false;
      let touchesTop = false;
      let touchesBottom = false;
      for (const [px, py] of poly) {
        if (px <= 1.5) touchesLeft = true;
        if (px >= roiW - 1.5) touchesRight = true;
        if (py <= 1.5) touchesTop = true;
        if (py >= roiH - 1.5) touchesBottom = true;
      }
      if (+touchesLeft + +touchesRight + +touchesTop + +touchesBottom >= 2) continue;
    }

    const normRaw: Vertex[] = poly.map(([px, py]) => [
      clamp((roiX0 + px) / w, 0, 1),
      clamp((roiY0 + py) / h, 0, 1),
    ]);

    const cleaned = cleanNormalizedOutline(normRaw, {
      maxPoints: 48,
      tolerance: simplifyTol,
    });
    if (!cleaned) continue;

    const normArea = Math.abs(signedArea(cleaned.points));
    if (normArea < minNormArea || normArea > maxNormArea) continue;

    const pxPoly: Point2D[] = cleaned.points.map(([u, v]) => [u * w, v * h]);
    const xs = pxPoly.map((p) => p[0]);
    const ys = pxPoly.map((p) => p[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const bw = maxX - minX;
    const bh = maxY - minY;
    if (bw < 2.5 && bh < 2.5) continue;

    // Keep components centered inside the medallion when tracing a medallion disc
    const centX = (minX + maxX) * 0.5;
    const centY = (minY + maxY) * 0.5;
    if (circle && !exterior.has(poly)) {
      const nr = Math.hypot((centX - cxPx) / Math.max(1, rxPx), (centY - cyPx) / Math.max(1, ryPx));
      if (nr > 0.96) continue;
    }

    // Skip elements sitting squarely inside fluted wood slat bays
    const u0 = minX / w;
    const u1 = maxX / w;
    const v0 = minY / h;
    const v1 = maxY / h;
    const boxArea = Math.max(1e-9, (u1 - u0) * (v1 - v0));
    const insideFlutes = flutedPanels.some((p) => {
      const ix = Math.max(0, Math.min(p.right, u1) - Math.max(p.left, u0));
      const iy = Math.max(0, Math.min(p.bottom, v1) - Math.max(p.top, v0));
      return (ix * iy) / boxArea > 0.5;
    });
    if (insideFlutes) continue;

    // Sample true RGB color and Depth Anything depth inside the traced polygon
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const ds: number[] = [];
    const stepX = Math.max(1, Math.floor(bw / 10));
    const stepY = Math.max(1, Math.floor(bh / 10));
    for (let y = Math.floor(minY); y <= Math.ceil(maxY); y += stepY) {
      if (y < 0 || y >= h) continue;
      for (let x = Math.floor(minX); x <= Math.ceil(maxX); x += stepX) {
        if (x < 0 || x >= w) continue;
        if (!pointInPolygon2D(x + 0.5, y + 0.5, pxPoly)) continue;
        const pIdx = y * w + x;
        rs.push(rgb[pIdx * 3]);
        gs.push(rgb[pIdx * 3 + 1]);
        bs.push(rgb[pIdx * 3 + 2]);
        ds.push(depth[pIdx]);
      }
    }
    if (!rs.length) {
      const pIdx = clamp(Math.round(centY), 0, h - 1) * w + clamp(Math.round(centX), 0, w - 1);
      rs.push(rgb[pIdx * 3]);
      gs.push(rgb[pIdx * 3 + 1]);
      bs.push(rgb[pIdx * 3 + 2]);
      ds.push(depth[pIdx]);
    }

    const rMed = median(rs);
    const gMed = median(gs);
    const bMed = median(bs);
    // Reject washed-out background artifacts with negligible color/luma separation from host surface
    const sep = Math.hypot(rMed - bgR, gMed - bgG, bMed - bgB);
    if (sep < 16) continue;
    const medLuma = 0.299 * rMed + 0.587 * gMed + 0.114 * bMed;
    const medChroma = Math.hypot(
      (rMed - medLuma) - (bgR - bgL),
      (gMed - medLuma) - (bgG - bgL),
      (bMed - medLuma) - (bgB - bgL),
    );
    if (circle && signedContrast(medLuma) < 8 && medChroma < 18) continue;

    const areaPx = Math.abs(signedArea(pxPoly));
    const perimPx = polygonPerimeter(pxPoly);
    const compactness = perimPx > 1e-6 ? (4 * Math.PI * areaPx) / (perimPx * perimPx) : 0;
    const elongation = polygonElongation(pxPoly);
    const fillRatio = areaPx / Math.max(1, bw * bh);
    const spanPx = Math.hypot(bw, bh);

    if (!isSimplePolygon(cleaned.points, 1e-6, 1e-5)) continue;

    candidates.push({
      points: cleaned.points,
      pxPoly,
      minX,
      maxX,
      minY,
      maxY,
      areaPx,
      spanPx,
      compactness,
      elongation,
      fillRatio,
      color: [rounded(rMed / 255), rounded(gMed / 255), rounded(bMed / 255)],
      depth: rounded(median(ds)),
    });
  }

  if (!candidates.length) return [];

  // Deduplicate nearly identical overlapping contours (keeps the higher-area contour)
  candidates.sort((a, b) => b.areaPx - a.areaPx);
  const unique: Candidate[] = [];
  for (const c of candidates) {
    const dup = unique.some((u) => {
      const ix = Math.max(0, Math.min(u.maxX, c.maxX) - Math.max(u.minX, c.minX));
      const iy = Math.max(0, Math.min(u.maxY, c.maxY) - Math.max(u.minY, c.minY));
      const inter = ix * iy;
      const aC = Math.max(1, (c.maxX - c.minX) * (c.maxY - c.minY));
      const aU = Math.max(1, (u.maxX - u.minX) * (u.maxY - u.minY));
      return inter > 0.85 * Math.min(aC, aU) && Math.abs(aC - aU) / Math.max(aC, aU) < 0.25;
    });
    if (!dup) unique.push(c);
    if (unique.length >= maxOrganicCount) break;
  }

  // Assign motif group IDs: medallion contents share one coherent group; wall-wide
  // organic components cluster spatially by bounding-box proximity.
  const motifStart = options.motifStart ?? 0;
  const motifIds = new Int32Array(unique.length).fill(motifStart);
  if (!circle && unique.length > 1) {
    const parent = unique.map((_, idx) => idx);
    const find = (a: number): number => (parent[a] === a ? a : (parent[a] = find(parent[a])));
    const padPx = Math.max(14, Math.min(w, h) * 0.055);
    for (let i = 0; i < unique.length; i++) {
      const a = unique[i];
      for (let j = i + 1; j < unique.length; j++) {
        const b = unique[j];
        if (
          a.minX - padPx <= b.maxX &&
          a.maxX + padPx >= b.minX &&
          a.minY - padPx <= b.maxY &&
          a.maxY + padPx >= b.minY
        ) {
          parent[find(i)] = find(j);
        }
      }
    }
    const rootToMotif = new Map<number, number>();
    let nextGroup = motifStart;
    for (let i = 0; i < unique.length; i++) {
      const r = find(i);
      let gid = rootToMotif.get(r);
      if (gid === undefined) {
        gid = nextGroup++;
        rootToMotif.set(r, gid);
      }
      motifIds[i] = gid;
    }
  }

  // Classify each component as 'branch' (trunk/stem/bough) or 'leaf' (petal/foliage).
  const roiMin = Math.min(roiW, roiH);
  const shapes: WallShape[] = unique.map((c, idx) => {
    const isBranch =
      c.elongation >= 2.35 ||
      c.compactness < 0.24 ||
      (c.fillRatio < 0.44 && c.spanPx >= roiMin * 0.16) ||
      (c.spanPx >= roiMin * 0.28 && c.compactness < 0.52);
    return {
      kind: isBranch ? 'branch' : 'leaf',
      motif: motifIds[idx],
      points: c.points,
      color: c.color,
      depth: c.depth,
    };
  });

  // Sort branches before leaves (largest first) so stems sit cleanly below overlapping leaves
  shapes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'branch' ? -1 : 1;
    return (a.motif ?? 0) - (b.motif ?? 0);
  });

  return shapes.filter((s) => shapeSchema.safeParse(s).success);
}

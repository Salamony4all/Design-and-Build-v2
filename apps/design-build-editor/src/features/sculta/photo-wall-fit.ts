import { z } from 'zod';
import { validShape } from './wall-shape';
import type { Rgb01 } from './spec-to-sculta';

// Image coordinates throughout this file are normalized, measured from the top left.
const unit = z.number().min(0).max(1);
const color = z.tuple([unit, unit, unit]);
export const MAX_WALL_SHAPES = 144;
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

export function fitPhotoWall(img: PhotoSamples, framed = false): PhotoWall {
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
  return fit;
}

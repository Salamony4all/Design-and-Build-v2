import { z } from 'zod';
import {
  extractFineOrganicShapes,
  fitPhotoWall,
  MAX_WALL_SHAPES,
  shapeSchema,
  type PhotoSamples,
  type PhotoWall,
  type RgbaTracer,
  type TraceDetailMode,
  type WallShape,
} from './photo-wall-fit';
import { localFlutes } from './local-flutes';
import { artworkFrame } from './artwork-frame';
import { curvedBanks, framedBanks } from './fit-decor';

const unit = z.number().min(0).max(1);
const traceList = z
  .array(
    z.object({
      points: z
        .array(z.tuple([unit, unit]))
        .min(3)
        .max(24),
      color: z.tuple([unit, unit, unit]),
      pixels: z.array(z.number().int().min(0)).min(1).max(32),
    }),
  )
  .max(12);

function bounds({ points }: WallShape) {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}
const area = (b: ReturnType<typeof bounds>) => (b.right - b.left) * (b.bottom - b.top);

function vectorShapes(img: PhotoSamples, traces: unknown) {
  const data = traceList.safeParse(traces);
  const shapes: WallShape[] = [];
  if (!data.success) return shapes;
  for (const { points, color, pixels } of data.data) {
    const depths = pixels
      .map((k) => img.depth[k])
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    if (!depths.length) continue;
    const depth = depths[depths.length >> 1];
    // Leave abrupt direction changes as corners. Soften the intervening
    // knots in physical pixel space, even on a portrait crop.
    const smooth = points.map(([x, y], i) => {
      const [ax, ay] = points[(i + points.length - 1) % points.length],
        [bx, by] = points[(i + 1) % points.length];
      const u = (x - ax) * img.width,
        v = (y - ay) * img.height,
        p = (bx - x) * img.width,
        q = (by - y) * img.height;
      return points.length > 4 && u * p + v * q > 0.42 * Math.hypot(u, v) * Math.hypot(p, q);
    });
    const parsed = shapeSchema.safeParse({ points, smooth, color, depth });
    if (parsed.success) shapes.push(parsed.data);
  }
  return shapes.sort((a, b) => a.depth - b.depth);
}

export type FitMode = 'auto' | 'trace' | 'panels' | 'fine' | 'ultra';
export interface FitTracedWallOptions {
  detail?: TraceDetailMode;
  traceRgba?: RgbaTracer;
}

export function fitTracedWall(
  img: PhotoSamples,
  traces: unknown,
  mode: FitMode,
  wallAspect: number,
  preserve: boolean,
  options: FitTracedWallOptions = {},
) {
  const detail: TraceDetailMode =
    options.detail ?? (mode === 'fine' || mode === 'ultra' ? mode : 'standard');
  const fineOrganic = detail === 'fine' || detail === 'ultra';
  const baseMode: 'auto' | 'trace' | 'panels' =
    mode === 'fine' || mode === 'ultra' ? 'auto' : mode;
  // Keep the original depth samples for traced pixels. Only the normalized
  // positions of fully enclosed outlines move into the detected frame.
  let frame = baseMode === 'auto' ? artworkFrame(img) : undefined;
  // The rectangular outline can itself be the subject (e.g. a single
  // plaque). Don't throw away its contour to trace an empty interior.
  if (frame) {
    const { rgb } = frame.image;
    let lo = 255,
      hi = 0;
    for (let i = 0; i < rgb.length; i += 3) {
      const c = (rgb[i] + rgb[i + 1] + rgb[i + 2]) / 3;
      lo = Math.min(lo, c);
      hi = Math.max(hi, c);
    }
    if (hi - lo < 12) frame = undefined;
  }
  const source = frame?.image ?? img;
  const architecture = fitPhotoWall(source, { framed: !!frame, detail: 'standard' });
  let shapes = vectorShapes(img, traces);
  if (frame) {
    const { left, right, top, bottom } = frame.crop;
    shapes = shapes.flatMap((shape) => {
      const b = bounds(shape);
      if (b.left < left || b.top < top || b.right > right || b.bottom > bottom) return [];
      const candidate = shapeSchema.safeParse({
        ...shape,
        points: shape.points.map(([x, y]) => [(x - left) / (right - left), (y - top) / (bottom - top)]),
      });
      return candidate.success ? [candidate.data] : [];
    });
  }
  const rawBanks = localFlutes(source);
  const curved = baseMode === 'auto' && curvedBanks(source, architecture);
  const detailLayout = frame
    ? framedBanks(source, rawBanks, architecture.circle)
    : { panels: rawBanks, shapes: [] };
  const banks = detailLayout.panels;
  const fullBanks = architecture.panels.filter((p) => p.slats && p.bottom - p.top > 0.8);
  const strongPanels = fullBanks.length > 0 || (architecture.panels.length >= 2 && !shapes.length);
  const local = banks.some((p) => p.horizontal || p.bottom - p.top < 0.84);
  const useTraces =
    !fineOrganic &&
    (baseMode === 'trace' ||
      (baseMode === 'auto' &&
        (local ||
          !!frame ||
          (!strongPanels && !!banks.length) ||
          (!strongPanels &&
            (shapes.length >= 2 || (shapes.length && !architecture.circle && !architecture.sweep))))));
  let result: PhotoWall;
  if (fineOrganic) {
    const panels = banks.length ? banks : architecture.panels.filter((p) => p.slats);
    const organicShapes = extractFineOrganicShapes(source, {
      detail,
      circle: architecture.circle,
      panels,
      traceRgba: options.traceRgba,
    });
    const baseShapes = [
      ...detailLayout.shapes,
      ...(architecture.shapes ?? []),
    ];
    const room = Math.max(0, MAX_WALL_SHAPES - baseShapes.length);
    result = {
      version: 1,
      backing: architecture.backing,
      panels,
      circle: architecture.circle,
      sweep: architecture.sweep?.led && !local ? architecture.sweep : undefined,
      shapes: [...baseShapes, ...organicShapes.slice(0, room)],
    };
  } else if (curved) {
    result = { version: 1, backing: architecture.backing, circle: architecture.circle, ...curved };
  } else if (useTraces) {
    // A crop may contain both fine grooves and broad closed outlines. A
    // second face covering a whole bank would hide its individual slats.
    const panels = banks.length ? banks : fullBanks;
    const outlines = shapes.filter((s) => {
      const r = bounds(s);
      return !panels.some((p) => {
        const intersection =
          Math.max(0, Math.min(p.right, r.right) - Math.max(p.left, r.left)) *
          Math.max(0, Math.min(p.bottom, r.bottom) - Math.max(p.top, r.top));
        return intersection > 0.45 * Math.min(area(r), area(p));
      });
    });
    const disc = architecture.circle;
    const matched =
      disc &&
      outlines.some((s) => {
        const r = bounds(s);
        return (
          Math.abs((r.left + r.right) / 2 - disc.x) < disc.rx * 0.4 &&
          Math.abs((r.top + r.bottom) / 2 - disc.y) < disc.ry * 0.4
        );
      });
    result = {
      version: 1,
      backing: architecture.backing,
      panels,
      shapes: [
        ...outlines,
        ...detailLayout.shapes,
        ...(architecture.shapes ?? []).filter((s) => {
          const b = bounds(s);
          return ![...outlines, ...detailLayout.shapes].some((other) => {
            const o = bounds(other);
            return (
              Math.abs(o.left + o.right - (b.left + b.right)) < 0.4 * (b.right - b.left) &&
              Math.abs(o.top + o.bottom - (b.top + b.bottom)) < 0.4 * (b.bottom - b.top)
            );
          });
        }),
      ],
      circle: baseMode === 'auto' && !matched ? disc : undefined,
      // Already traced silhouettes can vote for the same arc. Adding a
      // sweep there would fill the negative space all the way to an edge.
      sweep:
        baseMode === 'auto' && architecture.sweep?.led && !local && !outlines.length
          ? architecture.sweep
          : undefined,
    };
    if (!outlines.length && !panels.length && baseMode === 'trace')
      throw new Error('No clear closed outlines found. Crop closer or try Auto fit.');
  } else result = architecture;
  result.preservePaint = true;
  // A grid inferred from background seams is useful in Panels mode. In
  // Auto it would cover the paint behind an isolated ornament.
  if (baseMode === 'auto' && result === architecture && (result.circle || result.sweep || fullBanks.length))
    result.panels = result.panels.filter((p) => p.slats);

  // Auto-upgrade to fine organic vtracer when Auto fit detected a circular medallion
  // with missing/sparse interior artwork (< 3 shapes) OR found zero distinct outlines/panels
  // on a detailed decorative wall photo (preventing blank discs & unnecessary relief fallback).
  if (mode === 'auto' && options.traceRgba) {
    const existingShapes = result.shapes ?? [];
    const sparseMedallion = Boolean(result.circle) && existingShapes.length < 3;
    const emptyAutoResult =
      !existingShapes.length && !result.panels.length && !result.circle && !result.sweep;
    if (sparseMedallion || emptyAutoResult) {
      const fineShapes = extractFineOrganicShapes(source, {
        detail: 'fine',
        circle: result.circle,
        panels: result.panels,
        traceRgba: options.traceRgba,
      });
      if (fineShapes.length > 0) {
        const room = Math.max(0, MAX_WALL_SHAPES - existingShapes.length);
        result = {
          ...result,
          shapes: [...existingShapes, ...fineShapes.slice(0, room)],
        };
      }
    }
  }

  if (!result.shapes?.length && !result.panels.length && !result.circle && !result.sweep) {
    if (frame) {
      const original = vectorShapes(img, traces);
      if (original.length) {
        result.shapes = original;
        return preserve ? fitWithinWall(result, img.width / img.height, wallAspect) : result;
      }
    }
    return result;
  }
  if (frame) result.sourceCrop = frame.crop;
  if (!preserve) return result;
  return fitWithinWall(result, source.width / source.height, wallAspect);
}

// Preserve photographic proportions when placing a standalone feature on a
// much wider wall. This also records where to draw the reference overlay.
export function fitWithinWall(fit: PhotoWall, source: number, wall: number): PhotoWall {
  const w = Math.min(1, source / wall),
    h = Math.min(1, wall / source);
  const x = (u: number) => Math.min(1, (1 - w) / 2 + w * u);
  const y = (v: number) => Math.min(1, (1 - h) / 2 + h * v);
  const c = fit.circle,
    s = fit.sweep;
  const referenceBox = { left: x(0), right: x(1), top: y(0), bottom: y(1) };
  const placed: PhotoWall = {
    ...fit,
    referenceBox,
    panels: fit.panels.map((p) => ({
      ...p,
      left: x(p.left),
      right: x(p.right),
      top: y(p.top),
      bottom: y(p.bottom),
    })),
    shapes: fit.shapes?.map((p) => ({ ...p, points: p.points.map(([u, v]) => [x(u), y(v)]) })),
    circle: c && { ...c, x: x(c.x), y: y(c.y), rx: c.rx * w, ry: c.ry * h },
  };
  if (s) {
    // Use the fitted boundary in its original coordinate system and map
    // the complete face to the crop, including its terminating straight edge.
    const axis = s.horizontal ? y : x;
    const low = Math.min(...s.samples),
      high = Math.max(...s.samples);
    const banks = fit.panels.filter((p) => p.slats);
    const near = Math.max(0, ...banks.map((p) => (s.horizontal ? p.bottom : p.right)).filter((t) => t < low));
    const far = Math.min(1, ...banks.map((p) => (s.horizontal ? p.top : p.left)).filter((t) => t > high));
    const a = axis(s.nearStart ? near : low),
      b = axis(s.nearStart ? high : far);
    placed.sweepEnds = { near, far };
    placed.sweepBox = s.horizontal
      ? { left: x(s.start), right: x(s.end), top: a, bottom: b }
      : { left: a, right: b, top: y(s.start), bottom: y(s.end) };
  }
  return placed;
}

import { deletePart } from './delete-wall-part';
import { MAX_CUSTOM_SHAPES, MAX_WALL_SHAPES } from './photo-wall-fit';
import type { CanvasCad, Part, WallDraft } from './wall-transform';
import type { WallShape } from './photo-wall-fit';
import { validShape, type Vertex } from './wall-shape';

type Wall = { wallLengthMm: number; wallHeightMm: number };
const clamp = (n: number) => Math.max(0, Math.min(1, n));
export function partOutline(draft: WallDraft, part: Part, wall: Wall, cad: CanvasCad): WallShape | undefined {
  const { photo } = draft;
  const { wallLengthMm: W, wallHeightMm: H } = wall;
  if (part.id.startsWith('shape-')) return photo.shapes?.[Number(part.id.slice(6))];
  const { x, y, w, h } = part.box;
  if (part.panelIndex !== undefined) {
    const p = photo.panels[part.panelIndex];
    return {
      points: [
        [x / W, y / H],
        [(x + w) / W, y / H],
        [(x + w) / W, (y + h) / H],
        [x / W, (y + h) / H],
      ].map(([u, v]) => [clamp(u), clamp(v)]),
      color: p.color,
      depth: p.depth,
      horizontal: p.horizontal,
      slats: part.slats ? (cad.params[part.slats] ?? p.slats) : 0,
    };
  }
  if (part.id === 'disc' && photo.circle) {
    const points = Array.from({ length: 12 }, (_, i): Vertex => [
      (x + (w * (1 + Math.cos((i * Math.PI) / 6))) / 2) / W,
      (y + (h * (1 + Math.sin((i * Math.PI) / 6))) / 2) / H,
    ]);
    return { points, color: photo.circle.color, depth: photo.circle.depth, smooth: points.map(() => true) };
  }
  if (part.id === 'sweep' && photo.sweep) {
    // The sweep is sampled four times per interval. Restore the original knots
    // and the two corners that close the face before exposing control points.
    const pts = cad.elevation.profiles[0].points;
    const points = pts
      .filter((_, i) => i % 4 === 0 || i >= pts.length - 2)
      .map(([u, v]): Vertex => [clamp(0.5 + u / W), clamp(1 - v / H)]);
    return {
      points,
      color: photo.sweep.color,
      depth: photo.sweep.depth,
      smooth: points.map((_, i) => i > 0 && i < points.length - 3),
    };
  }
}

export function setOutline(draft: WallDraft, part: Part, cad: CanvasCad, shape: WallShape) {
  if (!validShape(shape)) return;
  const custom = part.id.startsWith('shape-');
  const base = custom ? draft : deletePart(draft, part);
  const shapes = [...(base.photo.shapes ?? [])];
  const i = custom ? Number(part.id.slice(6)) : shapes.length;
  if (i < 0 || i >= MAX_WALL_SHAPES) return;
  if (!custom) {
    const regularCount = shapes.filter((s) => !s.kind).length;
    if (!shape.kind && regularCount >= MAX_CUSTOM_SHAPES) return;
  } else {
    const prev = shapes[i];
    if (prev?.kind && !shape.kind && shapes.filter((s) => !s.kind).length >= MAX_CUSTOM_SHAPES) return;
  }
  shapes[i] = shape;
  const photo = { ...base.photo, shapes };
  if (part.panelIndex !== undefined && photo.sweep) photo.sweepEnds = cad.elevation.sweepEnds;
  return { id: 'shape-' + i, draft: { photo, params: base.params } };
}

export function movePoint(shape: WallShape, index: number, du: number, dv: number): WallShape {
  const points = shape.points.slice();
  const [u, v] = points[index];
  points[index] = [clamp(u + du), clamp(v + dv)];
  return { ...shape, points };
}

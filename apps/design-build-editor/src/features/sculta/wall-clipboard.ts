import type { HostWallContextMm } from 'design-build-export-services';
import { partOutline } from './edit-outline';
import { photoWallCad } from './photo-wall-cad';
import { MAX_CUSTOM_SHAPES, MAX_WALL_SHAPES, type PhotoWall, type WallShape } from './photo-wall-fit';
import { validShape } from './wall-shape';
import type { CanvasCad, Part, WallDraft } from './wall-transform';

type Panel = PhotoWall['panels'][number];
export type CopiedElement = { width: number; height: number } & (
  { kind: 'panel'; panel: Panel } | { kind: 'shape'; shape: WallShape } | { kind:'group'; shapes:WallShape[] }
);

export function copyElement(
  draft: WallDraft,
  part: Part,
  host: HostWallContextMm,
  cad: CanvasCad,
): CopiedElement | undefined {
  // Continuous relief has a heightmap with no independent outline.
  if (part.id === 'relief') return;
  const size = { width: host.wallLengthMm, height: host.wallHeightMm };
  if(part.members && draft.photo.shapes)return {...size,kind:'group',shapes:structuredClone(part.members.map(i=>draft.photo.shapes![i]))};
  if (part.panelIndex !== undefined) {
    const panel = draft.photo.panels[part.panelIndex];
    if (!panel) return;
    const slats = part.slats ? (cad.params[part.slats] ?? panel.slats) : panel.slats;
    return { ...size, kind: 'panel', panel: structuredClone({ ...panel, slats }) };
  }
  const shape = partOutline(draft, part, host, cad);
  if (shape) return { ...size, kind: 'shape', shape: structuredClone(shape) };
}

// Translate as a unit. Reverse the offset near an edge, preserving dimensions
// even if the destination wall differs from the source.
function axis(values: number[], source: number, target: number, offset: number) {
  const lo = Math.min(...values) * source;
  const hi = Math.max(...values) * source;
  if (hi - lo > target + 1e-6) throw new Error('The copied element is too large for this wall.');
  const fits = (d: number) => lo + d >= 0 && hi + d <= target;
  const preferred = !fits(offset) && fits(-offset) ? -offset : offset;
  const shift = Math.max(-lo, Math.min(target - hi, preferred));
  return (v: number) => Math.max(0, Math.min(1, v * (source / target) + shift / target));
}

export function pasteElement(
  draft: WallDraft,
  clipboard: CopiedElement,
  host: HostWallContextMm,
  offsetMm = 60,
): { draft: WallDraft; id: string } {
  const photo = { ...draft.photo };
  const params = { ...draft.params };
  const xAxis = (xs: number[]) => axis(xs, clipboard.width, host.wallLengthMm, offsetMm);
  const yAxis = (ys: number[]) => axis(ys, clipboard.height, host.wallHeightMm, offsetMm);
  if (clipboard.kind === 'panel') {
    const index = photo.panels.length;
    if (index >= 36) throw new Error('A wall can have at most 36 rectangular panels.');
    const panel = structuredClone(clipboard.panel);
    const x = xAxis([panel.left, panel.right]);
    const y = yAxis([panel.top, panel.bottom]);
    panel.left = x(panel.left);
    panel.right = x(panel.right);
    panel.top = y(panel.top);
    panel.bottom = y(panel.bottom);
    if (panel.slats) {
      const bay = photo.panels.filter((p) => p.slats).length + 1;
      params['slats' + bay] = panel.slats;
      if (photo.sweep && !photo.sweepEnds) {
        photo.sweepEnds = photoWallCad(photo, host, params, true).elevation.sweepEnds;
      }
    }
    photo.panels = [...photo.panels, panel];
    photo.panelOrder = [...(photo.panelOrder ?? draft.photo.panels.map((_, i) => i)), index];
    return { draft: { photo, params }, id: 'panel-' + index };
  }
  const shapes = photo.shapes ?? [];
  const copies = structuredClone(clipboard.kind === 'group' ? clipboard.shapes : [clipboard.shape]);
  if (shapes.length + copies.length > MAX_WALL_SHAPES)
    throw new Error('This copy would exceed the wall detail limit.');
  const addedRegular = copies.filter((s) => !s.kind).length;
  if (addedRegular > 0 && shapes.filter((s) => !s.kind).length + addedRegular > MAX_CUSTOM_SHAPES)
    throw new Error('A wall can have at most 36 custom shapes.');
  const x = xAxis(copies.flatMap((s) => s.points.map(([u]) => u)));
  const y = yAxis(copies.flatMap((s) => s.points.map(([, v]) => v)));
  let group = 0;
  while (shapes.some((s) => s.motif === group)) group++;
  for (const shape of copies) {
    shape.points = shape.points.map(([u, v]) => [x(u), y(v)]);
    if (clipboard.kind === 'group') {
      shape.motif = group;
    } else if (shape.motif !== undefined) {
      // Isolate single pasted branch/leaf copies so they never silently attach
      // to an existing or unrelated motif group.
      delete shape.motif;
    }
    if (!validShape(shape)) throw new Error('The copied outline cannot fit on this wall.');
  }
  photo.shapes = [...shapes, ...copies];
  return {
    draft: { photo, params },
    id: clipboard.kind === 'group' ? 'motif-' + group : 'shape-' + shapes.length,
  };
}

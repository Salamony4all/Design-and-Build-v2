import type { HostWallContextMm } from 'design-build-export-services';
import type { PhotoBox, PhotoWall } from './photo-wall-fit';
import type { photoWallCad } from './photo-wall-cad';

export type WallDraft = { photo: PhotoWall; params: Record<string, number> };
export type CanvasCad = ReturnType<typeof photoWallCad>;
export type Box = { x: number; y: number; w: number; h: number };
export type Handle = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'se' | 'nw' | 'sw';
export type Part = {
  id: string;
  label: string;
  box: Box;
  panelIndex?: number;
  slats?: string;
  members?: number[];
  kind?: 'branch' | 'leaf';
  /** Doubled shoelace area in normalized [0,1]^2 coordinates for organic shrink guards. */
  normArea2?: number;
  /** Minimum proportional scale factor that preserves every member above validShape's 1e-6 area floor. */
  minMemberScale?: number;
};
type Wall = Pick<HostWallContextMm, 'wallLengthMm' | 'wallHeightMm'>;
const limit = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const mm = (n: number) => Math.round(n * 10) / 10;

// Editor coordinates are millimetres, measured from the top left on the mounted face.
// Flutes use the bay's original rectangle even when an opening splits its visible mesh.
export function wallParts(photo: PhotoWall, wall: Wall, cad: CanvasCad) {
  const { wallLengthMm: W, wallHeightMm: H } = wall;
  const fromBox = (r: PhotoBox): Box => ({
    x: r.left * W,
    y: r.top * H,
    w: (r.right - r.left) * W,
    h: (r.bottom - r.top) * H,
  });
  let bay = 0;
  const parts: Part[] = photo.panels.map((p, i) => ({
    id: 'panel-' + i,
    panelIndex: i,
    box: fromBox(p),
    label: p.slats ? 'Fluted bay ' + ++bay : 'Panel ' + (i + 1),
    slats: p.slats ? 'slats' + bay : undefined,
  }));
  const outline = cad.elevation.profiles[0]?.points;
  if (photo.sweep && outline) {
    const xs = outline.map(([x]) => x + W / 2),
      ys = outline.map(([, z]) => H - z);
    const x = Math.min(...xs),
      y = Math.min(...ys);
    parts.push({
      id: 'sweep',
      label: 'Curved sweep',
      box: photo.sweepBox
        ? fromBox(photo.sweepBox)
        : { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y },
    });
  }
  if (photo.relief)
    parts.push({
      id: 'relief',
      label: 'Carved relief',
      box: photo.reliefBox ? fromBox(photo.reliefBox) : { x: 0, y: 0, w: W, h: H },
    });
  const groups = new Map<number, number[]>();
  let branch = 0;
  let leaf = 0;
  let custom = 0;
  const doubledArea = (pts: readonly [number, number][]) =>
    Math.abs(
      pts.reduce((sum, [px, py], idx) => {
        const [qx, qy] = pts[(idx + 1) % pts.length];
        return sum + px * qy - py * qx;
      }, 0),
    );
  photo.shapes?.forEach((s, i) => {
    const xs = s.points.map(([x]) => x * W),
      ys = s.points.map(([, y]) => y * H);
    const x = Math.min(...xs),
      y = Math.min(...ys);
    const normArea2 = doubledArea(s.points);
    parts.push({
      id: 'shape-' + i,
      kind: s.kind,
      normArea2,
      label:
        s.kind === 'branch'
          ? 'Branch ' + ++branch
          : s.kind === 'leaf'
            ? 'Leaf ' + ++leaf
            : (s.slats ? 'Fluted shape ' : s.smooth?.some(Boolean) ? 'Curved shape ' : 'Shape ') + ++custom,
      box: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y },
    });
    if (s.kind && s.motif !== undefined) {
      const group = groups.get(s.motif) ?? [];
      group.push(i);
      groups.set(s.motif, group);
    }
  });
  // `validShape` requires doubled normalized area > 1e-6; keep a 1.6x safety floor.
  const MIN_ORGANIC_AREA2 = 1.6e-6;
  for (const [id, members] of groups) {
    const memberParts = members.map((i) => parts.find((p) => p.id === 'shape-' + i)!);
    const bounds = memberParts.map((p) => p.box);
    const x = Math.min(...bounds.map((b) => b.x)),
      y = Math.min(...bounds.map((b) => b.y));
    const minMemberScale = memberParts.reduce((maxScale, m) => {
      const a2 = m.normArea2 ?? 0;
      const reqAreaScale = a2 > 0 ? Math.sqrt(MIN_ORGANIC_AREA2 / a2) : 0;
      return Math.max(maxScale, reqAreaScale);
    }, 0);
    parts.push({
      id: 'motif-' + id,
      label: 'Organic group ' + (id + 1) + ' (' + members.length + ')',
      members,
      minMemberScale,
      box: { x, y, w: Math.max(...bounds.map((b) => b.x + b.w)) - x, h: Math.max(...bounds.map((b) => b.y + b.h)) - y },
    });
  }
  if (photo.circle) {
    const disc = cad.elevation.discCandidate;
    const r =
      disc?.r ?? limit(Math.min(photo.circle.rx * W, photo.circle.ry * H), 50, Math.min(W, H) / 2 - 5);
    const cx = disc ? disc.cx + W / 2 : limit(photo.circle.x * W, r + 5, W - r - 5);
    const cy = disc ? H - disc.cz : limit(photo.circle.y * H, r + 5, H - r - 5);
    parts.push({ id: 'disc', label: 'Disc', box: { x: cx - r, y: cy - r, w: 2 * r, h: 2 * r } });
  }
  return parts;
}

type Guides = { x?: number; y?: number };
function snapAxis(values: number[], targets: number[], tolerance: number) {
  let distance = tolerance,
    shift = 0,
    guide: number | undefined;
  for (const t of targets)
    for (const value of values) {
      if (Math.abs(t - value) < distance) {
        shift = t - value;
        distance = Math.abs(shift);
        guide = t;
      }
    }
  return { shift, guide };
}

// Always start from the grab snapshot. Moving outside the wall and back does
// not accumulate rounding error or drift the fixed edge under the cursor.
export function transformBox(
  part: Part,
  wall: Wall,
  handle: Handle,
  dx: number,
  dy: number,
  options: { proportional?: boolean; others?: Part[]; snapMm?: number } = {},
): { box: Box; guides: Guides } {
  const { wallLengthMm: W, wallHeightMm: H } = wall;
  const { x, y, w, h } = part.box;
  const disc = part.id === 'disc',
    pad = disc ? Math.min(5, (W - w) / 2, (H - h) / 2) : 0;
  const move = handle === 'move';
  const west = !move && handle.includes('w'),
    east = !move && handle.includes('e');
  const north = handle.includes('n'),
    south = handle.includes('s');
  const guides: Guides = {};
  if (options.snapMm && !disc) {
    // Exclude a motif group's own member shapes (and an organic shape's own
    // parent motif group) from snap targets so dragging never self-snaps.
    const memberIds = part.members ? new Set(part.members.map((idx) => 'shape-' + idx)) : undefined;
    const selfShapeIdx = part.kind && part.id.startsWith('shape-') ? Number(part.id.slice(6)) : -1;
    const other =
      options.others
        ?.filter(
          (p) =>
            p.id !== part.id &&
            !memberIds?.has(p.id) &&
            !(selfShapeIdx >= 0 && p.members?.includes(selfShapeIdx)),
        )
        .map((p) => p.box) ?? [];
    const sx = snapAxis(
      move ? [x + dx, x + w + dx, x + w / 2 + dx] : west ? [x + dx] : east ? [x + w + dx] : [],
      [0, W, W / 2, ...other.flatMap((b) => [b.x, b.x + b.w])],
      options.snapMm,
    );
    const sy = snapAxis(
      move ? [y + dy, y + h + dy, y + h / 2 + dy] : north ? [y + dy] : south ? [y + h + dy] : [],
      [0, H, H / 2, ...other.flatMap((b) => [b.y, b.y + b.h])],
      options.snapMm,
    );
    dx += sx.shift;
    dy += sy.shift;
    guides.x = sx.guide;
    guides.y = sy.guide;
  }
  function finish(box: Box) {
    // Wall and minimum-size limits take precedence over alignment hints.
    const aligned = (value: number, origin: number, length: number) =>
      [origin, origin + length, origin + length / 2].some((p) => Math.abs(p - value) < 0.11);
    if (guides.x != null && !aligned(guides.x, box.x, box.w)) delete guides.x;
    if (guides.y != null && !aligned(guides.y, box.y, box.h)) delete guides.y;
    return { box, guides };
  }
  if (move) {
    return finish({ x: limit(mm(x + dx), pad, W - w - pad), y: limit(mm(y + dy), pad, H - h - pad), w, h });
  }
  // The mesh sculptor needs at least 75 mm to tessellate a relief.
  // Align organic branch/leaf & motif group minimum shrink bounds with
  // `validShape`'s normalized area threshold (doubled area > 1e-6) so
  // dragging can never shrink a valid shape into an unbuildable state.
  const MIN_ORGANIC_AREA2 = 1.6e-6;
  const isOrganic = !!part.kind;
  const isGroup = !!part.members?.length;
  let minW = disc ? 100 : part.id === 'relief' ? 80 : isOrganic ? 3 : 60;
  let minH = minW;
  let minAreaProduct = 0;
  if (isOrganic) {
    const a2 = part.normArea2;
    if (a2 && a2 > 0 && w > 0 && h > 0) {
      // Scaling box (w, h) -> (width, height) scales area by (width * height) / (w * h).
      // Require a2 * (width * height) / (w * h) >= MIN_ORGANIC_AREA2.
      minAreaProduct = (MIN_ORGANIC_AREA2 / a2) * w * h;
    } else {
      // Conservative fallback assuming >= 0.35 polygon fill inside its bounding box.
      minAreaProduct = (MIN_ORGANIC_AREA2 / (2 * 0.35)) * W * H;
    }
    if ((west || east) && !(north || south) && h > 0) {
      minW = Math.max(minW, Math.min(w, Math.ceil((minAreaProduct / h) * 10) / 10));
    } else if ((north || south) && !(west || east) && w > 0) {
      minH = Math.max(minH, Math.min(h, Math.ceil((minAreaProduct / w) * 10) / 10));
    } else {
      const ratio = w > 0 && h > 0 ? Math.sqrt(minAreaProduct / (w * h)) : 0;
      minW = Math.max(minW, Math.min(w, Math.ceil(w * ratio * 10) / 10));
      minH = Math.max(minH, Math.min(h, Math.ceil(h * ratio * 10) / 10));
    }
  } else if (isGroup) {
    const reqScale = part.minMemberScale ?? 0;
    const reqW = Math.min(w, Math.ceil(w * reqScale * 10) / 10);
    const reqH = Math.min(h, Math.ceil(h * reqScale * 10) / 10);
    minW = Math.max(10, reqW);
    minH = Math.max(10, reqH);
    if ((west || east) && !(north || south)) {
      minW = Math.max(minW, Math.min(w, Math.ceil(w * reqScale * reqScale * 10) / 10));
    } else if ((north || south) && !(west || east)) {
      minH = Math.max(minH, Math.min(h, Math.ceil(h * reqScale * reqScale * 10) / 10));
    }
    minAreaProduct = reqScale * reqScale * w * h;
  }
  const min = Math.max(minW, minH);
  const maxW = west ? x + w - pad : W - x - pad,
    maxH = north ? y + h - pad : H - y - pad;
  const rawW = w + (west ? -dx : east ? dx : 0),
    rawH = h + (north ? -dy : south ? dy : 0);
  let width = west || east ? limit(mm(rawW), Math.min(minW, maxW), maxW) : w;
  let height = north || south ? limit(mm(rawH), Math.min(minH, maxH), maxH) : h;
  if (minAreaProduct > 0 && width * height < minAreaProduct) {
    if ((west || east) && (north || south)) {
      const bump = Math.sqrt(minAreaProduct / Math.max(1e-6, width * height));
      width = limit(Math.ceil(width * bump * 10) / 10, width, maxW);
      height = limit(Math.ceil(height * bump * 10) / 10, height, maxH);
    } else if (west || east) {
      width = limit(Math.ceil((minAreaProduct / Math.max(1e-6, height)) * 10) / 10, width, maxW);
    } else if (north || south) {
      height = limit(Math.ceil((minAreaProduct / Math.max(1e-6, width)) * 10) / 10, height, maxH);
    }
  }
  if (disc || (options.proportional && (west || east) && (north || south))) {
    const relativeX = rawW / w,
      relativeY = rawH / h;
    const factor = Math.abs(relativeX - 1) > Math.abs(relativeY - 1) ? relativeX : relativeY;
    const boundW = west || east ? maxW : 2 * (Math.min(x + w / 2, W - x - w / 2) - pad);
    const boundH = north || south ? maxH : 2 * (Math.min(y + h / 2, H - y - h / 2) - pad);
    const minScale = Math.max(minW / w, minH / h, minAreaProduct > 0 ? Math.sqrt(minAreaProduct / Math.max(1e-6, w * h)) : 0);
    const scale = limit(factor, Math.min(minScale, Math.min(boundW / w, boundH / h)), Math.min(boundW / w, boundH / h));
    width = w * scale;
    height = h * scale;
    if (disc) width = height = Math.floor(width + 1e-6);
    delete guides.x;
    delete guides.y;
  }
  void min;
  return finish({
    x: west ? x + w - width : east ? x : x + (w - width) / 2,
    y: north ? y + h - height : south ? y : y + (h - height) / 2,
    w: width,
    h: height,
  });
}

export function editPart(draft: WallDraft, wall: Wall, cad: CanvasCad, part: Part, box: Box): WallDraft {
  const { wallLengthMm: W, wallHeightMm: H } = wall;
  const rect = {
    left: limit(box.x / W, 0, 1),
    right: limit((box.x + box.w) / W, 0, 1),
    top: limit(box.y / H, 0, 1),
    bottom: limit((box.y + box.h) / H, 0, 1),
  };
  const { photo, params } = draft;
  if ((part.members||part.id.startsWith('shape-')) && photo.shapes) {
    const index = Number(part.id.slice(6));
    const b = part.box;
    const shapes = photo.shapes.map((s, i) =>
      !(part.members ? part.members.includes(i) : i === index)
        ? s
        : {
            ...s,
            points: s.points.map(([u, v]): [number, number] => [
              limit((box.x + ((u * W - b.x) * box.w) / b.w) / W, 0, 1),
              limit((box.y + ((v * H - b.y) * box.h) / b.h) / H, 0, 1),
            ]),
          },
    );
    return { photo: { ...photo, shapes }, params };
  }
  if (part.id === 'disc' && photo.circle) {
    const circle = {
      ...photo.circle,
      x: (box.x + box.w / 2) / W,
      y: (box.y + box.h / 2) / H,
      rx: box.w / (2 * W),
      ry: box.h / (2 * H),
    };
    return { photo: { ...photo, circle }, params: { ...params, diameter: Math.round(box.w) } };
  }
  if (part.id === 'relief') return { photo: { ...photo, reliefBox: rect }, params };
  const sweepEnds = cad.elevation.sweepEnds;
  if (part.id === 'sweep') return { photo: { ...photo, sweepBox: rect, sweepEnds }, params };
  const index = part.panelIndex;
  if (index === undefined) return draft;
  // Preserve source indices (including slat knob names). The last edited
  // panel owns the overlap. Revealing the layer below restores its pattern.
  const order = photo.panelOrder ?? photo.panels.map((_, i) => i);
  const panels = photo.panels.map((p, i) => (i === index ? { ...p, ...rect } : p));
  return {
    photo: { ...photo, panels, panelOrder: [...order.filter((i) => i !== index), index], sweepEnds },
    params,
  };
}

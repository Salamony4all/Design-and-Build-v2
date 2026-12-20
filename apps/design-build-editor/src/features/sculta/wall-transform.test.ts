import { expect, it } from 'vitest';
import { photoWallCad } from './photo-wall-cad';
import { photoWallSchema, type PhotoWall } from './photo-wall-fit';
import {
  editPart,
  transformBox,
  wallParts,
  type Box,
  type Handle,
  type Part,
  type WallDraft,
} from './wall-transform';

const wall = {
  wallId: 'w',
  side: 'interior' as const,
  wallLengthMm: 4000,
  wallHeightMm: 3000,
  wallThicknessMm: 150,
  openingsMm: [],
};
const panel: Part = { id: 'panel-0', label: 'Panel', box: { x: 500, y: 400, w: 800, h: 400 } };
const color: PhotoWall['backing'] = [1, 1, 1];
const base: PhotoWall = { version: 1, backing: color, panels: [] };

it.each<[Handle, number, number, number, number]>([
  ['n', 500, 450, 800, 350],
  ['ne', 500, 450, 900, 350],
  ['e', 500, 400, 900, 400],
  ['se', 500, 400, 900, 450],
  ['s', 500, 400, 800, 450],
  ['sw', 600, 400, 700, 450],
  ['w', 600, 400, 700, 400],
  ['nw', 600, 450, 700, 350],
])('moves only the edges grabbed by %s', (handle, x, y, w, h) => {
  expect(transformBox(panel, wall, handle, 100, 50).box).toEqual({ x, y, w, h });
});

it('clamps moves and resizes without disturbing the grab snapshot', () => {
  expect(transformBox(panel, wall, 'move', -9000, 9000).box).toEqual({ x: 0, y: 2600, w: 800, h: 400 });
  expect(transformBox(panel, wall, 'nw', 9000, 9000).box).toEqual({ x: 1240, y: 740, w: 60, h: 60 });
  expect(transformBox(panel, wall, 'se', 9000, 9000).box).toEqual({ x: 500, y: 400, w: 3500, h: 2600 });
  expect(transformBox(panel, wall, 'move', 0, 0).box).toEqual({ x: 500, y: 400, w: 800, h: 400 });
});

it('keeps the opposite corner and aspect when one axis hits the wall', () => {
  expect(transformBox(panel, wall, 'nw', -200, -700, { proportional: true }).box).toEqual({
    x: 0,
    y: 150,
    w: 1300,
    h: 650,
  });
});

it('snaps to wall center and nearby edges, ignoring self and out-of-range guides', () => {
  const other = { ...panel, id: 'panel-1', box: { ...panel.box, x: 1700, y: 900 } };
  const options = { others: [panel, other], snapMm: 10 };
  const move = transformBox(panel, wall, 'move', 1096, 497, options);
  expect(move.guides).toEqual({ x: 2000, y: 900 });
  expect(move.box).toMatchObject({ x: 1600, y: 900 });
  const resize = transformBox(panel, wall, 'e', 404, 0, options);
  expect(resize.guides.x).toBe(1700);
  expect(resize.box.w).toBe(1200);
  expect(transformBox(panel, wall, 'move', 2, 480, options).box).toMatchObject({ x: 502, y: 880 });
  const clipped = transformBox(panel, wall, 'move', -505, 0, {
    snapMm: 10,
    others: [{ ...other, box: { ...other.box, x: 795 } }],
  });
  expect(clipped.box.x).toBe(0);
  expect(clipped.guides.x).toBeUndefined();
});

function scene(draft: WallDraft) {
  const cad = photoWallCad(draft.photo, wall, draft.params);
  const parts = wallParts(draft.photo, wall, cad);
  const part = (id: string) => parts.find((p) => p.id === id)!;
  const edit = (id: string, box: Box) => {
    const next = editPart(draft, wall, cad, part(id), box);
    return { ...next, photo: photoWallSchema.parse(next.photo) };
  };
  return { cad, part, edit };
}

it('keeps a disc circular during side drags and replaces its previous diameter override', () => {
  const start = scene({
    photo: { ...base, circle: { x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, color, depth: 1 } },
    params: { diameter: 400, discDepth: 25 },
  });
  const disc = start.part('disc');
  expect(transformBox(disc, wall, 'move', -5000, 5000).box).toEqual({ x: 5, y: 2595, w: 400, h: 400 });
  const { box } = transformBox(disc, wall, 'e', 200, 0);
  expect(box).toEqual({ x: 1800, y: 1200, w: 600, h: 600 });
  const next = start.edit('disc', box);
  expect(next.params).toEqual({ diameter: 600, discDepth: 25 });
  expect(next.photo.circle).toMatchObject({ x: 0.525, y: 0.5, rx: 0.075, ry: 0.1 });
  expect(scene(next).part('disc').box).toEqual(box);
});

it('raises the edited bay without renumbering slats or shifting the adjacent curve', () => {
  const bay = { left: 0, right: 0.25, top: 0, bottom: 1, color, depth: 1, slats: 12 };
  const start = scene({
    photo: {
      ...base,
      panels: [bay, { ...bay, left: 0.75, right: 1 }],
      sweep: {
        start: 0,
        end: 1,
        horizontal: false,
        nearStart: true,
        depth: 1,
        color,
        led: false,
        samples: Array.from({ length: 17 }, (_, i) => 0.4 + i / 100),
      },
    },
    params: { slats1: 10, slats2: 20 },
  });
  const overlap = start.edit('panel-0', start.part('panel-1').box);
  expect(overlap.photo.panelOrder).toEqual([1, 0]);
  const next = scene(overlap);
  expect(next.cad.elevation.profiles).toEqual(start.cad.elevation.profiles);
  expect(next.cad.elevation.rectangles.some((r) => r.panelIndex === 1)).toBe(false);
  expect(next.part('panel-1').slats).toBe('slats2');
  const restored = scene(next.edit('panel-0', start.part('panel-0').box));
  expect(restored.cad.elevation.rectangles).toEqual(start.cad.elevation.rectangles);
  const box = { x: 1000, y: 750, w: 1500, h: 1500 };
  const moved = next.edit('sweep', box);
  expect(moved.photo.sweep).toEqual(overlap.photo.sweep);
  expect(scene(moved).part('sweep').box).toEqual(box);
});

it('moves relief bounds while retaining the depth grid and carving depth', () => {
  const relief = {
    width: 64,
    height: 64,
    sourceAspect: 1,
    dataBase64: 'AA==',
    cncHeightmapPngBase64: 'AQ==',
    color,
  };
  const start = scene({ photo: { ...base, relief }, params: { reliefDepth: 35 } });
  expect(start.part('relief').box).toEqual({ x: 0, y: 0, w: 4000, h: 3000 });
  const box = { x: 1000, y: 750, w: 2000, h: 1500 };
  const next = start.edit('relief', box);
  expect(next.photo.relief).toEqual(relief);
  expect(scene(next).cad.relief).toMatchObject({
    bounds: { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 },
    reliefDepthMm: 35,
  });
  expect(scene(next).part('relief').box).toEqual(box);
});

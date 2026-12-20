import { expect, it } from 'vitest';
import { copyElement, pasteElement } from './wall-clipboard';
import { photoWallCad } from './photo-wall-cad';
import { photoWallSchema, type PhotoWall } from './photo-wall-fit';
import { wallParts } from './wall-transform';

const host = {
  wallId: 'test',
  wallLengthMm: 4000,
  wallHeightMm: 3000,
  wallThicknessMm: 150,
  side: 'interior' as const,
  openingsMm: [],
};
const color: PhotoWall['backing'] = [0.4, 0.5, 0.6];
const photo: PhotoWall = {
  version: 1,
  backing: color,
  panels: [
    { left: 0, right: 0.2, top: 0, bottom: 1, depth: 0.3, color, slats: 10, horizontal: true },
    { left: 0.8, right: 1, top: 0, bottom: 1, depth: 0.4, color, slats: 0 },
  ],
  panelOrder: [1, 0],
  circle: { x: 0.7, y: 0.4, rx: 0.06, ry: 0.08, color, depth: 0.6 },
  sweep: {
    start: 0,
    end: 1,
    nearStart: true,
    horizontal: false,
    led: true,
    depth: 0.4,
    color,
    samples: Array.from({ length: 17 }, (_, i) => 0.38 + 0.07 * Math.sin(i * 0.4)),
  },
  shapes: [
    {
      points: [
        [0.4, 0.6],
        [0.5, 0.6],
        [0.5, 0.8],
        [0.4, 0.8],
      ],
      smooth: [false, true, false, false],
      color,
      depth: 0.5,
      horizontal: true,
      slats: 5,
    },
  ],
};
const draft = { photo, params: { slats1: 12 } };
const cad = photoWallCad(photo, host, draft.params);
const parts = wallParts(photo, host, cad);
const copy = (id: string) =>
  copyElement(
    draft,
    parts.find((p) => p.id === id)!,
    host,
    cad,
  )!;

it('appends a raised rectangular bay with independent settings and unchanged sweep', () => {
  const before = structuredClone(draft);
  const result = pasteElement(draft, copy('panel-0'), host);
  expect(result.id).toBe('panel-2');
  const { photo, params } = result.draft;
  expect(photo.panelOrder).toEqual([1, 0, 2]);
  expect(photo.sweepEnds).toEqual(cad.elevation.sweepEnds);
  expect(photo.panels[2]).toMatchObject({ left: 0.015, top: 0, bottom: 1, horizontal: true, slats: 12 });
  expect(params).toEqual({ slats1: 12, slats2: 12 });
  params.slats2 = 8;
  expect(photoWallCad(photo, host, params).params).toMatchObject({ slats1: 12, slats2: 8 });
  expect(draft).toEqual(before);
});

it('reverses an offset at the boundary and preserves millimetres on another wall', () => {
  const panel = copy('panel-1');
  const same = pasteElement(draft, panel, host);
  expect(same.draft.photo.panels[2].right).toBeCloseTo(0.985);
  expect(same.draft.params).toEqual(draft.params);
  const other = pasteElement(draft, panel, { ...host, wallLengthMm: 8000 }, 0);
  expect(other.draft.photo.panels[2]).toMatchObject({ left: 0.4, right: 0.5 });
  expect(() => pasteElement(draft, panel, { ...host, wallLengthMm: 500 })).toThrow(/too large/);
});

it.each(['shape-0', 'disc', 'sweep'])('copies %s into an independent editable outline', (id) => {
  const clipboard = copy(id);
  const result = pasteElement(draft, clipboard, host, 0);
  expect(result.id).toBe('shape-1');
  const shape = result.draft.photo.shapes![1];
  expect(shape.smooth?.some(Boolean)).toBe(true);
  expect(photoWallSchema.safeParse(result.draft.photo).success).toBe(true);
  if (id === 'shape-0') expect(shape).toEqual(photo.shapes![0]);
  shape.points[0][0] = 0.123;
  expect(pasteElement(draft, clipboard, host, 0).draft.photo.shapes![1].points[0][0]).not.toBe(0.123);
});

it('rejects heightmap copies and wall capacity overflows', () => {
  expect(copyElement(draft, { ...parts[0], id: 'relief' }, host, cad)).toBeUndefined();
  const full = {
    ...photo,
    panels: Array(36).fill(photo.panels[0]),
    shapes: Array(36).fill(photo.shapes![0]),
  };
  for (const id of ['panel-1', 'disc']) {
    expect(() => pasteElement({ photo: full, params: {} }, copy(id), host)).toThrow(/36/);
  }
});

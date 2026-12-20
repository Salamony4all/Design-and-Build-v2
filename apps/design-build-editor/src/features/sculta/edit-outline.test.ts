import { expect, it } from 'vitest';
import { partOutline, movePoint, setOutline } from './edit-outline';
import { photoWallCad } from './photo-wall-cad';
import { photoWallSchema, type PhotoWall } from './photo-wall-fit';
import { validShape, sampleShape } from './wall-shape';
import { editPart, wallParts } from './wall-transform';
import { fitWithinWall } from './fit-traces';

const host = {
  wallId: 'test',
  wallLengthMm: 12000,
  wallHeightMm: 3000,
  wallThicknessMm: 150,
  side: 'interior' as const,
  openingsMm: [],
};
const color: PhotoWall['backing'] = [0.24, 0.3, 0.4];
const base: PhotoWall = {
  version: 1,
  backing: color,
  panels: [{ left: 0, right: 0.15, top: 0, bottom: 1, slats: 10, depth: 0.3, color }],
  circle: { x: 0.65, y: 0.45, rx: 0.06, ry: 0.18, color, depth: 0.6 },
  sweep: {
    start: 0,
    end: 1,
    nearStart: true,
    horizontal: false,
    samples: Array.from({ length: 17 }, (_, i) => 0.38 + 0.07 * Math.sin(i * 0.4)),
    led: true,
    depth: 0.4,
    color,
  },
};

it.each(['panel-0', 'sweep', 'disc'])(
  'converts %s only once, serializes its point edit and translates the entire path',
  (id) => {
    const draft = { photo: base, params: { slats1: 12 } };
    const cad = photoWallCad(base, host, draft.params);
    const part = wallParts(base, host, cad).find((p) => p.id === id)!;
    const outline = partOutline(draft, part, host, cad)!;
    const converted = setOutline(draft, part, cad, movePoint(outline, 0, 0.005, 0.005))!;
    expect(converted.id).toBe('shape-0');
    const { photo, params } = converted.draft;
    expect(photoWallSchema.safeParse(photo).success).toBe(true);
    expect(photo.shapes?.[0].points[0][0]).toBeCloseTo(outline.points[0][0] + 0.005);
    if (id === 'panel-0') expect(photo.shapes?.[0].slats).toBe(12);
    const next = photoWallCad(photo, host, params);
    const parts = wallParts(photo, host, next);
    expect(parts.some((p) => p.id === id)).toBe(false);
    const selected = parts.find((p) => p.id === converted.id)!;
    const moved = editPart(converted.draft, host, next, selected, {
      ...selected.box,
      x: selected.box.x + 15,
    });
    expect(moved.photo.shapes?.[0].points[0][0]).toBeCloseTo(photo.shapes![0].points[0][0] + 15 / 12000);
  },
);
it('keeps a portrait feature centered to scale on a long wall', () => {
  const fit = fitWithinWall(base, 0.5, 4);
  expect(fit.referenceBox).toEqual({ left: 0.4375, top: 0, right: 0.5625, bottom: 1 });
  expect(fit.panels[0].left).toEqual(fit.referenceBox?.left);
  expect(fit.circle?.rx).toBeCloseTo(0.0075);
  expect(fit.sweepBox?.left).toBeCloseTo(fit.panels[0].right);
});
it('rejects crossed or out-of-wall paths and rounds a selected square corner inside its bounds', () => {
  expect(
    validShape({
      points: [
        [0, 0],
        [1, 1],
        [0, 1],
        [1, 0],
      ],
    }),
  ).toBe(false);
  expect(
    validShape({
      points: [
        [0, 0],
        [1, 1],
        [0, 1.1],
      ],
    }),
  ).toBe(false);
  const curve = sampleShape({
    points: [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    smooth: [true, false, false, false],
  });
  expect(curve.some(([x, y]) => x > 0 && x < 0.2 && y > 0 && y < 0.2)).toBe(true);
  expect(curve.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)).toBe(true);
});

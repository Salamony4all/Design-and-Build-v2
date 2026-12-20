import { expect, it } from 'vitest';
import { deletePart } from './delete-wall-part';
import type { PhotoWall } from './photo-wall-fit';
import type { Part } from './wall-transform';

const part = (id: string): Part => ({ id, label: id, box: { x: 0, y: 0, w: 100, h: 100 } });
const color: PhotoWall['backing'] = [1, 1, 1];
const base: PhotoWall = { version: 1, backing: color, panels: [] };
const box = { left: 0, top: 0, right: 1, bottom: 1 };
const panel = (slats: number) => ({ ...box, color, depth: 0.5, slats });
const sweep = {
  horizontal: true,
  start: 0,
  end: 1,
  nearStart: true,
  color,
  depth: 0.5,
  samples: Array(17).fill(0.5),
  led: true,
};
const sweepEnds = { near: 0.2, far: 0.8 };

it('keeps stacking order, sweep anchors and sparse bay overrides across panel deletion', () => {
  const photo = {
    ...base,
    sweep,
    sweepEnds,
    panels: [panel(0), panel(4), panel(5), panel(6)],
    panelOrder: [3, 1, 0, 2],
  };
  const params = { slats1: 11, slats3: 13, slatDepth: 12, gap: 5 };
  const draft = { photo, params };
  const before = structuredClone(draft);
  const result = deletePart(draft, part('panel-1'));
  expect(result.photo.panels).toEqual([panel(0), panel(5), panel(6)]);
  expect(result.photo.panelOrder).toEqual([2, 0, 1]);
  expect(result.photo.sweepEnds).toEqual(sweepEnds);
  expect(result.params).toEqual({ slats2: 13, slatDepth: 12, gap: 5 });
  expect(draft).toEqual(before);
});

it('drops shared parameters only when the last applicable panel disappears', () => {
  const photo = { ...base, panels: [panel(4), panel(0)] };
  const params = { slats1: 8, slatDepth: 12, projection: 20, gap: 4 };
  const result = deletePart({ photo, params }, part('panel-0'));
  expect(result.params).toEqual({ projection: 20, gap: 4 });
  expect(deletePart(result, part('panel-0'))).toEqual({ photo: base, params: {} });
});

it('removes each feature together with its own placement and parameters', () => {
  const circle = { x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, color, depth: 0.5 };
  const relief = { width: 64, height: 64, sourceAspect: 1, dataBase64: '', cncHeightmapPngBase64: '', color };
  const photo = { ...base, circle, sweep, sweepEnds, sweepBox: box, relief, reliefBox: box };
  const params = {
    diameter: 100,
    discDepth: 10,
    sweepDepth: 25,
    curve: 50,
    led: 8,
    side: 1,
    reliefDepth: 45,
  };
  const first = deletePart({ photo, params }, part('sweep'));
  expect(first.photo).toEqual({ ...base, circle, relief, reliefBox: box });
  expect(first.params).toEqual({ diameter: 100, discDepth: 10, reliefDepth: 45 });
  const second = deletePart(first, part('disc'));
  expect(second.params).toEqual({ reliefDepth: 45 });
  expect(deletePart(second, part('relief'))).toEqual({ photo: base, params: {} });
});

it('deletes only the indexed shape and ignores missing parts', () => {
  const shapes: NonNullable<PhotoWall['shapes']> = [
    {
      points: [
        [0, 0],
        [1, 0],
        [0, 1],
      ],
      color,
      depth: 0.2,
    },
    {
      points: [
        [1, 0],
        [1, 1],
        [0, 1],
      ],
      color,
      depth: 0.4,
    },
  ];
  const photo = { ...base, shapes, panels: [panel(4)] };
  const draft = { photo, params: { slats1: 12 } };
  const result = deletePart(draft, part('shape-0'));
  expect(result).toEqual({ photo: { ...photo, shapes: [shapes[1]] }, params: { slats1: 12 } });
  expect(shapes).toHaveLength(2);
  expect(deletePart(result, part('shape-1'))).toBe(result);
});

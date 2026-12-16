import { expect, it } from 'vitest';
import { unusedFurnitureOutlines } from '../src/furniture-blocks';
import { labelledShowerTrays } from '../src/shower-trays';
import type { MuVector } from '../src/vector-device';

function path(id: string, xy: number[][]): MuVector {
  const points = xy.map(([x, y]) => ({ x, y }));
  return {
    id,
    operation: 'stroke-path',
    commands: [{ op: 'M' }, { op: 'L' }],
    points,
    subpaths: [points],
    bounds: [0, 0, 90, 90],
  };
}
it('requires unclaimed closed ink and a furniture layer for an isolated rectangle', () => {
  const box = path('box', [
    [0, 0],
    [90, 0],
    [90, 90],
    [0, 90],
  ]);
  const read = (v: MuVector, exclude: string[] = []) => [
    ...unusedFurnitureOutlines([v], new Set(exclude), [], 0.01),
  ];
  expect(read({ ...box, layer: 'furniture' })).toEqual([]);
  box.commands.push({ op: 'Z' });
  expect(read(box)).toEqual([]);
  expect(read({ ...box, layer: 'door furniture' })).toEqual([]);
  box.layer = 'furniture';
  expect(read(box, ['box'])).toEqual([]);
  expect(read(box)[0]).toMatchObject({ center: { x: 45, y: 45 }, widthM: 0.9, depthM: 0.9, vectorIds: ['box'] });
});
it('only accepts a labelled tray with four distinct CAD slopes converging on a drain', () => {
  const slopes = [
    path('a', [
      [0, 0],
      [40, 40],
    ]),
    path('b', [
      [50, 40],
      [90, 0],
    ]),
    path('c', [
      [0, 90],
      [40, 50],
    ]),
    path('d', [
      [90, 90],
      [50, 50],
    ]),
  ];
  const label = { text: 'SH', x: -12, y: 28, w: 8, h: 8 };
  expect(labelledShowerTrays(slopes, [], 0.01)).toHaveLength(0);
  expect(labelledShowerTrays(slopes, [{ ...label, text: 'SHAFT' }], 0.01)).toHaveLength(0);
  expect(labelledShowerTrays(slopes, [label], 0.01, new Set(['c']))).toHaveLength(0);
  expect(labelledShowerTrays(slopes.slice(1), [label], 0.01)).toHaveLength(0);
  const read = labelledShowerTrays(slopes, [label, label], 0.01);
  expect(read).toHaveLength(1);
  expect(read[0]).toMatchObject({
    center: { x: 45, y: 45 },
    subtype: 'shower',
    widthM: 0.9,
    depthM: 0.9,
    vectorIds: ['a', 'b', 'c', 'd'],
  });
});

import { expect, it } from 'vitest';
import { wallViewport } from './wall-viewport';

const viewport = wallViewport(12000, 3000);

it('preserves the cursor anchor through zoom and returns to full extents', () => {
  const cursor = { x: 3100, y: 1900 };
  const camera = viewport.zoomAt(viewport.full, 2.4, cursor);
  expect((cursor.x - camera.x) * camera.zoom).toBeCloseTo(cursor.x - viewport.full.x);
  expect((cursor.y - camera.y) * camera.zoom).toBeCloseTo(cursor.y - viewport.full.y);
  expect(viewport.zoomAt(camera, 0.01, cursor)).toEqual(viewport.full);
  expect(viewport.display(viewport.full).focus).toBeUndefined();
});

it('bounds pan and zoom so the viewport cannot leave the wall', () => {
  const camera = viewport.bound({ x: -50000, y: 50000, zoom: 100 });
  const { focus, percent } = viewport.display(camera);
  expect(percent).toBe(4800);
  expect(focus!.x).toBe(0);
  expect(focus!.y + focus!.h).toBe(3000);
  expect(viewport.bound({ x: -1, y: -1, zoom: 1 })).toEqual(viewport.full);
});

it.each([0.75, 1.8, 4])('fits a narrow reference on a wide wall at aspect %s', (aspect) => {
  const box = { x: 4800, y: 400, w: 1100, h: 2200 };
  const camera = viewport.target(box, aspect);
  const { view } = viewport.display(camera);
  const [, , width, height] = view.split(' ').map(Number);
  expect(Math.max(width, height * aspect)).toBeGreaterThan(box.w);
  expect(Math.max(height, width / aspect)).toBeGreaterThan(box.h);
  expect(camera.zoom).toBeCloseTo(Math.max(1, Math.max(13872, 4872 * aspect) / (2464 * aspect)));
});

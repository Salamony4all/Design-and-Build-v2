import { expect, it } from 'vitest';
import type { PhotoSamples, PhotoWall } from './photo-wall-fit';
import { shelfPanels } from './shelf-panels';

const bank: PhotoWall['panels'][number] = {
  left: 0.3,
  right: 0.7,
  top: 0.1,
  bottom: 0.9,
  slats: 12,
  depth: 0.4,
  color: [1, 1, 1],
};

function image(): PhotoSamples {
  const width = 160,
    height = 320;
  const rgb = new Uint8Array(width * height * 3).fill(190);
  const depth = new Float32Array(width * height);
  for (let y = 32; y < 288; y++)
    for (let x = 48; x < 112; x += 5) {
      const i = 3 * (y * width + x);
      rgb.fill(150, i, i + 3);
    }
  return { width, height, rgb, depth };
}

function ledge(img: PhotoSamples, x: number, y: number, w: number, h: number) {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) {
      const k = j * img.width + i;
      img.rgb.set([102, 51, 51], k * 3);
      img.depth[k] = 0.75;
    }
}

it('finds shelves on opposite sides and samples the solid face', () => {
  const img = image();
  ledge(img, 10, 100, 100, 9);
  ledge(img, 85, 220, 68, 12);
  const panels = shelfPanels(img, [bank]);
  expect(panels).toHaveLength(2);
  expect(panels[0].left * img.width).toBeCloseTo(10, 0);
  expect(panels[1].right * img.width).toBeCloseTo(153, 0);
  expect(panels[0].top * img.height).toBeGreaterThanOrEqual(99);
  expect(panels[1].bottom * img.height).toBeLessThanOrEqual(233);
  for (const p of panels) expect(p).toMatchObject({ slats: 0, color: [0.4, 0.2, 0.2], depth: 0.75 });
});

it('skips an existing horizontal bank and isolated edge', () => {
  const img = image();
  ledge(img, 20, 120, 120, 10);
  ledge(img, 20, 200, 120, 1);
  const existing = {
    ...bank,
    left: 0.125,
    right: 0.875,
    top: 120 / 320,
    bottom: 130 / 320,
    horizontal: true,
  };
  expect(shelfPanels(img, [bank, existing])).toEqual([]);
  expect(shelfPanels(img, [])).toEqual([]);
});

it('requires a projection beyond the bank and rejects uncorrelated noise', () => {
  const img = image();
  ledge(img, 50, 150, 60, 10);
  expect(shelfPanels(img, [bank])).toEqual([]);
  let state = 123;
  for (let i = 0; i < img.rgb.length; i++) {
    state = (1664525 * state + 1013904223) >>> 0;
    img.rgb[i] = state >>> 24;
  }
  expect(shelfPanels(img, [bank])).toEqual([]);
});

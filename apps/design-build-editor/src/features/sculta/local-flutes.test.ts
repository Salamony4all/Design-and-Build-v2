import { expect, it } from 'vitest';
import { localFlutes } from './local-flutes';

function image(width = 160, height = 200) {
  const rgb = new Uint8Array(width * height * 3);
  const depth = new Float32Array(width * height);
  return { width, height, rgb, depth };
}

it('joins interrupted ridges but keeps separated banks at their own heights', () => {
  const img = image();
  for (let y = 20; y < 180; y++) {
    if ((y >= 50 && y < 55) || (y >= 110 && y < 135)) continue;
    for (let x = 32; x < 80; x += 4) {
      if (x < 48 && y >= 60 && y < 90) continue;
      const i = y * img.width + x;
      img.rgb.set([204, 153, 102], 3 * i);
      img.depth[i] = 0.75;
    }
  }
  const finish = { left: 30 / 160, right: 78 / 160, slats: 12, color: [0.8, 0.6, 0.4], depth: 0.75 };
  expect(localFlutes(img)).toEqual([
    { ...finish, top: 20 / 200, bottom: 110 / 200 },
    { ...finish, top: 135 / 200, bottom: 180 / 200 },
  ]);
});

it('rejects unrelated rising edges in random texture', () => {
  const img = image(320, 360);
  let state = 42;
  for (let i = 0; i < img.rgb.length; i++) {
    state = (1664525 * state + 1013904223) >>> 0;
    img.rgb[i] = state >>> 24;
  }
  expect(localFlutes(img)).toEqual([]);
});

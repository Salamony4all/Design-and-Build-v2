import { expect, it } from 'vitest';
import { artworkFrame } from './artwork-frame';
import { fitTracedWall } from './fit-traces';
import { curvedBanks } from './fit-decor';
import { fitPhotoWall } from './photo-wall-fit';
import { photoWallSchema, type PhotoWall } from './photo-wall-fit';

function display(left: number, edge: number) {
  const width = 360,
    height = 300;
  const rgb = new Uint8Array(width * height * 3).fill(184);
  const depth = new Float32Array(width * height).fill(0.3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let c = 184;
      if (x < 48 && x % 5 < 2) c = 20;
      if (
        x >= left &&
        x <= left + 144 &&
        y >= 26 &&
        y <= 274 &&
        (x === left || x === left + 144 || y === 26 || y === 274)
      )
        c = edge;
      if (x > left + 46 && x < left + 104 && y > 60 && y < 234) {
        c = x % 6 < 3 ? 55 : 148;
        depth[y * width + x] = 0.85;
      }
      const i = 3 * (y * width + x);
      rgb.fill(c, i, i + 3);
    }
  return { rgb, width, height, depth };
}
it.each([
  [88, 10],
  [128, 250],
])('locates a shifted frame at %i and excludes the surrounding samples', (left, edge) => {
  const img = display(left, edge);
  const fit = photoWallSchema.parse(fitTracedWall(img, [], 'auto', 4.5, true));
  expect(fit.preservePaint).toBe(true);
  expect(fit.sourceCrop!.left * img.width).toBeGreaterThanOrEqual(left);
  expect(fit.sourceCrop!.right * img.width).toBeLessThanOrEqual(left + 144);
  expect(fit.referenceBox!.right - fit.referenceBox!.left).toBeCloseTo(144 / 248 / 4.5, 2);
  expect(fit.panels).toHaveLength(1);
  expect(fit.panels[0].depth).toBeCloseTo(0.85);
  expect(fit.panels[0].slats).toBeGreaterThanOrEqual(8);
  expect(fit.panels[0].left).toBeGreaterThan(0.45);
  expect(fit.panels[0].right).toBeLessThan(0.55);
  expect(fitTracedWall(img, [], 'panels', 4.5, false).sourceCrop).toBeUndefined();
});
it('keeps a full image when the only strong lines are vertical', () => {
  const img = display(86, 184);
  expect(artworkFrame(img)).toBeUndefined();
});

it('requires separate ring evidence for a second medallion', () => {
  const img = display(86, 184);
  img.rgb.fill(232);
  function disc(cx: number, cy: number, r: number) {
    for (let y = 0; y < img.height; y++)
      for (let x = 0; x < img.width; x++) {
        if (Math.hypot(x - cx, y - cy) < r) {
          const i = 3 * (y * img.width + x);
          img.rgb.fill(30, i, i + 3);
        }
      }
  }
  disc(102, 122, 64);
  expect(fitPhotoWall(img, true).shapes).toBeUndefined();
  disc(258, 182, 38);
  const fit = fitPhotoWall(img, true);
  expect(fit.circle).toBeDefined();
  expect(fit.shapes).toHaveLength(1);
  expect(photoWallSchema.safeParse(fit).success).toBe(true);
});
it('fits a curved bank only with matching grooves and an illuminated boundary', () => {
  const img = display(86, 184);
  const bank = {
    left: 0,
    right: 0.15,
    top: 0,
    bottom: 1,
    color: [0.1, 0.2, 0.3] as [number, number, number],
    depth: 0.4,
    slats: 9,
  };
  const fit: PhotoWall = {
    version: 1,
    backing: [1, 1, 1],
    panels: [bank],
    sweep: {
      start: 0,
      end: 1,
      nearStart: true,
      horizontal: false,
      led: true,
      depth: 0.4,
      color: bank.color,
      samples: Array.from({ length: 17 }, (_, k) => 0.28 + 0.07 * Math.cos((k * Math.PI) / 8)),
    },
  };
  const curved = curvedBanks(img, fit);
  expect(curved?.shapes[0].slats).toBe(21);
  expect(curved?.shapes[0].points[8][0]).toBeCloseTo(0.21);
  expect(curvedBanks(img, { ...fit, panels: [] })).toBeUndefined();
  expect(curvedBanks(img, { ...fit, sweep: { ...fit.sweep!, led: false } })).toBeUndefined();
});

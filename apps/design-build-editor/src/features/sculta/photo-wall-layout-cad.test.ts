import { expect, it } from 'vitest';
import { photoWallCad } from './photo-wall-cad';
import { photoWallSchema, type PhotoWall } from './photo-wall-fit';

const host = {
  wallId: 'w',
  side: 'interior' as const,
  wallLengthMm: 4000,
  wallHeightMm: 3000,
  wallThicknessMm: 150,
  openingsMm: [],
};
const door = { ...host, openingsMm: [{ kind: 'door' as const, u0: 1500, u1: 2500, z0: 0, z1: 2200 }] };
const color: PhotoWall['backing'] = [1, 1, 1];
const photo: PhotoWall = { version: 1, backing: color, panels: [] };
const panel = { left: 0, top: 0, bottom: 1, right: 1, color, depth: 1, slats: 20 };
const bounds = { left: 0.25, top: 0.25, right: 0.75, bottom: 0.75 };

it('cuts the lower panel and its entire lattice around the raised panel and door', () => {
  const layout = photoWallSchema.parse({
    ...photo,
    panels: [{ ...panel, ...bounds, slats: 0 }, panel],
    panelOrder: [1, 0],
  });
  const { rectangles, holes } = photoWallCad(layout, door).elevation;
  expect(rectangles.some((r) => r.panelIndex === 0)).toBe(true);
  expect(rectangles.filter((r) => r.panelIndex === 1).length).toBeGreaterThan(4);
  for (const r of rectangles) {
    if (r.panelIndex === 1) expect(r.x1 <= -1003 || r.x0 >= 1003 || r.z1 <= 747 || r.z0 >= 2253).toBe(true);
    const h = holes[0];
    expect(r.x1 <= h.x0 || r.x0 >= h.x1 || r.z0 >= h.z1).toBe(true);
  }
});

it('keeps adjacent panels whole and bay keys stable after a resize', () => {
  const panels = [
    { ...panel, right: 0.5 },
    { ...panel, left: 0.5 },
  ];
  const build = () => photoWallCad({ ...photo, panels }, host, { slats2: 13 });
  expect(build().elevation.rectangles).toHaveLength(1 + 2 + 20 + 13);
  panels[0].right = 0.001;
  expect(build().params.slats2).toBe(13);
  expect(build().elevation.rectangles).toHaveLength(15);
});

it.each([true, false])('fits both sweep and cove into the edited box, horizontal=%s', (horizontal) => {
  const sweep = {
    horizontal,
    nearStart: horizontal,
    start: 0.1,
    end: 0.8,
    color,
    depth: 1,
    led: true,
    samples: Array.from({ length: 17 }, (_, i) => 0.3 + i * 0.02),
  };
  const [face, led] = photoWallCad({ ...photo, sweep, sweepBox: bounds }, host).elevation.profiles;
  const x = face.points.map((p) => p[0]),
    z = face.points.map((p) => p[1]);
  expect([Math.min(...x), Math.max(...x), Math.min(...z), Math.max(...z)]).toEqual([-1000, 1000, 750, 2250]);
  expect(led.points.slice(0, -led.points.length / 2)).toEqual(face.points.slice(0, -2));
  expect(led.points.every(([x, z]) => Math.abs(x) <= 1000 && z >= 750 && z <= 2250)).toBe(true);
});

it('retains a blocked disc only as a preview candidate', () => {
  const layout = { ...photo, circle: { x: 0.5, y: 0.5, rx: 0.1, ry: 0.1, depth: 1, color } };
  const preview = photoWallCad(layout, door, {}, true);
  expect(preview.empty).toBe(true);
  expect(preview.elevation.disc).toBeUndefined();
  expect(preview.elevation.discCandidate).toEqual({ cx: 0, cz: 1500, r: 300 });
  expect(() => photoWallCad(layout, door)).toThrow(/No features/);
});

it('sizes the relief separately from backing and keeps opening cuts', () => {
  const relief = { width: 64, height: 64, sourceAspect: 1, color, dataBase64: '', cncHeightmapPngBase64: '' };
  const layout = { ...photo, relief, reliefBox: bounds };
  const result = photoWallCad(layout, host);
  expect(result.script).toContain('box(4000, 15, 3000)');
  expect(result.script).toContain('box(2000, 32, 1500)');
  expect(result.relief).toMatchObject({ bounds });
  expect(photoWallCad(layout, door).script).not.toContain('box(2000, 32, 1500)');
});

it('preserves both sweep endpoints as fluted banks move and clamps unsafe endpoints', () => {
  const sweep = {
    horizontal: false,
    nearStart: true,
    start: 0,
    end: 1,
    color,
    depth: 1,
    led: true,
    samples: Array.from({ length: 17 }, (_, i) => 0.3 + i * 0.02),
  };
  const layout = {
    ...photo,
    sweep,
    sweepBox: bounds,
    panels: [
      { ...panel, right: 0.2 },
      { ...panel, left: 0.8 },
    ],
  };
  const { sweepEnds, profiles } = photoWallCad(layout, host).elevation;
  expect(sweepEnds).toEqual({ near: 0.2, far: 0.8 });
  const moved = { ...layout, panels: [], sweepEnds };
  expect(photoWallCad(moved, host).elevation.profiles).toEqual(profiles);
  const clamped = photoWallCad({ ...moved, sweepEnds: { near: 1, far: 0 } }, host).elevation.sweepEnds;
  expect(clamped?.near).toBeLessThan(0.3);
  expect(clamped?.far).toBeGreaterThan(0.62);
});

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseGlbMeshesMm } from 'design-build-export-services';
import { expect, it } from 'vitest';
import { photoWallCad } from './photo-wall-cad';
import type { PhotoWall } from './photo-wall-fit';

const host = {
  wallId: 'w',
  side: 'interior' as const,
  wallLengthMm: 4000,
  wallHeightMm: 3000,
  wallThicknessMm: 150,
  openingsMm: [],
};
const color: PhotoWall['backing'] = [1, 1, 1];
const photo: PhotoWall = { version: 1, backing: color, panels: [] };
const face = (x: number): NonNullable<PhotoWall['shapes']>[number] => ({
  color,
  depth: 1,
  points: [
    [x, 0],
    [x + 0.4, 0],
    [x + 0.4, 1],
    [x, 1],
  ],
});

it('scales closed outlines and stacks only overlapping bounds', () => {
  const cad = photoWallCad({ ...photo, shapes: [face(0), face(0.6), face(0.1)] }, host);
  expect(cad.elevation.profiles.map((p) => p.shapeIndex)).toEqual([0, 1, 2]);
  expect(cad.elevation.profiles[0].points).toContainEqual([-2000, 3000]);
  expect(cad.script.match(/move\(0, -15, 0\)/g)).toHaveLength(2);
  expect(cad.script).toContain('move(0, -43, 0)');
});
it('cuts a curved profile and splits its slats around a door', () => {
  const shape = { ...face(0.3), smooth: [true, true, true, true], slats: 5 };
  const cad = photoWallCad(
    { ...photo, shapes: [shape] },
    { ...host, openingsMm: [{ kind: 'door', u0: 1500, u1: 2500, z0: 0, z1: 2200 }] },
  );
  expect(cad.script).toContain('cut(_void_0)');
  const [base, ...slats] = cad.elevation.profiles;
  expect(base.points.length).toBeGreaterThan(4);
  expect(slats).toHaveLength(5);
  for (const { points } of slats)
    expect(points.every(([x, z]) => Math.abs(x) >= 530 || z >= 2230)).toBe(true);
});
it('clips battens to disconnected spans of a concave face', () => {
  const cad = photoWallCad(
    {
      ...photo,
      shapes: [
        {
          color,
          depth: 0,
          slats: 1,
          points: [
            [0, 0],
            [1, 0],
            [1, 0.3],
            [0.1, 0.3],
            [0.1, 0.7],
            [1, 0.7],
            [1, 1],
            [0, 1],
          ],
        },
      ],
    },
    host,
  );
  expect(cad.elevation.profiles.slice(1).map((p) => p.points.map((v) => v[1]))).toEqual([
    [0, 0, 900, 900],
    [2100, 2100, 3000, 3000],
  ]);
});
it('rejects a crossed profile', () => {
  expect(() =>
    photoWallCad(
      {
        ...photo,
        shapes: [
          {
            color,
            depth: 1,
            points: [
              [0, 0],
              [1, 1],
              [1, 0],
              [0, 1],
            ],
          },
        ],
      },
      host,
    ),
  ).toThrow(/Invalid shape/);
});

const horizontalWall: PhotoWall = {
  ...photo,
  panels: [{ left: 0, right: 1, top: 0, bottom: 1, color, depth: 1, slats: 5, horizontal: true }],
  shapes: [{ ...face(0.3), horizontal: true, slats: 5 }],
};
const withDoor = { ...host, openingsMm: [{ kind: 'door' as const, u0: 1500, u1: 2500, z0: 0, z1: 2200 }] };

it('keeps a horizontal pitch and splits both types of batten around doors', () => {
  const { elevation } = photoWallCad(horizontalWall, withDoor);
  expect(elevation.pitches.slats1).toBeCloseTo(2994 / 5);
  const bars = elevation.rectangles.filter((r) => r.panelIndex === 0 && r.color === color);
  const strips = elevation.profiles
    .slice(1)
    .map(({ points: p }) => ({ x0: p[0][0], x1: p[1][0], z0: p[0][1], z1: p[2][1] }));
  expect(bars).toHaveLength(9);
  expect(strips).toHaveLength(9);
  for (const r of [...bars, ...strips]) {
    expect(r.z1 - r.z0).toBeGreaterThan(330);
    expect(r.z1 - r.z0).toBeLessThan(340);
    expect(r.x1 <= -530 || r.x0 >= 530 || r.z0 >= 2230).toBe(true);
  }
});

const worker = resolve(process.cwd(), '../../tools/sculta-worker');
it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
  'matches horizontal GLB battens to elevation heights',
  async () => {
    const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
    const { script } = photoWallCad(horizontalWall, withDoor);
    const built = await compileScultaAssembly({
      code: script,
      unit: 'mm',
      includeStep: false,
      includePng: false,
    });
    expect(built.ok, built.error).toBe(true);
    const meshes = parseGlbMeshesMm(Buffer.from(built.glbBase64, 'base64'));
    for (const prefix of ['fluted_slat_', 'custom_slat_']) {
      const centers = meshes
        .filter((m) => m.name.startsWith(prefix))
        .map((m) => {
          const zs = m.verts.map((p) => p.z);
          return (Math.max(...zs) + Math.min(...zs)) / 2;
        })
        .sort((a, b) => a - b);
      expect(centers).toHaveLength(9);
      const pitch = prefix === 'fluted_slat_' ? 2994 / 5 : 600;
      centers.forEach((z, i) => expect(z).toBeCloseTo(1500 + (Math.floor(i / 2) - 2) * pitch, 0));
    }
  },
  30000,
);

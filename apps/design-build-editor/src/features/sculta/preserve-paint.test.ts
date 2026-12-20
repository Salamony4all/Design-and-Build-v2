import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { parseGlbMeshesMm } from 'design-build-export-services';
import { bendGlbToCurvedWall, inspectGlbBackAnchorMm } from './glb-wall-bend';
import { photoWallCad } from './photo-wall-cad';
import type { PhotoWall, WallShape } from './photo-wall-fit';

const host = {
  wallId: 'w',
  side: 'interior' as const,
  wallLengthMm: 4000,
  wallHeightMm: 3000,
  wallThicknessMm: 150,
  openingsMm: [],
};
const door = { ...host, openingsMm: [{ kind: 'door' as const, u0: 1500, u1: 2500, z0: 0, z1: 2200 }] };
const color: PhotoWall['backing'] = [0.3, 0.6, 0.9];
const photo: PhotoWall = { version: 1, backing: [1, 1, 1], preservePaint: true, panels: [] };
const shape: WallShape = {
  points: [
    [0.1, 0.4],
    [0.25, 0.2],
    [0.4, 0.4],
    [0.25, 0.6],
  ],
  smooth: [true, true, true, true],
  depth: 1,
  color,
};

it('keeps legacy sheets and offsets unless preserving paint', () => {
  const fit = { ...photo, shapes: [shape] };
  const cad = photoWallCad(fit, host);
  expect(cad.elevation.rectangles).toHaveLength(0);
  expect(cad.script).not.toContain('backing_');
  expect(cad.script).toContain('move(0, 0, 0)');
  expect(cad.empty).toBe(false);
  for (const preservePaint of [false, undefined]) {
    const legacy = photoWallCad({ ...fit, preservePaint }, host);
    expect(legacy.elevation.rectangles).toHaveLength(1);
    expect(legacy.script).toContain('backing_');
    expect(legacy.script).toContain('move(0, -15, 0)');
  }
});

it('rejects an empty installation even when a shape is hidden by a door', () => {
  const hidden: PhotoWall = {
    ...photo,
    shapes: [
      {
        color,
        depth: 1,
        points: [
          [0.45, 0.5],
          [0.55, 0.5],
          [0.5, 0.6],
        ],
      },
    ],
  };
  expect(() => photoWallCad(hidden, door)).toThrow(/No features/);
  expect(photoWallCad(hidden, door, {}, true).empty).toBe(true);
});

it('places panel backs on the paint and battens against the panel around a door', () => {
  const cad = photoWallCad(
    { ...photo, panels: [{ left: 0, right: 1, top: 0, bottom: 1, slats: 10, color, depth: 1 }] },
    door,
  );
  expect(cad.script).toContain('align(y, max, 0)');
  expect(cad.script).toContain('align(y, max, -44)');
  for (const r of cad.elevation.rectangles) {
    expect(r.panelIndex).toBe(0);
    expect(r.x1 <= -530 || r.x0 >= 530 || r.z0 >= 2230).toBe(true);
  }
});

const worker = resolve(process.cwd(), '../../tools/sculta-worker');
it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
  'exports an off-center smooth shape at its wall elevation with a flush back',
  async () => {
    const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
    const cad = photoWallCad({ ...photo, shapes: [shape] }, host);
    expect(cad.elevation.profiles[0].points.length).toBeGreaterThan(4);
    const built = await compileScultaAssembly({
      code: cad.script,
      unit: 'mm',
      includeStep: false,
      includePng: false,
    });
    expect(built.ok, built.error).toBe(true);
    const anchor = inspectGlbBackAnchorMm(Buffer.from(built.glbBase64, 'base64'))!;
    expect(anchor.backOffsetMm).toBeCloseTo(0);
    expect(anchor.depthMm).toBeCloseTo(28);
    expect(anchor.boundsM.xMin).toBeCloseTo(-1.6);
    expect(anchor.boundsM.xMax).toBeCloseTo(-0.4);
    expect(anchor.boundsM.yMin).toBeCloseTo(1.2);
    expect(anchor.boundsM.yMax).toBeCloseTo(2.4);
  },
  30000,
);

it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
  'keeps the same sculpted relief across a partial wall and door with and without backing',
  async () => {
    const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
    const data = Buffer.alloc(64 * 64 * 2);
    for (let i = 0; i < 4096; i++) data.writeUInt16LE(i * 16, i * 2);
    const sculpt = async (preservePaint: boolean) => {
      const cad = photoWallCad(
        {
          ...photo,
          preservePaint,
          reliefBox: { left: 0.1, right: 0.8, top: 0.05, bottom: 0.7 },
          relief: {
            color,
            width: 64,
            height: 64,
            sourceAspect: 1,
            dataBase64: data.toString('base64'),
            cncHeightmapPngBase64: '',
          },
        },
        door,
      );
      const built = await compileScultaAssembly({
        code: cad.script,
        unit: 'mm',
        includeStep: false,
        includePng: false,
      });
      expect(built.ok, built.error).toBe(true);
      const bent = bendGlbToCurvedWall(Buffer.from(built.glbBase64, 'base64'), door, null, cad.relief);
      expect(bent.sculptedRelief).toBe(true);
      const parts = parseGlbMeshesMm(bent.glbBytes).filter((m) => m.name.startsWith('relief_panel_'));
      expect(parts.length).toBeGreaterThan(1);
      return parts.flatMap((m) => m.verts.map((p) => Math.round((p.y + (preservePaint ? 0 : 15)) * 100)));
    };
    const bare = await sculpt(true),
      backed = await sculpt(false);
    expect(bare.length).toBe(backed.length);
    expect(bare.every((y, i) => Math.abs(y - backed[i]) <= 1)).toBe(true);
  },
  30000,
);

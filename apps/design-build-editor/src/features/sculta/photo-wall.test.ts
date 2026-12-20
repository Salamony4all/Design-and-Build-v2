import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { parseGlbMeshesMm } from 'design-build-export-services';
import { encodePng } from '../../harness/encode-png';
import { POST } from '../../app/api/models/sculta/photo-wall/route';
import { fitPhotoWall, type WallShape } from './photo-wall-fit';
import { photoWallCad, smoothBoundary } from './photo-wall-cad';
import { wallProjection } from './photo-wall-crop';

it('straightens a trapezoid and rejects crossed corners', () => {
  const corners = [
    { x: 60, y: 0 },
    { x: 360, y: 20 },
    { x: 420, y: 320 },
    { x: 0, y: 300 },
  ];
  const { map } = wallProjection(corners);
  for (const [i, p] of [map(0, 0), map(1, 0), map(1, 1), map(0, 1)].entries()) {
    expect(p.x).toBeCloseTo(corners[i].x);
    expect(p.y).toBeCloseTo(corners[i].y);
  }
  expect(() => wallProjection([corners[0], corners[2], corners[1], corners[3]])).toThrow();
});

function fixture(type = 'mixed') {
  const width = 480,
    height = 320;
  const rgb = Buffer.alloc(3 * width * height),
    rgba = Buffer.alloc(4 * width * height, 255),
    depth = new Float32Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let c = 195,
        d = 0.2;
      if (type === 'mixed') {
        if (x < 96 || x >= 384) {
          c = x % 8 >= 4 ? 150 : 58;
          d = 0.36;
        } else if (x < 230 + 38 * Math.sin((2 * Math.PI * y) / height)) {
          c = 104;
          d = 0.65;
        }
        if (Math.hypot(x - 304, y - 160) < 48) {
          c = 244;
          d = 0.91;
        }
      } else if (type === 'art' || type === 'reflected') {
        const u = type === 'art' ? x : width - 1 - x;
        if (Math.abs(u - 110) + 0.7 * Math.abs(y - 150) < 88) c = 40;
        if (Math.hypot((u - 345) / 97, (y - 182) / 106) < 1) c = 95;
      } else if (type === 'dark') {
        if (x < 144 || x >= 336) c = x % 8 >= 4 ? 19 : 13;
        else if (y > 174 + 42 * Math.sin(((x - 144) * Math.PI) / 96)) {
          c = 92;
          d = 0.8;
        }
      } else if (type === 'panels') {
        c = (x < 240 ? 96 : 204) + (y > 160 ? 32 : 0);
        d = x < 240 ? 0.3 : 0.7;
      } else if (type === 'organic') c = Math.round(150 + 40 * Math.sin((x + y) / 24));
      for (let channel = 0; channel < 3; channel++) rgb[3 * i + channel] = rgba[4 * i + channel] = c;
      depth[i] = d;
    }
  return { width, height, rgb, depth, rgba };
}
const hostWall = {
  wallId: 'w',
  side: 'interior' as const,
  wallLengthMm: 4500,
  wallHeightMm: 3000,
  wallThicknessMm: 150,
  openingsMm: [],
};
const request = async (body: object) => {
  const res = await POST(
    new Request('http://localhost/api/models/sculta/photo-wall', {
      method: 'POST',
      body: JSON.stringify({ assemblyId: 'wall', hostWall, ...body }),
    }),
  );
  return res.json();
};
it('fits the S sweep, repeated flutes and circle independently', () => {
  const fit = fitPhotoWall(fixture());
  expect(fit.circle?.x).toBeCloseTo(304 / 480, 2);
  expect(fit.circle?.ry).toBeCloseTo(0.15, 2);
  expect(fit.panels.filter((p) => p.slats).map((p) => p.slats)).toEqual([12, 12]);
  expect(fit.sweep?.horizontal).toBe(false);
  expect(fit.sweep?.nearStart).toBe(true);
  expect(smoothBoundary(fit.sweep!.samples)[16]).toBeCloseTo(268 / 480, 1);
  expect(fitPhotoWall(fixture())).toEqual(fit);
  const sweep = photoWallCad(fit, hostWall)
    .script.split('\n')
    .find((line) => line.startsWith('gypsum_sweep_'))!;
  expect(sweep).not.toContain('(-2250,');
  expect(sweep).toContain('extrude2d');
});
it('limits a horizontal sweep to the space between dark fluted banks', () => {
  const fit = fitPhotoWall(fixture('dark'));
  expect(fit.panels.filter((p) => p.slats).map((p) => p.slats)).toEqual([18, 18]);
  expect(fit.sweep?.horizontal).toBe(true);
  expect(fit.sweep?.start).toBeCloseTo(0.3, 2);
  expect(fit.sweep?.end).toBeCloseTo(0.7, 2);
  expect(fit.sweep?.nearStart).toBe(false);
});
it('keeps orthogonal panel seams straight and uses depth to separate surfaces', () => {
  const fit = fitPhotoWall(fixture('panels'));
  expect(fit.panels.length).toBe(4);
  expect(fit.circle).toBeUndefined();
  expect(fit.sweep).toBeUndefined();
  expect(fit.panels[0].depth).toBeLessThan(fit.panels[3].depth);
  const cad = photoWallCad(fit, hostWall);
  expect(cad.script).toContain('box(2234.6, 26.1');
  expect(photoWallCad(fit, hostWall, { gap: 14 }).script).not.toEqual(cad.script);
});
it('previews the actual slat spacing, mirrored masks and excluded disc', async () => {
  const photoWall = fitPhotoWall(fixture());
  const opening = { kind: 'window' as const, u0: 1250, u1: 2000, z0: 1100, z1: 2000 };
  const back = { ...hostWall, side: 'exterior' as const, openingsMm: [opening] };
  const data = await request({ previewOnly: true, photoWall, hostWall: back });
  expect(data).toEqual({ ok: true, photoWall });
  const cad = photoWallCad(data.photoWall, back, { slats1: 9, diameter: 600 });
  expect(cad.elevation.holes[0]).toMatchObject({ x0: 220, x1: 1030 });
  expect(cad.elevation.disc).toBeUndefined();
  expect(cad.notes).toContain('Disc omitted at opening');
  expect(cad.script).not.toContain('medallion_disk');
  expect(cad.elevation.pitches.slats1).toBeCloseTo(
    ((photoWall.panels[0].right - photoWall.panels[0].left) * 4500 - 6) / 9,
  );
  const front = photoWallCad(photoWall, { ...back, side: 'interior' }, { diameter: 600 });
  expect(front.elevation.disc?.r).toBe(300);
  expect(front.script).toContain('cyl(300,');
});

it('rejects missing workers without substituting a template', async () => {
  vi.stubEnv('SCULTA_WORKER_URL', '');
  vi.stubEnv('SCULTA_CLI_PATH', '');
  try {
    expect(await request({ photoWall: fitPhotoWall(fixture()) })).toMatchObject({ ok: false });
  } finally {
    vi.unstubAllEnvs();
  }
});
const dir = resolve(process.cwd(), '../../tools');
it.skipIf(!existsSync(resolve(dir, 'sculta-worker/node_modules/sculta-3d')))(
  'matches the cut list to each scaled GLB slat when only one fluted bay is resized',
  async () => {
    const { compileScultaAssembly } = await import(
      pathToFileURL(resolve(dir, 'sculta-worker/server.mjs')).href
    );
    const host = { ...hostWall, wallLengthMm: 13495 };
    const fit = fitPhotoWall(fixture());
    const first = fit.panels[0];
    const last = fit.panels[fit.panels.length - 1];
    const { script } = photoWallCad(
      {
        ...fit,
        panels: [
          { ...first, right: 3583 / 13495, bottom: 1931.2 / 3000 },
          { ...last, color: first.color },
        ],
      },
      host,
    );
    const built = await compileScultaAssembly({
      code: script,
      unit: 'mm',
      includeStep: false,
      includePng: false,
    });
    expect(built.ok, built.error).toBe(true);
    const slats = parseGlbMeshesMm(Buffer.from(built.glbBase64, 'base64')).filter((mesh) =>
      mesh.name.startsWith('fluted_slat_'),
    );
    expect(slats).toHaveLength(24);
    for (const mesh of slats) {
      const part = built.parts.find((p: { name: string }) => p.name === mesh.name);
      const zs = mesh.verts.map((p) => p.z);
      const xs = mesh.verts.map((p) => p.x);
      expect(Math.min(...zs)).toBeCloseTo(Math.min(...xs) < 0 ? 1071.8 : 3, 1);
      expect(Math.max(...zs)).toBeCloseTo(2997, 1);
      expect(part.invariants.bbox_min[2]).toBeCloseTo(Math.min(...zs), 1);
      expect(part.invariants.bbox_max[2]).toBeCloseTo(Math.max(...zs), 1);
      expect(part.invariants.size[0]).toBeCloseTo(Math.max(...xs) - Math.min(...xs), 1);
    }
  },
);

const ready =
  existsSync(
    resolve(dir, 'depth-worker/.cache/onnx-community/depth-anything-v2-small/onnx/model_quantized.onnx'),
  ) &&
  existsSync(resolve(dir, 'depth-worker/node_modules/@huggingface/transformers')) &&
  existsSync(resolve(dir, 'sculta-worker/node_modules/sculta-3d'));
async function withWorkers(run: (image: (type: string) => string) => Promise<void>) {
  const servers: Server[] = [];
  const serve = async (folder: string, method: string) => {
    const worker = await import(pathToFileURL(resolve(dir, folder, 'server.mjs')).href);
    const server: Server = worker[method]();
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('No worker address');
    return 'http://127.0.0.1:' + addr.port;
  };
  const image = (type: string) => {
    const f = fixture(type);
    return 'data:image/png;base64,' + encodePng(f.rgba, f.width, f.height).toString('base64');
  };
  try {
    vi.stubEnv('DEPTH_OFFLINE_ONLY', '1');
    vi.stubEnv('SCULTA_WORKER_URL', await serve('sculta-worker', 'createScultaWorkerServer'));
    vi.stubEnv('DEPTH_WORKER_URL', await serve('depth-worker', 'createDepthWorkerServer'));
    await run(image);
  } finally {
    vi.unstubAllEnvs();
    for (const server of servers) server.close();
  }
}

it.skipIf(!ready)(
  'traces distinct artwork with real workers and rebuilds edited outlines without clashes',
  () =>
    withWorkers(async (image) => {
      const outlines = [];
      for (const [type, fitMode] of [
        ['art', 'trace'],
        ['reflected', 'auto'],
      ]) {
        const built = await request({ referenceImageDataUrl: image(type), fitMode });
        expect(built.ok, built.error).toBe(true);
        expect(built.manifest.clashCount).toBe(0);
        const shapes: WallShape[] = built.photoWall.shapes ?? [];
        expect(shapes.length).toBeGreaterThanOrEqual(2);
        expect(shapes.every((s) => s.depth >= 0 && s.depth <= 1)).toBe(true);
        expect(shapes.some((s) => s.smooth?.some(Boolean))).toBe(true);
        const dark = shapes.reduce((a, b) => (a.color[0] < b.color[0] ? a : b));
        const meanX = dark.points.reduce((sum, [x]) => sum + x, 0) / dark.points.length;
        expect(meanX).toBeCloseTo(type === 'art' ? 0.23 : 0.77, 1);
        expect(new Set(shapes.map((s) => s.depth)).size).toBeGreaterThan(1);
        outlines.push(shapes.map((s) => s.points));

        const photoWall = structuredClone(built.photoWall);
        const [point, next] = photoWall.shapes[0].points;
        point[0] += (next[0] - point[0]) * 0.1;
        point[1] += (next[1] - point[1]) * 0.1;
        const edited = await request({ photoWall });
        expect(edited.ok, edited.error).toBe(true);
        expect(edited.manifest.clashCount).toBe(0);
        expect(edited.script).not.toEqual(built.script);
        expect(edited.glbBase64 === built.glbBase64).toBe(false);
      }
      expect(outlines[0]).not.toEqual(outlines[1]);
    }),
  90000,
);

it.skipIf(!ready)(
  'uses real Depth and Sculta workers, edits the saved fit offline from depth, and cuts openings',
  () =>
    withWorkers(async (image) => {
      const legacy = await fetch(process.env.DEPTH_WORKER_URL + '/v1/extract-relief', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + (process.env.DEPTH_WORKER_TOKEN ?? ''),
        },
        body: JSON.stringify({ imageDataUrl: image('mixed'), gridSize: 160 }),
      }).then((r) => r.json());
      expect(legacy.ok, legacy.error).toBe(true);
      expect(legacy.width).toBe(160);
      expect(legacy.photo).toBeUndefined();
      const preview = await request({ referenceImageDataUrl: image('mixed'), previewOnly: true });
      expect(preview.ok, preview.error).toBe(true);
      expect(preview.glbBase64).toBeUndefined();
      const result = await request({ photoWall: preview.photoWall, includeStep: true });
      expect(result.ok, result.error).toBe(true);
      expect(result.engine).toBe('sculta-worker');
      expect(result.manifest.clashCount).toBe(0);
      expect(result.photoWall.sweep).toBeDefined();
      expect(result.script).toContain('medallion_disk');
      expect(result.script).toContain('fluted_slat');
      expect(result.stepBase64).toBeTruthy();
      const organic = await request({ referenceImageDataUrl: image('organic') });
      expect(organic.ok, organic.error).toBe(true);
      expect(organic.basReliefSpec.heightmapEngine).toBe('depth-anything-v2-small');
      vi.stubEnv('DEPTH_WORKER_URL', '');
      const reliefBox = { left: 0.2, top: 0.1, right: 0.8, bottom: 0.6 };
      const resizedRelief = await request({ photoWall: { ...organic.photoWall, reliefBox } });
      expect(resizedRelief.ok, resizedRelief.error).toBe(true);
      expect(resizedRelief.basReliefSpec.bounds).toEqual(reliefBox);
      expect(resizedRelief.manifest.clashCount).toBe(0);
      expect(resizedRelief.script).toContain('box(2700, 32, 1500)');
      const layout = {
        ...result.photoWall,
        panels: result.photoWall.panels.map((p: object, i: number) =>
          i === 0 ? { ...p, left: 0.12, right: 0.45, top: 0.1, bottom: 0.8 } : p,
        ),
        panelOrder: [0],
        sweepBox: { left: 0.15, top: 0.08, right: 0.65, bottom: 0.75 },
        circle: { ...result.photoWall.circle, x: 0.68, y: 0.44 },
      };
      const moved = await request({ photoWall: layout, params: { diameter: 680, slats1: 14, led: 12 } });
      expect(moved.ok, moved.error).toBe(true);
      expect(moved.manifest.clashCount).toBe(0);
      expect(moved.script).toContain('cyl(340,');
      expect(moved.script).toContain('move(810, 0, 1680)');
      expect(moved.photoWall).toEqual(layout);
      expect(moved.glbBase64 === result.glbBase64).toBe(false);
      const replay = await request({ photoWall: result.photoWall, params: result.params });
      expect(replay.ok, replay.error).toBe(true);
      expect(replay.glbBase64 === result.glbBase64).toBe(true);
      const edited = await request({
        photoWall: result.photoWall,
        params: { diameter: 520, led: 16, slats1: 9 },
      });
      expect(edited.ok, edited.error).toBe(true);
      expect(edited.script).toContain('cyl(260,');
      expect(edited.script).toContain('curved_cove_led');
      expect(edited.glbBase64 === result.glbBase64).toBe(false);
      const cut = await request({
        photoWall: result.photoWall,
        hostWall: {
          ...hostWall,
          curveOffsetMm: 220,
          openingsMm: [{ kind: 'door', u0: 480, u1: 1400, z0: 0, z1: 2100 }],
        },
      });
      expect(cut.ok, cut.error).toBe(true);
      expect(cut.curvedWallRadiusMm).toBeGreaterThan(0);
      expect(cut.manifest.clashCount).toBe(0);
      expect(cut.stepBase64).toBeNull();
    }),
  90000,
);

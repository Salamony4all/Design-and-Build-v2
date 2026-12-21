import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type http from 'node:http';
import { NextRequest } from 'next/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  BOOTH_PRESETS,
  compileBoothScultaPlan,
  compileBoothSpecToPascalExtraction,
  parseAndNormalizeBoothSpec,
  synthesizeBoothSpecFromBrief,
} from './booth-spec';
import { compileScultaServerRequest } from './compile-sculta-server';
import { POST as generateBoothPost } from '../../app/api/models/booth/generate/route';

const WORKER_SERVER_PATH = path.resolve(process.cwd(), '../../tools/sculta-worker/server.mjs');
const WORKER_NODE_MODULES = path.resolve(process.cwd(), '../../tools/sculta-worker/node_modules/sculta-3d');
const HAS_LOCAL_SCULTA_WORKER = existsSync(WORKER_SERVER_PATH) && existsSync(WORKER_NODE_MODULES);

describe('booth-spec (AI Booth JSON -> Pascal + Sculta)', () => {
  it('validates, clamps bounds, and pushes furniture/floor-units clear of storage rooms', () => {
    const normalized = parseAndNormalizeBoothSpec({
      version: 1,
      title: 'Clamped Corner Booth',
      footprintMm: { width: 6000, depth: 4000, height: 3000 },
      boothType: 'corner-2-open',
      platform: { heightMm: 100, toeKickLed: true },
      pascal: {
        storageRoom: { corner: 'back-left', widthMm: 1800, depthMm: 1500, doorSide: 'east' },
        furniture: [
          // Intentionally placed inside the back-left storage room -> must be pushed clear
          { kind: 'coffee-table', xMm: 600, yMm: 500, rotationDeg: 450 },
        ],
      },
      sculta: [
        {
          kind: 'structure-addon',
          hostWall: 'right', // corner-2-open has no 'right' wall -> falls back to 'back'
          side: 'front',
          structureKind: 'canopy',
          params: { W: 99999, D: 99999, H: 99999, SWEEPING_RIBS: 1, LED: 1 },
        },
      ],
    });

    // Corner booth generates back + left clockwise walls
    expect(normalized.pascal.walls?.map((w) => w.id)).toEqual(['wall_back', 'wall_left']);

    // Furniture pushed clear of [0..1800, 0..1500] storage box & angle normalized
    const furn = normalized.pascal.furniture[0]!;
    expect(furn.yMm).toBeGreaterThan(1500);
    expect(furn.rotationDeg).toBe(90);

    // Structure add-on fell back to 'back' wall and clamped W/D/H cleanly inside booth bounds
    const addon = normalized.sculta[0]!;
    expect(addon.kind).toBe('structure-addon');
    if (addon.kind === 'structure-addon') {
      expect(addon.hostWall).toBe('back');
      expect(addon.params.W).toBeLessThanOrEqual(5600);
      expect(addon.params.D).toBeLessThanOrEqual(3600);
      expect(addon.params.H).toBeLessThanOrEqual(3000);
      expect(addon.params.PLATFORM_H).toBe(100);
      expect(addon.params.PLATFORM_LED).toBe(1);
    }
  });

  it('compiles all 3 booth presets to valid Pascal ExtractionResult and Sculta plans', () => {
    for (const [id, preset] of Object.entries(BOOTH_PRESETS)) {
      const { extraction, wallRoleToId } = compileBoothSpecToPascalExtraction(preset);
      expect(extraction.slab?.polygonM).toHaveLength(4);
      expect(extraction.walls.length).toBeGreaterThanOrEqual(1);
      expect(Object.keys(wallRoleToId).length).toBeGreaterThanOrEqual(1);

      // Verify perimeter walls are oriented so front faces inward
      const back = extraction.walls.find((w) => w.id === 'wall_back');
      if (back) {
        expect(back.startM.x).toBe(0);
        expect(back.endM.x).toBeGreaterThan(0);
      }

      const scultaPlan = compileBoothScultaPlan(preset);
      expect(scultaPlan.length).toBeGreaterThanOrEqual(2);
      for (const task of scultaPlan) {
        expect(task.script.length).toBeGreaterThan(80);
        expect(task.script.length).toBeLessThan(65536);
      }

      if (id === 'sweeping-canopy-corner') {
        expect(extraction.doors).toHaveLength(1);
        expect(extraction.walls.some((w) => w.id === 'wall_storage_south')).toBe(true);
      }
    }
  });

  it('synthesizes new booths and iteratively patches existing BoothSpec JSON from natural language', () => {
    const shellBooth = synthesizeBoothSpecFromBrief(
      '8m x 5m inline booth, height 3.4m, monolithic shell with 360mm oculus, 100mm raised platform, back-right storage room',
    );
    expect(shellBooth.footprintMm).toEqual({ width: 8000, depth: 5000, height: 3400 });
    expect(shellBooth.boothType).toBe('inline-1-open');
    expect(shellBooth.platform).toEqual({ heightMm: 100, toeKickLed: true });
    expect(shellBooth.pascal.storageRoom?.corner).toBe('back-right');
    expect(shellBooth.sculta[0]?.kind).toBe('structure-addon');
    if (shellBooth.sculta[0]?.kind === 'structure-addon') {
      expect(shellBooth.sculta[0].structureKind).toBe('shell');
      expect(shellBooth.sculta[0].params.OCULUS).toBe(360);
      expect(shellBooth.sculta[0].params.RING_LED).toBe(1);
    }

    // Iterative patch on top of existing spec
    const patched = synthesizeBoothSpecFromBrief('switch to island booth, no storage, sweeping canopy', shellBooth);
    expect(patched.boothType).toBe('island-4-open');
    expect(patched.pascal.storageRoom).toBeNull();
    expect(patched.footprintMm).toEqual({ width: 8000, depth: 5000, height: 3400 });
    if (patched.sculta[0]?.kind === 'structure-addon') {
      expect(patched.sculta[0].structureKind).toBe('canopy');
      expect(patched.sculta[0].params.SWEEPING_RIBS).toBe(1);
    }
  });

  it('POST /api/models/booth/generate returns validated BoothSpec JSON deterministically and rejects empty payloads', async () => {
    const badReq = new NextRequest('http://localhost/api/models/booth/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const badRes = await generateBoothPost(badReq);
    expect(badRes.status).toBe(400);

    const goodReq = new NextRequest('http://localhost/api/models/booth/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '6x4m corner booth with sweeping timber canopy, 100mm platform, back-left storage room',
        preferDeterministic: true,
      }),
    });
    const goodRes = await generateBoothPost(goodReq);
    expect(goodRes.status).toBe(200);
    const body = (await goodRes.json()) as {
      ok: boolean;
      engine: string;
      spec: { footprintMm: { width: number; depth: number } };
      summary: { wallCount: number; doorCount: number; scultaCount: number };
    };
    expect(body.ok).toBe(true);
    expect(body.engine).toBe('deterministic-brief');
    expect(body.spec.footprintMm.width).toBe(6000);
    expect(body.spec.footprintMm.depth).toBe(4000);
    expect(body.summary.wallCount).toBe(4); // back + left + 2 storage partitions
    expect(body.summary.doorCount).toBe(1);
    expect(body.summary.scultaCount).toBeGreaterThanOrEqual(2);
  });
});

describe.skipIf(!HAS_LOCAL_SCULTA_WORKER)('LIVE Sculta v0.4.6 worker -> BoothSpec Sculta Assemblies', () => {
  let server: http.Server | null = null;

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function ensureWorker() {
    if (server) return;
    const mod = (await import(pathToFileURL(WORKER_SERVER_PATH).href)) as {
      createScultaWorkerServer: () => http.Server;
    };
    server = mod.createScultaWorkerServer();
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    vi.stubEnv('SCULTA_WORKER_URL', `http://127.0.0.1:${addr.port}`);
  }

  it(
    'compiles sweeping-canopy-corner and monolithic-shell-pavilion Sculta plans to 0-clash GLB, STEP AP214, and SVG',
    async () => {
      await ensureWorker();

      for (const presetId of ['sweeping-canopy-corner', 'monolithic-shell-pavilion'] as const) {
        const plan = compileBoothScultaPlan(BOOTH_PRESETS[presetId]);
        for (const [idx, task] of plan.entries()) {
          const compiled = await compileScultaServerRequest({
            assemblyId: `booth_${presetId}_${idx}`,
            name: task.label,
            script: task.script,
            includeStep: true,
            includeSvg: true,
          });
          expect(compiled.ok, `${presetId}:${task.label} failed`).toBe(true);
          expect(compiled.engine).toBe('sculta-worker');
          expect(compiled.manifest.clashCount, `${presetId}:${task.label} clashes`).toBe(0);
          expect(compiled.manifest.parts.length).toBeGreaterThan(0);
          expect(compiled.glbBase64.length).toBeGreaterThan(200);
          expect(compiled.stepBase64).toBeTruthy();
          const stepText = Buffer.from(compiled.stepBase64!, 'base64').toString('utf8');
          expect(stepText).toContain('ISO-10303-21;');
          expect(compiled.svg).toContain('<svg');
        }
      }
    },
    120_000,
  );
});

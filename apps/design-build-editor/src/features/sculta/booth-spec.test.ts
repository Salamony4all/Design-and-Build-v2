import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type http from 'node:http';
import { NextRequest } from 'next/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as providerRegistry from 'design-build-provider-registry';
import {
  BOOTH_PRESETS,
  compileBoothScultaPlan,
  compileBoothSpecToPascalExtraction,
  normalizeBoothSpecWithLayout,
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

    // Without preferDeterministic and without an API key, the route MUST NOT silently return a mock booth
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', '');
    vi.stubEnv('GOOGLE_API_KEY', '');
    const regSpy = vi.spyOn(providerRegistry, 'loadRegistry').mockReturnValue({
      version: 1,
      providers: [],
      activeChatModel: null,
      activeExtractionModel: null,
      activeRenderProvider: null,
    } as ReturnType<typeof providerRegistry.loadRegistry>);
    try {
      const noKeyReq = new NextRequest('http://localhost/api/models/booth/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '6x4m exhibition booth' }),
      });
      const noKeyRes = await generateBoothPost(noKeyReq);
      expect(noKeyRes.status).toBe(400);
      const noKeyBody = (await noKeyRes.json()) as { ok: boolean; error?: string };
      expect(noKeyBody.ok).toBe(false);
      expect(noKeyBody.error).toMatch(/AI Studio|API key/i);
    } finally {
      regSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('enforces single Sculta platform owner (Policy A), strips duplicate PLATFORM_H/baseDeck, keeps Pascal slab fixed, and handles orphan platform', () => {
    const res = normalizeBoothSpecWithLayout({
      version: 1,
      title: 'Duplicate Platform Guard Booth',
      footprintMm: { width: 8000, depth: 5000, height: 3000 },
      boothType: 'inline-1-open',
      platform: { heightMm: 120, toeKickLed: true },
      pascal: { storageRoom: null, furniture: [] },
      sculta: [
        {
          kind: 'structure-addon',
          label: 'Primary Canopy',
          hostWall: 'back',
          side: 'front',
          structureKind: 'canopy',
          offsetXmm: 0,
          params: { W: 5000, D: 2200, H: 3000, SWEEPING_RIBS: 1, PLATFORM_H: 120, PLATFORM_LED: 1 },
        },
        {
          kind: 'structure-addon',
          label: 'Secondary Shell',
          hostWall: 'left',
          side: 'front',
          structureKind: 'shell',
          offsetXmm: 0,
          params: { W: 3600, D: 1600, H: 3000, PLATFORM_H: 120, PLATFORM_LED: 1 },
        },
        {
          kind: 'floor-unit',
          label: 'Counter With Conflicting Deck',
          xMm: 6200,
          yMm: 3600,
          rotationDeg: 0,
          spec: {
            kind: 'floor-installation',
            title: 'Counter',
            widthMm: 1600,
            depthMm: 650,
            heightMm: 1050,
            baseDeck: { shape: 'rect', widthMm: 2000, depthMm: 1200, heightMm: 100, ledEdge: true },
            modules: [{ kind: 'counter-unit', widthMm: 1600, depthMm: 650, heightMm: 1050 }],
          },
        },
      ],
    });

    const primary = res.spec.sculta[0]!;
    const secondary = res.spec.sculta[1]!;
    const counter = res.spec.sculta[2]!;
    expect(primary.kind === 'structure-addon' && primary.params.PLATFORM_H).toBe(120);
    expect(primary.kind === 'structure-addon' && primary.params.PLATFORM_LED).toBe(1);
    expect(secondary.kind === 'structure-addon' && secondary.params.PLATFORM_H).toBe(0);
    expect(secondary.kind === 'structure-addon' && secondary.params.PLATFORM_LED).toBe(0);
    expect(counter.kind === 'floor-unit' && counter.spec.baseDeck).toBeNull();
    expect(res.deckRectMm).toMatchObject({ heightMm: 120, ownerKind: 'structure-addon', ownerIndex: 0 });
    expect(res.notes.some((n) => /Zeroed duplicate PLATFORM_H/i.test(n))).toBe(true);
    expect(res.notes.some((n) => /Stripped baseDeck/i.test(n))).toBe(true);

    // Pascal slab stays fixed architectural subfloor (elevationM: 0, thicknessM: 0.2)
    const { extraction } = compileBoothSpecToPascalExtraction(res.spec);
    expect(extraction.slab?.elevationM).toBe(0);
    expect(extraction.slab?.thicknessM).toBe(0.2);

    // Orphan platform.heightMm > 0 with NO structure-addon and NO floor-unit baseDeck normalizes to 0 with a note
    const orphan = normalizeBoothSpecWithLayout({
      version: 1,
      title: 'No Structure Booth',
      footprintMm: { width: 5000, depth: 4000, height: 3000 },
      boothType: 'corner-2-open',
      platform: { heightMm: 100, toeKickLed: true },
      pascal: { storageRoom: null, furniture: [] },
      sculta: [
        {
          kind: 'floor-unit',
          label: 'Plain Counter',
          xMm: 2500,
          yMm: 2500,
          rotationDeg: 0,
          spec: {
            kind: 'floor-installation',
            title: 'Plain Counter',
            widthMm: 1600,
            depthMm: 650,
            heightMm: 1050,
            modules: [{ kind: 'counter-unit', widthMm: 1600, depthMm: 650, heightMm: 1050 }],
          },
        },
      ],
    });
    expect(orphan.spec.platform).toEqual({ heightMm: 0, toeKickLed: false });
    expect(orphan.deckRectMm).toBeNull();
    expect(orphan.notes.some((n) => /Normalized platform\.heightMm/i.test(n))).toBe(true);
  });

  it('automatically clamps back-wall and left-wall structure-addons and wall-features clear of back-left and back-right storage rooms', () => {
    // 1. Back-left storage room [0..1600, 0..1400] on 6000x4000 corner booth
    const backLeft = normalizeBoothSpecWithLayout({
      version: 1,
      title: 'Back-Left Storage Clamp',
      footprintMm: { width: 6000, depth: 4000, height: 3000 },
      boothType: 'corner-2-open',
      platform: { heightMm: 0, toeKickLed: false },
      pascal: {
        storageRoom: { corner: 'back-left', widthMm: 1600, depthMm: 1400, doorSide: 'east' },
        furniture: [],
      },
      sculta: [
        {
          kind: 'structure-addon',
          label: 'Back Canopy',
          hostWall: 'back',
          side: 'front',
          structureKind: 'canopy',
          offsetXmm: 0, // intentionally centered -> would hit [0..1600] storage without clamping
          params: { W: 5400, D: 2000, H: 3000, SWEEPING_RIBS: 1 },
        },
        {
          kind: 'wall-feature',
          label: 'Left Wall Feature',
          hostWall: 'left',
          side: 'front',
          spec: {
            kind: 'wall-elevation',
            title: 'Left Feature',
            elements: [
              { kind: 'fluted-niche', u0: 0.05, u1: 0.95, v0: 0.1, v1: 0.9, slatCount: 12 },
            ],
          },
        },
      ],
    });

    const backCanopy = backLeft.spec.sculta[0]!;
    expect(backCanopy.kind).toBe('structure-addon');
    if (backCanopy.kind === 'structure-addon') {
      // Back wall spans X=0..6000, storage blocks X<=1750 -> canopy left edge must stay >= 1750
      const centerX = 3000 + backCanopy.offsetXmm;
      const leftEdge = centerX - backCanopy.params.W / 2;
      const rightEdge = centerX + backCanopy.params.W / 2;
      expect(leftEdge).toBeGreaterThanOrEqual(1748);
      expect(rightEdge).toBeLessThanOrEqual(5852);
    }

    const leftFeature = backLeft.spec.sculta[1]!;
    expect(leftFeature.kind).toBe('wall-feature');
    if (leftFeature.kind === 'wall-feature') {
      // Left wall runs [0,4000]->[0,0]; back-left storage [0..1400] blocks u in [2450..4000] (u > 0.6125)
      const el = leftFeature.spec.elements[0]!;
      expect(el.kind).toBe('fluted-niche');
      if (el.kind === 'fluted-niche') {
        expect(el.u1).toBeLessThanOrEqual(2460 / 4000 + 0.005);
      }
    }

    // 2. Back-right storage room [4400..6000, 0..1400] on inline booth
    const backRight = normalizeBoothSpecWithLayout({
      version: 1,
      title: 'Back-Right Storage Clamp',
      footprintMm: { width: 6000, depth: 4000, height: 3000 },
      boothType: 'inline-1-open',
      platform: { heightMm: 0, toeKickLed: false },
      pascal: {
        storageRoom: { corner: 'back-right', widthMm: 1600, depthMm: 1400, doorSide: 'west' },
        furniture: [],
      },
      sculta: [
        {
          kind: 'structure-addon',
          label: 'Back Shell',
          hostWall: 'back',
          side: 'front',
          structureKind: 'shell',
          offsetXmm: 0,
          params: { W: 5400, D: 2000, H: 3000 },
        },
        {
          kind: 'structure-addon',
          label: 'Right Canopy',
          hostWall: 'right',
          side: 'front',
          structureKind: 'canopy',
          offsetXmm: 0,
          params: { W: 3600, D: 1600, H: 3000 },
        },
      ],
    });

    const brShell = backRight.spec.sculta[0]!;
    if (brShell.kind === 'structure-addon') {
      const centerX = 3000 + brShell.offsetXmm;
      expect(centerX + brShell.params.W / 2).toBeLessThanOrEqual(4252); // >= 150 mm clear of storage west wall (4400)
      expect(centerX - brShell.params.W / 2).toBeGreaterThanOrEqual(148);
    }
    const rightCanopy = backRight.spec.sculta[1]!;
    if (rightCanopy.kind === 'structure-addon') {
      // Right wall runs [6000,0]->[6000,4000]; storage [0..1400] blocks u in [0..1550]
      const centerU = 2000 + rightCanopy.offsetXmm;
      expect(centerU - rightCanopy.params.W / 2).toBeGreaterThanOrEqual(1548);
      expect(centerU + rightCanopy.params.W / 2).toBeLessThanOrEqual(3852);
    }
  });

  it('applies Policy A deck-aware elevation and anti-straddle rule to both Sculta floor-units and Pascal furniture', () => {
    // 8000x5000 corner booth; canopy on back wall W=4400, D=2400, offsetX=0, PLATFORM_H=100
    // -> raised deck covers X=[1800..6200], Y=[100..2500], height=100 mm
    const raw = {
      version: 1 as const,
      title: 'Deck Elevation & Anti-Straddle Test',
      footprintMm: { width: 8000, depth: 5000, height: 3000 },
      boothType: 'corner-2-open' as const,
      platform: { heightMm: 100, toeKickLed: true },
      pascal: {
        storageRoom: null,
        furniture: [
          // 1. Fully inside deck [1800..6200, 100..2500]
          { kind: 'coffee-table' as const, label: 'On-Deck Table', xMm: 4000, yMm: 1300, rotationDeg: 0 },
          // 2. Clearly outside deck
          { kind: 'lounge-chair' as const, label: 'Off-Deck Chair', xMm: 4000, yMm: 4000, rotationDeg: 0 },
          // 3. Straddling the south deck edge (y=2500, table depth=600 -> y=2200..2800)
          { kind: 'coffee-table' as const, label: 'Straddling Table', xMm: 3000, yMm: 2500, rotationDeg: 0 },
        ],
      },
      sculta: [
        {
          kind: 'structure-addon' as const,
          label: 'Deck Canopy',
          hostWall: 'back' as const,
          side: 'front' as const,
          structureKind: 'canopy' as const,
          offsetXmm: 0,
          params: { W: 4400, D: 2400, H: 3000, SWEEPING_RIBS: 1, PLATFORM_H: 100, PLATFORM_LED: 1 },
        },
        {
          // A. Floor counter fully inside deck [1800..6200, 100..2500] -> y = 0.10 m
          kind: 'floor-unit' as const,
          label: 'On-Deck Counter',
          xMm: 4000,
          yMm: 1800,
          rotationDeg: 0,
          spec: {
            kind: 'floor-installation' as const,
            title: 'On-Deck Counter',
            widthMm: 1600,
            depthMm: 650,
            heightMm: 1050,
            modules: [{ kind: 'counter-unit' as const, widthMm: 1600, depthMm: 650, heightMm: 1050 }],
          },
        },
        {
          // B. Floor counter cleanly outside deck -> y = 0 m
          kind: 'floor-unit' as const,
          label: 'Off-Deck Counter',
          xMm: 6600,
          yMm: 3900,
          rotationDeg: 0,
          spec: {
            kind: 'floor-installation' as const,
            title: 'Off-Deck Counter',
            widthMm: 1600,
            depthMm: 650,
            heightMm: 1050,
            modules: [{ kind: 'counter-unit' as const, widthMm: 1600, depthMm: 650, heightMm: 1050 }],
          },
        },
        {
          // C. Floor counter straddling deck south edge (y=2500, depth=650 -> y=2175..2825) -> pushed outside deck at y = 0 m
          kind: 'floor-unit' as const,
          label: 'Straddling Counter',
          xMm: 4500,
          yMm: 2500,
          rotationDeg: 0,
          spec: {
            kind: 'floor-installation' as const,
            title: 'Straddling Counter',
            widthMm: 1600,
            depthMm: 650,
            heightMm: 1050,
            modules: [{ kind: 'counter-unit' as const, widthMm: 1600, depthMm: 650, heightMm: 1050 }],
          },
        },
      ],
    };

    const { spec, deckRectMm, furnitureElevationsM } = compileBoothSpecToPascalExtraction(raw);
    expect(deckRectMm).toEqual({
      x0: 1800,
      y0: 100,
      x1: 6200,
      y1: 2500,
      heightMm: 100,
      ownerKind: 'structure-addon',
      ownerIndex: 0,
    });

    // Pascal furniture elevations & anti-straddle push
    expect(furnitureElevationsM['booth_furn_1']).toBeCloseTo(0.1, 4); // On-Deck Table -> y = 0.10 m
    expect(furnitureElevationsM['booth_furn_2']).toBe(0); // Off-Deck Chair -> y = 0
    expect(furnitureElevationsM['booth_furn_3']).toBe(0); // Straddling Table -> pushed clear at y = 0
    const stradTable = spec.pascal.furniture[2]!;
    expect(stradTable.yMm - (stradTable.depthMm ?? 600) / 2).toBeGreaterThanOrEqual(deckRectMm!.y1);

    // Sculta floor-units elevations & anti-straddle push
    const scultaTasks = compileBoothScultaPlan(raw);
    const onDeckTask = scultaTasks.find((t) => t.kind === 'floor-unit' && t.label === 'On-Deck Counter');
    const offDeckTask = scultaTasks.find((t) => t.kind === 'floor-unit' && t.label === 'Off-Deck Counter');
    const stradTask = scultaTasks.find((t) => t.kind === 'floor-unit' && t.label === 'Straddling Counter');

    expect(onDeckTask?.kind === 'floor-unit' && onDeckTask.positionM[1]).toBeCloseTo(0.1, 4);
    expect(offDeckTask?.kind === 'floor-unit' && offDeckTask.positionM[1]).toBe(0);
    expect(stradTask?.kind === 'floor-unit' && stradTask.positionM[1]).toBe(0);
    if (stradTask?.kind === 'floor-unit') {
      // Straddling counter pushed clear of deck y1 = 2500 mm (center y >= 2500 + 325 = 2825 mm -> 2.825 m)
      expect(stradTask.positionM[2]).toBeGreaterThanOrEqual(2.825);
    }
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

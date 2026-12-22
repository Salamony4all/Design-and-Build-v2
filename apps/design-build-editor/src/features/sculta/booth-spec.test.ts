import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type http from 'node:http';
import { NextRequest } from 'next/server';
import { afterAll, describe, expect, it, vi } from 'vitest';
import * as providerRegistry from 'design-build-provider-registry';
import {
  compileBoothScultaPlan,
  compileBoothSpecToPascalExtraction,
  normalizeBoothSpecWithLayout,
  parseAndNormalizeBoothSpec,
  type BoothSpec,
} from './booth-spec';
import { compileScultaServerRequest } from './compile-sculta-server';
import { POST as generateBoothPost } from '../../app/api/models/booth/generate/route';

const WORKER_SERVER_PATH = path.resolve(process.cwd(), '../../tools/sculta-worker/server.mjs');
const WORKER_NODE_MODULES = path.resolve(process.cwd(), '../../tools/sculta-worker/node_modules/sculta-3d');
const HAS_LOCAL_SCULTA_WORKER = existsSync(WORKER_SERVER_PATH) && existsSync(WORKER_NODE_MODULES);

/**
 * Representative multi-module organic architectural pavilion spec (zero mocks in
 * runtime code — this test fixture mirrors the rich JSON our Vision-AI prompt
 * teaches Gemini/OpenAI to emit for biomorphic booths like MODON).
 */
function buildOrganicPavilionTestSpec(): BoothSpec {
  return parseAndNormalizeBoothSpec({
    version: 1,
    title: '6x5m Sculpted Organic Island Pavilion',
    footprintMm: { width: 6000, depth: 5000, height: 3200 },
    boothType: 'island-4-open',
    platform: { heightMm: 110, toeKickLed: true },
    pascal: {
      storageRoom: null,
      furniture: [
        { kind: 'lounge-chair', label: 'Lounge Chair A', xMm: 3600, yMm: 2200, rotationDeg: 180 },
        { kind: 'lounge-chair', label: 'Lounge Chair B', xMm: 4550, yMm: 2200, rotationDeg: 210 },
      ],
    },
    sculta: [
      {
        kind: 'floor-unit',
        label: 'Organic Monolithic Pavilion Shell',
        xMm: 3000,
        yMm: 2500,
        rotationDeg: 0,
        spec: {
          kind: 'floor-installation',
          title: 'Organic Monolithic Pavilion Shell',
          widthMm: 5600,
          depthMm: 4600,
          heightMm: 3200,
          modules: [
            {
              kind: 'sculpted-pavilion',
              widthMm: 5600,
              depthMm: 4600,
              heightMm: 3200,
              cornerRadiusMm: 540,
              roofThicknessMm: 280,
              pierWidthMm: 320,
              pierLayout: 'left-portal-and-back',
              oculusDiameterMm: 1320,
              oculusOffsetXFrac: 0.14,
              oculusOffsetFrontFrac: 0.16,
              oculusRingLed: true,
              organicLobe: true,
              plinthHeightMm: 110,
              plinthLed: true,
              fasciaLedBand: true,
              shellColorRgb: [0.9, 0.85, 0.77],
              plinthColorRgb: [0.89, 0.84, 0.76],
            },
          ],
        },
      },
      {
        kind: 'floor-unit',
        label: 'Illuminated Right Arch Portal',
        xMm: 5150,
        yMm: 3400,
        rotationDeg: 90,
        spec: {
          kind: 'floor-installation',
          title: 'Illuminated Right Arch Portal',
          widthMm: 1450,
          depthMm: 240,
          heightMm: 2700,
          modules: [
            {
              kind: 'arch-portal',
              widthMm: 1450,
              depthMm: 240,
              heightMm: 2700,
              frameThicknessMm: 140,
              ledPerimeter: true,
              colorRgb: [0.9, 0.85, 0.77],
            },
          ],
        },
      },
      {
        kind: 'floor-unit',
        label: 'Left Timber Slat Screen',
        xMm: 750,
        yMm: 2400,
        rotationDeg: 90,
        spec: {
          kind: 'floor-installation',
          title: 'Left Timber Slat Screen',
          widthMm: 1900,
          depthMm: 100,
          heightMm: 2650,
          modules: [
            {
              kind: 'slat-screen',
              widthMm: 1900,
              heightMm: 2650,
              slatCount: 9,
              slatWidthMm: 72,
              slatDepthMm: 72,
              slatShape: 'round',
              colorRgb: [0.34, 0.21, 0.13],
            },
          ],
        },
      },
      {
        kind: 'floor-unit',
        label: 'Stepped Backlit Feature Tree Plinth',
        xMm: 3780,
        yMm: 3240,
        rotationDeg: 0,
        spec: {
          kind: 'floor-installation',
          title: 'Stepped Backlit Feature Tree Plinth',
          widthMm: 1560,
          depthMm: 1560,
          heightMm: 2950,
          modules: [
            {
              kind: 'stepped-plinth',
              shape: 'circle',
              outerDiameterMm: 1560,
              tiers: 2,
              totalHeightMm: 380,
              tierColorRgb: [0.36, 0.22, 0.13],
              topColorRgb: [0.22, 0.21, 0.2],
              ledRings: true,
              featureTop: 'planter-tree',
              featureHeightMm: 2500,
            },
          ],
        },
      },
      {
        kind: 'floor-unit',
        label: 'Sculpted Reception Counter',
        xMm: 1850,
        yMm: 3500,
        rotationDeg: 0,
        spec: {
          kind: 'floor-installation',
          title: 'Sculpted Reception Counter',
          widthMm: 1600,
          depthMm: 720,
          heightMm: 1040,
          modules: [
            {
              kind: 'counter-unit',
              widthMm: 1600,
              depthMm: 720,
              heightMm: 1040,
              style: 'sculpted',
              ledToeKick: true,
              bodyColorRgb: [0.89, 0.85, 0.78],
              topColorRgb: [0.93, 0.9, 0.85],
            },
          ],
        },
      },
      {
        kind: 'wall-feature',
        label: 'Interior Radial Emblem & Niches Wall',
        hostWall: 'spine',
        side: 'front',
        spec: {
          kind: 'wall-elevation',
          title: 'Interior Feature Wall',
          backingColorRgb: [0.9, 0.85, 0.78],
          coveTopLed: true,
          elements: [
            {
              kind: 'focal-frame',
              label: 'Backlit Radial Emblem',
              u0: 0.22,
              u1: 0.56,
              v0: 0.26,
              v1: 0.76,
              shape: 'circle',
              surface: 'plaster',
              ledHalo: true,
              radialSpokes: 8,
            },
            {
              kind: 'recessed-shelf-niche',
              label: 'Display Niche',
              u0: 0.64,
              u1: 0.9,
              v0: 0.24,
              v1: 0.78,
              shelfCount: 3,
              ledPerimeter: true,
              ledPerShelf: true,
            },
          ],
        },
      },
    ],
  });
}

describe('booth-spec (Dynamic Broad Determinism -> Pascal + Sculta)', () => {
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
          { kind: 'coffee-table', xMm: 600, yMm: 500, rotationDeg: 450 },
        ],
      },
      sculta: [
        {
          kind: 'structure-addon',
          hostWall: 'right',
          side: 'front',
          structureKind: 'canopy',
          params: { W: 99999, D: 99999, H: 99999, SWEEPING_RIBS: 1, LED: 1 },
        },
      ],
    });

    expect(normalized.pascal.walls?.map((w) => w.id)).toEqual(['wall_back', 'wall_left']);
    const furn = normalized.pascal.furniture[0]!;
    expect(furn.yMm).toBeGreaterThan(1500);
    expect(furn.rotationDeg).toBe(90);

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

  it('omits unwanted opaque spine wall on self-supporting island booths and elevates interior modules onto sculpted-pavilion plinth', () => {
    const openIsland = normalizeBoothSpecWithLayout({
      version: 1,
      title: 'Pure Open Island Pavilion',
      footprintMm: { width: 6000, depth: 5000, height: 3200 },
      boothType: 'island-4-open',
      platform: { heightMm: 110, toeKickLed: true },
      pascal: {
        storageRoom: null,
        furniture: [{ kind: 'lounge-chair', xMm: 3500, yMm: 2200, rotationDeg: 0 }],
      },
      sculta: [
        {
          kind: 'floor-unit',
          label: 'Sculpted Pavilion',
          xMm: 3000,
          yMm: 2500,
          rotationDeg: 0,
          spec: {
            kind: 'floor-installation',
            title: 'Sculpted Pavilion',
            widthMm: 5600,
            depthMm: 4600,
            heightMm: 3200,
            modules: [
              {
                kind: 'sculpted-pavilion',
                widthMm: 5600,
                depthMm: 4600,
                heightMm: 3200,
                plinthHeightMm: 110,
                plinthLed: true,
                oculusDiameterMm: 1300,
                oculusOffsetXFrac: 0.14,
                oculusOffsetFrontFrac: 0.16,
              },
            ],
          },
        },
        {
          kind: 'floor-unit',
          label: 'Interior Sculpted Counter',
          xMm: 1900,
          yMm: 3300,
          rotationDeg: 0,
          spec: {
            kind: 'floor-installation',
            title: 'Counter',
            widthMm: 1600,
            depthMm: 700,
            heightMm: 1050,
            modules: [{ kind: 'counter-unit', widthMm: 1600, depthMm: 700, heightMm: 1050, style: 'sculpted' }],
          },
        },
      ],
    });

    // No wall-feature / structure-addon => zero opaque spine wall slicing across the open island!
    expect(openIsland.spec.pascal.walls).toHaveLength(0);
    // Pavilion plinth owns the raised deck; interior counter and chair elevate cleanly to 110 mm
    expect(openIsland.deckRectMm).toMatchObject({ heightMm: 110, ownerKind: 'floor-unit', ownerIndex: 0 });
    expect(openIsland.spec.pascal.furniture[0]?.elevationMm).toBe(110);
    const counter = openIsland.spec.sculta[1]!;
    expect(counter.kind === 'floor-unit' && counter.elevationMm).toBe(110);
  });

  it('POST /api/models/booth/generate never falls back to mock booths and rejects empty or unconfigured requests', async () => {
    const badReq = new NextRequest('http://localhost/api/models/booth/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const badRes = await generateBoothPost(badReq);
    expect(badRes.status).toBe(400);

    // Without an API key, MUST return 400 (zero mock fallback even if someone passes extra keys)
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

    const { extraction } = compileBoothSpecToPascalExtraction(res.spec);
    expect(extraction.slab?.elevationM).toBe(0);
    expect(extraction.slab?.thicknessM).toBe(0.2);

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
          offsetXmm: 0,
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
    if (backCanopy.kind === 'structure-addon') {
      const centerX = 3000 + backCanopy.offsetXmm;
      expect(centerX - backCanopy.params.W / 2).toBeGreaterThanOrEqual(1748);
      expect(centerX + backCanopy.params.W / 2).toBeLessThanOrEqual(5852);
    }

    const leftFeature = backLeft.spec.sculta[1]!;
    if (leftFeature.kind === 'wall-feature') {
      const el = leftFeature.spec.elements[0]!;
      if (el.kind === 'fluted-niche') {
        expect(el.u1).toBeLessThanOrEqual(2460 / 4000 + 0.005);
      }
    }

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
      expect(centerX + brShell.params.W / 2).toBeLessThanOrEqual(4252);
      expect(centerX - brShell.params.W / 2).toBeGreaterThanOrEqual(148);
    }
    const rightCanopy = backRight.spec.sculta[1]!;
    if (rightCanopy.kind === 'structure-addon') {
      const centerU = 2000 + rightCanopy.offsetXmm;
      expect(centerU - rightCanopy.params.W / 2).toBeGreaterThanOrEqual(1548);
      expect(centerU + rightCanopy.params.W / 2).toBeLessThanOrEqual(3852);
    }
  });

  it('applies Policy A deck-aware elevation and anti-straddle rule to both Sculta floor-units and Pascal furniture', () => {
    const raw = {
      version: 1 as const,
      title: 'Deck Elevation & Anti-Straddle Test',
      footprintMm: { width: 8000, depth: 5000, height: 3000 },
      boothType: 'corner-2-open' as const,
      platform: { heightMm: 100, toeKickLed: true },
      pascal: {
        storageRoom: null,
        furniture: [
          { kind: 'coffee-table' as const, label: 'On-Deck Table', xMm: 4000, yMm: 1300, rotationDeg: 0 },
          { kind: 'lounge-chair' as const, label: 'Off-Deck Chair', xMm: 4000, yMm: 4000, rotationDeg: 0 },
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

    expect(furnitureElevationsM['booth_furn_1']).toBeCloseTo(0.1, 4);
    expect(furnitureElevationsM['booth_furn_2']).toBe(0);
    expect(furnitureElevationsM['booth_furn_3']).toBe(0);
    const stradTable = spec.pascal.furniture[2]!;
    expect(stradTable.yMm - (stradTable.depthMm ?? 600) / 2).toBeGreaterThanOrEqual(deckRectMm!.y1);

    const scultaTasks = compileBoothScultaPlan(raw);
    const onDeckTask = scultaTasks.find((t) => t.kind === 'floor-unit' && t.label === 'On-Deck Counter');
    const offDeckTask = scultaTasks.find((t) => t.kind === 'floor-unit' && t.label === 'Off-Deck Counter');
    const stradTask = scultaTasks.find((t) => t.kind === 'floor-unit' && t.label === 'Straddling Counter');

    expect(onDeckTask?.kind === 'floor-unit' && onDeckTask.positionM[1]).toBeCloseTo(0.1, 4);
    expect(offDeckTask?.kind === 'floor-unit' && offDeckTask.positionM[1]).toBe(0);
    expect(stradTask?.kind === 'floor-unit' && stradTask.positionM[1]).toBe(0);
    if (stradTask?.kind === 'floor-unit') {
      expect(stradTask.positionM[2]).toBeGreaterThanOrEqual(2.825);
    }
  });
});

describe.skipIf(!HAS_LOCAL_SCULTA_WORKER)('LIVE Sculta v0.4.6 worker -> Dynamic Broad Determinism Modules', () => {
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
    'POST /api/models/booth/generate runs Free Sculta-Direct CAD with clay loft+subsurf, automatic compile-repair on bad syntax, and live Sculta v0.4.6 compile',
    async () => {
      await ensureWorker();

      const brokenScript = `units("mm")\nbad = box(100, 100, 100) | nonexistent_op(50)`;
      const clayScript = `# @assembly type=booth | division=06-Architectural-Joinery | title=Clay Sculpted Pavilion
units("mm")
W = 5400  # [2400..10000, step=100] mm: Width
D = 4200  # [2000..8000, step=100] mm: Depth
H = 3200  # [2400..6000, step=100] mm: Height

# @part plinth | role=plinth | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY
plinth = box(W, D, 120) | bevel("vertical", 300, segs=4) | align(z, min, 0) | mat("SOLID_SURFACE_IVORY", color=(0.89, 0.85, 0.78)) | group("booth/plinth")

# @part clay_wall | role=carcass | grain=N | edge=NONE | material=SOLID_SURFACE_IVORY
clay_wall = loft([
  (120, [(-2200, -1400), (-1650, -1400), (-1650, -500), (-2200, -500)]),
  (1550, [(-2150, -1350), (-1780, -1350), (-1780, -640), (-2150, -640)]),
  (2920, [(-2250, -1450), (-1600, -1450), (-1600, -450), (-2250, -450)])
]) | subsurf(levels=2) | mat("SOLID_SURFACE_IVORY", color=(0.91, 0.87, 0.80)) | group("booth/walls")

_outer = [(-2700,-2100),(2700,-2100),(2700,2100),(-2700,2100)]
_hole = [(650 + 580*cos(2*pi*i/24), -500 + 580*sin(2*pi*i/24)) for i in range(24)]
# @part roof_slab | role=carcass | grain=N | edge=ALL | material=SOLID_SURFACE_IVORY
roof_slab = extrude2d(_outer, 2920, 3200, holes=[_hole]) | mat("SOLID_SURFACE_IVORY", color=(0.91, 0.87, 0.80)) | group("booth/roof")

# @part brand_sign | role=hardware | grain=N | edge=NONE | material=LED_WARM_2700K
brand_sign = text3d("STUDIO", height=220, depth=40) | rot(90, 0, 0) | move(-1700, -2100, 2960) | mat("LED_WARM_2700K", color=(1, 0.94, 0.82), emissive=(1, 0.82, 0.50)) | group("booth/signage")
`;

      let geminiCalls = 0;
      const origFetch = globalThis.fetch;
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('generativelanguage.googleapis.com')) {
          geminiCalls++;
          const text = geminiCalls === 1 ? brokenScript : clayScript;
          return new Response(
            JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return origFetch(input, init);
      });

      vi.stubEnv('GEMINI_API_KEY', 'test-free-sculta-key');
      try {
        const req = new NextRequest('http://localhost/api/models/booth/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: 'Sculpted organic clay exhibition pavilion with oculus roof and 3D brand lettering',
            sceneAnchor: { mode: 'picked-point', availableFloorMm: [12000, 10000] },
            enableVisualCritique: false,
          }),
        });
        const res = await generateBoothPost(req);
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          ok: boolean;
          engine: string;
          title: string;
          repairsUsed: number;
          compiled: {
            engine: string;
            glbBase64: string;
            stepBase64?: string;
            svg?: string;
            previewPngBase64?: string;
            manifest: { parts: unknown[]; clashCount: number };
          };
        };
        expect(body.ok).toBe(true);
        expect(body.engine).toBe('free-sculta');
        expect(body.title).toBe('Clay Sculpted Pavilion');
        expect(body.repairsUsed).toBe(1);
        expect(geminiCalls).toBe(2);
        expect(body.compiled.engine).toBe('sculta-worker');
        expect(body.compiled.manifest.clashCount).toBe(0);
        expect(body.compiled.manifest.parts.length).toBeGreaterThanOrEqual(4);
        expect(body.compiled.glbBase64.length).toBeGreaterThan(200);
        expect(body.compiled.stepBase64).toBeTruthy();
        expect(body.compiled.svg).toContain('<svg');
        expect(body.compiled.previewPngBase64).toBeTruthy();
      } finally {
        fetchSpy.mockRestore();
      }
    },
    120_000,
  );

  it(
    'compiles ALL 9 universal shape-agnostic CAD primitives (hanging-ring, extruded-slab, partition-panel, post-and-beam, shelf-rack, counter-kiosk, linear-array, sculpted-monolith, light-feature) with 0 clashes',
    async () => {
      await ensureWorker();

      // Test an open-top multi-ring trade-show island (zero solid roof, 5.5m double-height hanging rings + shelving + curved counters + truss beams)
      const tradeShowSpec = parseAndNormalizeBoothSpec({
        version: 1,
        title: '9x7m Multi-Ring Open-Top Trade Show Island',
        observedArchitecture: {
          roofType: 'hanging-rings',
          hasSolidRoof: false,
          hasFloorPlinth: false,
          visibleLayers: [
            'top black hanging ring',
            'mid kraft tan hanging ring',
            'lower teal hanging ring',
            'curved header graphic bays',
            'open product shelving rack',
            'curved wood reception counters with black stripe',
            'flat cream carpet floor',
          ],
        },
        footprintMm: { width: 9000, depth: 7000, height: 5500 },
        boothType: 'island-4-open',
        platform: { heightMm: 0, toeKickLed: false },
        pascal: { storageRoom: null, furniture: [] },
        sculta: [
          {
            kind: 'cad-module',
            label: 'Flat Carpet Mat',
            xMm: 4500,
            yMm: 3500,
            zBottomMm: 0,
            rotationDeg: 0,
            primitive: {
              kind: 'extruded-slab',
              shape: 'rect',
              widthMm: 8800,
              depthMm: 6800,
              thicknessMm: 20,
              colorRgb: [0.87, 0.81, 0.72],
            },
          },
          {
            kind: 'cad-module',
            label: 'Top Hanging Black Ring',
            xMm: 4800,
            yMm: 3200,
            zBottomMm: 4300,
            rotationDeg: 0,
            primitive: {
              kind: 'hanging-ring',
              outerRadiusMm: 2200,
              thicknessMm: 80,
              heightMm: 1000,
              arcDeg: 360,
              colorRgb: [0.12, 0.13, 0.15],
              innerColorRgb: [0.94, 0.94, 0.94],
              ledBottom: true,
            },
          },
          {
            kind: 'cad-module',
            label: 'Mid Kraft Hanging Ring',
            xMm: 3600,
            yMm: 3800,
            zBottomMm: 3450,
            rotationDeg: 0,
            primitive: {
              kind: 'hanging-ring',
              outerRadiusMm: 1650,
              thicknessMm: 70,
              heightMm: 750,
              arcDeg: 360,
              colorRgb: [0.76, 0.63, 0.48],
            },
          },
          {
            kind: 'cad-module',
            label: 'Curved Header Truss Bay',
            xMm: 1800,
            yMm: 3200,
            zBottomMm: 0,
            rotationDeg: 0,
            primitive: {
              kind: 'post-and-beam',
              posts: [
                { xMm: -1300, yMm: 0, shape: 'rect', widthMm: 70, depthMm: 70, heightMm: 2700 },
                { xMm: 1300, yMm: 0, shape: 'rect', widthMm: 70, depthMm: 70, heightMm: 2700 },
              ],
              beams: [
                { fromMm: [-1300, 0], toMm: [1300, 0], zBottomMm: 2700, widthMm: 90, heightMm: 340, curvedBulgeMm: 420 },
              ],
              postColorRgb: [0.12, 0.13, 0.15],
              beamColorRgb: [0.12, 0.13, 0.15],
            },
          },
          {
            kind: 'cad-module',
            label: 'Central Cylindrical Core',
            xMm: 4800,
            yMm: 3000,
            zBottomMm: 0,
            rotationDeg: 0,
            primitive: {
              kind: 'partition-panel',
              form: 'cylinder-core',
              widthMm: 2200,
              radiusMm: 1100,
              thicknessMm: 110,
              heightMm: 3000,
              colorRgb: [0.64, 0.48, 0.32],
              headerFascia: { heightMm: 420, colorRgb: [0.28, 0.58, 0.68] },
            },
          },
          {
            kind: 'cad-module',
            label: 'Open Merchandising Shelf Rack',
            xMm: 6900,
            yMm: 4200,
            zBottomMm: 0,
            rotationDeg: -35,
            primitive: {
              kind: 'shelf-rack',
              widthMm: 2400,
              depthMm: 520,
              heightMm: 2700,
              shelfCount: 4,
              hasBackPanel: false,
              headerHeightMm: 340,
              frameColorRgb: [0.12, 0.13, 0.15],
              shelfColorRgb: [0.2, 0.21, 0.22],
              headerColorRgb: [0.12, 0.13, 0.15],
              ledUnderShelves: true,
            },
          },
          {
            kind: 'cad-module',
            label: 'Curved Wood Reception Counter',
            xMm: 2200,
            yMm: 4700,
            zBottomMm: 0,
            rotationDeg: 15,
            primitive: {
              kind: 'counter-kiosk',
              style: 'curved-arc',
              widthMm: 1850,
              depthMm: 680,
              heightMm: 1020,
              bodyColorRgb: [0.64, 0.46, 0.28],
              topColorRgb: [0.14, 0.15, 0.17],
              accentBandColorRgb: [0.11, 0.12, 0.14],
            },
          },
          {
            kind: 'cad-module',
            label: 'Side Timber Louver Screen',
            xMm: 1100,
            yMm: 1700,
            zBottomMm: 0,
            rotationDeg: 90,
            primitive: {
              kind: 'linear-array',
              mode: 'vertical-screen',
              spanMm: 1800,
              depthMm: 72,
              heightMm: 2600,
              count: 8,
              memberWidthMm: 64,
              memberDepthMm: 64,
              memberShape: 'round',
              includeRails: true,
              colorRgb: [0.34, 0.22, 0.13],
            },
          },
          {
            kind: 'cad-module',
            label: 'Stepped Feature Plinth',
            xMm: 4500,
            yMm: 5400,
            zBottomMm: 0,
            rotationDeg: 0,
            primitive: {
              kind: 'sculpted-monolith',
              mode: 'stepped-tiers',
              outerDiameterMm: 1300,
              heightMm: 420,
              tiers: 2,
              ledRings: true,
              colorRgb: [0.38, 0.24, 0.14],
              topColorRgb: [0.22, 0.22, 0.22],
            },
          },
          {
            kind: 'cad-module',
            label: 'Backlit Brand Lightbox',
            xMm: 7400,
            yMm: 2000,
            zBottomMm: 1400,
            rotationDeg: -90,
            primitive: {
              kind: 'light-feature',
              form: 'lightbox-panel',
              widthMm: 1400,
              heightMm: 800,
              depthMm: 60,
              colorRgb: [0.98, 0.98, 1.0],
              frameColorRgb: [0.14, 0.15, 0.17],
            },
          },
        ],
      });

      // Open-top island has zero Pascal walls, preserves full 5500 mm height, and keeps hanging rings elevated!
      expect(tradeShowSpec.pascal.walls).toHaveLength(0);
      expect(tradeShowSpec.footprintMm.height).toBe(5500);

      const plan = compileBoothScultaPlan(tradeShowSpec);
      expect(plan).toHaveLength(10);
      // Verify hanging rings preserved exact zBottomMm = 4.3 m & 3.45 m
      expect(plan[1]?.kind === 'cad-module' && plan[1].positionM[1]).toBeCloseTo(4.3, 3);
      expect(plan[2]?.kind === 'cad-module' && plan[2].positionM[1]).toBeCloseTo(3.45, 3);

      for (const [idx, task] of plan.entries()) {
        const compiled = await compileScultaServerRequest({
          assemblyId: `univ_prim_${idx}`,
          name: task.label,
          script: task.script,
          includeStep: true,
          includeSvg: true,
        });
        expect(compiled.ok, `${task.label} failed: ${compiled.workerError ?? ''}`).toBe(true);
        expect(compiled.engine).toBe('sculta-worker');
        expect(
          compiled.manifest.clashCount,
          `${task.label} lint: ${JSON.stringify(compiled.lintFindings)}`,
        ).toBe(0);
        expect(compiled.manifest.parts.length).toBeGreaterThan(0);
        expect(compiled.glbBase64.length).toBeGreaterThan(200);
        expect(compiled.stepBase64).toBeTruthy();
        expect(compiled.svg).toContain('<svg');
      }
    },
    180_000,
  );

  it(
    'compiles full multi-module organic pavilion (sculpted-pavilion + arch-portal + slat-screen + stepped-plinth + sculpted counter + radial emblem wall) with 0 clashes',
    async () => {
      await ensureWorker();

      const pavilionSpec = buildOrganicPavilionTestSpec();
      const plan = compileBoothScultaPlan(pavilionSpec);
      expect(plan).toHaveLength(6);

      for (const [idx, task] of plan.entries()) {
        const compiled = await compileScultaServerRequest({
          assemblyId: `dynamic_pav_${idx}`,
          name: task.label,
          script: task.script,
          includeStep: true,
          includeSvg: true,
        });
        expect(compiled.ok, `${task.label} failed: ${compiled.workerError ?? ''}`).toBe(true);
        expect(compiled.engine).toBe('sculta-worker');
        expect(
          compiled.manifest.clashCount,
          `${task.label} lint: ${JSON.stringify(compiled.lintFindings)}`,
        ).toBe(0);
        expect(compiled.manifest.parts.length).toBeGreaterThan(0);
        expect(compiled.glbBase64.length).toBeGreaterThan(200);
        expect(compiled.stepBase64).toBeTruthy();
        const stepText = Buffer.from(compiled.stepBase64!, 'base64').toString('utf8');
        expect(stepText).toContain('ISO-10303-21;');
        expect(compiled.svg).toContain('<svg');
      }
    },
    180_000,
  );
});

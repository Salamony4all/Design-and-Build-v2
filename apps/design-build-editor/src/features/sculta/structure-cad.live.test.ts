import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type http from 'node:http';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  buildProjectCuttingList,
  parseGlbMeshesMm,
  resolveStructureMetrics,
} from 'design-build-export-services';
import { compileScultaServerRequest } from './compile-sculta-server';
import { structureCad } from './structure-cad';

const WORKER_SERVER_PATH = path.resolve(process.cwd(), '../../tools/sculta-worker/server.mjs');
const WORKER_NODE_MODULES = path.resolve(process.cwd(), '../../tools/sculta-worker/node_modules/sculta-3d');
const HAS_LOCAL_SCULTA_WORKER = existsSync(WORKER_SERVER_PATH) && existsSync(WORKER_NODE_MODULES);

describe.skipIf(!HAS_LOCAL_SCULTA_WORKER)('LIVE Sculta v0.4.6 worker -> Structure Add-ons (Canopy & Shell)', () => {
  let server: http.Server | null = null;
  let workerUrl = '';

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
    const addr = server.address();
    expect(addr && typeof addr !== 'string').toBe(true);
    workerUrl = `http://127.0.0.1:${(addr as { port: number }).port}`;
    vi.stubEnv('SCULTA_WORKER_URL', workerUrl);
  }

  it('compiles a Parametric Ribbed Canopy with per-rib bow offsets & LED to watertight GLB, STEP AP214, and 3-view SVG with 0 clashes', async () => {
    await ensureWorker();

    const design = {
      kind: 'canopy' as const,
      params: {
        W: 4200,
        D: 1800,
        H: 2800,
        T: 48,
        WAVE: 280,
        PEAK: 55,
        RADIUS: 420,
        RIBS: 10,
        SUPPORT: 2,
        LED: 1,
        rib4: 40,
        rib7: -30,
      },
    };
    const cad = structureCad(design);

    // Interactive preview omits SVG by default to keep payloads small
    const preview = await compileScultaServerRequest(
      {
        assemblyId: 'live_canopy_preview',
        name: 'Slatted canopy',
        category: 'wall-addon',
        script: cad.script,
        includeStep: false,
        includePng: false,
        includeSvg: false,
      },
      { requireSculta: true },
    );
    expect(preview.engine).toBe('sculta-worker');
    expect(preview.svg).toBeUndefined();

    // Full save compilation requests STEP + PNG + native 3-view SVG blueprint
    const compiled = await compileScultaServerRequest(
      {
        assemblyId: 'live_canopy_full',
        name: 'Slatted canopy',
        category: 'wall-addon',
        script: cad.script,
        includeStep: true,
        includePng: true,
        includeSvg: true,
      },
      { requireSculta: true },
    );

    expect(compiled.engine).toBe('sculta-worker');
    expect(compiled.manifest.clashCount).toBe(0);
    expect(compiled.booleanApproximate).toBe(false);
    // Honest verification gate: Sculta Layer-A warns on thin 7 mm LED strips & 4.2 m slender rails,
    // so manifest.verified MUST stay false while warnings are surfaced instead of suppressed.
    expect(compiled.manifest.warnings.length).toBeGreaterThan(0);
    expect(compiled.manifest.verified).toBe(false);
    expect(compiled.manifest.parts.every((p) => p.watertight)).toBe(true);
    // All contacts are clean flush seats (zero Intersecting clashes) and all lint findings
    // are forwarded without dropping (only slender LED THIN_WALL / long rail EXTREME_ASPECT heuristics).
    expect(compiled.manifest.contacts.some((c) => c.kind === 'Intersecting')).toBe(false);
    expect(compiled.manifest.contacts.some((c) => c.kind === 'FlushContact')).toBe(true);
    const unexpectedCanopyLint = (compiled.lintFindings ?? []).filter(
      (f) => !(f.code === 'THIN_WALL' && /^led/i.test(f.part)) && !(f.code === 'EXTREME_ASPECT' && /^rail/i.test(f.part)),
    );
    expect(unexpectedCanopyLint).toEqual([]);

    // Exact millimeter overall envelope
    expect(compiled.manifest.overallMm[0]).toBeCloseTo(4200, -1);
    expect(compiled.manifest.overallMm[1]).toBeCloseTo(1800, -1);
    expect(compiled.manifest.overallMm[2]).toBeCloseTo(2800, -1);

    // Valid GLB binary
    const glbBuf = Buffer.from(compiled.glbBase64, 'base64');
    expect(glbBuf.readUInt32LE(0)).toBe(0x46546c67);
    const meshes = parseGlbMeshesMm(new Uint8Array(glbBuf.buffer, glbBuf.byteOffset, glbBuf.byteLength));
    expect(meshes.length).toBeGreaterThanOrEqual(16); // 2 rails + 4 posts + 10 ribs + 10 LEDs

    // Valid ISO-10303-21 STEP AP214 solid
    expect(compiled.stepBase64).toBeTruthy();
    const stepText = Buffer.from(compiled.stepBase64!, 'base64').toString('utf8');
    expect(stepText).toContain('ISO-10303-21;');
    expect(stepText).toContain('END-ISO-10303-21;');

    // Valid native 3-view SVG blueprint
    expect(compiled.svg).toBeTruthy();
    expect(compiled.svg).toContain('<svg');
    expect(compiled.svg).toContain('</svg>');

    // Cutting list role accuracy: timber rails/posts/ribs are linear/battens (never hardware or sheet carcass)
    const railParts = compiled.manifest.parts.filter((p) => p.name === 'rail');
    const postParts = compiled.manifest.parts.filter((p) => p.name.includes('post'));
    const ribParts = compiled.manifest.parts.filter((p) => p.name === 'rib');
    const ledParts = compiled.manifest.parts.filter((p) => p.name === 'led');
    expect(railParts.length).toBeGreaterThan(0);
    expect(postParts.length).toBeGreaterThan(0);
    expect(ribParts.length).toBeGreaterThan(0);
    expect(ledParts.length).toBeGreaterThan(0);
    expect(railParts.every((p) => p.role === 'linear')).toBe(true);
    expect(postParts.every((p) => p.role === 'linear')).toBe(true);
    expect(ribParts.every((p) => p.role === 'battens')).toBe(true);
    expect(ledParts.every((p) => p.role === 'hardware')).toBe(true);
    // All curved canopy LED strips have consistent ribbon cross-section (12x7 mm) and modeled arc lengths
    for (const lp of ledParts) {
      expect(lp.cutMm[1]).toBe(12);
      expect(lp.cutMm[2]).toBe(7);
      expect(lp.linearLengthMm).toBeGreaterThan(500);
      expect(lp.cncOps.some((op) => op.kind === 'miter')).toBe(false);
    }
    // Curved timber ribs never generate false MITER CNC ops
    expect(ribParts.every((p) => p.cncOps.every((op) => op.kind !== 'miter'))).toBe(true);

    const cutReport = buildProjectCuttingList([compiled.manifest]);
    expect(cutReport.linearNesting.length).toBeGreaterThan(0);
    expect(cutReport.sheetNesting).toHaveLength(0);
    // Freestanding / 4-post canopy must NOT receive wall-hung French cleats (HW-ZCLIP-ALU)
    expect(cutReport.hardwareSchedule.some((h) => h.code === 'HW-ZCLIP-ALU')).toBe(false);
    // Curved LED schedule lm matches BOQ centerline arc length within 0.02 m
    const ledHw = cutReport.hardwareSchedule.filter((r) => r.code === 'LED_WARM_2700K');
    expect(ledHw.length).toBeGreaterThan(0);
    const totalExcelLedLm = ledHw.reduce((s, r) => s + r.qty, 0);
    const canopyMetrics = resolveStructureMetrics({
      hostId: 'wall_test',
      design,
      mount: { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
    });
    expect(canopyMetrics.kind).toBe('canopy');
    if (canopyMetrics.kind === 'canopy') {
      expect(Math.abs(totalExcelLedLm - canopyMetrics.ledLinearM)).toBeLessThanOrEqual(0.02);
    }
  });

  it('compiles a Biomorphic Monolithic Shell with oculus skylight & cove LED to watertight GLB, STEP AP214, and 3-view SVG with 0 clashes', async () => {
    await ensureWorker();

    const design = {
      kind: 'shell' as const,
      params: {
        W: 3600,
        D: 1600,
        H: 2700,
        T: 240,
        WAVE: 220,
        PEAK: 55,
        RADIUS: 400,
        OCULUS: 360,
        LED: 1,
      },
    };

    let compiled: Awaited<ReturnType<typeof compileScultaServerRequest>> | undefined;
    for (const segs of [12, 11, 9, 13]) {
      const cad = structureCad(design, segs);
      try {
        compiled = await compileScultaServerRequest(
          {
            assemblyId: 'live_shell_full',
            name: 'Sculpted shell',
            category: 'joinery',
            script: cad.script,
            includeStep: true,
            includePng: true,
            includeSvg: true,
          },
          { requireSculta: true },
        );
        break;
      } catch {
        // Mirror client tessellation retry sequence if a shell tolerance edge hits
      }
    }

    expect(compiled).toBeDefined();
    expect(compiled!.engine).toBe('sculta-worker');
    expect(compiled!.manifest.clashCount).toBe(0);
    expect(compiled!.booleanApproximate).toBe(false);
    // Soffit-seated cove_led eliminates GRAZING_GAP / NearGap cleanly!
    expect(compiled!.manifest.contacts.some((c) => c.kind === 'Intersecting')).toBe(false);
    expect(compiled!.manifest.contacts.some((c) => c.kind === 'NearGap')).toBe(false);
    expect((compiled!.lintFindings ?? []).some((f) => f.code === 'GRAZING_GAP')).toBe(false);
    expect(compiled!.manifest.parts.every((p) => p.watertight)).toBe(true);
    // Honest verification gate: cove_led THIN_WALL warning keeps verified=false while warnings are surfaced
    expect(compiled!.manifest.warnings.length).toBeGreaterThan(0);
    expect(compiled!.manifest.verified).toBe(false);
    // continuous_shell itself has zero lint findings (only thin cove_led strip triggers THIN_WALL)
    const unexpectedShellLint = (compiled!.lintFindings ?? []).filter(
      (f) => !(f.code === 'THIN_WALL' && /led/i.test(f.part)),
    );
    expect(unexpectedShellLint).toEqual([]);

    // Without the thin LED strip, Sculta Layer-A lint reports strictly lintClean === true AND verified === true!
    const bareShell = await compileScultaServerRequest(
      {
        assemblyId: 'live_shell_no_led',
        name: 'Sculpted shell',
        category: 'joinery',
        script: structureCad({ kind: 'shell', params: { ...design.params, LED: 0 } }).script,
        includeStep: false,
        includePng: false,
        includeSvg: false,
      },
      { requireSculta: true },
    );
    expect(bareShell.lintClean).toBe(true);
    expect(bareShell.lintFindings).toEqual([]);
    expect(bareShell.booleanApproximate).toBe(false);
    expect(bareShell.manifest.verified).toBe(true);

    // Optional luminous oculus ring LED (RING_LED: 1) compiles watertight with 0 clashes and BOQ LED parity
    const ringDesign = { kind: 'shell' as const, params: { ...design.params, RING_LED: 1 } };
    const ringShell = await compileScultaServerRequest(
      {
        assemblyId: 'live_shell_ring_led',
        name: 'Sculpted shell with oculus ring',
        category: 'joinery',
        script: structureCad(ringDesign).script,
        includeStep: false,
        includePng: false,
        includeSvg: false,
      },
      { requireSculta: true },
    );
    expect(ringShell.manifest.clashCount).toBe(0);
    expect(ringShell.booleanApproximate).toBe(false);
    expect(ringShell.manifest.parts.every((p) => p.watertight)).toBe(true);
    expect(ringShell.manifest.contacts.some((c) => c.kind === 'NearGap')).toBe(false);
    expect((ringShell.lintFindings ?? []).some((f) => f.code === 'GRAZING_GAP')).toBe(false);
    const ringPart = ringShell.manifest.parts.find((p) => p.name === 'oculus_ring_led');
    expect(ringPart).toBeDefined();
    expect(ringPart!.linearLengthMm).toBeGreaterThan(1100);
    const ringCutReport = buildProjectCuttingList([ringShell.manifest]);
    const ringExcelLedLm = ringCutReport.hardwareSchedule
      .filter((r) => r.code === 'LED_WARM_2700K')
      .reduce((s, r) => s + r.qty, 0);
    const ringMetrics = resolveStructureMetrics({
      hostId: 'item_test',
      design: ringDesign,
      mount: { face: 'surround', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
    });
    expect(ringMetrics.kind).toBe('shell');
    if (ringMetrics.kind === 'shell') {
      expect(ringMetrics.ringLed).toBe(true);
      expect(ringMetrics.oculusRingLedLinearM).toBeGreaterThan(1.1);
      expect(Math.abs(ringExcelLedLm - ringMetrics.totalLedLinearM)).toBeLessThanOrEqual(0.02);
    }

    expect(compiled!.manifest.overallMm[0]).toBeCloseTo(3600, -1);
    expect(compiled!.manifest.overallMm[1]).toBeCloseTo(1600, -1);
    expect(compiled!.manifest.overallMm[2]).toBeCloseTo(2700, -1);

    // Valid GLB binary
    const glbBuf = Buffer.from(compiled!.glbBase64, 'base64');
    expect(glbBuf.readUInt32LE(0)).toBe(0x46546c67);
    const meshes = parseGlbMeshesMm(new Uint8Array(glbBuf.buffer, glbBuf.byteOffset, glbBuf.byteLength));
    expect(meshes.length).toBeGreaterThanOrEqual(2); // continuous_shell + cove_led

    // Valid ISO-10303-21 STEP AP214 solid
    expect(compiled!.stepBase64).toBeTruthy();
    const stepText = Buffer.from(compiled!.stepBase64!, 'base64').toString('utf8');
    expect(stepText).toContain('ISO-10303-21;');
    expect(stepText).toContain('END-ISO-10303-21;');

    // Valid native 3-view SVG blueprint
    expect(compiled!.svg).toBeTruthy();
    expect(compiled!.svg).toContain('<svg');
    expect(compiled!.svg).toContain('</svg>');

    // Shell classifies as surface decor takeoff (not 2440x1220 carcass sheet nesting)
    const shellPart = compiled!.manifest.parts.find((p) => p.name === 'continuous_shell');
    const ledPart = compiled!.manifest.parts.find((p) => p.name === 'cove_led');
    expect(shellPart?.role).toBe('decor');
    expect(shellPart?.materialCode).toBe('SOLID_SURFACE_IVORY');
    expect(ledPart?.role).toBe('hardware');

    const cutReport = buildProjectCuttingList([compiled!.manifest]);
    expect(cutReport.surfaceTakeoffs.some((s) => s.materialCode === 'SOLID_SURFACE_IVORY' && s.netAreaM2 > 0)).toBe(true);
    expect(cutReport.sheetNesting).toHaveLength(0);
  });

  it('compiles continuous sweeping-rib canopy and shell with +100 mm raised platform & toe-kick LED to watertight STEP/GLB with 0 clashes, 0 NearGap, and exact BOQ LED parity', async () => {
    await ensureWorker();

    // 1. Sweeping-rib Canopy + 100 mm platform + toe-kick LED
    const sweepDesign = {
      kind: 'canopy' as const,
      supportStyle: 'sweeping_ribs' as const,
      platformHeightMm: 100,
      platformLed: true,
      params: { W: 4200, D: 1800, H: 3000, T: 48, WAVE: 260, PEAK: 55, RADIUS: 420, RIBS: 8, LED: 1 },
    };
    const sweepCad = structureCad(sweepDesign);
    const sweepCompiled = await compileScultaServerRequest(
      {
        assemblyId: 'live_sweeping_platform',
        name: 'Sweeping Rib Canopy Booth',
        category: 'joinery',
        script: sweepCad.script,
        includeStep: true,
        includePng: false,
        includeSvg: false,
      },
      { requireSculta: true },
    );
    expect(sweepCompiled.engine).toBe('sculta-worker');
    expect(sweepCompiled.manifest.clashCount).toBe(0);
    expect(sweepCompiled.booleanApproximate).toBe(false);
    expect(sweepCompiled.manifest.parts.every((p) => p.watertight)).toBe(true);
    expect(sweepCompiled.manifest.contacts.some((c) => c.kind === 'Intersecting' || c.kind === 'NearGap')).toBe(false);
    expect((sweepCompiled.lintFindings ?? []).some((f) => f.code === 'GRAZING_GAP')).toBe(false);
    expect(sweepCompiled.stepBase64).toBeTruthy();
    expect(Buffer.from(sweepCompiled.stepBase64!, 'base64').toString('utf8')).toContain('ISO-10303-21;');
    expect(Buffer.from(sweepCompiled.glbBase64, 'base64').readUInt32LE(0)).toBe(0x46546c67);

    // Platform LED part reports exact 14x12 cross-section and centerline length matching BOQ totalLedLinearM
    const platLedPart = sweepCompiled.manifest.parts.find((p) => p.name === 'platform_led');
    expect(platLedPart).toBeDefined();
    expect(platLedPart!.cutMm[1]).toBe(14);
    expect(platLedPart!.cutMm[2]).toBe(12);
    expect(platLedPart!.linearLengthMm).toBeGreaterThan(7500);

    const sweepCut = buildProjectCuttingList([sweepCompiled.manifest]);
    expect(sweepCut.sheetNesting).toHaveLength(0);
    expect(sweepCut.hardwareSchedule.some((h) => h.code === 'HW-ZCLIP-ALU')).toBe(false);
    const sweepExcelLedLm = sweepCut.hardwareSchedule
      .filter((h) => h.code === 'LED_WARM_2700K')
      .reduce((s, h) => s + h.qty, 0);
    const sweepMetrics = resolveStructureMetrics({
      hostId: 'wall_test',
      design: sweepDesign,
      mount: { face: 'front', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
    });
    expect(sweepMetrics.kind).toBe('canopy');
    if (sweepMetrics.kind === 'canopy') {
      expect(sweepMetrics.supportStyle).toBe('sweeping_ribs');
      expect(sweepMetrics.platformHeightMm).toBe(100);
      expect(sweepMetrics.platformLed).toBe(true);
      expect(Math.abs(sweepExcelLedLm - sweepMetrics.totalLedLinearM)).toBeLessThanOrEqual(0.02);
    }

    // 2. Monolithic Shell + 100 mm platform + toe-kick LED + oculus + ring LED
    const shellPlatDesign = {
      kind: 'shell' as const,
      platformHeightMm: 100,
      platformLed: true,
      params: { W: 3600, D: 1600, H: 2800, T: 240, WAVE: 220, PEAK: 55, RADIUS: 400, OCULUS: 360, LED: 1, RING_LED: 1 },
    };
    const shellPlatCad = structureCad(shellPlatDesign);
    const shellPlatCompiled = await compileScultaServerRequest(
      {
        assemblyId: 'live_shell_platform',
        name: 'Monolithic Shell Booth',
        category: 'joinery',
        script: shellPlatCad.script,
        includeStep: true,
        includePng: false,
        includeSvg: false,
      },
      { requireSculta: true },
    );
    expect(shellPlatCompiled.manifest.clashCount).toBe(0);
    expect(shellPlatCompiled.booleanApproximate).toBe(false);
    expect(shellPlatCompiled.manifest.parts.every((p) => p.watertight)).toBe(true);
    expect(shellPlatCompiled.manifest.contacts.some((c) => c.kind === 'Intersecting' || c.kind === 'NearGap')).toBe(false);
    expect((shellPlatCompiled.lintFindings ?? []).some((f) => f.code === 'GRAZING_GAP')).toBe(false);
    expect(shellPlatCompiled.stepBase64).toBeTruthy();

    const shellPlatCut = buildProjectCuttingList([shellPlatCompiled.manifest]);
    expect(shellPlatCut.sheetNesting).toHaveLength(0);
    const shellExcelLedLm = shellPlatCut.hardwareSchedule
      .filter((h) => h.code === 'LED_WARM_2700K')
      .reduce((s, h) => s + h.qty, 0);
    const shellPlatMetrics = resolveStructureMetrics({
      hostId: 'item_test',
      design: shellPlatDesign,
      mount: { face: 'surround', offsetXmm: 0, offsetYmm: 0, offsetZmm: 0 },
    });
    expect(shellPlatMetrics.kind).toBe('shell');
    if (shellPlatMetrics.kind === 'shell') {
      expect(shellPlatMetrics.platformHeightMm).toBe(100);
      expect(shellPlatMetrics.platformLedLinearM).toBeGreaterThan(6.5);
      expect(Math.abs(shellExcelLedLm - shellPlatMetrics.totalLedLinearM)).toBeLessThanOrEqual(0.02);
    }
  });
});

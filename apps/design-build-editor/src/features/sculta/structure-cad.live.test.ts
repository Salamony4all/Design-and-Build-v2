import path from 'node:path';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type http from 'node:http';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  buildProjectCuttingList,
  parseGlbMeshesMm,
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
    expect(compiled.manifest.verified).toBe(true);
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

    const cutReport = buildProjectCuttingList([compiled.manifest]);
    expect(cutReport.linearNesting.length).toBeGreaterThan(0);
    expect(cutReport.sheetNesting).toHaveLength(0);
    const ledHw = cutReport.hardwareSchedule.filter((r) => r.code === 'LED_WARM_2700K');
    expect(ledHw.length).toBeGreaterThan(0);
    expect(ledHw.every((r) => r.unit === 'lm' && r.qty > 0)).toBe(true);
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
    expect(compiled!.manifest.verified).toBe(true);
    expect(compiled!.manifest.parts.every((p) => p.watertight)).toBe(true);
    expect(compiled!.manifest.contacts.some((c) => c.kind === 'Intersecting')).toBe(false);
    // continuous_shell itself has zero lint findings (only thin cove_led strip may trigger THIN_WALL)
    const unexpectedShellLint = (compiled!.lintFindings ?? []).filter(
      (f) => !(f.code === 'THIN_WALL' && /led/i.test(f.part)),
    );
    expect(unexpectedShellLint).toEqual([]);

    // Without the thin LED strip, Sculta Layer-A lint reports strictly lintClean === true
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
});

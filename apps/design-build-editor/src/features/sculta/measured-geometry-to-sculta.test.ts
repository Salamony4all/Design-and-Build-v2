import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractFabricationManifestFromSculta } from 'design-build-export-services';
import {
  MeasuredBoothGeometrySchema,
  compileMeasuredGeometryToSculta,
  solveMeasuredGeometryConnectivity,
} from './measured-geometry-to-sculta';

const worker = resolve(process.cwd(), '../../tools/sculta-worker');

describe('MuPDF-inspired deterministic 3D measured geometry compiler', () => {
  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles sweeping wave-sheet canopy + curved ribs + glowing counter clash-free on live sculta-worker',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
      const grid3d = Array.from({ length: 5 }, (_, j) =>
        Array.from({ length: 7 }, (_, i) => [
          -2400 + i * 800,
          -1600 + j * 800,
          3100 + Math.round(280 * Math.sin(i * 0.9) + 140 * Math.cos(j * 1.1)),
        ] as [number, number, number]),
      );
      const geom = MeasuredBoothGeometrySchema.parse({
        ok: true,
        overallMm: { W: 6400, D: 4800, H: 4000 },
        floor: {
          polygonMm: [[-3000, -2200], [3000, -2200], [3000, 2200], [-3000, 2200]],
          thicknessMm: 44,
          raisedPlinth: false,
          perimeterLed: false,
          colorRgb: [0.88, 0.86, 0.82],
        },
        overhead: {
          kind: 'wave-sheet',
          grid3d,
          thicknessMm: 86,
          colorRgb: [0.92, 0.9, 0.86],
          ribs: [
            {
              xMm: -1200,
              thicknessMm: 58,
              colorRgb: [0.76, 0.62, 0.46],
              profileYZ: [
                [-1400, 2600], [0, 2670], [1400, 2610], [1400, 0], [1220, 0],
                [1220, 2430], [0, 2490], [-1400, 2420],
              ],
            },
            {
              xMm: 1200,
              thicknessMm: 58,
              colorRgb: [0.76, 0.62, 0.46],
              profileYZ: [
                [-1400, 2600], [0, 2670], [1400, 2610], [1400, 0], [1220, 0],
                [1220, 2430], [0, 2490], [-1400, 2420],
              ],
            },
          ],
        },
        structures: [
          {
            kind: 'extruded-plan',
            role: 'counter',
            polygonMm: [[-1200, -1400], [1200, -1400], [1400, -800], [-1400, -800]],
            zBottomMm: 44,
            zTopMm: 1020,
            colorRgb: [0.9, 0.91, 0.92],
            topColorRgb: [0.96, 0.96, 0.96],
            baseLed: true,
          },
        ],
        ledTubes: [
          {
            points3d: [[-2400, -1690, 3120], [0, -1690, 3360], [2400, -1690, 3060]],
            radiusMm: 26,
            colorRgb: [1, 0.96, 0.88],
            suspended: true,
          },
        ],
      });

      const solved = solveMeasuredGeometryConnectivity(geom);
      const cad = compileMeasuredGeometryToSculta(solved);
      const compiled = await compileScultaAssembly({ code: cad.script, includeGlb: true, includePng: false, includeLint: true });
      expect(compiled.ok, `${compiled.error}\n${cad.script}`).toBe(true);
      const manifest = extractFabricationManifestFromSculta({
        assemblyId: 'wave_test',
        name: 'Measured Wave',
        sourceEngine: 'sculta-worker',
        category: 'booth',
        sourceScript: cad.script,
        parts: compiled.parts ?? [],
        contacts: compiled.contacts ?? [],
        lintClean: compiled.lintClean,
        lintFindings: compiled.lintFindings,
      });
      expect(manifest.clashCount, JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))).toBe(0);
    },
    30_000,
  );

  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles flat-roof with measured oculus cutout + elevation arch portal + planter cylinder clash-free',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
      const geom = MeasuredBoothGeometrySchema.parse({
        ok: true,
        overallMm: { W: 6600, D: 5200, H: 4000 },
        floor: {
          polygonMm: [[-3200, -2400], [3200, -2400], [3200, 2400], [-3200, 2400]],
          thicknessMm: 140,
          raisedPlinth: true,
          perimeterLed: true,
          colorRgb: [0.87, 0.82, 0.74],
        },
        overhead: {
          kind: 'flat-roof',
          polygonMm: [[-3000, -2200], [3000, -2200], [3000, 2200], [-3000, 2200]],
          cutouts: [{ cxMm: 0, cyMm: 0, radiusMm: 680, rimLed: true }],
          zBottomMm: 3400,
          thicknessMm: 240,
          colorRgb: [0.85, 0.8, 0.72],
        },
        structures: [
          {
            kind: 'elevation-wall',
            role: 'wall',
            originMm: [2300, 0],
            yawDeg: 90,
            thicknessMm: 220,
            zBottomMm: 140,
            zTopMm: 3400,
            colorRgb: [0.85, 0.8, 0.72],
            elevationPolyUZ: [
              [-950, 0], [-950, 3260], [950, 3260], [950, 0],
              [650, 0], [650, 2700], [-650, 2700], [-650, 0],
            ],
          },
          {
            kind: 'cylinder',
            role: 'counter',
            cxMm: 0,
            cyMm: 0,
            radiusMm: 580,
            zBottomMm: 140,
            zTopMm: 560,
            colorRgb: [0.55, 0.45, 0.34],
            hasFoliageAbove: true,
            foliageHeightMm: 2400,
          },
        ],
      });

      const solved = solveMeasuredGeometryConnectivity(geom);
      const cad = compileMeasuredGeometryToSculta(solved);
      const compiled = await compileScultaAssembly({ code: cad.script, includeGlb: true, includePng: false, includeLint: true });
      expect(compiled.ok, `${compiled.error}\n${cad.script}`).toBe(true);
      const manifest = extractFabricationManifestFromSculta({
        assemblyId: 'oculus_test',
        name: 'Measured Roof',
        sourceEngine: 'sculta-worker',
        category: 'booth',
        sourceScript: cad.script,
        parts: compiled.parts ?? [],
        contacts: compiled.contacts ?? [],
        lintClean: compiled.lintClean,
        lintFindings: compiled.lintFindings,
      });
      expect(manifest.clashCount, JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))).toBe(0);
    },
    30_000,
  );

  it('expands floor convex hull to wrap out-of-bounds grounded ribs/walls and clamps large-booth LED tube radius', () => {
    const geom = MeasuredBoothGeometrySchema.parse({
      ok: true,
      overallMm: { W: 9200, D: 6400, H: 4200 },
      floor: {
        // Deliberately narrow front-only visible floor slab (misses rear rib foot & side wall!)
        polygonMm: [[-2000, -1800], [2000, -1800], [2000, 400], [-2000, 400]],
        thicknessMm: 64,
        raisedPlinth: false,
        perimeterLed: false,
        colorRgb: [0.88, 0.86, 0.82],
      },
      overhead: {
        kind: 'wave-sheet',
        grid3d: Array.from({ length: 4 }, (_, j) =>
          Array.from({ length: 5 }, (_, i) => [-2800 + i * 1400, -1600 + j * 1200, 3400] as [number, number, number]),
        ),
        thicknessMm: 86,
        colorRgb: [0.92, 0.9, 0.86],
        ribs: [
          {
            xMm: -2600,
            thicknessMm: 64,
            colorRgb: [0.76, 0.62, 0.46],
            profileYZ: [
              [-1400, 2900], [2000, 2900], [2000, 0], [1760, 0], [1760, 2700], [-1400, 2700],
            ],
          },
          {
            xMm: 2600,
            thicknessMm: 64,
            colorRgb: [0.76, 0.62, 0.46],
            profileYZ: [
              [-1400, 2900], [2000, 2900], [2000, 0], [1760, 0], [1760, 2700], [-1400, 2700],
            ],
          },
        ],
      },
      structures: [
        {
          kind: 'extruded-plan',
          role: 'wall',
          polygonMm: [[2500, 1200], [3100, 1200], [3100, 1600], [2500, 1600]],
          zBottomMm: 64,
          zTopMm: 2800,
          colorRgb: [0.85, 0.82, 0.78],
        },
      ],
      ledTubes: [
        {
          points3d: [[-2800, -1700, 3400], [2800, -1700, 3400]],
          radiusMm: 28,
          colorRgb: [1, 0.96, 0.88],
          suspended: true,
        },
      ],
    });

    const solved = solveMeasuredGeometryConnectivity(geom);
    const xs = solved.floor.polygonMm.map((p) => p[0]);
    const ys = solved.floor.polygonMm.map((p) => p[1]);
    // Expanded floor wraps both rib feet (-2632..2632, y=2000) and wall (x=3100) + margin
    expect(Math.min(...xs)).toBeLessThanOrEqual(-2632);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(3100);
    expect(Math.max(...ys)).toBeGreaterThanOrEqual(2000);
    // Large 9.2 m booth tube radius clamped >= 44 mm to prevent THIN_WALL lint
    expect(solved.ledTubes[0]!.radiusMm).toBeGreaterThanOrEqual(44);
    const cad = compileMeasuredGeometryToSculta(solved);
    expect(cad.script).toContain('rot(90, 0, 90)');
    expect(cad.script).toContain('align(z, min,');
  });

  it('preserves flat-roof interior cutouts in compiled Sculta script', () => {
    const geom = MeasuredBoothGeometrySchema.parse({
      ok: true,
      overallMm: { W: 6400, D: 5200, H: 4000 },
      floor: {
        polygonMm: [[-3000, -2400], [3000, -2400], [3000, 2400], [-3000, 2400]],
        thicknessMm: 140,
        raisedPlinth: true,
        perimeterLed: true,
        colorRgb: [0.85, 0.8, 0.72],
      },
      overhead: {
        kind: 'flat-roof',
        polygonMm: [[-2900, -2200], [2900, -2200], [2900, 2200], [-2900, 2200]],
        cutouts: [{ cxMm: 100, cyMm: -100, radiusMm: 620, rimLed: true }],
        zBottomMm: 3300,
        thicknessMm: 240,
        colorRgb: [0.84, 0.79, 0.7],
      },
      structures: [],
    });

    const solved = solveMeasuredGeometryConnectivity(geom);
    const cad = compileMeasuredGeometryToSculta(solved);
    expect(cad.script).toContain('holes=[');
    expect(cad.script).toContain('roof_ocled_1');
  });

  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles hollow open-center gantry-frame with corner posts and automatic floor expansion clash-free and lint-clean',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
      const geom = MeasuredBoothGeometrySchema.parse({
        ok: true,
        overallMm: { W: 6400, D: 4800, H: 4000 },
        floor: {
          // Deliberately narrower than the gantry posts to verify auto-expansion
          polygonMm: [[-2000, -1600], [2000, -1600], [2000, 1600], [-2000, 1600]],
          thicknessMm: 64,
          raisedPlinth: false,
          perimeterLed: false,
          colorRgb: [0.68, 0.22, 0.2],
        },
        overhead: {
          kind: 'gantry-frame',
          outerRectMm: [-2800, -2100, 2800, 2100],
          beamWidthMm: 300,
          zBottomMm: 3400.4,
          beamHeightMm: 280,
          colorRgb: [0.16, 0.17, 0.19],
          cornerPosts: true,
        },
        structures: [
          {
            kind: 'extruded-plan',
            role: 'wall',
            polygonMm: [[-1800, 1900], [1800, 1900], [1800, 2080], [-1800, 2080]],
            zBottomMm: 64,
            zTopMm: 3200,
            colorRgb: [0.9, 0.9, 0.88],
          },
          {
            kind: 'extruded-plan',
            role: 'counter',
            polygonMm: [[-900, -800], [900, -800], [900, -300], [-900, -300]],
            zBottomMm: 64,
            zTopMm: 980,
            colorRgb: [0.85, 0.25, 0.22],
          },
        ],
      });

      const solved = solveMeasuredGeometryConnectivity(geom);
      expect(solved.overhead.kind).toBe('gantry-frame');
      const cad = compileMeasuredGeometryToSculta(solved);
      expect(cad.script).toContain('gantry_beam');
      expect(cad.script).toContain('gantry_post_1');
      const compiled = await compileScultaAssembly({ code: cad.script, includeGlb: true, includePng: false, includeLint: true });
      expect(compiled.ok, `${compiled.error}\n${cad.script}`).toBe(true);
      expect(compiled.lintClean, JSON.stringify(compiled.lintFindings)).toBe(true);
      const manifest = extractFabricationManifestFromSculta({
        assemblyId: 'gantry_test',
        name: 'Measured Gantry',
        sourceEngine: 'sculta-worker',
        category: 'booth',
        sourceScript: cad.script,
        parts: compiled.parts ?? [],
        contacts: compiled.contacts ?? [],
        lintClean: compiled.lintClean,
        lintFindings: compiled.lintFindings,
      });
      expect(manifest.clashCount, JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))).toBe(0);
    },
    30_000,
  );
});

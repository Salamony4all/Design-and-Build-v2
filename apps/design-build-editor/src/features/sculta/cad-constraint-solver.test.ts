import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractFabricationManifestFromSculta } from 'design-build-export-services';
import { CadBoothBlueprintSchema, normalizeRawBlueprint, surveyToCadBlueprint } from './cad-blueprint';
import {
  compileSolvedBlueprintToSculta,
  fuseBlueprintWithMetric3D,
  solveCadBlueprintConstraints,
} from './cad-constraint-solver';

function internationalPaperStyleBlueprint() {
  return CadBoothBlueprintSchema.parse({
    title: 'International Paper Open Island Booth',
    topology: 'open-island',
    overallMm: { W: 9000, D: 7000, H: 5800 },
    floor: {
      shape: 'rect',
      thicknessMm: 28,
      raisedPlinth: false,
      perimeterLed: false,
      colorHex: '#dcd2c4',
      bbox2d: [0.08, 0.72, 0.92, 0.98],
    },
    modules: [
      {
        id: 'outer_black_ring',
        label: 'Upper Black Hanging Ring',
        bbox2d: [0.22, 0.04, 0.76, 0.26],
        placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'suspended', zBottomFrac: 0.73 },
        primitive: {
          kind: 'hanging-ring',
          outerRadiusMm: 2150,
          thicknessMm: 120,
          heightMm: 1050,
          arcDeg: 360,
          colorHex: '#18191d',
          innerColorHex: '#e8e4dc',
          ledBottom: true,
        },
      },
      {
        id: 'inner_kraft_ring',
        label: 'Inner Kraft Hanging Ring',
        bbox2d: [0.3, 0.22, 0.68, 0.36],
        placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'suspended', zBottomFrac: 0.59 },
        primitive: {
          kind: 'hanging-ring',
          outerRadiusMm: 1550,
          thicknessMm: 95,
          heightMm: 620,
          arcDeg: 360,
          colorHex: '#c4ab88',
          ledBottom: false,
        },
      },
      {
        id: 'teal_accent_arc',
        label: 'Curved Teal Accent Arc',
        bbox2d: [0.64, 0.32, 0.85, 0.44],
        placement: { xFrac: 0.22, yFrac: 0.06, yawDeg: 135, verticalAnchor: 'suspended', zBottomFrac: 0.62 },
        primitive: {
          kind: 'hanging-ring',
          outerRadiusMm: 1200,
          thicknessMm: 75,
          heightMm: 380,
          arcDeg: 85,
          colorHex: '#1b6f7a',
        },
      },
      {
        id: 'center_column',
        label: 'Central Kraft Cylindrical Core',
        bbox2d: [0.43, 0.34, 0.57, 0.68],
        placement: { xFrac: 0, yFrac: 0.02, yawDeg: 0, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'partition-panel',
          form: 'cylinder-core',
          widthMm: 1300,
          thicknessMm: 130,
          heightMm: 2950,
          radiusMm: 650,
          colorHex: '#8d6e4c',
        },
      },
      {
        id: 'left_green_kiosk',
        label: 'Curved Green Partition Kiosk',
        bbox2d: [0.14, 0.4, 0.36, 0.74],
        placement: { xFrac: -0.26, yFrac: -0.05, yawDeg: -38, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'partition-panel',
          form: 'curved-arc',
          widthMm: 2100,
          thicknessMm: 95,
          heightMm: 2450,
          radiusMm: 1500,
          arcDeg: 92,
          colorHex: '#5e7648',
          headerFascia: { heightMm: 320, colorHex: '#1a1b1f' },
        },
      },
      {
        id: 'right_shelf_bay',
        label: 'Curved Multi-Color Display Shelf',
        bbox2d: [0.7, 0.44, 0.9, 0.76],
        placement: { xFrac: 0.3, yFrac: -0.02, yawDeg: 45, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'shelf-rack',
          widthMm: 1900,
          depthMm: 440,
          heightMm: 2350,
          shelfCount: 4,
          curvedArcDeg: 78,
          radiusMm: 1550,
          hasBackPanel: true,
          headerHeightMm: 280,
          frameColorHex: '#1b1d22',
          shelfColorHex: '#2f333a',
          shelfColorsHex: ['#2b6cb0', '#2f855a', '#d69e2e', '#c53030'],
          headerColorHex: '#1b1d22',
        },
      },
      {
        id: 'front_reception_desk',
        label: 'Curved Reception Counter',
        bbox2d: [0.38, 0.66, 0.6, 0.84],
        placement: { xFrac: -0.04, yFrac: -0.24, yawDeg: 0, verticalAnchor: 'on-floor' },
        primitive: {
          kind: 'counter-kiosk',
          style: 'curved-arc',
          widthMm: 1650,
          depthMm: 560,
          heightMm: 1000,
          bodyColorHex: '#5a634c',
          topColorHex: '#1d1f23',
        },
      },
    ],
  });
}

describe('Option 1 CAD blueprint fusion, constraint solver & Sculta compiler', () => {
  it('fuses MoGe-2/SAM 2.1 metric measurements & colors and preserves suspended constraints', () => {
    const bp = internationalPaperStyleBlueprint();
    const fused = fuseBlueprintWithMetric3D(
      bp,
      {
        ok: true,
        engine: 'moge2+sam2.1',
        device: 'cuda',
        cudaName: 'RTX 4060',
        fovHDeg: 62,
        cameraYawDeg: 8,
        overallMm: { W: 9400, D: 7200, H: 5900 },
        parts: [
          {
            id: 'left_green_kiosk',
            maskAreaFrac: 0.08,
            widthMm: 2250,
            heightMm: 2520,
            bodyColorRgb: [0.34, 0.48, 0.25],
            headerColorRgb: [0.09, 0.1, 0.11],
          },
          {
            id: 'center_column',
            maskAreaFrac: 0.07,
            widthMm: 1340,
            heightMm: 3000,
            colorRgb: [0.56, 0.43, 0.29],
          },
        ],
      },
      { autoScale: true },
    );

    expect(fused.usedMetric3D).toBe(true);
    expect(fused.measuredPartCount).toBe(2);
    expect(fused.sizeMm.W).toBeGreaterThan(9000);
    const solved = solveCadBlueprintConstraints(fused);
    const ring = solved.modules.find((m) => m.id === 'outer_black_ring');
    expect(ring?.suspended).toBe(true);
    expect(ring?.zBottomMm).toBeGreaterThan(3000);
  });

  const worker = resolve(process.cwd(), '../../tools/sculta-worker');
  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles complex International-Paper-style curved island booth clash-free & verified on live sculta-worker',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
      const bp = internationalPaperStyleBlueprint();
      const fused = fuseBlueprintWithMetric3D(bp, null, { autoScale: true });
      const solved = solveCadBlueprintConstraints(fused);
      const cad = compileSolvedBlueprintToSculta(solved);

      const compiled = await compileScultaAssembly({
        code: cad.script,
        includeGlb: true,
        includePng: false,
        includeLint: true,
      });

      expect(compiled.ok, `${compiled.error}\n${cad.script}`).toBe(true);
      const manifest = extractFabricationManifestFromSculta({
        assemblyId: 'opt1_ip_booth',
        name: bp.title,
        sourceEngine: 'sculta-worker',
        category: 'booth',
        sourceScript: cad.script,
        parts: compiled.parts ?? [],
        contacts: compiled.contacts ?? [],
        lintClean: compiled.lintClean,
        lintFindings: compiled.lintFindings,
      });

      expect(
        manifest.clashCount,
        `clashes: ${JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))}`,
      ).toBe(0);
      expect(
        manifest.unsupportedParts,
        `unsupported: ${JSON.stringify(manifest.unsupportedParts)}`,
      ).toBeUndefined();
      expect(
        manifest.verified,
        `warnings: ${JSON.stringify(manifest.warnings)} | lint: ${JSON.stringify(compiled.lintFindings)}`,
      ).toBe(true);
      expect(manifest.parts.length).toBeGreaterThanOrEqual(16);
      expect(compiled.glbBase64?.length).toBeGreaterThan(20_000);
    },
    30_000,
  );

  it('rescues misclassified roof oculus hanging-rings into real roof cutouts and infers sculpted-pavilion', () => {
    const raw = normalizeRawBlueprint({
      title: 'Organic Clay Stand',
      overallMm: { W: 7000, D: 5600, H: 4000 },
      floor: { shape: 'organic-lobed', thicknessMm: 140, raisedPlinth: true, perimeterLed: true, colorHex: '#dfd4c4' },
      modules: [
        {
          id: 'main_roof',
          label: 'Organic Canopy Roof',
          placement: { xFrac: 0, yFrac: 0, verticalAnchor: 'on-walls' },
          primitive: { kind: 'roof-canopy', shape: 'organic-lobed', widthMm: 6800, depthMm: 5400, thicknessMm: 260, colorHex: '#d8cbb8' },
        },
        {
          id: 'roof_oculus',
          label: 'Circular Oculus Skylight',
          placement: { xFrac: 0, yFrac: -0.05, verticalAnchor: 'suspended' },
          primitive: { kind: 'hanging-ring', outerRadiusMm: 780, thicknessMm: 80, heightMm: 200, colorHex: '#fff5e0' },
        },
        {
          id: 'right_arch',
          label: 'Right Arched Portal',
          placement: { xFrac: 0.36, yFrac: 0, verticalAnchor: 'on-floor' },
          primitive: { kind: 'portal', widthMm: 2000, heightMm: 3600, thicknessMm: 240, colorHex: '#d8cbb8', ledPerimeter: true },
        },
      ],
    });
    const parsed = CadBoothBlueprintSchema.parse(raw);
    expect(parsed.topology).toBe('sculpted-pavilion');
    expect(parsed.modules.some((m) => m.primitive.kind === 'hanging-ring')).toBe(false);
    const roof = parsed.modules.find((m) => m.primitive.kind === 'roof-canopy');
    expect(roof?.primitive.kind === 'roof-canopy' && roof.primitive.cutouts?.length).toBe(1);
    const arch = parsed.modules.find((m) => m.id === 'right_arch');
    expect(arch?.primitive.kind === 'partition-panel' && arch.primitive.form).toBe('arch-frame');
  });

  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles MODON-style organic sculpted pavilion clash-free & verified on live sculta-worker',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
      const bp = CadBoothBlueprintSchema.parse({
        title: 'MODON Organic Pavilion',
        topology: 'sculpted-pavilion',
        overallMm: { W: 7600, D: 6200, H: 4100 },
        floor: {
          shape: 'organic-lobed',
          thicknessMm: 140,
          raisedPlinth: true,
          perimeterLed: true,
          ledColorHex: '#ffebbf',
          colorHex: '#ded4c5',
        },
        modules: [
          {
            id: 'organic_roof',
            label: 'Organic Canopy Roof',
            placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'on-walls' },
            primitive: {
              kind: 'roof-canopy',
              shape: 'organic-lobed',
              widthMm: 7400,
              depthMm: 6000,
              thicknessMm: 260,
              cutouts: [{ shape: 'circle', offsetXFrac: 0, offsetYFrac: -0.04, radiusMm: 860, rimLed: true }],
              colorHex: '#d8cbb9',
              ledColorHex: '#ffebbf',
            },
          },
          {
            id: 'back_wall',
            label: 'Sculpted Back Feature Wall',
            placement: { xFrac: -0.04, yFrac: 0.34, yawDeg: 0, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'partition-panel',
              form: 'straight',
              structuralRole: 'perimeter-wall',
              widthMm: 4200,
              thicknessMm: 240,
              heightMm: 3600,
              colorHex: '#d5c7b3',
            },
          },
          {
            id: 'left_pier',
            label: 'Left Sculpted Pier',
            placement: { xFrac: -0.38, yFrac: 0.08, yawDeg: 90, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'partition-panel',
              form: 'straight',
              structuralRole: 'perimeter-wall',
              widthMm: 1800,
              thicknessMm: 240,
              heightMm: 3600,
              colorHex: '#d5c7b3',
            },
          },
          {
            id: 'right_portal',
            label: 'Right Arched Portal',
            placement: { xFrac: 0.38, yFrac: 0.0, yawDeg: 90, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'partition-panel',
              form: 'arch-frame',
              structuralRole: 'perimeter-wall',
              widthMm: 2100,
              thicknessMm: 240,
              heightMm: 3600,
              frameThicknessMm: 240,
              ledPerimeter: true,
              ledColorHex: '#ffebbf',
              colorHex: '#d8cbb9',
            },
          },
          {
            id: 'slat_screen',
            label: 'Timber Slat Screen',
            placement: { xFrac: 0.34, yFrac: 0.28, yawDeg: 0, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'linear-array',
              mode: 'vertical-screen',
              spanMm: 1100,
              depthMm: 100,
              heightMm: 3600,
              count: 8,
              memberShape: 'rect',
              colorHex: '#6b472d',
            },
          },
          {
            id: 'tree_planter',
            label: 'Stepped Olive Tree Planter',
            placement: { xFrac: 0.0, yFrac: -0.04, yawDeg: 0, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'sculpted-monolith',
              outerDiameterMm: 1500,
              heightMm: 460,
              tiers: 2,
              ledRings: true,
              hasTree: true,
              treeHeightMm: 3600,
              foliageStyle: 'olive-canopy',
              foliageColorHex: '#4f5d3e',
              colorHex: '#5e503f',
              topColorHex: '#4a3d2e',
            },
          },
          {
            id: 'reception_desk',
            label: 'Sculpted Reception Counter',
            placement: { xFrac: -0.22, yFrac: -0.18, yawDeg: 0, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'counter-kiosk',
              style: 'sculpted',
              widthMm: 1450,
              depthMm: 620,
              heightMm: 980,
              bodyColorHex: '#ded4c4',
              topColorHex: '#efe8dd',
            },
          },
          {
            id: 'lounge_sofa',
            label: 'Lounge Sofa',
            placement: { xFrac: 0.19, yFrac: 0.06, yawDeg: 0, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'seating-group',
              style: 'sofa',
              widthMm: 1350,
              depthMm: 720,
              heightMm: 780,
              colorHex: '#ece5d9',
            },
          },
          {
            id: 'wall_medallion',
            label: 'Glowing Circular Wall Medallion',
            placement: { xFrac: 0.06, yFrac: 0.25, yawDeg: 0, verticalAnchor: 'mounted-front-of' },
            primitive: {
              kind: 'light-feature',
              form: 'medallion',
              widthMm: 960,
              heightMm: 960,
              depthMm: 48,
              radiusMm: 460,
              spokes: 6,
              colorHex: '#fff3d6',
              frameColorHex: '#d5c7b3',
            },
          },
          {
            id: 'modon_sign',
            label: 'MODON 3D Fascia Sign',
            placement: { xFrac: -0.12, yFrac: -0.48, yawDeg: 0, verticalAnchor: 'mounted-front-of' },
            primitive: {
              kind: 'brand-sign',
              text: 'MODON',
              letterHeightMm: 220,
              depthMm: 42,
              colorHex: '#fff9ee',
              emissive: true,
              mountOn: 'roof-front',
            },
          },
        ],
      });

      const fused = fuseBlueprintWithMetric3D(bp, null, { autoScale: true });
      const solved = solveCadBlueprintConstraints(fused);
      const cad = compileSolvedBlueprintToSculta(solved);

      const compiled = await compileScultaAssembly({
        code: cad.script,
        includeGlb: true,
        includePng: false,
        includeLint: true,
      });

      expect(compiled.ok, `${compiled.error}\n${cad.script}`).toBe(true);
      const manifest = extractFabricationManifestFromSculta({
        assemblyId: 'modon_pavilion_test',
        name: bp.title,
        sourceEngine: 'sculta-worker',
        category: 'booth',
        sourceScript: cad.script,
        parts: compiled.parts ?? [],
        contacts: compiled.contacts ?? [],
        lintClean: compiled.lintClean,
        lintFindings: compiled.lintFindings,
      });

      expect(
        manifest.clashCount,
        `clashes: ${JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))}`,
      ).toBe(0);
      expect(
        manifest.unsupportedParts,
        `unsupported: ${JSON.stringify(manifest.unsupportedParts)}`,
      ).toBeUndefined();
      expect(
        manifest.verified,
        `warnings: ${JSON.stringify(manifest.warnings)} | lint: ${JSON.stringify(compiled.lintFindings)}`,
      ).toBe(true);
      expect(manifest.parts.length).toBeGreaterThanOrEqual(18);
    },
    30_000,
  );

  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles sweeping timber ribbed canopy pavilion clash-free on live sculta-worker',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
      const bp = CadBoothBlueprintSchema.parse({
        title: 'Timber Wave Canopy Pavilion',
        topology: 'canopy-pavilion',
        overallMm: { W: 6400, D: 4800, H: 3600 },
        floor: { shape: 'rounded-rect', thicknessMm: 100, raisedPlinth: true, perimeterLed: false, colorHex: '#d9d2c7' },
        modules: [
          {
            id: 'wave_canopy',
            label: 'Sweeping Timber Ribs',
            placement: { xFrac: 0, yFrac: 0, yawDeg: 0, verticalAnchor: 'on-walls' },
            primitive: {
              kind: 'linear-array',
              mode: 'sweeping-canopy',
              spanMm: 5600,
              depthMm: 4000,
              heightMm: 700,
              count: 8,
              memberShape: 'rect',
              waveAmplitudeMm: 320,
              colorHex: '#a57c52',
            },
          },
          {
            id: 'back_wall',
            label: 'Timber Back Wall',
            placement: { xFrac: 0, yFrac: 0.36, yawDeg: 0, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'partition-panel',
              form: 'straight',
              structuralRole: 'perimeter-wall',
              widthMm: 5200,
              thicknessMm: 220,
              heightMm: 2800,
              colorHex: '#e6dfd4',
            },
          },
          {
            id: 'front_counter',
            label: 'Reception Desk',
            placement: { xFrac: 0, yFrac: -0.22, yawDeg: 0, verticalAnchor: 'on-floor' },
            primitive: {
              kind: 'counter-kiosk',
              style: 'fluted',
              widthMm: 1800,
              depthMm: 620,
              heightMm: 1000,
              bodyColorHex: '#9d744c',
              topColorHex: '#ece7df',
            },
          },
        ],
      });

      const fused = fuseBlueprintWithMetric3D(bp, null, { autoScale: true });
      const solved = solveCadBlueprintConstraints(fused);
      const cad = compileSolvedBlueprintToSculta(solved);
      const compiled = await compileScultaAssembly({
        code: cad.script,
        includeGlb: true,
        includePng: false,
        includeLint: true,
      });
      expect(compiled.ok, `${compiled.error}\n${cad.script}`).toBe(true);
      const manifest = extractFabricationManifestFromSculta({
        assemblyId: 'timber_wave_test',
        name: bp.title,
        sourceEngine: 'sculta-worker',
        category: 'booth',
        sourceScript: cad.script,
        parts: compiled.parts ?? [],
        contacts: compiled.contacts ?? [],
        lintClean: compiled.lintClean,
        lintFindings: compiled.lintFindings,
      });
      expect(
        manifest.clashCount,
        `clashes: ${JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))}`,
      ).toBe(0);
    },
    30_000,
  );

  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'maps real compact ArchitecturalSurvey JSON for MODON & International Paper to clash-free verified CAD',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);

      // Exact MODON survey shape from local qwen3-vl:8b-instruct probe (including green floor typo guard!)
      const modonBp = surveyToCadBlueprint({
        title: 'MODON Organic Sculpted Pavilion',
        hasSolidRoof: true,
        hasEnclosingWalls: true,
        architectureStyle: 'organic-sculpted',
        overallMm: { W: 6800, D: 5400, H: 3900 },
        floor: { style: 'raised-organic-plinth', colorHex: '#4a5d3b', perimeterLed: false },
        overhead: {
          kind: 'solid-organic-roof',
          colorHex: '#f0e8cf',
          hasOculusCutout: true,
          oculusRimLed: true,
        },
        perimeterElements: [
          { side: 'left', kind: 'curved-wall', colorHex: '#f0e8cf', hasGlowingArchLed: true },
          { side: 'right', kind: 'arch-portal', colorHex: '#f0e8cf', hasGlowingArchLed: true },
          { side: 'back', kind: 'straight-wall', colorHex: '#f0e8cf', hasMedallionOnFront: true },
          { side: 'back-right', kind: 'timber-slat-screen', colorHex: '#6b472d' },
        ],
        interiorItems: [
          { zone: 'center', kind: 'tree-planter', colorHex: '#8d7a62', foliageColorHex: '#4a5d3b', ledBase: true },
          { zone: 'front-left', kind: 'sculpted-counter', colorHex: '#ded4c4', topColorHex: '#efe8dd' },
          { zone: 'front-right', kind: 'cactus-planter', colorHex: '#dfd4c4', foliageColorHex: '#4f6b40' },
        ],
        brandSign: { text: 'MODON', position: 'roof-front-left', colorHex: '#fff8ec' },
      });

      expect(modonBp.topology).toBe('sculpted-pavilion');
      expect(modonBp.floor.shape).toBe('organic-lobed');
      // Saturated green floor bleed must be replaced with warm plaster hex!
      expect(modonBp.floor.colorHex).toBe('#f0e8cf');

      // Exact International Paper survey shape from local qwen3-vl:8b-instruct probe
      const ipBp = surveyToCadBlueprint({
        title: 'International Paper Expo Booth',
        hasSolidRoof: false,
        hasEnclosingWalls: true,
        architectureStyle: 'open-expo-island',
        overallMm: { W: 6500, D: 5200, H: 3800 },
        floor: { style: 'flat-carpet', colorHex: '#e4d1b7', perimeterLed: false },
        overhead: {
          kind: 'hanging-rings',
          colorHex: '#25272b',
          secondaryColorHex: '#e8e2d8',
          ringCount: 2,
          hasAccentArc: true,
          accentArcHex: '#1b6f7a',
        },
        perimeterElements: [
          { side: 'left', kind: 'curved-wall', colorHex: '#5e7648', headerColorHex: '#1c1d21', hasMedallionOnFront: true },
          { side: 'center-core', kind: 'cylinder-column', colorHex: '#9a7b56' },
          { side: 'right', kind: 'curved-shelf-bay', colorHex: '#34363c', headerColorHex: '#1b1d22', shelfColorsHex: ['#2b6cb0', '#2f855a', '#d69e2e', '#c53030'] },
        ],
        interiorItems: [
          { zone: 'front-center', kind: 'curved-counter', colorHex: '#5a634c', topColorHex: '#1d1f23' },
        ],
        brandSign: { text: 'INTERNATIONAL PAPER', position: 'roof-front-left' },
      });

      expect(ipBp.topology).toBe('open-island');
      expect(ipBp.overallMm.H).toBeGreaterThanOrEqual(4800);
      expect(ipBp.modules.filter((m) => m.primitive.kind === 'hanging-ring')).toHaveLength(3);
      // Open island has NO solid roof & NO medallion emitted!
      expect(ipBp.modules.some((m) => m.primitive.kind === 'roof-canopy')).toBe(false);
      expect(ipBp.modules.some((m) => m.primitive.kind === 'light-feature')).toBe(false);
      expect(ipBp.modules.some((m) => m.primitive.kind === 'brand-sign')).toBe(false);

      for (const [label, bp] of [['MODON-survey', modonBp], ['IP-survey', ipBp]] as const) {
        const solved = solveCadBlueprintConstraints(fuseBlueprintWithMetric3D(bp, null, { autoScale: true }));
        const cad = compileSolvedBlueprintToSculta(solved);
        const compiled = await compileScultaAssembly({ code: cad.script, includeGlb: true, includePng: false, includeLint: true });
        expect(compiled.ok, `${label}: ${compiled.error}`).toBe(true);
        const manifest = extractFabricationManifestFromSculta({
          assemblyId: label,
          name: bp.title,
          sourceEngine: 'sculta-worker',
          category: 'booth',
          sourceScript: cad.script,
          parts: compiled.parts ?? [],
          contacts: compiled.contacts ?? [],
          lintClean: compiled.lintClean,
          lintFindings: compiled.lintFindings,
        });
        expect(
          manifest.clashCount,
          `${label} clashes: ${JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))}`,
        ).toBe(0);
        expect(
          manifest.unsupportedParts,
          `${label} unsupported: ${JSON.stringify(manifest.unsupportedParts)}`,
        ).toBeUndefined();
      }
    },
    30_000,
  );
});

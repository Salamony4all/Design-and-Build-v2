import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractFabricationManifestFromSculta } from 'design-build-export-services';
import { POST } from '../../app/api/models/sculta/deterministic/route';
import { deltaERgb } from './divine-eye';
import { analyzeBoothSceneFromPhoto } from './deterministic-booth-scene';
import { compileBoothReconstructionToSculta } from './deterministic-booth-cad';

function paintScene(
  width: number,
  height: number,
  fn: (x: number, y: number) => { rgb: [number, number, number]; depth: number },
) {
  const rgb = new Uint8Array(width * height * 3);
  const depth = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const p = fn(x, y);
      rgb[3 * i] = p.rgb[0];
      rgb[3 * i + 1] = p.rgb[1];
      rgb[3 * i + 2] = p.rgb[2];
      depth[i] = p.depth;
    }
  }
  return { width, height, rgb, depth };
}

/** Synthetic cluttered exhibition hall with an open island booth (2 hanging rings, 3 towers, colored counters). */
function clutteredIslandBoothPhoto() {
  return paintScene(240, 180, (x, y) => {
    // Dark cluttered ceiling trusses + distant gray hall backdrop + aisle floor ramp
    if (y < 32) {
      const truss = ((x + y) % 14) < 3 ? 52 : 20;
      const r1 = x >= 44 && x <= 196 && y >= 14 && y <= 31;
      if (r1) return { rgb: [228, 226, 218], depth: 0.72 };
      return { rgb: [truss, truss + 2, truss + 6], depth: 0.12 };
    }
    // Hanging ring #1 bottom edge (bright white/ivory floating above open air!)
    if (x >= 44 && x <= 196 && y >= 32 && y <= 50) {
      const inner = x >= 76 && x <= 164 && y >= 36 && y <= 46;
      if (inner) return { rgb: [42, 132, 92], depth: 0.66 };
      return { rgb: [232, 230, 222], depth: 0.72 };
    }
    // Distant backdrop hall behind open booth air gaps
    let rgb: [number, number, number] = [92, 94, 98];
    let depth = 0.16;

    // Smooth bright exhibition aisle floor at very bottom
    if (y >= 152) {
      rgb = [184, 180, 172];
      depth = 0.65 + (y - 152) * 0.01;
    }

    // Open mid-air zone with 3 distinct freestanding columns/towers
    if (y >= 72 && y <= 148) {
      if (x >= 48 && x <= 74) {
        return { rgb: [168, 124, 72], depth: 0.68 }; // oak tower left
      }
      if (x >= 106 && x <= 136) {
        const sign = y >= 86 && y <= 108 && x >= 111 && x <= 131;
        return { rgb: sign ? [242, 240, 234] : [36, 112, 138], depth: 0.56 }; // teal center tower w/ sign
      }
      if (x >= 166 && x <= 192) {
        return { rgb: [164, 118, 68], depth: 0.7 }; // oak tower right
      }
    }

    // Lower front reception counters
    if (y >= 118 && y <= 152) {
      if (x >= 38 && x <= 92) return { rgb: [44, 126, 88], depth: 0.78 };
      if (x >= 148 && x <= 202) return { rgb: [222, 218, 210], depth: 0.8 };
    }
    return { rgb, depth };
  });
}

/** Synthetic inline booth alcove photo. */
function inlineAlcovePhoto() {
  return paintScene(200, 150, (x, y) => {
    if (x < 24 || x >= 176 || y < 18 || y >= 134) {
      return { rgb: [215, 214, 210], depth: 0.2 };
    }
    if (y < 42) return { rgb: [38, 62, 108], depth: 0.6 };
    if (y >= 98 && x >= 88 && x <= 156) return { rgb: [198, 148, 86], depth: 0.75 };
    return { rgb: [232, 229, 222], depth: 0.55 };
  });
}

describe('deterministic multi-part booth reconstruction', () => {
  it('detects cluttered open-island booths with multiple parts and distinct CIELAB colors', () => {
    const photo = clutteredIslandBoothPhoto();
    const spec = analyzeBoothSceneFromPhoto({
      ...photo,
      usedRawDepth: true,
      size: { widthMm: 5200, depthMm: 4200, heightMm: 3800 },
    });

    expect(spec.topology).toBe('open-island');
    expect(spec.components.some((c) => c.kind === 'hanging-ring')).toBe(true);
    expect(spec.components.some((c) => c.kind === 'column-tower')).toBe(true);
    expect(spec.components.some((c) => c.kind === 'counter-kiosk')).toBe(true);
    expect(spec.components.some((c) => c.kind === 'partition-wall')).toBe(false);

    const cad = compileBoothReconstructionToSculta(spec);
    expect(cad.script).toContain('support=suspended');
    expect(cad.script).not.toContain('front_shell');
    expect(cad.script).not.toContain('back_wall');

    // Confirm multiple genuinely distinct colors were extracted (never one monochrome brown!)
    const cols = spec.components
      .filter((c) => c.kind !== 'floor-slab')
      .map((c) => ('colorRgb' in c ? c.colorRgb : 'bodyColorRgb' in c ? c.bodyColorRgb : c.frameColorRgb));
    let maxDE = 0;
    for (let i = 0; i < cols.length; i++) {
      for (let j = i + 1; j < cols.length; j++) {
        maxDE = Math.max(
          maxDE,
          deltaERgb(
            [cols[i]![0] * 255, cols[i]![1] * 255, cols[i]![2] * 255],
            [cols[j]![0] * 255, cols[j]![1] * 255, cols[j]![2] * 255],
          ),
        );
      }
    }
    expect(maxDE).toBeGreaterThan(18);
  });

  it('serves multi-part open-island script via deterministic POST route', async () => {
    const photo = clutteredIslandBoothPhoto();
    const res = await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          topology: 'auto',
          rgb: {
            width: photo.width,
            height: photo.height,
            rgbBase64: Buffer.from(photo.rgb).toString('base64'),
          },
          booth: { widthMm: 5000, depthMm: 4000, heightMm: 3600 },
        }),
      }),
    );
    const data = await res.json();
    expect(data.ok, data.error).toBe(true);
    expect(data.sceneSpec.topology).toBe('open-island');
    expect(data.script).toContain('ring_');
    expect(data.script).not.toContain('front_shell');
  });

  const worker = resolve(process.cwd(), '../../tools/sculta-worker');
  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles open-island, canopy-pavilion, and inline-alcove clash-free and verified on live sculta-worker',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);

      const cases = [
        {
          label: 'open-island',
          spec: analyzeBoothSceneFromPhoto({
            ...clutteredIslandBoothPhoto(),
            usedRawDepth: true,
            size: { widthMm: 5200, depthMm: 4200, heightMm: 3800 },
            topologyOverride: 'open-island',
          }),
        },
        {
          label: 'canopy-pavilion',
          spec: analyzeBoothSceneFromPhoto({
            ...inlineAlcovePhoto(),
            usedRawDepth: true,
            size: { widthMm: 4800, depthMm: 3800, heightMm: 3200 },
            topologyOverride: 'canopy-pavilion',
          }),
        },
        {
          label: 'inline-alcove',
          spec: analyzeBoothSceneFromPhoto({
            ...inlineAlcovePhoto(),
            usedRawDepth: true,
            size: { widthMm: 4400, depthMm: 3200, heightMm: 3000 },
            topologyOverride: 'inline-alcove',
          }),
        },
      ];

      for (const tc of cases) {
        const cad = compileBoothReconstructionToSculta(tc.spec);
        const compiled = await compileScultaAssembly({
          code: cad.script,
          includeGlb: false,
          includePng: false,
          includeLint: true,
        });
        expect(compiled.ok, `${tc.label}: ${compiled.error}\n${cad.script}`).toBe(true);
        const manifest = extractFabricationManifestFromSculta({
          assemblyId: `det_${tc.label}`,
          name: tc.label,
          sourceEngine: 'sculta-worker',
          category: 'booth',
          sourceScript: cad.script,
          parts: compiled.parts ?? [],
          contacts: compiled.contacts ?? [],
          lintClean: compiled.lintClean,
          lintFindings: compiled.lintFindings,
        });
        expect(manifest.clashCount, `${tc.label} clashes: ${JSON.stringify(manifest.contacts?.filter((c) => c.kind === 'Intersecting'))}`).toBe(0);
        expect(manifest.unsupportedParts, `${tc.label} unsupported: ${JSON.stringify(manifest.unsupportedParts)}`).toBeUndefined();
        expect(
          manifest.verified,
          `${tc.label} warnings: ${JSON.stringify(manifest.warnings)} | lint: ${JSON.stringify(compiled.lintFindings)}`,
        ).toBe(true);
      }
    },
    30_000,
  );
});

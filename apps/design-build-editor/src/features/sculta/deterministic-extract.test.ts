import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractFabricationManifestFromSculta } from 'design-build-export-services';
import { encodePng } from '../../harness/encode-png';
import { POST } from '../../app/api/models/sculta/deterministic/route';
import { extractDeterministicOutlines } from './deterministic-extract';
import { deterministicWallRecipe } from './deterministic-wall';
import { deterministicBoothCad } from './deterministic-booth-cad';
import { decodePngRgb } from './decode-png-rgb';
import { photoWallCad } from './photo-wall-cad';

function paint(width: number, height: number, fill: (x: number, y: number) => [number, number, number]) {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = fill(x, y);
      const i = (y * width + x) * 3;
      rgb[i] = r;
      rgb[i + 1] = g;
      rgb[i + 2] = b;
    }
  }
  return rgb;
}

function blobPhoto() {
  const width = 160,
    height = 120;
  const rgb = paint(width, height, (x, y) => {
    const dx = (x - 80) / 42,
      dy = (y - 62) / 34;
    const inside = dx * dx + dy * dy < 1 + 0.18 * Math.sin(6 * Math.atan2(dy, dx));
    const hole = (x - 80) ** 2 + (y - 58) ** 2 < 9 ** 2;
    if (inside && !hole) return [42, 78, 118];
    return [214, 210, 202];
  });
  return { width, height, rgb };
}

function rgbaFromRgb(rgb: Uint8Array) {
  const rgba = Buffer.alloc((rgb.length / 3) * 4, 255);
  for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
    rgba[j] = rgb[i];
    rgba[j + 1] = rgb[i + 1];
    rgba[j + 2] = rgb[i + 2];
  }
  return rgba;
}

describe('deterministic outline extraction', () => {
  it('recovers a closed silhouette and an interior opening', () => {
    const photo = blobPhoto();
    const extract = extractDeterministicOutlines({ ...photo, mode: 'booth' });
    expect(extract.silhouette.points.length).toBeGreaterThanOrEqual(8);
    expect(extract.silhouette.area).toBeGreaterThan(0.08);
    expect(extract.openings.length).toBeGreaterThanOrEqual(1);
    expect(extract.floorBand.length).toBeGreaterThanOrEqual(2);
  });

  it('fails closed on a flat photo with no subject', () => {
    const rgb = paint(96, 96, () => [180, 180, 180]);
    expect(() => extractDeterministicOutlines({ width: 96, height: 96, rgb, mode: 'wall' })).toThrow(
      /separate the subject|closed outline|fills the frame/i,
    );
  });

  it('turns recovered wall outlines into a photo-wall recipe that CAD can fit', () => {
    const photo = blobPhoto();
    const extract = extractDeterministicOutlines({ ...photo, mode: 'wall' });
    const recipe = deterministicWallRecipe(extract, 4000 / 2800, true);
    expect(recipe.shapes?.length).toBeGreaterThanOrEqual(1);
    const cad = photoWallCad(
      recipe,
      {
        wallId: 'wall-1',
        side: 'interior',
        wallLengthMm: 4000,
        wallHeightMm: 2800,
        wallThicknessMm: 120,
        openingsMm: [],
      },
      {},
      true,
    );
    expect(cad.script).toContain('extrude2d');
    expect(cad.empty).toBe(false);
  });

  it('writes a booth script from the recovered front outline and entered size', () => {
    const photo = blobPhoto();
    const extract = extractDeterministicOutlines({ ...photo, mode: 'booth' });
    const cad = deterministicBoothCad(extract, { widthMm: 4200, depthMm: 3100, heightMm: 2900 });
    expect(cad.script).toContain('floor_slab = extrude2d');
    expect(cad.script).toContain('front_shell = extrude2d');
    expect(cad.script).toContain('holes=');
    expect(cad.params).toEqual({ W: 4200, D: 3100, H: 2900 });
  });

  it('decodes a PNG and serves a wall preview without a depth worker', async () => {
    const photo = blobPhoto();
    const png = encodePng(rgbaFromRgb(photo.rgb), photo.width, photo.height);
    const decoded = decodePngRgb(png);
    expect(decoded.width).toBe(photo.width);
    expect(decoded.rgb[0]).toBe(photo.rgb[0]);
    const res = await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'wall',
          hostWall: { wallLengthMm: 4000, wallHeightMm: 2800 },
          rgb: {
            width: photo.width,
            height: photo.height,
            rgbBase64: Buffer.from(photo.rgb).toString('base64'),
          },
          previewOnly: true,
        }),
      }),
    );
    const data = await res.json();
    expect(data.ok, data.error).toBe(true);
    expect(data.photoWall.shapes.length).toBeGreaterThanOrEqual(1);
  });

  it('serves a booth script from the deterministic API', async () => {
    const photo = blobPhoto();
    const res = await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          rgb: {
            width: photo.width,
            height: photo.height,
            rgbBase64: Buffer.from(photo.rgb).toString('base64'),
          },
          booth: { widthMm: 4000, depthMm: 3000, heightMm: 2800 },
        }),
      }),
    );
    const data = await res.json();
    expect(data.ok, data.error).toBe(true);
    expect(data.script).toContain('front_shell');
  });

  it('reports interior details instead of cut openings in wall mode notes', () => {
    const photo = blobPhoto();
    const extract = extractDeterministicOutlines({ ...photo, mode: 'wall' });
    expect(extract.notes.join(' ')).toMatch(/interior detail/i);
    expect(extract.notes.join(' ')).not.toMatch(/opening/i);
  });

  it('hardens decodePngRgb against negative/corrupt chunk lengths, oversized IHDR, and truncated IDAT', () => {
    const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    // 1. Chunk length with bit 31 set (0x80000000) must throw immediately, never loop
    const badLen = Buffer.alloc(24);
    pngSig.copy(badLen, 0);
    badLen.writeUInt32BE(0x80000000, 8);
    badLen.write('IHDR', 12, 'ascii');
    expect(() => decodePngRgb(badLen)).toThrow(/corrupt|truncated/i);

    // 2. Oversized 2000x2000 IHDR must be rejected before inflateSync
    const bigIhdr = Buffer.alloc(8 + 12 + 13);
    pngSig.copy(bigIhdr, 0);
    bigIhdr.writeUInt32BE(13, 8);
    bigIhdr.write('IHDR', 12, 'ascii');
    bigIhdr.writeUInt32BE(2000, 16);
    bigIhdr.writeUInt32BE(2000, 20);
    bigIhdr[24] = 8; // bitDepth
    bigIhdr[25] = 2; // RGB
    bigIhdr[28] = 0; // non-interlaced
    expect(() => decodePngRgb(bigIhdr)).toThrow(/32 and 1600/i);

    // 3. Valid PNG truncated mid-IDAT must throw cleanly
    const photo = blobPhoto();
    const validPng = encodePng(rgbaFromRgb(photo.rgb), photo.width, photo.height);
    expect(() => decodePngRgb(validPng.subarray(0, validPng.length - 20))).toThrow(/corrupt|truncated|unexpected end/i);
  });

  const worker = resolve(process.cwd(), '../../tools/sculta-worker');
  it.skipIf(!existsSync(resolve(worker, 'node_modules/sculta-3d')))(
    'compiles deterministic booth CAD clash-free and verified on live sculta-worker',
    async () => {
      const { compileScultaAssembly } = await import(pathToFileURL(resolve(worker, 'server.mjs')).href);
      const photo = blobPhoto();
      const extract = extractDeterministicOutlines({ ...photo, mode: 'booth' });
      const cad = deterministicBoothCad(extract, { widthMm: 4200, depthMm: 3100, heightMm: 2900 });
      const compiled = await compileScultaAssembly({
        code: cad.script,
        includeGlb: false,
        includePng: false,
        includeLint: true,
      });
      expect(compiled.ok, compiled.error).toBe(true);
      const manifest = extractFabricationManifestFromSculta({
        assemblyId: 'det_test',
        name: 'Deterministic Booth',
        sourceEngine: 'sculta-worker',
        category: 'booth',
        sourceScript: cad.script,
        parts: compiled.parts ?? [],
        contacts: compiled.contacts ?? [],
        lintClean: compiled.lintClean,
        lintFindings: compiled.lintFindings,
      });
      const frontShell = manifest.instances?.find((p) => p.instanceId === 'front_shell');
      expect(frontShell?.bboxMinMm[2]).toBeCloseTo(110, 0);
      expect(manifest.clashCount).toBe(0);
      expect(manifest.unsupportedParts).toBeUndefined();
      expect(manifest.verified).toBe(true);
    },
  );
});

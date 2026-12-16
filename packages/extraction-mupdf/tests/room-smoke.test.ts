import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  collectPageVectors,
  detectFurniture,
  extractPureWallResult,
  furnitureTextsFromStructuredText,
  mupdf,
} from '../src/index';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

import * as lib from '../src/index';
import { checkFurnitureWithAi } from '../../../apps/design-build-editor/src/app/api/extraction/mupdf/furniture-ai';
async function runPdfFurniture(relPath: string) {
  const full = path.join(REPO_ROOT, relPath);
  const bytes = new Uint8Array(fs.readFileSync(full));
  const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
  const page = doc.loadPage(0);
  try {
    const cap = collectPageVectors(page, false, 0);
    const wallRaw = extractPureWallResult(bytes, 0, undefined, undefined, true);
    const pure = wallRaw.pureResult;
    const accepted = pure.accepted ?? [];
    const xs = accepted.flatMap((w) => [w.centerline.a.x, w.centerline.b.x]);
    const ys = accepted.flatMap((w) => [w.centerline.a.y, w.centerline.b.y]);
    const m = 1 / (pure.scaleMmPerPt / 1000);
    const within: [number, number, number, number] | undefined =
      accepted.length >= 4
        ? [Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m]
        : undefined;
    const claimed = new Set<string>();
    for (const w of accepted) {
      for (const id of w.sourceRootIds ?? []) claimed.add(String(id).split(':')[0]);
      for (const id of w.sourceSubpathIds ?? []) claimed.add(String(id).split(':')[0]);
      for (const id of w.sourceStrokeIds ?? []) claimed.add(String(id).split(':')[0]);
    }
    const texts = furnitureTextsFromStructuredText(page.toStructuredText('preserve-whitespace').asJSON());
    const walls = accepted
      .filter((w) => w?.centerline?.a && w?.centerline?.b)
      .map((w) => ({ a: w.centerline.a, b: w.centerline.b, t: w.thickness }));
    const result = detectFurniture({
      roomVision: true,
      vectors: cap.vectors,
      scaleMmPerPt: pure.scaleMmPerPt,
      within,
      texts,
      walls,
      claimedVectorIds: claimed,
    });
    if (relPath.endsWith('CODE_06.pdf')) {
      const showers = result.pieces.filter((p) => p.subtype === 'shower');
      expect(showers).toHaveLength(6);
      expect(new Set(showers.flatMap((p) => p.vectorIds)).size).toBe(24);
      expect(result.pieces.filter((p) => p.subtype === 'basin')).toHaveLength(10);
      expect(result.pieces.filter((p) => p.subtype === 'chair')).toHaveLength(0);
      expect(result.pieces.filter((p) => p.subtype === 'single-bed')).toHaveLength(24);
      for (const bed of result.pieces.filter((p) => p.subtype === 'single-bed')) {
        const ys = bed.outline.map((q) => q.y);
        expect(Math.abs(bed.center.y - (Math.max(...ys) + Math.min(...ys)) / 2) / m).toBeLessThan(0.08);
      }
      const common = result.visionRooms?.filter((room) => /COMMON ROOM/.test(room.label)) ?? [];
      expect(common).toHaveLength(2);
      for (const room of common) {
        const furniture = result.pieces.filter((p) => room.pieceIds.includes(p.id));
        const chairs = furniture.filter((p) => p.subtype === 'armchair');
        expect(chairs).toHaveLength(8);
        expect(furniture.filter((p) => p.subtype === 'coffee-table' && p.shape === 'rect')).toHaveLength(2);
        expect(furniture).toHaveLength(10);
        expect(new Set(chairs.map((p) => p.center.x + ',' + p.center.y)).size).toBe(8);
        const vectors = chairs.flatMap((p) => p.vectorIds);
        expect(vectors.length).toBeGreaterThan(0);
        expect(new Set(vectors).size).toBe(vectors.length);
      }
    }
    const assigned = result.visionRooms?.flatMap((r) => r.pieceIds) ?? [];
    console.log('ROOMS', relPath, result.visionRooms?.length, assigned.length, result.pieces.length);
    expect(new Set(assigned).size).toBe(assigned.length);
    expect(assigned.every((id) => result.pieces.some((p) => p.id === id))).toBe(true);
    const before = JSON.stringify(result.pieces.map((p) => [p.id, p.center, p.angle, p.outline]));
    const runtime = {
      providerType: 'gemini' as const,
      async generate(req: { prompt: string }) {
        if (req.prompt.includes('Independently inventory')) {
          const rooms = [...req.prompt.matchAll(/^(r[0-9]+) complete room/gm)].map((m) => ({
            id: m[1],
            room: 'unknown',
            items: [],
          }));
          return { text: JSON.stringify({ rooms }) };
        }
        const ids = [...req.prompt.matchAll(/^(c[0-9]+):/gm)].map((m) => m[1]);
        return { text: JSON.stringify({ items: ids.map((id) => ({ id, label: 'unsure', confidence: 0 })) }) };
      },
    };
    const check = (extendedReview: boolean) =>
      checkFurnitureWithAi({
        extendedReview,
        lib,
        mupdf,
        page,
        found: result,
        runtime,
        dropped: [],
        modelId: 'stub',
        mPerPt: 1 / m,
      });
    const res = await check(false);
    console.log(
      'ACTUAL',
      relPath,
      res.check.roomViews,
      res.check.contextualPieces,
      res.check.asked,
      res.check.uncheckedPieces,
      res.check.reservedSymbols,
      res.check.uncheckedCandidates,
    );
    if (res.check.uncheckedCandidates) {
      const extended = await check(true);
      console.log(
        'EXTENDED',
        relPath,
        extended.check.contextualPieces,
        extended.check.reservedSymbols,
        extended.check.uncheckedCandidates,
      );
      expect(extended.check.uncheckedCandidates).toBe(0);
      expect(extended.check.uncheckedPieces).toBe(0);
      expect(extended.check.answered).toBe(result.pieces.length + (extended.check.reservedSymbols ?? 0));
      expect(extended.pieces.map((p) => p.id)).toEqual(result.pieces.map((p) => p.id));
    }
    expect(res.check.roomViews).toBeGreaterThan(0);
    expect(JSON.stringify(res.pieces.map((p) => [p.id, p.center, p.angle, p.outline]))).toEqual(before);
    expect(res.check.inventoryViews).toBe(res.check.roomViews);
    expect(res.check.contextualPieces).toBe(assigned.length);
    expect(res.check.uncheckedPieces).toBe(0);
    expect(res.check.answered).toBe(result.pieces.length + (res.check.reservedSymbols ?? 0));
  } finally {
    page.destroy();
    doc.destroy();
  }
}

for (const file of [
  'CODE_06.pdf',
  'fresh-glass/lambeth-cat-b-gf.pdf',
  'fresh/kapiti-dwelling-govt-nz.pdf',
  'fresh-glass/carlow-proposed-interior.pdf',
  'fresh-glass/fitout-fusion-partitions.pdf',
]) {
  const pdf = path.join('test drawings and png', file);
  it.skipIf(!fs.existsSync(path.join(REPO_ROOT, pdf)))(pdf, () => runPdfFurniture(pdf), 90000);
}

import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { expect, it } from 'vitest';
import type { PlanFurniturePiece } from '@/features/furniture/plan-furniture';
import { fuseCadBlocksIntoFurniture } from '@/features/cad-import/cad-semantic-fusion';
import { POST } from './route';

// Exercise the dense drawing filter before detection. Passing the original
// PDF directly to detectFurniture would bypass the regression.
it.each([true, false])('reads CODE-06 cupboards without AI (stream=%s)', async (stream) => {
  const pdf = readFileSync(new URL('../../../../../public/CODE_06.pdf', import.meta.url));
  const request = new NextRequest(`http://localhost/api/extraction/mupdf?furniture=on&stream=${stream}`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: pdf,
  });
  const response = await POST(request);
  expect(response.status).toBe(200);
  const stages = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const stage = (name: string) => (stream ? stages.find((s) => s.type === name) : stages[0]);
  const pieces: PlanFurniturePiece[] = stage('stage-furniture').furniture.pieces;
  const wardrobes = pieces.filter((p) => p.subtype === 'wardrobe');
  expect(wardrobes).toHaveLength(24);
  expect(new Set(wardrobes.map((p) => JSON.stringify(p.centerM))).size).toBe(24);
  for (const p of wardrobes) {
    expect(p).toMatchObject({ kind: 'storage', shape: 'rect', facingBy: 'door-swing', depthM: 0.6 });
    expect(p.widthM).toBeCloseTo(0.89, 2);
    // On opposite sides of the corridor the cupboard fronts face away from it.
    expect(Math.sin(p.facing!)).toBeCloseTo(p.centerM.y < 13 ? -1 : 1, 2);
  }
  expect(pieces.filter((p) => p.kind === 'desk' || p.subtype === 'dining-table')).toHaveLength(0);
  expect(pieces.filter((p) => p.subtype === 'single-bed')).toHaveLength(24);
  expect(pieces.filter((p) => p.subtype === 'armchair')).toHaveLength(16);
  expect(pieces.filter((p) => p.subtype === 'coffee-table')).toHaveLength(4);

  // Replay the adjacent INSERT against each serialized footprint in isolation.
  // CODE_06 itself is a PDF and contains no native CAD metadata.
  for (const wardrobe of wardrobes) {
    const { x, y } = wardrobe.centerM;
    const bedY = y + Math.sign(Math.sin(wardrobe.facing!)) * 0.86;
    const fused = fuseCadBlocksIntoFurniture({
      pieces: [wardrobe],
      types: [],
      layers: [],
      toPascal: (px, py) => [px, py],
      cadBlocks: [
        {
          cx: x,
          cy: bedY,
          widthM: 2,
          depthM: 0.9,
          angleRad: 0,
          hasExtents: true,
          blockName: 'BED_SINGLE',
          layer: 'A-FURN',
          category: 'furniture',
          kind: 'bed',
          subtype: 'single-bed',
          label: 'Single bed',
        },
      ],
    });
    expect(fused.stats).toEqual({ relabelledCount: 0, recoveredCount: 1 });
    expect(fused.pieces[0]).toEqual(wardrobe);
    expect(fused.pieces[1].centerM.y).toBeCloseTo(bedY, 3);
  }
  expect(stage('stage-walls').finalizedWallCount).toBe(92);
  expect(stage('stage-windows').windowSpecs).toHaveLength(24);
  expect(stage('stage-doors').acceptedDoors).toHaveLength(25);
});

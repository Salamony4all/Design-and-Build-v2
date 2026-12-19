import { expect, it } from 'vitest';
import type { PlanFurniturePiece } from './plan-furniture';
import { specialistLayout } from './specialist-layout';
import { libraryAssetUrl } from './workspace-library-catalog';

it('keeps bundled models on the host and leaves remote GLBs alone', () => {
  const path = '/items/study/library-chair.glb';
  expect(libraryAssetUrl(path, 'https://example.test')).toBe('https://example.test' + path);
  expect(libraryAssetUrl('https://assets.test/seat.glb', 'https://example.test')).toBe(
    'https://assets.test/seat.glb',
  );
});
it('fits straight modules along a curved measured path without crossing an aisle', () => {
  const parts = specialistLayout({
    libraryModelId: 'auditorium-row-3',
    rowPathM: [
      { x: 0, y: 0.2 },
      { x: 1.68, y: 0 },
      { x: 3.36, y: 0.2 },
    ],
  } as PlanFurniturePiece);
  expect(parts).toHaveLength(2);
  expect(parts[0].rotation[1]).toBeGreaterThan(0);
  expect(parts[1].rotation[1]).toBeLessThan(0);
  expect(parts[0].position[0]).toBeCloseTo(0.84);
  expect(parts[1].position[0]).toBeCloseTo(2.52);
});

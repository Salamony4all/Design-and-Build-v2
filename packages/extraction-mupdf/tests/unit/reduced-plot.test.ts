import { expect, it } from 'vitest';
import { reducedPlotFactor } from '../../src/reduced-plot';

it('recognizes a reduced drawing only with consistent repeated door evidence', () => {
  expect(reducedPlotFactor(Array(50).fill(440))).toBe(2);
  expect(reducedPlotFactor(Array(50).fill(318))).toBeCloseTo(Math.sqrt(8));
  expect(reducedPlotFactor(Array(12).fill(318))).toBe(1);
  expect(reducedPlotFactor(Array(40).fill(890))).toBe(1);
  expect(reducedPlotFactor([...Array(35).fill(440), ...Array(12).fill(880)])).toBe(1);
  expect(reducedPlotFactor(Array(50).fill(550))).toBe(1);
});

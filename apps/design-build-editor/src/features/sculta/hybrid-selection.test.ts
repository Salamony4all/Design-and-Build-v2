import { expect, it } from 'vitest';
import { preferSemantic } from './hybrid-selection';

const original = {
  verified: true, clashes: 0, omitted: 0, unsupported: 0, items: 4,
  fit: { score: .7, silhouetteIoU: .81, edgeErrorPx: 10 },
};
const candidate = { ...original, fit: { score: .75, silhouetteIoU: .83, edgeErrorPx: 9 } };

it('accepts a closer reconstruction with the same component integrity', () => {
  expect(preferSemantic(original, candidate)).toBe(true);
});
it('rejects missing groups and lost structural integrity', () => {
  for (const regression of [{ verified: false }, { clashes: 1 }, { unsupported: 1 },
    { omitted: 1 }, { items: 1 }, { fit: null }]) {
    expect(preferSemantic(original, { ...candidate, ...regression })).toBe(false);
  }
});
it('requires retained coverage even when more chairs are independently placed', () => {
  const more = { ...candidate, items: 6, fit: { score: .66, silhouetteIoU: .8, edgeErrorPx: 7 } };
  expect(preferSemantic(original, more)).toBe(true);
  expect(preferSemantic(original, { ...more, fit: { ...more.fit, silhouetteIoU: .69 } })).toBe(false);
});

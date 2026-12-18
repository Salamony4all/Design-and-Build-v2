import { describe, expect, it } from 'vitest';
import { estimateScale, parseTitleScales, type ScaleText } from '../../src/scale-detection';

const t = (text: string, x = 50, y = 760): ScaleText => ({ text, x, y, w: text.length * 4, h: 7, size: 7 });
const A3 = [1191, 842] as const;
const MM_PER_PT = 25.4 / 72;

describe('the scale a sheet states for itself', () => {
  it('takes "SCALE = 1:100" over the 1:50 label of a scale bar beside it', () => {
    const texts = [t('12TH FLOOR - PG OFFICE PLAN- FURNITURE LAYOUT'), t('SCALE = 1:100'), t('1:50', 50, 790), t('1:100', 50, 800)];
    const title = parseTitleScales(texts, A3[0], A3[1]);
    expect(title.forThisSheet).toBeCloseTo(100 * MM_PER_PT, 3);
    const est = estimateScale(texts, [], A3[0], A3[1]);
    expect(est?.source).toBe('title-block');
    expect(est?.mmPerPt).toBeCloseTo(100 * MM_PER_PT, 3);
  });

  it('stays undecided when the sheet states two scales', () => {
    const texts = [t('PLAN SCALE 1:50'), t('KEY PLAN SCALE 1:500', 50, 790)];
    expect(parseTitleScales(texts, A3[0], A3[1]).forThisSheet).toBeUndefined();
    expect(estimateScale(texts, [], A3[0], A3[1])).toBeNull();
  });

  it('does not read an imperial "1/8\" = 1\'-0\"" as 1:8', () => {
    const texts = [t('SCALE: 1/8" = 1\'-0"'), t('LEVEL 03 FLOOR PLAN', 50, 790)];
    const title = parseTitleScales(texts, 3024, 2160);
    expect(title.forThisSheet).toBeUndefined();
    expect(title.all.every((v) => v > 20)).toBe(true);
  });

  it('keeps a scale tagged with the sheet size first', () => {
    const texts = [t('SCALE 1:100'), t('1:50 @ A3', 50, 790)];
    expect(parseTitleScales(texts, A3[0], A3[1]).forThisSheet).toBeCloseTo(50 * MM_PER_PT, 3);
  });
});

it('pairs split title fields by position, not content stream order', () => {
  const texts = [t('1/100', 81), t('1/50', 81, 800), t('SCALE:')];
  expect(estimateScale(texts, [], ...A3)?.mmPerPt).toBeCloseTo(100 * MM_PER_PT, 3);
  expect(estimateScale([t('SCALE:'), t('1/50', 81, 800)], [], ...A3)).toBeNull();
});

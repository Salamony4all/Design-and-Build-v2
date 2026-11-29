import { describe, expect, it } from 'vitest';
import { commonLines, markLikely, sheetScore, sheetTitle, suggestSheet, titleRulesOut } from './sheets';

describe('page chooser sheet summary', () => {
  it('takes the printed sheet title that names a plan', () => {
    expect(sheetTitle('A-101\nPROPOSED GROUND FLOOR PLAN\nScale 1:100\nNotes: all dimensions in mm')).toBe('PROPOSED GROUND FLOOR PLAN');
  });
  it('falls back to the longest readable line', () => {
    expect(sheetTitle('xx\nRevision schedule and issue log\nA1')).toBe('Revision schedule and issue log');
  });
  it('raises plans and lowers covers, as the read itself does', () => {
    expect(sheetScore(1000, 'FIRST FLOOR PLAN')).toBe(2500);
    expect(sheetScore(1000, 'COVER SHEET')).toBe(400);
    expect(sheetScore(1000, 'misc')).toBe(1000);
  });
  it('skips lines printed on most sheets (the title block)', () => {
    const texts = ['R1 DETAIL DESIGN SUBMISSION\nGROUND FLOOR PLAN', 'R1 DETAIL DESIGN SUBMISSION\nENLARGED TOILET PLANS', 'R1 DETAIL DESIGN SUBMISSION\nDOOR SCHEDULE'];
    const common = commonLines(texts);
    expect(sheetTitle(texts[0], common)).toBe('GROUND FLOOR PLAN');
  });
  it('suggests the earliest likely plan, not the busiest sheet', () => {
    expect(suggestSheet([true, false, true, true])).toBe(1);
    expect(suggestSheet([false, false, true])).toBe(3);
    expect(suggestSheet([false, false])).toBe(1);
  });
  it('a title naming an elevation, section, schedule or ceiling plan rules the sheet out', () => {
    expect(titleRulesOut('ELEVATION 01 & 02')).toBe(true);
    expect(titleRulesOut('TOILET CEILING PLAN')).toBe(true);
    expect(titleRulesOut('DOOR & WINDOW SCHEDULE')).toBe(true);
    expect(titleRulesOut('GROUND FLOOR PLAN')).toBe(false);
  });
  it('marks sheets with at least 40% of the best score as likely plans', () => {
    expect(markLikely([1000, 450, 100, 0])).toEqual([true, true, false, false]);
    expect(markLikely([0, 0])).toEqual([false, false]);
  });
});

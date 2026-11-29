/**
 * A quick look at every sheet of a drawing set, for the page chooser: a small picture, the
 * sheet's title as printed, and whether it looks like a floor plan. No walls are read, so
 * this answers in a second or two even for a large set.
 */
export interface SheetSummary {
  /** 1-based page number. */
  page: number;
  title: string;
  /** Looks like a floor plan from its text and how much it draws. */
  likely: boolean;
  /** PNG data URL, about 220 px wide. */
  thumbnail: string;
}

const PLAN_WORDS = /\b(floor\s*plan|proposed\s*ground|ground\s*floor|first\s*floor|second\s*floor|layout\s*plan|furniture\s*(?:layout|plan)|ga\s*plan|general\s*arrangement|kitchen|wardrobe|banquette|booth)\b/i;
const NOT_PLAN_WORDS = /\b(cover|title\s*sheet|table\s*of\s*contents|drawing\s*(?:list|register)|general\s*notes|schedule|elevation|section|detail)\b/i;

const cleanLines = (text: string) => String(text || '').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length >= 4 && l.length <= 70 && /[A-Za-z]{3}/.test(l));

/** Lines printed on more than half of the sheets (title block, project name): not a sheet's own title. */
export function commonLines(texts: string[]): Set<string> {
  const counts = new Map<string, number>();
  for (const t of texts) for (const l of new Set(cleanLines(t).map((x) => x.toLowerCase()))) counts.set(l, (counts.get(l) ?? 0) + 1);
  const common = new Set<string>();
  if (texts.length < 3) return common;
  for (const [l, n] of counts) if (n > texts.length / 2) common.add(l);
  return common;
}

/** The sheet's title: the longest line that reads like one, else the first words of the page. */
export function sheetTitle(text: string, common: Set<string> = new Set()): string {
  const lines = cleanLines(text).filter((l) => !common.has(l.toLowerCase()));
  const named = lines.filter((l) => PLAN_WORDS.test(l) || NOT_PLAN_WORDS.test(l) || /\b(plan|layout|level|floor)\b/i.test(l));
  const pick = (named.length ? named : lines).sort((a, b) => b.length - a.length)[0] || '';
  return pick.slice(0, 70);
}

/** How much a sheet draws, raised for plan words and lowered for covers and schedules. */
export function sheetScore(drawingSize: number, text: string): number {
  const boost = PLAN_WORDS.test(text) ? 2.5 : NOT_PLAN_WORDS.test(text) ? 0.4 : 1;
  return drawingSize * boost;
}

/** The sheet to suggest: the earliest likely plan. Drawing sets list the main floor plan before
 *  enlarged plans and details, which often draw more lines (the read's own rule, plan-page.ts). */
export function suggestSheet(likely: boolean[]): number {
  const i = likely.indexOf(true);
  return i >= 0 ? i + 1 : 1;
}

/** A sheet whose own title says it is not a floor plan (elevations, sections, schedules,
 *  details, ceiling and roof plans) is never marked as a likely plan. */
export function titleRulesOut(title: string): boolean {
  return /\b(elevations?|sections?|schedules?|details?|ceiling|rcp|roof\s*plan|site\s*plan)\b/i.test(String(title || ''));
}

/** Pages whose score is at least 40% of the best one's are marked likely. */
export function markLikely(scores: number[]): boolean[] {
  const best = Math.max(0, ...scores);
  return scores.map((s) => best > 0 && s >= 0.4 * best);
}

// features/furniture/furniture-check-note.ts
/**
 * The AI furniture check (extraction route, furniture-ai.ts) in one line for the
 * activity list, and the user's choice to run it, kept in this browser.
 */

export interface FurnitureCheckNoteInput {
  model?: string;
  asked: number;
  answered: number;
  changes: { action: string; from?: string; to?: string; count: number }[];
  skipped?: string;
  partial?: string;
}

const words = (s?: string) => (s ?? 'piece').replace(/-/g, ' ');

/** What the check changed, or why it changed nothing; null when there was nothing to ask. */
export function describeFurnitureCheck(r?: FurnitureCheckNoteInput | null): string | null {
  if (!r || r.skipped === 'nothing to ask') return null;
  if (r.skipped === 'timed out') return 'The AI furniture check took too long, so the furniture keeps the names read from the drawing.';
  if (r.skipped || r.answered === 0) return 'The AI furniture check did not answer, so the furniture keeps the names read from the drawing.';
  const n = r.partial ? r.answered : r.asked;
  const types = `${n} furniture ${n === 1 ? 'type' : 'types'}${r.partial ? ` of ${r.asked}` : ''}`;
  if (!r.changes.length) return `AI checked ${types} and agreed with the names read from the drawing.`;
  const parts = r.changes.slice(0, 5).map((c) =>
    c.action === 'removed'
      ? `${c.count} ${words(c.from)} removed (not furniture)`
      : c.action === 'added'
        ? `${c.count} ${words(c.to)} added`
        : `${c.count} ${words(c.from)} → ${words(c.to)}`,
  );
  const more = r.changes.length > 5 ? `, and ${r.changes.length - 5} more` : '';
  return `AI checked ${types}: ${parts.join(', ')}${more}.`;
}

const PREF_KEY = 'db.furniture-ai-check';

/** Whether the user wants the AI furniture check (on unless turned off). */
export function readFurnitureCheckPref(): boolean {
  try {
    return typeof window === 'undefined' || window.localStorage.getItem(PREF_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeFurnitureCheckPref(on: boolean): void {
  try {
    window.localStorage.setItem(PREF_KEY, on ? 'on' : 'off');
  } catch {
    /* storage unavailable: the choice lasts this visit */
  }
}

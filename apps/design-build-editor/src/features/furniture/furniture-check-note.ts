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
  /** Why the provider refused the key, when it said ('spending cap', 'quota', 'key'). */
  refused?: string;
  /** What the readers had and what stands after both askings, per question. */
  answers?: { was: string | null; label: string | null }[];
}

const words = (s?: string) => (s ?? 'piece').replace(/-/g, ' ');

const KEEP = 'so the furniture keeps the names read from the drawing.';

/** The provider's refusal in the user's terms: what to fix. */
const REFUSED: Record<string, string> = {
  'spending cap': `The AI furniture check was refused: your AI key has reached its spending cap or run out of credit, ${KEEP} Raise the cap with your AI provider to use it.`,
  quota: `The AI furniture check was refused: your AI key is out of quota or rate limited for now, ${KEEP}`,
  key: `The AI furniture check was refused: your AI key was not accepted, ${KEEP}`,
};

/** What the check changed, or why it changed nothing; null when there was nothing to ask. */
export function describeFurnitureCheck(r?: FurnitureCheckNoteInput | null): string | null {
  if (!r || r.skipped === 'nothing to ask') return null;
  if (r.skipped === 'timed out') return `The AI furniture check took too long, ${KEEP}`;
  if (r.skipped || r.answered === 0) return (r.refused && REFUSED[r.refused]) || `The AI furniture check did not answer, ${KEEP}`;
  const n = r.partial ? r.answered : r.asked;
  const types = `${n} furniture ${n === 1 ? 'type' : 'types'}${r.partial ? ` of ${r.asked}` : ''}`;
  if (!r.changes.length) {
    // nothing changed: the model agreed, or doubted some names without being sure enough
    const doubted = (r.answers ?? []).some((a) => a.was && a.label && a.label !== a.was);
    return doubted
      ? `AI checked ${types} and was not sure enough to change any, so the names read from the drawing stand.`
      : `AI checked ${types} and agreed with the names read from the drawing.`;
  }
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

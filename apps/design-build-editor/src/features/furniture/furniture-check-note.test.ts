import { describe, expect, it } from 'vitest';
import { describeFurnitureCheck } from './furniture-check-note';

describe('AI furniture check note', () => {
  it('says nothing when there was nothing to ask', () => {
    expect(describeFurnitureCheck(null)).toBeNull();
    expect(describeFurnitureCheck({ asked: 0, answered: 0, changes: [], skipped: 'nothing to ask' })).toBeNull();
  });

  it('says the drawing names stand when the check timed out or failed', () => {
    expect(describeFurnitureCheck({ asked: 9, answered: 0, changes: [], skipped: 'timed out' })).toMatch(/took too long/);
    expect(describeFurnitureCheck({ asked: 9, answered: 0, changes: [], skipped: 'failed' })).toMatch(/did not answer/);
    expect(describeFurnitureCheck({ asked: 9, answered: 0, changes: [] })).toMatch(/did not answer/);
  });

  it('says what to fix when the provider refused the key', () => {
    expect(describeFurnitureCheck({ asked: 13, answered: 0, changes: [], skipped: 'failed', refused: 'spending cap' })).toBe(
      'The AI furniture check was refused: your AI key has reached its spending cap or run out of credit, so the furniture keeps the names read from the drawing. Raise the cap with your AI provider to use it.',
    );
    expect(describeFurnitureCheck({ asked: 13, answered: 0, changes: [], skipped: 'failed', refused: 'quota' })).toMatch(/out of quota or rate limited/);
    expect(describeFurnitureCheck({ asked: 13, answered: 0, changes: [], skipped: 'failed', refused: 'key' })).toMatch(/key was not accepted/);
    expect(describeFurnitureCheck({ asked: 13, answered: 0, changes: [], skipped: 'failed', refused: 'something new' })).toMatch(/did not answer/);
  });

  it('says the check agreed', () => {
    expect(describeFurnitureCheck({ asked: 1, answered: 1, changes: [] })).toBe('AI checked 1 furniture type and agreed with the names read from the drawing.');
    expect(describeFurnitureCheck({ asked: 2, answered: 2, changes: [], answers: [{ was: 'wc', label: 'wc' }, { was: null, label: 'not-furniture' }] })).toBe(
      'AI checked 2 furniture types and agreed with the names read from the drawing.',
    );
  });

  it('does not call it agreement when the model doubted a name without being sure enough', () => {
    expect(describeFurnitureCheck({ asked: 13, answered: 13, changes: [], answers: [{ was: 'wardrobe', label: 'not-furniture' }, { was: 'sofa', label: 'unsure' }, { was: 'wc', label: 'wc' }] })).toBe(
      'AI checked 13 furniture types and was not sure enough to change any, so the names read from the drawing stand.',
    );
  });

  it('says how many were answered when part of the check went unanswered', () => {
    expect(describeFurnitureCheck({ asked: 29, answered: 9, changes: [], partial: 'timed out' })).toBe('AI checked 9 furniture types of 29 and agreed with the names read from the drawing.');
  });

  it('lists what changed, five at most', () => {
    const note = describeFurnitureCheck({
      asked: 13,
      answered: 13,
      changes: [
        { action: 'renamed', from: 'chair', to: 'sink-unit', count: 2 },
        { action: 'removed', from: 'dining-table', count: 1 },
        { action: 'added', to: 'armchair', count: 1 },
        { action: 'named', from: 'unknown', to: 'credenza', count: 3 },
        { action: 'renamed', from: 'sofa', to: 'armchair', count: 4 },
        { action: 'renamed', from: 'desk', to: 'kitchen-counter', count: 1 },
      ],
    });
    expect(note).toBe('AI checked 13 furniture types: 2 chair → sink unit, 1 dining table removed (not furniture), 1 armchair added, 3 unknown → credenza, 4 sofa → armchair, and 1 more.');
  });
});

it('separates context coverage from partial answers and unchecked items', () => {
  const note = describeFurnitureCheck({
    asked: 9, answered: 6, changes: [], partial: 'failed',
    contextualPieces: 7, roomViews: 2, uncheckedPieces: 3,
  });
  expect(note).toContain('2 context views covering 7 furniture items');
  expect(note).toContain('6 of 9 questions');
  expect(note).toContain('3 left unchecked');
});

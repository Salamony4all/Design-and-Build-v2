import { describe, expect, it } from 'vitest';
import {
  CHECK_LABELS,
  FURNITURE_CHECK_DEFAULTS,
  combineCheckVerdicts,
  emptySpaceRecoveryPrompt,
  findEmptyInkedSpaces,
  SUBTYPE_KIND,
  applyFurnitureCheck,
  checkCropRect,
  furnitureCheckPrompt,
  normalizeCheckLabel,
  parseEmptySpaceRecovery,
  parseFurnitureCheck,
  pickCheckCandidates,
} from '../src/furniture-check';
import { groupFurnitureTypes, type BroadPieceRow, type FurniturePiece } from '../src/furniture-blocks';

// 1 page point = 1 cm on these sheets
const M_PER_PT = 0.01;

const box = (cx: number, cy: number, wM: number, dM: number) => {
  const w = wM / M_PER_PT / 2;
  const d = dM / M_PER_PT / 2;
  return [
    { x: cx - w, y: cy - d },
    { x: cx + w, y: cy - d },
    { x: cx + w, y: cy + d },
    { x: cx - w, y: cy + d },
  ];
};

let n = 0;
function piece(over: Partial<FurniturePiece> & { cx: number; cy: number; w: number; d: number }): FurniturePiece {
  const { cx, cy, w, d, ...rest } = over;
  n++;
  return {
    id: `fp_${n}`,
    typeId: '',
    layer: 'pen',
    family: 'furniture',
    kind: 'table',
    shape: 'rect',
    outline: box(cx, cy, w, d),
    center: { x: cx, y: cy },
    widthM: w,
    depthM: d,
    angle: 0,
    areaM2: w * d,
    heightM: 0.74,
    vectorIds: [`v${n}`],
    metrics: { busy: 1, fill: 1, solidity: 1, circularity: 0.7, corners: 4, bandM: 0.2 },
    sourceMode: 'broad',
    confidence: 0.6,
    ...rest,
  };
}

function row(over: Partial<BroadPieceRow> & { cx: number; cy: number; w: number; d: number; p: number }): BroadPieceRow {
  const { cx, cy, w, d, p, ...rest } = over;
  return {
    center: { x: cx, y: cy },
    outline: box(cx, cy, w, d),
    widthM: w,
    depthM: d,
    angle: 0,
    shape: 'rect',
    vectorIds: [`r${cx}_${cy}`],
    vectorInk: [10],
    pen: 'pen',
    verdict: { p, family: 'furniture', rejected: false } as BroadPieceRow['verdict'],
    kindByFamily: {},
    grammar: false,
    named: false,
    thin: false,
    decision: null,
    ...rest,
  };
}

describe('furniture check: geometry proposes, the model names', () => {
  it('knows the kind of every subtype the readers use', () => {
    expect(SUBTYPE_KIND['bedside-table']).toBe('side-table');
    expect(SUBTYPE_KIND.wc).toBe('sanitary');
    expect(SUBTYPE_KIND['kitchen-counter']).toBe('joinery');
    expect(CHECK_LABELS).toContain('not-furniture');
    expect(CHECK_LABELS).toContain('unsure');
  });

  it('asks once per type (two copies far apart), and about doubted symbols in groups', () => {
    const tables = [0, 1, 2, 3, 4, 5].map((i) => piece({ cx: 100 + i * 300, cy: 100, w: 0.6, d: 0.6, subtype: 'dining-table', room: 'bedroom' }));
    const beds = [0, 1].map((i) => piece({ cx: 100 + i * 300, cy: 600, w: 2, d: 0.9, kind: 'bed', subtype: 'single-bed', confidence: 0.9 }));
    const pieces = [...tables, ...beds];
    groupFurnitureTypes(pieces);
    const dropped = [
      row({ cx: 2000, cy: 100, w: 0.5, d: 0.5, p: 0.4 }),
      row({ cx: 2300, cy: 100, w: 0.51, d: 0.49, p: 0.3 }),
      row({ cx: 2600, cy: 100, w: 1.1, d: 0.05, p: 0.9 }), // too thin to be a piece
      row({ cx: 2900, cy: 100, w: 0.8, d: 0.8, p: 0.1 }), // the model hardly thinks it furniture
    ];
    const cands = pickCheckCandidates(pieces, dropped);
    const kept = cands.filter((c) => c.source === 'kept');
    const doubted = cands.filter((c) => c.source === 'dropped');
    expect(kept).toHaveLength(2);
    // the less sure type with more copies is asked first
    expect(kept[0].subtype).toBe('dining-table');
    expect(kept[0].count).toBe(6);
    expect(kept[0].views).toHaveLength(2);
    expect(kept[0].views[0].center.x).not.toBe(kept[0].views[1].center.x);
    expect(kept[1].views).toHaveLength(1);
    expect(doubted).toHaveLength(1);
    expect(doubted[0].count).toBe(2);
    expect(cands.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
  });

  it('keeps to the most questions one request may carry', () => {
    const pieces = Array.from({ length: 60 }, (_, i) => piece({ cx: i * 300, cy: 0, w: 0.4 + i * 0.1, d: 0.4 }));
    groupFurnitureTypes(pieces);
    const dropped = Array.from({ length: 30 }, (_, i) => row({ cx: i * 300, cy: 900, w: 0.4 + i * 0.1, d: 0.5, p: 0.5 }));
    const cands = pickCheckCandidates(pieces, dropped);
    expect(cands).toHaveLength(FURNITURE_CHECK_DEFAULTS.maxCandidates);
    expect(cands.filter((c) => c.source === 'dropped')).toHaveLength(FURNITURE_CHECK_DEFAULTS.maxDropped);
  });

  it('crops a square with the room around the piece', () => {
    const r = checkCropRect({ outline: box(500, 500, 2, 0.9), center: { x: 500, y: 500 } }, M_PER_PT);
    const sideM = (r[2] - r[0]) * M_PER_PT;
    expect(sideM).toBeCloseTo(4.4, 5); // 2 m + 1.2 m each side
    expect(r[3] - r[1]).toBeCloseTo(r[2] - r[0], 5);
    expect((r[0] + r[2]) / 2).toBeCloseTo(500, 5);
    const small = checkCropRect({ outline: box(0, 0, 0.4, 0.4), center: { x: 0, y: 0 } }, M_PER_PT);
    expect((small[2] - small[0]) * M_PER_PT).toBeCloseTo(2.4, 5);
  });

  it('tells the model the measured size, the copies and the room, not the reader’s guess', () => {
    const pieces = [0, 1, 2].map((i) => piece({ cx: i * 300, cy: 0, w: 0.6, d: 0.6, subtype: 'dining-table', room: 'bedroom', label: 'T "1"' }));
    groupFurnitureTypes(pieces);
    const prompt = furnitureCheckPrompt(pickCheckCandidates(pieces));
    expect(prompt).toContain('c1 (two copies, side by side): 0.60 x 0.60 m, rectangular, 3 copies on the sheet, in a bedroom area, text "T  1 " beside it.');
    expect(prompt).not.toMatch(/guess/);
    const withGuess = furnitureCheckPrompt(pickCheckCandidates(pieces), { guess: true });
    expect(withGuess).toContain("beside it; the reader's guess, often wrong: dining-table.");
    expect(prompt).toContain('text "T  1 " beside it');
    expect(prompt).toContain('"not-furniture"');
  });

  it('changes only what both askings back', () => {
    const pieces = [
      piece({ cx: 0, cy: 0, w: 0.6, d: 0.6, subtype: 'dining-table' }),
      piece({ cx: 300, cy: 0, w: 0.5, d: 0.4, kind: 'seat', subtype: 'chair' }),
      piece({ cx: 600, cy: 0, w: 0.9, d: 0.6, kind: 'storage', subtype: 'wardrobe' }),
      piece({ cx: 900, cy: 0, w: 1.2, d: 0.5, kind: 'storage', subtype: 'credenza' }),
      piece({ cx: 1200, cy: 0, w: 0.3, d: 0.3, kind: 'seat', subtype: 'stool' }),
    ];
    groupFurnitureTypes(pieces);
    const cands = pickCheckCandidates(pieces);
    const id = (p: FurniturePiece) => cands.find((c) => c.pieceIds.includes(p.id))!.id;
    const withGuess = [
      { id: id(pieces[0]), label: 'bedside-table' as const, confidence: 0.9 },
      { id: id(pieces[1]), label: 'basin' as const, confidence: 0.95 },
      { id: id(pieces[2]), label: 'wardrobe' as const, confidence: 0.9 },
      { id: id(pieces[3]), label: 'cabinet' as const, confidence: 0.8 },
    ];
    const blind = [
      { id: id(pieces[0]), label: 'bedside-table' as const, confidence: 0.8 },
      { id: id(pieces[1]), label: 'not-furniture' as const, confidence: 0.9 },
      { id: id(pieces[2]), label: 'cabinet' as const, confidence: 0.95 },
      { id: id(pieces[3]), label: 'shelving' as const, confidence: 0.9 },
      { id: id(pieces[4]), label: 'plant' as const, confidence: 1 },
    ];
    const both = combineCheckVerdicts(cands, withGuess, blind);
    const by = Object.fromEntries(both.map((v) => [v.id, v]));
    expect(by[id(pieces[0])]).toEqual({ id: id(pieces[0]), label: 'bedside-table', confidence: 0.8 }); // same answer: the lower confidence
    expect(by[id(pieces[1])].label).toBe('unsure'); // a basin to one, not furniture to the other
    expect(by[id(pieces[2])].label).toBe('wardrobe'); // one kind, and one of them is the readers' name
    expect(by[id(pieces[3])].label).toBe('unsure'); // two other names of the readers' own kind: no change
    expect(by[id(pieces[4])]).toBeUndefined(); // only one asking answered
    const sofa = [piece({ cx: 0, cy: 0, w: 1.2, d: 0.6, kind: 'sofa', subtype: 'sofa' })];
    const odd = [piece({ cx: 600, cy: 0, w: 1.5, d: 0.8, kind: 'unknown' })];
    groupFurnitureTypes([...sofa, ...odd]);
    const c2 = pickCheckCandidates([...sofa, ...odd]);
    const sid = c2.find((c) => c.pieceIds.includes(sofa[0].id))!.id;
    const oid = c2.find((c) => c.pieceIds.includes(odd[0].id))!.id;
    const both2 = Object.fromEntries(combineCheckVerdicts(
      c2,
      [{ id: sid, label: 'cooking-range', confidence: 0.95 }, { id: oid, label: 'bathtub', confidence: 0.9 }],
      [{ id: sid, label: 'appliance', confidence: 0.9 }, { id: oid, label: 'shower', confidence: 0.9 }],
    ).map((v) => [v.id, v]));
    expect(both2[sid]).toMatchObject({ label: 'cooking-range', confidence: 0.9 }); // both see equipment, not a sofa
    expect(both2[oid].label).toBe('unsure'); // a bathtub to one, a shower to the other
  });

  it('reads the answer leniently: fences, prose, synonyms, percentages, unknown ids', () => {
    const text = 'Here you go:\n```json\n{"items":[{"id":"c1","label":"Toilet","confidence":92},{"id":"c2","label":"bedside table","confidence":0.8},{"id":"c9","label":"wc","confidence":1},{"id":"c1","label":"sofa","confidence":1},{"id":"c3","label":"spaceship"}]}\n```';
    expect(parseFurnitureCheck(text, ['c1', 'c2', 'c3'])).toEqual([
      { id: 'c1', label: 'wc', confidence: 0.92 },
      { id: 'c2', label: 'bedside-table', confidence: 0.8 },
      { id: 'c3', label: 'unsure', confidence: 0.5 },
    ]);
    expect(parseFurnitureCheck('[{"id":"c1","label":"not furniture","confidence":0.9}]', ['c1'])).toEqual([{ id: 'c1', label: 'not-furniture', confidence: 0.9 }]);
    expect(parseFurnitureCheck('no json here', ['c1'])).toEqual([]);
    expect(normalizeCheckLabel('Double Bed')).toBe('double-bed');
  });

  it('renames a type on a confident answer and keeps where and how big each piece is', () => {
    const tables = [0, 1, 2].map((i) => piece({ cx: i * 300, cy: 0, w: 0.55, d: 0.5, subtype: 'dining-table', room: 'bedroom', facing: 1.2 }));
    groupFurnitureTypes(tables);
    const cands = pickCheckCandidates(tables);
    const out = applyFurnitureCheck(tables, cands, [{ id: 'c1', label: 'bedside-table', confidence: 0.9 }], M_PER_PT);
    expect(out.pieces).toHaveLength(3);
    for (const p of out.pieces) {
      expect(p.kind).toBe('side-table');
      expect(p.subtype).toBe('bedside-table');
      expect(p.heightM).toBe(0.5);
      expect(p.aiCheck).toEqual({ label: 'bedside-table', confidence: 0.9, was: 'dining-table' });
    }
    expect(out.pieces[0].center).toEqual(tables[0].center);
    expect(out.pieces[0].widthM).toBe(0.55);
    expect(out.pieces[0].facing).toBe(1.2);
    expect(out.types).toHaveLength(1);
    expect(out.types[0]).toMatchObject({ kind: 'side-table', subtype: 'bedside-table', count: 3 });
    expect(out.changes).toEqual([{ id: 'c1', action: 'renamed', from: 'dining-table', to: 'bedside-table', count: 3, confidence: 0.9 }]);
  });

  it('leaves a type alone on a weak, unsure or agreeing answer', () => {
    const tables = [0, 1].map((i) => piece({ cx: i * 300, cy: 0, w: 0.6, d: 0.6, subtype: 'dining-table' }));
    groupFurnitureTypes(tables);
    const cands = pickCheckCandidates(tables);
    for (const v of [
      { id: 'c1', label: 'coffee-table' as const, confidence: 0.6 },
      { id: 'c1', label: 'unsure' as const, confidence: 0.99 },
      { id: 'c1', label: 'dining-table' as const, confidence: 0.99 },
    ]) {
      const out = applyFurnitureCheck(tables, cands, [v], M_PER_PT);
      expect(out.changes).toEqual([]);
      expect(out.pieces.map((p) => p.subtype)).toEqual(['dining-table', 'dining-table']);
    }
  });

  it('keeps hinged cupboards out of AI review while allowing similar unconfirmed pieces', () => {
    const measured = piece({ cx: 0, cy: 0, w: 0.9, d: 0.6, kind: 'storage', subtype: 'wardrobe', facingBy: 'door-swing' });
    const uncertain = piece({ cx: 300, cy: 0, w: 0.9, d: 0.6, kind: 'storage', subtype: 'wardrobe' });
    const pieces = [measured, uncertain];
    groupFurnitureTypes(pieces);
    const candidates = pickCheckCandidates(pieces);
    expect(candidates.map(c => c.pieceIds)).toEqual([[uncertain.id]]);
    const answer = [{ id: 'c1', label: 'dining-table' as const, confidence: 1 }];
    const result = applyFurnitureCheck(pieces, candidates, answer, M_PER_PT);
    expect(result.pieces.map(p => p.subtype)).toEqual(['wardrobe', 'dining-table']);
    const stale = [{ ...candidates[0]!, pieceIds: [measured.id] }];
    expect(applyFurnitureCheck(pieces, stale, answer, M_PER_PT).changes).toEqual([]);
  });

  it('renames within a kind only on a very sure answer', () => {
    const wardrobes = [0, 1].map((i) => piece({ cx: i * 300, cy: 0, w: 0.9, d: 0.6, kind: 'storage', subtype: 'wardrobe', room: 'bedroom' }));
    groupFurnitureTypes(wardrobes);
    const cands = pickCheckCandidates(wardrobes);
    expect(applyFurnitureCheck(wardrobes, cands, [{ id: 'c1', label: 'cabinet', confidence: 0.85 }], M_PER_PT).changes).toEqual([]);
    expect(applyFurnitureCheck(wardrobes, cands, [{ id: 'c1', label: 'cabinet', confidence: 0.92 }], M_PER_PT).changes[0]).toMatchObject({ action: 'renamed', to: 'cabinet' });
    // another kind needs less
    expect(applyFurnitureCheck(wardrobes, cands, [{ id: 'c1', label: 'desk', confidence: 0.8 }], M_PER_PT).changes[0]).toMatchObject({ action: 'renamed', to: 'desk' });
  });

  it('names an unknown custom item on a fair answer', () => {
    const odd = [piece({ cx: 0, cy: 0, w: 1.2, d: 0.6, kind: 'unknown', customModel: true, confidence: 0.5 })];
    groupFurnitureTypes(odd);
    const out = applyFurnitureCheck(odd, pickCheckCandidates(odd), [{ id: 'c1', label: 'credenza', confidence: 0.65 }], M_PER_PT);
    expect(out.pieces[0]).toMatchObject({ kind: 'storage', subtype: 'credenza', customModel: false, family: 'furniture' });
    expect(out.changes[0].action).toBe('named');
  });

  it('removes what is not furniture only on a sure answer, and never a sure piece', () => {
    const tags = [piece({ cx: 0, cy: 0, w: 0.5, d: 0.3, confidence: 0.55 })];
    const wcs = [piece({ cx: 900, cy: 0, w: 0.7, d: 0.4, kind: 'sanitary', subtype: 'wc', family: 'sanitary', confidence: 0.98 })];
    const layered = [piece({ cx: 1800, cy: 0, w: 1, d: 1, sourceMode: 'layer', confidence: 0.6 })];
    const all = [...tags, ...wcs, ...layered];
    groupFurnitureTypes(all);
    const cands = pickCheckCandidates(all);
    const idOf = (p: FurniturePiece) => cands.find((c) => c.pieceIds.includes(p.id))!.id;
    const out = applyFurnitureCheck(all, cands, [
      { id: idOf(tags[0]), label: 'not-furniture', confidence: 0.9 },
      { id: idOf(wcs[0]), label: 'not-furniture', confidence: 0.99 },
      { id: idOf(layered[0]), label: 'not-furniture', confidence: 0.9 },
    ], M_PER_PT);
    expect(out.pieces.map((p) => p.id)).toEqual([wcs[0].id, layered[0].id]);
    expect(out.changes).toHaveLength(1);
    expect(out.changes[0]).toMatchObject({ action: 'removed', count: 1 });
  });

  it('does not add doubted symbols as built-in parts, screens or plants', () => {
    const dropped = [row({ cx: 0, cy: 0, w: 0.6, d: 0.6, p: 0.5 })];
    const cands = pickCheckCandidates([], dropped);
    for (const label of ['feature-column', 'joinery', 'plant', 'slat-screen'] as const) {
      const out = applyFurnitureCheck([], cands, [{ id: 'c1', label, confidence: 1 }], M_PER_PT);
      expect(out.pieces).toHaveLength(0);
    }
    expect(applyFurnitureCheck([], cands, [{ id: 'c1', label: 'wc', confidence: 1 }], M_PER_PT).pieces).toHaveLength(1);
  });

  it('adds doubted symbols the model names with confidence, not those a kept piece holds', () => {
    const bed = [piece({ cx: 0, cy: 0, w: 2, d: 0.9, kind: 'bed', subtype: 'single-bed', confidence: 0.9 })];
    groupFurnitureTypes(bed);
    const dropped = [
      row({ cx: 1000, cy: 0, w: 0.5, d: 0.5, p: 0.4, label: 'BS' }),
      row({ cx: 1300, cy: 0, w: 0.5, d: 0.5, p: 0.3 }),
      row({ cx: 20, cy: 0, w: 0.5, d: 0.5, p: 0.3 }), // drawn inside the bed
    ];
    const cands = pickCheckCandidates(bed, dropped);
    const doubted = cands.find((c) => c.source === 'dropped')!;
    const weak = applyFurnitureCheck(bed, cands, [{ id: doubted.id, label: 'bedside-table', confidence: 0.7 }], M_PER_PT);
    expect(weak.pieces).toHaveLength(1);
    const out = applyFurnitureCheck(bed, cands, [{ id: doubted.id, label: 'bedside-table', confidence: 0.85 }], M_PER_PT);
    expect(out.pieces).toHaveLength(3);
    const addedPieces = out.pieces.filter((p) => p.aiCheck?.added);
    expect(addedPieces.map((p) => p.id)).toEqual(['fa_1', 'fa_2']);
    expect(addedPieces[0]).toMatchObject({ kind: 'side-table', subtype: 'bedside-table', sourceMode: 'broad', widthM: 0.5, heightM: 0.5, label: 'BS', furnitureP: 0.4 });
    expect(addedPieces[0].areaM2).toBeCloseTo(0.25, 3);
    expect(out.types.find((t) => t.subtype === 'bedside-table')?.count).toBe(2);
    expect(out.changes).toEqual([{ id: doubted.id, action: 'added', to: 'bedside-table', count: 2, confidence: 0.85 }]);
  });

  it('allows visually distinct office/boardroom same-kind renames at 0.80 while keeping generic storage swaps at 0.90', () => {
    const chairs = [piece({ cx: 0, cy: 0, w: 0.72, d: 0.68, kind: 'seat', subtype: 'armchair', room: 'office' })];
    groupFurnitureTypes(chairs);
    const chairCands = pickCheckCandidates(chairs);
    const out = applyFurnitureCheck(chairs, chairCands, [{ id: 'c1', label: 'task-chair', confidence: 0.82 }], M_PER_PT);
    expect(out.pieces[0].subtype).toBe('task-chair');
    expect(out.changes[0]).toMatchObject({ action: 'renamed', from: 'armchair', to: 'task-chair' });
  });

  it('finds empty inked rooms and parses AI Vision normalized recovery boxes into plan-anchored pieces', () => {
    const spaces = [
      { id: 'sp1', label: 'MEETING ROOM-1 (20 Pax)', room: 'meeting' as const, bounds: [100, 100, 900, 500] as [number, number, number, number], areaM2: 32 },
      { id: 'sp2', label: 'SINGLE OFFICE-1', room: 'office' as const, bounds: [1000, 100, 1400, 400] as [number, number, number, number], areaM2: 12 },
      { id: 'sp3', label: 'WC', room: 'wc' as const, bounds: [1500, 100, 1700, 300] as [number, number, number, number], areaM2: 4 },
    ];
    const existing = [piece({ cx: 1200, cy: 250, w: 1.5, d: 0.8, kind: 'desk', subtype: 'desk', room: 'office' })];
    const vectors = Array.from({ length: 30 }, (_, i) => ({
      id: `v_${i}`,
      bounds: [200 + i * 20, 200, 240 + i * 20, 260] as [number, number, number, number],
    }));

    const empty = findEmptyInkedSpaces(spaces, existing, vectors, M_PER_PT);
    expect(empty).toHaveLength(1);
    expect(empty[0]).toMatchObject({ id: 's1', spaceId: 'sp1', room: 'meeting', inkCount: 30 });

    const prompt = emptySpaceRecoveryPrompt(empty, M_PER_PT);
    expect(prompt).toContain('MEETING ROOM-1 (20 Pax)');
    expect(prompt).toContain('s1');

    const json = JSON.stringify({
      items: [
        { spaceId: 's1', label: 'boardroom table', x: 0.12, y: 0.35, w: 0.76, h: 0.25, angleDeg: 0, confidence: 0.92 },
        { spaceId: 's1', label: 'conference chair', x: 0.20, y: 0.18, w: 0.08, h: 0.14, confidence: 0.84 },
        { spaceId: 's1', label: 'meeting-table', x: 0.50, y: 0.50, w: 0.10, h: 0.10, confidence: 0.55 }, // below minConfidence
      ],
    });
    const recovered = parseEmptySpaceRecovery(json, empty, M_PER_PT, existing);
    expect(recovered).toHaveLength(2);
    expect(recovered[0]).toMatchObject({ kind: 'table', subtype: 'meeting-table', room: 'meeting', label: 'MEETING ROOM-1 (20 Pax)' });
    expect(recovered[0].widthM).toBeGreaterThan(6.0);
    expect(recovered[1]).toMatchObject({ kind: 'seat', subtype: 'task-chair', room: 'meeting' });
  });
});

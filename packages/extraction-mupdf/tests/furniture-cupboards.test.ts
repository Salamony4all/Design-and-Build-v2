// Cupboards drawn with their doors (furniture-cupboards.ts): a box against a wall whose
// leaves are hinged on its front, with their swings. Whatever a reader took one for — a
// table (two arcs read as chairs), a basin (an arc read as a bowl) — it is a cupboard, and
// only its box, not the swing in front of it.
import { describe, expect, it } from 'vitest';
import type { MuVector, Vec2 } from '../src/vector-device';
import { cupboardFixes, cupboardsWithDoors } from '../src/furniture-cupboards';
import { detectFurniture } from '../src/furniture-blocks';

// 1 pt = 1 cm: a metre is 100 points.
const M = 100;
let nextId = 0;

/** One stroke per segment, as CAD exports polylines and arcs. */
function line(a: Vec2, b: Vec2): MuVector {
  return {
    id: `c${++nextId}`,
    operation: 'stroke-path',
    commands: [{ op: 'M', ...a }, { op: 'L', ...b }],
    points: [a, b],
    subpaths: [[a, b]],
    bounds: [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)],
    layer: '0',
  };
}

function polyline(pts: Vec2[]): MuVector[] {
  return pts.slice(1).map((p, i) => line(pts[i]!, p));
}

/** A quarter arc round `c` from angle a0 to a1 (radians), as 18 short strokes. */
function arc(c: Vec2, r: number, a0: number, a1: number): MuVector[] {
  const pts = Array.from({ length: 19 }, (_, k) => {
    const a = a0 + ((a1 - a0) * k) / 18;
    return { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) };
  });
  return polyline(pts);
}

/**
 * A pair-door wardrobe w wide and d deep, its back on y = backY, its doors opening up the
 * page (toward smaller y): the box, both leaves drawn open and both swings.
 */
function wardrobe(x: number, backY: number, w: number, d: number, opts: { leaves?: [boolean, boolean] } = {}): MuVector[] {
  const fy = backY - d, r = w / 2;
  const [left, right] = opts.leaves ?? [true, true];
  const out: MuVector[] = [
    ...polyline([{ x, y: fy }, { x: x + w, y: fy }, { x: x + w, y: backY }, { x, y: backY }, { x, y: fy }]),
    // left leaf hinged at the front's left corner, its swing back to the middle
    ...(left ? [line({ x, y: fy }, { x, y: fy - r })] : []),
    ...arc({ x, y: fy }, r, -Math.PI / 2, 0),
    // right leaf hinged at the right corner
    ...(right ? [line({ x: x + w, y: fy }, { x: x + w, y: fy - r })] : []),
    ...arc({ x: x + w, y: fy }, r, -Math.PI / 2, -Math.PI),
  ];
  return out;
}

const wallAt = (y: number, x0: number, x1: number) => ({ a: { x: x0, y }, b: { x: x1, y }, t: 0.12 * M });

describe('cupboards with their doors', () => {
  it('finds a pair-door wardrobe: its box, not its swing', () => {
    const cups = cupboardsWithDoors({ vectors: wardrobe(200, 400, 0.9 * M, 0.6 * M), mPerPt: 0.01, walls: [wallAt(406, 0, 600)] });
    expect(cups).toHaveLength(1);
    expect(cups[0]!.doors).toBe(2);
    expect(cups[0]!.widthM).toBeCloseTo(0.9, 2);
    expect(cups[0]!.depthM).toBeCloseTo(0.6, 1);
    expect(cups[0]!.center.y).toBeCloseTo(370, 0);
  });

  it('takes a pair whose second leaf is drawn as its swing alone', () => {
    const cups = cupboardsWithDoors({ vectors: wardrobe(200, 400, 0.9 * M, 0.6 * M, { leaves: [false, true] }), mPerPt: 0.01 });
    expect(cups).toHaveLength(1);
    expect(cups[0]!.widthM).toBeCloseTo(0.9, 2);
    expect(cups[0]!.doors).toBe(2);
  });

  it('finds no cupboard behind a room door, nor a cupboard-sized door standing in a wall', () => {
    // a 0.9 m door in a wall gap: its leaf is too long for a cupboard
    const room = [line({ x: 100, y: 300 }, { x: 100, y: 210 }), ...arc({ x: 100, y: 300 }, 0.9 * M, -Math.PI / 2, 0), ...polyline([{ x: 190, y: 300 }, { x: 190, y: 360 }])];
    expect(cupboardsWithDoors({ vectors: room, mPerPt: 0.01, walls: [wallAt(300, 0, 100), wallAt(300, 190, 500)] })).toHaveLength(0);
    // a 0.6 m shaft door closing in the wall line, with a "box" behind it (the shaft)
    const shaft = [
      line({ x: 100, y: 300 }, { x: 100, y: 240 }), ...arc({ x: 100, y: 300 }, 0.6 * M, -Math.PI / 2, 0),
      ...polyline([{ x: 100, y: 300 }, { x: 100, y: 350 }, { x: 160, y: 350 }, { x: 160, y: 300 }]),
    ];
    expect(cupboardsWithDoors({ vectors: shaft, mPerPt: 0.01, walls: [wallAt(300, 0, 500)] })).toHaveLength(0);
  });

  it('finds no cupboard in a table with its chairs, nor in a vanity with its bowl', () => {
    const table: MuVector[] = [...polyline([{ x: 200, y: 200 }, { x: 320, y: 200 }, { x: 320, y: 280 }, { x: 200, y: 280 }, { x: 200, y: 200 }])];
    for (const cx of [230, 290]) for (const cy of [185, 295]) table.push(...polyline([{ x: cx - 22, y: cy - 10 }, { x: cx + 22, y: cy - 10 }, { x: cx + 22, y: cy + 10 }, { x: cx - 22, y: cy + 10 }, { x: cx - 22, y: cy - 10 }]));
    expect(cupboardsWithDoors({ vectors: table, mPerPt: 0.01 })).toHaveLength(0);
    // a vanity unit drawn with its doors and a bowl in its top
    const bowl = Array.from({ length: 25 }, (_, k) => ({ x: 245 + 25 * Math.cos((k * Math.PI) / 12), y: 370 + 15 * Math.sin((k * Math.PI) / 12) }));
    const vanity = [...wardrobe(200, 400, 0.9 * M, 0.6 * M), ...polyline(bowl)];
    expect(cupboardsWithDoors({ vectors: vanity, mPerPt: 0.01 })).toHaveLength(0);
  });

  it('settles what a reader took the wardrobe for, but not a chair in front of it or a counter over it', () => {
    const cups = cupboardsWithDoors({ vectors: wardrobe(200, 400, 0.9 * M, 0.6 * M), mPerPt: 0.01 });
    const box = (x0: number, y0: number, x1: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
    const pieces = [
      // the box and its swing, read as one table
      { kind: 'table', subtype: 'dining-table', outline: box(199, 295, 291, 401), center: { x: 245, y: 348 } },
      // a chair standing in the swing
      { kind: 'seat', subtype: 'chair', outline: box(225, 300, 265, 335), center: { x: 245, y: 318 } },
      // a kitchen counter run over it
      { kind: 'joinery', subtype: 'kitchen-counter', outline: box(150, 340, 400, 401), center: { x: 275, y: 370 } },
      // a fridge's door is a cupboard's door too, but a fridge it stays
      { kind: 'storage', outline: box(199, 340, 291, 401), center: { x: 245, y: 370 }, label: 'FRIDGE' },
      // a unit reaching on 0.3 m behind the box: something else with a cupboard drawn in it
      { kind: 'storage', subtype: 'credenza', outline: box(199, 300, 291, 430), center: { x: 245, y: 365 } },
    ];
    const fixes = cupboardFixes(pieces, cups, 0.01);
    expect(fixes.map((f) => f.index)).toEqual([0]);
    expect(fixes[0]!.widthM).toBeCloseTo(0.9, 2);
    expect(fixes[0]!.depthM).toBeCloseTo(0.6, 1);
    expect(Math.min(...fixes[0]!.outline.map((p) => p.y))).toBeCloseTo(340, 0);
  });
});

describe('cupboards in the furniture reading', () => {
  it.each([false, true])('reads wardrobes in a bed unit (mixed layers=%s) as wardrobes, and a plain square at a bed\'s head as its bedside table', mixed => {
    // a 6 m x 3.8 m bed unit: two beds with their heads to the top wall, a bedside square at
    // each, two pair-door wardrobes against the bottom wall
    const x0 = 100, y0 = 100, W = 6 * M, H = 3.8 * M;
    const walls = [wallAt(y0, x0, x0 + W), wallAt(y0 + H, x0, x0 + W), { a: { x: x0, y: y0 }, b: { x: x0, y: y0 + H }, t: 12 }, { a: { x: x0 + W, y: y0 }, b: { x: x0 + W, y: y0 + H }, t: 12 }];
    const vectors: MuVector[] = [];
    const rectLines = (x: number, y: number, w: number, h: number) => polyline([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }, { x, y }]);
    for (const bx of [150, 400]) {
      vectors.push(...rectLines(bx, y0 + 6, 0.9 * M, 1.9 * M), ...rectLines(bx + 10, y0 + 12, 0.7 * M, 0.25 * M)); // bed and pillow
      vectors.push(...rectLines(bx + 0.95 * M, y0 + 6, 0.47 * M, 0.47 * M)); // bedside square
    }
    for (const wx of [200, 450]) vectors.push(...wardrobe(wx, y0 + H - 6, 0.9 * M, 0.6 * M));
    const texts = [{ text: 'G-001', x: 330, y: 330, w: 30, h: 8 }, { text: '6 BED UNIT', x: 320, y: 340, w: 50, h: 8 }];
    if (mixed) vectors.push(...polyline([{ x: 110, y: 330 }, { x: 130, y: 330 }]).map(v => ({ ...v, layer: 'A-FURN' })));
    const res = detectFurniture({ vectors, scaleMmPerPt: 10, texts, walls, within: [80, 80, 720, 500] });
    const wardrobes = res.pieces.filter((p) => p.subtype === 'wardrobe');
    expect(wardrobes).toHaveLength(2);
    for (const w of wardrobes) {
      expect(w.depthM).toBeLessThan(0.7);
      expect(w.facingBy).toBe('door-swing');
      expect(w.facing).toBeCloseTo(-Math.PI / 2, 2);
    }
    expect(res.pieces.some((p) => p.kind === 'table' || p.kind === 'sanitary')).toBe(false);
    expect(res.pieces.filter((p) => p.subtype === 'bedside-table')).toHaveLength(2);
  });
});

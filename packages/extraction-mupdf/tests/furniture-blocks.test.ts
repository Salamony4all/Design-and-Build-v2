import { describe, expect, it } from 'vitest';
import type { MuVector, Vec2 } from '../src/vector-device';
import { classifyPiece, detectFurniture, isFurnitureLayer } from '../src/furniture-blocks';
import { pairedCornerPanels, withoutDeskLinework } from '../src/corner-desk';
import { applyFurnitureCheck, pickCheckCandidates } from '../src/furniture-check';

// 1:100 on paper: mm of building per PDF point
const SCALE = 100 * 25.4 / 72;
const pt = (m: number) => m / (SCALE / 1000);

let nextId = 0;
function vec(commands: MuVector['commands'], layer: string): MuVector {
  const pts: Vec2[] = [];
  for (const c of commands as Array<Record<string, any>>) {
    if (c.op === 'M' || c.op === 'L') pts.push({ x: c.x, y: c.y });
    if (c.op === 'C') pts.push(c.p1, c.p2, c.p3);
  }
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return {
    id: `v${nextId++}`,
    operation: 'stroke-path',
    commands,
    points: pts,
    subpaths: [pts],
    bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    color: [0, 0, 0],
    strokeWidthPt: 0.25,
    layer,
  };
}
const line = (a: Vec2, b: Vec2, layer: string) => vec([{ op: 'M', ...a }, { op: 'L', ...b }], layer);
/** A rectangle drawn as one closed path, in metres from an origin in points. */
function rect(o: Vec2, x: number, y: number, w: number, h: number, layer: string) {
  const p = (dx: number, dy: number) => ({ x: o.x + pt(x + dx), y: o.y + pt(y + dy) });
  const a = p(0, 0), b = p(w, 0), c = p(w, h), d = p(0, h);
  return vec([{ op: 'M', ...a }, { op: 'L', ...b }, { op: 'L', ...c }, { op: 'L', ...d }, { op: 'Z' }], layer);
}
/** A circle as four quarter arcs, each its own path (as CAD exports draw them). */
function circle(c: Vec2, rM: number, layer: string, skipQuarter = -1): MuVector[] {
  const r = pt(rM), k = 0.5523 * r;
  const q = [
    [{ x: c.x + r, y: c.y }, { x: c.x + r, y: c.y + k }, { x: c.x + k, y: c.y + r }, { x: c.x, y: c.y + r }],
    [{ x: c.x, y: c.y + r }, { x: c.x - k, y: c.y + r }, { x: c.x - r, y: c.y + k }, { x: c.x - r, y: c.y }],
    [{ x: c.x - r, y: c.y }, { x: c.x - r, y: c.y - k }, { x: c.x - k, y: c.y - r }, { x: c.x, y: c.y - r }],
    [{ x: c.x, y: c.y - r }, { x: c.x + k, y: c.y - r }, { x: c.x + r, y: c.y - k }, { x: c.x + r, y: c.y }],
  ];
  return q.filter((_, i) => i !== skipQuarter).map(([p0, p1, p2, p3]) => vec([{ op: 'M', ...p0 }, { op: 'C', p1, p2, p3 }], layer));
}
/** A chair 0.5 m square with a seat, a back and arms drawn inside. */
function chair(o: Vec2, x: number, y: number, layer: string): MuVector[] {
  const p = (dx: number, dy: number) => ({ x: o.x + pt(x + dx), y: o.y + pt(y + dy) });
  return [
    rect(o, x, y, 0.5, 0.5, layer),
    rect(o, x + 0.05, y + 0.12, 0.4, 0.33, layer),
    line(p(0, 0.1), p(0.5, 0.1), layer),
    line(p(0.05, 0.1), p(0.05, 0.5), layer),
    line(p(0.45, 0.1), p(0.45, 0.5), layer),
    line(p(0.1, 0.25), p(0.4, 0.25), layer),
  ];
}
/** A three-seat sofa 2.0 × 0.9 m with its back and cushions drawn. */
function sofa(o: Vec2, x: number, y: number, layer: string): MuVector[] {
  const p = (dx: number, dy: number) => ({ x: o.x + pt(x + dx), y: o.y + pt(y + dy) });
  const out = [rect(o, x, y, 2.0, 0.9, layer), line(p(0, 0.2), p(2.0, 0.2), layer)];
  for (let i = 0; i < 3; i++) out.push(rect(o, x + 0.1 + i * 0.6, y + 0.25, 0.6, 0.6, layer));
  return out;
}

const O = { x: 100, y: 100 };

describe('furniture layers', () => {
  it('reads furniture, plant, sanitary and equipment layers but not joinery doors or walls', () => {
    expect(isFurnitureLayer('2D FURNITURE - intérieur')).toBe(true);
    expect(isFurnitureLayer('2D Aménagement - intérieur')).toBe(true);
    expect(isFurnitureLayer('A57 Furniture')).toBe(true);
    expect(isFurnitureLayer('VERDURE ARBRE POOL')).toBe(true);
    expect(isFurnitureLayer('A-WALL')).toBe(false);
    expect(isFurnitureLayer('I-FURN-IDEN')).toBe(false);
    expect(isFurnitureLayer('M-EQPM_IDEN_02')).toBe(false);
    expect(isFurnitureLayer('Residential Furniture')).toBe(true);
    expect(isFurnitureLayer('FURNITURE layout_Office$0$2D Menuiserie - Aluminium')).toBe(false);
    expect(isFurnitureLayer(undefined)).toBe(false);
  });
});

describe('back-to-back benches with chair breaks in the desktop', () => {
  function bench(vertical: boolean, occupied: boolean, pairs = 2) {
    const vectors: MuVector[] = [];
    const p = (u: number, v: number) => ({
      x: O.x + pt(vertical ? v : u), y: O.y + pt(vertical ? u : v),
    });
    const add = (a: Vec2, b: Vec2) => vectors.push(line(a, b, 'I-FURN'));
    for (let i = 0; i < pairs; i++) {
      const u = i * 1.6;
      add(p(u, 0), p(u + 1.6, 0));
      for (const sign of [-1, 1]) {
        const front = sign * 0.8;
        for (const x of [u, u + 1.6]) add(p(x, 0), p(x, front));
        add(p(u, front), p(u + 0.59, front));
        add(p(u + 1.014, front), p(u + 1.6, front));
        if (!occupied) continue;
        const rim = (i: number) => p(u + 0.8 + 0.33 * Math.cos(i * Math.PI / 12),
          sign * (1.06 + 0.3 * Math.sin(i * Math.PI / 12)));
        for (let i = 0; i < 24; i++) add(rim(i), rim(i + 1));
      }
    }
    return vectors;
  }

  it.each([false, true])('keeps the measured run and four seats, vertical = %s', (vertical) => {
    const { pieces } = detectFurniture({ vectors: bench(vertical, true), scaleMmPerPt: SCALE });
    const desks = pieces.filter(p => p.subtype === 'workstation');
    expect(desks).toHaveLength(1);
    expect(desks[0]).toMatchObject({ widthM: 3.2, depthM: 1.6, angle: vertical ? Math.PI / 2 : 0 });
    const seats = pieces.filter(p => p.subtype === 'task-chair');
    expect(seats).toHaveLength(4);
    expect(pieces).toHaveLength(5);
    for (const seat of seats) {
      const axis = vertical ? 'x' : 'y';
      expect(Math.abs(seat.center[axis] - desks[0].center[axis])).toBeGreaterThan(pt(0.8 + seat.depthM / 2));
    }
  });

  it('does not invent chairs at repeated panel lines', () => {
    const { pieces } = detectFurniture({ vectors: bench(false, false), scaleMmPerPt: SCALE });
    expect(pieces.some(p => p.subtype === 'task-chair')).toBe(false);
  });

  it('tiles a longer run with no missing or duplicate chairs', () => {
    const { pieces } = detectFurniture({ vectors: bench(false, true, 5), scaleMmPerPt: SCALE });
    expect(pieces.filter(p => p.subtype === 'workstation').map(p => p.widthM)).toEqual([4.8, 3.2]);
    expect(pieces.filter(p => p.subtype === 'task-chair')).toHaveLength(10);
  });

  it('reads small chair strokes retained separately on dense sheets and respects the viewport', () => {
    const input = { vectors: bench(true, false), benchVectors: bench(true, true), scaleMmPerPt: SCALE };
    expect(detectFurniture(input).pieces.filter(p => p.subtype === 'task-chair')).toHaveLength(4);
    expect(detectFurniture({ ...input, within: [0, 0, 40, 40] }).pieces).toHaveLength(0);
  });
});

describe('detectFurniture', () => {
  it.each([1, -1])('reads two closed panels as one rotated private-office L, hand %s', hand => {
    const toPage = (x: number, y: number) => ({
      x: O.x + pt(hand * x * Math.cos(0.69) - y * Math.sin(0.69)),
      y: O.y + pt(hand * x * Math.sin(0.69) + y * Math.cos(0.69)),
    });
    const panel = (points: number[][]) => vec(points.map(([x, y], i) => ({
      op: i ? 'L' : 'M', ...toPage(x, y),
    })), 'TABLE');
    const main = panel([[1.8, 0], [0, 0], [0, 0.8], [1.8, 0.8], [1.8, 0]]);
    const wing = panel([[0, 0], [0.5, 0], [0.5, -0.83], [0, -0.83], [0, 0]]);
    const table = [main, wing];
    const vectors = [...table, ...chair(toPage(0.96, -0.42), -0.25, -0.25, 'FURN1')];
    const input = { vectors, scaleMmPerPt: SCALE, texts: [{text:'SINGLE OFFICE', ...toPage(0.9, 2), w:1, h:1}] };
    const {pieces} = detectFurniture(input);
    const tops = pieces.filter(p => p.kind === 'desk' && p.shape === 'l-shape');
    expect(tops).toHaveLength(1);
    expect(tops[0]).toMatchObject({vectorIds: table.map(v => v.id), widthM: 1.8, depthM: 1.63, areaM2: 1.855, customModel: true});
    expect(tops[0].outline).toHaveLength(6);
    expect(tops[0].outline).toContainEqual(toPage(0.5, 0));
    const cands = pickCheckCandidates(tops);
    const result = applyFurnitureCheck(tops, cands, cands.map(c => ({id:c.id, label:'sofa', confidence:1})), SCALE/1000);
    expect(result.pieces[0].subtype).toBe('desk');
    const missing = (v: MuVector[]) => detectFurniture({...input, vectors:v}).pieces.some(p => p.kind === 'desk' && p.shape === 'l-shape');
    expect(missing(table)).toBe(false);
    expect(missing([{...main,layer:'A-WALL'}, ...vectors.slice(1)])).toBe(false);
    const acrossWall = detectFurniture({...input, walls:[{a:toPage(-1,0.4), b:toPage(3,0.4), t:pt(0.1)}]});
    expect(acrossWall.pieces.some(p => p.kind === 'desk' && p.shape === 'l-shape')).toBe(false);
    const claimed = detectFurniture({...input, claimedVectorIds:[wing.id+':s0']});
    expect(claimed.pieces.some(p => p.kind === 'desk' && p.shape === 'l-shape')).toBe(false);
  });
  it('keeps coincident walls, rejects disjoint or overlapping panels and removes only ink on the verified worktop', () => {
    const top = rect(O, 0, 0, 1.8, 0.8, 'TABLE');
    const wing = rect(O, 0, -0.83, 0.5, 0.83, 'TABLE');
    const inside = rect(O, 0.1, -0.7, 0.3, 0.23, 'TABLE');
    const wall = {...wing, id: 'wall', layer: 'A-WALL'};
    const outside = rect(O, 0.8, -0.7, 0.3, 0.23, 'TABLE');
    expect(withoutDeskLinework([top,wing,inside,wall,outside],SCALE/1000)).toEqual([wall,outside]);
    for (const other of [rect(O,0,-0.9,0.5,0.83,'TABLE'), rect(O,0,0,0.5,0.7,'TABLE'), wall, {...wing, dashes:[1,2]}]) {
      expect([...pairedCornerPanels([top,other],SCALE/1000)]).toHaveLength(0);
    }
  });
  it.each([1, -1])('recovers the full worktop of a labelled corner desk with handedness %s', (hand) => {
    const commands = [[0, 0], [1.8, 0], [1.8, 0.6], [0.63, 0.6], [0.6, 0.63], [0.6, 1.55], [0, 1.55]].map(([x,y], i) => ({
      op: i === 0 ? 'M' : 'L', x: O.x + pt(x * hand), y: O.y + pt(y),
    }));
    const top = vec([...commands, {op: 'Z'}], 'A-FURN-DESK');
    const r = detectFurniture({ vectors: [top], scaleMmPerPt: SCALE });
    expect(r.pieces).toHaveLength(1);
    expect(r.pieces[0]).toMatchObject({kind:'desk', shape:'l-shape', customModel:true, vectorIds:[top.id], widthM:1.8, depthM:1.55});
    expect(r.pieces[0].outline).toEqual(top.points);
  });
  it('joins six line entities into one corner worktop and ignores a door layer', () => {
    const points = [[0,0],[1.8,0],[1.8,0.6],[0.6,0.6],[0.6,1.55],[0,1.55]]
      .map(([x,y]) => ({x:O.x+pt(x),y:O.y+pt(y)}));
    const draw = (layer: string) => points.map((a,i) => line(a,points[(i+1)%points.length],layer)).reverse();
    const vectors = draw('A-FURN-DESK');
    const r = detectFurniture({ vectors, scaleMmPerPt: SCALE });
    expect(r.pieces).toHaveLength(1);
    expect(r.pieces[0]).toMatchObject({kind:'desk',shape:'l-shape',customModel:true});
    expect(new Set(r.pieces[0].vectorIds)).toEqual(new Set(vectors.map(v=>v.id)));
    expect(detectFurniture({ vectors:draw('A-DOOR'), scaleMmPerPt: SCALE }).pieces).toHaveLength(0);
  });
  it('splits chairs from the round table they are pulled up to', () => {
    const c = { x: O.x + pt(2), y: O.y + pt(2) };
    // the top is trimmed where a chair is drawn over it (one quarter missing)
    const vectors = [
      ...circle(c, 0.5, 'A-FURN', 0),
      ...chair(O, 2 - 0.25, 2 + 0.35, 'A-FURN'),
      ...chair(O, 2 - 0.25, 2 - 0.85, 'A-FURN'),
    ];
    const r = detectFurniture({ vectors, scaleMmPerPt: SCALE });
    const kinds = r.pieces.map((p) => p.kind).sort();
    expect(kinds).toEqual(['seat', 'seat', 'table']);
    const table = r.pieces.find((p) => p.kind === 'table')!;
    expect(table.widthM).toBeCloseTo(1.0, 1);
    expect(r.types.find((t) => t.kind === 'seat')?.count).toBe(2);
  });

  it('sets a rug aside so the sofa on it stays a sofa', () => {
    const vectors = [...circle({ x: O.x + pt(3), y: O.y + pt(3) }, 1.3, 'A-FURN'), ...sofa(O, 2, 1.8, 'A-FURN')];
    const r = detectFurniture({ vectors, scaleMmPerPt: SCALE });
    expect(r.pieces).toHaveLength(1);
    expect(r.pieces[0].kind).toBe('sofa');
    expect(r.pieces[0].widthM).toBeCloseTo(2.0, 1);
    expect(r.pieces[0].depthM).toBeCloseTo(0.9, 1);
  });

  it('ignores the same drawing on wall and door layers', () => {
    const vectors = [...chair(O, 1, 1, 'A-WALL'), ...chair(O, 3, 1, 'Menuiserie - Bois'), ...chair(O, 5, 1, '2-SPS-RCN')];
    expect(detectFurniture({ vectors, scaleMmPerPt: SCALE }).pieces).toHaveLength(0);
  });

  it('counts identical pieces as one type, and keeps only what lies in the building', () => {
    const vectors = [0, 1, 2, 5].flatMap((i) => chair(O, 1 + i * 1.5, 1, 'A57 Furniture'));
    const within: [number, number, number, number] = [O.x, O.y, O.x + pt(6), O.y + pt(3)];
    const r = detectFurniture({ vectors, scaleMmPerPt: SCALE, within });
    expect(r.types).toHaveLength(1);
    expect(r.types[0]).toMatchObject({ kind: 'seat', count: 3 });
  });
});

describe('classifyPiece', () => {
  const base = { family: 'furniture' as const, shape: 'rect' as const, widthM: 1.4, depthM: 0.3, busy: 1, circularity: 0.5, bandM: 0.25, fill: 0.9 };
  it('reads a screen from its label', () => {
    expect(classifyPiece({ ...base, label: 'TV 65"' })).toBe('screen');
  });
  it('drops single lines and thin arcs', () => {
    expect(classifyPiece({ ...base, depthM: 0.05, bandM: 0.05 })).toBeNull();
  });
  it('takes the kind of plant, sanitary and equipment layers', () => {
    expect(classifyPiece({ ...base, family: 'plant' })).toBe('plant');
    expect(classifyPiece({ ...base, family: 'sanitary' })).toBe('sanitary');
    expect(classifyPiece({ ...base, family: 'equipment' })).toBe('equipment');
  });
  it('tells a round chair from a round table by its drawing', () => {
    expect(classifyPiece({ ...base, shape: 'round', widthM: 0.85, depthM: 0.82, busy: 6, circularity: 1, bandM: 0.44 })).toBe('seat');
    expect(classifyPiece({ ...base, shape: 'round', widthM: 1.0, depthM: 1.0, busy: 1, circularity: 1, bandM: 0.5 })).toBe('table');
  });
  it('reads a long cushioned band as a sofa', () => {
    expect(classifyPiece({ ...base, shape: 'curved', widthM: 3.9, depthM: 1.4, busy: 1.45, bandM: 0.66, fill: 0.55 })).toBe('sofa');
  });
});

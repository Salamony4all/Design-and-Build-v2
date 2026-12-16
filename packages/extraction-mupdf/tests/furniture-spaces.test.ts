import { describe, expect, it } from 'vitest';
import type { MuVector, Vec2 } from '../src/vector-device';
import { closedFurnitureRooms, openFurnitureZones, readSpaceFurniture, spaceLabels, type SpaceInput } from '../src/furniture-spaces';
import { detectFurniture } from '../src/furniture-blocks';

// 1 pt = 1 cm: a metre is 100 points.
const M = 100;
let nextId = 0;

function vec(points: Vec2[], opts: { closed?: boolean; layer?: string } = {}): MuVector {
  const commands: MuVector['commands'] = [{ op: 'M', ...points[0] }, ...points.slice(1).map((p) => ({ op: 'L', ...p }))];
  if (opts.closed) commands.push({ op: 'Z' });
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  return {
    id: `t${++nextId}`,
    operation: 'stroke-path',
    commands,
    points,
    subpaths: [points],
    bounds: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
    layer: opts.layer ?? '0',
  };
}

const rect = (x: number, y: number, w: number, h: number) => vec([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], { closed: true });

/** A rectangle with rounded corners: four lines and four corner arcs. */
function rounded(x: number, y: number, w: number, h: number, r: number): MuVector {
  const k = 0.5523 * r;
  const commands: MuVector['commands'] = [
    { op: 'M', x: x + r, y },
    { op: 'L', x: x + w - r, y },
    { op: 'C', p1: { x: x + w - r + k, y }, p2: { x: x + w, y: y + r - k }, p3: { x: x + w, y: y + r } },
    { op: 'L', x: x + w, y: y + h - r },
    { op: 'C', p1: { x: x + w, y: y + h - r + k }, p2: { x: x + w - r + k, y: y + h }, p3: { x: x + w - r, y: y + h } },
    { op: 'L', x: x + r, y: y + h },
    { op: 'C', p1: { x: x + r - k, y: y + h }, p2: { x, y: y + h - r + k }, p3: { x, y: y + h - r } },
    { op: 'L', x, y: y + r },
    { op: 'C', p1: { x, y: y + r - k }, p2: { x: x + r - k, y }, p3: { x: x + r, y } },
    { op: 'Z' },
  ];
  return { id: `t${++nextId}`, operation: 'stroke-path', commands, points: [], subpaths: [], bounds: [x, y, x + w, y + h], layer: '0' };
}

/** A chair seen from above: a rounded seat and a curved back. */
function chair(cx: number, cy: number): MuVector[] {
  const s = 0.48 * M;
  const seat = rounded(cx - s / 2, cy - s / 2, s, s, 0.08 * M);
  const back = rounded(cx - s / 2, cy - s / 2 - 0.08 * M, s, 0.07 * M, 0.03 * M);
  return [seat, back];
}

/** Walls round a room (centrelines, 12 cm thick), as the wall reader gives them. */
function roomWalls(x: number, y: number, w: number, h: number) {
  const t = 0.12 * M;
  return [
    { a: { x, y }, b: { x: x + w, y }, t },
    { a: { x: x + w, y }, b: { x: x + w, y: y + h }, t },
    { a: { x: x + w, y: y + h }, b: { x, y: y + h }, t },
    { a: { x, y: y + h }, b: { x, y }, t },
  ];
}

const text = (s: string, x: number, y: number) => ({ text: s, x, y, w: s.length * 0.12 * M, h: 0.2 * M });

function input(over: Partial<SpaceInput>): SpaceInput {
  return { vectors: [], texts: [], walls: [], mPerPt: 0.01, ...over };
}

describe('space labels', () => {
  it('joins a name written on two lines', () => {
    const p = spaceLabels([text('MEETING', 100, 100), text('AREA', 110, 121)], null);
    expect(p.map((x) => x.text)).toContain('MEETING AREA');
  });
});

describe('space-first reading', () => {
  it('reads desks and task chairs in a WORKSTATIONS space', () => {
    const vectors: MuVector[] = [];
    // two desks side by side, each with a screen and keyboard drawn on it, a chair at each
    for (const x of [200, 340]) {
      vectors.push(rect(x, 300, 1.4 * M, 0.7 * M));
      vectors.push(rect(x + 40, 330, 0.5 * M, 0.06 * M), rect(x + 50, 345, 0.4 * M, 0.12 * M));
      vectors.push(...chair(x + 70, 300 + 0.7 * M + 0.35 * M));
    }
    const out = readSpaceFurniture(input({ vectors, texts: [text('WORKSTATIONS', 300, 520)], walls: roomWalls(100, 200, 6 * M, 4 * M) }));
    expect(out.spaces.map((s) => s.label)).toEqual(['WORKSTATIONS']);
    const desks = out.pieces.filter((p) => p.kind === 'desk');
    expect(desks).toHaveLength(2);
    expect(desks.every((d) => d.subtype === 'workstation' && Math.abs(d.widthM - 1.4) < 0.03 && Math.abs(d.depthM - 0.7) < 0.03)).toBe(true);
    expect(out.pieces.filter((p) => p.subtype === 'task-chair')).toHaveLength(2);
  });

  it('reads the rounded table of a meeting room and keeps the chairs round it as chairs', () => {
    const vectors: MuVector[] = [rounded(250, 300, 2.4 * M, 1.0 * M, 0.15 * M)];
    const chairs: [number, number][] = [];
    for (const x of [300, 370, 440]) { chairs.push([x, 300 - 30], [x, 400 + 30]); }
    for (const [x, y] of chairs) vectors.push(...chair(x, y));
    const out = readSpaceFurniture(input({ vectors, texts: [text('MEETING', 300, 520), text('ROOM', 310, 541)], walls: roomWalls(100, 150, 6 * M, 4.5 * M) }));
    const tables = out.pieces.filter((p) => p.kind === 'table');
    expect(tables).toHaveLength(1);
    expect(tables[0].subtype).toBe('meeting-table');
    expect(tables[0].widthM).toBeGreaterThan(2.3);
    expect(tables[0].depthM).toBeGreaterThan(0.95);
    expect(out.pieces.filter((p) => p.kind === 'seat')).toHaveLength(6);
  });

  it('turns chair-sized "tables" found round a meeting table into chairs', () => {
    const table = rounded(250, 300, 2.4 * M, 1.0 * M, 0.15 * M);
    const existing = [300, 370, 440].map((x) => ({ kind: 'table', subtype: 'meeting-table', outline: [{ x: x - 30, y: 240 }, { x: x + 30, y: 240 }, { x: x + 30, y: 296 }, { x: x - 30, y: 296 }], center: { x, y: 268 }, widthM: 0.6, depthM: 0.56 }));
    const out = readSpaceFurniture(input({ vectors: [table], existing, texts: [text('MEETING ROOM', 300, 520)], walls: roomWalls(100, 150, 6 * M, 4.5 * M) }));
    expect(out.pieces.filter((p) => p.subtype === 'meeting-table')).toHaveLength(1);
    expect(out.fixes).toHaveLength(3);
    expect(out.fixes.every((f) => f.kind === 'seat')).toBe(true);
  });

  it('reads a kitchenette counter drawn as one line along the wall, with its sink', () => {
    const vectors: MuVector[] = [
      // the counter's front, 0.6 m off the left wall's face, its ends left to the walls
      vec([{ x: 106 + 0.6 * M, y: 210 }, { x: 106 + 0.6 * M, y: 210 + 2.4 * M }]),
      // a sink: a rounded bowl with its drain
      rounded(115, 300, 0.4 * M, 0.38 * M, 0.06 * M),
      rounded(132, 316, 0.06 * M, 0.06 * M, 0.03 * M),
    ];
    const out = readSpaceFurniture(input({ vectors, texts: [text('KITCHENETTE', 112, 380)], walls: roomWalls(100, 200, 1.6 * M, 3.2 * M) }));
    const counters = out.pieces.filter((p) => p.subtype === 'kitchen-counter');
    expect(counters).toHaveLength(1);
    expect(counters[0].depthM).toBeGreaterThan(0.5);
    expect(counters[0].depthM).toBeLessThan(0.7);
    expect(counters[0].widthM).toBeGreaterThan(2.3);
    expect(counters[0].subParts?.some((s) => s.role === 'cutout')).toBe(true);
  });

  it('takes no table from a ceiling-tile grid', () => {
    const vectors: MuVector[] = [rect(250, 300, 1.2 * M, 1.2 * M)];
    for (let k = 1; k < 10; k++) {
      vectors.push(vec([{ x: 250 + k * 12, y: 300 }, { x: 250 + k * 12, y: 420 }]));
      vectors.push(vec([{ x: 250, y: 300 + k * 12 }, { x: 370, y: 300 + k * 12 }]));
    }
    for (const [x, y] of [[310, 270], [310, 450]] as const) vectors.push(...chair(x, y));
    const out = readSpaceFurniture(input({ vectors, texts: [text('MEETING ROOM', 300, 520)], walls: roomWalls(100, 150, 6 * M, 4.5 * M) }));
    expect(out.pieces.filter((p) => p.kind === 'table')).toHaveLength(0);
  });

  it('reads nothing where no space is named', () => {
    const vectors: MuVector[] = [rect(200, 300, 1.4 * M, 0.7 * M), ...chair(270, 400)];
    const out = readSpaceFurniture(input({ vectors, walls: roomWalls(100, 200, 6 * M, 4 * M) }));
    expect(out.pieces).toHaveLength(0);
  });

  it('adds what it reads to the furniture reader in auto mode only', () => {
    const vectors: MuVector[] = [];
    for (const x of [200, 340]) {
      vectors.push(rect(x, 300, 1.4 * M, 0.7 * M), rect(x + 40, 330, 0.5 * M, 0.06 * M), rect(x + 50, 345, 0.4 * M, 0.12 * M));
      vectors.push(...chair(x + 70, 300 + 0.7 * M + 0.35 * M));
    }
    const base = { vectors, scaleMmPerPt: 10, texts: [text('WORKSTATIONS', 300, 520)], walls: roomWalls(100, 200, 6 * M, 4 * M), within: [80, 180, 720, 620] as [number, number, number, number] };
    const auto = detectFurniture(base);
    const off = detectFurniture({ ...base, spaces: false });
    expect(auto.pieces.filter((p) => p.subtype === 'workstation').length).toBe(2);
    expect(auto.diagnostics.spaces?.found).toBe(1);
    expect(off.pieces.filter((p) => p.subtype === 'workstation').length).toBe(0);
  });
});

describe('chair-sized tables in a meeting room', () => {
  it('names a 0.7 m square "table" in a meeting room a chair', async () => {
    const { classifySymbol } = await import('../src/furniture-symbols');
    const base = { family: 'furniture' as const, shape: 'rect' as const, widthM: 0.7, depthM: 0.64, busy: 1.5, circularity: 0.7, bandM: 0.3, fill: 0.9, solidity: 0.95, corners: 4, baseKind: 'table' as const };
    expect(classifySymbol({ ...base, room: 'meeting' })?.kind).toBe('seat');
    expect(classifySymbol({ ...base, room: 'meeting', widthM: 2.4, depthM: 1.0 })?.subtype).toBe('meeting-table');
    expect(classifySymbol({ ...base, room: 'dining' })?.kind).toBe('table');
  });
});

describe('space reading of residential and workspace plans (Aquinex set)', () => {
  /** A chair drawn with straight lines only (a polygonal back, the seat half under the top). */
  function polyChair(cx: number, cy: number, facingDown: boolean): MuVector[] {
    const s = facingDown ? 1 : -1, w = 0.5 * M;
    const back = vec([
      { x: cx - w / 2, y: cy }, { x: cx - w / 2 + 4, y: cy - s * 10 }, { x: cx - 10, y: cy - s * 14 }, { x: cx, y: cy - s * 15 },
      { x: cx + 10, y: cy - s * 14 }, { x: cx + w / 2 - 4, y: cy - s * 10 }, { x: cx + w / 2, y: cy },
    ]);
    const seat = rect(cx - 22, facingDown ? cy : cy - 14, 44, 14);
    const weave = [0, 1, 2, 3].map((k) => vec([{ x: cx - 18 + k * 12, y: cy + (facingDown ? 2 : -12) }, { x: cx - 14 + k * 12, y: cy + (facingDown ? 12 : -2) }]));
    return [back, seat, ...weave];
  }

  it('names spaces by their labels: guest rooms, security rooms, common rooms, mess halls, prep rooms', async () => {
    const { roomOfSpace } = await import('../src/furniture-spaces');
    expect(roomOfSpace('G-001 ROOM')).toBe('bedroom');
    expect(roomOfSpace('ROOM 3800X4000')).toBe('bedroom');
    expect(roomOfSpace('G-001 SECURITY ROOM')).toBe('office');
    expect(roomOfSpace('G-009 COMMON ROOM')).toBe('lounge');
    expect(roomOfSpace('MESS HALL')).toBe('dining');
    expect(roomOfSpace('G-034 VEG PREP')).toBe('commercial-kitchen');
    expect(roomOfSpace('SERVER ROOM')).toBeNull();
  });

  it('does not take a sink\'s double line or a hob for a wall, but keeps a door nib', async () => {
    const { furnitureMadeWalls } = await import('../src/furniture-spaces');
    const wall = { a: { x: 0, y: 0 }, b: { x: 400, y: 0 }, t: 20 };
    const nib = { a: { x: 500, y: 0 }, b: { x: 530, y: 0 }, t: 20 }; // 0.3 m on past a door
    const sinkEdge = { a: { x: 100, y: 50 }, b: { x: 214, y: 50 }, t: 5 }; // 5 cm "wall", 1.14 m long
    const hob = { a: { x: 300, y: 60 }, b: { x: 368, y: 60 }, t: 43 }; // 0.68 m long, 0.43 m thick
    const made = furnitureMadeWalls([wall, nib, sinkEdge, hob], 0.01);
    expect(made.has(sinkEdge)).toBe(true);
    expect(made.has(hob)).toBe(true);
    expect(made.has(nib)).toBe(false);
    expect(made.has(wall)).toBe(false);
  });

  it('takes a bare "wall" in a hatched drawing for the furniture it is (a breakfast bar)', async () => {
    const { unmarkedWalls } = await import('../src/furniture-spaces');
    const walls = [
      { a: { x: 0, y: 0 }, b: { x: 600, y: 0 }, t: 20 }, { a: { x: 600, y: 0 }, b: { x: 600, y: 500 }, t: 20 },
      { a: { x: 600, y: 500 }, b: { x: 0, y: 500 }, t: 20 }, { a: { x: 0, y: 500 }, b: { x: 0, y: 0 }, t: 20 },
      { a: { x: 300, y: 0 }, b: { x: 300, y: 500 }, t: 20 }, { a: { x: 0, y: 250 }, b: { x: 300, y: 250 }, t: 20 },
    ];
    const bar = { a: { x: 320, y: 300 }, b: { x: 560, y: 300 }, t: 50 };
    // section hatch: 45° strokes across every wall
    const vectors: MuVector[] = [];
    for (const w of walls) {
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), ux = (w.b.x - w.a.x) / L, uy = (w.b.y - w.a.y) / L;
      for (let u = 15; u < L - 15; u += 15) {
        const c = { x: w.a.x + ux * u, y: w.a.y + uy * u };
        vectors.push(vec([{ x: c.x - 7, y: c.y - 7 }, { x: c.x + 7, y: c.y + 7 }]));
      }
    }
    const out = unmarkedWalls([...walls, bar], vectors, 0.01);
    expect(out.has(bar)).toBe(true);
    expect(walls.some((w) => out.has(w))).toBe(false);
  });

  it('reads a dining table with chairs drawn as polylines, half under the top', () => {
    const vectors: MuVector[] = [rect(250, 300, 1.47 * M, 1.0 * M)];
    for (const x of [285, 350]) { vectors.push(...polyChair(x, 300 - 12, true), ...polyChair(x, 400 + 12, false)); }
    const out = readSpaceFurniture(input({ vectors, texts: [text('G-009 KITCHEN / DINING', 260, 470)], walls: roomWalls(150, 150, 4 * M, 4 * M) }));
    const tables = out.pieces.filter((p) => p.kind === 'table');
    expect(tables).toHaveLength(1);
    expect(tables[0].subtype).toBe('dining-table');
    expect(out.pieces.filter((p) => p.subtype === 'dining-chair').length).toBeGreaterThanOrEqual(4);
  });

  it('reads a desk drawn as one line along a wall, with the chairs other readers called side tables', () => {
    // the security counter: its front 0.7 m off the left wall; two chairs in front of it
    const vectors: MuVector[] = [vec([{ x: 106 + 0.7 * M, y: 210 }, { x: 106 + 0.7 * M, y: 210 + 3.4 * M }])];
    const sq = (x: number, y: number) => [{ x, y }, { x: x + 55, y }, { x: x + 55, y: y + 60 }, { x, y: y + 60 }];
    // the chairs as drawn: a rounded seat and arms
    for (const y of [260, 420]) vectors.push(rounded(106 + 0.75 * M + 5, y + 5, 45, 50, 10), rounded(106 + 0.75 * M, y, 8, 60, 4), rounded(106 + 0.75 * M + 47, y, 8, 60, 4));
    const existing = [260, 420].map((y) => ({ kind: 'side-table', subtype: 'side-table', outline: sq(106 + 0.75 * M, y), center: { x: 106 + 0.75 * M + 27, y: y + 30 }, widthM: 0.6, depthM: 0.55 }));
    const out = readSpaceFurniture(input({ vectors, existing, texts: [text('G-001', 300, 380), text('SECURITY ROOM', 280, 401)], walls: roomWalls(100, 200, 2.6 * M, 3.6 * M) }));
    const desks = out.pieces.filter((p) => p.kind === 'desk');
    expect(desks).toHaveLength(1);
    expect(desks[0].widthM).toBeGreaterThan(3.2);
    expect(out.fixes.filter((f) => f.subtype === 'task-chair')).toHaveLength(2);
  });

  it('takes in the sink another reader named a desk when it reads the counter round it', () => {
    const vectors: MuVector[] = [
      // the counter along the top wall: its end and front
      vec([{ x: 150, y: 206 }, { x: 150, y: 206 + 0.6 * M }, { x: 450, y: 206 + 0.6 * M }]),
      // a sink drawn with polylines: a bowl with chamfered corners and a polygon drain
      vec([{ x: 205, y: 216 }, { x: 240, y: 216 }, { x: 245, y: 221 }, { x: 245, y: 251 }, { x: 240, y: 256 }, { x: 205, y: 256 }, { x: 200, y: 251 }, { x: 200, y: 221 }], { closed: true }),
      vec([{ x: 222, y: 233 }, { x: 225, y: 234 }, { x: 226, y: 237 }, { x: 225, y: 240 }, { x: 222, y: 241 }, { x: 219, y: 240 }, { x: 218, y: 237 }, { x: 219, y: 234 }], { closed: true }),
    ];
    const existing = [{ kind: 'desk', subtype: 'desk', outline: [{ x: 198, y: 214 }, { x: 247, y: 214 }, { x: 247, y: 258 }, { x: 198, y: 258 }], center: { x: 222, y: 236 }, widthM: 0.49, depthM: 0.44, broad: true }];
    const out = readSpaceFurniture(input({ vectors, existing, texts: [text('KITCHEN', 280, 420)], walls: roomWalls(100, 200, 3.6 * M, 3.0 * M) }));
    const counters = out.pieces.filter((p) => p.subtype === 'kitchen-counter');
    expect(counters).toHaveLength(1);
    expect(out.removes).toEqual([0]);
    expect(counters[0].subParts?.some((s) => s.role === 'cutout')).toBe(true);
  });

  it('corrects a coffee table, a side table with a lamp and a bed that other readers misnamed', () => {
    const sq = (x: number, y: number, w: number, d: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }];
    // a living room: a sofa against the top wall, a lamp table beside it, a plain coffee table in front
    const lamp: MuVector[] = [rect(380, 212, 50, 50)];
    const ring = (cx: number, cy: number, r: number) => vec(Array.from({ length: 12 }, (_, k) => ({ x: cx + r * Math.cos((k * Math.PI) / 6), y: cy + r * Math.sin((k * Math.PI) / 6) })), { closed: true });
    lamp.push(ring(405, 237, 12), ring(405, 237, 6));
    const vectors: MuVector[] = [...lamp, rect(220, 320, 100, 70), rounded(200, 212, 170, 85, 10)];
    const existing = [
      { kind: 'sofa', subtype: 'sofa', outline: sq(200, 212, 170, 85), center: { x: 285, y: 254 }, widthM: 1.7, depthM: 0.85 },
      { kind: 'seat', subtype: 'armchair', outline: sq(380, 212, 50, 50), center: { x: 405, y: 237 }, widthM: 0.5, depthM: 0.5, broad: true },
      { kind: 'sofa', subtype: 'curved-sofa', outline: sq(220, 320, 100, 70), center: { x: 270, y: 355 }, widthM: 1.0, depthM: 0.7, broad: true },
    ];
    const out = readSpaceFurniture(input({ vectors, existing, texts: [text('LIVING ROOM', 230, 470)], walls: roomWalls(100, 200, 4 * M, 3.6 * M) }));
    const named = (i: number) => out.fixes.find((f) => f.index === i)?.subtype;
    expect(named(1)).toBe('side-table');
    expect(named(2)).toBe('coffee-table');
    // a bedroom: a 2.0 x 1.6 "sofa" with its head to the wall is the bed
    const bed = [{ kind: 'sofa', subtype: 'sofa', outline: sq(206, 220, 200, 160), center: { x: 306, y: 300 }, widthM: 2.0, depthM: 1.6, broad: true }];
    const out2 = readSpaceFurniture(input({ vectors: [rect(206, 220, 200, 160)], existing: bed, texts: [text('MASTER BEDROOM', 230, 470)], walls: roomWalls(100, 200, 4 * M, 3.6 * M) }));
    expect(out2.fixes[0]?.subtype).toBe('double-bed');
  });

  it('reads no desk in front of a desk the wall reader took for a wall, but does along a real one', () => {
    // An office with 12 cm walls; near the top wall, a 2 m "wall" with a narrow void behind it,
    // a line 0.5 m in front of it, and two visitors' chairs facing it.
    const sq = (x: number, y: number) => [{ x, y }, { x: x + 50, y }, { x: x + 50, y: y + 55 }, { x, y: y + 55 }];
    const officeWith = (t: number) => {
      const face = 195 + t / 2;
      const vectors: MuVector[] = [vec([{ x: 140, y: face + 50 }, { x: 360, y: face + 50 }])];
      const chairsAt = [200, 290].map((x) => ({ x, y: face + 62 }));
      for (const c of chairsAt) vectors.push(rounded(c.x + 3, c.y + 3, 44, 49, 10), rounded(c.x - 4, c.y, 7, 55, 3), rounded(c.x + 47, c.y, 7, 55, 3));
      const existing = chairsAt.map((c) => ({ kind: 'seat', subtype: 'chair', outline: sq(c.x, c.y), center: { x: c.x + 25, y: c.y + 27 }, widthM: 0.5, depthM: 0.55 }));
      const walls = [...roomWalls(100, 150, 4.5 * M, 4 * M), { a: { x: 150, y: 195 }, b: { x: 350, y: 195 }, t }];
      return readSpaceFurniture(input({ vectors, existing, texts: [text('PROSECUTOR OFFICE', 220, 480)], walls }));
    };
    // a 12 cm wall: the desk along it is read
    expect(officeWith(12).pieces.filter((p) => p.kind === 'desk')).toHaveLength(1);
    // a 35 cm "wall" three times the drawing's walls, 2 m long: the desk itself, nothing in front of it
    expect(officeWith(35).pieces.filter((p) => p.kind === 'desk')).toHaveLength(0);
  });

  it('keeps a curved coffee table among sofas even close to a "wall" (the wall reader joined a rug and a sofa)', () => {
    const sq = (x: number, y: number, w: number, d: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }];
    // a pill-shaped top, 1.0 x 0.5 m: two straight sides and two half-round ends
    const k = 0.5523 * 25;
    const pill: MuVector = { id: `t${++nextId}`, operation: 'stroke-path', points: [], subpaths: [], bounds: [250, 305, 350, 355], layer: '0', commands: [
      { op: 'M', x: 275, y: 305 }, { op: 'L', x: 325, y: 305 },
      { op: 'C', p1: { x: 325 + k, y: 305 }, p2: { x: 350, y: 330 - k }, p3: { x: 350, y: 330 } },
      { op: 'C', p1: { x: 350, y: 330 + k }, p2: { x: 325 + k, y: 355 }, p3: { x: 325, y: 355 } },
      { op: 'L', x: 275, y: 355 },
      { op: 'C', p1: { x: 275 - k, y: 355 }, p2: { x: 250, y: 330 + k }, p3: { x: 250, y: 330 } },
      { op: 'C', p1: { x: 250, y: 330 - k }, p2: { x: 275 - k, y: 305 }, p3: { x: 275, y: 305 } },
      { op: 'Z' },
    ] };
    const existing = [
      { kind: 'sofa', subtype: 'banquette', outline: sq(215, 200, 170, 68), center: { x: 300, y: 234 }, widthM: 1.7, depthM: 0.68 },
      { kind: 'sofa', subtype: 'banquette', outline: sq(215, 400, 170, 68), center: { x: 300, y: 434 }, widthM: 1.7, depthM: 0.68 },
    ];
    // a 36 cm "wall" between the table and the lower sofa, 0.2 m below the table's straight side
    const walls = [...roomWalls(100, 150, 4.5 * M, 4 * M), { a: { x: 240, y: 393 }, b: { x: 360, y: 393 }, t: 36 }];
    const out = readSpaceFurniture(input({ vectors: [pill], existing, texts: [text('GENERAL OFFICE', 150, 520)], walls }));
    const tables = out.pieces.filter((p) => p.subtype === 'coffee-table');
    expect(tables).toHaveLength(1);
    expect(Math.hypot(tables[0].center.x - 300, tables[0].center.y - 330)).toBeLessThan(10);
    // a door's swing by a sofa, its leaf 10 cm off a real wall: no coffee table
    const r = 90, kk = 0.5523 * r;
    const swing: MuVector = { id: `t${++nextId}`, operation: 'stroke-path', points: [], subpaths: [], bounds: [116, 454, 206, 544], layer: '0', commands: [
      { op: 'M', x: 116, y: 544 }, { op: 'L', x: 116, y: 544 - r },
      { op: 'C', p1: { x: 116 + kk, y: 544 - r }, p2: { x: 116 + r, y: 544 - kk }, p3: { x: 116 + r, y: 544 } },
    ] };
    const sofa = [{ kind: 'sofa', subtype: 'sofa', outline: sq(110, 300, 68, 140), center: { x: 144, y: 370 }, widthM: 1.4, depthM: 0.68 }];
    const out2 = readSpaceFurniture(input({ vectors: [swing], existing: sofa, texts: [text('COMMON ROOM', 300, 300)], walls: roomWalls(100, 150, 4.5 * M, 4 * M) }));
    expect(out2.pieces.filter((p) => p.subtype === 'coffee-table')).toHaveLength(0);
  });

  it('reads a bed by its own outline, not by a bigger box a dimension line closes round it', () => {
    // a bedroom; a 0.9 x 2.0 m bed with a pillow, its head to the top wall; its sides run on
    // to a dimension line 0.25 m past its foot
    const x = 200, top = 206, foot = top + 2.0 * M, dim = foot + 0.25 * M;
    const vectors: MuVector[] = [
      vec([{ x, y: top }, { x, y: dim }]), vec([{ x: x + 0.9 * M, y: top }, { x: x + 0.9 * M, y: dim }]),
      vec([{ x, y: foot }, { x: x + 0.9 * M, y: foot }]),
      vec([{ x: x - 0.5 * M, y: dim }, { x: x + 1.5 * M, y: dim }]),
      rect(x + 10, top + 8, 0.7 * M, 0.25 * M),
    ];
    const out = readSpaceFurniture(input({ vectors, texts: [text('G-001', 330, 480), text('6 BED UNIT', 320, 501)], walls: roomWalls(100, 200, 4 * M, 3.6 * M) }));
    const beds = out.pieces.filter((p) => p.kind === 'bed');
    expect(beds).toHaveLength(1);
    expect(beds[0].widthM).toBeLessThan(2.1);
  });

  it('drops a bed or a sofa traced in a washroom (its tiles)', () => {
    const sq = (x: number, y: number, w: number, d: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }];
    const existing = [{ kind: 'bed', subtype: 'double-bed', outline: sq(120, 220, 140, 150), center: { x: 190, y: 295 }, widthM: 1.5, depthM: 1.4, broad: true }];
    const out = readSpaceFurniture(input({ vectors: [rect(120, 220, 140, 150)], existing, texts: [text('G-003 TOILET', 150, 380)], walls: roomWalls(100, 200, 1.8 * M, 2.4 * M) }));
    expect(out.removes).toEqual([0]);
  });
});

it('keeps unlabelled rooms separate across a doorway and ignores exterior footprints',()=>{
  const walls = [...roomWalls(0,0,800,400),
    {a:{x:400,y:0},b:{x:400,y:160}},{a:{x:400,y:240},b:{x:400,y:400}}];
  const rooms=closedFurnitureRooms(walls,[-100,-100,900,500],0.01,[
    {id:'a',center:{x:200,y:200}},{id:'b',center:{x:600,y:200}},{id:'outside',center:{x:870,y:200}}],[]);
  expect(rooms.map(r=>r.pieceIds)).toEqual([['a'],['b']]);
  expect(rooms[0].bounds[2]).toBeLessThan(450);
});

it('provides open-plan context without grouping assigned or isolated pieces',()=>{
  const pieces=[100,200,300,1200].map(x=>({id:String(x),center:{x,y:100},outline:[]}));
  const zones=openFurnitureZones(pieces,new Set(['100']),0.01);
  expect(zones.map(z=>z.pieceIds)).toEqual([['200','300']]);
  expect(zones[0].bounds[0]).toBeLessThan(100);
});

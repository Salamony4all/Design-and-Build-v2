import { describe, expect, it } from 'vitest';
import type { MuVector, Vec2 } from '../src/vector-device';
import { readSpaceFurniture, spaceLabels, type SpaceInput } from '../src/furniture-spaces';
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

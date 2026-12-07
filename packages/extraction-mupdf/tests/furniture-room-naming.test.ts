// Room-aware naming: the room a piece stands in decides what it is called, and commercial
// kitchens, home kitchens, bedrooms and workspaces have rules of their own.
import { describe, expect, it } from 'vitest';
import {
  classifySymbol,
  findRectTableTops,
  inferRoomContext,
  inferSpecializedZoneLabel,
  type RoomContext,
} from '../src/furniture-symbols';

const base = {
  family: 'furniture' as const, shape: 'rect' as const, busy: 1.5, circularity: 0.6, bandM: 0.3, fill: 0.9,
  solidity: 0.95, corners: 4, baseKind: null, subParts: [],
};
const name = (o: Partial<Parameters<typeof classifySymbol>[0]> & { widthM: number; depthM: number; room: RoomContext }) => {
  const r = classifySymbol({ ...base, ...o } as Parameters<typeof classifySymbol>[0]);
  return r ? `${r.kind}/${r.subtype}` : null;
};

describe('room names', () => {
  const at = (text: string) => inferRoomContext({ x: 0, y: 0 }, [{ text, x: 0, y: 0, w: 1, h: 1 }], 0.01);
  it('tells commercial kitchens, home kitchens and dining rooms apart', () => {
    expect(at('MAIN KITCHEN')).toBe('commercial-kitchen');
    expect(at('Scullery')).toBe('commercial-kitchen');
    expect(at('Walk-in Freezer')).toBe('commercial-kitchen');
    expect(at('Kitchen')).toBe('kitchen');
    expect(at('Pantry')).toBe('kitchen');
    expect(at('Restaurant')).toBe('dining');
    expect(at('Dining')).toBe('dining');
  });
  it('knows workspaces by their many names', () => {
    for (const t of ['Open Office', 'Workspace', 'Hot Desking', 'Co-working', 'Admin', 'Manager']) expect(at(t)).toBe('office');
  });
  it('knows bed units, bed spaces and dormitories for bedrooms, but not a flat by its bedrooms', () => {
    for (const t of ['6 BED UNIT', 'G-001 6 BED UNIT', 'BED SPACE 3', 'DORM 2', 'Dormitory', '4 BEDDED WARD', 'BUNK ROOM', 'Sleeping Quarters']) expect(at(t)).toBe('bedroom');
    for (const t of ['2 BED APARTMENT', 'DORMER WINDOW', 'BED 1800X2000']) expect(at(t)).not.toBe('bedroom');
  });
});

describe('commercial kitchen stations', () => {
  it('names stations by label first', () => {
    expect(name({ room: 'commercial-kitchen', widthM: 0.9, depthM: 0.8, label: '6 BURNER RANGE' })).toBe('equipment/cooking-range');
    expect(name({ room: 'commercial-kitchen', widthM: 0.7, depthM: 0.8, label: 'Reach-in Chiller' })).toBe('equipment/refrigeration');
    expect(name({ room: 'commercial-kitchen', widthM: 1.5, depthM: 0.7, label: 'Pot wash sink' })).toBe('equipment/sink-unit');
  });
  it('names them by shape when unlabelled', () => {
    expect(name({ room: 'commercial-kitchen', widthM: 2.4, depthM: 0.7, hasWallBehind: true })).toBe('equipment/ss-worktop');
    expect(name({ room: 'commercial-kitchen', widthM: 1.8, depthM: 0.9, hasWallBehind: false })).toBe('equipment/prep-table');
    expect(name({ room: 'commercial-kitchen', widthM: 0.9, depthM: 0.85, busy: 2.6 })).toBe('equipment/cooking-range');
  });
});

describe('home kitchens, bedrooms, dining rooms and workspaces', () => {
  it('a wall-backed run in a home kitchen is its counter, not a banquette', () => {
    expect(name({ room: 'kitchen', widthM: 3.8, depthM: 0.68, hasWallBehind: true })).toBe('joinery/kitchen-counter');
  });
  it('a labelled bench in a home kitchen stays a bench', () => {
    expect(name({ room: 'kitchen', widthM: 3.8, depthM: 0.68, hasWallBehind: true, label: 'BANQUETTE' })).not.toBe('joinery/kitchen-counter');
  });
  it('a small wall-backed box in a bedroom is a bedside table', () => {
    expect(name({ room: 'bedroom', widthM: 0.45, depthM: 0.4, busy: 2.6, hasWallBehind: true })).toBe('side-table/bedside-table');
  });
  it('a chair in a workspace is a task chair, in a dining room a dining chair', () => {
    expect(name({ room: 'office', widthM: 0.6, depthM: 0.6, busy: 2.6, baseKind: 'seat' })).toBe('seat/task-chair');
    expect(name({ room: 'dining', widthM: 0.5, depthM: 0.5, busy: 2.6, baseKind: 'seat' })).toBe('seat/dining-chair');
    expect(name({ room: null, widthM: 0.5, depthM: 0.5, busy: 2.6, baseKind: 'seat' })).toBe('seat/chair');
  });
  it('workspaces get desks, benches of desks and pedestals', () => {
    expect(name({ room: 'office', widthM: 1.6, depthM: 0.8 })).toBe('desk/desk');
    expect(name({ room: 'office', widthM: 4.8, depthM: 1.6 })).toBe('desk/workstation');
    expect(name({ room: 'office', widthM: 0.42, depthM: 0.58, busy: 1.2 })).toBe('storage/pedestal');
  });
  it('a desk-sized top in a dining room is a dining table', () => {
    expect(name({ room: 'dining', widthM: 1.44, depthM: 0.84, baseKind: 'desk' })).toBe('table/dining-table');
  });
  it('classifies wider office swivel chairs (0.74x0.68m) as task-chair, corner cubicles as workstation, and long meeting tables as meeting-table', () => {
    expect(name({ room: 'office', widthM: 0.74, depthM: 0.68, busy: 2.6, baseKind: 'seat' })).toBe('seat/task-chair');
    expect(name({ room: 'meeting', widthM: 0.81, depthM: 0.76, busy: 2.6, baseKind: 'seat' })).toBe('seat/dining-chair');
    expect(name({ room: 'office', shape: 'free', widthM: 1.64, depthM: 1.64, baseKind: 'desk' })).toBe('desk/workstation');
    expect(name({ room: 'office', shape: 'l-shape', widthM: 3.22, depthM: 1.64, baseKind: 'desk' })).toBe('desk/workstation');
    expect(name({ room: 'meeting', shape: 'curved', widthM: 4.76, depthM: 1.27, baseKind: 'desk' })).toBe('table/meeting-table');
    // Round 0.62m swivel chair near "TV SCREEN" text is never misread as a thin screen
    expect(name({ room: 'office', shape: 'round', widthM: 0.62, depthM: 0.61, busy: 3.2, label: 'TV SCREEN' })).toBe('seat/task-chair');
  });

  it('respects full-height walls when inferring room context and specialized zone labels, while seeing past cubicle dividers', () => {
    const mPerPt = 0.01; // 100 pt = 1 m
    const texts = [
      { text: 'PANTRY', x: 50, y: 0, w: 40, h: 12 }, // 1.5 m to the right of piece, behind a solid wall at x=0
      { text: 'OPEN OFFICE CUBICLES-1', x: -620, y: 0, w: 120, h: 12 }, // 5.6 m to the left, unobstructed (only a 5cm cubicle divider at x=-200)
      { text: 'PRINTER AREA-1', x: -180, y: 40, w: 80, h: 12 }, // 1.4 m unobstructed
      { text: 'LAN ROOM', x: 100, y: 40, w: 60, h: 12 }, // behind solid wall at x=0
    ];
    const walls = [
      { a: { x: 0, y: -300 }, b: { x: 0, y: 300 }, t: 15 }, // 15 cm solid wall at x=0
      { a: { x: -200, y: -80 }, b: { x: -200, y: 80 }, t: 5 }, // 5 cm, 1.6 m cubicle divider
    ];
    const pieceCenter = { x: -80, y: 0 };
    expect(inferRoomContext(pieceCenter, texts, mPerPt, 4.0, walls)).toBe('office');
    expect(inferSpecializedZoneLabel(pieceCenter, texts, mPerPt, walls)).toBe('PRINTER AREA-1');
  });

  it('splits a 7.0 x 1.2 m boardroom table with duplicate outline and two merged 10-chair rows into 1 table and 20 chairs', () => {
    const mPerPt = 0.01; // 100 pt = 1 m
    const rectPts = (x0: number, y0: number, x1: number, y1: number) => [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
      { x: x0, y: y0 },
    ];
    // Stroke 0: implicitly closed table top (no Z -> closed: []), Stroke 1: duplicate :s0 outline
    const tablePoly = rectPts(0, 0, 700, 120);
    const strokes: { lines: { x: number; y: number }[][]; closed: { x: number; y: number }[][]; bb: [number, number, number, number] }[] = [
      { lines: [tablePoly], closed: [], bb: [0, 0, 700, 120] },
      { lines: [tablePoly], closed: [tablePoly], bb: [0, 0, 700, 120] },
    ];
    const edges = new Set<number>();
    const total = 2 + 20 * 2; // 2 table strokes + 20 chairs * 2 strokes each
    const link = (a: number, b: number) => {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      edges.add(lo * total + hi);
    };
    link(0, 1);

    // Top row: 10 chairs (64cm wide, 68cm pitch) linked shoulder-to-shoulder AND to both table strokes
    const topChairFirstIdx: number[] = [];
    for (let i = 0; i < 10; i++) {
      const x0 = 10 + i * 68;
      const seat = rectPts(x0, -64, x0 + 64, -4);
      const back = rectPts(x0 + 4, -70, x0 + 60, -64);
      const sSeat = strokes.length;
      strokes.push({ lines: [seat], closed: [seat], bb: [x0, -64, x0 + 64, -4] });
      const sBack = strokes.length;
      strokes.push({ lines: [back], closed: [back], bb: [x0 + 4, -70, x0 + 60, -64] });
      link(sSeat, sBack);
      link(0, sSeat);
      link(1, sSeat);
      if (i > 0) link(topChairFirstIdx[i - 1], sSeat); // merged row edge!
      topChairFirstIdx.push(sSeat);
    }
    // Bottom row: 10 zero-gap touching chairs (69cm wide, 69cm pitch) merged into one strip
    const botChairFirstIdx: number[] = [];
    for (let i = 0; i < 10; i++) {
      const x0 = 5 + i * 69;
      const seat = rectPts(x0, 124, x0 + 69, 184);
      const back = rectPts(x0 + 4, 184, x0 + 65, 190);
      const sSeat = strokes.length;
      strokes.push({ lines: [seat], closed: [seat], bb: [x0, 124, x0 + 69, 184] });
      const sBack = strokes.length;
      strokes.push({ lines: [back], closed: [back], bb: [x0 + 4, 184, x0 + 65, 190] });
      link(sSeat, sBack);
      link(0, sSeat);
      link(1, sSeat);
      if (i > 0) link(botChairFirstIdx[i - 1], sSeat);
      botChairFirstIdx.push(sSeat);
    }

    const allIds = Array.from({ length: strokes.length }, (_, i) => i);
    const split = findRectTableTops(allIds, strokes, edges, total, mPerPt);
    expect(split).not.toBeNull();
    expect(split!.tableParts).toContain(0);
    expect(split!.tableParts).toContain(1);
    expect(split!.tablePoly.length).toBe(4);
    expect(split!.chairParts.length).toBe(20);
  });
});

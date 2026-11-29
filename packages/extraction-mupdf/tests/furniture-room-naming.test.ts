// Room-aware naming: the room a piece stands in decides what it is called, and commercial
// kitchens, home kitchens, bedrooms and workspaces have rules of their own.
import { describe, expect, it } from 'vitest';
import { classifySymbol, inferRoomContext, type RoomContext } from '../src/furniture-symbols';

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
});

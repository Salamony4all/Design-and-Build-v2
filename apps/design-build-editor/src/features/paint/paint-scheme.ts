/**
 * Paint scheme per room, the way an interior designer would set one: a calm base
 * colour on every wall of a room and, where the room has a natural focus, one
 * feature wall in a deeper tone (behind the bed head, behind the main sofa, the
 * long wall by the dining or meeting table, behind reception). Service rooms
 * (commercial kitchens, WCs, stores) get a washable satin white and no feature wall.
 *
 * Pure: takes the drawing's pieces and the model's walls, returns which colour
 * goes on which wall. The caller paints them in 3D, and the render prompt picks
 * the colours up from there.
 */

export type PaintSheen = 'matte' | 'satin';

export interface PaintColour {
  name: string;
  hex: string;
  sheen: PaintSheen;
}

export interface RoomPalette {
  base: PaintColour;
  feature?: PaintColour;
}

const c = (name: string, hex: string, sheen: PaintSheen = 'matte'): PaintColour => ({ name, hex, sheen });

/** Base and feature colours by room. Neutral bases, one deeper accent. */
export const ROOM_PALETTES: Readonly<Record<string, RoomPalette>> = {
  office: { base: c('Soft Linen', '#E8E2D6'), feature: c('Sage Olive', '#8C9B8E') },
  meeting: { base: c('Warm White', '#F2EFE9'), feature: c('Mist Blue', '#8FA2B3') },
  reception: { base: c('Alabaster', '#EAE3D5'), feature: c('Charcoal', '#363A40') },
  retail: { base: c('Warm White', '#F2EFE9'), feature: c('Warm Greige', '#B5ACA0') },
  lounge: { base: c('Alabaster', '#EAE3D5'), feature: c('Warm Greige', '#B5ACA0') },
  dining: { base: c('Sandstone', '#D6C7B2'), feature: c('Terracotta', '#B86B52') },
  kitchen: { base: c('Alabaster', '#EAE3D5', 'satin') },
  'commercial-kitchen': { base: c('Hygienic White', '#F4F4F1', 'satin') },
  bedroom: { base: c('Soft Linen', '#E8E2D6'), feature: c('Dusty Blue', '#7D8FA0') },
  wc: { base: c('Warm White', '#F2EFE9', 'satin') },
  storage: { base: c('Warm White', '#F2EFE9', 'satin') },
};

const ROOM_NAME: Readonly<Record<string, string>> = {
  office: 'workspace',
  meeting: 'meeting room',
  reception: 'reception',
  retail: 'retail',
  lounge: 'lounge',
  dining: 'dining',
  kitchen: 'kitchen',
  'commercial-kitchen': 'commercial kitchen',
  bedroom: 'bedroom',
  wc: 'washroom',
  storage: 'store',
};

export interface PaintPiece {
  kind: string;
  subtype?: string;
  room?: string;
  centerM: { x: number; y: number };
  /** Plan angle of the piece's front (back to front). */
  facing?: number;
  widthM: number;
  depthM: number;
}

export interface PaintWall {
  id: string;
  start: [number, number];
  end: [number, number];
  /** Glass, clad or hand-painted walls are left alone. */
  skip?: boolean;
  /** Curved walls (façades, pods) take the base colour, never the feature one. */
  curved?: boolean;
  /** Holds windows: a feature wall is a solid one. */
  windows?: boolean;
}

export interface WallPaint {
  wallId: string;
  room: string;
  feature: boolean;
  colour: PaintColour;
  /** "workspace walls", "bedroom feature wall". */
  role: string;
}

/** Pieces further than this from a wall say nothing about its room. */
const REACH_M = 3.5;
/** Feature walls are real walls, not returns or nibs. */
const FEATURE_MIN_LEN_M = 1.8;

function distToSegment(p: { x: number; y: number }, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a[0] + t * dx), p.y - (a[1] + t * dy));
}

const wallLen = (w: PaintWall) => Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]);

/** The piece a room's feature wall belongs to, by room. */
function isAnchor(room: string, p: PaintPiece): boolean {
  const s = p.subtype ?? '';
  switch (room) {
    case 'bedroom':
      return p.kind === 'bed';
    case 'lounge':
      return p.kind === 'sofa' && p.widthM >= 1.6;
    case 'dining':
      return s === 'dining-table' || (p.kind === 'table' && p.widthM >= 1.2);
    case 'meeting':
      return s === 'meeting-table' || (p.kind === 'table' && p.widthM >= 1.8);
    case 'reception':
      return s === 'reception-desk' || p.kind === 'desk';
    case 'office':
      return s === 'meeting-table';
    case 'retail':
      return p.kind === 'joinery' || p.kind === 'storage';
    default:
      return false;
  }
}

/** Pieces whose back stands at a wall (bed head, sofa back, desk back) vs tables in the room. */
const backsOntoWall = (room: string) => room === 'bedroom' || room === 'lounge' || room === 'reception' || room === 'retail';

function featureWallFor(room: string, anchor: PaintPiece, walls: readonly PaintWall[]): PaintWall | null {
  const long = walls.filter((w) => !w.skip && !w.curved && !w.windows && wallLen(w) >= FEATURE_MIN_LEN_M);
  if (!long.length) return null;
  if (backsOntoWall(room) && typeof anchor.facing === 'number') {
    // A bed's head is at the end of its length; a sofa's or a desk's back at the end of its depth.
    const along = anchor.kind === 'bed' ? Math.max(anchor.widthM, anchor.depthM) : anchor.depthM;
    const back = Math.max(along, 0.4) / 2;
    const fx = Math.cos(anchor.facing);
    const fy = Math.sin(anchor.facing);
    const p = { x: anchor.centerM.x - fx * back, y: anchor.centerM.y - fy * back };
    let best: PaintWall | null = null;
    let bestD = 0.6;
    for (const w of long) {
      // The wall behind runs across the piece's front, not alongside it (a partition
      // between beds, the side wall of a sofa's alcove).
      const L = wallLen(w);
      if (Math.abs(((w.end[0] - w.start[0]) * fx + (w.end[1] - w.start[1]) * fy) / L) > 0.5) continue;
      const d = distToSegment(p, w.start, w.end);
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    if (best) return best;
  }
  // A bed's feature wall is the one behind its head, or none.
  if (room === 'bedroom') return null;
  // A table in the room: the longest nearby wall it runs along.
  const reach = backsOntoWall(room) ? 1.2 : 2.5;
  const near = long.filter((w) => distToSegment(anchor.centerM, w.start, w.end) <= reach + Math.max(anchor.widthM, anchor.depthM) / 2);
  if (!near.length) return null;
  return near.sort((a, b) => wallLen(b) - wallLen(a))[0];
}

/**
 * Colour per wall. Each wall takes the room most of the nearby pieces belong to;
 * walls with no furnished room near them are left out (they keep the default).
 */
export function planPaintScheme(pieces: readonly PaintPiece[], walls: readonly PaintWall[]): WallPaint[] {
  const roomed = pieces.filter((p) => p.room && ROOM_PALETTES[p.room]);
  if (!roomed.length) return [];
  const out = new Map<string, WallPaint>();

  for (const w of walls) {
    if (w.skip || wallLen(w) < 0.4) continue;
    const votes = new Map<string, number>();
    for (const p of roomed) {
      const d = distToSegment(p.centerM, w.start, w.end);
      if (d > REACH_M) continue;
      votes.set(p.room!, (votes.get(p.room!) ?? 0) + 1 / (d + 0.5));
    }
    if (!votes.size) continue;
    const room = [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const colour = ROOM_PALETTES[room].base;
    out.set(w.id, { wallId: w.id, room, feature: false, colour, role: `${ROOM_NAME[room] ?? room} walls` });
  }

  // One feature wall per anchor piece, in rooms whose palette has one.
  const featured = new Set<string>();
  for (const p of roomed) {
    const room = p.room!;
    const feature = ROOM_PALETTES[room].feature;
    if (!feature || !isAnchor(room, p)) continue;
    const w = featureWallFor(room, p, walls);
    if (!w || featured.has(w.id)) continue;
    // The wall must belong to this room (or to no room yet).
    const cur = out.get(w.id);
    if (cur && cur.room !== room) continue;
    featured.add(w.id);
    out.set(w.id, { wallId: w.id, room, feature: true, colour: feature, role: `${ROOM_NAME[room] ?? room} feature wall` });
  }
  return [...out.values()];
}

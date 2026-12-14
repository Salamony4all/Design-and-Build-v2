// packages/export-services/src/shop-drawings/enclosed-area.ts
// Authoritative 2D enclosed-room & net internal floor-area analyzer for Pascal 3D scenes.
// Uses a fast exterior flood-fill over rasterized walls (including curved arcs) and
// columns to compute:
//   - True Net Internal Floor Area (excluding exterior courtyards/notches AND wall footprints)
//   - Gross Enclosed Building Footprint & Solid Wall/Column Footprint
//   - Individual enclosed rooms with guaranteed interior label coordinates, areas, & wet/dry flags
//   - Exact per-wall interior face count (0, 1, or 2) for accurate wall paint & skirting takeoffs

export interface EnclosedWallInput {
  id: string;
  ax: number;
  az: number;
  bx: number;
  bz: number;
  thickness: number;
  sagitta?: number;
  glass?: boolean;
}

export interface EnclosedDoorInput {
  cx: number;
  cz: number;
  angleRad: number;
  width: number;
}

export interface EnclosedColumnInput {
  cx: number;
  cz: number;
  w: number;
  d: number;
}

export interface EnclosedItemInput {
  x: number;
  z: number;
  kind: string;
  subtype?: string;
}

export interface DetectedRoom {
  id: string;
  name: string;
  areaM2: number;
  /** Guaranteed interior label position (metres, Pascal X/Z). */
  labelX: number;
  labelZ: number;
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number };
  isWet: boolean;
  sanitaryCount: number;
  bedCount: number;
  seatCount: number;
  deskCount: number;
}

export interface EnclosedFloorAnalysis {
  /** True when walls form at least one valid enclosed interior floor region. */
  hasEnclosedSpace: boolean;
  /** Net clear internal floor area (m²), excluding exterior notches & solid wall/column footprints. */
  netInternalFloorAreaM2: number;
  /** Solid wall & column footprint area inside/bounding the enclosed building (m²). */
  wallFootprintAreaM2: number;
  /** Gross enclosed building footprint (net internal + bounding wall footprints, m²). */
  grossEnclosedAreaM2: number;
  /** Wet-room (WC/bathroom/kitchenette) net internal floor area (m²). */
  wetFloorAreaM2: number;
  /** Dry-room net internal floor area (m²). */
  dryFloorAreaM2: number;
  /** Individual enclosed rooms sorted largest-first. */
  rooms: DetectedRoom[];
  /** Number of interior-facing sides (0, 1, or 2) for each input wall id. */
  wallInteriorFaces: Map<string, 0 | 1 | 2>;
  /** Grid resolution used (m). */
  resolutionM: number;
}

function discretizeWallPolyline(w: EnclosedWallInput): [number, number][] {
  const dx = w.bx - w.ax;
  const dz = w.bz - w.az;
  const chord = Math.hypot(dx, dz);
  const s = w.sagitta ?? 0;
  if (!(chord > 1e-4) || Math.abs(s) < 1e-4) {
    return [
      [w.ax, w.az],
      [w.bx, w.bz],
    ];
  }
  const ux = dx / chord;
  const uz = dz / chord;
  const nx = -uz;
  const nz = ux;
  const half = chord * 0.5;
  const absS = Math.abs(s);
  const R = (half * half + absS * absS) / (2 * absS);
  const sign = s >= 0 ? 1 : -1;
  const mx = (w.ax + w.bx) * 0.5;
  const mz = (w.az + w.bz) * 0.5;
  const h = R - absS;
  const cx = mx - nx * sign * h;
  const cz = mz - nz * sign * h;
  const a0 = Math.atan2(w.az - cz, w.ax - cx);
  let a1 = Math.atan2(w.bz - cz, w.bx - cx);
  let sweep = a1 - a0;
  // Choose the minor arc whose midpoint matches the sagitta direction
  if (sweep > Math.PI) sweep -= Math.PI * 2;
  if (sweep < -Math.PI) sweep += Math.PI * 2;
  const midA = a0 + sweep * 0.5;
  const testX = cx + Math.cos(midA) * R;
  const testZ = cz + Math.sin(midA) * R;
  const dot = (testX - mx) * (nx * sign) + (testZ - mz) * (nz * sign);
  if (dot < 0) {
    sweep = sweep >= 0 ? sweep - Math.PI * 2 : sweep + Math.PI * 2;
  }
  const steps = Math.max(8, Math.min(28, Math.ceil((Math.abs(sweep) * R) / 0.25)));
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (sweep * i) / steps;
    pts.push([cx + Math.cos(a) * R, cz + Math.sin(a) * R]);
  }
  return pts;
}

/** Rasterizes a thick line segment (capsule) onto a Uint8Array mask. */
function stampCapsule(
  mask: Uint8Array,
  cols: number,
  rows: number,
  originX: number,
  originZ: number,
  res: number,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  halfThick: number,
  extendEnds = 0,
): void {
  let ax = x0;
  let az = z0;
  let bx = x1;
  let bz = z1;
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len > 1e-5 && extendEnds > 0) {
    const ux = dx / len;
    const uz = dz / len;
    ax -= ux * extendEnds;
    az -= uz * extendEnds;
    bx += ux * extendEnds;
    bz += uz * extendEnds;
  }
  const rx0 = Math.max(0, Math.floor((Math.min(ax, bx) - halfThick - originX) / res));
  const rx1 = Math.min(cols - 1, Math.ceil((Math.max(ax, bx) + halfThick - originX) / res));
  const rz0 = Math.max(0, Math.floor((Math.min(az, bz) - halfThick - originZ) / res));
  const rz1 = Math.min(rows - 1, Math.ceil((Math.max(az, bz) + halfThick - originZ) / res));

  const abx = bx - ax;
  const abz = bz - az;
  const abLen2 = abx * abx + abz * abz;
  const r2 = halfThick * halfThick;

  for (let r = rz0; r <= rz1; r++) {
    const pz = originZ + (r + 0.5) * res;
    const rowOff = r * cols;
    for (let c = rx0; c <= rx1; c++) {
      const px = originX + (c + 0.5) * res;
      let t = abLen2 > 1e-9 ? ((px - ax) * abx + (pz - az) * abz) / abLen2 : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const cx = ax + abx * t;
      const cz = az + abz * t;
      const ddx = px - cx;
      const ddz = pz - cz;
      if (ddx * ddx + ddz * ddz <= r2) {
        mask[rowOff + c] = 1;
      }
    }
  }
}

const SANITARY_SUBS = new Set(['wc', 'basin', 'shower', 'bathtub', 'urinal']);

function inferRoomName(
  idx: number,
  areaM2: number,
  aspect: number,
  counts: { sanitary: number; beds: number; sofas: number; desks: number; diningTables: number; meetingTables: number; chairs: number; kitchen: number },
): { name: string; isWet: boolean } {
  const dryFixtures =
    counts.beds + counts.sofas + counts.desks + counts.chairs + counts.meetingTables + counts.diningTables;
  if (counts.sanitary >= 1 && areaM2 <= 48 && counts.sanitary >= dryFixtures) {
    return { name: counts.sanitary >= 3 ? 'WASHROOMS' : 'WC / BATH', isWet: true };
  }
  if (counts.kitchen >= 1 && areaM2 <= 60 && (counts.kitchen >= dryFixtures || dryFixtures <= 2)) {
    return { name: 'PANTRY / KITCHEN', isWet: true };
  }
  if (counts.beds >= 1) {
    return { name: counts.beds >= 2 ? 'DORMITORY / BEDROOM' : 'BEDROOM', isWet: false };
  }
  if (counts.meetingTables >= 1) {
    return { name: 'MEETING ROOM', isWet: false };
  }
  if (counts.desks >= 1) {
    return { name: counts.desks >= 3 ? 'OPEN OFFICE' : 'OFFICE', isWet: false };
  }
  if (counts.sofas >= 1 || counts.chairs >= 4) {
    return { name: areaM2 >= 40 ? 'MAIN LOUNGE' : 'LOUNGE', isWet: false };
  }
  if (counts.diningTables >= 1) {
    return { name: 'DINING', isWet: false };
  }
  if (aspect >= 2.8 && areaM2 >= 4) {
    return { name: 'CORRIDOR', isWet: false };
  }
  if (areaM2 < 4.5) {
    return { name: 'STORE / UTILITY', isWet: false };
  }
  return { name: `SPACE ${String(idx).padStart(2, '0')}`, isWet: false };
}

/**
 * Analyzes walls, doors, columns & fixtures to determine exact enclosed Net Internal
 * Floor Area, solid wall footprints, individual rooms, and interior face counts per wall.
 */
export function analyzeEnclosedFloorGeometry(input: {
  walls: readonly EnclosedWallInput[];
  doors?: readonly EnclosedDoorInput[];
  columns?: readonly EnclosedColumnInput[];
  items?: readonly EnclosedItemInput[];
}): EnclosedFloorAnalysis {
  const empty: EnclosedFloorAnalysis = {
    hasEnclosedSpace: false,
    netInternalFloorAreaM2: 0,
    wallFootprintAreaM2: 0,
    grossEnclosedAreaM2: 0,
    wetFloorAreaM2: 0,
    dryFloorAreaM2: 0,
    rooms: [],
    wallInteriorFaces: new Map(),
    resolutionM: 0.05,
  };

  if (input.walls.length < 3) return empty;

  const wallPolys = input.walls.map((w) => ({ w, pts: discretizeWallPolyline(w) }));
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const { pts, w } of wallPolys) {
    const padT = Math.max(0.1, (w.thickness || 0.2) * 0.5);
    for (const [x, z] of pts) {
      if (x - padT < minX) minX = x - padT;
      if (x + padT > maxX) maxX = x + padT;
      if (z - padT < minZ) minZ = z - padT;
      if (z + padT > maxZ) maxZ = z + padT;
    }
  }
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  if (!(spanX > 0.8 && spanZ > 0.8)) return empty;

  const pad = 0.6;
  const originX = minX - pad;
  const originZ = minZ - pad;
  const totalW = spanX + pad * 2;
  const totalH = spanZ + pad * 2;
  const maxDim = Math.max(totalW, totalH);
  // 5 cm resolution up to 35 m plans; gently scales up to 10 cm for huge 70 m+ airports
  const res = Math.max(0.04, Math.min(0.12, maxDim / 680));
  const cols = Math.max(16, Math.ceil(totalW / res));
  const rows = Math.max(16, Math.ceil(totalH / res));
  const cellCount = cols * rows;
  const cellArea = res * res;

  // 1. Build barrierMask (all walls + small corner-gap sealing + doors) and solidFootprintMask (true thickness)
  const barrierMask = new Uint8Array(cellCount);
  const solidMask = new Uint8Array(cellCount);

  for (const { w, pts } of wallPolys) {
    const t = Math.max(0.05, Math.min(1.2, w.thickness || 0.2));
    const halfSolid = t * 0.5;
    const halfBarrier = Math.max(halfSolid, res * 0.9);
    const endSeal = Math.max(0.14, Math.min(0.24, t * 0.85));
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i]!;
      const [bx, bz] = pts[i + 1]!;
      const isEndpointSeg = i === 0 || i + 2 === pts.length;
      stampCapsule(barrierMask, cols, rows, originX, originZ, res, ax, az, bx, bz, halfBarrier, isEndpointSeg ? endSeal : res);
      if (!w.glass) {
        stampCapsule(solidMask, cols, rows, originX, originZ, res, ax, az, bx, bz, halfSolid, 0);
      }
    }
  }

  // Seal door jambs in barrierMask in case a perimeter wall was split at a doorway
  for (const d of input.doors ?? []) {
    const halfW = Math.max(0.45, Math.min(1.8, (d.width || 0.9) * 0.55));
    const dx = Math.cos(d.angleRad) * halfW;
    const dz = Math.sin(d.angleRad) * halfW;
    stampCapsule(barrierMask, cols, rows, originX, originZ, res, d.cx - dx, d.cz - dz, d.cx + dx, d.cz + dz, Math.max(0.08, res * 0.9), 0.08);
  }

  // Seal genuine CAD/PDF wall-extraction corner gaps (<= 0.78 m) & un-doored collinear portals (<= 1.95 m)
  // in barrierMask ONLY (never solidMask, so zero fake masonry footprint is added and genuine wide
  // exterior courtyards / H-notches >= 2.0 m stay 100% exterior).
  type WallEnd = { wallIdx: number; px: number; pz: number; ux: number; uz: number };
  type WallSeg = { wallIdx: number; ax: number; az: number; bx: number; bz: number };
  const wallEnds: WallEnd[] = [];
  const wallSegs: WallSeg[] = [];
  for (let wi = 0; wi < wallPolys.length; wi++) {
    const pts = wallPolys[wi]!.pts;
    if (pts.length < 2) continue;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, az] = pts[i]!;
      const [bx, bz] = pts[i + 1]!;
      wallSegs.push({ wallIdx: wi, ax, az, bx, bz });
    }
    const [p0x, p0z] = pts[0]!;
    const [p1x, p1z] = pts[1]!;
    const l0 = Math.hypot(p0x - p1x, p0z - p1z);
    if (l0 > 1e-4) wallEnds.push({ wallIdx: wi, px: p0x, pz: p0z, ux: (p0x - p1x) / l0, uz: (p0z - p1z) / l0 });
    const [q0x, q0z] = pts[pts.length - 1]!;
    const [q1x, q1z] = pts[pts.length - 2]!;
    const l1 = Math.hypot(q0x - q1x, q0z - q1z);
    if (l1 > 1e-4) wallEnds.push({ wallIdx: wi, px: q0x, pz: q0z, ux: (q0x - q1x) / l1, uz: (q0z - q1z) / l1 });
  }

  const distPtToSeg = (px: number, pz: number, s: WallSeg): number => {
    const abx = s.bx - s.ax;
    const abz = s.bz - s.az;
    const len2 = abx * abx + abz * abz;
    let t = len2 > 1e-9 ? ((px - s.ax) * abx + (pz - s.az) * abz) / len2 : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    return Math.hypot(px - (s.ax + abx * t), pz - (s.az + abz * t));
  };

  const barrierThin = Math.max(0.08, res * 0.9);
  const MAX_CORNER_SNAP = 0.78;
  const MAX_PORTAL_BRIDGE = 1.95;

  // Pass A: Free-endpoint forward ray snap to perpendicular / T-junction walls (fixes dropped short corner stubs)
  for (const end of wallEnds) {
    let anchored = false;
    for (const seg of wallSegs) {
      if (seg.wallIdx === end.wallIdx) continue;
      if (distPtToSeg(end.px, end.pz, seg) <= 0.16) {
        anchored = true;
        break;
      }
    }
    if (anchored) continue;

    let bestDist = MAX_CORNER_SNAP + 1e-6;
    let bestHit: [number, number] | null = null;
    for (const seg of wallSegs) {
      if (seg.wallIdx === end.wallIdx) continue;
      const sx = seg.bx - seg.ax;
      const sz = seg.bz - seg.az;
      const denom = end.ux * sz - end.uz * sx;
      if (Math.abs(denom) > 1e-5) {
        const qpx = seg.ax - end.px;
        const qpz = seg.az - end.pz;
        const tRay = (qpx * sz - qpz * sx) / denom;
        const uSeg = (qpx * end.uz - qpz * end.ux) / denom;
        const segLen = Math.hypot(sx, sz);
        const uTol = segLen > 1e-4 ? 0.2 / segLen : 0;
        if (tRay >= 0.04 && tRay <= bestDist && uSeg >= -uTol && uSeg <= 1 + uTol) {
          bestDist = tRay;
          const clampedU = Math.max(0, Math.min(1, uSeg));
          bestHit = [seg.ax + sx * clampedU, seg.az + sz * clampedU];
        }
      }
    }
    if (bestHit) {
      stampCapsule(barrierMask, cols, rows, originX, originZ, res, end.px, end.pz, bestHit[0], bestHit[1], barrierThin, 0.08);
    }
  }

  // Pass B: Collinear facing-endpoint archway / corridor-portal bridge (<= 1.95 m)
  const bridgedEndIdx = new Set<number>();
  for (let i = 0; i < wallEnds.length; i++) {
    if (bridgedEndIdx.has(i)) continue;
    const a = wallEnds[i]!;
    let bestJ = -1;
    let bestGap = MAX_PORTAL_BRIDGE + 1e-6;
    for (let j = i + 1; j < wallEnds.length; j++) {
      if (bridgedEndIdx.has(j)) continue;
      const b = wallEnds[j]!;
      if (a.wallIdx === b.wallIdx) continue;
      // Facing opposite outward directions along the same line (< 10° deviation)
      if (a.ux * b.ux + a.uz * b.uz > -0.985) continue;
      const vx = b.px - a.px;
      const vz = b.pz - a.pz;
      const proj = vx * a.ux + vz * a.uz;
      if (proj < 0.06 || proj >= bestGap) continue;
      const lateral = Math.abs(vx * -a.uz + vz * a.ux);
      if (lateral > 0.24) continue;
      bestGap = proj;
      bestJ = j;
    }
    if (bestJ >= 0) {
      const b = wallEnds[bestJ]!;
      bridgedEndIdx.add(i);
      bridgedEndIdx.add(bestJ);
      stampCapsule(barrierMask, cols, rows, originX, originZ, res, a.px, a.pz, b.px, b.pz, barrierThin, 0.08);
    }
  }

  // Stamp structural columns onto solidMask (they occupy non-floorable interior footprint)
  for (const col of input.columns ?? []) {
    const hw = Math.max(0.1, (col.w || 0.4) * 0.5);
    const hd = Math.max(0.1, (col.d || 0.4) * 0.5);
    const c0 = Math.max(0, Math.floor((col.cx - hw - originX) / res));
    const c1 = Math.min(cols - 1, Math.ceil((col.cx + hw - originX) / res));
    const r0 = Math.max(0, Math.floor((col.cz - hd - originZ) / res));
    const r1 = Math.min(rows - 1, Math.ceil((col.cz + hd - originZ) / res));
    for (let r = r0; r <= r1; r++) {
      const off = r * cols;
      for (let c = c0; c <= c1; c++) {
        solidMask[off + c] = 1;
        barrierMask[off + c] = 1;
      }
    }
  }

  // 2. Flood-fill EXTERIOR air from the 4 outer borders (0 = unvisited, 1 = exterior)
  const exterior = new Uint8Array(cellCount);
  const queue = new Int32Array(cellCount);
  let qHead = 0;
  let qTail = 0;
  const enqueue = (idx: number) => {
    if (exterior[idx] === 0 && barrierMask[idx] === 0) {
      exterior[idx] = 1;
      queue[qTail++] = idx;
    }
  };
  for (let c = 0; c < cols; c++) {
    enqueue(c);
    enqueue((rows - 1) * cols + c);
  }
  for (let r = 0; r < rows; r++) {
    enqueue(r * cols);
    enqueue(r * cols + (cols - 1));
  }
  while (qHead < qTail) {
    const cur = queue[qHead++]!;
    const r = (cur / cols) | 0;
    const c = cur - r * cols;
    if (c > 0) enqueue(cur - 1);
    if (c + 1 < cols) enqueue(cur + 1);
    if (r > 0) enqueue(cur - cols);
    if (r + 1 < rows) enqueue(cur + cols);
  }

  // 3. Connected-component labeling of interior cells (exterior === 0 && barrierMask === 0)
  //    Wait: barrierMask had slight endpoint extensions; use a second pass on
  //    (exterior === 0 && solidMask === 0) ONLY for cells NOT reachable from exterior!
  //    Even cleaner: an interior floor cell is any cell with `exterior[i] === 0 && solidMask[i] === 0`
  //    that is NOT purely part of an exterior corner end-seal outside the building!
  //    How do we tell if an end-seal cell is outside vs inside?
  //    First label connected rooms on `exterior === 0 && barrierMask === 0`, then expand 1–2 cells
  //    into `barrierMask === 1 && solidMask === 0` (the glass/end-seal fringe touching an interior room)!
  const roomIdGrid = new Int32Array(cellCount); // 0 = not a room, 1..N = room id
  const rawRooms: {
    idNum: number;
    cellCount: number;
    minC: number;
    maxC: number;
    minR: number;
    maxR: number;
    sumC: number;
    sumR: number;
  }[] = [];

  let nextRoomId = 0;
  for (let i = 0; i < cellCount; i++) {
    if (exterior[i] !== 0 || barrierMask[i] !== 0 || roomIdGrid[i] !== 0) continue;
    nextRoomId++;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    roomIdGrid[i] = nextRoomId;
    let count = 0;
    let minC = cols;
    let maxC = 0;
    let minR = rows;
    let maxR = 0;
    let sumC = 0;
    let sumR = 0;

    while (head < tail) {
      const cur = queue[head++]!;
      const r = (cur / cols) | 0;
      const c = cur - r * cols;
      count++;
      if (c < minC) minC = c;
      if (c > maxC) maxC = c;
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      sumC += c;
      sumR += r;

      const tryNb = (nb: number) => {
        if (exterior[nb] === 0 && barrierMask[nb] === 0 && roomIdGrid[nb] === 0) {
          roomIdGrid[nb] = nextRoomId;
          queue[tail++] = nb;
        }
      };
      if (c > 0) tryNb(cur - 1);
      if (c + 1 < cols) tryNb(cur + 1);
      if (r > 0) tryNb(cur - cols);
      if (r + 1 < rows) tryNb(cur + cols);
    }

    rawRooms.push({ idNum: nextRoomId, cellCount: count, minC, maxC, minR, maxR, sumC, sumR });
  }

  // Filter out tiny wall-cavity slivers (< 0.35 m²) — real rooms/closets/stalls are >= 0.35 m²
  const validRoomIds = new Set<number>();
  for (const rm of rawRooms) {
    if (rm.cellCount * cellArea >= 0.35) {
      validRoomIds.add(rm.idNum);
    }
  }

  // Reclaim the tiny glass/end-seal fringe (`barrierMask === 1 && solidMask === 0`) directly
  // adjacent to valid interior rooms so thin glass tracks & corner seals don't shave floor area.
  const isInteriorCell = new Uint8Array(cellCount);
  let netFloorCells = 0;
  for (let i = 0; i < cellCount; i++) {
    if (roomIdGrid[i] > 0 && validRoomIds.has(roomIdGrid[i]!)) {
      isInteriorCell[i] = 1;
      netFloorCells++;
    }
  }
  const fringeSteps = Math.max(1, Math.ceil(0.18 / res));
  for (let step = 0; step < fringeSteps; step++) {
    const toAdd: [number, number][] = [];
    for (let r = 1; r < rows - 1; r++) {
      const off = r * cols;
      for (let c = 1; c < cols - 1; c++) {
        const idx = off + c;
        if (isInteriorCell[idx] !== 0 || solidMask[idx] !== 0 || exterior[idx] !== 0) continue;
        const nb =
          (isInteriorCell[idx - 1] ? roomIdGrid[idx - 1] : 0) ||
          (isInteriorCell[idx + 1] ? roomIdGrid[idx + 1] : 0) ||
          (isInteriorCell[idx - cols] ? roomIdGrid[idx - cols] : 0) ||
          (isInteriorCell[idx + cols] ? roomIdGrid[idx + cols] : 0);
        if (nb && validRoomIds.has(nb)) {
          toAdd.push([idx, nb]);
        }
      }
    }
    if (toAdd.length === 0) break;
    for (const [idx, rid] of toAdd) {
      isInteriorCell[idx] = 1;
      roomIdGrid[idx] = rid;
      netFloorCells++;
    }
  }

  const netInternalFloorAreaM2 = netFloorCells * cellArea;
  const envArea = spanX * spanZ;
  // Require at least 4 m² AND >= 12% of the wall bounding box to consider the wall graph enclosed
  if (!(netInternalFloorAreaM2 >= 4 && netInternalFloorAreaM2 >= envArea * 0.12)) {
    return empty;
  }

  // Count solid wall/column footprint cells belonging to the enclosed building (within 0.35m of interior)
  const nearInterior = new Uint8Array(cellCount);
  const dilateSteps = Math.max(2, Math.ceil(0.35 / res));
  for (let i = 0; i < cellCount; i++) {
    if (isInteriorCell[i]) nearInterior[i] = 1;
  }
  for (let s = 0; s < dilateSteps; s++) {
    const next = new Uint8Array(nearInterior);
    for (let r = 1; r < rows - 1; r++) {
      const off = r * cols;
      for (let c = 1; c < cols - 1; c++) {
        const idx = off + c;
        if (nearInterior[idx]) continue;
        if (nearInterior[idx - 1] || nearInterior[idx + 1] || nearInterior[idx - cols] || nearInterior[idx + cols]) {
          next[idx] = 1;
        }
      }
    }
    nearInterior.set(next);
  }

  let wallFootprintCells = 0;
  for (let i = 0; i < cellCount; i++) {
    if (solidMask[i] && nearInterior[i]) wallFootprintCells++;
  }
  const wallFootprintAreaM2 = wallFootprintCells * cellArea;
  const grossEnclosedAreaM2 = netInternalFloorAreaM2 + wallFootprintAreaM2;

  // 4. Classify items into rooms & build DetectedRoom list with guaranteed interior label point
  const roomCounts = new Map<
    number,
    { cells: number; sanitary: number; beds: number; sofas: number; desks: number; diningTables: number; meetingTables: number; chairs: number; kitchen: number }
  >();
  for (const rid of validRoomIds) {
    roomCounts.set(rid, { cells: 0, sanitary: 0, beds: 0, sofas: 0, desks: 0, diningTables: 0, meetingTables: 0, chairs: 0, kitchen: 0 });
  }
  for (let i = 0; i < cellCount; i++) {
    const rid = roomIdGrid[i]!;
    if (rid > 0 && validRoomIds.has(rid)) {
      roomCounts.get(rid)!.cells++;
    }
  }
  for (const it of input.items ?? []) {
    const c = Math.floor((it.x - originX) / res);
    const r = Math.floor((it.z - originZ) / res);
    if (c < 0 || c >= cols || r < 0 || r >= rows) continue;
    const rid = roomIdGrid[r * cols + c]!;
    const rc = roomCounts.get(rid);
    if (!rc) continue;
    const sub = (it.subtype || '').toLowerCase();
    const kind = (it.kind || '').toLowerCase();
    if (kind === 'sanitary' || SANITARY_SUBS.has(sub)) rc.sanitary++;
    else if (kind === 'bed' || sub.includes('bed')) rc.beds++;
    else if (kind === 'sofa' || sub.includes('sofa') || sub === 'banquette') rc.sofas++;
    else if (kind === 'desk' || sub === 'desk' || sub === 'workstation') rc.desks++;
    else if (sub === 'meeting-table') rc.meetingTables++;
    else if (sub === 'dining-table') rc.diningTables++;
    else if (kind === 'seat' || sub.includes('chair') || sub === 'stool') rc.chairs++;
    else if (sub.includes('kitchen') || sub === 'sink-unit' || sub === 'cooking-range') rc.kitchen++;
  }

  let wetFloorAreaM2 = 0;
  let dryFloorAreaM2 = 0;
  const rooms: DetectedRoom[] = [];

  const sortedValid = rawRooms
    .filter((rm) => validRoomIds.has(rm.idNum))
    .sort((a, b) => b.cellCount - a.cellCount);

  sortedValid.forEach((rm, idx) => {
    const rc = roomCounts.get(rm.idNum)!;
    const areaM2 = rc.cells * cellArea;
    const wM = (rm.maxC - rm.minC + 1) * res;
    const hM = (rm.maxR - rm.minR + 1) * res;
    const aspect = Math.max(wM, hM) / Math.max(0.2, Math.min(wM, hM));
    const { name, isWet } = inferRoomName(idx + 1, areaM2, aspect, rc);
    if (isWet) wetFloorAreaM2 += areaM2;
    else dryFloorAreaM2 += areaM2;

    // Pick a guaranteed interior label point closest to the room's centroid
    const avgC = rm.sumC / Math.max(1, rm.cellCount);
    const avgR = rm.sumR / Math.max(1, rm.cellCount);
    let bestC = Math.round(avgC);
    let bestR = Math.round(avgR);
    const centerIdx = bestR * cols + bestC;
    if (roomIdGrid[centerIdx] !== rm.idNum) {
      let bestDist2 = Infinity;
      const step = Math.max(1, Math.floor(Math.max(rm.maxC - rm.minC, rm.maxR - rm.minR) / 24));
      for (let r = rm.minR; r <= rm.maxR; r += step) {
        for (let c = rm.minC; c <= rm.maxC; c += step) {
          if (roomIdGrid[r * cols + c] !== rm.idNum) continue;
          const d2 = (c - avgC) * (c - avgC) + (r - avgR) * (r - avgR);
          if (d2 < bestDist2) {
            bestDist2 = d2;
            bestC = c;
            bestR = r;
          }
        }
      }
    }

    rooms.push({
      id: `room_${idx + 1}`,
      name,
      areaM2: Math.round(areaM2 * 100) / 100,
      labelX: originX + (bestC + 0.5) * res,
      labelZ: originZ + (bestR + 0.5) * res,
      bounds: {
        minX: originX + rm.minC * res,
        minZ: originZ + rm.minR * res,
        maxX: originX + (rm.maxC + 1) * res,
        maxZ: originZ + (rm.maxR + 1) * res,
      },
      isWet,
      sanitaryCount: rc.sanitary,
      bedCount: rc.beds,
      seatCount: rc.chairs + rc.sofas,
      deskCount: rc.desks,
    });
  });

  // 5. Probe +normal and -normal of every wall to determine exact interior faces (0, 1, or 2)
  const wallInteriorFaces = new Map<string, 0 | 1 | 2>();
  const sampleGrid = (x: number, z: number): boolean => {
    const c = Math.floor((x - originX) / res);
    const r = Math.floor((z - originZ) / res);
    if (c < 0 || c >= cols || r < 0 || r >= rows) return false;
    return isInteriorCell[r * cols + c] === 1;
  };

  for (const { w, pts } of wallPolys) {
    const t = Math.max(0.05, Math.min(1.2, w.thickness || 0.2));
    const probeDist = t * 0.5 + Math.max(0.16, res * 2.2);
    let posHits = 0;
    let negHits = 0;
    let samples = 0;

    // Sample up to 5 points distributed across the wall polyline
    const totalSegs = Math.max(1, pts.length - 1);
    const sampleCount = 5;
    for (let k = 0; k < sampleCount; k++) {
      const frac = (k + 0.5) / sampleCount;
      const segPos = frac * totalSegs;
      const segIdx = Math.min(totalSegs - 1, Math.floor(segPos));
      const localT = segPos - segIdx;
      const [ax, az] = pts[segIdx]!;
      const [bx, bz] = pts[segIdx + 1]!;
      const dx = bx - ax;
      const dz = bz - az;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 1e-5) continue;
      const nx = -dz / segLen;
      const nz = dx / segLen;
      const px = ax + dx * localT;
      const pz = az + dz * localT;
      samples++;
      if (sampleGrid(px + nx * probeDist, pz + nz * probeDist)) posHits++;
      if (sampleGrid(px - nx * probeDist, pz - nz * probeDist)) negHits++;
    }

    const thresh = Math.max(1, Math.ceil(samples * 0.35));
    const faces = ((posHits >= thresh ? 1 : 0) + (negHits >= thresh ? 1 : 0)) as 0 | 1 | 2;
    wallInteriorFaces.set(w.id, faces);
  }

  return {
    hasEnclosedSpace: true,
    netInternalFloorAreaM2: Math.round(netInternalFloorAreaM2 * 100) / 100,
    wallFootprintAreaM2: Math.round(wallFootprintAreaM2 * 100) / 100,
    grossEnclosedAreaM2: Math.round(grossEnclosedAreaM2 * 100) / 100,
    wetFloorAreaM2: Math.round(wetFloorAreaM2 * 100) / 100,
    dryFloorAreaM2: Math.round(dryFloorAreaM2 * 100) / 100,
    rooms,
    wallInteriorFaces,
    resolutionM: res,
  };
}

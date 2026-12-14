// Wall-completion processor — core geometry, paired-face detection, protection.
// MASTER CHECKPOINT §3-§11. Conservative: only source-proven paired faces become
// wall geometry. No PDF reopen, no vector recapture, no ColumnNodes.

import { createHash } from 'crypto';
import {
  Vec2, RawSegment, AcceptedWall, ProtectedOpening, SourceOwnershipRegistry,
  FacePair, CompletionWall, EndpointExtension, CandidateClass, WallCompletionConfig,
  DEFAULT_WALL_COMPLETION_CONFIG,
} from './types';

const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
const len = (a: Vec2) => Math.hypot(a.x, a.y);
const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const norm = (a: Vec2): Vec2 => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

function segLength(s: RawSegment) { return dist(s.a, s.b); }
function segDir(s: RawSegment): Vec2 { return norm(sub(s.b, s.a)); }
function segMid(s: RawSegment): Vec2 { return mid(s.a, s.b); }
/** Perpendicular distance from point p to the infinite line through s. */
function distPointToSegLine(p: Vec2, s: RawSegment): number {
  const d = sub(s.b, s.a);
  const l = len(d) || 1;
  const t = Math.max(0, Math.min(1, dot(sub(p, s.a), d) / (l * l)));
  const proj = add(s.a, scale(d, t));
  return dist(p, proj);
}
/** Projection of segment s onto its own direction axis, as [min,max] param. */
function projectOnto(s: RawSegment, axis: Vec2): [number, number] {
  const a = dot(sub(s.a, { x: 0, y: 0 }), axis);
  const b = dot(sub(s.b, { x: 0, y: 0 }), axis);
  return [Math.min(a, b), Math.max(a, b)];
}

export interface WallCompletionInput {
  acceptedPhysicalWalls: AcceptedWall[];
  capturedLines: RawSegment[];
  claimedSourceIds: string[];
  acceptedWindows: ProtectedOpening[];
  acceptedDoors: ProtectedOpening[];
  annotations?: ProtectedOpening[];
  scaleMmPerPt: number;
  sourceHash: string;
  config?: Partial<WallCompletionConfig>;
  /** How much face pairing may do on this drawing (FACE_PAIR_LIMITS when left out). */
  facePairLimits?: FacePairLimits;
}

/**
 * How much face pairing may do on one drawing.
 *
 * A sheet whose furniture is drawn as a hundred thousand paths of one-point strokes gave
 * face pairing tens of millions of "pairs": after minutes of work, with the server busy
 * throughout, it stopped on "Set maximum size exceeded" and the read lost its completion
 * walls. The busiest test drawings look at 3.3 million segment pairs (a house set at 1/4")
 * and keep 191,000 face pairs (the FBO lounge). Past either limit below, a drawing counts
 * as too dense for face pairing: none of its face pairs are used, and the endpoint bridges
 * are still made. Same drawing, same outcome: the limits count work, not time.
 */
export interface FacePairLimits {
  /** Segment pairs looked at. */
  maxTests: number;
  /** Face pairs kept. */
  maxPairs: number;
}

export const FACE_PAIR_LIMITS: FacePairLimits = { maxTests: 30_000_000, maxPairs: 500_000 };

/** detectPairedFaces went past its limits: the drawing is too dense for face pairing. */
export class FacePairLimitError extends Error {
  /** Segment pairs looked at, and face pairs kept, when it stopped. */
  readonly tested: number;
  readonly kept: number;
  constructor(tested: number, kept: number, limits: FacePairLimits) {
    super(`Face pairing stopped after ${tested} segment pairs and ${kept} face pairs (limits ${limits.maxTests} and ${limits.maxPairs}).`);
    this.name = 'FacePairLimitError';
    this.tested = tested;
    this.kept = kept;
  }
}

/** §4 — register geometry already owned by trusted extractors. */
export function buildSourceOwnershipRegistry(input: WallCompletionInput): SourceOwnershipRegistry {
  const trustedWallClaimIds = input.acceptedPhysicalWalls.flatMap((w) => w.sourceSegmentIds ?? []).filter(Boolean);
  const windowClaimIds = input.acceptedWindows.map((o) => o.openingId);
  const doorClaimIds = input.acceptedDoors.map((o) => o.openingId);
  const annotationClaimIds = (input.annotations ?? []).map((o) => o.openingId);
  const claimed = new Set<string>([
    ...trustedWallClaimIds, ...input.claimedSourceIds, ...windowClaimIds, ...doorClaimIds, ...annotationClaimIds,
  ]);
  const allSegs = input.capturedLines;
  const remaining = allSegs.filter((s) =>
    !claimed.has(s.id) &&
    !(s.sourceOperationId && claimed.has(s.sourceOperationId)) &&
    !(s.sourceSubpathIds ?? []).some((id) => claimed.has(id)),
  );
  const seen = new Set<string>();
  const duplicate: string[] = [];
  for (const s of allSegs) { if (seen.has(s.id)) duplicate.push(s.id); else seen.add(s.id); }
  return {
    totalSourceVectors: allSegs.length,
    trustedWallClaimIds,
    windowClaimIds,
    doorClaimIds,
    annotationClaimIds,
    slabClaimIds: [],
    remainingUnclaimedIds: remaining.map((s) => s.id),
    duplicateClaimIds: duplicate,
    missingClaimIds: [],
  };
}

/**
 * §6/§5 — detect paired parallel wall faces via spatial hashing.
 *
 * A drawing can hold hundreds of thousands of line segments (furniture, hatching,
 * text), and this runs before the first walls are sent, so it is written to do each
 * piece of work once:
 *  - a segment shorter than a face can be is in no pair, so it is neither put in the
 *    grid nor looked at as the first face;
 *  - a segment's length, midpoint and direction are taken once, not once per pair;
 *  - what a segment has to do with the existing walls (lies along one, ends at one)
 *    is asked once per segment, not once per pair it appears in.
 * The pairs, their order and every value in them are the same as when each pair was
 * worked out on its own (tests/unit/wall-completion-pairs.test.ts holds that version).
 * Throws a FacePairLimitError on a drawing past `limits` (see FACE_PAIR_LIMITS).
 */
export function detectPairedFaces(
  unclaimed: RawSegment[],
  cfg: WallCompletionConfig,
  protectedOpenings: ProtectedOpening[],
  existingWalls: AcceptedWall[],
  limits: FacePairLimits = FACE_PAIR_LIMITS,
): FacePair[] {
  const cell = cfg.cellSizeM;
  const n = unclaimed.length;
  const cellKey = (p: Vec2) => `${Math.floor(p.x / cell)}:${Math.floor(p.y / cell)}`;

  const lengths = new Float64Array(n);
  const mids: Vec2[] = new Array(n);
  for (let i = 0; i < n; i++) {
    lengths[i] = segLength(unclaimed[i]);
    mids[i] = segMid(unclaimed[i]);
  }
  const dirs: (Vec2 | undefined)[] = new Array(n);
  const dirOf = (i: number): Vec2 => (dirs[i] ??= segDir(unclaimed[i]));

  // Segments long enough to be a face, by the cell their midpoint is in.
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    if (lengths[i] < cfg.minFaceLengthM) continue;
    const k = cellKey(mids[i]);
    const arr = grid.get(k) ?? [];
    arr.push(i);
    grid.set(k, arr);
  }

  // 0: not asked yet, 1: lies along an existing wall, 2: does not.
  const alongWall = new Uint8Array(n);
  const liesAlongWall = (i: number): boolean => {
    if (alongWall[i] === 0) alongWall[i] = faceCollinearWithWall(unclaimed[i], existingWalls) ? 1 : 2;
    return alongWall[i] === 1;
  };
  const wallsAtEnds: (string[] | undefined)[] = new Array(n);
  const wallsAt = (i: number): string[] => (wallsAtEnds[i] ??= connectedExistingWallIds([unclaimed[i]], existingWalls));
  /** connectedExistingWallIds([s, t]): the walls at s's ends, then those only at t's. */
  const wallsAtPair = (i: number, j: number): string[] => {
    const out = new Set<string>(wallsAt(i));
    for (const id of wallsAt(j)) out.add(id);
    return [...out];
  };

  const pairs: FacePair[] = [];
  const seenPairs = new Set<string>();
  let tested = 0;
  for (let i = 0; i < n; i++) {
    if (lengths[i] < cfg.minFaceLengthM) continue;
    const s = unclaimed[i];
    const sm = mids[i];
    const cx = Math.floor(sm.x / cell);
    const cy = Math.floor(sm.y / cell);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const arr = grid.get(`${cx + dx}:${cy + dy}`);
      if (!arr) continue;
      for (const j of arr) {
        if (tested >= limits.maxTests) throw new FacePairLimitError(tested, pairs.length, limits);
        tested++;
        const t = unclaimed[j];
        if (t.id <= s.id) continue; // dedupe unordered pairs deterministically
        const ds = dirOf(i), dt = dirOf(j);
        const ang = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(ds, dt)))));
        if (ang > cfg.maxAngleDiffRad) continue;
        const sep = distPointToSegLine(mids[j], s); // approx perpendicular separation
        if (sep < cfg.minSeparationM || sep > cfg.maxSeparationM) continue;
        // both are at least minFaceLengthM long: shorter segments never get here
        const axis = ds;
        const [a0, a1] = projectOnto(s, axis);
        const [b0, b1] = projectOnto(t, axis);
        const ovStart = Math.max(a0, b0), ovEnd = Math.min(a1, b1);
        const ov = Math.max(0, ovEnd - ovStart);
        const shorter = Math.min(a1 - a0, b1 - b0) || 1;
        const ratio = ov / shorter;
        if (ratio < cfg.maxOverlapRatio) continue;
        const key = `${s.id}|${t.id}`;
        if (seenPairs.has(key)) continue;
        const epCompat = endpointCompatibility(s, t, axis);
        const thickConsist = 1 - Math.min(1, Math.abs(lengths[i] - lengths[j]) / (lengths[i] + 1e-6));
        let classification: CandidateClass = 'MISSING_STRUCTURAL_WALL';
        let confidence = 0.5 + 0.2 * ratio + 0.15 * epCompat + 0.15 * thickConsist;
        // §5/§6 filters — reject furniture/annotation double-line outlines and
        // the double faces of already-accepted walls; require connectivity.
        const connected = wallsAtPair(i, j); // endpoint/junction connectivity
        if (connected.length > 0 && liesAlongWall(i) && liesAlongWall(j)) continue; // faces belong to an accepted wall
        const closedLoop = isClosedFurnitureLoop(s, t, cfg); // compact closed rectangle
        const nearDoor = protectedOpenings.some((o) => o.openingType === 'DOOR' && segNearOpening([s, t], o, sep));
        const nearWin = protectedOpenings.some((o) => o.openingType === 'WINDOW' && segNearOpening([s, t], o, sep));
        if (closedLoop) { classification = 'FURNITURE_GEOMETRY'; confidence = Math.max(0, confidence - 0.4); }
        else if (nearDoor) classification = 'VERIFIED_DOOR_OPENING';
        else if (nearWin) classification = 'VERIFIED_WINDOW_OPENING';
        else if (sep > 0.18) classification = 'MISSING_PARTITION';
        else classification = 'MISSING_STRUCTURAL_WALL';
        // Connectivity gating: a genuinely missing wall must touch the existing
        // network (endpoint near an existing wall end or junction), otherwise it
        // is a floating pair and stays REVIEW (§5: geometric continuity required).
        // Opening/furniture classifications are not overridden by this gate.
        const isGenuineWall =
          classification === 'MISSING_STRUCTURAL_WALL' ||
          classification === 'MISSING_PARTITION';
        if (connected.length === 0 && isGenuineWall) {
          classification = 'WALL_JUNCTION'; // REVIEW: unconnected, not auto-accepted
          confidence = Math.min(confidence, 0.6);
        }
        seenPairs.add(key);
        pairs.push({
          faceAId: s.id, faceBId: t.id,
          faceAStart: s.a, faceAEnd: s.b, faceBStart: t.a, faceBEnd: t.b,
          faceALengthM: lengths[i], faceBLengthM: lengths[j],
          angleDifferenceRad: ang, perpendicularSeparationM: sep,
          projectedOverlapM: ov, overlapRatio: ratio,
          endpointCompatibility: epCompat, thicknessConsistency: thickConsist,
          hatchEvidence: false, pocheEvidence: false,
          sourceLineageCompatibility: 1,
          connectedExistingWallIds: connected, nearbyFurnitureFamily: closedLoop,
          nearbyDoorEvidence: nearDoor, nearbyWindowEvidence: nearWin,
          candidateClassification: classification, confidence: Math.min(1, confidence),
        });
        if (pairs.length > limits.maxPairs) throw new FacePairLimitError(tested, pairs.length, limits);
      }
    }
  }
  return pairs;
}

function endpointCompatibility(s: RawSegment, t: RawSegment, axis: Vec2): number {
  const sp = [s.a, s.b].map((p) => dot(p, axis));
  const tp = [t.a, t.b].map((p) => dot(p, axis));
  const sMin = Math.min(...sp), sMax = Math.max(...sp);
  const tMin = Math.min(...tp), tMax = Math.max(...tp);
  const ov = Math.max(0, Math.min(sMax, tMax) - Math.max(sMin, tMin));
  const shorter = Math.min(sMax - sMin, tMax - tMin) || 1;
  return ov / shorter;
}

/**
 * dist(p, q) < r. Points more than r (and a margin) apart along x or y alone are
 * further apart than r whatever the rounding, so the distance is not worked out for them.
 */
function closerThan(p: Vec2, q: Vec2, r: number): boolean {
  return Math.abs(p.x - q.x) < r + 0.01 && Math.abs(p.y - q.y) < r + 0.01 && dist(p, q) < r;
}

function connectedExistingWallIds(faces: RawSegment[], walls: AcceptedWall[]): string[] {
  const out = new Set<string>();
  for (const f of faces) {
    for (const w of walls) {
      const ends = [w.startM, w.endM];
      for (const e of ends) {
        if (closerThan(e, f.a, 0.25) || closerThan(e, f.b, 0.25)) out.add(w.physicalWallId);
      }
    }
  }
  return [...out];
}

/** True when a face line is collinear with (and near) an existing wall centreline
 *  — i.e. this face is one of that wall's own drawn double-line faces. Used to
 *  SKIP re-pairing a wall's own faces as a "missing" wall. */
function faceCollinearWithWall(s: RawSegment, walls: AcceptedWall[]): boolean {
  const sm = segMid(s);
  for (const w of walls) {
    const wl: RawSegment = { id: w.physicalWallId, a: w.startM, b: w.endM };
    const d = distPointToSegLine(sm, wl);
    if (d > w.thicknessM + 0.08) continue;
    // require substantial overlap along the wall axis
    const axis = segDir(wl);
    const [s0, s1] = projectOnto(s, axis);
    const [w0, w1] = projectOnto(wl, axis);
    const ov = Math.max(0, Math.min(s1, w1) - Math.max(s0, w0));
    const shorter = Math.min(s1 - s0, w1 - w0) || 1;
    if (ov / shorter > 0.5) return true;
  }
  return false;
}

function segNearOpening(faces: RawSegment[], o: ProtectedOpening, sep: number): boolean {
  const om = o.worldCentre;
  return faces.some((f) => distPointToSegLine(om, f) < sep + o.widthM / 2 + 0.2);
}

/**
 * §5/§6 — reject compact closed furniture / annotation outlines. A genuine wall
 * face pair is long and open (its two endpoints are far apart, i.e. the segment
 * span is large). A bed/cabinet double-line outline is a short closed loop:
 * both face endpoints are close to each other (a compact rectangle). Reject when
 * both endpoints of each face are within a small radius of the other face's
 * endpoints — i.e. the pair forms a closed quadrilateral rather than an open run.
 */
function isClosedFurnitureLoop(s: RawSegment, t: RawSegment, cfg: WallCompletionConfig): boolean {
  const r = Math.max(0.6, cfg.minFaceLengthM * 0.75); // closed-loop tolerance
  const endsS = [s.a, s.b];
  const endsT = [t.a, t.b];
  // Both S-ends must be near T-ends (closed rectangle), AND the span must be short.
  const sSpan = dist(s.a, s.b);
  const closeCount = endsS.reduce(
    (acc, p) => acc + (endsT.some((q) => dist(p, q) < r) ? 1 : 0),
    0,
  );
  return sSpan < cfg.minFaceLengthM * 2.5 && closeCount >= 2;
}

/** §7 — derive a completion wall centreline from an accepted face pair. */
export function deriveCompletionWall(pair: FacePair, cfg: WallCompletionConfig): CompletionWall {
  // Orient face B to match face A's direction so endpoint averaging is stable
  // regardless of how the two source segments were authored.
  const dAS_BS = dist(pair.faceAStart, pair.faceBStart);
  const dAS_BE = dist(pair.faceAStart, pair.faceBEnd);
  const bStart = dAS_BS <= dAS_BE ? pair.faceBStart : pair.faceBEnd;
  const bEnd = dAS_BS <= dAS_BE ? pair.faceBEnd : pair.faceBStart;
  const cStart = mid(pair.faceAStart, bStart);
  const cEnd = mid(pair.faceAEnd, bEnd);
  const direction = norm(sub(cEnd, cStart));
  const lengthM = dist(cStart, cEnd);
  const thicknessM = pair.perpendicularSeparationM;
  const ids = [pair.faceAId, pair.faceBId];
  const hashSrc = `${pair.faceAId}|${pair.faceBId}|${cStart.x.toFixed(4)}:${cStart.y.toFixed(4)}|${cEnd.x.toFixed(4)}:${cEnd.y.toFixed(4)}`;
  const completionWallId = `wc_${createHash('sha256').update(hashSrc).digest('hex').slice(0, 12)}`;
  const acceptedClasses: CandidateClass[] = ['MISSING_STRUCTURAL_WALL', 'MISSING_PARTITION', 'WALL_FACE_CONTINUATION', 'SOURCE_PROVEN_ENDPOINT_EXTENSION'];
  const verdict = acceptedClasses.includes(pair.candidateClassification) && pair.confidence >= 0.7 ? 'ACCEPT' : 'REVIEW';
  return {
    completionWallId,
    classification: pair.candidateClassification,
    faceA: pair.faceAId,
    faceB: pair.faceBId,
    centrelineStartProjectM: cStart,
    centrelineEndProjectM: cEnd,
    lengthM,
    thicknessM,
    direction,
    sourceSegmentIds: ids,
    sourceOperationIds: [],
    connectedWallIds: pair.connectedExistingWallIds,
    endpointJunctions: [],
    sourceEvidence: `paired-faces sep=${thicknessM.toFixed(3)}m overlap=${(pair.overlapRatio * 100).toFixed(0)}%`,
    verdict,
  };
}

/**
 * §13 — collapse overlapping face-pair candidates for one physical wall. Candidates
 * are compared through a local midpoint grid and a source-face index, so fragmented
 * pairs can match even when their midpoints are far apart. A duplicate must be nearly
 * parallel, within 12 cm of the same centreline, and overlap for most of the shorter
 * segment. Accepted, longer candidates take priority; returned walls keep input order.
 */
export function dedupeCompletionWalls(walls: CompletionWall[], cfg: WallCompletionConfig): CompletionWall[] {
  const dupTolM = Math.min(0.12, cfg.maxSeparationM * 0.4);
  const prioritized = walls.map((wall, index) => ({ wall, index })).sort((a, b) =>
    Number(b.wall.verdict === 'ACCEPT') - Number(a.wall.verdict === 'ACCEPT') ||
    b.wall.lengthM - a.wall.lengthM || a.index - b.index,
  );
  const exhaustiveComparison = prioritized.length <= 4_096;
  const kept: typeof prioritized = [];
  const byFaceSource = new Map<string, number[]>();
  const mid = (w: CompletionWall) => ({
    x: (w.centrelineStartProjectM.x + w.centrelineEndProjectM.x) / 2,
    y: (w.centrelineStartProjectM.y + w.centrelineEndProjectM.y) / 2,
  });
  const isDupOf = (a: CompletionWall, b: CompletionWall) => {
    const aStart = a.centrelineStartProjectM, aEnd = a.centrelineEndProjectM;
    const bStart = b.centrelineStartProjectM, bEnd = b.centrelineEndProjectM;
    const aVec = sub(aEnd, aStart), bVec = sub(bEnd, bStart);
    const aLength = len(aVec), bLength = len(bVec);
    if (!(aLength > 0) || !(bLength > 0)) return false;
    const aDir = scale(aVec, 1 / aLength), bDir = scale(bVec, 1 / bLength);
    if (Math.abs(dot(aDir, bDir)) <= 0.98) return false;
    const bMid = mid(b);
    const offset = Math.abs((bMid.x - aStart.x) * aDir.y - (bMid.y - aStart.y) * aDir.x);
    if (offset > dupTolM) return false;
    const b0 = dot(sub(bStart, aStart), aDir), b1 = dot(sub(bEnd, aStart), aDir);
    const overlap = Math.max(0, Math.min(aLength, Math.max(b0, b1)) - Math.max(0, Math.min(b0, b1)));
    return overlap / Math.min(aLength, bLength) >= cfg.maxOverlapRatio;
  };
  // Nearby centres use the grid; overlapping fragments with a shared face also
  // compare by that source ID, even when their midpoints sit in distant cells.
  const cells = new Map<string, number[]>();
  for (const candidate of prioritized) {
    const w = candidate.wall;
    const wm = mid(w);
    const finite = Number.isFinite(wm.x) && Number.isFinite(wm.y);
    const possible = new Set<number>();
    if (exhaustiveComparison) {
      for (let index = 0; index < kept.length; index++) possible.add(index);
    } else if (finite) {
      const cx = Math.floor(wm.x / dupTolM);
      const cy = Math.floor(wm.y / dupTolM);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const index of cells.get(`${cx + dx}:${cy + dy}`) ?? []) possible.add(index);
      }
    }
    for (const sourceId of [w.faceA, w.faceB]) {
      for (const index of byFaceSource.get(sourceId) ?? []) possible.add(index);
    }
    if ([...possible].some((index) => isDupOf(w, kept[index]!.wall))) continue;
    const index = kept.push(candidate) - 1;
    if (finite) {
      const key = `${Math.floor(wm.x / dupTolM)}:${Math.floor(wm.y / dupTolM)}`;
      const list = cells.get(key);
      if (list) list.push(index);
      else cells.set(key, [index]);
    }
    for (const sourceId of new Set([w.faceA, w.faceB])) {
      const list = byFaceSource.get(sourceId);
      if (list) list.push(index);
      else byFaceSource.set(sourceId, [index]);
    }
  }
  return kept.sort((a, b) => a.index - b.index).map(({ wall }) => wall);
}

/** Point-to-segment distance (plain, no RawSegment wrapper). */
function ptSegDist(p: Vec2, a: Vec2, b: Vec2): number {
  const d = sub(b, a);
  const l = len(d) || 1;
  const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / (l * l)));
  const proj = add(a, scale(d, t));
  return dist(p, proj);
}

/** Segment-segment intersection (excludes shared endpoints). */
function segmentIntersects(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2): boolean {
  const d = (a: Vec2, b: Vec2, c: Vec2) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return false;
}

/**
 * §8 — close open corners identified by two genuinely-adjacent wall ends whose
 * connecting gap is short (≤ cfg.maxAutoExtensionM). For each corner we emit the
 * gap as a 90°-axis-aligned "L": two axis-aligned legs (each continuing one wall
 * straight along its OWN direction) meeting at a shared corner point. Every emitted
 * segment is horizontal or vertical (0°/90°), never a diagonal. This restores the
 * safe short-corner behaviour (no doubling of inner walls, windows/doors preserved)
 * while guaranteeing the extensions are axis-aligned as requested.
 * Returns centreline segments to be added as SOURCE_PROVEN_ENDPOINT_EXTENSION.
 */
function extendOpenEndpoints(
  walls: AcceptedWall[],
  protectedOpenings: ProtectedOpening[],
  cfg: WallCompletionConfig,
  unclaimed: RawSegment[] = [],
): { a: Vec2; b: Vec2; lenM: number; thicknessM: number; connectedWallIds: string[] }[] {
  const joinTol = cfg.joinTolM; // geometry and tolerances are both in meters
  const eps: { p: Vec2; outward: Vec2; dir: Vec2; wallId: string; thicknessM: number }[] = [];
  for (const w of walls) {
    const a = w.startM, b = w.endM;
    const dir = norm(sub(b, a));
    if (a && b && dist(a, b) > 1e-4) {
      eps.push({ p: a, outward: scale(dir, -1), dir, wallId: w.physicalWallId, thicknessM: w.thicknessM });
      eps.push({ p: b, outward: dir, dir, wallId: w.physicalWallId, thicknessM: w.thicknessM });
    }
  }
  // An endpoint is genuinely open only when it does NOT already touch another wall's endpoint OR body
  const open = eps.filter((e) =>
    !walls.some((w) => w.physicalWallId !== e.wallId && ptSegDist(e.p, w.startM, w.endM) < joinTol));
  // Wall geometry and protected-opening coordinates are both in meters.
  const openings = protectedOpenings.map((o) => ({
    p: o.worldCentre,
    halfW: o.widthM / 2,
  }));
  const out: { a: Vec2; b: Vec2; lenM: number; thicknessM: number; connectedWallIds: string[] }[] = [];
  const seen = new Set<string>();
  const closedEndpoints = new Set<typeof open[number]>();

  // Pass 1: Mutual-nearest L-corner bridging (two opposite-orientation open ends)
  const nearest: Map<typeof open[number], typeof open[number] | null> = new Map();
  for (const e of open) {
    let best: (typeof open)[number] | null = null;
    let bestD = Infinity;
    for (const f of open) {
      if (f === e || f.wallId === e.wallId) continue;
      const par = Math.abs(dot(e.dir, f.dir));
      if (par >= 0.5) continue; // only opposite-orientation walls form a corner
      const d = dist(e.p, f.p);
      if (d < bestD) { bestD = d; best = f; }
    }
    nearest.set(e, best);
  }
  for (const e of open) {
    const f = nearest.get(e) ?? null;
    if (!f || nearest.get(f) !== e) continue; // must be mutual nearest
    const lenM = dist(e.p, f.p);
    if (lenM < 0.02 || lenM > cfg.maxAutoExtensionM) continue;
    const ef = norm(sub(f.p, e.p));
    const fe = scale(ef, -1);
    if (dot(e.outward, ef) < -0.2 || dot(f.outward, fe) < -0.2) continue; // not facing the gap
    const c = cornerPoint(e.p, e.dir, f.p, f.dir, cfg.maxAutoExtensionM);
    const legs: [Vec2, Vec2][] = ([[e.p, c], [f.p, c]] as [Vec2, Vec2][]).filter(([la, lb]) => dist(la, lb) >= 0.005);
    if (legs.length === 0) continue;
    // Only reject if an opening actually lies on/across one of the emitted bridge legs (in metres).
    if (legs.some(([la, lb]) => openings.some((o) => ptSegDist(o.p, la, lb) < o.halfW + 0.08))) continue;
    if (legs.some(([la, lb]) => walls.some((w) => w.physicalWallId !== e.wallId && w.physicalWallId !== f.wallId && segmentIntersects(la, lb, w.startM, w.endM)))) continue;
    const key = [e.wallId, f.wallId, e.p.x.toFixed(2), e.p.y.toFixed(2), f.p.x.toFixed(2), f.p.y.toFixed(2)]
      .sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    closedEndpoints.add(e);
    closedEndpoints.add(f);
    const bridgeThicknessM = Math.max(0.08, Math.min(0.5, Math.min(e.thicknessM || 0.2, f.thicknessM || 0.2)));
    for (const [la, lb] of legs) {
      out.push({ a: la, b: lb, lenM: dist(la, lb), thicknessM: bridgeThicknessM, connectedWallIds: [e.wallId, f.wallId] });
    }
  }

  // Helper: checks whether unclaimed CAD linework supports a proposed wall extension ray
  const hasStrokeSupportAlong = (a: Vec2, b: Vec2, thicknessM: number): boolean => {
    if (!unclaimed.length) return false;
    const d = sub(b, a);
    const L = len(d);
    if (L < 0.05) return false;
    const u = { x: d.x / L, y: d.y / L };
    const band = Math.max(0.18, thicknessM * 0.85);
    let covered = 0;
    for (const s of unclaimed) {
      const sl = segLength(s);
      if (sl < 0.12) continue;
      const sd = segDir(s);
      if (Math.abs(dot(u, sd)) < 0.94) continue;
      const sm = segMid(s);
      if (ptSegDist(sm, a, b) > band) continue;
      const t0 = Math.max(0, Math.min(L, dot(sub(s.a, a), u)));
      const t1 = Math.max(0, Math.min(L, dot(sub(s.b, a), u)));
      covered += Math.abs(t1 - t0);
      if (covered >= L * 0.45) return true;
    }
    return false;
  };

  // Pass 2: T-Junction forward ray snap to transverse / angled wall bodies.
  // Closes real-world 0.15-0.68 m pier/staircase/diagonal junction gaps (narrower than any door leaf)
  // and vector-supported 0.68-1.15 m continuations without ever bridging an open doorway.
  const SHORT_T_SNAP_M = Math.min(0.68, cfg.maxAutoExtensionM * 0.45);
  const SUPPORTED_T_SNAP_M = Math.min(1.15, cfg.maxAutoExtensionM * 0.65);

  for (const e of open) {
    if (closedEndpoints.has(e)) continue;
    let bestT = SUPPORTED_T_SNAP_M + 1e-6;
    let bestHit: Vec2 | null = null;
    let bestTarget: AcceptedWall | null = null;

    for (const w of walls) {
      if (w.physicalWallId === e.wallId) continue;
      const wVec = sub(w.endM, w.startM);
      const wLen = len(wVec);
      if (wLen < 0.15) continue;
      const wDir = { x: wVec.x / wLen, y: wVec.y / wLen };
      // Transverse or angled facade meeting (supports 90° orthogonal AND 30°–60° diagonal walls!)
      if (Math.abs(dot(e.dir, wDir)) >= 0.65) continue;
      const denom = e.outward.x * wVec.y - e.outward.y * wVec.x;
      if (Math.abs(denom) < 1e-5) continue;
      const qpx = w.startM.x - e.p.x;
      const qpy = w.startM.y - e.p.y;
      const tRay = (qpx * wVec.y - qpy * wVec.x) / denom;
      const uSeg = (qpx * e.outward.y - qpy * e.outward.x) / denom;
      const endTolU = Math.min(0.22, (w.thicknessM || 0.2) * 0.8 + 0.12) / wLen;
      if (tRay >= 0.04 && tRay < bestT && uSeg >= -endTolU && uSeg <= 1 + endTolU) {
        bestT = tRay;
        const clampedU = Math.max(0, Math.min(1, uSeg));
        bestHit = { x: w.startM.x + wVec.x * clampedU, y: w.startM.y + wVec.y * clampedU };
        bestTarget = w;
      }
    }

    if (!bestHit || !bestTarget) continue;
    const legLen = dist(e.p, bestHit);
    if (legLen < 0.04) continue;
    // Gaps > 0.68 m could be a doorway unless unclaimed CAD wall strokes run right across the gap
    if (legLen > SHORT_T_SNAP_M && !hasStrokeSupportAlong(e.p, bestHit, e.thicknessM || 0.2)) continue;
    if (openings.some((o) => ptSegDist(o.p, e.p, bestHit!) < o.halfW + 0.08)) continue;
    if (walls.some((w) => w.physicalWallId !== e.wallId && w.physicalWallId !== bestTarget!.physicalWallId && segmentIntersects(e.p, bestHit!, w.startM, w.endM))) continue;

    const key = `T|${e.wallId}|${bestTarget.physicalWallId}|${e.p.x.toFixed(2)},${e.p.y.toFixed(2)}|${bestHit.x.toFixed(2)},${bestHit.y.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    closedEndpoints.add(e);
    const bridgeThicknessM = Math.max(0.08, Math.min(0.5, e.thicknessM || bestTarget.thicknessM || 0.2));
    out.push({
      a: e.p,
      b: bestHit,
      lenM: legLen,
      thicknessM: bridgeThicknessM,
      connectedWallIds: [e.wallId, bestTarget.physicalWallId],
    });
  }

  // Pass 3: Collinear micro-gap healing (<= 0.45 m, narrower than any window or door leaf).
  // Heals facade/partition walls split by a CAD column, pilaster, or dimension tick.
  const MAX_COLLINEAR_MICRO_GAP_M = 0.45;
  for (let i = 0; i < open.length; i++) {
    const e = open[i]!;
    if (closedEndpoints.has(e)) continue;
    let bestF: typeof open[number] | null = null;
    let bestGap = MAX_COLLINEAR_MICRO_GAP_M + 1e-6;
    for (let j = i + 1; j < open.length; j++) {
      const f = open[j]!;
      if (closedEndpoints.has(f) || f.wallId === e.wallId) continue;
      // Opposite outward vectors on the same line
      if (dot(e.outward, f.outward) > -0.97) continue;
      const v = sub(f.p, e.p);
      const along = dot(v, e.outward);
      if (along < 0.04 || along >= bestGap) continue;
      const lateral = Math.abs(v.x * -e.outward.y + v.y * e.outward.x);
      if (lateral > Math.max(0.14, Math.min(e.thicknessM, f.thicknessM) * 0.7)) continue;
      bestGap = along;
      bestF = f;
    }
    if (!bestF) continue;
    if (openings.some((o) => ptSegDist(o.p, e.p, bestF!.p) < o.halfW + 0.08)) continue;
    if (walls.some((w) => w.physicalWallId !== e.wallId && w.physicalWallId !== bestF!.wallId && segmentIntersects(e.p, bestF!.p, w.startM, w.endM))) continue;
    const key = ['C', e.wallId, bestF.wallId, e.p.x.toFixed(2), e.p.y.toFixed(2), bestF.p.x.toFixed(2), bestF.p.y.toFixed(2)].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    closedEndpoints.add(e);
    closedEndpoints.add(bestF);
    const bridgeThicknessM = Math.max(0.08, Math.min(0.5, (e.thicknessM + bestF.thicknessM) * 0.5 || 0.2));
    out.push({
      a: e.p,
      b: bestF.p,
      lenM: dist(e.p, bestF.p),
      thicknessM: bridgeThicknessM,
      connectedWallIds: [e.wallId, bestF.wallId],
    });
  }

  return out;
}

/** §8 — corner point for an L-bridge. Extends each wall straight along its OWN axis
 *  to their line intersection (exact horizontal/vertical for axis-aligned walls, and
 *  exact angled miter for rotated wings). */
function cornerPoint(e: Vec2, dirE: Vec2, f: Vec2, dirF: Vec2, maxExtM = 2.0): Vec2 {
  const det = dirE.x * dirF.y - dirE.y * dirF.x;
  if (Math.abs(det) >= 0.5) {
    const dx = f.x - e.x;
    const dy = f.y - e.y;
    const t = (dx * dirF.y - dy * dirF.x) / det;
    const ix = { x: e.x + dirE.x * t, y: e.y + dirE.y * t };
    if (dist(e, ix) <= maxExtM * 1.5 && dist(f, ix) <= maxExtM * 1.5) return ix;
  }
  const eHorizontal = Math.abs(dirE.x) > Math.abs(dirE.y);
  if (eHorizontal) {
    return { x: f.x, y: e.y };
  }
  return { x: e.x, y: f.y };
}

const NON_WALL_LAYER_RE = /^(?:a[-_]?)?(?:door|glass\s*door|win(?:dow)?|furn(?:iture)?|loose\s*furn|stair|escalator|text|dim(?:ension)?|hatch|grid|sanitary|equip(?:ment)?|annot|title|border)/i;

function isEligibleWallCompletionSegment(s: RawSegment): boolean {
  if (s.hasStroke === false && (!s.hasFill || (s.fillShade ?? 1) > 0.9)) return false;
  if (typeof s.layer === 'string' && s.layer.trim() && NON_WALL_LAYER_RE.test(s.layer.trim())) return false;
  return true;
}

function areFaceStylesCompatible(s: RawSegment, t: RawSegment): boolean {
  const sHasStrokeInfo = typeof s.hasStroke === 'boolean';
  const tHasStrokeInfo = typeof t.hasStroke === 'boolean';
  if (sHasStrokeInfo && tHasStrokeInfo) {
    const sStroked = s.hasStroke === true && (s.strokeWidthPt ?? 1) > 0;
    const tStroked = t.hasStroke === true && (t.strokeWidthPt ?? 1) > 0;
    if (sStroked !== tStroked) return false;
  }
  const wA = s.strokeWidthPt ?? 0;
  const wB = t.strokeWidthPt ?? 0;
  if (wA > 0 && wB > 0 && Math.max(wA, wB) > 2.2 * Math.min(wA, wB)) return false;
  if (typeof s.shade === 'number' && typeof t.shade === 'number' && Math.abs(s.shade - t.shade) > 0.25) return false;
  return true;
}

function centrelineShadowsExistingWall(pair: FacePair, walls: AcceptedWall[]): boolean {
  const dAS_BS = dist(pair.faceAStart, pair.faceBStart);
  const dAS_BE = dist(pair.faceAStart, pair.faceBEnd);
  const bStart = dAS_BS <= dAS_BE ? pair.faceBStart : pair.faceBEnd;
  const bEnd = dAS_BS <= dAS_BE ? pair.faceBEnd : pair.faceBStart;
  const cStart = mid(pair.faceAStart, bStart);
  const cEnd = mid(pair.faceAEnd, bEnd);
  const cSeg: RawSegment = { id: pair.faceAId, a: cStart, b: cEnd };
  const cLen = dist(cStart, cEnd);
  if (!(cLen > 0)) return false;
  const cDir = segDir(cSeg);
  const cMid = segMid(cSeg);
  const [c0, c1] = projectOnto(cSeg, cDir);
  for (const w of walls) {
    const wl: RawSegment = { id: w.physicalWallId, a: w.startM, b: w.endM };
    const wLen = dist(w.startM, w.endM);
    if (!(wLen > 0)) continue;
    const wDir = segDir(wl);
    if (Math.abs(dot(cDir, wDir)) <= 0.95) continue;
    const perpD = distPointToSegLine(cMid, wl);
    if (perpD >= w.thicknessM * 0.5 + pair.perpendicularSeparationM * 0.5 + 0.10) continue;
    const [w0, w1] = projectOnto(wl, cDir);
    const ov = Math.max(0, Math.min(c1, w1) - Math.max(c0, w0));
    if (ov > 0.4 * Math.min(cLen, wLen)) return true;
  }
  return false;
}

/** Post-filter wall completion face pairs for style compatibility, existing-wall shadows, and stair/shelf ladders. */
function filterSpuriousFacePairs(
  facePairs: FacePair[],
  unclaimed: RawSegment[],
  existingWalls: AcceptedWall[],
  cfg: WallCompletionConfig,
): FacePair[] {
  if (facePairs.length === 0) return facePairs;
  const segById = new Map<string, RawSegment>(unclaimed.map((s) => [s.id, s]));
  const cell = cfg.cellSizeM;
  const grid = new Map<string, { seg: RawSegment; dir: Vec2; mid: Vec2 }[]>();
  const minRungLen = cfg.minFaceLengthM * 0.75;
  for (const seg of unclaimed) {
    if (segLength(seg) < minRungLen) continue;
    const sm = segMid(seg);
    const k = `${Math.floor(sm.x / cell)}:${Math.floor(sm.y / cell)}`;
    const arr = grid.get(k);
    const entry = { seg, dir: segDir(seg), mid: sm };
    if (arr) arr.push(entry);
    else grid.set(k, [entry]);
  }
  const alongCache = new Map<string, boolean>();
  const isAlongExisting = (seg: RawSegment): boolean => {
    let hit = alongCache.get(seg.id);
    if (hit === undefined) {
      hit = faceCollinearWithWall(seg, existingWalls);
      alongCache.set(seg.id, hit);
    }
    return hit;
  };

  return facePairs.filter((pair) => {
    if (!['MISSING_STRUCTURAL_WALL', 'MISSING_PARTITION', 'WALL_FACE_CONTINUATION'].includes(pair.candidateClassification)) {
      return true;
    }
    const s = segById.get(pair.faceAId);
    const t = segById.get(pair.faceBId);
    if (!s || !t) return false;
    if (!areFaceStylesCompatible(s, t)) return false;
    if (isAlongExisting(s) || isAlongExisting(t)) return false;
    if (centrelineShadowsExistingWall(pair, existingWalls)) return false;

    const axis = segDir(s);
    const normal = { x: -axis.y, y: axis.x };
    const cA = dot(s.a, normal);
    const cB = dot(t.a, normal);
    const cLo = Math.min(cA, cB);
    const cHi = Math.max(cA, cB);
    const cMid = (cLo + cHi) * 0.5;
    const sep = pair.perpendicularSeparationM;
    const [a0, a1] = projectOnto(s, axis);
    const [b0, b1] = projectOnto(t, axis);
    const ovStart = Math.max(a0, b0);
    const ovEnd = Math.min(a1, b1);
    const ovLen = Math.max(1e-6, ovEnd - ovStart);
    const pm = mid(segMid(s), segMid(t));
    const cx = Math.floor(pm.x / cell);
    const cy = Math.floor(pm.y / cell);
    const maxFaceW = Math.min(s.strokeWidthPt || Infinity, t.strokeWidthPt || Infinity);

    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const entries = grid.get(`${cx + dx}:${cy + dy}`);
      if (!entries) continue;
      for (const { seg: u, dir: du, mid: um } of entries) {
        if (u.id === s.id || u.id === t.id) continue;
        const ang = Math.acos(Math.max(-1, Math.min(1, Math.abs(dot(axis, du)))));
        if (ang > cfg.maxAngleDiffRad) continue;
        const [u0, u1] = projectOnto(u, axis);
        const uOv = Math.max(0, Math.min(ovEnd, u1) - Math.max(ovStart, u0));
        if (uOv < 0.55 * ovLen) continue;
        const cU = dot(um, normal);
        // Interior blocker (allow only a lighter centreline on thin walls)
        if (cU > cLo + 0.22 * sep && cU < cHi - 0.22 * sep) {
          const isCenterline = sep <= 0.25 && Math.abs(cU - cMid) <= 0.12 * sep &&
            (u.strokeWidthPt ?? 0) > 0 && maxFaceW < Infinity && u.strokeWidthPt! < 0.75 * maxFaceW;
          if (!isCenterline) return false;
        }
        // Ladder / stair-tread / shelving rung adjacent on either outer side at ~1x separation
        if ((cU >= cLo - 1.45 * sep && cU <= cLo - 0.60 * sep) || (cU >= cHi + 0.60 * sep && cU <= cHi + 1.45 * sep)) {
          return false;
        }
      }
    }
    return true;
  });
}

/** §13 — orchestrator: build the finalized wall network. */
export function completeWalls(input: WallCompletionInput): {
  registry: SourceOwnershipRegistry;
  facePairs: FacePair[];
  completionWalls: CompletionWall[];
  finalized: import('./types').FinalizedWallNetwork;
  /** Whether face pairing ran, or the drawing was too dense for it (FACE_PAIR_LIMITS). */
  facePairing: { skipped: false } | { skipped: true; tested: number; kept: number };
} {
  const cfg = { ...DEFAULT_WALL_COMPLETION_CONFIG, ...(input.config ?? {}) };
  const registry = buildSourceOwnershipRegistry(input);
  const remainingIds = new Set<string>(registry.remainingUnclaimedIds);
  const unclaimed = input.capturedLines.filter((s) => remainingIds.has(s.id) && isEligibleWallCompletionSegment(s));
  const protectedOpenings: ProtectedOpening[] = [
    ...input.acceptedWindows, ...input.acceptedDoors, ...(input.annotations ?? []),
  ].filter((o) => o.protectionStatus !== 'UNRESOLVED');

  // A drawing too dense for face pairing gives no face pairs; the bridges below still run.
  let facePairs: FacePair[];
  let facePairing: { skipped: false } | { skipped: true; tested: number; kept: number } = { skipped: false };
  try {
    const rawPairs = detectPairedFaces(unclaimed, cfg, protectedOpenings, input.acceptedPhysicalWalls, input.facePairLimits);
    facePairs = filterSpuriousFacePairs(rawPairs, unclaimed, input.acceptedPhysicalWalls, cfg);
  } catch (e) {
    if (!(e instanceof FacePairLimitError)) throw e;
    facePairs = [];
    facePairing = { skipped: true, tested: e.tested, kept: e.kept };
  }
  const completionWallsRaw = facePairs
    .filter((p) => ['MISSING_STRUCTURAL_WALL', 'MISSING_PARTITION', 'WALL_FACE_CONTINUATION'].includes(p.candidateClassification))
    .map((p) => deriveCompletionWall(p, cfg));

  // §13 de-duplicate: collinear/overlapping centreline candidates at the same
  // location (different source segment IDs) collapse into one completion wall.
  const completionWalls = dedupeCompletionWalls(completionWallsRaw, cfg);

  const partitionCompletions = completionWalls.filter((w) => w.classification === 'MISSING_PARTITION');

  // §8 — bridge open endpoints across gaps (L-corners, T-junctions & micro-gaps the paired
  // face detector cannot see). Emitted as SOURCE_PROVEN_ENDPOINT_EXTENSION.
  const bridges = extendOpenEndpoints(input.acceptedPhysicalWalls, protectedOpenings, cfg, unclaimed);
  const bridgeWalls: CompletionWall[] = bridges.map((br) => {
    const hashSrc = `bridge|${br.a.x.toFixed(3)}:${br.a.y.toFixed(3)}|${br.b.x.toFixed(3)}:${br.b.y.toFixed(3)}`;
    const completionWallId = `wc_${createHash('sha256').update(hashSrc).digest('hex').slice(0, 12)}`;
    const direction = norm(sub(br.b, br.a));
    return {
      completionWallId,
      classification: 'SOURCE_PROVEN_ENDPOINT_EXTENSION' as CandidateClass,
      faceA: br.connectedWallIds[0],
      faceB: br.connectedWallIds[1] ?? br.connectedWallIds[0],
      centrelineStartProjectM: br.a,
      centrelineEndProjectM: br.b,
      lengthM: br.lenM,
      thicknessM: br.thicknessM,
      direction,
      sourceSegmentIds: [],
      sourceOperationIds: [],
      connectedWallIds: br.connectedWallIds,
      endpointJunctions: br.connectedWallIds,
      sourceEvidence: `endpoint-bridge len=${br.lenM.toFixed(2)}m`,
      verdict: 'ACCEPT' as const,
    };
  });
  const allCompletionWalls = [...completionWalls, ...bridgeWalls];

  const finalizedPhysicalWalls: AcceptedWall[] = [
    ...input.acceptedPhysicalWalls,
    ...allCompletionWalls.map((w) => ({
      physicalWallId: w.completionWallId,
      startM: w.centrelineStartProjectM,
      endM: w.centrelineEndProjectM,
      thicknessM: w.thicknessM,
      sourceSegmentIds: w.sourceSegmentIds,
    })),
  ];

  const finalizedTopologyHash = createHash('sha256')
    .update(JSON.stringify(finalizedPhysicalWalls.map((w) => [w.physicalWallId, w.startM, w.endM])))
    .digest('hex');
  const wallCompletionHash = createHash('sha256')
    .update(JSON.stringify(completionWalls.map((w) => [w.completionWallId, w.classification, w.verdict])))
    .digest('hex');

  const finalized = {
    originalWalls: input.acceptedPhysicalWalls,
    completionWalls: allCompletionWalls,
    partitionCompletions,
    endpointExtensions: bridgeWalls.map((w) => ({
      physicalWallId: w.connectedWallIds[0],
      endpointSide: 'A' as const,
      originalEndpoint: w.centrelineStartProjectM,
      proposedFinalEndpoint: w.centrelineEndProjectM,
      extensionLengthM: w.lengthM,
      thicknessCompatibility: 1,
      hatchContinuation: false,
      nearestJunction: w.connectedWallIds[1] ?? null,
      openingConflict: false,
      furnitureConflict: false,
      classification: w.classification,
      confidence: 0.85,
    })),
    junctions: [],
    protectedOpenings,
    finalizedPhysicalWalls,
    rawWallCount: input.acceptedPhysicalWalls.length,
    finalizedWallCount: finalizedPhysicalWalls.length,
    finalizedTopologyHash,
    wallCompletionHash,
    rawGeometryHash: input.sourceHash,
    rawEvidenceHash: input.sourceHash,
  };
  return { registry, facePairs, completionWalls: allCompletionWalls, finalized, facePairing };
}

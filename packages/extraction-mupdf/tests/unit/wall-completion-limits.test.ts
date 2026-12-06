// Wall completion on a drawing too dense for face pairing, and the de-duplication of the
// completion walls, checked against the version that compared each wall with every kept one.
//
// A sheet whose furniture layer held 100,150 paths of one-point strokes (825,882 segments)
// gave face pairing tens of millions of pairs: minutes of work with the server busy, then
// "Set maximum size exceeded" and no completion walls at all. Face pairing now stops past
// FACE_PAIR_LIMITS and the drawing keeps its endpoint bridges.
import { describe, expect, it } from 'vitest';
import {
  completeWalls,
  dedupeCompletionWalls,
  detectPairedFaces,
  FACE_PAIR_LIMITS,
  FacePairLimitError,
  type WallCompletionInput,
} from '../../src/wall-completion/core';
import { DEFAULT_WALL_COMPLETION_CONFIG } from '../../src/wall-completion/types';
import type { AcceptedWall, CompletionWall, ProtectedOpening, RawSegment, Vec2, WallCompletionConfig } from '../../src/wall-completion/types';

const seg = (id: string, ax: number, ay: number, bx: number, by: number): RawSegment => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by } });

/** Furniture drawn as tight clusters of short parallel strokes (a hatched desk, say), 3 units apart. */
function denseFurniture(clusters: number, perCluster: number): RawSegment[] {
  const out: RawSegment[] = [];
  for (let c = 0; c < clusters; c++) {
    const ox = 100 + (c % 100) * 3;
    const oy = 100 + Math.floor(c / 100) * 3;
    for (let k = 0; k < perCluster; k++) out.push(seg(`v${c}:L${k}`, ox, oy + k * 0.01, ox + 1, oy + k * 0.01));
  }
  return out;
}

// Two walls whose ends leave an open corner between them: the endpoint bridge closes it.
const cornerWalls: AcceptedWall[] = [
  { physicalWallId: 'wa', startM: { x: 0, y: 0 }, endM: { x: 10, y: 0 }, thicknessM: 0.2 },
  { physicalWallId: 'wb', startM: { x: 11, y: 1 }, endM: { x: 11, y: 10 }, thicknessM: 0.2 },
];
const input = (capturedLines: RawSegment[], more: Partial<WallCompletionInput> = {}): WallCompletionInput => ({
  acceptedPhysicalWalls: cornerWalls,
  capturedLines,
  claimedSourceIds: [],
  acceptedWindows: [],
  acceptedDoors: [],
  scaleMmPerPt: 1000,
  sourceHash: 'test',
  ...more,
});

describe('wall completion on a drawing too dense for face pairing', () => {
  it('stops face pairing past its limits, quickly', () => {
    const lines = denseFurniture(1000, 200); // 200,000 strokes, about a million face pairs
    const t = Date.now();
    let error: unknown;
    try {
      detectPairedFaces(lines, DEFAULT_WALL_COMPLETION_CONFIG, [], cornerWalls);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FacePairLimitError);
    expect((error as FacePairLimitError).kept).toBe(FACE_PAIR_LIMITS.maxPairs + 1);
    expect(Date.now() - t).toBeLessThan(15000);
  });

  it('stops on the segment pairs looked at, too', () => {
    // strokes at many angles in one cell: few face pairs, very many pairs to look at
    const lines: RawSegment[] = [];
    for (let k = 0; k < 3000; k++) {
      const a = (k * 0.37) % Math.PI;
      lines.push(seg(`s${k}`, 0.5, 0.5, 0.5 + Math.cos(a), 0.5 + Math.sin(a)));
    }
    const limits = { maxTests: 1_000_000, maxPairs: FACE_PAIR_LIMITS.maxPairs };
    expect(() => detectPairedFaces(lines, DEFAULT_WALL_COMPLETION_CONFIG, [], [], limits)).toThrow(FacePairLimitError);
    try {
      detectPairedFaces(lines, DEFAULT_WALL_COMPLETION_CONFIG, [], [], limits);
    } catch (e) {
      expect((e as FacePairLimitError).tested).toBe(1_000_000);
    }
  });

  it('keeps the endpoint bridges of a drawing too dense for face pairing', () => {
    const dense = completeWalls(input(denseFurniture(1000, 200)));
    const bare = completeWalls(input([]));
    expect(dense.facePairing.skipped).toBe(true);
    expect(dense.facePairs).toEqual([]);
    expect(bare.facePairing).toEqual({ skipped: false });
    const bridges = bare.completionWalls.filter((w) => w.classification === 'SOURCE_PROVEN_ENDPOINT_EXTENSION');
    expect(bridges.length).toBeGreaterThan(0);
    expect(dense.completionWalls).toEqual(bare.completionWalls);
    expect(dense.finalized.finalizedWallCount).toBe(bare.finalized.finalizedWallCount);
  });

  it('changes nothing on a drawing within the limits', () => {
    // the 8 duplicate face pairs at one gap of wall-completion.test.ts, beside a little furniture
    const lines: RawSegment[] = [...denseFurniture(3, 40)];
    for (let k = 0; k < 8; k++) {
      lines.push(seg(`fa${k}`, 0, 10, 0, 15));
      lines.push(seg(`fb${k}`, 0.15, 10, 0.15, 15));
    }
    const walls: AcceptedWall[] = [{ physicalWallId: 'w0', startM: { x: 0, y: 10 }, endM: { x: 0, y: 9 }, thicknessM: 0.2 }, ...cornerWalls];
    const limited = completeWalls(input(lines, { acceptedPhysicalWalls: walls }));
    const unlimited = completeWalls(input(lines, { acceptedPhysicalWalls: walls, facePairLimits: { maxTests: Infinity, maxPairs: Infinity } }));
    expect(limited.facePairing).toEqual({ skipped: false });
    expect(limited.facePairs.length).toBeGreaterThan(100);
    expect(limited).toEqual(unlimited);
  });
});

// ── the earlier de-duplication, word for word ───────────────────────────────
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: Vec2) => Math.hypot(a.x, a.y);
const norm = (a: Vec2): Vec2 => { const l = len(a) || 1; return { x: a.x / l, y: a.y / l }; };
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

function dedupeEveryKept(walls: CompletionWall[], cfg: WallCompletionConfig): CompletionWall[] {
  const dupTolM = Math.min(0.12, cfg.maxSeparationM * 0.4);
  const prioritized = walls.map((wall, index) => ({ wall, index })).sort((a, b) =>
    Number(b.wall.verdict === 'ACCEPT') - Number(a.wall.verdict === 'ACCEPT') ||
    b.wall.lengthM - a.wall.lengthM || a.index - b.index,
  );
  const kept: typeof prioritized = [];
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
    const aDir = norm(aVec), bDir = norm(bVec);
    if (Math.abs(dot(aDir, bDir)) <= 0.98) return false;
    const bMid = mid(b);
    const offset = Math.abs((bMid.x - aStart.x) * aDir.y - (bMid.y - aStart.y) * aDir.x);
    if (offset > dupTolM) return false;
    const b0 = dot(sub(bStart, aStart), aDir), b1 = dot(sub(bEnd, aStart), aDir);
    const overlap = Math.max(0, Math.min(aLength, Math.max(b0, b1)) - Math.max(0, Math.min(b0, b1)));
    return overlap / Math.min(aLength, bLength) >= cfg.maxOverlapRatio;
  };
  for (const candidate of prioritized) {
    if (!kept.some((other) => isDupOf(candidate.wall, other.wall))) kept.push(candidate);
  }
  return kept.sort((a, b) => a.index - b.index).map(({ wall }) => wall);
}

/** A small deterministic random source, so a failing case can be run again. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function candidates(seed: number, count: number, spread: number): CompletionWall[] {
  const rnd = random(seed);
  const out: CompletionWall[] = [];
  for (let i = 0; i < count; i++) {
    // groups of near-copies at a few places, some reversed, some turned, a few odd numbers
    const g = Math.floor(rnd() * (count / 6));
    const gx = (g * 7.31) % spread;
    const gy = (g * 3.17) % spread;
    const ang = rnd() < 0.8 ? (g % 2) * (Math.PI / 2) : rnd() * Math.PI;
    const l = 1 + (g % 5);
    const j = () => (rnd() - 0.5) * 0.9;
    let a: Vec2 = { x: gx + j(), y: gy + j() };
    let b: Vec2 = { x: a.x + Math.cos(ang) * l + j() * 0.2, y: a.y + Math.sin(ang) * l + j() * 0.2 };
    if (rnd() < 0.3) [a, b] = [b, a];
    if (rnd() < 0.01) a = { x: Number.NaN, y: a.y };
    if (rnd() < 0.005) b = { x: b.x, y: Number.POSITIVE_INFINITY };
    out.push({
      completionWallId: `wc_${i}`,
      classification: 'MISSING_PARTITION',
      faceA: `a${i}`, faceB: `b${i}`,
      centrelineStartProjectM: a, centrelineEndProjectM: b,
      lengthM: dist(a, b), thicknessM: 0.1,
      direction: norm(sub(b, a)),
      sourceSegmentIds: [], sourceOperationIds: [], connectedWallIds: [], endpointJunctions: [],
      sourceEvidence: '', verdict: 'ACCEPT',
    });
  }
  return out;
}

describe('wall completion: de-duplication by grid cell', () => {
  it('keeps the same walls, in the same order, as comparing with every kept wall', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const walls = candidates(seed, 3000, 40);
      const expected = dedupeEveryKept(walls, DEFAULT_WALL_COMPLETION_CONFIG);
      const found = dedupeCompletionWalls(walls, DEFAULT_WALL_COMPLETION_CONFIG);
      expect(expected.length).toBeLessThan(walls.length); // there were copies to drop
      expect(found.map((w) => w.completionWallId)).toEqual(expected.map((w) => w.completionWallId));
    }
  });

  it('agrees where cells meet and on negative coordinates', () => {
    const at = (id: string, ax: number, ay: number, bx: number, by: number): CompletionWall => ({
      ...candidates(0, 1, 1)[0]!, completionWallId: id,
      centrelineStartProjectM: { x: ax, y: ay }, centrelineEndProjectM: { x: bx, y: by },
    });
    const walls = [
      at('a', -0.61, 0, -0.61, 2), at('b', -0.59, 0.01, -0.59, 2.01), // either side of a cell edge
      at('c', 0.59, -3, 0.59, -1), at('d', 0.61, -3, 0.61, -1),
      at('e', 1.19, 5, 3.19, 5), at('f', 1.21, 5.05, 3.21, 5.05), // near-copy across a cell edge
      at('g', 0, 0, 0, 0), at('h', 0.3, 0, 0.3, 0), // no length at all
    ];
    expect(dedupeCompletionWalls(walls, DEFAULT_WALL_COMPLETION_CONFIG).map((w) => w.completionWallId))
      .toEqual(dedupeEveryKept(walls, DEFAULT_WALL_COMPLETION_CONFIG).map((w) => w.completionWallId));
  });

  it('collapses overlapping wall fragments and keeps the longest representative', () => {
    const at = (id: string, ax: number, ay: number, bx: number, by: number, faceA: string, faceB: string): CompletionWall => ({
      ...candidates(0, 1, 1)[0]!, completionWallId: id, faceA, faceB,
      centrelineStartProjectM: { x: ax, y: ay }, centrelineEndProjectM: { x: bx, y: by },
      lengthM: Math.hypot(bx - ax, by - ay),
    });
    const walls = [
      at('fragment', 1, 0, 4, 0, 'shared-face', 'fragment-face'),
      at('complete', 0, 0, 6, 0, 'shared-face', 'complete-face'),
      at('parallel-wall', 0, 0.2, 6, 0.2, 'shared-face', 'parallel-face'),
    ];
    expect(dedupeCompletionWalls(walls, DEFAULT_WALL_COMPLETION_CONFIG).map((w) => w.completionWallId))
      .toEqual(['complete', 'parallel-wall']);
  });

  it('stays quick with very many distinct walls', () => {
    const walls = candidates(9, 120_000, 4000);
    const t = Date.now();
    const kept = dedupeCompletionWalls(walls, DEFAULT_WALL_COMPLETION_CONFIG);
    expect(Date.now() - t).toBeLessThan(3000);
    expect(kept.length).toBeGreaterThan(10_000);
  });
});

describe('wall completion: L-corner bridges and stair-ladder filtering', () => {
  it('closes open 90-degree L-corners even when windows sit 0.6–1.5 m down the wall, while still protecting corner openings', () => {
    const walls: AcceptedWall[] = [
      { physicalWallId: 'h', startM: { x: 0, y: 0 }, endM: { x: 4.0, y: 0 }, thicknessM: 0.2 },
      { physicalWallId: 'v', startM: { x: 4.5, y: 0.5 }, endM: { x: 4.5, y: 4.0 }, thicknessM: 0.2 },
    ];
    const nearbyWindow: ProtectedOpening = {
      openingId: 'win-near',
      openingType: 'WINDOW',
      selectedPhysicalWallId: 'h',
      worldStart: { x: 2.5, y: 0 },
      worldEnd: { x: 3.3, y: 0 },
      worldCentre: { x: 2.9, y: 0 }, // 1.1 m from open corner — previously killed by +2.0m bug
      widthM: 0.8,
      confidence: 'VERIFIED',
      protectionStatus: 'VERIFIED_OPENING',
    };
    const resNear = completeWalls({
      acceptedPhysicalWalls: walls,
      capturedLines: [],
      claimedSourceIds: [],
      acceptedWindows: [nearbyWindow],
      acceptedDoors: [],
      scaleMmPerPt: 17.5,
      sourceHash: 'lcorner-near',
      config: { joinTolM: 0.35, maxAutoExtensionM: 2 },
    });
    const bridgesNear = resNear.completionWalls.filter((c) => c.classification === 'SOURCE_PROVEN_ENDPOINT_EXTENSION');
    expect(bridgesNear).toHaveLength(2);

    const blockingDoor: ProtectedOpening = {
      openingId: 'door-corner',
      openingType: 'DOOR',
      worldStart: { x: 4.1, y: 0.0 },
      worldEnd: { x: 4.5, y: 0.0 },
      worldCentre: { x: 4.45, y: 0.05 }, // sits right in the corner gap
      widthM: 0.9,
      confidence: 'VERIFIED',
      protectionStatus: 'VERIFIED_OPENING',
    };
    const resBlocked = completeWalls({
      acceptedPhysicalWalls: walls,
      capturedLines: [],
      claimedSourceIds: [],
      acceptedWindows: [],
      acceptedDoors: [blockingDoor],
      scaleMmPerPt: 17.5,
      sourceHash: 'lcorner-blocked',
      config: { joinTolM: 0.35, maxAutoExtensionM: 2 },
    });
    expect(resBlocked.completionWalls.filter((c) => c.classification === 'SOURCE_PROVEN_ENDPOINT_EXTENSION')).toHaveLength(0);
  });

  it('rejects stair-tread ladders while keeping genuine 2-face missing partitions connected to existing walls', () => {
    const anchor: AcceptedWall = { physicalWallId: 'wAnchor', startM: { x: -2, y: 0 }, endM: { x: 0, y: 0 }, thicknessM: 0.2 };
    const stairTreads: RawSegment[] = [0, 0.28, 0.56, 0.84].map((x, idx) => ({
      id: `tread_${idx}`,
      a: { x, y: 0 },
      b: { x, y: 3.0 },
    }));
    const stairRes = completeWalls({
      acceptedPhysicalWalls: [anchor],
      capturedLines: stairTreads,
      claimedSourceIds: [],
      acceptedWindows: [],
      acceptedDoors: [],
      scaleMmPerPt: 17.5,
      sourceHash: 'stair-ladder',
    });
    expect(stairRes.completionWalls.filter((c) => c.classification === 'MISSING_PARTITION' || c.classification === 'MISSING_STRUCTURAL_WALL')).toHaveLength(0);

    const realPartitionFaces: RawSegment[] = [
      { id: 'pf_a', a: { x: 0, y: 0 }, b: { x: 0, y: 3.0 } },
      { id: 'pf_b', a: { x: 0.22, y: 0 }, b: { x: 0.22, y: 3.0 } },
    ];
    const partRes = completeWalls({
      acceptedPhysicalWalls: [anchor],
      capturedLines: realPartitionFaces,
      claimedSourceIds: [],
      acceptedWindows: [],
      acceptedDoors: [],
      scaleMmPerPt: 17.5,
      sourceHash: 'real-part',
    });
    expect(partRes.completionWalls.filter((c) => c.classification === 'MISSING_PARTITION')).toHaveLength(1);
  });
});

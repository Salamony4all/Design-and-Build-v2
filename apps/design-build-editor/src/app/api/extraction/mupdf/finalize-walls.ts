import { createHash } from 'node:crypto';

type Point = { x: number; y: number };
type Straight = {
  startM: Point;
  endM: Point;
  thicknessM: number;
  heightM?: number;
  metadata?: { glass?: boolean };
};
type Curve = { start: Point; end: Point; thicknessM: number; curveOffset: number; kind: string };
type Candidate = {
  centrelineStartPascal: Point;
  centrelineEndPascal: Point;
  thicknessM: number;
  verdict: 'ACCEPT' | 'REVIEW';
  classification: string;
};
type Issue = { reason: string; openingId?: string; hostId?: string };

function hash(rows: unknown[][]) {
  return createHash('sha256')
    .update(JSON.stringify(rows.map((row) => JSON.stringify(row)).sort()))
    .digest('hex');
}

const point = (p: Point) => [p.x, p.y];

// Only emitted geometry belongs in these hashes. Source IDs, timings and review
// evidence can change without changing the installed walls.
export function summarizeWalls<T extends Candidate>(
  straight: Straight[],
  curves: Curve[],
  candidates: T[],
  completionIssues: Issue[],
) {
  const completionWalls = candidates.filter((c) => c.verdict === 'ACCEPT' && !completionIssues.length);
  const completionReviews = candidates
    .filter((c) => c.verdict === 'REVIEW' || completionIssues.length)
    .map((c) => ({
      ...c,
      verdict: 'REVIEW' as const,
      reason: completionIssues[0]?.reason ?? c.classification,
    }));
  const pieces = completionWalls.map((c) => [
    'completion',
    point(c.centrelineStartPascal),
    point(c.centrelineEndPascal),
    c.thicknessM,
  ]);
  const originalWallCount = straight.length + curves.length;
  return {
    originalWallCount,
    completionWalls,
    completionReviews,
    completionIssues,
    completionReviewCount: completionReviews.length,
    completionWallCount: completionWalls.length,
    finalizedWallCount: originalWallCount + completionWalls.length,
    wallCompletionHash: hash(pieces),
    finalizedTopologyHash: hash([
      ...straight.map((w) => [
        'wall',
        point(w.startM),
        point(w.endM),
        w.thicknessM,
        w.heightM,
        !!w.metadata?.glass,
      ]),
      ...curves.map((w) => ['curve', point(w.start), point(w.end), w.thicknessM, w.curveOffset, w.kind]),
      ...pieces,
    ]),
  };
}

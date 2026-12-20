import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { expect, it } from 'vitest';
import { POST } from './route';
import { summarizeWalls } from './finalize-walls';

const start = { x: 0, y: 0 };
const end = { x: 1, y: 1 };
const candidate = {
  classification: 'wall',
  verdict: 'ACCEPT' as const,
  sourceSegmentIds: ['line-1'],
  centrelineStartPascal: start,
  centrelineEndPascal: end,
  thicknessM: 0.2,
};

it('keeps unsafe repairs available for review and excludes them from both hashes', () => {
  const curve = { start, end, kind: 'glass', curveOffset: 0.3, thicknessM: 0.1 };
  const issue = { reason: 'missing-opening-protection', openingId: 'd' };
  const result = summarizeWalls([], [curve], [candidate], [issue]);
  const baseline = summarizeWalls([], [curve], [], []);
  expect(result).toMatchObject({
    finalizedWallCount: 1,
    completionWalls: [],
    completionReviewCount: 1,
    completionReviews: [{ ...candidate, verdict: 'REVIEW', reason: issue.reason }],
    finalizedTopologyHash: baseline.finalizedTopologyHash,
    wallCompletionHash: baseline.wallCompletionHash,
  });
  expect(summarizeWalls([], [curve], [candidate], []).finalizedTopologyHash).not.toBe(
    result.finalizedTopologyHash,
  );
  expect(summarizeWalls([], [{ ...curve, curveOffset: 0.2 }], [], []).finalizedTopologyHash).not.toBe(
    result.finalizedTopologyHash,
  );
});

it('emits the same geometry and source IDs in both CODE_06 modes', async () => {
  const pdf = readFileSync(new URL('../../../../../public/CODE_06.pdf', import.meta.url));
  async function extract(stream: boolean) {
    const response = await POST(
      new NextRequest('http://localhost/api/extraction/mupdf?furniture=on&stream=' + stream, {
        method: 'POST',
        headers: { 'content-type': 'application/pdf' },
        body: pdf,
      }),
    );
    expect(response.status).toBe(200);
    const stages = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const stage = (name: string) => (stream ? stages.find((s) => s.type === name) : stages[0]);
    const w = stage('stage-walls');
    expect(w.finalizedWallCount).toBe(
      w.result.walls.length + w.curvedWalls.length + w.completionWalls.length,
    );
    return {
      walls: w.result.walls,
      curves: w.curvedWalls,
      completions: w.completionWalls,
      reviews: w.completionReviews,
      issues: w.completionIssues,
      columns: w.columnContracts,
      topology: w.finalizedTopologyHash,
      hash: w.wallCompletionHash,
      windows: stage('stage-windows').windowSpecs,
      doors: stage('stage-doors').acceptedDoors,
      furniture: stage('stage-furniture').furniture.pieces,
    };
  }
  expect(await extract(true)).toEqual(await extract(false));
}, 120000);

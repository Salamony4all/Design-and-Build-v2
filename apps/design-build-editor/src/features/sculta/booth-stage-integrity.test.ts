import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../../app/api/models/booth/stage/route';
import { callBoothAi } from './booth-ai-provider';
import { compileScultaServerRequest, ScultaScriptRejected } from './compile-sculta-server';
import { runStage, stageGeometry } from './booth-stage-runner';
import type { ScultaCompiledAssemblyResult } from './sculta-templates';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=';
const provider = { providerType: 'gemini' as const, apiKey: 'test-only', modelId: 'gemini-3.5-helium',
  modelCandidates: ['gemini-4-hydrogen'] };
const pair = { referenceImageDataUrl: 'data:image/png;base64,' + png, currentPreviewPngBase64: png };
const pass = { score: 97, passed: true, verdict: 'Close visual match' };
const parts = Array.from({ length: 161 }, (_, i) => ({ name: 'rib_' + i, supported: true }));
const gemini = (text: string) => Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
async function check(body: Record<string, unknown>, useKey = true) {
  const res = await POST(new NextRequest('http://localhost/api/models/booth/stage', {
    method: 'POST',
    headers: useKey ? { 'x-db-provider': Buffer.from(JSON.stringify(provider)).toString('base64') } : {},
    body: JSON.stringify({ stageKind: 'design-check', existingParts: parts, round: 7, attempt: 1, ...body }),
  }));
  return JSON.parse((await res.text()).trim().split('\n').at(-1)!);
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([
  [422, 'Invalid part', true], [500, 'line 2: invalid op', true],
  [500, 'Service unavailable', false], [401, 'Unauthorized', false],
] as const)('only offers script errors for repair on %s (%s)', async (status, error, repairable) => {
  vi.stubEnv('SCULTA_WORKER_URL', 'http://mock.worker');
  vi.stubEnv('SCULTA_CLI_PATH', '');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ok: false, error}, {status})));
  const result = await compileScultaServerRequest({ script: 'a = box(1,2,3)' })
    .catch((reason: unknown) => reason);
  expect(result).toBeInstanceOf(Error);
  expect(result instanceof ScultaScriptRejected).toBe(repairable);
});

describe('visual checks and independent workshop gate', () => {
  it.each([{}, { currentPreviewPngBase64: png }, { ...pair, currentPreviewPngBase64: 'broken'.repeat(100) }])(
    'does not need a key or spend credits when the pair is incomplete', async body => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      expect(await check(body, false)).toMatchObject({ type: 'design-check', check: {
        round: 7, partCount: 161, scored: false, score: null, visualPassed: false, passed: false,
      } });
      expect(fetch).not.toHaveBeenCalled();
    });
  it.each([['billing cap', 429], ['bad JSON', 200], ['{}', 200], ['', 200]] as const)(
    'reports %s without scoring or charging a backup provider', async (text, status) => {
      const fetch = vi.fn(async () => status === 200 ? gemini(text) : new Response(text, { status }));
      vi.stubGlobal('fetch', fetch);
      const result = await check(pair);
      expect(result.type).toBe('error');
      expect(result.check).toBeUndefined();
      if (status === 429) {
        expect(result.message).toContain(text);
        expect(result.quotaStop).toBe(true);
      }
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  it.each([
    { prevClashCount: 4 }, { workshopWarningCount: 2 },
    { existingContacts: [{ a: 'a', b: 'b', kind: 'NearGap' }] },
    { existingLintFindings: [{ code: 'THIN_WALL' }] },
    { existingParts: [...parts.slice(0, 160), { name: 'last', supported: false }] },
  ])('keeps visual success separate from fabrication readiness', async body => {
    vi.stubGlobal('fetch', vi.fn(async () => gemini(JSON.stringify(pass))));
    expect(await check({ ...pair, ...body })).toMatchObject({ type: 'design-check', check: {
      scored: true, visualPassed: true, score: 97, passed: false, fabricationReady: false,
    } });
  });
  it('distinguishes the seventh historical check from an invalid seventh attempt', async () => {
    const fetch = vi.fn(async () => gemini(JSON.stringify(pass)));
    vi.stubGlobal('fetch', fetch);
    expect((await check({ ...pair, attempt: 6 })).check).toMatchObject({ round: 7, passed: true });
    expect((await check({ ...pair, attempt: 7 })).type).toBe('error');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('keeps unsummarized support and warnings past the prompt boundary', () => {
    const g = stageGeometry({ manifest: {
      instances: parts.map((p, i) => ({ instanceId: p.name, supported: i !== 160 })), parts: [{}],
      lintFindings: Array.from({ length: 401 }, () => ({ code: 'THIN_WALL' })),
    } } as unknown as ScultaCompiledAssemblyResult);
    expect(g.existingParts[160]).toMatchObject({ name: 'rib_160', supported: false });
    expect(g.workshopWarningCount).toBe(401);
    expect(g.existingLintFindings).toHaveLength(400);
  });
  it('does not retry timed out requests and rejects exhausted budgets before fetch', async () => {
    const fetch = vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    vi.stubGlobal('fetch', fetch);
    const result = await callBoothAi(provider, 'sys', 'prompt', [], { deadlineMs: Date.now() + 3000 });
    expect(result.error).toMatch(/budget/);
    expect(fetch).not.toHaveBeenCalled();
    expect((await check(pair)).type).toBe('error');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not treat permitted allowedJoint intersections as clashes or workshop warnings', async () => {
    const fetch = vi.fn(async () => gemini(JSON.stringify(pass)));
    vi.stubGlobal('fetch', fetch);
    const g = stageGeometry({
      manifest: {
        instances: parts.map((p) => ({ instanceId: p.name, supported: true })),
        parts: [{}],
        clashCount: 0,
        verified: true,
        lintClean: false,
        warnings: [],
        contacts: [{ a: 'rib_0', b: 'rib_1', kind: 'Intersecting', allowedJoint: true }],
        lintFindings: [{ code: 'PART_INTERSECTION', part: 'rib_0<->rib_1', message: 'dado joint' }],
      },
    } as unknown as ScultaCompiledAssemblyResult);
    expect(g.workshopWarningCount).toBe(0);
    expect(await check({ ...pair, ...g })).toMatchObject({
      type: 'design-check',
      check: {
        scored: true,
        visualPassed: true,
        clashCount: 0,
        workshopWarningCount: 0,
        fabricationReady: true,
        passed: true,
      },
    });
  });

  it('rejects an interrupted, malformed or aborted stream before writing geometry', async () => {
    const abort = new AbortController();
    const fetch = vi.fn(async () => new Response('{"type":"status","message":"starting"}\n'));
    vi.stubGlobal('fetch', fetch);
    await expect(runStage('compiled', {}, {})).rejects.toThrow(/No compiled/);
    fetch.mockResolvedValueOnce(new Response('{"type":"compiled"}\ntruncated'));
    await expect(runStage('compiled', {}, {})).rejects.toThrow();
    abort.abort();
    await expect(runStage('compiled', {}, {}, undefined, abort.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

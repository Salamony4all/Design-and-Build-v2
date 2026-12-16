import { afterEach, expect, it, vi } from 'vitest';
import type { PreparedView } from './capture-view';
import { sceneLockFailure, scoreRenderFidelity, type FidelityReport } from './geometry-fidelity';
import { renderPhotoreal } from './render-client';

vi.mock('@/features/providers/browser-provider-store', () => ({ providerRequestHeaders: () => ({}) }));
vi.mock('@/features/furniture/product-refs', () => ({ productRef: () => undefined }));
vi.mock('./geometry-fidelity', async (original) => ({
  ...(await original<typeof import('./geometry-fidelity')>()),
  scoreRenderFidelity: vi.fn(),
}));

const view: PreparedView = {
  width: 1536, height: 658, aspect: { label: '21:9', ratio: 21 / 9 },
  dataUrl: 'capture', viewKind: 'interior', edgeGuideUrl: 'lines', depthGuideUrl: 'depth', edgeOverlayUrl: 'overlay',
};
const addedEdges: FidelityReport = {
  score: 0.69, added: 0.215, recallAligned: 0.895, outside: 0, precision: 0.81,
  shift: { dx: 0, dy: 0 }, width: 384, height: 165, aspectMismatch: false, modelEdgePixels: 3100,
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('separates added edges from loss of alignment and keeps the original cutoffs', () => {
  expect(sceneLockFailure(addedEdges)).toMatch(/69\.0%.*72\.0%.*21\.5%.*away/);
  expect(sceneLockFailure({ ...addedEdges, recallAligned: 0.73 })).toContain('73.0% of the model edges');
  expect(sceneLockFailure({ ...addedEdges, recallAligned: 0.76, score: 0.72 })).toBeNull();
});

it.each(['below threshold', 'aligned', 'scoring unavailable'])('keeps the first image and publishes it once when %s', async condition => {
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body))).toMatchObject({ image: 'capture', edgeGuide: 'lines', depthGuide: 'depth', strict: false });
    return Response.json({ ok: true, model: 'test', modelLabel: 'Test model', image: 'original', renderId: 'id' });
  });
  const dispatchEvent = vi.fn();
  vi.stubGlobal('window', { dispatchEvent });
  vi.stubGlobal('fetch', send);
  const report = condition === 'aligned'
    ? { ...addedEdges, added: 0.1, score: 0.89 }
    : { ...addedEdges, added: 0.338, score: 0.365 };
  if (condition === 'scoring unavailable') vi.mocked(scoreRenderFidelity).mockRejectedValueOnce(new Error('No canvas'));
  else vi.mocked(scoreRenderFidelity).mockResolvedValueOnce(report);
  const stages: string[] = [];
  const output = await renderPhotoreal(view, { style: 'daylight', tier: 'fast', onStage: s => stages.push(s.key) });
  expect(output).toMatchObject({ imageUrl: 'original', attempts: 1, view });
  expect(output.fidelity).toEqual(condition === 'scoring unavailable' ? undefined : report);
  expect(stages.at(-1)).toBe('done');
  expect(send).toHaveBeenCalledTimes(1);
  expect(dispatchEvent).toHaveBeenCalledTimes(1);
  expect(dispatchEvent.mock.calls[0][0].detail).toBe(output);
});

it('reports a real provider error without a second generation', async () => {
  const send = vi.fn(async () => Response.json({ ok: false, code: 'RENDER_RATE_LIMIT', error: 'Quota exhausted' }, { status: 429 }));
  vi.stubGlobal('fetch', send);
  await expect(renderPhotoreal(view, { style: 'daylight', tier: 'fast' })).rejects.toMatchObject({ code: 'RENDER_RATE_LIMIT' });
  expect(send).toHaveBeenCalledTimes(1);
});

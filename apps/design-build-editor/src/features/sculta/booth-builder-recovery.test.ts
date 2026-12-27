import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeProgressiveBuildPlan } from './booth-progressive';
import { runProgressiveScultaBoothBuild, runBoothDesignCheckAndDevelop,
  runProgressiveScultaPolish, reconstructResumeCheckpointFromNode, type SceneAnchorContext } from './booth-builder-client';
import { readBoothProcessFromNode } from './booth-process-state';

const scene = vi.hoisted(() => ({
  nodes: {} as Record<string, Record<string, unknown>>,
  updateNode(id: string, patch: Record<string, unknown>) {
    if (!this.nodes[id]) throw new Error('Deleted node');
    this.nodes[id] = { ...this.nodes[id], ...patch };
  },
  createNodes(ops: {node: {id: string}}[]) { for (const { node } of ops) this.nodes[node.id] = node; },
}));
vi.mock('design-build-simplified-viewer-shell', () => ({ getPascalStores: () => ({
  useScene: { getState: () => scene },
}) }));
vi.mock('@/harness/ai-scene-install', () => ({ uid: (prefix: string) => prefix + '_1' }));
vi.mock('../furniture/plan-furniture', () => ({ registerManagedGlbBlob: () => 'blob:local' }));
vi.mock('../viewer-interaction/scene-history', () => ({ notifySceneMutated: vi.fn() }));
vi.mock('./compile-sculta-client', () => ({}));
vi.mock('../providers/browser-provider-store', () => ({
  PROVIDER_HEADER: 'x-db-provider', providerRequestHeaders: () => ({}), loadBrowserRegistry: () => ({providers: []}),
}));

const anchor: SceneAnchorContext = { mode: 'picked-point', label: 'Origin', centerM: [1, 2],
  existingWallCount: 0, hasSlab: true, availableFloorMm: [8000, 8000], ceilingHeightMm: 3600 };
const plan = normalizeProgressiveBuildPlan({ title: 'Pavilion',
  overallMm: { W: 4000, D: 3000, H: 3200 }, floor: { mode: 'none', heightMm: 0 } });
const start = { type: 'plan', plan, stages: [{id: 'wall', shortLabel: 'Wall', title: 'Wall', instruction: 'Wall'}] };
const manifest = { name: 'Pavilion', sourceEngine: 'sculta-worker', overallMm: [4000, 3000, 3200],
  parts: [{ name: 'a', qty: 1 }], instances: [{ instanceId: 'a', supported: true }], clashCount: 0,
  contacts: [], verified: true, warnings: [] };
function compiled(script: string, svg = '<svg/>', stepBase64 = 'c3RlcA==') {
  return { type: 'compiled', script, compiled: { ok: true, engine: 'sculta-worker', script,
    glbBase64: 'Z2xi', params: {}, paramSchema: [], manifest, stepBase64, svg, warnings: [] } };
}
const check = (passed: boolean) => ({ type: 'design-check', check: {
  scored: true, score: passed ? 95 : 55, visualPassed: passed, fabricationReady: true,
  passed, verdict: 'ok', matchedFeatures: [], missingFeatures: [], geometryFixes: [], partCount: 1,
  clashCount: 0, floatingCount: 0, modelUsed: 'test', nextDevelopmentBrief: 'adjust' } });
const requests: Record<string, unknown>[] = [];
const queue: unknown[] = [];
const id = 'item_1';
function processState() { return readBoothProcessFromNode(scene.nodes[id])!; }
function resume() {
  const cp = reconstructResumeCheckpointFromNode(id, scene.nodes[id]);
  expect(cp).not.toBeNull();
  return runProgressiveScultaBoothBuild({ anchor, resumeFrom: cp });
}
function polish() {
  return runProgressiveScultaPolish({ existingNodeId: id, boothGroupId: 'booth_1',
    title: 'Pavilion', anchor, currentScript: 'stale draft' });
}
beforeEach(() => {
  scene.nodes = { level: { id: 'level', type: 'level' } };
  queue.length = requests.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    const next = queue.shift();
    if (!next) throw new Error('Unexpected extra request');
    const event = typeof next === 'function' ? next() : next;
    return new Response(JSON.stringify(event) + '\n');
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('builder recovery and in-flight edits', () => {
  it('persists the real provider failure and resumes the check only', async () => {
    queue.push(start, compiled('wall'), { type: 'error', message: '429 billing cap' });
    await expect(runProgressiveScultaBoothBuild({ anchor })).rejects.toThrow(/billing cap/);
    expect(processState()).toMatchObject({ status: 'paused', designChecks: [],
      resumeState: { phase: 'design-check', devRound: 1 } });
    expect(processState().stages.at(-1)?.detail).toContain('billing cap');
    queue.push(check(true));
    await resume();
    expect(requests.map(r => r.stageKind)).toEqual(['plan', 'build-stage', 'design-check', 'design-check']);
    expect(processState()).toMatchObject({ status: 'completed', exportStatus: 'complete', resumeState: null });
  });
  it('resumes development in round two and never reuses the previous STEP/SVG', async () => {
    const ac = new AbortController();
    queue.push(start, compiled('wall'), check(false), compiled('revision 2'), check(false),
      () => { ac.abort(); return compiled('discard'); });
    await expect(runProgressiveScultaBoothBuild({ anchor, signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(processState().resumeState).toMatchObject({ phase: 'develop', devRound: 2 });
    queue.push(compiled('revision 3', ''), check(true), compiled('revision 3', '', ''));
    await expect(resume()).rejects.toThrow(/STEP or SVG missing/);
    expect(requests[6]).toMatchObject({ stageKind: 'develop', round: 2, currentScript: 'revision 2' });
    expect(processState()).toMatchObject({ status: 'paused', exportStatus: 'missing-step-svg',
      resumeState: { phase: 'finalize', hasFinalStepSvg: false } });
    queue.push(compiled('revision 3'));
    await resume();
    expect(requests.at(-1)).toMatchObject({ stageKind: 'finalize', currentScript: 'revision 3' });
    expect(processState().designChecks?.map(c => c.round)).toEqual([1, 2, 3]);
  });
  it('keeps a canceled finalization retryable without paying for another check', async () => {
    const ac = new AbortController();
    queue.push(start, compiled('wall', '<svg/>', ''), check(true), () => { ac.abort(); return compiled('wall'); });
    await expect(runProgressiveScultaBoothBuild({ anchor, signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(processState().resumeState?.phase).toBe('finalize');
    queue.push(compiled('wall'));
    await resume();
    expect(requests.filter(r => r.stageKind === 'design-check')).toHaveLength(1);
  });
  it('keeps current transforms and reads live source for polish', async () => {
    queue.push(start, compiled('live wall'), check(true), () => {
      scene.updateNode(id, {position: [6, 0, 5], rotation: [0, 1.5, 0]});
      return compiled('new wall');
    });
    await runProgressiveScultaBoothBuild({ anchor });
    await polish();
    expect(requests.at(-1)?.currentScript).toBe('live wall');
    expect(scene.nodes[id]).toMatchObject({position: [6, 0, 5], rotation: [0, 1.5, 0]});
  });
  it.each(['edit', 'delete', 'undo'])('refuses a late result after %s', async action => {
    queue.push(start, compiled('first'), check(true), () => {
      if (action === 'delete') delete scene.nodes[id];
      else {
        const meta = scene.nodes[id]!.metadata as { scultaAssembly: { sourceScript: string }, boothProcess: {revision: number} };
        if (action === 'edit') meta.scultaAssembly.sourceScript = 'edited';
        else meta.boothProcess.revision--;
      }
      return compiled('late');
    });
    await runProgressiveScultaBoothBuild({ anchor });
    await expect(polish()).rejects.toThrow(/changed or was deleted/);
    if (action === 'delete') expect(scene.nodes[id]).toBeUndefined();
    else expect(JSON.stringify(scene.nodes[id])).not.toContain('"late"');
  });
  it('keeps per-run attempts separate from the lifetime count, including after the history cap', async () => {
    queue.push(start, compiled('first'), check(true));
    await runProgressiveScultaBoothBuild({ anchor });
    for (let i = 0; i < 14; i++) {
      queue.push(check(true));
      await runBoothDesignCheckAndDevelop({ existingNodeId: id });
    }
    expect(requests.at(-1)).toMatchObject({ stageKind: 'design-check', round: 15, attempt: 1 });
    expect(processState().designChecks).toHaveLength(12);
  });

  it('does not advance checkpoint when build-stage or develop acceptGeometry aborts', async () => {
    const ac = new AbortController();
    queue.push(start, compiled('stage1'), () => {
      ac.abort();
      return compiled('bad_stage_ignored');
    });
    const stages2 = [
      { id: 's1', shortLabel: 'S1', title: 'S1', instruction: 'S1' },
      { id: 's2', shortLabel: 'S2', title: 'S2', instruction: 'S2' },
    ];
    queue.length = 0;
    queue.push({ type: 'plan', plan, stages: stages2 }, compiled('stage1'), () => {
      ac.abort();
      return compiled('stage2_aborted');
    });
    await expect(runProgressiveScultaBoothBuild({ anchor, signal: ac.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(processState().stagesCompleted).toBe(1);
    expect(processState().resumeState).toMatchObject({ phase: 'stages', nextStageIndex: 1 });

    // Also verify develop abort does NOT bump phase or devRound
    const ac2 = new AbortController();
    queue.length = 0;
    queue.push({ type: 'plan', plan, stages: stages2 }, compiled('s1'), compiled('s2'), check(false), () => {
      ac2.abort();
      return compiled('dev_aborted');
    });
    scene.nodes = { level: { id: 'level', type: 'level' } };
    await expect(runProgressiveScultaBoothBuild({ anchor, signal: ac2.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(processState().resumeState).toMatchObject({ phase: 'develop', devRound: 1 });
  });
});

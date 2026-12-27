import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { POST } from '../../app/api/models/sculta/deterministic/route';
import { usePlacementPickStore } from '../viewer-interaction/placement-pick-store';

describe('placement-pick-store model studio launch wiring', () => {
  beforeEach(() => {
    usePlacementPickStore.getState().resetBoothSession();
    usePlacementPickStore.getState().consumePendingModelStudioTab();
  });

  it('opens AI Booth with a preloaded landing-page photo without losing it via reset', () => {
    const photo = { dataUrl: 'data:image/jpeg;base64,AAA', title: 'booth.jpg' };
    const beforeReset = usePlacementPickStore.getState().boothResetVersion;

    usePlacementPickStore.getState().requestOpenModelStudio('ai-booth', photo);

    const state = usePlacementPickStore.getState();
    expect(state.pendingModelStudioTab).toBe('ai-booth');
    expect(state.boothDraft.refImg).toEqual(photo);
    expect(state.boothResetVersion).toBe(beforeReset);

    state.consumePendingModelStudioTab();
    expect(usePlacementPickStore.getState().pendingModelStudioTab).toBeNull();
    expect(usePlacementPickStore.getState().boothDraft.refImg).toEqual(photo);
  });

  it('opens CAD Accuracy (deterministic booth) with a preloaded photo and consumes cleanly', () => {
    const photo = { dataUrl: 'data:image/png;base64,BBB', title: 'kiosk.png' };

    usePlacementPickStore.getState().requestOpenModelStudio('booth-deterministic', photo);

    const state = usePlacementPickStore.getState();
    expect(state.pendingModelStudioTab).toBe('booth-deterministic');
    expect(state.deterministicDraftPhoto).toEqual(photo);

    state.consumePendingModelStudioTab();
    state.consumeDeterministicDraftPhoto();
    expect(usePlacementPickStore.getState().pendingModelStudioTab).toBeNull();
    expect(usePlacementPickStore.getState().deterministicDraftPhoto).toBeNull();
  });

  it('bumps boothResetVersion when launching either pipeline without a photo', () => {
    const beforeReset = usePlacementPickStore.getState().boothResetVersion;
    usePlacementPickStore.getState().requestOpenModelStudio('booth-deterministic');
    expect(usePlacementPickStore.getState().pendingModelStudioTab).toBe('booth-deterministic');
    expect(usePlacementPickStore.getState().boothResetVersion).toBe(beforeReset + 1);
  });

  it('wires retractable progress capsule, NDJSON streaming, and skips redundant Vision-CAD mutations', () => {
    const toolbarSrc = readFileSync(resolve(process.cwd(), 'src/features/viewer-interaction/ViewerToolbar.tsx'), 'utf8');
    const studioSrc = readFileSync(resolve(process.cwd(), 'src/features/sculta/BoothDeterministicStudio.tsx'), 'utf8');
    expect(toolbarSrc).toContain('db-model-capsule');
    expect(toolbarSrc).toContain('builderMinimized');
    expect(toolbarSrc).toContain('onProgressChange');
    expect(studioSrc).toContain('stream: true');
    expect(studioSrc).toContain('skipRefinementMutations: Boolean(pipelineEngine?.blueprintEngine)');
  });

  it('streams NDJSON status and result events when stream=true on deterministic booth route', async () => {
    const w = 96;
    const h = 72;
    const rgb = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const inside = (x - 48) ** 2 / 24 ** 2 + (y - 36) ** 2 / 20 ** 2 < 1;
        const i = (y * w + x) * 3;
        rgb[i] = inside ? 40 : 220;
        rgb[i + 1] = inside ? 80 : 216;
        rgb[i + 2] = inside ? 120 : 210;
      }
    }
    const res = await POST(
      new Request('http://local/api/models/sculta/deterministic', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          stream: true,
          rgb: { width: w, height: h, rgbBase64: rgb.toString('base64') },
          booth: { widthMm: 4000, depthMm: 3000, heightMm: 2800 },
        }),
      }),
    );
    expect(res.headers.get('content-type')).toContain('application/x-ndjson');
    const lines = (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as { type: string; payload?: { ok: boolean } });
    expect(lines.some((e) => e.type === 'status')).toBe(true);
    const resultEv = lines.find((e) => e.type === 'result');
    expect(resultEv?.payload?.ok).toBe(true);
  });
});

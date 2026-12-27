import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Neural3DBoothResultSchema,
  requestNeural3DBoothReconstruction,
  requestSkinCadGlb,
} from './reconstruct-3d-client';

describe('reconstruct-3d-client (Vercel-safe)', () => {
  const prevNeural = process.env.NEURAL_3D_WORKER_URL;
  const prevVision = process.env.VISION_CAD_WORKER_URL;

  afterEach(() => {
    if (prevNeural === undefined) delete process.env.NEURAL_3D_WORKER_URL;
    else process.env.NEURAL_3D_WORKER_URL = prevNeural;
    if (prevVision === undefined) delete process.env.VISION_CAD_WORKER_URL;
    else process.env.VISION_CAD_WORKER_URL = prevVision;
    vi.restoreAllMocks();
  });

  it('returns null immediately when no worker URL is configured (Vercel safe)', async () => {
    delete process.env.NEURAL_3D_WORKER_URL;
    delete process.env.VISION_CAD_WORKER_URL;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await requestNeural3DBoothReconstruction('data:image/jpeg;base64,/9j/4AAQ');
    expect(res).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('validates valid reconstruct-3d payloads and rejects malformed responses', () => {
    const valid = Neural3DBoothResultSchema.safeParse({
      ok: true,
      engine: 'hunyuan3d-2.0-turbo',
      glbBase64: 'A'.repeat(128),
      previewPngBase64: 'B'.repeat(128),
      overallMm: { W: 6400, D: 5200, H: 4100 },
      triangleCount: 30000,
      vertexCount: 15002,
      silhouetteIoU: 0.84,
      bestYawDeg: -20,
      textured: true,
      elapsedMs: 11200,
    });
    expect(valid.success).toBe(true);

    const bad = Neural3DBoothResultSchema.safeParse({
      ok: true,
      glbBase64: 'too-short',
      overallMm: { W: 6400, D: 5200, H: 4100 },
      triangleCount: 0,
      vertexCount: 0,
    });
    expect(bad.success).toBe(false);
  });

  it('forwards overallMm in POST body when supplied', async () => {
    process.env.NEURAL_3D_WORKER_URL = 'http://127.0.0.1:9998';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          engine: 'hunyuan3d-2.0-turbo',
          glbBase64: 'A'.repeat(128),
          overallMm: { W: 7000, D: 6000, H: 4500 },
          triangleCount: 30000,
          vertexCount: 16500,
          textured: true,
        }),
        { status: 200 },
      ),
    );
    const res = await requestNeural3DBoothReconstruction(
      'data:image/jpeg;base64,/9j/4AAQ',
      undefined,
      { overallMm: { W: 7000, D: 6000, H: 4500 } },
    );
    expect(res?.textured).toBe(true);
    const sent = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body));
    expect(sent.overallMm).toEqual({ W: 7000, D: 6000, H: 4500 });
  });

  it('prefers NEURAL_3D_WORKER_URL and degrades cleanly to null on worker failure', async () => {
    process.env.NEURAL_3D_WORKER_URL = 'http://127.0.0.1:9999';
    process.env.VISION_CAD_WORKER_URL = 'http://127.0.0.1:8791';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ok: false, error: 'boom' }), { status: 500 }));
    const res = await requestNeural3DBoothReconstruction('data:image/jpeg;base64,/9j/4AAQ');
    expect(res).toBeNull();
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:9999/v1/reconstruct-3d',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('requestSkinCadGlb returns null immediately when unconfigured (Vercel safe)', async () => {
    delete process.env.NEURAL_3D_WORKER_URL;
    delete process.env.VISION_CAD_WORKER_URL;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await requestSkinCadGlb({ glbBase64: 'A'.repeat(128), decals: [] });
    expect(res).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

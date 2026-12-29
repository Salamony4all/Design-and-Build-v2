// Pure-TypeScript, Vercel-safe client for optional 1:1 360° neural booth reconstruction
// (`Hunyuan3D-2.0-Turbo` local RTX worker or MIT `TRELLIS.2` cloud endpoint).
// Zero heavy dependencies; immediately returns `null` when no worker URL is configured.

import { z } from 'zod';
import { CleanCadAssemblySchema, type CleanCadDecal } from './clean-cad-booth';
import { StagedClayCadSchema } from './staged-clay-booth';
import { HybridScultaCadSchema } from './hybrid-sculta-booth';

export const Neural3DBoothResultSchema = z.object({
  ok: z.literal(true),
  engine: z.string().default('hunyuan3d-2.0-turbo'),
  glbBase64: z.string().min(64),
  previewPngBase64: z.string().min(64).optional(),
  overallMm: z.object({
    W: z.number().finite().min(800).max(20000),
    D: z.number().finite().min(800).max(20000),
    H: z.number().finite().min(1200).max(8000),
  }),
  triangleCount: z.number().int().positive(),
  vertexCount: z.number().int().positive(),
  silhouetteIoU: z.number().finite().min(0).max(1).optional(),
  bestYawDeg: z.number().finite().optional(),
  textured: z.boolean().optional(),
  elapsedMs: z.number().finite().optional(),
  cadAssembly: CleanCadAssemblySchema.optional(),
  stagedClayCad: StagedClayCadSchema.optional(),
  hybridScultaCad: HybridScultaCadSchema.optional(),
  componentCad: HybridScultaCadSchema.optional().catch(undefined),
  componentFitReference: z.record(z.unknown()).optional(),
  semanticInput: z.object({
    peoplePixels: z.number().nonnegative(), seatPixels: z.number().nonnegative(),
    denseSegmentation: z.boolean(), instances: z.number().nonnegative(),
  }).optional(),
  hybridFitReference: z.record(z.unknown()).optional(),
});

export type Neural3DBoothResult = z.infer<typeof Neural3DBoothResultSchema>;

/**
 * Requests a full 1:1 360° photo-colored GLB reconstruction from the configured
 * local or remote GPU worker (`NEURAL_3D_WORKER_URL` or `VISION_CAD_WORKER_URL`).
 * Returns `null` cleanly when offline, unconfigured (Vercel), or invalid.
 */
export async function requestNeural3DBoothReconstruction(
  imageDataUrl: string,
  signal?: AbortSignal,
  opts?: {
    maxSide?: number;
    targetFaces?: number;
    overallMm?: { W: number; D: number; H: number };
    lockedMm?: { W: number; D: number; H: number };
    cameraHint?: { fovHDeg?: number; cameraPitchDeg?: number; cameraYawDeg?: number };
    extractCad?: boolean;
    extractHybrid?: boolean;
    semanticPrepass?: boolean;
  },
): Promise<Neural3DBoothResult | null> {
  const workerUrl =
    process.env.NEURAL_3D_WORKER_URL?.trim() ||
    process.env.VISION_CAD_WORKER_URL?.trim() ||
    '';
  if (!workerUrl) return null;

  try {
    const timeoutSig = AbortSignal.timeout(opts?.extractHybrid ? 240_000 : 120_000);
    const sig =
      signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, timeoutSig])
        : timeoutSig;
    const res = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/reconstruct-3d`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: sig,
      body: JSON.stringify({
        imageDataUrl,
        maxSide: opts?.maxSide ?? 768,
        targetFaces: opts?.targetFaces ?? 30000,
        extractCad: opts?.extractCad ?? true,
        extractHybrid: opts?.extractHybrid ?? true,
        ...(opts?.semanticPrepass === false ? { semanticPrepass: false } : {}),
        ...(opts?.overallMm ? { overallMm: opts.overallMm } : {}),
        ...(opts?.lockedMm ? { lockedMm: opts.lockedMm } : {}),
        ...(opts?.cameraHint ? { cameraHint: opts.cameraHint } : {}),
      }),
    });
    if (!res.ok) return null;
    const raw = await res.json();
    const parsed = Neural3DBoothResultSchema.safeParse(raw);
    if (!parsed.success) {
      console.warn('[neural-3d] schema mismatch:', parsed.error.issues[0]?.message);
      return null;
    }
    return parsed.data;
  } catch (err) {
    signal?.throwIfAborted();
    console.warn('[neural-3d] unreachable:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

const dimensions = z.object({ W: z.number().finite(), D: z.number().finite(), H: z.number().finite() });
const hybridFitSchema = z.object({
  ok: z.literal(true),
  score: z.number().finite().min(0).max(1),
  silhouetteIoU: z.number().finite().min(0).max(1),
  edgeErrorPx: z.number().finite().nonnegative(),
  blockedOpeningFraction: z.number().finite().min(0).max(1),
  openingCount: z.number().int().nonnegative(),
  overallMm: dimensions,
  dimensionErrorMm: dimensions.optional(),
});
export type HybridFit = z.infer<typeof hybridFitSchema>;

/** Only the CAD worker that created the camera and masks receives the compiled model. */
export async function requestHybridFit(
  glbBase64: string, hybridFitReference: Record<string, unknown>, signal?: AbortSignal,
): Promise<HybridFit | null> {
  const url = process.env.NEURAL_3D_WORKER_URL?.trim() || process.env.VISION_CAD_WORKER_URL?.trim();
  if (!url) return null;
  try {
    const timeout = AbortSignal.timeout(12_000);
    const res = await fetch(`${url.replace(/\/+$/, '')}/v1/evaluate-hybrid`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      body: JSON.stringify({ glbBase64, hybridFitReference }),
    });
    if (!res.ok) return null;
    const parsed = hybridFitSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

/**
 * Enhances a crisp Sculta B-Rep GLB with procedural wood/parquet PBR materials
 * and perspective-rectified flat front-face signage/screen decals on the GPU worker.
 * Returns `null` immediately when no worker URL is configured (Vercel-safe).
 */
export async function requestSkinCadGlb(
  payload: { glbBase64: string; decals: CleanCadDecal[] },
  signal?: AbortSignal,
): Promise<{ glbBase64: string; previewPngBase64?: string; decalsApplied?: number } | null> {
  const workerUrl =
    process.env.NEURAL_3D_WORKER_URL?.trim() ||
    process.env.VISION_CAD_WORKER_URL?.trim() ||
    '';
  if (!workerUrl) return null;

  try {
    const timeoutSig = AbortSignal.timeout(45_000);
    const sig =
      signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([signal, timeoutSig])
        : timeoutSig;
    const res = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/skin-cad-glb`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: sig,
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as {
      ok?: boolean;
      glbBase64?: string;
      previewPngBase64?: string;
      decalsApplied?: number;
    };
    if (!raw?.ok || typeof raw.glbBase64 !== 'string' || raw.glbBase64.length < 64) {
      return null;
    }
    return {
      glbBase64: raw.glbBase64,
      previewPngBase64: raw.previewPngBase64,
      decalsApplied: raw.decalsApplied,
    };
  } catch (err) {
    signal?.throwIfAborted();
    console.warn('[skin-cad-glb] unreachable:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

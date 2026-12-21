import type { PhotoSamples } from './photo-wall-fit';
import type { StructureKind } from './structure-cad';
import { fitStructure, type StructureFit } from './structure-fit';
import { resizeReferenceImageFile } from './wall-image';

type DepthGridPayload = {
  width: number;
  height: number;
  data: Float32Array;
};

export type StructurePhotoEstimate = StructureFit & {
  /** Aligned RGB + optional Depth samples kept strictly client-side for VISTA visual judging. */
  photoSamples: PhotoSamples;
};

function decodeU16DepthBase64(dataBase64: string, width: number, height: number): Float32Array | null {
  try {
    const bin = atob(dataBase64);
    if (bin.length !== 2 * width * height) return null;
    const out = new Float32Array(width * height);
    for (let i = 0; i < out.length; i++) {
      const lo = bin.charCodeAt(2 * i);
      const hi = bin.charCodeAt(2 * i + 1);
      out[i] = (lo | (hi << 8)) / 65535;
    }
    return out;
  } catch {
    return null;
  }
}

function resampleDepth(grid: DepthGridPayload | null | undefined, width: number, height: number): Float32Array {
  const out = new Float32Array(width * height);
  if (!grid || grid.width < 2 || grid.height < 2 || grid.data.length !== grid.width * grid.height) {
    return out;
  }
  const gw = grid.width;
  const gh = grid.height;
  for (let y = 0; y < height; y++) {
    const fy = ((y + 0.5) * gh) / height - 0.5;
    const y0 = Math.max(0, Math.min(gh - 1, Math.floor(fy)));
    const y1 = Math.min(gh - 1, y0 + 1);
    const ty = Math.max(0, Math.min(1, fy - y0));
    for (let x = 0; x < width; x++) {
      const fx = ((x + 0.5) * gw) / width - 0.5;
      const x0 = Math.max(0, Math.min(gw - 1, Math.floor(fx)));
      const x1 = Math.min(gw - 1, x0 + 1);
      const tx = Math.max(0, Math.min(1, fx - x0));
      const d00 = grid.data[y0 * gw + x0]!;
      const d10 = grid.data[y0 * gw + x1]!;
      const d01 = grid.data[y1 * gw + x0]!;
      const d11 = grid.data[y1 * gw + x1]!;
      out[y * width + x] = (d00 * (1 - tx) + d10 * tx) * (1 - ty) + (d01 * (1 - tx) + d11 * tx) * ty;
    }
  }
  return out;
}

/**
 * Non-blocking optional fetch to the thin `/api/models/sculta/depth` proxy.
 * Falls back immediately to `null` (RGB-only estimation) if the Depth worker
 * is unconfigured, offline, or times out.
 */
async function tryFetchDepthGrid(imageDataUrl: string, signal?: AbortSignal): Promise<DepthGridPayload | null> {
  if (typeof fetch === 'undefined') return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8_000);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const res = await fetch('/api/models/sculta/depth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageDataUrl }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      available?: boolean;
      width?: number;
      height?: number;
      dataBase64?: string;
    } | null;
    if (!data?.ok || !data.available || !data.width || !data.height || !data.dataBase64) return null;
    const decoded = decodeU16DepthBase64(data.dataBase64, data.width, data.height);
    if (!decoded) return null;
    return { width: data.width, height: data.height, data: decoded };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

function fitOnMainThread(
  img: HTMLImageElement,
  preferred: 'auto' | StructureKind,
  scale: { width: number; height: number; depth: number },
  depthGrid?: DepthGridPayload | null,
): StructurePhotoEstimate {
  const maxEdge = 384;
  const ratio = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
  const width = Math.max(1, Math.round(img.naturalWidth * ratio));
  const height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not read photo pixels.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(3 * width * height);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  const depth = resampleDepth(depthGrid, width, height);
  const photoSamples: PhotoSamples = { width, height, rgb, depth };
  const fit = fitStructure(photoSamples, preferred, scale);
  return { ...fit, photoSamples };
}

/**
 * Estimates optional initial editable millimeter parameters from a reference photo
 * inside a browser Web Worker, enriching with real Depth Anything V2 maps from
 * `/api/models/sculta/depth` when available (graceful RGB-only fallback otherwise).
 */
export async function estimateStructureFromPhoto(
  file: File,
  preferred: 'auto' | StructureKind,
  scale: { width: number; height: number; depth: number },
  signal?: AbortSignal,
): Promise<StructurePhotoEstimate> {
  signal?.throwIfAborted();
  const prepared = await resizeReferenceImageFile(file, 512, 0.92);
  signal?.throwIfAborted();

  // Start optional Depth worker fetch in parallel with browser image decoding
  const depthPromise = tryFetchDepthGrid(prepared.dataUrl, signal);

  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    img.onload = () => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    };
    img.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      reject(new Error('Could not decode the selected photo.'));
    };
    img.src = prepared.dataUrl;
  });
  signal?.throwIfAborted();

  const depthGrid = await depthPromise;
  signal?.throwIfAborted();

  if (
    typeof Worker === 'undefined' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof createImageBitmap === 'undefined'
  ) {
    return fitOnMainThread(img, preferred, scale, depthGrid);
  }

  let worker: Worker | undefined;
  let bitmap: ImageBitmap | undefined;
  let onAbort: (() => void) | undefined;

  try {
    bitmap = await createImageBitmap(img);
    signal?.throwIfAborted();
    const thread = new Worker(new URL('./structure-fit.worker.ts', import.meta.url), { type: 'module' });
    worker = thread;
    const transferable = bitmap;
    bitmap = undefined;
    // Clone depth buffer before transfer so fallback on main thread retains it if worker fails
    const depthPayload = depthGrid
      ? { width: depthGrid.width, height: depthGrid.height, data: new Float32Array(depthGrid.data) }
      : null;
    const transferList: Transferable[] = depthPayload ? [transferable, depthPayload.data.buffer] : [transferable];
    return await new Promise<StructurePhotoEstimate>((resolve, reject) => {
      onAbort = () => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', onAbort, { once: true });
      thread.onerror = () => reject(new Error('Photo estimation worker failed.'));
      thread.onmessageerror = () => reject(new Error('Photo estimation worker returned invalid data.'));
      thread.onmessage = ({
        data,
      }: MessageEvent<{ ok: true; fit: StructureFit; photoSamples: PhotoSamples } | { ok: false; error: string }>) => {
        if (data?.ok) resolve({ ...data.fit, photoSamples: data.photoSamples });
        else reject(new Error(data?.error || 'Could not estimate parameters from this photo.'));
      };
      thread.postMessage({ bitmap: transferable, preferred, scale, depthGrid: depthPayload }, transferList);
    });
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err;
    if (err instanceof Error && /No continuous top edge|Invalid photo|Invalid host/.test(err.message)) {
      throw err;
    }
    return fitOnMainThread(img, preferred, scale, depthGrid);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    worker?.terminate();
    bitmap?.close();
  }
}

import type { StructureKind } from './structure-cad';
import { fitStructure, type StructureFit } from './structure-fit';
import { resizeReferenceImageFile } from './wall-image';

function fitOnMainThread(
  img: HTMLImageElement,
  preferred: 'auto' | StructureKind,
  scale: { width: number; height: number; depth: number },
): StructureFit {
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
  const depth = new Float32Array(width * height);
  return fitStructure({ width, height, rgb, depth }, preferred, scale);
}

/**
 * Estimates optional initial editable millimeter parameters from a reference photo
 * inside a browser Web Worker (zero Next.js server compute).
 */
export async function estimateStructureFromPhoto(
  file: File,
  preferred: 'auto' | StructureKind,
  scale: { width: number; height: number; depth: number },
  signal?: AbortSignal,
): Promise<StructureFit> {
  signal?.throwIfAborted();
  const prepared = await resizeReferenceImageFile(file, 512, 0.92);
  signal?.throwIfAborted();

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

  if (
    typeof Worker === 'undefined' ||
    typeof OffscreenCanvas === 'undefined' ||
    typeof createImageBitmap === 'undefined'
  ) {
    return fitOnMainThread(img, preferred, scale);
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
    return await new Promise<StructureFit>((resolve, reject) => {
      onAbort = () => reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', onAbort, { once: true });
      thread.onerror = () => reject(new Error('Photo estimation worker failed.'));
      thread.onmessageerror = () => reject(new Error('Photo estimation worker returned invalid data.'));
      thread.onmessage = ({ data }: MessageEvent<{ ok: true; fit: StructureFit } | { ok: false; error: string }>) => {
        if (data?.ok) resolve(data.fit);
        else reject(new Error(data?.error || 'Could not estimate parameters from this photo.'));
      };
      thread.postMessage({ bitmap: transferable, preferred, scale }, [transferable]);
    });
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? err;
    if (err instanceof Error && /No continuous top edge|Invalid photo|Invalid host/.test(err.message)) {
      throw err;
    }
    return fitOnMainThread(img, preferred, scale);
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    worker?.terminate();
    bitmap?.close();
  }
}

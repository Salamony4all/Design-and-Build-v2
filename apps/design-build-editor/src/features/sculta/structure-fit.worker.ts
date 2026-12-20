import type { StructureKind } from './structure-cad';
import { fitStructure, type StructureFit } from './structure-fit';

type WorkerRequest = {
  bitmap: ImageBitmap;
  preferred: 'auto' | StructureKind;
  scale: { width: number; height: number; depth: number };
};

type WorkerResponse = { ok: true; fit: StructureFit } | { ok: false; error: string };

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    const { bitmap, preferred, scale } = data;
    const maxEdge = 384;
    const ratio = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * ratio));
    const height = Math.max(1, Math.round(bitmap.height * ratio));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not read photo pixels in worker.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const rgb = new Uint8Array(3 * width * height);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    // Keep metric dimensions strictly driven by host scale + manual mm params,
    // never by a depth disparity map.
    const depth = new Float32Array(width * height);
    const fit = fitStructure({ width, height, rgb, depth }, preferred, scale);
    const msg: WorkerResponse = { ok: true, fit };
    self.postMessage(msg);
  } catch (err) {
    const msg: WorkerResponse = {
      ok: false,
      error: err instanceof Error ? err.message : 'Could not estimate parameters from this photo.',
    };
    self.postMessage(msg);
  } finally {
    data.bitmap.close();
  }
};

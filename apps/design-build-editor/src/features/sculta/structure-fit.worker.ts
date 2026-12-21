import type { PhotoSamples } from './photo-wall-fit';
import type { StructureKind } from './structure-cad';
import { fitStructure, type StructureFit } from './structure-fit';

type DepthGridPayload = {
  width: number;
  height: number;
  data: Float32Array;
};

type WorkerRequest = {
  bitmap: ImageBitmap;
  preferred: 'auto' | StructureKind;
  scale: { width: number; height: number; depth: number };
  depthGrid?: DepthGridPayload | null;
};

type WorkerResponse =
  | { ok: true; fit: StructureFit; photoSamples: PhotoSamples }
  | { ok: false; error: string };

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

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  try {
    const { bitmap, preferred, scale, depthGrid } = data;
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
    const depth = resampleDepth(depthGrid, width, height);
    const photoSamples: PhotoSamples = { width, height, rgb, depth };
    const fit = fitStructure(photoSamples, preferred, scale);
    const msg: WorkerResponse = { ok: true, fit, photoSamples };
    (self as unknown as { postMessage(message: unknown, transfer?: Transferable[]): void }).postMessage(msg, [
      rgb.buffer,
      depth.buffer,
    ]);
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

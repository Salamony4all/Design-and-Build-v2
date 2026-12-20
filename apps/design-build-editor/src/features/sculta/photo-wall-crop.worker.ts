import { drawRectifiedWall, type Corner } from './photo-wall-crop';

self.onmessage = async ({ data }: MessageEvent<{ bitmap: ImageBitmap; corners: Corner[] }>) => {
  try {
    const canvas = new OffscreenCanvas(1, 1);
    drawRectifiedWall(canvas, data.bitmap, data.corners);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.94 });
    self.postMessage(blob);
  } catch {
    self.postMessage(null);
  } finally {
    data.bitmap.close();
  }
};

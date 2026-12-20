import { rectifyWall, type Corner } from './photo-wall-crop';

export async function rectifyAsync(img: HTMLImageElement, corners: Corner[], signal: AbortSignal) {
  signal.throwIfAborted();
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined')
    return rectifyWall(img, corners);

  let worker: Worker | undefined;
  let bitmap: ImageBitmap | undefined;
  let abort: (() => void) | undefined;
  try {
    bitmap = await createImageBitmap(img);
    signal.throwIfAborted();
    const thread = new Worker(new URL('./photo-wall-crop.worker.ts', import.meta.url), { type: 'module' });
    worker = thread;
    const input = bitmap;
    return await new Promise<string>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      thread.onerror = thread.onmessageerror = () => reject();
      thread.onmessage = ({ data }) => {
        if (!(data instanceof Blob)) return reject();
        const reader = new FileReader();
        reader.onerror = () => reject();
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(data);
      };
      thread.postMessage({ bitmap: input, corners }, [input]);
    });
  } catch {
    signal.throwIfAborted();
    // Browser policy, image decoding or worker canvas support can vary.
    return rectifyWall(img, corners);
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    worker?.terminate();
    bitmap?.close();
  }
}

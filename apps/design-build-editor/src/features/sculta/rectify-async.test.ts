import { afterEach, expect, it, vi } from 'vitest';
import { rectifyAsync } from './rectify-async';
import { rectifyWall } from './photo-wall-crop';

vi.mock('./photo-wall-crop', () => ({ rectifyWall: vi.fn(() => 'fallback') }));

const image = {} as HTMLImageElement;
const corners = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];

function mockWorker() {
  const thread = { postMessage: vi.fn(), terminate: vi.fn(), onmessage: vi.fn(), onerror: vi.fn() };
  const bitmap = { close: vi.fn() };
  vi.stubGlobal('createImageBitmap', async () => bitmap);
  vi.stubGlobal('OffscreenCanvas', class {});
  vi.stubGlobal('Worker', class { constructor() { return thread; } });
  return { thread, bitmap };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('transfers the original bitmap and returns a data URL without rerunning the crop', async () => {
  const { thread, bitmap } = mockWorker();
  vi.stubGlobal('FileReader', class {
    result = 'data:image/jpeg;base64,AA==';
    onload = () => {};
    readAsDataURL() { this.onload(); }
  });
  const result = rectifyAsync(image, corners, new AbortController().signal);
  await Promise.resolve();
  expect(thread.postMessage).toHaveBeenCalledWith({ bitmap, corners }, [bitmap]);
  thread.onmessage({ data: new Blob() });
  await expect(result).resolves.toBe('data:image/jpeg;base64,AA==');
  expect(rectifyWall).not.toHaveBeenCalled();
  expect(thread.terminate).toHaveBeenCalledOnce();
});

it('uses the same corners if worker startup fails', async () => {
  const { thread } = mockWorker();
  const result = rectifyAsync(image, corners, new AbortController().signal);
  await Promise.resolve();
  thread.onerror();
  await expect(result).resolves.toBe('fallback');
  expect(rectifyWall).toHaveBeenCalledWith(image, corners);
  expect(thread.terminate).toHaveBeenCalledOnce();
});

it('terminates a cancelled crop without retrying on the UI thread', async () => {
  const { thread } = mockWorker();
  const job = new AbortController();
  const result = rectifyAsync(image, corners, job.signal);
  await Promise.resolve();
  job.abort();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(thread.terminate).toHaveBeenCalledOnce();
  expect(rectifyWall).not.toHaveBeenCalled();
});

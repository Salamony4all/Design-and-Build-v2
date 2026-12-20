import { afterEach, expect, it, vi } from 'vitest';
import { resizeReferenceImageFile, wallImageType } from './wall-image';

afterEach(() => vi.unstubAllGlobals());

const sample = (bytes: string) => new File([Uint8Array.from(bytes, (c) => c.charCodeAt(0))], 'wall.jfif');

it.each([
  ['\xff\xd8\xff', 'jpeg'],
  ['\x89PNG\r\n\x1a\n', 'png'],
  ['RIFF0000WEBP', 'webp'],
  ['0000ftypavif', 'avif'],
  ['0000ftypmif10000avif', 'avif'],
  ['0000ftypheic', 'heic'],
  ['GIF89a', 'gif'],
  ['BM', 'bmp'],
  ['II\x2a\x00', 'tiff'],
])('recognizes %s without MIME metadata', async (bytes, type) => {
  expect(await wallImageType(sample(bytes))).toBe('image/' + type);
});

it('rejects mislabeled, empty and oversized files before decoding', async () => {
  await expect(wallImageType(new File(['not an image'], 'wall.jpg', { type: 'image/jpeg' }))).rejects.toThrow(
    'Unsupported',
  );
  await expect(wallImageType(sample(''))).rejects.toThrow('empty');
  await expect(wallImageType({ size: 26 * 1024 ** 2 } as Blob)).rejects.toThrow('25 MB');
});

it('normalizes animated inputs, keeps original JPEGs for cropping, and releases failed decodes', async () => {
  const revoke = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL: revoke });
  let width = 3200;
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = width;
      naturalHeight = 1600;
      onload = vi.fn();
      onerror = vi.fn();
      set src(_: string) {
        if (width) this.onload();
        else this.onerror();
      }
    },
  );
  const drawImage = vi.fn();
  const dataUrl = 'data:image/jpeg;base64,AAAA';
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({ fillRect: vi.fn(), drawImage }),
      toDataURL: () => dataUrl,
    }),
  });
  expect(await resizeReferenceImageFile(sample('GIF87a'))).toEqual({ title: 'wall', dataUrl });
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1024, 512);
  expect((await resizeReferenceImageFile(sample('\xff\xd8\xff'))).file?.type).toBe('image/jpeg');
  width = 40000;
  await expect(resizeReferenceImageFile(sample('BM'))).rejects.toThrow('megapixels');
  width = 0;
  await expect(resizeReferenceImageFile(sample('0000ftypheic'))).rejects.toThrow('JPEG or PNG');
  expect(revoke).toHaveBeenCalledTimes(4);
});

it.each(['<!DOCTYPE svg><svg/>', '<?xml-stylesheet href="external.css"?><svg/>'])(
  'blocks SVG declarations before image decode',
  async (xml) => {
    await expect(resizeReferenceImageFile(sample(xml))).rejects.toThrow('self-contained SVG');
  },
);

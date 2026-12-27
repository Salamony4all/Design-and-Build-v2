export interface ReferenceRgb {
  width: number;
  height: number;
  rgbBase64: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Decode a photo in the browser so extraction does not depend on a worker. */
export async function decodeReferenceRgb(dataUrl: string, maxSide = 320): Promise<ReferenceRgb> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('This browser could not read the image. Try JPEG or PNG.'));
    img.src = dataUrl;
  });
  const srcW = img.naturalWidth,
    srcH = img.naturalHeight;
  if (!srcW || !srcH) throw new Error('Choose a valid photo.');
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH));
  const width = Math.max(32, Math.round(srcW * scale));
  const height = Math.max(32, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Cannot prepare this photo.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  return { width, height, rgbBase64: bytesToBase64(rgb) };
}

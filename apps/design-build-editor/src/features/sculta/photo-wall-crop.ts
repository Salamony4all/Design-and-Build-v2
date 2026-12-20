export type Corner = { x: number; y: number };

// Inverse sampling maps every pixel of the straight elevation to the source
// quadrilateral. No camera calibration is assumed, so aspect is approximate.
export function wallProjection(corners: Corner[]) {
  if (corners.length !== 4) throw new Error('Select all four corners.');
  const [a, b, c, d] = corners;
  const length = (p: Corner, q: Corner) => Math.hypot(p.x - q.x, p.y - q.y);
  for (let i = 0; i < 4; i++) {
    const p = corners[i],
      q = corners[(i + 1) % 4],
      r = corners[(i + 2) % 4];
    if ((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x) <= 1 || length(p, q) < 16)
      throw new Error('Pick the wall corners clockwise from the top left.');
  }
  const width = Math.round((length(a, b) + length(d, c)) / 2);
  const height = Math.round((length(a, d) + length(b, c)) / 2);
  if (Math.min(width, height) < 64) throw new Error('Choose a larger wall area.');
  const x1 = b.x - c.x,
    x2 = d.x - c.x,
    sx = a.x - b.x + c.x - d.x;
  const y1 = b.y - c.y,
    y2 = d.y - c.y,
    sy = a.y - b.y + c.y - d.y;
  const determinant = x1 * y2 - x2 * y1;
  const g = (sx * y2 - x2 * sy) / determinant,
    h = (x1 * sy - sx * y1) / determinant;
  const map = (u: number, v: number) => {
    const den = 1 + g * u + h * v;
    return {
      x: (a.x + (b.x - a.x + g * b.x) * u + (d.x - a.x + h * d.x) * v) / den,
      y: (a.y + (b.y - a.y + g * b.y) * u + (d.y - a.y + h * d.y) * v) / den,
    };
  };
  return { width, height, map };
}

export function drawRectifiedWall(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  img: HTMLImageElement | ImageBitmap,
  corners: Corner[],
) {
  const naturalWidth = 'naturalWidth' in img ? img.naturalWidth : img.width;
  const naturalHeight = 'naturalHeight' in img ? img.naturalHeight : img.height;
  if (!naturalWidth || !naturalHeight) throw new Error('Wait for the image to load.');
  const scale = Math.min(1, 2560 / Math.max(naturalWidth, naturalHeight));
  const w = Math.round(naturalWidth * scale),
    h = Math.round(naturalHeight * scale);
  const projection = wallProjection(corners.map((p) => ({ x: p.x * (w - 1), y: p.y * (h - 1) })));
  const { map } = projection;
  const outputScale = Math.min(1, 1024 / Math.max(projection.width, projection.height));
  const width = Math.round(projection.width * outputScale),
    height = Math.round(projection.height * outputScale);
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image processing is unavailable.');
  ctx.drawImage(img, 0, 0, w, h);
  const source = ctx.getImageData(0, 0, w, h).data;
  canvas.width = width;
  canvas.height = height;
  const out = ctx.createImageData(width, height);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const { x, y } = map(i / (width - 1), j / (height - 1));
      const left = Math.min(w - 2, Math.max(0, Math.floor(x))),
        top = Math.min(h - 2, Math.max(0, Math.floor(y)));
      const dx = x - left,
        dy = y - top;
      const dest = 4 * (j * width + i);
      for (let k = 0; k < 3; k++) {
        const p = 4 * (top * w + left) + k,
          q = p + 4 * w;
        out.data[dest + k] =
          (1 - dy) * ((1 - dx) * source[p] + dx * source[p + 4]) +
          dy * ((1 - dx) * source[q] + dx * source[q + 4]);
      }
      out.data[dest + 3] = 255;
    }
  ctx.putImageData(out, 0, 0);
}

export function rectifyWall(img: HTMLImageElement, corners: Corner[]) {
  const canvas = document.createElement('canvas');
  drawRectifiedWall(canvas, img, corners);
  return canvas.toDataURL('image/jpeg', 0.94);
}

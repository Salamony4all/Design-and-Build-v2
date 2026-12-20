import type { PhotoSamples, PhotoWall } from './photo-wall-fit';

type Panels = PhotoWall['panels'];
type Edge = { y: number; left: number; right: number };

// Shelves have a broad horizontal lip and a second edge underneath. The
// underside often disappears into a shadow for part of its length.
export function shelfPanels(img: PhotoSamples, banks: Panels): Panels {
  const { width: w, height: h, rgb, depth } = img;
  const vertical = banks.filter((p) => p.slats && !p.horizontal);
  if (!vertical.length) return [];
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++)
    gray[i] = 0.299 * rgb[3 * i] + 0.587 * rgb[3 * i + 1] + 0.114 * rgb[3 * i + 2];
  function strong(x: number, y: number) {
    const i = y * w + x;
    return Math.abs(gray[i + w] - gray[i - w]) > 15 && Math.abs(gray[i + 1] - gray[i - 1]) < 14;
  }
  const edges: Edge[] = [];
  const gap = Math.max(3, Math.round(w * 0.026));
  for (let y = 1; y < h - 1; y++) {
    let left = 1,
      last = -gap,
      hits = 0;
    for (let x = 1; x < w + gap; x++) {
      if (x < w - 1 && strong(x, y)) {
        if (!hits) left = x;
        hits++;
        last = x;
      }
      if (hits && x - last >= gap) {
        const span = last + 1 - left;
        if (span >= w * 0.18 && hits >= span * 0.58) edges.push({ left, right: last + 1, y });
        hits = 0;
      }
    }
  }

  const panels: Panels = [];
  for (const edge of edges) {
    const { left, right, y } = edge;
    const span = right - left;
    if (span < w * 0.32 || panels.some((p) => y < p.bottom * h + gap)) continue;
    const bank = vertical.find(
      (p) =>
        y >= p.top * h - gap &&
        y <= p.bottom * h + gap &&
        Math.min(right, p.right * w) - Math.max(left, p.left * w) > span * 0.2 &&
        Math.max(p.left * w - left, right - p.right * w) > w * 0.08,
    );
    if (!bank) continue;
    const lower = edges.findLast(
      (e) =>
        e.y - y >= Math.max(4, h * 0.012) &&
        e.y - y <= Math.min(span / 4, h * 0.06) &&
        Math.min(right, e.right) - Math.max(left, e.left) >= span * 0.38,
    );
    if (!lower) continue;
    const bottom = lower.y + 1;
    if (
      banks.some(
        (p) =>
          p.horizontal &&
          Math.min(right, p.right * w) - Math.max(left, p.left * w) > span * 0.45 &&
          Math.min(bottom, p.bottom * h) - Math.max(y, p.top * h) > 0,
      )
    )
      continue;

    // Include the top plane when its back edge is visible on the overhang.
    let top = y;
    const a = left < bank.left * w ? left : Math.ceil(bank.right * w);
    const b = a === left ? Math.floor(bank.left * w) : right;
    for (let j = y - 1; j >= Math.max(1, y - (bottom - y) * 0.65); j--) {
      let hits = 0;
      for (let x = a; x < b; x++) if (strong(x, j)) hits++;
      if (hits >= (b - a) * 0.45) top = j;
    }
    const color: PhotoWall['backing'] = [0, 0, 0];
    let samples = 0,
      totalDepth = 0;
    for (let j = y + 1; j < lower.y; j++)
      for (let x = left; x < right; x++) {
        const i = j * w + x;
        for (let c = 0; c < 3; c++) color[c] += rgb[3 * i + c];
        totalDepth += depth[i];
        samples++;
      }
    for (let c = 0; c < 3; c++) color[c] /= samples * 255;
    panels.push({
      left: left / w,
      right: right / w,
      top: top / h,
      bottom: bottom / h,
      slats: 0,
      color,
      depth: Math.max(0, Math.min(1, totalDepth / samples)),
    });
  }
  return panels;
}

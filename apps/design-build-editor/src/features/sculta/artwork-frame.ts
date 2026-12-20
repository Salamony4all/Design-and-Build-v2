import type { PhotoBox, PhotoSamples } from './photo-wall-fit';

// A printed border can occupy one pixel. Look for either contrast polarity,
// require all four sides, and penalize seams that continue outside the frame.
export function artworkFrame(img: PhotoSamples) {
  const { width: w, height: h, rgb } = img;
  const light = new Float32Array(w * h);
  for (let i = 0; i < light.length; i++)
    light[i] = rgb[3 * i] * 0.299 + rgb[3 * i + 1] * 0.587 + rgb[3 * i + 2] * 0.114;
  function candidates(vertical: boolean) {
    const extent = vertical ? w : h,
      length = vertical ? h : w,
      step = vertical ? 1 : w;
    const scores = [];
    for (let k = 3; k < extent - 3; k++) {
      const support = new Uint16Array(length + 1);
      let strength = 0;
      for (let j = 0; j < length; j++) {
        const i = step * k + (vertical ? w : 1) * j;
        const d = Math.max(
          Math.abs(light[i] - light[i - step]),
          Math.abs(light[i] - light[i + step]),
          Math.abs(light[i - step] - light[i + step]) * 0.8,
        );
        support[j + 1] = support[j] + Number(d >= 18);
        strength += Math.min(55, d);
      }
      if (support[length] > 0.145 * length) scores.push({ k, support, strength });
    }
    const kept: typeof scores = [];
    for (const v of scores.sort((a, b) => b.strength - a.strength)) {
      if (kept.every((p) => Math.abs(v.k - p.k) > 3)) kept.push(v);
      if (kept.length === 22) break;
    }
    return kept.sort((a, b) => a.k - b.k);
  }
  function side(line: ReturnType<typeof candidates>[number], start: number, end: number) {
    const s = line.support,
      n = s[end] - s[start],
      length = end - start;
    return n / length - (0.45 * (s[s.length - 1] - n)) / length;
  }
  const xs = candidates(true),
    ys = candidates(false);
  let best = 0,
    frame: PhotoBox | undefined;
  for (const l of xs)
    for (const r of xs) {
      const width = r.k - l.k;
      if (width < Math.max(70, w * 0.185) || l.k > w * 0.61 || r.k < w * 0.39) continue;
      for (const t of ys)
        for (const b of ys) {
          const height = b.k - t.k;
          if (
            height < Math.max(70, h * 0.23) ||
            t.k > h * 0.53 ||
            b.k < h * 0.47 ||
            width * height < w * h * 0.13
          )
            continue;
          const sides = [side(l, t.k, b.k), side(r, t.k, b.k), side(t, l.k, r.k), side(b, l.k, r.k)];
          const min = Math.min(...sides),
            mean = sides.reduce((a, b) => a + b, 0) / 4;
          if (min < 0.55 || mean < 0.815) continue;
          const score = mean + min * 0.25 + 0.16 * Math.sqrt((width * height) / (w * h));
          if (score > best) {
            best = score;
            frame = { left: l.k + 3, right: r.k - 2, top: t.k + 3, bottom: b.k - 2 };
          }
        }
    }
  if (!frame) return;
  const { left, right, top, bottom } = frame,
    width = right - left,
    height = bottom - top;
  const depth = new Float32Array(width * height),
    data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const start = (top + y) * w + left;
    depth.set(img.depth.subarray(start, start + width), width * y);
    data.set(rgb.subarray(3 * start, 3 * (start + width)), 3 * width * y);
  }
  return {
    image: { width, height, depth, rgb: data },
    crop: { left: left / w, right: right / w, top: top / h, bottom: bottom / h },
  };
}

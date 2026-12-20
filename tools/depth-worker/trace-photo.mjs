// Trace the colour image independently of depth. Keep the ONNX input intact.
// Output is a bounded list of normalized closed paths, never SVG markup.
function simplify(chain, tolerance) {
  const keep = new Set([0, chain.length - 1]);
  const stack = [[0, chain.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const [x, y] = chain[i],
      dx = chain[j][0] - x,
      dy = chain[j][1] - y;
    let far = -1,
      max = tolerance * tolerance;
    for (let k = i + 1; k < j; k++) {
      const u = chain[k][0] - x,
        v = chain[k][1] - y;
      const t = Math.min(1, Math.max(0, (u * dx + v * dy) / (dx * dx + dy * dy || 1)));
      const distance = (u - t * dx) ** 2 + (v - t * dy) ** 2;
      if (distance > max) {
        max = distance;
        far = k;
      }
    }
    if (far > 0) {
      keep.add(far);
      stack.push([i, far], [far, j]);
    }
  }
  return [...keep].sort((a, b) => a - b).map((i) => chain[i]);
}

// Walk directed pixel edges around one connected region. Skip holes and
// ambiguous self-touching rings instead of inventing a bridge between islands.
function outline(mask, w, h, first, count) {
  const stride = w + 1;
  const next = new Map();
  for (let i = 0; i < count; i++) {
    const p = first[i],
      x = p % w,
      y = Math.floor(p / w),
      a = y * stride + x;
    if (!y || mask[p - w] !== 2) next.set(a, a + 1);
    if (x === w - 1 || mask[p + 1] !== 2) next.set(a + 1, a + 1 + stride);
    if (y === h - 1 || mask[p + w] !== 2) next.set(a + 1 + stride, a + stride);
    if (!x || mask[p - 1] !== 2) next.set(a + stride, a);
  }
  const start = next.keys().next().value,
    points = [];
  let p = start;
  do {
    if (p == null || !next.has(p)) return [];
    points.push([p % stride, Math.floor(p / stride)]);
    const q = next.get(p);
    next.delete(p);
    p = q;
  } while (p !== start);
  points.push(points[0]);
  let epsilon = Math.max(1.35, Math.min(w, h) * 0.007);
  let reduced;
  do {
    reduced = simplify(points, epsilon).slice(0, -1);
    epsilon *= 1.4;
  } while (reduced.length > 24);
  return reduced;
}

// Trace multiple colour channels at a few contrast levels. A region must
// have actual contrast across its boundary, filtering soft lighting ramps.
export function tracePhoto({ width: W, height: H, data }) {
  const step = Math.max(1, Math.ceil(Math.max(W, H) / 320));
  const w = Math.floor(W / step),
    h = Math.floor(H / step),
    n = w * h;
  const chans = Array.from({ length: 3 }, () => new Float32Array(n));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let r = 0,
        g = 0,
        b = 0;
      for (let j = 0; j < step; j++)
        for (let i = 0; i < step; i++) {
          const a = ((y * step + j) * W + x * step + i) * 3;
          r += data[a];
          g += data[a + 1];
          b += data[a + 2];
        }
      const k = y * w + x,
        area = step * step;
      chans[0][k] = (0.299 * r + 0.587 * g + 0.114 * b) / area;
      chans[1][k] = (r - g) / area;
      chans[2][k] = (g - b) / area;
    }
  const regions = [],
    queue = new Int32Array(n),
    mask = new Uint8Array(n);
  for (const values of chans) {
    const sorted = values.slice().sort(),
      low = sorted[Math.floor(0.01 * n)],
      high = sorted[Math.floor(0.99 * n)];
    if (high - low < 24) continue;
    for (const ratio of [0.5, 0.26, 0.74]) {
      const level = low + ratio * (high - low);
      for (let k = 0; k < n; k++) mask[k] = values[k] > level ? 1 : 0;
      for (let k = 0; k < n; k++) {
        if (mask[k] > 1) continue;
        const side = mask[k];
        queue[0] = k;
        mask[k] = 2;
        let xmin = w,
          ymin = h,
          xmax = 0,
          ymax = 0,
          count = 1,
          border = 0,
          strong = 0;
        for (let i = 0; i < count; i++) {
          const p = queue[i],
            x = p % w,
            y = (p / w) | 0;
          xmin = Math.min(xmin, x);
          xmax = Math.max(xmax, x);
          ymin = Math.min(ymin, y);
          ymax = Math.max(ymax, y);
          for (const q of [p - 1, p + 1, p - w, p + w]) {
            if (q < 0 || q >= n || (q === p - 1 && !x) || (q === p + 1 && x === w - 1)) continue;
            if (mask[q] === side) {
              mask[q] = 2;
              queue[count++] = q;
            } else if (mask[q] !== 2) {
              border++;
              if (Math.abs(values[p] - values[q]) > Math.max(7, (high - low) * 0.055)) strong++;
            }
          }
        }
        const width = xmax + 1 - xmin,
          height = ymax + 1 - ymin,
          area = count / n;
        const touches = +!xmin + +!ymin + +(xmax === w - 1) + +(ymax === h - 1);
        const coverage = count / (width * height);
        if (
          touches <= 1 &&
          area > 0.004 &&
          area < 0.63 &&
          coverage > 0.46 &&
          width >= w * 0.045 &&
          height >= h * 0.045 &&
          strong > border * 0.42
        ) {
          const points = outline(mask, w, h, queue, count);
          if (points.length >= 3) {
            const color = [0, 0, 0],
              samples = Math.min(count, 256),
              pixels = [];
            for (let i = 0; i < samples; i++) {
              const p = queue[Math.floor((i * count) / samples)];
              const a = 3 * ((Math.floor(p / w) * step + (step >> 1)) * W + (p % w) * step + (step >> 1));
              for (let c = 0; c < 3; c++) color[c] += data[a + c] / (255 * samples);
              if (i % 8 === 0) pixels.push(Math.floor(p / w) * step * W + (p % w) * step);
            }
            regions.push({
              points: points.map(([x, y]) => [(x * step) / W, (y * step) / H]),
              color: color.map((v) => Math.min(1, v)),
              pixels,
              box: [xmin, ymin, xmax + 1, ymax + 1],
              area,
              score: (Math.sqrt(area) * coverage * (strong / border)) / (1 + points.length * 0.025),
            });
          }
        }
        for (let i = 0; i < count; i++) mask[queue[i]] = 3;
      }
    }
  }
  const chosen = [];
  for (const r of regions.sort((a, b) => b.score - a.score)) {
    const [l, t, u, v] = r.box;
    if (
      chosen.some(({ box: [x, y, z, k] }) => {
        const intersection =
          Math.max(0, Math.min(z, u) - Math.max(x, l)) * Math.max(0, Math.min(k, v) - Math.max(y, t));
        return intersection > 0.65 * Math.min((z - x) * (k - y), (u - l) * (v - t));
      })
    )
      continue;
    chosen.push(r);
    if (chosen.length >= 12) break;
  }
  return chosen.map(({ points, color, pixels }) => ({ points, color, pixels }));
}

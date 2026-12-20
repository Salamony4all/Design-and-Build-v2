import { type PhotoSamples, type PhotoWall, type WallShape } from './photo-wall-fit';
import { validShape, type Vertex } from './wall-shape';
import { shelfPanels } from './shelf-panels';

type Bank = PhotoWall['panels'][number];
const light = (img: PhotoSamples, i: number) =>
  0.299 * img.rgb[3 * i] + 0.587 * img.rgb[3 * i + 1] + 0.114 * img.rgb[3 * i + 2];

// Track a bright lip above a dark face. Reject isolated highlights, straight
// borders and short edges. Only accept continuous runs anchored on two edges.
function lowerEdge(img: PhotoSamples): WallShape | undefined {
  const { width: w, height: h } = img;
  const reach = Math.max(2, Math.round(h * 0.006));
  let path: Vertex[] = [];
  const strands: Vertex[][] = [];
  for (let x = 0; x < w; x++) {
    let y = h - reach - 1;
    for (; y > h * 0.48; y--) {
      const i = y * w + x;
      const bright = light(img, i - reach * w);
      if (bright > 212 && bright - light(img, i + reach * w) > 47) break;
    }
    if (y <= h * 0.48) continue;
    const last = path.at(-1);
    if (!last || x - last[0] > Math.max(5, w * 0.026) || Math.abs(y - last[1]) > Math.max(6, h * 0.035)) {
      path = [];
      strands.push(path);
    }
    path.push([x, y]);
  }
  for (let run of strands.sort((a, b) => b.length - a.length)) {
    // Do not follow the skirting across the wall after the curve ends.
    const start = run.findIndex(([, y]) => y < h * 0.965);
    const end = run.findLastIndex(([, y]) => y < h * 0.965);
    if (start < 0) continue;
    run = run.slice(Math.max(0, start - 1), end + 2);
    const [x0, y0] = run[0],
      [x1, y1] = run[run.length - 1];
    if (
      run.length < w * 0.28 ||
      run.length < (x1 - x0) * 0.82 ||
      Math.max(y0, y1) < 0.91 * h ||
      (x0 > w * 0.04 && x1 < w * 0.96)
    )
      continue;
    if (Math.max(...run.map(([x, y]) => Math.abs(y - y0 - ((y1 - y0) * (x - x0)) / (x1 - x0)))) < h * 0.05)
      continue;
    const points = Array.from({ length: 17 }, (_, k): Vertex => {
      const [x, y] = run[Math.round((k * (run.length - 1)) / 16)];
      return [x / w, y / h];
    });
    points.push([x1 / w, 1], [x0 / w, 1]);
    const color: WallShape['color'] = [0, 0, 0];
    let depth = 0;
    for (const [x, y] of run) {
      const i = Math.floor((y + h) / 2) * w + x;
      for (let c = 0; c < 3; c++) color[c] += img.rgb[3 * i + c];
      depth += img.depth[i];
    }
    for (let c = 0; c < 3; c++) color[c] /= 255 * run.length;
    const shape = { points, color, depth: depth / run.length, smooth: points.map((_, k) => k > 0 && k < 16) };
    if (validShape(shape)) return shape;
  }
}

// A periodic bank that ends at an illuminated curve has a shaped edge.
// Reuse its measured pitch and finish, clipping the lattice to that edge.
export function curvedBanks(img: PhotoSamples, fit: PhotoWall) {
  const s = fit.sweep;
  if (!s || s.horizontal || !s.led) return;
  const banks = fit.panels.filter((p) => p.slats && p.bottom - p.top > 0.74);
  const lo = Math.min(...s.samples),
    hi = Math.max(...s.samples);
  const left = lo > 0.08 && hi < 0.5;
  const right = lo > 0.5 && hi < 0.92;
  const bank = banks.find((p) =>
    left ? p.right <= lo && p.left < 0.09 : right && p.left >= hi && p.right > 0.91,
  );
  if (!bank) return;
  const edge = left ? 0 : 1;
  const points = s.samples.map((v, i): Vertex => [v, s.start + ((s.end - s.start) * i) / 16]);
  points.push([edge, s.end], [edge, s.start]);
  const pitch = (bank.right - bank.left) / bank.slats;
  const shaped: WallShape = {
    points,
    color: bank.color,
    depth: bank.depth,
    slats: Math.min(160, Math.round((left ? hi : 1 - lo) / pitch)),
    smooth: points.map((_, k) => k > 0 && k < 16),
  };
  if (!validShape(shaped)) return;
  const lower = lowerEdge(img);
  return {
    panels: banks.filter((p) => (left ? p.left >= hi : p.right <= lo)),
    shapes: lower ? [shaped, lower] : [shaped],
  };
}

// Measure where groups of grooves begin and end. Staggered panels can
// share the same pitch and otherwise look like one tall rectangle.
function staggered(img: PhotoSamples, bank: Bank): Bank[] {
  if (bank.horizontal || bank.slats < 9 || bank.bottom - bank.top < 0.55) return [bank];
  const { width: w, height: h } = img,
    n = bank.slats;
  const pitch = (bank.right - bank.left) / n;
  const runs = Array.from({ length: n }, (_, k) => {
    const x0 = Math.max(1, Math.round((bank.left + k * pitch) * w)),
      x1 = Math.round((bank.left + (k + 1) * pitch) * w);
    const rows = [];
    for (let y = Math.round(bank.top * h); y < bank.bottom * h; y++) {
      let min = 255,
        max = 0;
      for (let x = x0; x < x1; x++) {
        const val = light(img, y * w + x);
        min = Math.min(min, val);
        max = Math.max(max, val);
      }
      if (max - min > 36) rows.push(y / h);
    }
    return rows;
  });
  const spans = (a: number, b: number) => {
    const bins = runs.slice(a, b).filter((r) => r.length > 0.21 * h);
    if (bins.length < (b - a) * 0.65) return;
    const median = (a: number[]) => a.sort((a, b) => a - b)[a.length >> 1];
    return [median(bins.map((r) => r[1])), median(bins.map((r) => r[r.length - 2]))];
  };
  let best = 0.092,
    result = [bank];
  for (let k = 3; k <= n - 3; k++) {
    const l = spans(0, k),
      r = spans(k, n);
    if (!l || !r) continue;
    const score = Math.abs(l[0] - r[0]) + Math.abs(l[1] - r[1]);
    if (score <= best || Math.min(l[1] - l[0], r[1] - r[0]) < 0.4) continue;
    const seam = bank.left + pitch * k;
    best = score;
    result = [
      { ...bank, right: seam, top: l[0], bottom: l[1], slats: k },
      { ...bank, left: seam, top: r[0], bottom: r[1], slats: n - k },
    ];
  }
  return result;
}

export function framedBanks(img: PhotoSamples, banks: Bank[], circle: PhotoWall['circle']) {
  const shapes: WallShape[] = [];
  const shelves = shelfPanels(img, banks);
  const panels: Bank[] = [];
  const joined: Bank[] = [];
  for (const p of banks) {
    const next = joined.find(
      (a) =>
        !p.horizontal &&
        !a.horizontal &&
        Math.abs(p.left - a.left) * img.width < 3 &&
        Math.abs(p.right - a.right) * img.width < 3 &&
        Math.abs(p.slats - a.slats) <= 1 &&
        Math.min(Math.abs(p.bottom - a.top), Math.abs(p.top - a.bottom)) < 0.012,
    );
    if (next) {
      next.top = Math.min(next.top, p.top);
      next.bottom = Math.max(next.bottom, p.bottom);
    } else joined.push({ ...p });
  }
  for (const bank of joined) {
    if (!bank.horizontal) {
      panels.push(...staggered(img, bank));
      continue;
    }
    const w = (bank.right - bank.left) * img.width,
      h = (bank.bottom - bank.top) * img.height;
    const cx = (bank.left + bank.right) / 2,
      cy = (bank.top + bank.bottom) / 2;
    if (circle && Math.hypot((cx - circle.x) / circle.rx, (cy - circle.y) / circle.ry) < 1.1) continue;
    if (w / h > 0.82 && w / h < 1.22 && h > img.height * 0.07) {
      // A bank narrowing on both ends has a round outline. Verify that
      // the corners lack the grooves seen across the centre.
      const texture = (u: number, v: number) => {
        let total = 0;
        const x = Math.round(bank.left * img.width + u * w);
        for (let dy = -3; dy < 3; dy++) {
          const y = Math.round(bank.top * img.height + v * h) + dy;
          const i = y * img.width + x;
          total += Math.abs(light(img, i) - light(img, i + img.width));
        }
        return total;
      };
      const ends = [0.13, 0.87].flatMap((v) => [0.08, 0.92].map((u) => texture(u, v)));
      if (ends.filter((t) => t < texture(0.5, 0.5) * 0.55).length >= 3) {
        const points = Array.from({ length: 12 }, (_, i): Vertex => [
          cx + 0.5 * (bank.right - bank.left) * Math.cos((i * Math.PI) / 6),
          cy + 0.5 * (bank.bottom - bank.top) * Math.sin((i * Math.PI) / 6),
        ]);
        const shape = {
          points,
          smooth: points.map(() => true),
          color: bank.color,
          depth: bank.depth,
          slats: bank.slats,
          horizontal: true,
        };
        if (validShape(shape)) {
          shapes.push(shape);
          continue;
        }
      }
    }
    if (w >= 0.2 * img.width) panels.push(bank);
  }
  return { panels: [...panels, ...shelves].slice(0, 36), shapes };
}

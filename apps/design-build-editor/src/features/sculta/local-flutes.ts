import type { PhotoSamples, PhotoWall } from './photo-wall-fit';

type Row = { y: number; first: number; last: number; pitch: number };
type Bank = { anchor: Row; rows: Row[] };

function quantile(values: number[], fraction: number) {
  return values.sort((a, b) => a - b)[Math.floor(values.length * fraction)];
}

// Use one positive edge per ridge. A full-height projection loses short runs
// and can connect two separate banks through a solid horizontal panel.
function rowRuns(edges: Float32Array, y: number) {
  const peaks: number[] = [];
  for (let x = 1; x < edges.length - 1; x++) {
    if (edges[x] > 4 && edges[x] > edges[x - 1] && edges[x] >= edges[x + 1]) peaks.push(x);
  }
  const runs: Row[] = [];
  for (let i = 0; i + 5 < peaks.length; i++) {
    let j = i + 1;
    while (j + 1 < peaks.length) {
      const pitch = (peaks[j] - peaks[i]) / (j - i);
      if (Math.abs(peaks[j + 1] - peaks[j] - pitch) > Math.max(1, pitch * 0.2)) break;
      j++;
    }
    const pitch = (peaks[j] - peaks[i]) / (j - i);
    if (j - i < 5 || pitch < 2.5) continue;
    runs.push({ y, first: peaks[i], last: peaks[j], pitch });
    i = j;
  }
  return runs;
}

function scan(img: PhotoSamples): PhotoWall['panels'] {
  const { width: w, height: h, rgb, depth } = img;
  const edges = new Float32Array(w);
  const banks: Bank[] = [];
  let active: Bank[] = [];
  const gap = Math.max(3, Math.round(h * 0.04));
  for (let y = 0; y < h; y++) {
    for (let x = 1; x < w; x++) {
      const i = 3 * (y * w + x);
      edges[x] =
        0.299 * (rgb[i] - rgb[i - 3]) + 0.587 * (rgb[i + 1] - rgb[i - 2]) + 0.114 * (rgb[i + 2] - rgb[i - 1]);
    }
    active = active.filter(({ rows }) => y - rows[rows.length - 1].y <= gap);
    for (const run of rowRuns(edges, y)) {
      const bank = active.find(({ anchor, rows }) => {
        const dy = y - rows[rows.length - 1].y;
        if (!dy || Math.abs(run.pitch - anchor.pitch) > anchor.pitch * 0.15) return false;
        const overlap = Math.min(run.last, anchor.last) - Math.max(run.first, anchor.first);
        const offset = (run.first - anchor.first) / anchor.pitch;
        return (
          overlap >= 0.6 * Math.min(run.last - run.first, anchor.last - anchor.first) &&
          Math.abs(offset - Math.round(offset)) <= 0.22
        );
      });
      if (!bank) {
        const next = { anchor: run, rows: [run] };
        banks.push(next);
        active.push(next);
      } else {
        bank.rows.push(run);
        if (run.last - run.first > bank.anchor.last - bank.anchor.first) bank.anchor = run;
      }
    }
  }

  return banks
    .flatMap(({ rows }) => {
      const top = rows[0].y,
        bottom = rows[rows.length - 1].y + 1;
      if (rows.length < Math.max(10, h * 0.05, (bottom - top) * 0.55)) return [];
      // Ignore isolated extra edges and rows partially hidden by foreground objects.
      const pitch = quantile(
        rows.map((r) => r.pitch),
        0.5,
      );
      const first = quantile(
        rows.map((r) => r.first),
        0.25,
      );
      const last = quantile(
        rows.map((r) => r.last),
        0.75,
      );
      const left = Math.max(0, first - pitch / 2);
      const right = Math.min(w, last + pitch / 2);
      const channels: number[][] = [[], [], [], []];
      for (const row of rows) {
        for (let x = row.first; x <= row.last; x += row.pitch) {
          const i = row.y * w + Math.round(x);
          for (let c = 0; c < 3; c++) channels[c].push(rgb[3 * i + c]);
          channels[3].push(depth[i]);
        }
      }
      const color: PhotoWall['backing'] = [0, 0, 0];
      for (let c = 0; c < 3; c++) color[c] = quantile(channels[c], 0.75) / 255;
      return [
        {
          left: left / w,
          right: right / w,
          top: top / h,
          bottom: bottom / h,
          slats: Math.min(160, Math.round((last - first) / pitch) + 1),
          depth: Math.max(0, Math.min(1, quantile(channels[3], 0.5))),
          color,
        },
      ];
    })
    .sort((a, b) => b.slats * (b.bottom - b.top) - a.slats * (a.bottom - a.top))
    .slice(0, 6);
}

export function localFlutes(img: PhotoSamples): PhotoWall['panels'] {
  const { width: w, height: h } = img;
  const rgb = new Uint8Array(w * h * 3),
    depth = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        j = x * h + y;
      depth[j] = img.depth[i];
      for (let c = 0; c < 3; c++) rgb[3 * j + c] = img.rgb[3 * i + c];
    }
  const horizontal = scan({ width: h, height: w, rgb, depth }).map(({ top, bottom, left, right, ...p }) => ({
    ...p,
    left: top,
    right: bottom,
    top: left,
    bottom: right,
    horizontal: true,
  }));
  return [...scan(img), ...horizontal];
}

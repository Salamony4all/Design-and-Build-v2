import type { PhotoSamples } from './photo-wall-fit';
import type { StructureKind } from './structure-cad';

const clamp = (n: number, a = 0, b = 1) => Math.max(a, Math.min(b, n));
const quantile = (a: number[], q: number) => a.sort((x, y) => x - y)[Math.round(q * (a.length - 1))] ?? 0;

function validatePhotoSamples(img: PhotoSamples) {
  const { width: w, height: h, rgb, depth } = img ?? ({} as PhotoSamples);
  const rgbUnknown: unknown = rgb;
  const depthUnknown: unknown = depth;
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    Math.min(w, h) < 64 ||
    Math.max(w, h) > 2048 ||
    !(rgbUnknown instanceof Uint8Array || rgbUnknown instanceof Uint8ClampedArray) ||
    rgb.length !== 3 * w * h ||
    !(depthUnknown instanceof Float32Array) ||
    depth.length !== w * h
  ) {
    throw new Error('Invalid photo buffer or dimensions. Use a larger, tightly cropped photo.');
  }
}

// Follow a continuous upper edge, preferring edges corroborated by relative
// depth when available. Perspective, occlusion and glare make isolated vertical
// samples unsafe.
export function traceStructureCrown(img: PhotoSamples, gray: Float32Array) {
  const { width: w, height: h, depth } = img;
  const start = Math.max(4, Math.round(h * 0.034));
  const stop = Math.floor(h * 0.57);
  const strideY = Math.max(2, Math.round(h * 0.009));
  const stride = strideY * w;
  const headerBandY = Math.round(h * 0.26);

  let depthMin = Infinity;
  let depthMax = -Infinity;
  for (let i = 0; i < depth.length; i++) {
    const d = depth[i];
    if (Number.isFinite(d)) {
      if (d < depthMin) depthMin = d;
      if (d > depthMax) depthMax = d;
    }
  }
  const hasDepth = depthMax - depthMin > 1e-4;

  const prev = new Int8Array(w * stop);
  const confidence = new Float32Array(w * stop);
  let cost = new Float32Array(stop);
  let next = new Float32Array(stop);

  for (let x = 0; x < w; x++) {
    for (let y = start; y < stop; y++) {
      const i = y * w + x;
      const edge = gray[i + stride] - gray[i - stride];
      let power: number;
      if (hasDepth) {
        const jump = depth[i + stride] - depth[i - stride];
        power =
          clamp(Math.abs(edge) / 95) * 0.36 +
          clamp(edge / 120) * 0.36 +
          clamp(Math.abs(jump) * 5) * 0.32 +
          clamp(jump * 6) * 0.28;
      } else {
        // Without a depth channel, allow both bright-on-dark and dark-on-bright silhouettes.
        power = clamp(Math.abs(edge) / 75) * 0.68 + clamp(edge / 120) * 0.22;
      }

      // Suppress floating overhead headers, signage/wordmarks, and thin ceiling trusses:
      // a true canopy/shell crown stays backed by solid structure below the edge, whereas
      // floating text or ceiling bars quickly revert back to background tone underneath.
      const absEdge = Math.abs(edge);
      if (absEdge > 18 && power > 0.08) {
        const bg = gray[i - stride];
        const sign = edge >= 0 ? 1 : -1;
        const inHeaderBand = y < headerBandY;
        const minDy = strideY * 2;
        const maxDy = Math.min(
          h - 1 - y,
          Math.max(minDy + 4, Math.round(h * (inHeaderBand ? 0.11 : 0.075))),
        );
        const stepDy = Math.max(1, Math.floor((maxDy - minDy) / 10));
        let samples = 0;
        let reverted = 0;
        for (let dy = minDy; dy <= maxDy; dy += stepDy) {
          samples++;
          const delta = (gray[(y + dy) * w + x] - bg) * sign;
          if (delta < absEdge * 0.32) reverted++;
        }
        const revertFrac = samples > 0 ? reverted / samples : 0;
        if (inHeaderBand) {
          if (revertFrac > 0.18) {
            power *= clamp(1 - (revertFrac - 0.12) * 2.1, 0.04, 1);
          }
          // Wordmarks / overhead signage also have rapid horizontal dark-light stroke flips.
          const spanX = Math.max(6, Math.round(w * 0.035));
          const x0 = Math.max(1, x - spanX);
          const x1 = Math.min(w - 2, x + spanX);
          let flips = 0;
          let prevSide = 0;
          const rowBase = Math.min(h - 1, y + strideY) * w;
          const thresh = bg + edge * 0.45;
          for (let rx = x0; rx <= x1; rx += 2) {
            const side = (gray[rowBase + rx] - thresh) * sign >= 0 ? 1 : -1;
            if (prevSide !== 0 && side !== prevSide) flips++;
            prevSide = side;
          }
          if (flips >= 3) {
            power *= clamp(1 - (flips - 2) * 0.28, 0.08, 1);
          }
        } else if (revertFrac > 0.42) {
          power *= clamp(1 - (revertFrac - 0.35) * 1.4, 0.15, 1);
        }
      }
      const index = x * stop + y;
      confidence[index] = power;
      let best = cost[y];
      let which = 0;
      for (let dy = -3; dy <= 3; dy++) {
        if (y + dy < start || y + dy >= stop) continue;
        const score = cost[y + dy] - 0.035 * Math.abs(dy) - 0.016 * dy * dy;
        if (score > best) {
          best = score;
          which = dy;
        }
      }
      prev[index] = which;
      next[y] = best + power - (0.21 * y) / stop;
    }
    [next, cost] = [cost, next];
  }

  // Restrict argmax strictly to [start, stop) so untouched rows [0..start-1] never win.
  let bestY = start;
  let bestCost = cost[start];
  for (let row = start + 1; row < stop; row++) {
    if (cost[row] > bestCost) {
      bestCost = cost[row];
      bestY = row;
    }
  }

  let y = bestY;
  const path = new Array<number>(w);
  const support: number[] = [];
  for (let x = w - 1; x >= 0; x--) {
    path[x] = y;
    const i = x * stop + y;
    if (confidence[i] > 0.43) support.push(x);
    y += prev[i];
  }

  const left = quantile(support, 0.018);
  const right = quantile(support, 0.982);
  const span = Math.max(1, right - left);
  const band = Math.max(2, Math.floor(span / 35));
  const profile = Array.from({ length: 25 }, (_, i) => {
    const x = left + Math.round((span * i) / 24);
    return [x / w, quantile(path.slice(Math.max(0, x - band), x + band + 1), 0.5) / h] as [number, number];
  });
  const ys = profile.map((p) => p[1]);
  const peak = ys.indexOf(Math.min(...ys));
  const base = quantile(ys.slice(), 0.86);

  return {
    start,
    stop,
    path,
    profile,
    peak: peak / 24,
    amplitude: base - Math.min(...ys),
    support: support.length / w,
    span: span / w,
  };
}

// Examine many cross-sections for progressively foreshortened lines.
// Count each run only once per scan. Repeated short spans confined to a
// wordmark or a specular highlight have little spatial support.
function ridges(gray: Float32Array, w: number, h: number, vertical: boolean) {
  const n = vertical ? h : w;
  const step = vertical ? w : 1;
  const reach = Math.max(2, Math.round(n * 0.01));
  const counts: number[] = [];
  const bright: number[] = [];
  const centres: number[] = [];

  const iStart = vertical ? 5 : 10;
  const iStop = vertical ? 76 : 45;
  for (let i = iStart; i < iStop; i++) {
    const offset = Math.floor((i * (vertical ? w : h)) / 80) * (vertical ? 1 : w);
    const peaks: number[] = [];
    for (let j = Math.max(reach, Math.round(n * (vertical ? 0.14 : 0.02))); j < n * (vertical ? 0.57 : 0.96); j++) {
      const k = offset + j * step;
      const v = gray[k];
      if (v < gray[k - step] || v <= gray[k + step]) continue;
      const higher = Math.max(gray[k - reach * step], gray[k + reach * step]);
      if (v - higher < Math.max(17, (255 - v) * 0.22) || j - (peaks.at(-1) ?? 0) < reach * 0.8) continue;
      peaks.push(j);
    }
    let run = 0;
    let light = 0;
    let at = 0;
    for (let a = 0; a + 3 < peaks.length; a++) {
      let b = a + 1;
      let pitch = peaks[b] - peaks[a];
      if (pitch > n * 0.14) continue;
      while (b + 1 < peaks.length) {
        const gap = peaks[b + 1] - peaks[b];
        if (Math.abs(gap - pitch) > pitch * 0.36 + 1) break;
        pitch = 0.58 * pitch + 0.42 * gap;
        b++;
      }
      if (b - a + 1 > run && peaks[b] - peaks[a] > n * 0.094) {
        run = b - a + 1;
        at = (peaks[a] + peaks[b]) / (2 * n);
        light = peaks.slice(a, b + 1).filter((x) => gray[offset + x * step] > 211).length / run;
      }
    }
    if (run >= 4) {
      counts.push(run);
      bright.push(light);
      centres.push(at);
    }
  }

  return {
    count: quantile(counts, 0.88),
    votes: counts.length,
    light: quantile(bright, 0.5),
    midpoint: quantile(centres, 0.5),
  };
}

function analyzeDepthStructure(
  depth: Float32Array,
  w: number,
  h: number,
  roofPath: readonly number[],
  depthMin: number,
  depthMax: number,
) {
  const range = depthMax - depthMin;
  if (!(range > 1e-4)) {
    return {
      corrugationVotes: 0,
      crownCorrugationVotes: 0,
      corrugationCount: 0,
      smoothCrown: false,
      interiorSpread: 0,
    };
  }

  // 1. Measure smoothness along the upper crown fascia strip independently of
  //    deeper interior rows, plus foreground-to-interior depth spread below the
  //    roof silhouette (for soft initial projection nudging).
  let secondDiffSum = 0;
  let secondDiffCnt = 0;
  const fgSamples: number[] = [];
  const crownRows: number[] = [];
  const stepX = Math.max(2, Math.floor(w / 64));
  const stepY = Math.max(2, Math.floor(h / 48));
  const bandDepth = Math.max(4, Math.round(h * 0.08));

  for (let x = Math.round(w * 0.14); x < Math.round(w * 0.86); x += stepX) {
    const ry = Math.min(h - 2, Math.max(2, roofPath[x] ?? Math.round(h * 0.2)));
    crownRows.push(ry);
    const yBand = Math.min(h - 1, ry + Math.round(bandDepth * 0.5));
    if (x >= 2 && x + 2 < w) {
      const d0 = depth[yBand * w + x - 2]!;
      const d1 = depth[yBand * w + x]!;
      const d2 = depth[yBand * w + x + 2]!;
      secondDiffSum += Math.abs(d0 - 2 * d1 + d2) / range;
      secondDiffCnt++;
    }
    for (let y = ry + 3; y < Math.min(h - 2, Math.round(h * 0.82)); y += stepY) {
      fgSamples.push((depth[y * w + x]! - depthMin) / range);
    }
  }

  // 2. Scan upper horizontal rows for periodic depth ridges (rib corrugation),
  //    tracking crown-band hits separately so interior wall slats or recessed
  //    lighting below a smooth monolithic shell crown cannot masquerade as ribs.
  const reach = Math.max(2, Math.round(w * 0.01));
  const crownFloorY = (crownRows.length ? quantile(crownRows.slice(), 0.75) : Math.round(h * 0.25)) + bandDepth;
  const counts: number[] = [];
  let crownCorrugationVotes = 0;
  for (let i = 10; i < 45; i++) {
    const y = Math.floor((i * h) / 80);
    const rowOff = y * w;
    const peaks: number[] = [];
    for (let x = Math.max(reach, Math.round(w * 0.04)); x < w * 0.96 - reach; x++) {
      const v = depth[rowOff + x]!;
      if (v < depth[rowOff + x - 1]! || v <= depth[rowOff + x + 1]!) continue;
      const side = Math.max(depth[rowOff + x - reach]!, depth[rowOff + x + reach]!);
      if (v - side < range * 0.045 || x - (peaks.at(-1) ?? 0) < reach * 0.8) continue;
      peaks.push(x);
    }
    let run = 0;
    for (let a = 0; a + 3 < peaks.length; a++) {
      let b = a + 1;
      let pitch = peaks[b]! - peaks[a]!;
      if (pitch > w * 0.14) continue;
      while (b + 1 < peaks.length) {
        const gap = peaks[b + 1]! - peaks[b]!;
        if (Math.abs(gap - pitch) > pitch * 0.36 + 1) break;
        pitch = 0.58 * pitch + 0.42 * gap;
        b++;
      }
      if (b - a + 1 > run && peaks[b]! - peaks[a]! > w * 0.094) {
        run = b - a + 1;
      }
    }
    if (run >= 4) {
      counts.push(run);
      if (y <= crownFloorY) crownCorrugationVotes++;
    }
  }

  const meanCurv = secondDiffCnt > 0 ? secondDiffSum / secondDiffCnt : 1;
  const smoothCrown = meanCurv < 0.025 && crownCorrugationVotes < 2;
  const interiorSpread =
    fgSamples.length >= 16 ? Math.max(0, quantile(fgSamples.slice(), 0.9) - quantile(fgSamples.slice(), 0.1)) : 0;

  return {
    corrugationVotes: counts.length,
    crownCorrugationVotes,
    corrugationCount: counts.length ? quantile(counts, 0.88) : 0,
    smoothCrown,
    interiorSpread,
  };
}

export function fitStructure(
  img: PhotoSamples,
  preferred: 'auto' | StructureKind,
  scale: { width: number; height: number; depth: number },
) {
  validatePhotoSamples(img);
  if (![scale.width, scale.height, scale.depth].every((n) => Number.isFinite(n) && n > 0)) {
    throw new Error('Invalid host dimensions for structure estimation.');
  }

  const { width: w, height: h, rgb, depth } = img;
  const gray = new Float32Array(depth.length);
  let brightPixels = 0;
  let depthMin = Infinity;
  let depthMax = -Infinity;
  for (let i = 0; i < gray.length; i++) {
    const g = rgb[3 * i] * 0.299 + rgb[3 * i + 1] * 0.587 + rgb[3 * i + 2] * 0.114;
    gray[i] = g;
    if (g > 228) brightPixels++;
    const d = depth[i]!;
    if (Number.isFinite(d)) {
      if (d < depthMin) depthMin = d;
      if (d > depthMax) depthMax = d;
    }
  }
  const hasDepth = depthMax - depthMin > 1e-4;

  const roof = traceStructureCrown(img, gray);
  const across = ridges(gray, w, h, false);
  const down = ridges(gray, w, h, true);
  const depthSig = hasDepth
    ? analyzeDepthStructure(depth, w, h, roof.path, depthMin, depthMax)
    : { corrugationVotes: 0, crownCorrugationVotes: 0, corrugationCount: 0, smoothCrown: false, interiorSpread: 0 };

  const rgbEvidence = across.votes + down.votes;
  const rgbBands = Math.max(
    across.votes >= 3 ? across.count : 0,
    down.votes >= 3 ? down.count : 0,
  );
  // Require the upper crown itself to be non-smooth AND backed by either
  // corroborating RGB ridge/rib evidence or sustained crown-penetrating 3D depth
  // corrugation before depth votes can push Auto classification to 'canopy'.
  const strongDepthRibs =
    hasDepth &&
    !depthSig.smoothCrown &&
    depthSig.corrugationVotes >= 4 &&
    ((rgbEvidence >= 6 && rgbBands >= 5) ||
      (depthSig.crownCorrugationVotes >= 3 && depthSig.corrugationVotes >= 10 && depthSig.corrugationCount >= 5));
  const evidence = rgbEvidence + (strongDepthRibs ? depthSig.corrugationVotes : 0);
  const bands = Math.max(rgbBands, strongDepthRibs ? depthSig.corrugationCount : 0);
  const detected: StructureKind =
    hasDepth && depthSig.smoothCrown && rgbEvidence < 18
      ? 'shell'
      : evidence >= 10 && bands >= 5
        ? 'canopy'
        : 'shell';
  const kind = preferred === 'auto' ? detected : preferred;

  if (roof.support < 0.16 || roof.span < 0.35) {
    throw new Error('No continuous top edge found. Crop closer or start with dimensions.');
  }

  const H = Math.round(scale.height);
  const W = Math.round(scale.width);
  const wave = clamp(roof.amplitude * 1.1, 0.02, 0.3);
  const rise = Math.round(H * wave);

  // Keep physical dimensions anchored to host scale; when a continuous real
  // depth recession exists inside the structure body, nudge initial D softly
  // within [0.80x .. 1.25x] of host depth while keeping all mm controls editable.
  let estimatedD = Math.round(scale.depth);
  if (hasDepth && depthSig.interiorSpread > 0.18) {
    const factor = clamp(0.82 + depthSig.interiorSpread * 0.55, 0.8, 1.25);
    estimatedD = Math.round(clamp(scale.depth * factor, Math.max(600, scale.depth * 0.8), Math.min(4500, scale.depth * 1.25)));
  }

  const params: Record<string, number> = {
    W,
    H,
    D: estimatedD,
    WAVE: rise,
    PEAK: Math.round(100 * clamp(roof.peak, 0.1, 0.9)),
    RADIUS: Math.round(Math.min(W, H) * (0.1 + wave * 0.35)),
    LED: Number(Math.max(down.light, across.light) > 0.25 || brightPixels > gray.length * 0.006),
  };

  if (kind === 'canopy') {
    params.RIBS = bands || Math.max(4, Math.round(W / 450));
    params.T = Math.round(clamp((W / params.RIBS) * 0.15, 22, 120));
    params.SUPPORT = across.votes >= 6 && Math.abs(across.midpoint - 0.5) > 0.14 ? Number(across.midpoint > 0.5) : 2;
  } else {
    params.T = Math.round(clamp(Math.min(W, H) * (0.06 + 0.11 * wave), 60, 500));
  }

  return {
    kind,
    params,
    detected,
    profile: roof.profile,
    coverage: Math.round(roof.support * 100),
    bands,
    evidence,
    usedDepth: hasDepth,
  };
}

export type StructureFit = ReturnType<typeof fitStructure>;

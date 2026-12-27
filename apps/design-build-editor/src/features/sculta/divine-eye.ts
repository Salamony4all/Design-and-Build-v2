// Pure TypeScript port of core perceptual metrics & Divine Eye visual judge
// signals from github.com/img2threejs/img2threejs:
//   - forge/_shared/color_metrics.py (D65 sRGB->CIELAB & full CIEDE2000)
//   - forge/stage4_review/objectness.py (HOG cosine objectness similarity)
//   - forge/stage4_review/interior_difference.py (bbox-aligned banded interior diff)
//   - forge/stage4_review/diagnose_render_multi_angle.py (orbit non-degeneracy gate)
// Zero DOM/WebGL imports — runs identically in Node/Vitest and browser.

export type Rgb255 = [number, number, number];
export type Rgb01 = [number, number, number];
export type LabTuple = [number, number, number];

export type BoothMaterialRole =
  | 'floor'
  | 'overhead'
  | 'wall'
  | 'column'
  | 'counter'
  | 'pedestal'
  | 'shelf'
  | 'lightbox'
  | 'led';

export interface ResolvedBoothMaterial {
  material: string;
  colorRgb: Rgb01;
  emissive?: Rgb01;
  emissiveStrength?: number;
  grain: 'L' | 'N';
  edge: 'ALL' | 'NONE';
  role: string;
}

export type DivineEyeDefectCode =
  | 'overhead_gap'
  | 'mid_too_closed'
  | 'mid_too_sparse'
  | 'lower_mismatch'
  | 'palette_drift'
  | 'flat_orbit_degenerate';

export interface BandInteriorDetail {
  name: 'overhead' | 'mid' | 'lower';
  lumaDiff: number;
  deltaE00: number;
  refFill: number;
  renderFill: number;
  cellsCompared: number;
  score: number;
}

export interface BandedInteriorResult {
  score: number;
  lumaDiff: number;
  avgDeltaE00: number;
  cellsCompared: number;
  bands: {
    overhead: BandInteriorDetail;
    mid: BandInteriorDetail;
    lower: BandInteriorDetail;
  };
}

export interface MultiAngleGateResult {
  nonDegenerate: boolean;
  minRatio: number;
  ratios: number[];
}

export interface ImageFrameInput {
  width: number;
  height: number;
  /** Packed RGB bytes (`3 * width * height`, values `0..255`). */
  rgb: Uint8Array;
  /** Binary foreground mask (`width * height`, `0 | 1`). */
  mask: Uint8Array;
}

export interface DivineEyeEvaluation {
  overallScore: number;
  silhouetteIoU: number;
  hogObjectness: number;
  interiorScore: number;
  avgDeltaE00: number;
  orbitNonDegenerate: boolean;
  minOrbitRatio: number;
  verdict: 'pass' | 'refine' | 'reject';
  bands: {
    overhead: BandInteriorDetail;
    mid: BandInteriorDetail;
    lower: BandInteriorDetail;
  };
  defects: DivineEyeDefectCode[];
}

const _XN = 95.047;
const _YN = 100.0;
const _ZN = 108.883;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function linearizeSrgb(channel255: number): number {
  const c = clamp(channel255, 0, 255) / 255.0;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Canonical D65 (2° observer) sRGB (`0..255`) -> CIELAB `(L*, a*, b*)`. */
export function srgbToLab(rgb: Rgb255): LabTuple {
  const r = linearizeSrgb(rgb[0]);
  const g = linearizeSrgb(rgb[1]);
  const b = linearizeSrgb(rgb[2]);
  const x = (r * 0.4124 + g * 0.3576 + b * 0.1805) * 100.0;
  const y = (r * 0.2126 + g * 0.7152 + b * 0.0722) * 100.0;
  const z = (r * 0.0193 + g * 0.1192 + b * 0.9505) * 100.0;
  const f = (t: number) => (t > 0.008856 ? t ** (1.0 / 3.0) : 7.787 * t + 16.0 / 116.0);
  const fx = f(x / _XN);
  const fy = f(y / _YN);
  const fz = f(z / _ZN);
  return [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)];
}

/** Full CIEDE2000 perceptual color difference (`kL = kC = kH = 1`). */
export function ciede2000(lab1: LabTuple, lab2: LabTuple): number {
  const [l1, a1, b1] = lab1;
  const [l2, a2, b2] = lab2;
  const c1 = Math.hypot(a1, b1);
  const c2 = Math.hypot(a2, b2);
  const cBar = (c1 + c2) / 2.0;
  const cBar7 = cBar ** 7;
  const g = cBar > 0 ? 0.5 * (1.0 - Math.sqrt(cBar7 / (cBar7 + 25.0 ** 7))) : 0.0;
  const a1p = (1.0 + g) * a1;
  const a2p = (1.0 + g) * a2;
  const c1p = Math.hypot(a1p, b1);
  const c2p = Math.hypot(a2p, b2);

  const hp = (ap: number, bp: number): number => {
    if (ap === 0.0 && bp === 0.0) return 0.0;
    const deg = Math.atan2(bp, ap) * RAD2DEG;
    return deg < 0 ? deg + 360.0 : deg;
  };

  const h1p = hp(a1p, b1);
  const h2p = hp(a2p, b2);

  const dLp = l2 - l1;
  const dCp = c2p - c1p;
  let dhp = 0.0;
  if (c1p * c2p !== 0.0) {
    if (Math.abs(h2p - h1p) <= 180.0) dhp = h2p - h1p;
    else if (h2p - h1p > 180.0) dhp = h2p - h1p - 360.0;
    else dhp = h2p - h1p + 360.0;
  }
  const dHp = 2.0 * Math.sqrt(c1p * c2p) * Math.sin((dhp / 2.0) * DEG2RAD);

  const lpBar = (l1 + l2) / 2.0;
  const cpBar = (c1p + c2p) / 2.0;
  let hpBar = h1p + h2p;
  if (c1p * c2p !== 0.0) {
    if (Math.abs(h1p - h2p) <= 180.0) hpBar = (h1p + h2p) / 2.0;
    else if (h1p + h2p < 360.0) hpBar = (h1p + h2p + 360.0) / 2.0;
    else hpBar = (h1p + h2p - 360.0) / 2.0;
  }

  const t =
    1.0 -
    0.17 * Math.cos((hpBar - 30.0) * DEG2RAD) +
    0.24 * Math.cos(2.0 * hpBar * DEG2RAD) +
    0.32 * Math.cos((3.0 * hpBar + 6.0) * DEG2RAD) -
    0.2 * Math.cos((4.0 * hpBar - 63.0) * DEG2RAD);
  const dTheta = 30.0 * Math.exp(-(((hpBar - 275.0) / 25.0) ** 2));
  const cpBar7 = cpBar ** 7;
  const rc = cpBar > 0 ? 2.0 * Math.sqrt(cpBar7 / (cpBar7 + 25.0 ** 7)) : 0.0;
  const lpM50Sq = (lpBar - 50.0) ** 2;
  const sl = 1.0 + (0.015 * lpM50Sq) / Math.sqrt(20.0 + lpM50Sq);
  const sc = 1.0 + 0.045 * cpBar;
  const sh = 1.0 + 0.015 * cpBar * t;
  const rt = -Math.sin(2.0 * dTheta * DEG2RAD) * rc;

  return Math.sqrt(
    (dLp / sl) ** 2 +
      (dCp / sc) ** 2 +
      (dHp / sh) ** 2 +
      rt * (dCp / sc) * (dHp / sh),
  );
}

/** CIEDE2000 perceptual difference between two sRGB colors (`0..255`). */
export function deltaERgb(rgb1: Rgb255, rgb2: Rgb255): number {
  return ciede2000(srgbToLab(rgb1), srgbToLab(rgb2));
}

function luma255(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Returns `[0..1]` RGB by sorting pixels by luminance, discarding bottom 15%
 * shadow crevices & top 15% specular glares, then taking the per-channel median.
 */
export function trimmedMedianRgb(pixels: ReadonlyArray<Rgb255>, fallback: Rgb01 = [0.78, 0.77, 0.75]): Rgb01 {
  if (pixels.length === 0) return fallback;
  if (pixels.length < 7) {
    const r = pixels.reduce((s, p) => s + p[0], 0) / pixels.length / 255;
    const g = pixels.reduce((s, p) => s + p[1], 0) / pixels.length / 255;
    const b = pixels.reduce((s, p) => s + p[2], 0) / pixels.length / 255;
    return [clamp(r, 0.03, 0.98), clamp(g, 0.03, 0.98), clamp(b, 0.03, 0.98)];
  }
  const byLuma = [...pixels].sort((a, b) => luma255(a[0], a[1], a[2]) - luma255(b[0], b[1], b[2]));
  const lo = Math.floor(byLuma.length * 0.15);
  const hi = Math.max(lo + 1, Math.ceil(byLuma.length * 0.85));
  const kept = byLuma.slice(lo, hi);
  const mid = kept.length >> 1;
  const rs = kept.map((p) => p[0]).sort((a, b) => a - b);
  const gs = kept.map((p) => p[1]).sort((a, b) => a - b);
  const bs = kept.map((p) => p[2]).sort((a, b) => a - b);
  return [
    clamp(rs[mid]! / 255, 0.03, 0.98),
    clamp(gs[mid]! / 255, 0.03, 0.98),
    clamp(bs[mid]! / 255, 0.03, 0.98),
  ];
}

function clampColor01(rgb: Rgb01): Rgb01 {
  return [clamp(rgb[0], 0.04, 0.98), clamp(rgb[1], 0.04, 0.98), clamp(rgb[2], 0.04, 0.98)];
}

/**
 * Resolves a Sculta fabrication material & finish from CIELAB `(L*, a*, b*, C*)`,
 * local luminance variance, and structural role. Never paints wood/metal/signage
 * identically as flat plaster.
 */
export function classifyBoothMaterial(
  rgb01: Rgb01,
  role: BoothMaterialRole,
  opts?: { lumaVariance?: number; raisedFloor?: boolean },
): ResolvedBoothMaterial {
  const colorRgb = clampColor01(rgb01);
  const rgb255: Rgb255 = [colorRgb[0] * 255, colorRgb[1] * 255, colorRgb[2] * 255];
  const [L, a, b] = srgbToLab(rgb255);
  const C = Math.hypot(a, b);
  const lumaVar = opts?.lumaVariance ?? 0.04;

  if (role === 'led') {
    return {
      material: 'LED_WARM_2700K',
      colorRgb: [1.0, 0.91, 0.68],
      emissive: [1.0, 0.78, 0.44],
      emissiveStrength: 2.8,
      grain: 'N',
      edge: 'NONE',
      role: 'hardware',
    };
  }

  if (role === 'lightbox' || (role === 'overhead' && L > 88 && lumaVar < 0.05)) {
    const glow: Rgb01 = [
      clamp(Math.max(colorRgb[0], 0.78), 0.75, 1),
      clamp(Math.max(colorRgb[1], 0.78), 0.75, 1),
      clamp(Math.max(colorRgb[2], 0.74), 0.72, 1),
    ];
    return {
      material: 'ACRYLIC_OPAL_BACKLIT',
      colorRgb: role === 'lightbox' ? glow : colorRgb,
      emissive: glow,
      emissiveStrength: role === 'lightbox' ? 1.6 : 1.0,
      grain: 'N',
      edge: 'NONE',
      role: 'signage',
    };
  }

  if (role === 'floor') {
    return {
      material: opts?.raisedFloor ? 'BOOTH_PLATFORM_DECK' : 'BOOTH_CARPET_FINISH',
      colorRgb,
      grain: 'N',
      edge: 'ALL',
      role: 'floor',
    };
  }

  const isWarmTimber = L >= 28 && L <= 74 && a >= 4 && a <= 28 && b >= 14 && b <= 52;
  if (isWarmTimber) {
    return {
      material: L >= 52 ? 'GLULAM_OAK' : 'MDF_WALNUT_VEN_18MM',
      colorRgb,
      grain: 'L',
      edge: 'ALL',
      role: role === 'column' ? 'frame' : role === 'wall' ? 'wall' : role === 'shelf' ? 'shelf' : 'carcass',
    };
  }

  if (L < 28 && C < 14) {
    return {
      material: 'STEEL_BLK_RAL9005',
      colorRgb,
      grain: 'N',
      edge: 'ALL',
      role: role === 'column' ? 'frame' : role === 'overhead' ? 'fascia' : 'metal',
    };
  }

  if (L > 78 && C < 12) {
    return {
      material: 'SOLID_SURFACE_IVORY',
      colorRgb,
      grain: 'N',
      edge: 'ALL',
      role: role === 'wall' ? 'wall' : role === 'overhead' ? 'fascia' : role === 'pedestal' ? 'plinth' : 'sheet',
    };
  }

  return {
    material: 'MDF_LACQ_MATTE_18MM',
    colorRgb,
    grain: 'N',
    edge: 'ALL',
    role: role === 'wall' ? 'wall' : role === 'overhead' ? 'fascia' : role === 'counter' ? 'carcass' : role === 'pedestal' ? 'plinth' : 'sheet',
  };
}

function rgbToGray(rgb: Uint8Array, pixelCount: number): Float32Array {
  const gray = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    gray[i] = luma255(rgb[3 * i]!, rgb[3 * i + 1]!, rgb[3 * i + 2]!);
  }
  return gray;
}

function maskBboxCorners(mask: Uint8Array, w: number, h: number): [number, number, number, number] {
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[row + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return [0, 0, w, h];
  return [minX, minY, maxX + 1, maxY + 1];
}

/**
 * Background/brightness/scale-invariant HOG-like descriptor (ported from
 * `img2threejs/forge/stage4_review/objectness.py`). Pads bbox by 10% so
 * silhouette contour edges fall inside the sampling grid.
 */
export function computeHogDescriptor(
  gray: Float32Array,
  width: number,
  height: number,
  mask: Uint8Array,
  grid = 96,
  cells = 8,
  bins = 9,
): Float32Array {
  const [x0, y0, x1, y1] = maskBboxCorners(mask, width, height);
  const px = Math.floor((x1 - x0) * 0.1) + 2;
  const py = Math.floor((y1 - y0) * 0.1) + 2;
  const bx0 = Math.max(0, x0 - px);
  const by0 = Math.max(0, y0 - py);
  const bx1 = Math.min(width, x1 + px);
  const by1 = Math.min(height, y1 + py);
  const bw = Math.max(1, bx1 - bx0);
  const bh = Math.max(1, by1 - by0);

  const resampled = new Float32Array(grid * grid);
  for (let j = 0; j < grid; j++) {
    const sy = Math.min(height - 1, by0 + Math.floor((j * bh) / grid));
    const sRow = sy * width;
    const dRow = j * grid;
    for (let i = 0; i < grid; i++) {
      const sx = Math.min(width - 1, bx0 + Math.floor((i * bw) / grid));
      resampled[dRow + i] = mask[sRow + sx] ? gray[sRow + sx]! : 0;
    }
  }

  const hist = new Float32Array(cells * cells * bins);
  const cell = Math.max(1, Math.floor(grid / cells));
  for (let y = 1; y < grid - 1; y++) {
    const row = y * grid;
    const cy = Math.min(cells - 1, Math.floor(y / cell));
    for (let x = 1; x < grid - 1; x++) {
      const gx = resampled[row + x + 1]! - resampled[row + x - 1]!;
      const gy = resampled[(y + 1) * grid + x]! - resampled[(y - 1) * grid + x]!;
      const mag = Math.hypot(gx, gy);
      if (mag < 1e-6) continue;
      let ang = Math.atan2(gy, gx) * RAD2DEG;
      ang = ((ang % 180.0) + 180.0) % 180.0;
      const b = Math.min(bins - 1, Math.floor((ang / 180.0) * bins));
      const cx = Math.min(cells - 1, Math.floor(x / cell));
      hist[(cy * cells + cx) * bins + b] += mag;
    }
  }

  for (let c = 0; c < cells * cells; c++) {
    const base = c * bins;
    let sumSq = 0;
    for (let k = 0; k < bins; k++) sumSq += hist[base + k]! ** 2;
    const norm = Math.sqrt(sumSq) + 1e-6;
    for (let k = 0; k < bins; k++) hist[base + k] /= norm;
  }
  return hist;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const av = a[i]!;
    const bv = b[i]!;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  if (na <= 1e-12 || nb <= 1e-12) return 0;
  return clamp(dot / Math.sqrt(na * nb), 0, 1);
}

function sampleAreaMeanLattice(frame: ImageFrameInput, grid: number) {
  const { width: w, height: h, rgb, mask } = frame;
  const [x0, y0, x1, y1] = maskBboxCorners(mask, w, h);
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);

  const luma = new Float32Array(grid * grid);
  const rArr = new Float32Array(grid * grid);
  const gArr = new Float32Array(grid * grid);
  const bArr = new Float32Array(grid * grid);
  const solid = new Uint8Array(grid * grid);

  for (let gy = 0; gy < grid; gy++) {
    const ys = y0 + Math.floor((gy * bh) / grid);
    const ye = Math.min(h, Math.max(ys + 1, y0 + Math.floor(((gy + 1) * bh) / grid)));
    for (let gx = 0; gx < grid; gx++) {
      const xs = x0 + Math.floor((gx * bw) / grid);
      const xe = Math.min(w, Math.max(xs + 1, x0 + Math.floor(((gx + 1) * bw) / grid)));
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sl = 0;
      let counted = 0;
      let fg = 0;
      for (let y = ys; y < ye; y++) {
        const row = y * w;
        for (let x = xs; x < xe; x++) {
          const i = row + x;
          counted++;
          if (mask[i]) {
            const r = rgb[3 * i]!;
            const g = rgb[3 * i + 1]!;
            const b = rgb[3 * i + 2]!;
            sr += r;
            sg += g;
            sb += b;
            sl += luma255(r, g, b);
            fg++;
          }
        }
      }
      const idx = gy * grid + gx;
      if (fg > 0 && fg > counted / 2) {
        solid[idx] = 1;
        rArr[idx] = sr / fg;
        gArr[idx] = sg / fg;
        bArr[idx] = sb / fg;
        luma[idx] = sl / fg;
      }
    }
  }
  return { luma, rArr, gArr, bArr, solid };
}

function alignedSilhouetteIoU(refSolid: Uint8Array, renSolid: Uint8Array): number {
  let inter = 0;
  let union = 0;
  for (let i = 0; i < refSolid.length; i++) {
    const a = refSolid[i]!;
    const b = renSolid[i]!;
    if (a && b) inter++;
    if (a || b) union++;
  }
  return union > 0 ? inter / union : 0;
}

/**
 * Area-mean foreground-aligned banded interior comparison over 3 architectural
 * bands (`overhead`, `mid`, `lower`). Compares ONLY cells that are foreground
 * in BOTH reference and render so outline agreement cannot mask interior defects.
 */
export function computeBandedInteriorScore(
  refFrame: ImageFrameInput,
  renderFrame: ImageFrameInput,
  grid = 96,
): BandedInteriorResult {
  const ref = sampleAreaMeanLattice(refFrame, grid);
  const ren = sampleAreaMeanLattice(renderFrame, grid);

  const ranges: ReadonlyArray<{ name: 'overhead' | 'mid' | 'lower'; y0: number; y1: number }> = [
    { name: 'overhead', y0: 0, y1: Math.round(grid * 0.33) },
    { name: 'mid', y0: Math.round(grid * 0.33), y1: Math.round(grid * 0.68) },
    { name: 'lower', y0: Math.round(grid * 0.68), y1: grid },
  ];

  const bandDetails = {} as Record<'overhead' | 'mid' | 'lower', BandInteriorDetail>;
  let totalLuma = 0;
  let totalDE = 0;
  let totalCells = 0;

  for (const band of ranges) {
    let refFg = 0;
    let renFg = 0;
    let both = 0;
    let sumLuma = 0;
    let sumDE = 0;
    const rows = Math.max(1, band.y1 - band.y0);
    const bandTotal = rows * grid;

    for (let y = band.y0; y < band.y1; y++) {
      const row = y * grid;
      for (let x = 0; x < grid; x++) {
        const i = row + x;
        const a = ref.solid[i]!;
        const b = ren.solid[i]!;
        if (a) refFg++;
        if (b) renFg++;
        if (a && b) {
          both++;
          sumLuma += Math.abs(ref.luma[i]! - ren.luma[i]!) / 255.0;
          sumDE += deltaERgb(
            [ref.rArr[i]!, ref.gArr[i]!, ref.bArr[i]!],
            [ren.rArr[i]!, ren.gArr[i]!, ren.bArr[i]!],
          );
        }
      }
    }

    const refFill = refFg / bandTotal;
    const renFill = renFg / bandTotal;
    const fillAgree = 1.0 - clamp(Math.abs(refFill - renFill) / 0.65, 0, 1);

    if (both === 0) {
      bandDetails[band.name] = {
        name: band.name,
        lumaDiff: 1,
        deltaE00: 50,
        refFill: Number(refFill.toFixed(3)),
        renderFill: Number(renFill.toFixed(3)),
        cellsCompared: 0,
        score: Number((fillAgree * 0.4).toFixed(3)),
      };
      continue;
    }

    const lumaDiff = sumLuma / both;
    const avgDE = sumDE / both;
    const lumaAgree = 1.0 - clamp(lumaDiff / 0.55, 0, 1);
    const colorAgree = 1.0 - clamp(avgDE / 50.0, 0, 1);
    const score = clamp(0.4 * lumaAgree + 0.3 * colorAgree + 0.3 * fillAgree, 0, 1);

    bandDetails[band.name] = {
      name: band.name,
      lumaDiff: Number(lumaDiff.toFixed(4)),
      deltaE00: Number(avgDE.toFixed(2)),
      refFill: Number(refFill.toFixed(3)),
      renderFill: Number(renFill.toFixed(3)),
      cellsCompared: both,
      score: Number(score.toFixed(3)),
    };

    totalLuma += sumLuma;
    totalDE += sumDE;
    totalCells += both;
  }

  const avgScore =
    (bandDetails.overhead.score + bandDetails.mid.score + bandDetails.lower.score) / 3;
  return {
    score: Number(avgScore.toFixed(3)),
    lumaDiff: totalCells > 0 ? Number((totalLuma / totalCells).toFixed(4)) : 1,
    avgDeltaE00: totalCells > 0 ? Number((totalDE / totalCells).toFixed(2)) : 50,
    cellsCompared: totalCells,
    bands: bandDetails,
  };
}

/**
 * Multi-angle "degenerate view" check (ported from
 * `img2threejs/forge/stage4_review/diagnose_render_multi_angle.py`).
 * A flat card faking a 3D volume collapses in silhouette area when orbited.
 */
export function checkMultiAngleNonDegeneracy(
  refAreaFrac: number,
  orbitAreaFracs: ReadonlyArray<number>,
  minAllowedRatio = 0.35,
): MultiAngleGateResult {
  if (!(refAreaFrac > 1e-6) || orbitAreaFracs.length === 0) {
    return { nonDegenerate: false, minRatio: 0, ratios: [] };
  }
  const ratios = orbitAreaFracs.map((a) => Number((Math.max(0, a) / refAreaFrac).toFixed(3)));
  const minRatio = Math.min(...ratios);
  return {
    nonDegenerate: minRatio >= minAllowedRatio,
    minRatio: Number(minRatio.toFixed(3)),
    ratios,
  };
}

/** Unified Divine Eye evaluation combining silhouette, HOG objectness, banded interior, and orbit non-degeneracy. */
export function evaluateDivineEye(input: {
  reference: ImageFrameInput;
  render: ImageFrameInput;
  refOrbitAreaFrac: number;
  orbitAreaFracs: ReadonlyArray<number>;
  grid?: number;
}): DivineEyeEvaluation {
  const grid = input.grid ?? 96;
  const refLattice = sampleAreaMeanLattice(input.reference, grid);
  const renLattice = sampleAreaMeanLattice(input.render, grid);
  const silhouetteIoU = alignedSilhouetteIoU(refLattice.solid, renLattice.solid);

  const refGray = rgbToGray(input.reference.rgb, input.reference.width * input.reference.height);
  const renGray = rgbToGray(input.render.rgb, input.render.width * input.render.height);
  const hogRef = computeHogDescriptor(refGray, input.reference.width, input.reference.height, input.reference.mask);
  const hogRen = computeHogDescriptor(renGray, input.render.width, input.render.height, input.render.mask);
  const hogObjectness = cosineSimilarity(hogRef, hogRen);

  const interior = computeBandedInteriorScore(input.reference, input.render, grid);
  const orbit = checkMultiAngleNonDegeneracy(input.refOrbitAreaFrac, input.orbitAreaFracs);

  const defects: DivineEyeDefectCode[] = [];
  if (!orbit.nonDegenerate) defects.push('flat_orbit_degenerate');
  const { overhead, mid, lower } = interior.bands;
  if (overhead.refFill - overhead.renderFill > 0.14 || overhead.score < 0.48) {
    defects.push('overhead_gap');
  }
  if (mid.renderFill - mid.refFill > 0.16) defects.push('mid_too_closed');
  else if (mid.refFill - mid.renderFill > 0.18) defects.push('mid_too_sparse');
  if (lower.score < 0.48 || Math.abs(lower.refFill - lower.renderFill) > 0.18) {
    defects.push('lower_mismatch');
  }
  if (interior.avgDeltaE00 > 24) defects.push('palette_drift');

  const rawScore = (0.3 * silhouetteIoU + 0.3 * hogObjectness + 0.4 * interior.score) * 100;
  const overallScore = Number(clamp(orbit.nonDegenerate ? rawScore : Math.min(rawScore, 39), 0, 100).toFixed(1));
  const verdict: 'pass' | 'refine' | 'reject' =
    !orbit.nonDegenerate || overallScore < 42
      ? 'reject'
      : overallScore >= 72
        ? 'pass'
        : 'refine';

  return {
    overallScore,
    silhouetteIoU: Number(silhouetteIoU.toFixed(3)),
    hogObjectness: Number(hogObjectness.toFixed(3)),
    interiorScore: interior.score,
    avgDeltaE00: interior.avgDeltaE00,
    orbitNonDegenerate: orbit.nonDegenerate,
    minOrbitRatio: orbit.minRatio,
    verdict,
    bands: interior.bands,
    defects,
  };
}

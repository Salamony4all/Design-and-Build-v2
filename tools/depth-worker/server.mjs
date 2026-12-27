// tools/depth-worker/server.mjs
// Isolated deterministic Photo-to-3D-Bas-Relief microservice wrapping
// `onnx-community/depth-anything-v2-small` (vits, Apache-2.0 ONLY — never CC-BY-NC Base/Large).
//
// Pipeline (100% deterministic, zero randomness):
//   1. Decode uploaded reference photo (JPEG/PNG/WebP data URL) & crop tightly to `cropUV`
//      (excluding foreground furniture, floor, ceiling, curtains).
//   2. Run Depth Anything V2 Small ONNX (`dtype: 'fp32'` or `'q8'`, cached on disk) to obtain
//      dense relative depth map (higher = closer to camera).
//   3. Apply Least-Squares 2D Plane Detrending `z' = z - (a*x + b*y + c)` to eliminate camera
//      perspective tilt so angled wall photos sit dead-flat against the destination wall.
//   4. Blend plane-detrended sculptural depth (65%) + multi-scale local bas-relief detail (35%),
//      percentile-normalize [p2..p98], polish with gentle separable Gaussian smoothing, and
//      encode as lossless 16-bit little-endian heightfield (`u16-le`, 65,536 depth levels) +
//      ready-to-mill grayscale CNC Heightmap PNG (`cncHeightmapPngBase64`).

import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { env, pipeline, RawImage } from '@huggingface/transformers';
import { tracePhoto } from './trace-photo.mjs';

const PORT = Number(process.env.PORT || process.env.DEPTH_WORKER_PORT || (process.env.VERCEL ? 80 : 8790));
const HOST = process.env.HOST || process.env.DEPTH_WORKER_HOST || '0.0.0.0';
const AUTH_TOKEN = process.env.DEPTH_WORKER_TOKEN?.trim() || '';
const MODEL_ID = 'onnx-community/depth-anything-v2-small';
const MODEL_DTYPE = process.env.DEPTH_MODEL_DTYPE?.trim() || 'q8';
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const CACHE_LIMIT = 48;

const WORKER_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
env.cacheDir = process.env.DEPTH_CACHE_DIR?.trim() || path.join(WORKER_DIR, '.cache');
env.allowLocalModels = true;
if (process.env.DEPTH_OFFLINE_ONLY === '1') {
  env.allowRemoteModels = false;
}

let cachedEstimatorPromise = null;
const resultCache = new Map();

async function getDepthEstimator() {
  if (!cachedEstimatorPromise) {
    cachedEstimatorPromise = pipeline('depth-estimation', MODEL_ID, {
      dtype: MODEL_DTYPE,
    });
  }
  try {
    return await cachedEstimatorPromise;
  } catch (err) {
    cachedEstimatorPromise = null;
    throw err;
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function normalizeCropUV(crop) {
  if (!Array.isArray(crop) || crop.length !== 4) return [0, 0, 1, 1];
  const u0 = clamp(Number(crop[0]) || 0, 0, 0.72);
  const v0 = clamp(Number(crop[1]) || 0, 0, 0.72);
  const u1 = clamp(Number(crop[2]) || 1, u0 + 0.22, 1);
  const v1 = clamp(Number(crop[3]) || 1, v0 + 0.22, 1);
  return [u0, v0, u1, v1];
}

function decodeDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const mimeType = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  return buf.byteLength > 32 ? { mimeType, buf } : null;
}

/** Separable 1D box blur (3 passes approximate a true Gaussian in O(W*H) deterministic time). */
function boxBlur2D(src, w, h, radius) {
  if (radius < 1) return Float32Array.from(src);
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      sum += src[row + clamp(dx, 0, w - 1)];
    }
    const span = radius * 2 + 1;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / span;
      const outIdx = clamp(x - radius, 0, w - 1);
      const inIdx = clamp(x + radius + 1, 0, w - 1);
      sum += src[row + inIdx] - src[row + outIdx];
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      sum += tmp[clamp(dy, 0, h - 1) * w + x];
    }
    const span = radius * 2 + 1;
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum / span;
      const outIdx = clamp(y - radius, 0, h - 1);
      const inIdx = clamp(y + radius + 1, 0, h - 1);
      sum += tmp[inIdx * w + x] - tmp[outIdx * w + x];
    }
  }
  return dst;
}

function gaussianSmooth2D(src, w, h, radius) {
  let cur = src;
  for (let pass = 0; pass < 3; pass++) {
    cur = boxBlur2D(cur, w, h, radius);
  }
  return cur;
}

/**
 * Least-squares 2D planar detrending: fits z = a*xn + b*yn + c over [-0.5..0.5]^2
 * and subtracts the fitted plane so angled wall photographs sit dead-flat.
 */
function detrendPlane2D(src, w, h) {
  const n = w * h;
  let sX = 0, sY = 0, sZ = 0;
  let sXX = 0, sYY = 0, sXY = 0;
  let sXZ = 0, sYZ = 0;

  for (let y = 0; y < h; y++) {
    const yn = h > 1 ? y / (h - 1) - 0.5 : 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xn = w > 1 ? x / (w - 1) - 0.5 : 0;
      const z = src[row + x];
      sX += xn;
      sY += yn;
      sZ += z;
      sXX += xn * xn;
      sYY += yn * yn;
      sXY += xn * yn;
      sXZ += xn * z;
      sYZ += yn * z;
    }
  }

  // Solve symmetric 3x3 normal equations via Gaussian elimination
  const M = [
    [sXX, sXY, sX, sXZ],
    [sXY, sYY, sY, sYZ],
    [sX, sY, n, sZ],
  ];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-10) continue;
    for (let r = col + 1; r < 3; r++) {
      const f = M[r][col] / diag;
      for (let c = col; c < 4; c++) M[r][c] -= f * M[col][c];
    }
  }
  const sol = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let acc = M[r][3];
    for (let c = r + 1; c < 3; c++) acc -= M[r][c] * sol[c];
    sol[r] = Math.abs(M[r][r]) > 1e-10 ? acc / M[r][r] : 0;
  }
  const [a, b, c] = sol;

  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const yn = h > 1 ? y / (h - 1) - 0.5 : 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xn = w > 1 ? x / (w - 1) - 0.5 : 0;
      out[row + x] = src[row + x] - (a * xn + b * yn + c);
    }
  }
  return out;
}

/**
 * Bilinearly resamples a single-channel Float32 grid from (srcW, srcH) to (dstW, dstH).
 */
function resampleFloat2D(src, srcW, srcH, dstW, dstH) {
  const out = new Float32Array(dstW * dstH);
  for (let y = 0; y < dstH; y++) {
    const fy = dstH > 1 ? (y / (dstH - 1)) * (srcH - 1) : 0;
    const y0 = Math.floor(fy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < dstW; x++) {
      const fx = dstW > 1 ? (x / (dstW - 1)) * (srcW - 1) : 0;
      const x0 = Math.floor(fx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const tx = fx - x0;
      const v00 = src[y0 * srcW + x0];
      const v10 = src[y0 * srcW + x1];
      const v01 = src[y1 * srcW + x0];
      const v11 = src[y1 * srcW + x1];
      const top = v00 + (v10 - v00) * tx;
      const bot = v01 + (v11 - v01) * tx;
      out[y * dstW + x] = top + (bot - top) * ty;
    }
  }
  return out;
}

/**
 * Pure-Node zero-dependency 8-bit grayscale PNG encoder for CNC heightmap export & visual preview.
 */
function encodeGrayscalePng(u8Pixels, width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type, data) => {
    const tBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([tBuf, data])), 0);
    return Buffer.concat([lenBuf, tBuf, data, crcBuf]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 0; // color type 0 (grayscale)
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawRows = Buffer.alloc(height * (width + 1));
  for (let y = 0; y < height; y++) {
    const dstOff = y * (width + 1);
    rawRows[dstOff] = 0; // filter None
    for (let x = 0; x < width; x++) {
      rawRows[dstOff + 1 + x] = u8Pixels[y * width + x];
    }
  }
  const compressed = zlib.deflateSync(rawRows, { level: 6 });

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Extracts a deterministic, plane-detrended 16-bit sculpted bas-relief heightmap
 * directly from an uploaded reference photo using Depth Anything V2 Small (Apache-2.0).
 */
export async function extractBasReliefHeightmap(payload = {}) {
  const started = Date.now();
  const decoded = decodeDataUrl(payload.imageDataUrl);
  if (!decoded) {
    return { ok: false, error: 'Missing valid `imageDataUrl` (JPEG, PNG, or WebP base64 data URL).' };
  }

  const cropUV = normalizeCropUV(payload.cropUV);
  const photoCad = payload.photoCad === true;
  const gridMax = photoCad ? 320 : clamp(Math.round(Number(payload.gridSize) || 144), 64, 224);
  const detrend = payload.detrendPlane !== false;
  const rawDepth = payload.rawDepth === true;
  const localWeight = clamp(Number(payload.localContrast ?? 0.42), 0, 0.85);
  const invert = payload.invert === true;

  const cacheKey = crypto
    .createHash('sha256')
    .update(decoded.buf)
    .update(`|${cropUV.map((n) => n.toFixed(3)).join(',')}|${gridMax}|${detrend ? 1 : 0}|${rawDepth ? 1 : 0}|${localWeight.toFixed(2)}|${invert ? 1 : 0}|${MODEL_DTYPE}`)
    .digest('hex');

  const cached = resultCache.get(cacheKey);
  if (cached) {
    return { ...cached, cached: true, elapsedMs: Date.now() - started };
  }

  // Decode image via Transformers.js RawImage (uses pure sharp/Blob decoder in Node)
  const blob = new Blob([decoded.buf], { type: decoded.mimeType });
  let img = await RawImage.fromBlob(blob);
  const origW = img.width;
  const origH = img.height;

  // Apply tight crop around the unobstructed architectural relief area (excludes furniture/tables/sofas!)
  const [cu0, cv0, cu1, cv1] = cropUV;
  if (cu0 > 0.005 || cv0 > 0.005 || cu1 < 0.995 || cv1 < 0.995) {
    const x0 = Math.max(0, Math.min(origW - 16, Math.round(cu0 * origW)));
    const y0 = Math.max(0, Math.min(origH - 16, Math.round(cv0 * origH)));
    const x1 = Math.max(x0 + 16, Math.min(origW, Math.round(cu1 * origW)));
    const y1 = Math.max(y0 + 16, Math.min(origH, Math.round(cv1 * origH)));
    img = await img.crop([x0, y0, x1, y1]);
  }

  const croppedW = img.width;
  const croppedH = img.height;
  const sourceAspect = Number((croppedW / Math.max(1, croppedH)).toFixed(4));

  // Trace before estimation. Do not feed a flattened vector rendering to
  // Depth Anything, which needs the original shading and texture cues.
  let photo;
  if (photoCad) {
    const scale = Math.min(1, 768 / Math.max(croppedW, croppedH));
    const rgb = (await img.resize(Math.max(1, Math.round(croppedW * scale)), Math.max(1, Math.round(croppedH * scale)))).rgb();
    photo = { width: rgb.width, height: rgb.height, rgbBase64: Buffer.from(rgb.data).toString('base64'), traces: tracePhoto(rgb) };
  }

  // Run Depth Anything V2 Small ONNX inference
  const estimator = await getDepthEstimator();
  const output = await estimator(img);

  // Extract raw float tensor (`predicted_depth`) for full precision (avoids 8-bit quantization banding!)
  let rawFloat;
  let predW;
  let predH;
  if (output?.predicted_depth?.data && Array.isArray(output.predicted_depth.dims)) {
    const dims = output.predicted_depth.dims;
    predH = dims[dims.length - 2];
    predW = dims[dims.length - 1];
    rawFloat = Float32Array.from(output.predicted_depth.data);
  } else if (output?.depth?.data) {
    predW = output.depth.width;
    predH = output.depth.height;
    const ch = output.depth.channels || 1;
    rawFloat = new Float32Array(predW * predH);
    for (let i = 0; i < predW * predH; i++) {
      rawFloat[i] = output.depth.data[i * ch];
    }
  } else {
    return { ok: false, error: 'Depth Anything V2 produced unexpected output structure.' };
  }

  // Target aspect-preserving output grid (max dimension `gridMax`, e.g. 144x144 or 160x120)
  const outW = sourceAspect >= 1 ? gridMax : Math.max(64, Math.round(gridMax * sourceAspect));
  const outH = sourceAspect >= 1 ? Math.max(64, Math.round(gridMax / sourceAspect)) : gridMax;

  let field = resampleFloat2D(rawFloat, predW, predH, outW, outH);

  // A raised architectural feature may be the nearest object. Keep it in
  // the photo CAD grid and measure color edges separately from depth.
  if (photoCad) {
    if (detrend && !rawDepth) field = detrendPlane2D(field, outW, outH);
  } else {
    field = buildCarvedField(field, img, outW, outH, detrend, localWeight);
  }

  // Step 3: Gentle 1-px Gaussian polish to suppress camera sensor / JPEG grain on CNC plaster surfaces
  field = boxBlur2D(field, outW, outH, 1);

  // Step 4: Robust percentile normalization ([p2..p98] linear for rawDepth; [p3..p97] S-curve for relief)
  const sorted = Float32Array.from(field).sort();
  const loFrac = rawDepth ? 0.02 : 0.03;
  const hiFrac = rawDepth ? 0.98 : 0.97;
  const loVal = sorted[Math.floor(sorted.length * loFrac)] ?? 0;
  const hiVal = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * hiFrac))] ?? 1;
  const span = Math.max(1e-6, hiVal - loVal);

  const u16Buf = Buffer.alloc(outW * outH * 2);
  const u8Preview = new Uint8Array(outW * outH);
  let minNorm = 1;
  let maxNorm = 0;
  let meanNorm = 0;

  for (let i = 0; i < field.length; i++) {
    let t = clamp((field[i] - loVal) / span, 0, 1);
    if (invert) t = 1 - t;
    if (!rawDepth) {
      // Slight sculptural S-curve contrast for crisp plaster ledges & clean shadow troughs
      t = t * t * (3 - 2 * t) * 0.35 + t * 0.65;
    }
    if (t < minNorm) minNorm = t;
    if (t > maxNorm) maxNorm = t;
    meanNorm += t;
    u16Buf.writeUInt16LE(Math.round(t * 65535), i * 2);
    u8Preview[i] = Math.round(t * 255);
  }
  meanNorm /= Math.max(1, field.length);

  const cncPngBuf = encodeGrayscalePng(u8Preview, outW, outH);

  const result = {
    ok: true,
    ...(photo ? { photo } : {}),
    engine: 'depth-anything-v2-small',
    modelId: MODEL_ID,
    license: 'Apache-2.0',
    dtype: MODEL_DTYPE,
    width: outW,
    height: outH,
    encoding: 'u16-le',
    sourceAspect,
    cropUV,
    dataBase64: u16Buf.toString('base64'),
    cncHeightmapPngBase64: cncPngBuf.toString('base64'),
    stats: {
      origSize: [origW, origH],
      croppedSize: [croppedW, croppedH],
      minNorm: Number(minNorm.toFixed(4)),
      maxNorm: Number(maxNorm.toFixed(4)),
      meanNorm: Number(meanNorm.toFixed(4)),
    },
    cached: false,
    elapsedMs: Date.now() - started,
  };

  // Do not retain the uploaded wall pixels in the relief cache.
  if (photoCad) return result;
  if (resultCache.size >= CACHE_LIMIT) {
    const oldest = resultCache.keys().next().value;
    if (oldest) resultCache.delete(oldest);
  }
  resultCache.set(cacheKey, result);
  return result;
}

function buildCarvedField(field, img, outW, outH, detrend, localWeight) {
  const croppedW = img.width;
  const croppedH = img.height;
  // Extract grayscale luminance from the cropped photo for subtle gypsum-crease detail fusion
  const lumaSrc = new Float32Array(croppedW * croppedH);
  const imgCh = img.channels || 3;
  for (let i = 0; i < croppedW * croppedH; i++) {
    const r = img.data[i * imgCh] ?? 128;
    const g = img.data[i * imgCh + Math.min(1, imgCh - 1)] ?? r;
    const b = img.data[i * imgCh + Math.min(2, imgCh - 1)] ?? r;
    lumaSrc[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  const lumaGrid = resampleFloat2D(lumaSrc, croppedW, croppedH, outW, outH);

  // Step 1: Robust MAD Foreground-Spike Suppression (removes stray vase flowers / lamps / soffits
  // sitting closer to the camera than the carved wall so they NEVER crush wall relief dynamic range!)
  const preDetrended = detrend ? detrendPlane2D(field, outW, outH) : Float32Array.from(field);
  const preSorted = Float32Array.from(preDetrended).sort();
  const med = preSorted[Math.floor(preSorted.length * 0.5)] ?? 0;
  const absDev = new Float32Array(preDetrended.length);
  for (let i = 0; i < preDetrended.length; i++) absDev[i] = Math.abs(preDetrended[i] - med);
  absDev.sort();
  const mad = Math.max(1e-5, absDev[Math.floor(absDev.length * 0.5)] ?? 1e-4);
  const robustSigma = mad * 1.4826;
  const hiCut = med + robustSigma * 2.35;
  const loCut = med - robustSigma * 2.6;

  // Replace extreme foreground spikes (> hiCut) smoothly with local surrounding wall baseline
  const spikeMask = new Float32Array(preDetrended.length);
  const clampedField = new Float32Array(preDetrended.length);
  for (let i = 0; i < preDetrended.length; i++) {
    if (preDetrended[i] > hiCut) {
      spikeMask[i] = 1;
      clampedField[i] = med;
    } else {
      clampedField[i] = Math.max(loCut, preDetrended[i]);
    }
  }
  // Feather spike mask slightly so removed foreground objects blend seamlessly into carved plaster
  const softSpikeMask = gaussianSmooth2D(spikeMask, outW, outH, 2);
  const wallBaseline = gaussianSmooth2D(clampedField, outW, outH, Math.max(4, Math.round(Math.min(outW, outH) * 0.08)));
  for (let i = 0; i < preDetrended.length; i++) {
    const wMask = clamp(softSpikeMask[i] * 1.45, 0, 1);
    if (wMask > 0.005) {
      clampedField[i] = clampedField[i] * (1 - wMask) + wallBaseline[i] * wMask;
    }
  }
  // Re-detrend cleanly after foreground spike removal so the wall plane is dead-level!
  field = detrend ? detrendPlane2D(clampedField, outW, outH) : clampedField;

  // Step 2: Multi-scale bas-relief compression + subtle wall-inlier luminance crease enhancement
  const stdOf = (arr) => {
    let m = 0;
    for (let i = 0; i < arr.length; i++) m += arr[i];
    m /= Math.max(1, arr.length);
    let v = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - m;
      v += d * d;
    }
    return { mean: m, sd: Math.sqrt(v / Math.max(1, arr.length)) || 1 };
  };

  if (localWeight > 0.01) {
    const macroRadius = Math.max(5, Math.round(Math.min(outW, outH) * 0.13));
    const macroBase = gaussianSmooth2D(field, outW, outH, macroRadius);
    const localDetail = new Float32Array(outW * outH);
    for (let i = 0; i < field.length; i++) localDetail[i] = field[i] - macroBase[i];

    // Wall-inlier high-pass shading (enhances crisp carved gypsum bevel lips without copying furniture!)
    const lumaDetrended = detrendPlane2D(lumaGrid, outW, outH);
    const lumaMacro = gaussianSmooth2D(lumaDetrended, outW, outH, Math.max(4, Math.round(Math.min(outW, outH) * 0.10)));
    const lumaDetail = new Float32Array(outW * outH);
    for (let i = 0; i < lumaDetail.length; i++) {
      lumaDetail[i] = spikeMask[i] ? 0 : lumaDetrended[i] - lumaMacro[i];
    }

    const sMacro = stdOf(field);
    const sLocal = stdOf(localDetail);
    const sLuma = stdOf(lumaDetail);
    const lumaWeight = 0.22;
    const depthLocalW = localWeight * (1 - lumaWeight);
    const depthMacroW = (1 - localWeight) * (1 - lumaWeight);
    const blended = new Float32Array(outW * outH);
    for (let i = 0; i < field.length; i++) {
      blended[i] =
        depthMacroW * ((field[i] - sMacro.mean) / sMacro.sd) +
        depthLocalW * ((localDetail[i] - sLocal.mean) / sLocal.sd) +
        lumaWeight * ((lumaDetail[i] - sLuma.mean) / sLuma.sd);
    }
    field = blended;
  }

  return field;
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function checkAuth(req) {
  if (!AUTH_TOKEN) return true;
  const auth = req.headers.authorization || '';
  return auth === `Bearer ${AUTH_TOKEN}`;
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) throw new Error('Request payload too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

export function createDepthWorkerServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        status: 'ok',
        engine: 'depth-anything-v2-small',
        modelId: MODEL_ID,
        license: 'Apache-2.0',
        dtype: MODEL_DTYPE,
        modelWarm: Boolean(cachedEstimatorPromise),
      });
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/v1/extract-relief' || url.pathname === '/extract-relief')) {
      if (!checkAuth(req)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = await extractBasReliefHeightmap(body);
        sendJson(res, result.ok ? 200 : 422, result);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });
}

const isDirectRun =
  process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectRun) {
  const server = createDepthWorkerServer();
  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  server.listen(PORT, HOST, () => {
    console.log(`[depth-worker] listening on http://${HOST}:${PORT} (${MODEL_ID} · ${MODEL_DTYPE} · Apache-2.0)`);
  });
}

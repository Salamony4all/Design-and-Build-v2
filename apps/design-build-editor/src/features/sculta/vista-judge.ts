'use client';

// Strictly client-only VISTA-Sculta visual judge & closed-loop parameter refiner.
// Uses Three.js on an offscreen browser canvas (with deterministic Three.js
// camera-matrix software rasterizer fallback for headless/non-WebGL environments).
// NEVER import this module from any Next.js `/api/*` route or server file.

import * as THREE from 'three';
import {
  parseGlbMeshesMm,
  type FabricationAssemblyManifest,
  type ScultaLintFinding,
} from 'design-build-export-services';
import { base64ToUint8 } from './glb-box-builder';
import type { PhotoSamples } from './photo-wall-fit';
import { structureCad, type StructureDesign } from './structure-cad';

export interface PhotoVisualTarget {
  width: number;
  height: number;
  /** Binary foreground mask (`0 | 1`) in row-major `[y * width + x]` order. */
  mask: Uint8Array;
  /** Binary Sobel edge map (`0 | 1`). */
  edges: Uint8Array;
  /** 1-px dilated edge map for spatially tolerant edge IoU. */
  dilatedEdges: Uint8Array;
  /** Foreground tight crop box in pixel coordinates `[minX, minY, maxX, maxY]`. */
  fgBox: [number, number, number, number];
  usedDepth: boolean;
}

export interface VistaVisualScore {
  /** Silhouette Intersection-over-Union in `[0, 1]`. */
  silhouetteIoU: number;
  /** Edge Intersection-over-Union in `[0, 1]`. */
  edgeIoU: number;
  /** Combined score in `[0, 100]` (`60% silhouetteIoU + 40% edgeIoU`). */
  visualScore: number;
  /** Best matched camera yaw in degrees (`0`, `-18`, or `+18`). */
  matchedYawDeg: number;
  /** Renderer backend used (`'webgl'` in browser or `'software'` fallback). */
  backend: 'webgl' | 'software';
}

export interface VistaCompiledCandidate {
  glbBase64: string;
  manifest: FabricationAssemblyManifest;
  lintFindings?: ScultaLintFinding[];
  booleanApproximate?: boolean;
}

export interface VistaRefineProgress {
  iteration: number;
  maxIterations: number;
  tested: number;
  accepted: number;
  bestScore: VistaVisualScore;
  status: string;
}

export interface VistaRefineResult {
  bestDesign: StructureDesign;
  bestCompiled: VistaCompiledCandidate;
  bestScore: VistaVisualScore;
  baselineScore: VistaVisualScore;
  iterationsRun: number;
  candidatesTested: number;
  acceptedUpdates: number;
  rejectedByHardGate: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function dilateBinary(src: Uint8Array, w: number, h: number, radius = 1): Uint8Array {
  const dst = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let on = 0;
      for (let yy = y0; yy <= y1 && !on; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          if (src[row + xx]) {
            on = 1;
            break;
          }
        }
      }
      dst[y * w + x] = on;
    }
  }
  return dst;
}

function binaryMaskEdges(mask: Uint8Array, w: number, h: number): Uint8Array {
  const edges = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (!mask[idx]) continue;
      if (!mask[idx - 1] || !mask[idx + 1] || !mask[idx - w] || !mask[idx + w]) {
        edges[idx] = 1;
      }
    }
  }
  return edges;
}

function sobelEdges(gray: Float32Array, w: number, h: number, mask?: Uint8Array): Uint8Array {
  const mag = new Float32Array(w * h);
  let maxMag = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -gray[i - w - 1]! +
        gray[i - w + 1]! -
        2 * gray[i - 1]! +
        2 * gray[i + 1]! -
        gray[i + w - 1]! +
        gray[i + w + 1]!;
      const gy =
        -gray[i - w - 1]! -
        2 * gray[i - w]! -
        gray[i - w + 1]! +
        gray[i + w - 1]! +
        2 * gray[i + w]! +
        gray[i + w + 1]!;
      const m = Math.hypot(gx, gy);
      mag[i] = m;
      if (m > maxMag) maxMag = m;
    }
  }
  const thresh = Math.max(42, maxMag * 0.22);
  const out = new Uint8Array(w * h);
  const dilatedMask = mask ? dilateBinary(mask, w, h, 2) : null;
  for (let i = 0; i < out.length; i++) {
    if (mag[i]! >= thresh && (!dilatedMask || dilatedMask[i])) out[i] = 1;
  }
  return out;
}

/**
 * Extracts a deterministic downsampled foreground mask & edge map from the
 * uploaded reference photo samples (using real depth foreground cues when present).
 */
export function extractPhotoVisualTarget(samples: PhotoSamples, maxEdge = 160): PhotoVisualTarget {
  const ratio = Math.min(1, maxEdge / Math.max(samples.width, samples.height));
  const w = Math.max(32, Math.round(samples.width * ratio));
  const h = Math.max(24, Math.round(samples.height * ratio));
  const gray = new Float32Array(w * h);
  const rgb = new Uint8Array(3 * w * h);
  const depth = new Float32Array(w * h);

  let dMin = Infinity;
  let dMax = -Infinity;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(samples.height - 1, Math.floor(((y + 0.5) * samples.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(samples.width - 1, Math.floor(((x + 0.5) * samples.width) / w));
      const si = sy * samples.width + sx;
      const di = y * w + x;
      const r = samples.rgb[3 * si]!;
      const g = samples.rgb[3 * si + 1]!;
      const b = samples.rgb[3 * si + 2]!;
      rgb[3 * di] = r;
      rgb[3 * di + 1] = g;
      rgb[3 * di + 2] = b;
      gray[di] = 0.299 * r + 0.587 * g + 0.114 * b;
      const dv = samples.depth[si] ?? 0;
      depth[di] = dv;
      if (Number.isFinite(dv)) {
        if (dv < dMin) dMin = dv;
        if (dv > dMax) dMax = dv;
      }
    }
  }
  const hasDepth = dMax - dMin > 1e-4;
  const dRange = hasDepth ? dMax - dMin : 1;

  // Estimate sky / ceiling / backdrop reference from top border strip
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgD = 0;
  let bgCnt = 0;
  const topRows = Math.max(2, Math.round(h * 0.06));
  for (let y = 0; y < topRows; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      bgR += rgb[3 * i]!;
      bgG += rgb[3 * i + 1]!;
      bgB += rgb[3 * i + 2]!;
      bgD += depth[i]!;
      bgCnt++;
    }
  }
  bgR /= Math.max(1, bgCnt);
  bgG /= Math.max(1, bgCnt);
  bgB /= Math.max(1, bgCnt);
  bgD /= Math.max(1, bgCnt);
  const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  const rawMask = new Uint8Array(w * h);
  let fgCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const colorDist = Math.hypot(rgb[3 * i]! - bgR, rgb[3 * i + 1]! - bgG, rgb[3 * i + 2]! - bgB);
      const lumaDiff = Math.abs(gray[i]! - bgLuma);
      const depthLift = hasDepth ? (depth[i]! - bgD) / dRange : 0;
      const isFg = hasDepth
        ? depthLift > 0.15 || (colorDist > 42 && depthLift > -0.05)
        : colorDist > 36 || lumaDiff > 28;
      if (isFg) {
        rawMask[i] = 1;
        fgCount++;
      }
    }
  }

  // Fallback if background is uniform or very low contrast: use central luminance split
  if (fgCount < w * h * 0.04) {
    for (let y = Math.round(h * 0.12); y < Math.round(h * 0.92); y++) {
      for (let x = Math.round(w * 0.08); x < Math.round(w * 0.92); x++) {
        rawMask[y * w + x] = 1;
      }
    }
  }

  // 1-pass 3x3 majority filter removes isolated specks without distorting boundaries
  const mask = new Uint8Array(w * h);
  let minX = w;
  let minY = h;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = clamp(y + dy, 0, h - 1);
        for (let dx = -1; dx <= 1; dx++) {
          sum += rawMask[yy * w + clamp(x + dx, 0, w - 1)]!;
        }
      }
      if (sum >= 5) {
        mask[y * w + x] = 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX <= minX || maxY <= minY) {
    minX = Math.round(w * 0.1);
    maxX = Math.round(w * 0.9);
    minY = Math.round(h * 0.1);
    maxY = Math.round(h * 0.9);
  }

  const maskOutline = binaryMaskEdges(mask, w, h);
  const photoSobel = sobelEdges(gray, w, h, mask);
  const edges = new Uint8Array(w * h);
  for (let i = 0; i < edges.length; i++) {
    edges[i] = maskOutline[i] || photoSobel[i] ? 1 : 0;
  }
  const dilatedEdges = dilateBinary(edges, w, h, 1);

  return {
    width: w,
    height: h,
    mask,
    edges,
    dilatedEdges,
    fgBox: [minX, minY, maxX, maxY],
    usedDepth: hasDepth,
  };
}

/**
 * Pure deterministic IoU scoring between a rendered silhouette mask and a target.
 */
export function computeMaskEdgeScore(
  renderMask: Uint8Array,
  target: PhotoVisualTarget,
  matchedYawDeg = 0,
  backend: 'webgl' | 'software' = 'software',
): VistaVisualScore {
  const { width: w, height: h } = target;
  const renderEdges = binaryMaskEdges(renderMask, w, h);
  const dilatedRenderEdges = dilateBinary(renderEdges, w, h, 1);

  let maskInter = 0;
  let maskUnion = 0;
  let edgeInter = 0;
  let edgeUnion = 0;
  for (let i = 0; i < w * h; i++) {
    const rm = renderMask[i]!;
    const tm = target.mask[i]!;
    if (rm && tm) maskInter++;
    if (rm || tm) maskUnion++;

    const re = renderEdges[i]!;
    const te = target.edges[i]!;
    const rd = dilatedRenderEdges[i]!;
    const td = target.dilatedEdges[i]!;
    // Symmetric tolerant edge match: an edge pixel counts as matched if within 1 px of the other's edge
    if ((re && td) || (te && rd)) edgeInter++;
    if (re || te) edgeUnion++;
  }

  const silhouetteIoU = maskUnion > 0 ? maskInter / maskUnion : 0;
  const edgeIoU = edgeUnion > 0 ? Math.min(1, edgeInter / edgeUnion) : 0;
  const visualScore = Math.round((0.6 * silhouetteIoU + 0.4 * edgeIoU) * 1000) / 10;

  return {
    silhouetteIoU: Math.round(silhouetteIoU * 1000) / 1000,
    edgeIoU: Math.round(edgeIoU * 1000) / 1000,
    visualScore,
    matchedYawDeg,
    backend,
  };
}

// Reused browser offscreen WebGL renderer (prevents WebGL context exhaustion)
let cachedRenderer: THREE.WebGLRenderer | null | undefined;
let cachedCanvas: HTMLCanvasElement | null = null;

function getBrowserWebGLRenderer(w: number, h: number): THREE.WebGLRenderer | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (cachedRenderer === null) return null;
  try {
    if (!cachedRenderer) {
      cachedCanvas = document.createElement('canvas');
      cachedCanvas.width = w;
      cachedCanvas.height = h;
      cachedRenderer = new THREE.WebGLRenderer({
        canvas: cachedCanvas,
        alpha: false,
        antialias: false,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
      });
      cachedRenderer.setPixelRatio(1);
    }
    if (cachedCanvas && (cachedCanvas.width !== w || cachedCanvas.height !== h)) {
      cachedRenderer.setSize(w, h, false);
    }
    return cachedRenderer;
  } catch {
    cachedRenderer = null;
    return null;
  }
}

function buildFramedCamera(
  box: THREE.Box3,
  width: number,
  height: number,
  yawDeg: number,
  pitchDeg = 4,
): THREE.PerspectiveCamera {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  const fovDeg = 36;
  const aspect = width / Math.max(1, height);
  const camera = new THREE.PerspectiveCamera(fovDeg, aspect, 10, 200_000);
  const vFov = THREE.MathUtils.degToRad(fovDeg);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const fitH = (size.y * 0.56) / Math.tan(vFov / 2);
  const fitW = (Math.max(size.x, size.z * 0.65) * 0.56) / Math.tan(hFov / 2);
  const dist = Math.max(fitH, fitW, size.length() * 0.65) + Math.max(size.x, size.z) * 0.35;

  const yaw = THREE.MathUtils.degToRad(yawDeg);
  const pitch = THREE.MathUtils.degToRad(pitchDeg);
  camera.position.set(
    center.x + dist * Math.sin(yaw) * Math.cos(pitch),
    center.y + dist * Math.sin(pitch),
    center.z + dist * Math.cos(yaw) * Math.cos(pitch),
  );
  camera.lookAt(center);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

/**
 * Aligns a raw rendered binary silhouette into the target's foreground crop box
 * (preserving aspect ratio) so arbitrary photo margins never skew IoU.
 */
function alignMaskToTargetBox(
  src: Uint8Array,
  w: number,
  h: number,
  fgBox: [number, number, number, number],
): Uint8Array {
  let sMinX = w;
  let sMinY = h;
  let sMaxX = -1;
  let sMaxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (src[row + x]) {
        if (x < sMinX) sMinX = x;
        if (x > sMaxX) sMaxX = x;
        if (y < sMinY) sMinY = y;
        if (y > sMaxY) sMaxY = y;
      }
    }
  }
  if (sMaxX < sMinX || sMaxY < sMinY) return src;

  const [tMinX, tMinY, tMaxX, tMaxY] = fgBox;
  const sw = Math.max(1, sMaxX - sMinX + 1);
  const sh = Math.max(1, sMaxY - sMinY + 1);
  const tw = Math.max(1, tMaxX - tMinX + 1);
  const th = Math.max(1, tMaxY - tMinY + 1);
  const scale = Math.min(tw / sw, th / sh);
  const dstW = sw * scale;
  const dstH = sh * scale;
  const offX = tMinX + (tw - dstW) / 2;
  const offY = tMinY + (th - dstH) / 2;

  const out = new Uint8Array(w * h);
  for (let y = Math.max(0, Math.floor(offY)); y <= Math.min(h - 1, Math.ceil(offY + dstH)); y++) {
    const sy = Math.round(sMinY + (y - offY) / scale);
    if (sy < sMinY || sy > sMaxY) continue;
    const sRow = sy * w;
    const dRow = y * w;
    for (let x = Math.max(0, Math.floor(offX)); x <= Math.min(w - 1, Math.ceil(offX + dstW)); x++) {
      const sx = Math.round(sMinX + (x - offX) / scale);
      if (sx < sMinX || sx > sMaxX) continue;
      if (src[sRow + sx]) out[dRow + x] = 1;
    }
  }
  return out;
}

function rasterizeMeshesSoftware(
  meshes: ReturnType<typeof parseGlbMeshesMm>,
  camera: THREE.PerspectiveCamera,
  w: number,
  h: number,
): Uint8Array {
  const mask = new Uint8Array(w * h);
  const projScreen = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();

  for (const mesh of meshes) {
    const verts = mesh.verts;
    for (const [aIdx, bIdx, cIdx] of mesh.tris) {
      const p0 = verts[aIdx];
      const p1 = verts[bIdx];
      const p2 = verts[cIdx];
      if (!p0 || !p1 || !p2) continue;
      // PartTriangleMeshMm is Z-up (X right, Y depth -D..0, Z height 0..H) -> Three.js Y-up (x, z, -y)
      v0.set(p0.x, p0.z, -p0.y).applyMatrix4(projScreen);
      v1.set(p1.x, p1.z, -p1.y).applyMatrix4(projScreen);
      v2.set(p2.x, p2.z, -p2.y).applyMatrix4(projScreen);
      if (v0.z < -1 || v0.z > 1 || v1.z < -1 || v1.z > 1 || v2.z < -1 || v2.z > 1) continue;

      const x0 = (v0.x * 0.5 + 0.5) * (w - 1);
      const y0 = (0.5 - v0.y * 0.5) * (h - 1);
      const x1 = (v1.x * 0.5 + 0.5) * (w - 1);
      const y1 = (0.5 - v1.y * 0.5) * (h - 1);
      const x2 = (v2.x * 0.5 + 0.5) * (w - 1);
      const y2 = (0.5 - v2.y * 0.5) * (h - 1);

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(w - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(h - 1, Math.ceil(Math.max(y0, y1, y2)));
      const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
      if (Math.abs(denom) < 1e-4) continue;
      const inv = 1 / denom;

      for (let py = minY; py <= maxY; py++) {
        const row = py * w;
        for (let px = minX; px <= maxX; px++) {
          if (mask[row + px]) continue;
          const a = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) * inv;
          const b = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) * inv;
          const c = 1 - a - b;
          if (a >= -1e-4 && b >= -1e-4 && c >= -1e-4) {
            mask[row + px] = 1;
          }
        }
      }
    }
  }
  return mask;
}

/**
 * Renders a compiled Sculta `.GLB` onto an offscreen Three.js canvas (WebGL in
 * browsers, Three.js software rasterizer fallback in headless environments) and
 * returns a binary silhouette mask (`0 | 1`).
 */
export function renderGlbSilhouetteMask(
  glbBase64: string,
  width: number,
  height: number,
  yawDeg = 0,
): { mask: Uint8Array; backend: 'webgl' | 'software' } {
  const bytes = base64ToUint8(glbBase64);
  const meshes = parseGlbMeshesMm(bytes);
  if (meshes.length === 0) {
    return { mask: new Uint8Array(width * height), backend: 'software' };
  }

  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  for (const m of meshes) {
    for (const v of m.verts) {
      pt.set(v.x, v.z, -v.y);
      box.expandByPoint(pt);
    }
  }
  if (box.isEmpty()) {
    return { mask: new Uint8Array(width * height), backend: 'software' };
  }

  const camera = buildFramedCamera(box, width, height, yawDeg, 4);
  const renderer = getBrowserWebGLRenderer(width, height);
  if (renderer) {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x000000);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    const disposables: THREE.BufferGeometry[] = [];
    try {
      for (const m of meshes) {
        const posArr = new Float32Array(m.verts.length * 3);
        for (let i = 0; i < m.verts.length; i++) {
          const v = m.verts[i]!;
          posArr[3 * i] = v.x;
          posArr[3 * i + 1] = v.z;
          posArr[3 * i + 2] = -v.y;
        }
        const idxArr = new Uint32Array(m.tris.length * 3);
        for (let i = 0; i < m.tris.length; i++) {
          const t = m.tris[i]!;
          idxArr[3 * i] = t[0];
          idxArr[3 * i + 1] = t[1];
          idxArr[3 * i + 2] = t[2];
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
        geom.setIndex(new THREE.BufferAttribute(idxArr, 1));
        disposables.push(geom);
        scene.add(new THREE.Mesh(geom, mat));
      }
      renderer.render(scene, camera);
      const gl = renderer.getContext();
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const mask = new Uint8Array(width * height);
      // WebGL readPixels is bottom-up; flip vertically to match top-down image coords
      for (let y = 0; y < height; y++) {
        const srcRow = (height - 1 - y) * width * 4;
        const dstRow = y * width;
        for (let x = 0; x < width; x++) {
          if (pixels[srcRow + x * 4]! > 127) mask[dstRow + x] = 1;
        }
      }
      return { mask, backend: 'webgl' };
    } catch {
      // Fall through cleanly to deterministic software rasterizer
    } finally {
      for (const g of disposables) g.dispose();
      mat.dispose();
    }
  }

  return {
    mask: rasterizeMeshesSoftware(meshes, camera, width, height),
    backend: 'software',
  };
}

/**
 * Evaluates a compiled Sculta `.GLB` against an extracted photo target across
 * front and 3/4 camera angles (`0°`, `-18°`, `+18°`), returning the best score.
 */
export function evaluateGlbAgainstPhoto(
  glbBase64: string,
  target: PhotoVisualTarget,
  yaws: readonly number[] = [0, -18, 18],
): VistaVisualScore {
  let best: VistaVisualScore | null = null;
  for (const yawDeg of yaws) {
    const { mask: rawMask, backend } = renderGlbSilhouetteMask(glbBase64, target.width, target.height, yawDeg);
    const aligned = alignMaskToTargetBox(rawMask, target.width, target.height, target.fgBox);
    const score = computeMaskEdgeScore(aligned, target, yawDeg, backend);
    if (!best || score.visualScore > best.visualScore) {
      best = score;
    }
  }
  return (
    best ?? {
      silhouetteIoU: 0,
      edgeIoU: 0,
      visualScore: 0,
      matchedYawDeg: yaws[0] ?? 0,
      backend: 'software',
    }
  );
}

/**
 * Monotonic Hard Gate: a VISTA candidate is only eligible for acceptance when
 * Sculta compiled watertight solids with 0 clashes, no approximate boolean
 * fallback, and zero NearGap / GRAZING_GAP defects.
 */
export function passesVistaHardGate(compiled: VistaCompiledCandidate): boolean {
  const m = compiled.manifest;
  if (!m || m.clashCount > 0) return false;
  if (!m.parts.length || !m.parts.every((p) => p.watertight)) return false;
  if (compiled.booleanApproximate || m.booleanApproximate) return false;
  if (m.contacts.some((c) => c.kind === 'Intersecting' || c.kind === 'NearGap')) return false;
  const lint = compiled.lintFindings ?? m.lintFindings ?? [];
  if (lint.some((f) => f.code === 'GRAZING_GAP' || f.code === 'CLASH')) return false;
  return true;
}

function withParamDelta(design: StructureDesign, key: string, delta: number): StructureDesign | null {
  const cur = structureCad(design);
  const spec = cur.paramSchema.find((s) => s.name === key);
  if (!spec) return null;
  const nextVal = clamp(Math.round((cur.params[key] ?? spec.value) + delta), spec.min, spec.max);
  if (nextVal === cur.params[key]) return null;
  const nextParams = { ...cur.params, [key]: nextVal };
  const resolved = structureCad({ ...design, params: nextParams });
  if (resolved.params[key] === cur.params[key]) return null;
  return {
    ...design,
    params: resolved.params,
  };
}

/**
 * Bounded deterministic browser-side closed-loop coordinate search (`VISTA-Sculta`).
 * Strictly monotonic: accepts a candidate update ONLY if:
 *   (a) `visualScore` strictly improves over the previous best, AND
 *   (b) `passesVistaHardGate(compiled)` succeeds (`0` clashes, watertight, `0` NearGap/GRAZING_GAP).
 */
export async function runVistaAutoRefine(options: {
  initialDesign: StructureDesign;
  initialCompiled?: VistaCompiledCandidate;
  target: PhotoVisualTarget;
  compileCandidate: (design: StructureDesign, signal?: AbortSignal) => Promise<VistaCompiledCandidate>;
  scoreCandidate?: (glbBase64: string, target: PhotoVisualTarget, yaws: readonly number[]) => VistaVisualScore;
  maxIterations?: number;
  signal?: AbortSignal;
  onProgress?: (progress: VistaRefineProgress) => void;
}): Promise<VistaRefineResult> {
  const { initialDesign, target, compileCandidate, signal, onProgress } = options;
  const scoreFn = options.scoreCandidate ?? evaluateGlbAgainstPhoto;
  const maxIterations = clamp(Math.round(options.maxIterations ?? 3), 1, 4);

  signal?.throwIfAborted();

  let bestDesign: StructureDesign = {
    ...initialDesign,
    params: { ...structureCad(initialDesign).params },
  };
  let bestCompiled = options.initialCompiled ?? (await compileCandidate(bestDesign, signal));
  signal?.throwIfAborted();

  // Match camera angle once on baseline, then hold angle fixed during coordinate search for strict determinism.
  const baselineScore = scoreFn(bestCompiled.glbBase64, target, [0, -18, 18]);
  let bestScore = baselineScore;
  const fixedYaw: readonly number[] = [baselineScore.matchedYawDeg];

  const baseW = bestDesign.params.W ?? 4800;
  const baseD = bestDesign.params.D ?? 2200;
  const baseH = bestDesign.params.H ?? 3000;

  // Map key architectural shape axes: wave, crestPos (PEAK), shoulderRadius/rise (RADIUS), projection (D)
  const searchAxes: { key: string; baseStep: number }[] = [
    { key: 'WAVE', baseStep: Math.max(60, Math.round(baseH * 0.055)) },
    { key: 'PEAK', baseStep: 10 },
    { key: 'RADIUS', baseStep: Math.max(60, Math.round(Math.min(baseW, baseD) * 0.06)) },
    { key: 'D', baseStep: Math.max(150, Math.round(baseD * 0.12)) },
  ];
  const stepScales = [1.0, 0.55, 0.32, 0.2];

  let candidatesTested = 0;
  let acceptedUpdates = 0;
  let rejectedByHardGate = 0;
  let iterationsRun = 0;

  onProgress?.({
    iteration: 0,
    maxIterations,
    tested: 0,
    accepted: 0,
    bestScore,
    status: `Baseline visual match: ${bestScore.visualScore.toFixed(1)}%`,
  });

  for (let iter = 0; iter < maxIterations; iter++) {
    signal?.throwIfAborted();
    iterationsRun = iter + 1;
    const scale = stepScales[iter] ?? 0.2;
    let improvedThisIter = false;

    for (const axis of searchAxes) {
      signal?.throwIfAborted();
      const step = Math.max(axis.key === 'PEAK' ? 3 : 20, Math.round(axis.baseStep * scale));
      for (const dir of [1, -1] as const) {
        signal?.throwIfAborted();
        const candDesign = withParamDelta(bestDesign, axis.key, dir * step);
        if (!candDesign) continue;
        candidatesTested++;

        let compiled: VistaCompiledCandidate;
        try {
          compiled = await compileCandidate(candDesign, signal);
        } catch (err) {
          if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) throw err;
          rejectedByHardGate++;
          continue;
        }
        signal?.throwIfAborted();

        if (!passesVistaHardGate(compiled)) {
          rejectedByHardGate++;
          continue;
        }

        const candScore = scoreFn(compiled.glbBase64, target, fixedYaw);
        if (candScore.visualScore > bestScore.visualScore + 0.05) {
          bestDesign = candDesign;
          bestCompiled = compiled;
          bestScore = candScore;
          acceptedUpdates++;
          improvedThisIter = true;
          onProgress?.({
            iteration: iterationsRun,
            maxIterations,
            tested: candidatesTested,
            accepted: acceptedUpdates,
            bestScore,
            status: `Improved ${axis.key} → ${bestScore.visualScore.toFixed(1)}% (Sil ${Math.round(bestScore.silhouetteIoU * 100)}% · Edge ${Math.round(bestScore.edgeIoU * 100)}%)`,
          });
          // Skip opposite direction once this axis improved
          break;
        }
      }
    }

    onProgress?.({
      iteration: iterationsRun,
      maxIterations,
      tested: candidatesTested,
      accepted: acceptedUpdates,
      bestScore,
      status: improvedThisIter
        ? `Iteration ${iterationsRun}/${maxIterations} improved match to ${bestScore.visualScore.toFixed(1)}%`
        : `Converged at ${bestScore.visualScore.toFixed(1)}% after iteration ${iterationsRun}`,
    });
    if (!improvedThisIter) break;
  }

  return {
    bestDesign,
    bestCompiled,
    bestScore,
    baselineScore,
    iterationsRun,
    candidatesTested,
    acceptedUpdates,
    rejectedByHardGate,
  };
}

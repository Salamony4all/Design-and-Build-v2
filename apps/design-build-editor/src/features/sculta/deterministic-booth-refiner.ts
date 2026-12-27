'use client';

// Client-only Divine Eye visual judge & bounded parameter refiner for deterministic booth CAD.
// Renders the compiled Sculta GLB (RGB + foreground mask + orbit area non-degeneracy)
// via offscreen Three.js WebGL (with software rasterizer fallback) and scores it against
// the reference photo using `divine-eye.ts`.

import * as THREE from 'three';
import { parseGlbMeshesMm } from 'design-build-export-services';
import { base64ToUint8 } from './glb-box-builder';
import {
  evaluateDivineEye,
  type DivineEyeEvaluation,
  type ImageFrameInput,
} from './divine-eye';
import {
  isolateBoothForeground,
  type BoothReconstructionSpec,
  type BoothTopologyMode,
  type BoothTuningOverrides,
} from './deterministic-booth-scene';
import { compileScultaViaApi } from './compile-sculta-client';

export interface RefinedBoothOutcome {
  script: string;
  sceneSpec: BoothReconstructionSpec;
  evaluation: DivineEyeEvaluation;
  notes: string[];
  refined: boolean;
}

const RENDER_W = 144;
const RENDER_H = 108;

let cachedRenderer: THREE.WebGLRenderer | null | undefined;
let cachedCanvas: HTMLCanvasElement | null = null;

function getWebGLRenderer(w: number, h: number): THREE.WebGLRenderer | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (cachedRenderer === null) return null;
  try {
    if (!cachedRenderer) {
      cachedCanvas = document.createElement('canvas');
      cachedCanvas.width = w;
      cachedCanvas.height = h;
      cachedRenderer = new THREE.WebGLRenderer({
        canvas: cachedCanvas,
        alpha: true,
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

/** Reads per-mesh `baseColorFactor` from the GLB JSON chunk so materials render in true color. */
function readGlbMeshColors(bytes: Uint8Array): Map<string, [number, number, number]> {
  const colors = new Map<string, [number, number, number]>();
  try {
    if (bytes.byteLength < 20) return colors;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0, true) !== 0x46546c67) return colors;
    const jsonLen = view.getUint32(12, true);
    const jsonType = view.getUint32(16, true);
    if (jsonType !== 0x4e4f534a || 20 + jsonLen > bytes.byteLength) return colors;
    const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLen))) as {
      meshes?: Array<{ name?: string; primitives?: Array<{ material?: number }> }>;
      materials?: Array<{ pbrMetallicRoughness?: { baseColorFactor?: number[] } }>;
    };
    const mats = gltf.materials ?? [];
    for (const m of gltf.meshes ?? []) {
      const matIdx = m.primitives?.[0]?.material;
      const factor = matIdx !== undefined ? mats[matIdx]?.pbrMetallicRoughness?.baseColorFactor : undefined;
      if (m.name && factor && factor.length >= 3) {
        colors.set(m.name, [
          Math.max(0.03, Math.min(1, factor[0]!)),
          Math.max(0.03, Math.min(1, factor[1]!)),
          Math.max(0.03, Math.min(1, factor[2]!)),
        ]);
      }
    }
  } catch {
    // Fallback to neutral color
  }
  return colors;
}

function buildFramedCamera(box: THREE.Box3, w: number, h: number, yawDeg: number, pitchDeg = 6): THREE.PerspectiveCamera {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const fovDeg = 38;
  const aspect = w / Math.max(1, h);
  const camera = new THREE.PerspectiveCamera(fovDeg, aspect, 10, 200_000);
  const vFov = THREE.MathUtils.degToRad(fovDeg);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
  const fitH = (size.y * 0.62) / Math.tan(vFov / 2);
  const fitW = (Math.max(size.x, size.z) * 0.62) / Math.tan(hFov / 2);
  const dist = Math.max(fitH, fitW, size.length() * 0.72) + Math.max(size.x, size.z) * 0.3;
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

function renderGlbColorFrame(glbBase64: string, w: number, h: number, yawDeg: number): ImageFrameInput {
  const bytes = base64ToUint8(glbBase64);
  const meshes = parseGlbMeshesMm(bytes);
  const rgb = new Uint8Array(w * h * 3);
  const mask = new Uint8Array(w * h);
  if (meshes.length === 0) return { width: w, height: h, rgb, mask };

  const meshColors = readGlbMeshColors(bytes);
  const box = new THREE.Box3();
  const pt = new THREE.Vector3();
  for (const m of meshes) {
    for (const v of m.verts) {
      pt.set(v.x, v.z, -v.y);
      box.expandByPoint(pt);
    }
  }
  if (box.isEmpty()) return { width: w, height: h, rgb, mask };
  const camera = buildFramedCamera(box, w, h, yawDeg, 8);

  const renderer = getWebGLRenderer(w, h);
  if (renderer) {
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 0.9));
    const key = new THREE.DirectionalLight(0xffffff, 0.95);
    key.position.set(6000, 9000, 7000);
    scene.add(key);
    const disposables: Array<{ dispose: () => void }> = [];
    try {
      for (const m of meshes) {
        const pos = new Float32Array(m.verts.length * 3);
        for (let i = 0; i < m.verts.length; i++) {
          const v = m.verts[i]!;
          pos[3 * i] = v.x;
          pos[3 * i + 1] = v.z;
          pos[3 * i + 2] = -v.y;
        }
        const idx = new Uint32Array(m.tris.length * 3);
        for (let i = 0; i < m.tris.length; i++) {
          const t = m.tris[i]!;
          idx[3 * i] = t[0];
          idx[3 * i + 1] = t[1];
          idx[3 * i + 2] = t[2];
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geom.setIndex(new THREE.BufferAttribute(idx, 1));
        geom.computeVertexNormals();
        const c = meshColors.get(m.name) ?? [0.78, 0.76, 0.72];
        const mat = new THREE.MeshLambertMaterial({ color: new THREE.Color(c[0], c[1], c[2]), side: THREE.DoubleSide });
        scene.add(new THREE.Mesh(geom, mat));
        disposables.push(geom, mat);
      }
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, camera);
      const gl = renderer.getContext();
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      for (let y = 0; y < h; y++) {
        const srcY = h - 1 - y;
        for (let x = 0; x < w; x++) {
          const si = (srcY * w + x) * 4;
          const di = y * w + x;
          if (px[si + 3]! > 16) {
            mask[di] = 1;
            rgb[3 * di] = px[si]!;
            rgb[3 * di + 1] = px[si + 1]!;
            rgb[3 * di + 2] = px[si + 2]!;
          }
        }
      }
      return { width: w, height: h, rgb, mask };
    } finally {
      for (const d of disposables) d.dispose();
    }
  }

  // Headless software z-buffer rasterizer fallback
  const zBuf = new Float32Array(w * h).fill(Infinity);
  const projScreen = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  for (const m of meshes) {
    const col = meshColors.get(m.name) ?? [0.76, 0.74, 0.7];
    const cr = Math.round(col[0] * 255);
    const cg = Math.round(col[1] * 255);
    const cb = Math.round(col[2] * 255);
    for (const [aIdx, bIdx, cIdx] of m.tris) {
      const p0 = m.verts[aIdx];
      const p1 = m.verts[bIdx];
      const p2 = m.verts[cIdx];
      if (!p0 || !p1 || !p2) continue;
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
          const a = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) * inv;
          const b = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) * inv;
          const c = 1 - a - b;
          if (a >= -1e-4 && b >= -1e-4 && c >= -1e-4) {
            const z = a * v0.z + b * v1.z + c * v2.z;
            const i = row + px;
            if (z < zBuf[i]!) {
              zBuf[i] = z;
              mask[i] = 1;
              rgb[3 * i] = cr;
              rgb[3 * i + 1] = cg;
              rgb[3 * i + 2] = cb;
            }
          }
        }
      }
    }
  }
  return { width: w, height: h, rgb, mask };
}

function maskAreaFrac(mask: Uint8Array): number {
  let on = 0;
  for (let i = 0; i < mask.length; i++) on += mask[i]!;
  return on / Math.max(1, mask.length);
}

function prepareRefFrame(rgbIn: { width: number; height: number; rgbBase64: string }): ImageFrameInput {
  const bin = atob(rgbIn.rgbBase64);
  const src = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) src[i] = bin.charCodeAt(i);
  const rgb = new Uint8Array(RENDER_W * RENDER_H * 3);
  const gray = new Float32Array(RENDER_W * RENDER_H);
  for (let y = 0; y < RENDER_H; y++) {
    const sy = Math.min(rgbIn.height - 1, Math.floor(((y + 0.5) * rgbIn.height) / RENDER_H));
    for (let x = 0; x < RENDER_W; x++) {
      const sx = Math.min(rgbIn.width - 1, Math.floor(((x + 0.5) * rgbIn.width) / RENDER_W));
      const si = (sy * rgbIn.width + sx) * 3;
      const di = y * RENDER_W + x;
      const r = src[si]!;
      const g = src[si + 1]!;
      const b = src[si + 2]!;
      rgb[3 * di] = r;
      rgb[3 * di + 1] = g;
      rgb[3 * di + 2] = b;
      gray[di] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }
  const iso = isolateBoothForeground({ width: RENDER_W, height: RENDER_H, rgb, gray }, false);
  return { width: RENDER_W, height: RENDER_H, rgb, mask: iso.mask };
}

function scoreGlbAtBestYaw(glbBase64: string, refFrame: ImageFrameInput, baseYawDeg: number): DivineEyeEvaluation {
  const yaws = [baseYawDeg, baseYawDeg - 15, baseYawDeg + 15];
  const orbitL = renderGlbColorFrame(glbBase64, RENDER_W, RENDER_H, baseYawDeg - 60);
  const orbitR = renderGlbColorFrame(glbBase64, RENDER_W, RENDER_H, baseYawDeg + 60);
  const orbitAreas = [maskAreaFrac(orbitL.mask), maskAreaFrac(orbitR.mask)];

  let best: DivineEyeEvaluation | null = null;
  for (const yaw of yaws) {
    const ren = renderGlbColorFrame(glbBase64, RENDER_W, RENDER_H, yaw);
    const ev = evaluateDivineEye({
      reference: refFrame,
      render: ren,
      refOrbitAreaFrac: Math.max(0.01, maskAreaFrac(ren.mask)),
      orbitAreaFracs: orbitAreas,
    });
    if (!best || ev.overallScore > best.overallScore) best = ev;
  }
  return best!;
}

/**
 * Evaluates a freshly compiled deterministic booth against its reference photo
 * using Divine Eye, and runs up to 2 bounded parameter mutations when defects
 * are detected. Strictly accepts candidates only if clash-free & higher score.
 */
export async function verifyAndRefineDeterministicBooth(opts: {
  referenceImageDataUrl: string;
  rgbPayload: { width: number; height: number; rgbBase64: string };
  size: { widthMm: number; depthMm: number; heightMm: number };
  topology: BoothTopologyMode;
  initialScript: string;
  initialSceneSpec: BoothReconstructionSpec;
  initialGlbBase64: string;
  initialNotes: string[];
  /** Skip redundant mutation re-runs for Vision-CAD builds so Ollama/MoGe-2 only run once. */
  skipRefinementMutations?: boolean;
  signal?: AbortSignal;
  onStatus?: (msg: string) => void;
}): Promise<RefinedBoothOutcome> {
  const refFrame = prepareRefFrame(opts.rgbPayload);
  let bestScore = scoreGlbAtBestYaw(opts.initialGlbBase64, refFrame, opts.initialSceneSpec.cameraYawDeg);
  let bestScript = opts.initialScript;
  let bestSpec = opts.initialSceneSpec;
  let bestNotes = opts.initialNotes;
  let refined = false;

  if (
    opts.skipRefinementMutations ||
    bestScore.overallScore >= 74 ||
    opts.initialSceneSpec.topology === 'silhouette-shell' ||
    opts.signal?.aborted
  ) {
    return { script: bestScript, sceneSpec: bestSpec, evaluation: bestScore, notes: bestNotes, refined };
  }

  const mutations: BoothTuningOverrides[] = [];
  if (bestScore.defects.includes('overhead_gap')) {
    mutations.push({ overheadScale: 1.22, ringElevationFrac: 0.64 });
  }
  if (bestScore.defects.includes('mid_too_closed')) {
    mutations.push({ wallHeightScale: 0.78, counterSpread: 1.15 });
  } else if (bestScore.defects.includes('lower_mismatch') && mutations.length < 2) {
    mutations.push({ counterSpread: 1.22, wallHeightScale: 0.92 });
  }

  for (const tuning of mutations.slice(0, 2)) {
    if (opts.signal?.aborted) break;
    opts.onStatus?.('Refining booth proportions via Divine Eye…');
    try {
      const detRes = await fetch('/api/models/sculta/deterministic', {
        method: 'POST',
        signal: opts.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'booth',
          engineMode: 'heuristic',
          referenceImageDataUrl: opts.referenceImageDataUrl,
          rgb: opts.rgbPayload,
          booth: opts.size,
          topology: opts.topology,
          tuning,
          previewOnly: true,
        }),
      });
      const detData = await detRes.json().catch(() => null);
      if (!detRes.ok || !detData?.ok || typeof detData.script !== 'string') continue;

      const compiled = await compileScultaViaApi({
        assemblyId: `det_refine_${Date.now().toString(36)}`,
        name: 'Refinement Check',
        category: 'booth',
        script: detData.script,
        includeStep: false,
        includeSvg: false,
        includePng: false,
      });
      if (!compiled.ok || compiled.engine !== 'sculta-worker' || !compiled.glbBase64 || (compiled.manifest?.clashCount ?? 1) > 0) continue;

      const candSpec = (detData.sceneSpec as BoothReconstructionSpec) ?? bestSpec;
      const candEval = scoreGlbAtBestYaw(compiled.glbBase64, refFrame, candSpec.cameraYawDeg);
      if (candEval.orbitNonDegenerate && candEval.overallScore > bestScore.overallScore + 0.5) {
        bestScore = candEval;
        bestScript = detData.script;
        bestSpec = candSpec;
        bestNotes = Array.isArray(detData.notes) ? detData.notes : bestNotes;
        refined = true;
      }
    } catch {
      // Non-fatal: keep initial verified model
    }
  }

  return { script: bestScript, sceneSpec: bestSpec, evaluation: bestScore, notes: bestNotes, refined };
}

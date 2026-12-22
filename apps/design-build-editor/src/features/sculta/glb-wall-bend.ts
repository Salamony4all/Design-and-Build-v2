// apps/design-build-editor/src/features/sculta/glb-wall-bend.ts
// Pure-TypeScript zero-dependency binary glTF 2.0 (.glb) conformal curved-wall
// bender. Keeps straight wall addons 100% straight while smoothly subdividing
// and bending ANY Sculta or AI-generated wall addon GLB to hug curved Pascal
// walls (concave or convex) flush to sub-millimeter precision.

import type { FabricationAssemblyManifest, HostWallContextMm } from 'design-build-export-services';
import { base64ToUint8 } from './glb-box-builder';
import type { BasReliefDisplacementSpec } from './spec-to-sculta';

type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
}

interface GltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
}

interface GltfPrimitive {
  attributes: Record<string, number>;
  indices?: number;
  material?: number;
  mode?: number;
}

interface GltfDoc {
  asset?: Record<string, unknown>;
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GltfNode[];
  meshes?: { name?: string; primitives: GltfPrimitive[] }[];
  materials?: Record<string, unknown>[];
  textures?: { sampler?: number; source?: number }[];
  images?: { bufferView?: number; mimeType?: string; name?: string }[];
  samplers?: { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: { byteLength: number }[];
}

export interface ReferenceSkinOptions {
  /** Uploaded reference photo as `data:image/(jpeg|png|webp);base64,...`. */
  imageDataUrl: string;
  /** Optional tight crop `[uMin, vMin, uMax, vMax]` (0..1) of the architectural feature inside the photo. */
  cropUV?: [number, number, number, number];
  /** Projection style: `'planar-front'` (elevation walls / front units) or `'cylindrical'` (radial columns / tulip gates). */
  projection?: 'planar-front' | 'cylindrical';
}

export interface CurvedWallBendResult {
  glbBytes: Uint8Array;
  bent: boolean;
  /** True when the uploaded reference photo was embedded as a UV-projected glTF texture skin. */
  skinned: boolean;
  /** True when modular bas-relief panels were physically sculpted in 3D vertex relief depth. */
  sculptedRelief: boolean;
  /** Effective mounted wall face radius in mm (Infinity when straight). */
  radiusMm: number;
  /** True when mounted on the concave (inner) face of the curved wall. */
  concave: boolean;
  /** Back-plane offset (mm) from GLB local origin z=0 to mounting back plane (-zMin*1000). */
  mountBackOffsetMm: number;
}

function mat4Identity(): Mat4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const o = new Array<number>(16).fill(0) as Mat4;
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      o[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return o;
}

function mat4FromTrs(
  t: readonly number[] = [0, 0, 0],
  r: readonly number[] = [0, 0, 0, 1],
  s: readonly number[] = [1, 1, 1],
): Mat4 {
  const [qx, qy, qz, qw] = [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1];
  const [sx, sy, sz] = [s[0] ?? 1, s[1] ?? 1, s[2] ?? 1];
  const [tx, ty, tz] = [t[0] ?? 0, t[1] ?? 0, t[2] ?? 0];
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function transformPoint(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

/** Transforms a normal vector by the inverse-transpose of the upper 3x3 of m. */
function transformNormal(m: Mat4, nx: number, ny: number, nz: number): [number, number, number] {
  // Compute cofactor matrix of upper 3x3 (column-major: col0=m[0..2], col1=m[4..6], col2=m[8..10])
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const c00 = a11 * a22 - a12 * a21;
  const c10 = -(a01 * a22 - a02 * a21);
  const c20 = a01 * a12 - a02 * a11;
  const c01 = -(a10 * a22 - a12 * a20);
  const c11 = a00 * a22 - a02 * a20;
  const c21 = -(a00 * a12 - a02 * a10);
  const c02 = a10 * a21 - a11 * a20;
  const c12 = -(a00 * a21 - a01 * a20);
  const c22 = a00 * a11 - a01 * a10;

  const rx = c00 * nx + c01 * ny + c02 * nz;
  const ry = c10 * nx + c11 * ny + c12 * nz;
  const rz = c20 * nx + c21 * ny + c22 * nz;
  const len = Math.hypot(rx, ry, rz);
  if (len < 1e-8) return [0, 0, 1];
  return [rx / len, ry / len, rz / len];
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function parseGlbChunks(glbBytes: Uint8Array): { doc: GltfDoc; binChunk: Uint8Array } | null {
  if (!glbBytes || glbBytes.byteLength < 20) return null;
  const view = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) return null;

  let offset = 12;
  let jsonChunk: Uint8Array | null = null;
  let binChunk: Uint8Array | null = null;
  while (offset + 8 <= glbBytes.byteLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = Math.min(glbBytes.byteLength, start + chunkLen);
    if (chunkType === 0x4e4f534a) jsonChunk = glbBytes.subarray(start, end);
    else if (chunkType === 0x004e4942) binChunk = glbBytes.subarray(start, end);
    offset = start + chunkLen;
  }
  if (!jsonChunk || !binChunk) return null;

  try {
    const doc = JSON.parse(new TextDecoder('utf-8').decode(jsonChunk)) as GltfDoc;
    return { doc, binChunk };
  } catch {
    return null;
  }
}

function readFloatAccessor(
  doc: GltfDoc,
  binChunk: Uint8Array,
  accIdx: number,
  components: number,
): Float32Array | null {
  const acc = doc.accessors?.[accIdx];
  if (!acc || acc.bufferView === undefined || acc.componentType !== 5126) return null;
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) return null;
  const binView = new DataView(binChunk.buffer, binChunk.byteOffset, binChunk.byteLength);
  const elemBytes = components * 4;
  const stride = bv.byteStride && bv.byteStride >= elemBytes ? bv.byteStride : elemBytes;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out = new Float32Array(acc.count * components);
  for (let i = 0; i < acc.count; i++) {
    const o = base + i * stride;
    if (o + elemBytes > binChunk.byteLength) break;
    for (let c = 0; c < components; c++) {
      out[i * components + c] = binView.getFloat32(o + c * 4, true);
    }
  }
  return out;
}

function readIndexAccessor(doc: GltfDoc, binChunk: Uint8Array, accIdx: number): number[] {
  const acc = doc.accessors?.[accIdx];
  if (!acc || acc.bufferView === undefined) return [];
  const bv = doc.bufferViews?.[acc.bufferView];
  if (!bv) return [];
  const binView = new DataView(binChunk.buffer, binChunk.byteOffset, binChunk.byteLength);
  const compSize = acc.componentType === 5125 ? 4 : acc.componentType === 5123 ? 2 : acc.componentType === 5121 ? 1 : 0;
  if (!compSize) return [];
  const stride = bv.byteStride && bv.byteStride >= compSize ? bv.byteStride : compSize;
  const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
  const out: number[] = [];
  for (let i = 0; i < acc.count; i++) {
    const o = base + i * stride;
    if (o + compSize > binChunk.byteLength) break;
    if (acc.componentType === 5125) out.push(binView.getUint32(o, true));
    else if (acc.componentType === 5123) out.push(binView.getUint16(o, true));
    else out.push(binView.getUint8(o));
  }
  return out;
}

interface Vertex {
  px: number;
  py: number;
  pz: number;
  nx: number;
  ny: number;
  nz: number;
  u: number;
  v: number;
}

function lerpVertex(a: Vertex, b: Vertex): Vertex {
  const nx = a.nx + b.nx;
  const ny = a.ny + b.ny;
  const nz = a.nz + b.nz;
  const len = Math.hypot(nx, ny, nz) || 1;
  return {
    px: (a.px + b.px) * 0.5,
    py: (a.py + b.py) * 0.5,
    pz: (a.pz + b.pz) * 0.5,
    nx: nx / len,
    ny: ny / len,
    nz: nz / len,
    u: (a.u + b.u) * 0.5,
    v: (a.v + b.v) * 0.5,
  };
}

/**
 * Recursively splits any triangle whose horizontal X-span exceeds `maxStepM`
 * along its widest-X edge, preserving exact edge midpoints so adjacent faces
 * share vertices with zero seams when conformally bent.
 */
function subdivideTriAlongX(
  a: Vertex,
  b: Vertex,
  c: Vertex,
  maxStepM: number,
  depth: number,
  out: [Vertex, Vertex, Vertex][],
): void {
  const dxAB = Math.abs(a.px - b.px);
  const dxBC = Math.abs(b.px - c.px);
  const dxCA = Math.abs(c.px - a.px);
  const maxDx = Math.max(dxAB, dxBC, dxCA);
  if (maxDx <= maxStepM || depth <= 0) {
    out.push([a, b, c]);
    return;
  }
  if (dxAB >= dxBC && dxAB >= dxCA) {
    const m = lerpVertex(a, b);
    subdivideTriAlongX(a, m, c, maxStepM, depth - 1, out);
    subdivideTriAlongX(m, b, c, maxStepM, depth - 1, out);
  } else if (dxBC >= dxCA) {
    const m = lerpVertex(b, c);
    subdivideTriAlongX(a, b, m, maxStepM, depth - 1, out);
    subdivideTriAlongX(a, m, c, maxStepM, depth - 1, out);
  } else {
    const m = lerpVertex(c, a);
    subdivideTriAlongX(a, b, m, maxStepM, depth - 1, out);
    subdivideTriAlongX(m, b, c, maxStepM, depth - 1, out);
  }
}

/**
 * Measures the exact back mounting plane offset (`-zMin * 1000`) and flat depth
 * in mm from a glTF 2.0 binary `.glb` in assembly world coordinates.
 */
export function inspectGlbBackAnchorMm(glbBytes: Uint8Array): {
  backOffsetMm: number;
  depthMm: number;
  zMinM: number;
  boundsM: { xMin: number; xMax: number; yMin: number; yMax: number; zMin: number; zMax: number };
} | null {
  const parsed = parseGlbChunks(glbBytes);
  if (!parsed) return null;
  const { doc, binChunk } = parsed;
  const nodes = doc.nodes ?? [];
  const meshes = doc.meshes ?? [];
  let xMin = Infinity, xMax = -Infinity;
  let yMin = Infinity, yMax = -Infinity;
  let zMin = Infinity, zMax = -Infinity;

  const visit = (nodeIdx: number, parentMat: Mat4) => {
    const node = nodes[nodeIdx];
    if (!node) return;
    const localMat: Mat4 =
      Array.isArray(node.matrix) && node.matrix.length === 16
        ? (node.matrix as Mat4)
        : mat4FromTrs(node.translation, node.rotation, node.scale);
    const worldMat = mat4Mul(parentMat, localMat);
    if (node.mesh !== undefined && meshes[node.mesh]) {
      for (const prim of meshes[node.mesh]!.primitives) {
        if (prim.mode !== undefined && prim.mode !== 4) continue;
        const posAcc = prim.attributes?.POSITION;
        if (posAcc === undefined) continue;
        const pos = readFloatAccessor(doc, binChunk, posAcc, 3);
        if (!pos) continue;
        for (let i = 0; i < pos.length; i += 3) {
          const [wx, wy, wz] = transformPoint(worldMat, pos[i]!, pos[i + 1]!, pos[i + 2]!);
          if (wx < xMin) xMin = wx;
          if (wx > xMax) xMax = wx;
          if (wy < yMin) yMin = wy;
          if (wy > yMax) yMax = wy;
          if (wz < zMin) zMin = wz;
          if (wz > zMax) zMax = wz;
        }
      }
    }
    for (const c of node.children ?? []) visit(c, worldMat);
  };

  const activeScene = doc.scenes?.[doc.scene ?? 0];
  const roots = activeScene?.nodes ?? nodes.map((_, i) => i);
  for (const r of roots) visit(r, mat4Identity());

  if (!Number.isFinite(zMin) || !Number.isFinite(zMax)) return null;
  return {
    backOffsetMm: Math.round(-zMin * 1000),
    depthMm: Math.max(1, Math.round((zMax - zMin) * 1000)),
    zMinM: zMin,
    boundsM: { xMin, xMax, yMin, yMax, zMin, zMax },
  };
}

function decodeSkinImageDataUrl(dataUrl?: string): { mimeType: string; bytes: Uint8Array } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  const mimeType = m[1]!.toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1]!.toLowerCase();
  const base64 = m[2]!.replace(/\s+/g, '');
  if (!base64 || base64.length > 6_000_000) return null;
  try {
    const bytes = base64ToUint8(base64);
    return bytes.byteLength > 32 ? { mimeType, bytes } : null;
  } catch {
    return null;
  }
}

function normalizeCropUV(crop?: [number, number, number, number]): [number, number, number, number] {
  if (!Array.isArray(crop) || crop.length !== 4) return [0, 0, 1, 1];
  const u0 = Math.max(0, Math.min(0.65, Number(crop[0]) || 0));
  const v0 = Math.max(0, Math.min(0.65, Number(crop[1]) || 0));
  const u1 = Math.max(u0 + 0.25, Math.min(1, Number(crop[2]) || 1));
  const v1 = Math.max(v0 + 0.25, Math.min(1, Number(crop[3]) || 1));
  return [u0, v0, u1, v1];
}

function enhanceMaterialDefs(
  materials?: Record<string, unknown>[],
  skinTextureIdx?: number,
): Record<string, unknown>[] | undefined {
  if (!Array.isArray(materials) || materials.length === 0) {
    if (skinTextureIdx === undefined) return materials;
    return [
      {
        name: 'REFERENCE_SKIN',
        pbrMetallicRoughness: {
          baseColorFactor: [1, 1, 1, 1],
          baseColorTexture: { index: skinTextureIdx },
          metallicFactor: 0.0,
          roughnessFactor: 0.72,
        },
      },
    ];
  }
  return materials.map((mat) => {
    const m = { ...mat };
    const name = String(m.name ?? '').toUpperCase();
    const pbr = { ...((m.pbrMetallicRoughness as Record<string, unknown> | undefined) ?? {}) };
    const bcf = Array.isArray(pbr.baseColorFactor) ? [...(pbr.baseColorFactor as number[])] : [0.85, 0.85, 0.85, 1];

    const isEmissiveLed = /LED|LIGHT|HALO|GLOW|COVE|NEON|BACKLIT/.test(name);
    const isGlass = /GLASS/.test(name);
    const isMirror = /MIRROR/.test(name);

    if (isEmissiveLed) {
      const hasCustomEmissive =
        Array.isArray(m.emissiveFactor) &&
        m.emissiveFactor.length === 3 &&
        (Number(m.emissiveFactor[0]) > 0.05 || Number(m.emissiveFactor[1]) > 0.05 || Number(m.emissiveFactor[2]) > 0.05);
      const isVividColor =
        Math.max(bcf[0] ?? 0, bcf[1] ?? 0, bcf[2] ?? 0) - Math.min(bcf[0] ?? 0, bcf[1] ?? 0, bcf[2] ?? 0) > 0.25;
      pbr.metallicFactor = 0.0;
      pbr.roughnessFactor = 0.18;
      if (hasCustomEmissive) {
        const ef = m.emissiveFactor as number[];
        m.emissiveFactor = [
          Math.min(1, Number(ef[0]) * 1.15),
          Math.min(1, Number(ef[1]) * 1.15),
          Math.min(1, Number(ef[2]) * 1.15),
        ];
      } else if (isVividColor) {
        m.emissiveFactor = [
          Math.min(1, (bcf[0] ?? 0.5) * 1.05),
          Math.min(1, (bcf[1] ?? 0.5) * 1.05),
          Math.min(1, (bcf[2] ?? 0.5) * 1.05),
        ];
      } else {
        const isCool = (bcf[2] ?? 0) > (bcf[0] ?? 0) + 0.08;
        pbr.baseColorFactor = isCool ? [0.95, 0.97, 1.0, 1] : [1.0, 0.95, 0.82, 1];
        m.emissiveFactor = isCool ? [0.86, 0.92, 1.0] : [1.0, 0.88, 0.56];
      }
    } else if (isMirror) {
      pbr.metallicFactor = 0.94;
      pbr.roughnessFactor = 0.06;
    } else if (isGlass) {
      pbr.baseColorFactor = [bcf[0] ?? 0.82, bcf[1] ?? 0.9, bcf[2] ?? 0.94, 0.34];
      pbr.metallicFactor = 0.08;
      pbr.roughnessFactor = 0.08;
      m.alphaMode = 'BLEND';
    } else {
      if (skinTextureIdx !== undefined) {
        // Photo-skin non-LED architectural surfaces with the uploaded reference photo
        // while keeping authentic material roughness/metallic response for 3D lighting!
        pbr.baseColorTexture = { index: skinTextureIdx };
        pbr.baseColorFactor = [1, 1, 1, 1];
      }
      if (/GYPSUM|PLASTER|DRYWALL/.test(name)) {
        pbr.metallicFactor = 0.0;
        pbr.roughnessFactor = 0.88;
      } else if (/BRONZE|BRASS|GOLD|PVD|ALU_/.test(name)) {
        pbr.metallicFactor = skinTextureIdx !== undefined ? 0.42 : 0.82;
        pbr.roughnessFactor = 0.3;
      } else if (/STEEL/.test(name)) {
        pbr.metallicFactor = skinTextureIdx !== undefined ? 0.35 : 0.65;
        pbr.roughnessFactor = 0.42;
      } else if (/MARBLE|TRAVERTINE|QTZ|STONE/.test(name)) {
        pbr.metallicFactor = 0.0;
        pbr.roughnessFactor = 0.28;
      } else if (/OAK|WALNUT|WOOD|TIMBER|BATTEN|MDF|PLY/.test(name)) {
        pbr.metallicFactor = 0.0;
        pbr.roughnessFactor = 0.52;
      } else if (/FELT|BOUCLE|FAB/.test(name)) {
        pbr.metallicFactor = 0.0;
        pbr.roughnessFactor = 0.9;
      }
    }
    m.pbrMetallicRoughness = pbr;
    return m;
  });
}

/**
 * Enhances PBR roughness, metallic, glass translucency, and warm 2700K LED
 * `emissiveFactor` glow in any Sculta GLB without modifying vertex buffers.
 */
export function enhanceScultaGlbMaterials(glbBytes: Uint8Array): Uint8Array {
  const parsed = parseGlbChunks(glbBytes);
  if (!parsed || !parsed.doc.materials?.length) return glbBytes;
  const outDoc: GltfDoc = {
    ...parsed.doc,
    materials: enhanceMaterialDefs(parsed.doc.materials),
  };
  const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(outDoc));
  const jsonPaddedLen = pad4(jsonBytesRaw.byteLength);
  const binPaddedLen = pad4(parsed.binChunk.byteLength);
  const totalLen = 12 + 8 + jsonPaddedLen + 8 + binPaddedLen;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonPaddedLen, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytesRaw, 20);
  for (let i = jsonBytesRaw.byteLength; i < jsonPaddedLen; i++) out[20 + i] = 0x20;
  const binHeaderOffset = 20 + jsonPaddedLen;
  view.setUint32(binHeaderOffset, binPaddedLen, true);
  view.setUint32(binHeaderOffset + 4, 0x004e4942, true);
  out.set(parsed.binChunk, binHeaderOffset + 8);
  return out;
}

/**
 * Conformally adapts a binary `.glb` wall addon (or standalone floor model):
 * - Curved walls (`|curveOffsetMm| >= 15`): bakes node world transforms, adaptively
 *   subdivides triangles along X, and maps every vertex & normal onto the exact
 *   cylindrical arc of the mounted wall face (concave or convex) with zero seams.
 * - Optional Reference Photo Skin (`skin`): embeds the uploaded reference photo
 *   directly into the binary `.glb` (`images`/`textures`/`samplers`) and projects
 *   tight-cropped planar-front or cylindrical `TEXCOORD_0` UVs onto non-LED
 *   architectural surfaces BEFORE curving — so marble veining, wood grain, tree
 *   silhouettes, and architectural lighting wrap seamlessly across 3D reliefs!
 */
function triWrap01(t: number): number {
  const m = ((t % 2) + 2) % 2;
  return m <= 1 ? m : 2 - m;
}

interface DecodedHeightmap {
  width: number;
  height: number;
  sourceAspect: number;
  values: Float32Array;
}

function decodeBasReliefHeightmap(spec?: BasReliefDisplacementSpec | null): DecodedHeightmap | null {
  const hm = spec?.heightmap;
  if (!hm || !hm.dataBase64 || hm.width < 8 || hm.height < 8) return null;
  try {
    const raw = base64ToUint8(hm.dataBase64);
    const count = hm.width * hm.height;
    if (raw.byteLength < count * 2) return null;
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const values = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      values[i] = view.getUint16(i * 2, true) / 65535;
    }
    const aspect =
      Number.isFinite(hm.sourceAspect) && hm.sourceAspect > 0.3 && hm.sourceAspect < 4
        ? hm.sourceAspect
        : hm.width / hm.height;
    return { width: hm.width, height: hm.height, sourceAspect: aspect, values };
  } catch {
    return null;
  }
}

/**
 * Bilinearly samples a deterministic 16-bit photo heightmap at true 1:1 physical
 * scale: book-matched seamless mirror-tiling on wider walls and center-sliced
 * isotropic framing on narrower walls so carved reliefs NEVER distort.
 */
function sampleDecodedHeightmap(hm: DecodedHeightmap, u: number, v: number, wallAspect: number, fitBounds = false): number {
  const tileAspect = Math.max(0.65, Math.min(2.2, hm.sourceAspect));
  let uSample: number;
  if (fitBounds) {
    uSample = u;
  } else if (wallAspect > tileAspect * 1.15) {
    uSample = triWrap01((u * wallAspect) / tileAspect);
  } else if (wallAspect < tileAspect * 0.9) {
    const uSpan = Math.max(0.35, wallAspect / tileAspect);
    uSample = Math.max(0, Math.min(1, 0.5 + (u - 0.5) * uSpan));
  } else {
    uSample = Math.max(0, Math.min(1, u));
  }
  // v = 0 is floor (bottom of photo row H-1), v = 1 is ceiling (top of photo row 0)
  const vSample = Math.max(0, Math.min(1, 1 - v));

  const fx = uSample * (hm.width - 1);
  const fy = vSample * (hm.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(hm.width - 1, x0 + 1);
  const y1 = Math.min(hm.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const v00 = hm.values[y0 * hm.width + x0]!;
  const v10 = hm.values[y0 * hm.width + x1]!;
  const v01 = hm.values[y1 * hm.width + x0]!;
  const v11 = hm.values[y1 * hm.width + x1]!;
  const top = v00 + (v10 - v00) * tx;
  const bot = v01 + (v11 - v01) * tx;
  return top + (bot - top) * ty;
}

/**
 * C1-continuous asymmetric sculpted plaster ribbon profile (0..1):
 * climbs crisply along a 16%-wide rounded sculptural bevel ledge, then sweeps
 * smoothly across a concave hand-carved trough into the next shadow crease.
 */
function sculptedRibbon01(phase: number): number {
  const s = (((phase / (Math.PI * 2)) % 1) + 1) % 1;
  const bevel = 0.16;
  if (s < bevel) {
    const t = s / bevel;
    return t * t * (3 - 2 * t);
  }
  const t = (s - bevel) / (1 - bevel);
  return Math.pow(1 - t, 1.42);
}

function evalBasReliefSample(
  u: number,
  v: number,
  aspect: number,
  spec: BasReliefDisplacementSpec,
  decodedHm?: DecodedHeightmap | null,
): { heightM: number; h01: number } {
  const ampM = Math.max(0.036, Math.min(0.095, spec.reliefDepthMm / 1000));
  if (decodedHm) {
    const h01 = Math.max(0, Math.min(1, sampleDecodedHeightmap(decodedHm, u, v, aspect, !!spec.bounds)));
    return { heightM: h01 * ampM, h01 };
  }
  const freq = Math.max(1.8, Math.min(7.5, spec.waveFrequency));
  const rad = (spec.waveAngleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const centers =
    spec.vortexCentersUV.length > 0
      ? spec.vortexCentersUV
      : [
          [0.20, 0.36],
          [0.74, 0.80],
        ];
  // Isotropic 1:1 physical scale: tile horizontally at the reference's natural aspect
  // ratio so 3D swirls & carved ribbons NEVER stretch into flattened ovals on wide walls!
  const tileAspect = Math.max(0.9, Math.min(2.2, spec.referenceAspectRatio ?? 1.25));
  const worldX = u * aspect;
  const tiled = aspect > tileAspect * 1.15;
  const uTile = tiled ? triWrap01(worldX / tileAspect) : u;
  const effAspect = tiled ? tileAspect : aspect;

  let h01 = 0.5;
  if (spec.pattern === 'organic-swirl') {
    // Domain-warped dual-vortex flow field: rotates isotropic coordinates smoothly
    // around each spiral eye so carved plaster ribbons coil & flow unbroken without
    // self-crossing blobs or center pinch singularities!
    let wx = uTile * effAspect;
    let wy = v;
    for (let i = 0; i < centers.length; i++) {
      const [cu, cv] = centers[i]!;
      const cx = cu * effAspect;
      const cy = cv;
      const dx = wx - cx;
      const dy = wy - cy;
      const r = Math.hypot(dx, dy);
      const dir = i % 2 === 0 ? 1 : -1;
      const swirlAng = dir * 2.65 * Math.exp(-r * 1.55);
      const cs = Math.cos(swirlAng);
      const sn = Math.sin(swirlAng);
      wx = cx + dx * cs - dy * sn;
      wy = cy + dx * sn + dy * cs;
    }
    // Gentle organic S-flow drift across the warped space + crisp terraced sculpted ribbons
    const flowPhase =
      (wx * cosA + wy * sinA) * freq * 3.15 +
      1.15 * Math.sin(wy * 4.2 - wx * 2.1) +
      0.45 * Math.cos(wx * 3.4 + wy * 2.8);
    const primaryRibbon = sculptedRibbon01(flowPhase);
    // Secondary subtle concentric sculptural terrace echoing the warped distance to nearest vortex
    let nearestR = 99;
    for (const [cu, cv] of centers) {
      const r = Math.hypot((uTile - cu) * effAspect, v - cv);
      if (r < nearestR) nearestR = r;
    }
    const smoothR = Math.hypot(nearestR, 0.035);
    const vortexRing = sculptedRibbon01(smoothR * freq * 4.2 + 0.5 * Math.sin(wx * 2.4));
    const vortexBlend = Math.exp(-nearestR * 2.2) * 0.34;
    h01 = primaryRibbon * (1 - vortexBlend) + vortexRing * vortexBlend;
  } else if (spec.pattern === 'dune-ripples') {
    const p1 = (worldX * cosA + v * sinA) * freq * 3.6 + 1.15 * Math.sin(v * 4.2 - worldX * 1.6);
    const p2 = (worldX * cosA - v * sinA) * freq * 1.8;
    const ridge1 = sculptedRibbon01(p1);
    const ridge2 = 0.5 + 0.5 * Math.cos(p2);
    h01 = ridge1 * 0.82 + ridge2 * 0.18;
  } else if (spec.pattern === 'geometric-facets') {
    const gx = worldX * freq * 2.2;
    const gy = v * freq * 2.2;
    const triX = 1 - 2 * Math.abs(((gx % 1) + 1) % 1 - 0.5);
    const triY = 1 - 2 * Math.abs(((gy % 1) + 1) % 1 - 0.5);
    const diag = 1 - 2 * Math.abs((((gx + gy) * 0.5) % 1 + 1) % 1 - 0.5);
    h01 = triX * 0.42 + triY * 0.38 + diag * 0.2;
  } else if (spec.pattern === 'radial-burst') {
    const [cu, cv] = centers[0]!;
    const dx = (uTile - cu) * effAspect;
    const dy = v - cv;
    const r = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const swirlRamp = (r * r) / (r * r + 0.012);
    const rings = sculptedRibbon01(r * freq * 4.8);
    const rays = 0.5 + 0.5 * Math.cos(ang * Math.round(freq * 4) * swirlRamp);
    h01 = rings * 0.72 + rays * 0.28;
  } else {
    // flowing-waves
    const p1 = (worldX * cosA + v * sinA) * freq * 3.4 + 1.35 * Math.sin(v * 4.4 + worldX * 1.6);
    const p2 = (worldX * sinA - v * cosA) * freq * 1.9 + 0.75 * Math.cos(worldX * 3.2);
    h01 = sculptedRibbon01(p1) * 0.80 + (0.5 + 0.5 * Math.sin(p2)) * 0.20;
  }

  const clamped = Math.max(0, Math.min(1, h01));
  return { heightM: clamped * ampM, h01: clamped };
}

export function bendGlbToCurvedWall(
  glbBytes: Uint8Array,
  hostWall: HostWallContextMm | null | undefined,
  skin?: ReferenceSkinOptions | null,
  basRelief?: BasReliefDisplacementSpec | null,
): CurvedWallBendResult {
  const anchor = inspectGlbBackAnchorMm(glbBytes);
  const defaultBackOffsetMm = anchor?.backOffsetMm ?? 0;
  const shouldBend = Boolean(
    hostWall && typeof hostWall.curveOffsetMm === 'number' && Math.abs(hostWall.curveOffsetMm) >= 15,
  );
  const skinImg = skin?.imageDataUrl ? decodeSkinImageDataUrl(skin.imageDataUrl) : null;
  const hasRelief = Boolean(basRelief);

  if (!shouldBend && !skinImg && !hasRelief) {
    return {
      glbBytes,
      bent: false,
      skinned: false,
      sculptedRelief: false,
      radiusMm: Infinity,
      concave: false,
      mountBackOffsetMm: defaultBackOffsetMm,
    };
  }

  const parsed = parseGlbChunks(glbBytes);
  if (!parsed || !anchor) {
    return {
      glbBytes,
      bent: false,
      skinned: false,
      sculptedRelief: false,
      radiusMm: Infinity,
      concave: false,
      mountBackOffsetMm: defaultBackOffsetMm,
    };
  }

  const { doc, binChunk } = parsed;
  const srcNodes = doc.nodes ?? [];
  const srcMeshes = doc.meshes ?? [];

  let concave = false;
  let rFaceMm = Infinity;
  let rFaceM = Infinity;
  let maxStepM = 0.08;
  if (shouldBend && hostWall) {
    const offMm = hostWall.curveOffsetMm!;
    const absOffMm = Math.abs(offMm);
    const chordMm =
      typeof hostWall.chordLengthMm === 'number' && hostWall.chordLengthMm > 50
        ? hostWall.chordLengthMm
        : Math.max(100, hostWall.wallLengthMm);
    const clampedSagMm = Math.min(absOffMm, chordMm / 2);
    const rCenterMm =
      typeof hostWall.arcRadiusMm === 'number' && hostWall.arcRadiusMm > 100
        ? hostWall.arcRadiusMm
        : (chordMm * chordMm) / (8 * clampedSagMm) + clampedSagMm / 2;

    // Match @pascal-app/core wall-curve.js convention:
    // curveOffset > 0 bows wall along -N (circle center along +N = 'front'/'interior').
    // Mounted face normal is sgn * N (+1 interior/front, -1 exterior/back).
    const sgn = hostWall.side === 'exterior' ? -1 : 1;
    concave = offMm * sgn > 0;
    const halfThickMm = Math.max(10, (hostWall.wallThicknessMm || 200) / 2);
    rFaceMm = Math.max(250, concave ? rCenterMm - halfThickMm : rCenterMm + halfThickMm);
    rFaceM = rFaceMm / 1000;
    maxStepM = Math.max(0.045, Math.min(0.095, rFaceM * 0.032));
  }

  const zMin = anchor.zMinM;
  const { xMin, xMax, yMin, yMax, zMax } = anchor.boundsM;
  const spanX = Math.max(0.05, xMax - xMin);
  const spanY = Math.max(0.05, yMax - yMin);
  const cxM = (xMin + xMax) / 2;
  const czM = (zMin + zMax) / 2;
  const [cropU0, cropV0, cropU1, cropV1] = normalizeCropUV(skin?.cropUV);
  const projMode = skin?.projection ?? 'planar-front';

  const projectSkinUv = (px: number, py: number, pz: number): [number, number] => {
    let uNorm: number;
    if (projMode === 'cylindrical') {
      // Mirrored cylindrical wrap eliminates back-seam discontinuity on round columns/tulip gates
      const ang = Math.atan2(px - cxM, pz - czM);
      uNorm = Math.abs(ang) / Math.PI;
    } else {
      uNorm = Math.max(0, Math.min(1, (px - xMin) / spanX));
    }
    const vNorm = 1 - Math.max(0, Math.min(1, (py - yMin) / spanY));
    return [cropU0 + uNorm * (cropU1 - cropU0), cropV0 + vNorm * (cropV1 - cropV0)];
  };

  interface BakedPrim {
    positions: Float32Array;
    normals: Float32Array;
    uvs?: Float32Array;
    colors?: Float32Array;
    indices: Uint16Array | Uint32Array;
    min: [number, number, number];
    max: [number, number, number];
    material?: number;
  }

  const outNodes: GltfNode[] = [];
  const outMeshes: { name?: string; primitives: GltfPrimitive[] }[] = [];
  const pendingPrims: { meshIdx: number; prim: BakedPrim }[] = [];

  const bendVertex = (v: Vertex): Vertex => {
    if (!shouldBend) return v;
    const d = v.pz - zMin;
    const theta = v.px / rFaceM;
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);

    let px: number;
    let pz: number;
    let nx: number;
    let nz: number;
    if (concave) {
      const r = Math.max(0.05, rFaceM - d);
      px = r * sinT;
      pz = zMin + (rFaceM - r * cosT);
      nx = v.nx * cosT - v.nz * sinT;
      nz = v.nx * sinT + v.nz * cosT;
    } else {
      const r = rFaceM + d;
      px = r * sinT;
      pz = zMin + (r * cosT - rFaceM);
      nx = v.nx * cosT + v.nz * sinT;
      nz = -v.nx * sinT + v.nz * cosT;
    }
    const nLen = Math.hypot(nx, v.ny, nz) || 1;
    return {
      px,
      py: v.py,
      pz,
      nx: nx / nLen,
      ny: v.ny / nLen,
      nz: nz / nLen,
      u: v.u,
      v: v.v,
    };
  };

  const bakePrimitive = (prim: GltfPrimitive, worldMat: Mat4): BakedPrim | null => {
    if (prim.mode !== undefined && prim.mode !== 4) return null;
    const posAcc = prim.attributes?.POSITION;
    if (posAcc === undefined) return null;
    const rawPos = readFloatAccessor(doc, binChunk, posAcc, 3);
    if (!rawPos || rawPos.length < 9) return null;
    const rawNorm =
      prim.attributes.NORMAL !== undefined ? readFloatAccessor(doc, binChunk, prim.attributes.NORMAL, 3) : null;
    const rawUv =
      prim.attributes.TEXCOORD_0 !== undefined ? readFloatAccessor(doc, binChunk, prim.attributes.TEXCOORD_0, 2) : null;
    const writeUvs = Boolean(skinImg || rawUv);

    const vertCount = Math.floor(rawPos.length / 3);
    const worldVerts: Vertex[] = new Array(vertCount);
    for (let i = 0; i < vertCount; i++) {
      const [px, py, pz] = transformPoint(worldMat, rawPos[i * 3]!, rawPos[i * 3 + 1]!, rawPos[i * 3 + 2]!);
      let nx = 0, ny = 0, nz = 1;
      if (rawNorm && i * 3 + 2 < rawNorm.length) {
        [nx, ny, nz] = transformNormal(worldMat, rawNorm[i * 3]!, rawNorm[i * 3 + 1]!, rawNorm[i * 3 + 2]!);
      }
      let u = 0, v = 0;
      if (skinImg) {
        [u, v] = projectSkinUv(px, py, pz);
      } else if (rawUv && i * 2 + 1 < rawUv.length) {
        u = rawUv[i * 2]!;
        v = rawUv[i * 2 + 1]!;
      }
      worldVerts[i] = { px, py, pz, nx, ny, nz, u, v };
    }

    const srcIndices =
      prim.indices !== undefined
        ? readIndexAccessor(doc, binChunk, prim.indices)
        : Array.from({ length: vertCount }, (_, i) => i);

    const subdividedTris: [Vertex, Vertex, Vertex][] = [];
    for (let i = 0; i + 2 < srcIndices.length; i += 3) {
      const i0 = srcIndices[i]!;
      const i1 = srcIndices[i + 1]!;
      const i2 = srcIndices[i + 2]!;
      let a = worldVerts[i0];
      let b = worldVerts[i1];
      let c = worldVerts[i2];
      if (!a || !b || !c) continue;

      if (!rawNorm) {
        const ux = b.px - a.px, uy = b.py - a.py, uz = b.pz - a.pz;
        const vx = c.px - a.px, vy = c.py - a.py, vz = c.pz - a.pz;
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        const cl = Math.hypot(cx, cy, cz) || 1;
        const fnx = cx / cl, fny = cy / cl, fnz = cz / cl;
        a = { ...a, nx: fnx, ny: fny, nz: fnz };
        b = { ...b, nx: fnx, ny: fny, nz: fnz };
        c = { ...c, nx: fnx, ny: fny, nz: fnz };
      }

      if (shouldBend) {
        subdivideTriAlongX(a, b, c, maxStepM, 7, subdividedTris);
      } else {
        subdividedTris.push([a, b, c]);
      }
    }

    if (subdividedTris.length === 0) return null;

    const keyMap = new Map<string, number>();
    const posList: number[] = [];
    const normList: number[] = [];
    const uvList: number[] = [];
    const idxList: number[] = [];
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

    const pushVert = (orig: Vertex): number => {
      const bv = bendVertex(orig);
      const uvKey = writeUvs ? `|${Math.round(bv.u * 4000)},${Math.round(bv.v * 4000)}` : '';
      const key = `${Math.round(bv.px * 20000)},${Math.round(bv.py * 20000)},${Math.round(bv.pz * 20000)}|${Math.round(bv.nx * 500)},${Math.round(bv.ny * 500)},${Math.round(bv.nz * 500)}${uvKey}`;
      const existing = keyMap.get(key);
      if (existing !== undefined) return existing;
      const idx = posList.length / 3;
      keyMap.set(key, idx);
      posList.push(bv.px, bv.py, bv.pz);
      normList.push(bv.nx, bv.ny, bv.nz);
      if (writeUvs) uvList.push(bv.u, bv.v);
      if (bv.px < min[0]) min[0] = bv.px;
      if (bv.py < min[1]) min[1] = bv.py;
      if (bv.pz < min[2]) min[2] = bv.pz;
      if (bv.px > max[0]) max[0] = bv.px;
      if (bv.py > max[1]) max[1] = bv.py;
      if (bv.pz > max[2]) max[2] = bv.pz;
      return idx;
    };

    for (const [ta, tb, tc] of subdividedTris) {
      idxList.push(pushVert(ta), pushVert(tb), pushVert(tc));
    }

    const numVerts = posList.length / 3;
    const indices = numVerts > 65535 ? new Uint32Array(idxList) : new Uint16Array(idxList);
    return {
      positions: new Float32Array(posList),
      normals: new Float32Array(normList),
      uvs: writeUvs ? new Float32Array(uvList) : undefined,
      indices,
      min,
      max,
      material: prim.material ?? (skinImg ? 0 : undefined),
    };
  };

  let sculptedReliefApplied = false;
  const decodedReliefHm = decodeBasReliefHeightmap(basRelief);

  /**
   * Replaces a flat `relief_panel_*` box with a true watertight high-resolution
   * 3D sculpted relief mesh whose front surface is physically displaced in real
   * Z heightfield depth with exact smooth analytical normals (and bends cleanly
   * onto curved walls via `bendVertex`).
   */
  const bakeSculptedReliefPanel = (
    prim: GltfPrimitive,
    worldMat: Mat4,
    reliefSpec: BasReliefDisplacementSpec,
  ): BakedPrim | null => {
    const posAcc = prim.attributes?.POSITION;
    if (posAcc === undefined) return null;
    const rawPos = readFloatAccessor(doc, binChunk, posAcc, 3);
    if (!rawPos || rawPos.length < 9) return null;

    let px0 = Infinity, px1 = -Infinity;
    let py0 = Infinity, py1 = -Infinity;
    let pz0 = Infinity, pz1 = -Infinity;
    for (let i = 0; i < rawPos.length; i += 3) {
      const [wx, wy, wz] = transformPoint(worldMat, rawPos[i]!, rawPos[i + 1]!, rawPos[i + 2]!);
      if (wx < px0) px0 = wx;
      if (wx > px1) px1 = wx;
      if (wy < py0) py0 = wy;
      if (wy > py1) py1 = wy;
      if (wz < pz0) pz0 = wz;
      if (wz > pz1) pz1 = wz;
    }
    const pw = px1 - px0;
    const ph = py1 - py0;
    if (pw < 0.075 || ph < 0.075) return null;

    // Use one frame across all panels, including pieces split by wall openings.
    // Canvas Y grows downward while wall Y grows upward.
    const b = reliefSpec.bounds;
    // Bounds refer to the developed wall, even if the only mesh is a small
    // floating relief. Using its own extents would crop the relief twice.
    const wallWidth = hostWall ? hostWall.wallLengthMm / 1000 : spanX;
    const wallHeight = hostWall ? hostWall.wallHeightMm / 1000 : spanY;
    const originX = b ? (hostWall ? -wallWidth / 2 : xMin) + b.left * wallWidth : xMin;
    const originY = b ? (hostWall ? 0 : yMin) + (1 - b.bottom) * wallHeight : yMin;
    const widthM = b ? Math.max(1e-6, b.right - b.left) * wallWidth : spanX;
    const heightM = b ? Math.max(1e-6, b.bottom - b.top) * wallHeight : spanY;
    const aspect = widthM / heightM;
    // Ultra-crisp ~18mm grid when sampling exact Depth Anything V2 photo heightmap, ~22mm procedural
    const stepM = decodedReliefHm ? 0.018 : 0.022;
    const nx = Math.max(decodedReliefHm ? 28 : 24, Math.min(decodedReliefHm ? 76 : 68, Math.round(pw / stepM)));
    const ny = Math.max(decodedReliefHm ? 48 : 44, Math.min(decodedReliefHm ? 136 : 124, Math.round(ph / stepM)));
    const epsU = decodedReliefHm ? 0.0024 : 0.0018;
    const epsV = decodedReliefHm ? 0.0024 : 0.0018;

    const evalPoint = (ix: number, iy: number): Vertex & { ao: number } => {
      const tx = ix / nx;
      const ty = iy / ny;
      const x = px0 + tx * pw;
      const y = py0 + ty * ph;
      const u = Math.max(0, Math.min(1, (x - originX) / widthM));
      const v = Math.max(0, Math.min(1, (y - originY) / heightM));
      const cSample = evalBasReliefSample(u, v, aspect, reliefSpec, decodedReliefHm);
      const hC = cSample.heightM;
      const hR = evalBasReliefSample(Math.min(1, u + epsU), v, aspect, reliefSpec, decodedReliefHm).heightM;
      const hL = evalBasReliefSample(Math.max(0, u - epsU), v, aspect, reliefSpec, decodedReliefHm).heightM;
      const hU = evalBasReliefSample(u, Math.min(1, v + epsV), aspect, reliefSpec, decodedReliefHm).heightM;
      const hD = evalBasReliefSample(u, Math.max(0, v - epsV), aspect, reliefSpec, decodedReliefHm).heightM;
      const dhdx = (hR - hL) / (Math.max(1e-4, Math.min(1, u + epsU) - Math.max(0, u - epsU)) * widthM);
      const dhdy = (hU - hD) / (Math.max(1e-4, Math.min(1, v + epsV) - Math.max(0, v - epsV)) * heightM);
      const nLen = Math.hypot(-dhdx, -dhdy, 1) || 1;
      const [su, sv] = skinImg ? projectSkinUv(x, y, pz1 + hC) : [u, 1 - v];
      // Deterministic linear-space crevice AO: deep carved troughs stay softly shadowed, crests stay crisp warm plaster
      const ao = 0.58 + 0.42 * Math.pow(cSample.h01, 0.78);
      return {
        px: x,
        py: y,
        pz: pz1 + hC,
        nx: -dhdx / nLen,
        ny: -dhdy / nLen,
        nz: 1 / nLen,
        u: su,
        v: sv,
        ao,
      };
    };

    const posList: number[] = [];
    const normList: number[] = [];
    const uvList: number[] = [];
    const colorList: number[] = [];
    const idxList: number[] = [];
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const writeUvs = Boolean(skinImg);
    const writeColors = !skinImg;

    const pushRawVert = (orig: Vertex, ao = 0.92): number => {
      const bv = bendVertex(orig);
      const idx = posList.length / 3;
      posList.push(bv.px, bv.py, bv.pz);
      normList.push(bv.nx, bv.ny, bv.nz);
      if (writeUvs) uvList.push(bv.u, bv.v);
      if (writeColors) colorList.push(ao, ao * 0.992, ao * 0.978);
      if (bv.px < min[0]) min[0] = bv.px;
      if (bv.py < min[1]) min[1] = bv.py;
      if (bv.pz < min[2]) min[2] = bv.pz;
      if (bv.px > max[0]) max[0] = bv.px;
      if (bv.py > max[1]) max[1] = bv.py;
      if (bv.pz > max[2]) max[2] = bv.pz;
      return idx;
    };

    // 1. Sculpted front face grid (CCW outward +Z)
    const frontGrid: number[][] = [];
    const frontRaw: (Vertex & { ao: number })[][] = [];
    for (let iy = 0; iy <= ny; iy++) {
      const rowIdx: number[] = [];
      const rowV: (Vertex & { ao: number })[] = [];
      for (let ix = 0; ix <= nx; ix++) {
        const vt = evalPoint(ix, iy);
        rowV.push(vt);
        rowIdx.push(pushRawVert(vt, vt.ao));
      }
      frontGrid.push(rowIdx);
      frontRaw.push(rowV);
    }
    for (let iy = 0; iy < ny; iy++) {
      for (let ix = 0; ix < nx; ix++) {
        const i00 = frontGrid[iy]![ix]!;
        const i10 = frontGrid[iy]![ix + 1]!;
        const i11 = frontGrid[iy + 1]![ix + 1]!;
        const i01 = frontGrid[iy + 1]![ix]!;
        idxList.push(i00, i10, i11, i00, i11, i01);
      }
    }

    // 2. Closed perimeter skirt walls following the exact sculpted edge contour
    const addQuad = (a: Vertex, b: Vertex, c: Vertex, d: Vertex, fnx: number, fny: number, fnz: number) => {
      const ia = pushRawVert({ ...a, nx: fnx, ny: fny, nz: fnz });
      const ib = pushRawVert({ ...b, nx: fnx, ny: fny, nz: fnz });
      const ic = pushRawVert({ ...c, nx: fnx, ny: fny, nz: fnz });
      const id = pushRawVert({ ...d, nx: fnx, ny: fny, nz: fnz });
      idxList.push(ia, ib, ic, ia, ic, id);
    };
    const backOf = (v: Vertex): Vertex => ({ ...v, pz: pz0 });

    // Bottom edge (iy = 0, normal -Y)
    for (let ix = 0; ix < nx; ix++) {
      const f0 = frontRaw[0]![ix]!;
      const f1 = frontRaw[0]![ix + 1]!;
      addQuad(backOf(f0), backOf(f1), f1, f0, 0, -1, 0);
    }
    // Top edge (iy = ny, normal +Y)
    for (let ix = 0; ix < nx; ix++) {
      const f0 = frontRaw[ny]![ix]!;
      const f1 = frontRaw[ny]![ix + 1]!;
      addQuad(f0, f1, backOf(f1), backOf(f0), 0, 1, 0);
    }
    // Left edge (ix = 0, normal -X)
    for (let iy = 0; iy < ny; iy++) {
      const f0 = frontRaw[iy]![0]!;
      const f1 = frontRaw[iy + 1]![0]!;
      addQuad(backOf(f1), backOf(f0), f0, f1, -1, 0, 0);
    }
    // Right edge (ix = nx, normal +X)
    for (let iy = 0; iy < ny; iy++) {
      const f0 = frontRaw[iy]![nx]!;
      const f1 = frontRaw[iy + 1]![nx]!;
      addQuad(f1, f0, backOf(f0), backOf(f1), 1, 0, 0);
    }
    // Back face (segmented along X so curved walls bend smoothly)
    for (let ix = 0; ix < nx; ix++) {
      const b00 = backOf(frontRaw[0]![ix]!);
      const b10 = backOf(frontRaw[0]![ix + 1]!);
      const b11 = backOf(frontRaw[ny]![ix + 1]!);
      const b01 = backOf(frontRaw[ny]![ix]!);
      addQuad(b10, b00, b01, b11, 0, 0, -1);
    }

    sculptedReliefApplied = true;
    const numVerts = posList.length / 3;
    const indices = numVerts > 65535 ? new Uint32Array(idxList) : new Uint16Array(idxList);
    return {
      positions: new Float32Array(posList),
      normals: new Float32Array(normList),
      uvs: writeUvs ? new Float32Array(uvList) : undefined,
      colors: writeColors ? new Float32Array(colorList) : undefined,
      indices,
      min,
      max,
      material: prim.material ?? (skinImg ? 0 : undefined),
    };
  };

  const rebuildNode = (srcNodeIdx: number, parentMat: Mat4): number | null => {
    const srcNode = srcNodes[srcNodeIdx];
    if (!srcNode) return null;
    const localMat: Mat4 =
      Array.isArray(srcNode.matrix) && srcNode.matrix.length === 16
        ? (srcNode.matrix as Mat4)
        : mat4FromTrs(srcNode.translation, srcNode.rotation, srcNode.scale);
    const worldMat = mat4Mul(parentMat, localMat);

    const outNode: GltfNode = {};
    if (srcNode.name) outNode.name = srcNode.name;

    if (srcNode.mesh !== undefined && srcMeshes[srcNode.mesh]) {
      const srcMesh = srcMeshes[srcNode.mesh]!;
      const isReliefPanel = Boolean(basRelief && /^relief_panel_/i.test(srcNode.name ?? srcMesh.name ?? ''));
      const meshPrims: BakedPrim[] = [];
      for (const pr of srcMesh.primitives) {
        const baked = isReliefPanel && basRelief ? bakeSculptedReliefPanel(pr, worldMat, basRelief) : bakePrimitive(pr, worldMat);
        if (baked) meshPrims.push(baked);
      }
      if (meshPrims.length > 0) {
        const meshIdx = outMeshes.length;
        outMeshes.push({ name: srcNode.name ?? srcMesh.name, primitives: [] });
        for (const bp of meshPrims) {
          pendingPrims.push({ meshIdx, prim: bp });
        }
        outNode.mesh = meshIdx;
      }
    }

    const childIndices: number[] = [];
    for (const c of srcNode.children ?? []) {
      const rebuilt = rebuildNode(c, worldMat);
      if (rebuilt !== null) childIndices.push(rebuilt);
    }
    if (childIndices.length > 0) outNode.children = childIndices;
    if (outNode.mesh === undefined && !outNode.children) return null;

    const myIdx = outNodes.length;
    outNodes.push(outNode);
    return myIdx;
  };

  const activeScene = doc.scenes?.[doc.scene ?? 0];
  const srcRoots = activeScene?.nodes ?? srcNodes.map((_, i) => i);
  const outRoots: number[] = [];
  for (const r of srcRoots) {
    const idx = rebuildNode(r, mat4Identity());
    if (idx !== null) outRoots.push(idx);
  }

  if (pendingPrims.length === 0 || outRoots.length === 0) {
    return {
      glbBytes,
      bent: false,
      skinned: false,
      sculptedRelief: false,
      radiusMm: Infinity,
      concave: false,
      mountBackOffsetMm: defaultBackOffsetMm,
    };
  }

  // Pack binary buffer views and accessors cleanly (4-byte aligned)
  const chunks: Uint8Array[] = [];
  const bufferViews: GltfBufferView[] = [];
  const accessors: GltfAccessor[] = [];
  let byteCursor = 0;

  const appendView = (raw: Uint8Array, target?: number): number => {
    const viewIdx = bufferViews.length;
    const padded = pad4(raw.byteLength);
    bufferViews.push({
      buffer: 0,
      byteOffset: byteCursor,
      byteLength: raw.byteLength,
      ...(target !== undefined ? { target } : {}),
    });
    chunks.push(raw);
    if (padded > raw.byteLength) {
      chunks.push(new Uint8Array(padded - raw.byteLength));
    }
    byteCursor += padded;
    return viewIdx;
  };

  for (const { meshIdx, prim } of pendingPrims) {
    const posRaw = new Uint8Array(prim.positions.buffer, prim.positions.byteOffset, prim.positions.byteLength);
    const normRaw = new Uint8Array(prim.normals.buffer, prim.normals.byteOffset, prim.normals.byteLength);
    const idxRaw = new Uint8Array(prim.indices.buffer, prim.indices.byteOffset, prim.indices.byteLength);

    const posView = appendView(posRaw, 34962);
    const normView = appendView(normRaw, 34962);
    const idxView = appendView(idxRaw, 34963);

    const vertCount = prim.positions.length / 3;
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posView,
      componentType: 5126,
      count: vertCount,
      type: 'VEC3',
      min: prim.min,
      max: prim.max,
    });
    const normAcc = accessors.length;
    accessors.push({
      bufferView: normView,
      componentType: 5126,
      count: vertCount,
      type: 'VEC3',
    });

    const attributes: Record<string, number> = {
      POSITION: posAcc,
      NORMAL: normAcc,
    };

    if (prim.uvs) {
      const uvRaw = new Uint8Array(prim.uvs.buffer, prim.uvs.byteOffset, prim.uvs.byteLength);
      const uvView = appendView(uvRaw, 34962);
      const uvAcc = accessors.length;
      accessors.push({
        bufferView: uvView,
        componentType: 5126,
        count: vertCount,
        type: 'VEC2',
      });
      attributes.TEXCOORD_0 = uvAcc;
    }

    if (prim.colors) {
      const colRaw = new Uint8Array(prim.colors.buffer, prim.colors.byteOffset, prim.colors.byteLength);
      const colView = appendView(colRaw, 34962);
      const colAcc = accessors.length;
      accessors.push({
        bufferView: colView,
        componentType: 5126,
        count: vertCount,
        type: 'VEC3',
      });
      attributes.COLOR_0 = colAcc;
    }

    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxView,
      componentType: prim.indices instanceof Uint32Array ? 5125 : 5123,
      count: prim.indices.length,
      type: 'SCALAR',
    });

    const gltfPrim: GltfPrimitive = {
      attributes,
      indices: idxAcc,
      mode: 4,
    };
    if (prim.material !== undefined) gltfPrim.material = prim.material;
    outMeshes[meshIdx]!.primitives.push(gltfPrim);
  }

  // Embed reference photo image buffer view + sampler + texture when photo-skinning is active
  let skinTextureIdx: number | undefined;
  let images: GltfDoc['images'];
  let samplers: GltfDoc['samplers'];
  let textures: GltfDoc['textures'];
  if (skinImg) {
    const imgView = appendView(skinImg.bytes);
    images = [{ bufferView: imgView, mimeType: skinImg.mimeType, name: 'reference_skin' }];
    samplers = [{ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }];
    textures = [{ sampler: 0, source: 0 }];
    skinTextureIdx = 0;
  }

  const enhancedMaterials = enhanceMaterialDefs(doc.materials, skinTextureIdx);
  const outDoc: GltfDoc = {
    asset: { version: '2.0', generator: 'design-build-sculta-wall-bend' },
    scene: 0,
    scenes: [{ nodes: outRoots }],
    nodes: outNodes,
    meshes: outMeshes,
    ...(enhancedMaterials && enhancedMaterials.length > 0 ? { materials: enhancedMaterials } : {}),
    ...(textures ? { textures } : {}),
    ...(images ? { images } : {}),
    ...(samplers ? { samplers } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteCursor }],
  };

  const jsonBytesRaw = new TextEncoder().encode(JSON.stringify(outDoc));
  const jsonPaddedLen = pad4(jsonBytesRaw.byteLength);
  const binPaddedLen = pad4(byteCursor);
  const totalLen = 12 + 8 + jsonPaddedLen + 8 + binPaddedLen;

  const out = new Uint8Array(totalLen);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, 0x46546c67, true); // "glTF"
  outView.setUint32(4, 2, true);
  outView.setUint32(8, totalLen, true);

  // JSON chunk (padded with ASCII space 0x20 per glTF 2.0 spec)
  outView.setUint32(12, jsonPaddedLen, true);
  outView.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytesRaw, 20);
  for (let i = jsonBytesRaw.byteLength; i < jsonPaddedLen; i++) out[20 + i] = 0x20;

  // BIN chunk
  const binHeaderOffset = 20 + jsonPaddedLen;
  outView.setUint32(binHeaderOffset, binPaddedLen, true);
  outView.setUint32(binHeaderOffset + 4, 0x004e4942, true);
  let writePos = binHeaderOffset + 8;
  for (const ch of chunks) {
    out.set(ch, writePos);
    writePos += ch.byteLength;
  }

  return {
    glbBytes: out,
    bent: shouldBend,
    skinned: Boolean(skinImg),
    sculptedRelief: sculptedReliefApplied,
    radiusMm: shouldBend ? Math.round(rFaceMm) : Infinity,
    concave,
    mountBackOffsetMm: Math.round(-zMin * 1000),
  };
}

/**
 * Marks wall-spanning fabrication parts (`X-span >= 220 mm`) as curved-bent to the
 * host wall's mounted-face radius while preserving exact developed-arc saw cut lengths.
 */
export function annotateManifestForCurvedWall(
  manifest: FabricationAssemblyManifest,
  radiusMm: number,
  concave: boolean,
): void {
  const rRounded = Math.round(radiusMm);
  const sideLabel = concave ? 'Concave' : 'Convex';
  const noteText = `Conform to curved wall R=${rRounded} mm (${sideLabel.toLowerCase()})`;
  for (const part of manifest.parts) {
    const xSpanMm = Math.abs((part.bboxMaxMm?.[0] ?? 0) - (part.bboxMinMm?.[0] ?? 0));
    if (xSpanMm < 220) continue;
    part.isCurved = true;
    if (!part.cncOps.some((op) => op.kind === 'curved' && op.radiusMm === rRounded)) {
      part.cncOps.push({
        kind: 'curved',
        label: `Curved R${rRounded}mm (${sideLabel})`,
        radiusMm: rRounded,
      });
    }
    part.notes = part.notes ? `${part.notes}; ${noteText}` : noteText;
  }
}


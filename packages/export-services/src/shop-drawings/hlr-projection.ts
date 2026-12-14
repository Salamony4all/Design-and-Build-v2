// packages/export-services/src/shop-drawings/hlr-projection.ts
// Pure-TypeScript zero-dependency glTF 2.0 (.glb) binary reader, 2D orthographic
// Hidden-Line Removal (HLR) projector, and exact triangle-plane cross-section
// slicer for generating millimeter-accurate CAD shop drawing entities.

import type {
  AssemblyProjectedViews,
  FabricationPartSpec,
  ProjectedCutLoop2D,
  ProjectedEdge2D,
  ProjectedPartAnchor2D,
} from './fabrication-types';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PartTriangleMeshMm {
  name: string;
  group: string;
  materialName: string;
  /** Vertices in Z-up assembly millimetres (X right, Y depth, Z height). */
  verts: Vec3[];
  /** Triangle vertex index triples. */
  tris: [number, number, number][];
}

// ------------------------------------------------------------------ Minimal Matrix4 / Quat math

type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

function mat4Identity(): Mat4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

/** Column-major 4x4 multiplication (glTF convention): out = a * b. */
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

// ------------------------------------------------------------------ Pure-TS glTF 2.0 (.glb) Reader

interface GltfAccessor {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  count: number;
  type: string;
}

interface GltfBufferView {
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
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

interface GltfDoc {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: GltfNode[];
  meshes?: {
    name?: string;
    primitives: {
      attributes: Record<string, number>;
      indices?: number;
      material?: number;
      mode?: number;
    }[];
  }[];
  materials?: { name?: string }[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
}

/**
 * Parses a glTF 2.0 binary (`.glb`) buffer into named Z-up millimeter triangle
 * meshes preserving node hierarchy group paths and material names.
 */
export function parseGlbMeshesMm(glbBytes: Uint8Array): PartTriangleMeshMm[] {
  if (!glbBytes || glbBytes.byteLength < 20) return [];
  const view = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== 0x46546c67) return []; // "glTF"

  let offset = 12;
  let jsonChunk: Uint8Array | null = null;
  let binChunk: Uint8Array | null = null;
  while (offset + 8 <= glbBytes.byteLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = Math.min(glbBytes.byteLength, start + chunkLen);
    if (chunkType === 0x4e4f534a) {
      jsonChunk = glbBytes.subarray(start, end);
    } else if (chunkType === 0x004e4942) {
      binChunk = glbBytes.subarray(start, end);
    }
    offset = start + chunkLen;
  }
  if (!jsonChunk || !binChunk) return [];

  let doc: GltfDoc;
  try {
    doc = JSON.parse(new TextDecoder('utf-8').decode(jsonChunk)) as GltfDoc;
  } catch {
    return [];
  }

  const binView = new DataView(binChunk.buffer, binChunk.byteOffset, binChunk.byteLength);
  const accessors = doc.accessors ?? [];
  const bufferViews = doc.bufferViews ?? [];
  const meshes = doc.meshes ?? [];
  const nodes = doc.nodes ?? [];
  const materials = doc.materials ?? [];

  const readVec3Positions = (accIdx: number): [number, number, number][] => {
    const acc = accessors[accIdx];
    if (!acc || acc.bufferView === undefined || acc.componentType !== 5126) return [];
    const bv = bufferViews[acc.bufferView];
    if (!bv) return [];
    const stride = bv.byteStride && bv.byteStride >= 12 ? bv.byteStride : 12;
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const out: [number, number, number][] = [];
    for (let i = 0; i < acc.count; i++) {
      const o = base + i * stride;
      if (o + 12 > binChunk.byteLength) break;
      out.push([
        binView.getFloat32(o, true),
        binView.getFloat32(o + 4, true),
        binView.getFloat32(o + 8, true),
      ]);
    }
    return out;
  };

  const readIndices = (accIdx: number): number[] => {
    const acc = accessors[accIdx];
    if (!acc || acc.bufferView === undefined) return [];
    const bv = bufferViews[acc.bufferView];
    if (!bv) return [];
    const base = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const out: number[] = [];
    const compSize = acc.componentType === 5125 ? 4 : acc.componentType === 5123 ? 2 : acc.componentType === 5121 ? 1 : 0;
    if (!compSize) return [];
    const stride = bv.byteStride && bv.byteStride >= compSize ? bv.byteStride : compSize;
    for (let i = 0; i < acc.count; i++) {
      const o = base + i * stride;
      if (o + compSize > binChunk.byteLength) break;
      if (acc.componentType === 5125) out.push(binView.getUint32(o, true));
      else if (acc.componentType === 5123) out.push(binView.getUint16(o, true));
      else out.push(binView.getUint8(o));
    }
    return out;
  };

  const results: PartTriangleMeshMm[] = [];

  const visit = (nodeIdx: number, parentMat: Mat4, groupPath: string[]) => {
    const node = nodes[nodeIdx];
    if (!node) return;
    const localMat: Mat4 =
      Array.isArray(node.matrix) && node.matrix.length === 16
        ? (node.matrix as Mat4)
        : mat4FromTrs(node.translation, node.rotation, node.scale);
    const worldMat = mat4Mul(parentMat, localMat);
    const nodeName = node.name?.trim() || `node_${nodeIdx}`;

    if (node.mesh !== undefined && meshes[node.mesh]) {
      const mesh = meshes[node.mesh]!;
      const verts: Vec3[] = [];
      const tris: [number, number, number][] = [];
      let primaryMat = 'DEFAULT';
      for (const prim of mesh.primitives) {
        if (prim.mode !== undefined && prim.mode !== 4) continue; // TRIANGLES only
        const posAcc = prim.attributes?.POSITION;
        if (posAcc === undefined) continue;
        if (prim.material !== undefined && materials[prim.material]?.name) {
          primaryMat = materials[prim.material]!.name!;
        }
        const rawPos = readVec3Positions(posAcc);
        const vertBase = verts.length;
        for (const [gx, gy, gz] of rawPos) {
          const [wx, wy, wz] = transformPoint(worldMat, gx, gy, gz);
          // Convert glTF Y-up metres -> CAD Z-up millimetres
          verts.push({ x: wx * 1000, y: -wz * 1000, z: wy * 1000 });
        }
        if (prim.indices !== undefined) {
          const idx = readIndices(prim.indices);
          for (let i = 0; i + 2 < idx.length; i += 3) {
            tris.push([vertBase + idx[i]!, vertBase + idx[i + 1]!, vertBase + idx[i + 2]!]);
          }
        } else {
          for (let i = 0; i + 2 < rawPos.length; i += 3) {
            tris.push([vertBase + i, vertBase + i + 1, vertBase + i + 2]);
          }
        }
      }
      if (verts.length >= 3 && tris.length >= 1) {
        results.push({
          name: nodeName,
          group: groupPath.join('/'),
          materialName: primaryMat,
          verts,
          tris,
        });
      }
    }

    const nextGroup = node.mesh === undefined ? [...groupPath, nodeName] : groupPath;
    for (const childIdx of node.children ?? []) {
      visit(childIdx, worldMat, nextGroup);
    }
  };

  const activeScene = doc.scenes?.[doc.scene ?? 0];
  const rootNodes = activeScene?.nodes ?? nodes.map((_, i) => i);
  for (const rootIdx of rootNodes) {
    visit(rootIdx, mat4Identity(), []);
  }
  return results;
}

/** Creates an axis-aligned box triangle mesh in Z-up millimetres (used by parametric fallback). */
export function makeBoxPartMeshMm(
  name: string,
  group: string,
  materialName: string,
  minMm: [number, number, number],
  maxMm: [number, number, number],
): PartTriangleMeshMm {
  const [x0, y0, z0] = minMm;
  const [x1, y1, z1] = maxMm;
  const verts: Vec3[] = [
    { x: x0, y: y0, z: z0 }, // 0
    { x: x1, y: y0, z: z0 }, // 1
    { x: x1, y: y1, z: z0 }, // 2
    { x: x0, y: y1, z: z0 }, // 3
    { x: x0, y: y0, z: z1 }, // 4
    { x: x1, y: y0, z: z1 }, // 5
    { x: x1, y: y1, z: z1 }, // 6
    { x: x0, y: y1, z: z1 }, // 7
  ];
  const tris: [number, number, number][] = [
    // bottom (-Z)
    [0, 2, 1], [0, 3, 2],
    // top (+Z)
    [4, 5, 6], [4, 6, 7],
    // front (-Y)
    [0, 1, 5], [0, 5, 4],
    // back (+Y)
    [2, 3, 7], [2, 7, 6],
    // left (-X)
    [0, 4, 7], [0, 7, 3],
    // right (+X)
    [1, 2, 6], [1, 6, 5],
  ];
  return { name, group, materialName, verts, tris };
}

// ------------------------------------------------------------------ Vector & Triangle Utilities

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function cross3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
}
function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function norm3(a: Vec3): Vec3 {
  const l = Math.hypot(a.x, a.y, a.z);
  return l > 1e-9 ? { x: a.x / l, y: a.y / l, z: a.z / l } : { x: 0, y: 0, z: 1 };
}

interface OrthoBasis {
  /** Horizontal paper axis (+U). */
  right: Vec3;
  /** Vertical paper axis (+V). */
  up: Vec3;
  /** Direction looking INTO the scene (increasing depth = further from camera). */
  fwd: Vec3;
}

const BASIS_PLAN: OrthoBasis = {
  right: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  fwd: { x: 0, y: 0, z: -1 },
};

const BASIS_FRONT: OrthoBasis = {
  right: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 0, z: 1 },
  fwd: { x: 0, y: 1, z: 0 },
};

const BASIS_SIDE: OrthoBasis = {
  right: { x: 0, y: 1, z: 0 },
  up: { x: 0, y: 0, z: 1 },
  fwd: { x: -1, y: 0, z: 0 },
};

interface ProjTri2D {
  u0: number; v0: number; d0: number;
  u1: number; v1: number; d1: number;
  u2: number; v2: number; d2: number;
  minU: number; maxU: number;
  minV: number; maxV: number;
  minD: number;
  invDenom: number;
}

function pointDepthInTri(u: number, v: number, t: ProjTri2D): number | null {
  if (u < t.minU - 0.05 || u > t.maxU + 0.05 || v < t.minV - 0.05 || v > t.maxV + 0.05) return null;
  const v0u = t.u2 - t.u0, v0v = t.v2 - t.v0;
  const v1u = t.u1 - t.u0, v1v = t.v1 - t.v0;
  const v2u = u - t.u0, v2v = v - t.v0;
  const a = (v2u * v1v - v2v * v1u) * t.invDenom;
  const b = (v0u * v2v - v0v * v2u) * t.invDenom;
  const c = 1 - a - b;
  if (a < -1e-4 || b < -1e-4 || c < -1e-4) return null;
  return c * t.d0 + b * t.d1 + a * t.d2;
}

interface FeatureEdge3D {
  a: Vec3;
  b: Vec3;
  partTag?: string;
}

function extractPartFeatureEdges(
  mesh: PartTriangleMeshMm,
  basis: OrthoBasis,
  partTag?: string,
): FeatureEdge3D[] {
  // Quantize vertices to 0.25 mm so UV-split vertices weld cleanly for dihedral detection.
  const qKey = (p: Vec3) => `${Math.round(p.x * 4)},${Math.round(p.y * 4)},${Math.round(p.z * 4)}`;
  const weldMap = new Map<string, number>();
  const welded: Vec3[] = [];
  const remap: number[] = new Array(mesh.verts.length);
  for (let i = 0; i < mesh.verts.length; i++) {
    const p = mesh.verts[i]!;
    const k = qKey(p);
    let idx = weldMap.get(k);
    if (idx === undefined) {
      idx = welded.length;
      weldMap.set(k, idx);
      welded.push(p);
    }
    remap[i] = idx;
  }

  const edgeAdj = new Map<string, { u: number; v: number; normals: Vec3[] }>();
  for (const [i0, i1, i2] of mesh.tris) {
    const a = remap[i0]!, b = remap[i1]!, c = remap[i2]!;
    if (a === b || b === c || a === c) continue;
    const va = welded[a]!, vb = welded[b]!, vc = welded[c]!;
    const cr = cross3(sub3(vb, va), sub3(vc, va));
    if (Math.hypot(cr.x, cr.y, cr.z) < 1e-4) continue;
    const n = norm3(cr);
    const pairs: [number, number][] = [[a, b], [b, c], [c, a]];
    for (const [p, q] of pairs) {
      const lo = p < q ? p : q;
      const hi = p < q ? q : p;
      const ek = `${lo}:${hi}`;
      let rec = edgeAdj.get(ek);
      if (!rec) {
        rec = { u: lo, v: hi, normals: [] };
        edgeAdj.set(ek, rec);
      }
      rec.normals.push(n);
    }
  }

  const cosCrease = Math.cos((22 * Math.PI) / 180);
  const out: FeatureEdge3D[] = [];
  for (const rec of edgeAdj.values()) {
    const a = welded[rec.u]!;
    const b = welded[rec.v]!;
    if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) < 1.0) continue;
    if (rec.normals.length !== 2) {
      out.push({ a, b, partTag });
      continue;
    }
    const n1 = rec.normals[0]!;
    const n2 = rec.normals[1]!;
    const isCrease = dot3(n1, n2) < cosCrease;
    const f1 = dot3(n1, basis.fwd);
    const f2 = dot3(n2, basis.fwd);
    const isSilhouette = (f1 > 1e-4 && f2 <= 1e-4) || (f2 > 1e-4 && f1 <= 1e-4);
    if (isCrease || isSilhouette) {
      out.push({ a, b, partTag });
    }
  }
  return out;
}

/**
 * Projects a collection of Z-up millimeter meshes onto an orthographic view with
 * 2D depth-tested Hidden-Line Removal (splitting edges into visible & hidden runs).
 */
export function projectMeshesHlr(
  meshes: readonly PartTriangleMeshMm[],
  basis: OrthoBasis,
  partTagByName?: ReadonlyMap<string, string>,
  opts: { maxEdges?: number } = {},
): { edges: ProjectedEdge2D[]; minU: number; minV: number; maxU: number; maxV: number } {
  const maxEdges = opts.maxEdges ?? 3600;
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  const projTris: ProjTri2D[] = [];
  const rawEdges: FeatureEdge3D[] = [];
  // Fair per-mesh edge budget so one dense sculpted relief panel NEVER starves sibling panels!
  const perMeshCap = Math.max(180, Math.floor(maxEdges / Math.max(1, meshes.length)));

  for (const mesh of meshes) {
    const tag = partTagByName?.get(mesh.name);
    for (const v of mesh.verts) {
      const u = dot3(v, basis.right);
      const w = dot3(v, basis.up);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (w < minV) minV = w;
      if (w > maxV) maxV = w;
    }
    for (const [i0, i1, i2] of mesh.tris) {
      const p0 = mesh.verts[i0]!, p1 = mesh.verts[i1]!, p2 = mesh.verts[i2]!;
      const u0 = dot3(p0, basis.right), v0 = dot3(p0, basis.up), d0 = dot3(p0, basis.fwd);
      const u1 = dot3(p1, basis.right), v1 = dot3(p1, basis.up), d1 = dot3(p1, basis.fwd);
      const u2 = dot3(p2, basis.right), v2 = dot3(p2, basis.up), d2 = dot3(p2, basis.fwd);
      const denom = (u2 - u0) * (v1 - v0) - (v2 - v0) * (u1 - u0);
      if (Math.abs(denom) < 0.5) continue; // edge-on triangle in this view
      projTris.push({
        u0, v0, d0, u1, v1, d1, u2, v2, d2,
        minU: Math.min(u0, u1, u2), maxU: Math.max(u0, u1, u2),
        minV: Math.min(v0, v1, v2), maxV: Math.max(v0, v1, v2),
        minD: Math.min(d0, d1, d2),
        invDenom: 1 / denom,
      });
    }
    const partEdges = extractPartFeatureEdges(mesh, basis, tag);
    if (partEdges.length <= perMeshCap) {
      rawEdges.push(...partEdges);
    } else {
      // Evenly stride across the mesh's feature edges so contours remain uniform from edge to edge
      const stride = partEdges.length / perMeshCap;
      for (let k = 0; k < perMeshCap; k++) {
        rawEdges.push(partEdges[Math.min(partEdges.length - 1, Math.floor(k * stride))]!);
      }
    }
  }

  if (!Number.isFinite(minU)) {
    return { edges: [], minU: 0, minV: 0, maxU: 0, maxV: 0 };
  }

  // Deduplicate identical projected 2D edges (keeping the front-most copy).
  const dedup = new Map<string, { au: number; av: number; ad: number; bu: number; bv: number; bd: number; partTag?: string }>();
  for (const e of rawEdges) {
    const au = dot3(e.a, basis.right), av = dot3(e.a, basis.up), ad = dot3(e.a, basis.fwd);
    const bu = dot3(e.b, basis.right), bv = dot3(e.b, basis.up), bd = dot3(e.b, basis.fwd);
    if (Math.hypot(bu - au, bv - av) < 1.5) continue;
    const ka = `${Math.round(au)},${Math.round(av)}`;
    const kb = `${Math.round(bu)},${Math.round(bv)}`;
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    const prev = dedup.get(key);
    const avgD = (ad + bd) * 0.5;
    if (!prev || avgD < (prev.ad + prev.bd) * 0.5) {
      dedup.set(key, { au, av, ad, bu, bv, bd, partTag: e.partTag });
    }
  }

  const candidateEdges = [...dedup.values()].slice(0, maxEdges);
  // Sort triangles front-to-back by minD so occlusion checks exit early.
  projTris.sort((a, b) => a.minD - b.minD);

  const isOccluded = (u: number, v: number, d: number): boolean => {
    const eps = 2.0; // 2 mm tolerance avoids self-occlusion on coplanar/touching faces
    for (let i = 0; i < projTris.length; i++) {
      const t = projTris[i]!;
      if (t.minD >= d - eps) break;
      const td = pointDepthInTri(u, v, t);
      if (td !== null && td < d - eps) return true;
    }
    return false;
  };

  const outEdges: ProjectedEdge2D[] = [];
  for (const e of candidateEdges) {
    const len2d = Math.hypot(e.bu - e.au, e.bv - e.av);
    const segs = len2d > 400 ? 6 : len2d > 120 ? 3 : 1;
    let curHidden: boolean | null = null;
    let runStart = 0;
    const flushRun = (endIdx: number, hidden: boolean) => {
      const t0 = runStart / segs;
      const t1 = endIdx / segs;
      outEdges.push({
        ax: e.au + (e.bu - e.au) * t0 - minU,
        ay: e.av + (e.bv - e.av) * t0 - minV,
        bx: e.au + (e.bu - e.au) * t1 - minU,
        by: e.av + (e.bv - e.av) * t1 - minV,
        hidden,
        partTag: e.partTag,
      });
    };
    for (let s = 0; s < segs; s++) {
      const tm = (s + 0.5) / segs;
      const u = e.au + (e.bu - e.au) * tm;
      const v = e.av + (e.bv - e.av) * tm;
      const d = e.ad + (e.bd - e.ad) * tm;
      const h = isOccluded(u, v, d);
      if (curHidden === null) {
        curHidden = h;
        runStart = s;
      } else if (h !== curHidden) {
        flushRun(s, curHidden);
        curHidden = h;
        runStart = s;
      }
    }
    if (curHidden !== null) flushRun(segs, curHidden);
  }

  return { edges: outEdges, minU, minV, maxU, maxV };
}

// ------------------------------------------------------------------ Exact Cross-Section Plane Slicer

function hatchForMaterial(matName: string): 'ANSI31' | 'ANSI37' | 'SOLID' {
  if (/glass|mirror|metal|alu|steel|brass|bronze|pvd/i.test(matName)) return 'ANSI37';
  return 'ANSI31';
}

/**
 * Slices each Z-up part mesh with an orthogonal plane (`axis = 'X'` produces a
 * Y-Z side cross-section; `axis = 'Y'` produces an X-Z longitudinal cross-section)
 * and stitches closed 2D board/panel loops with real section thickness.
 */
export function sliceMeshesAtPlane(
  meshes: readonly PartTriangleMeshMm[],
  axis: 'X' | 'Y',
  planeCoordMm: number,
  originU: number,
  originZ: number,
  partTagByName?: ReadonlyMap<string, string>,
): ProjectedCutLoop2D[] {
  const loops: ProjectedCutLoop2D[] = [];
  const getCoord = (p: Vec3) => (axis === 'X' ? p.x : p.y);
  const to2D = (p: Vec3): { x: number; y: number } => ({
    x: (axis === 'X' ? p.y : p.x) - originU,
    y: p.z - originZ,
  });

  for (const mesh of meshes) {
    const segs: [{ x: number; y: number }, { x: number; y: number }][] = [];
    for (const [i0, i1, i2] of mesh.tris) {
      const pts = [mesh.verts[i0]!, mesh.verts[i1]!, mesh.verts[i2]!];
      const ds = pts.map((p) => getCoord(p) - planeCoordMm);
      const hits: Vec3[] = [];
      for (let e = 0; e < 3; e++) {
        const a = pts[e]!, b = pts[(e + 1) % 3]!;
        const da = ds[e]!, db = ds[(e + 1) % 3]!;
        if ((da >= 0 && db < 0) || (da < 0 && db >= 0)) {
          const t = da / (da - db);
          hits.push({
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            z: a.z + (b.z - a.z) * t,
          });
        }
      }
      if (hits.length === 2) {
        const p0 = to2D(hits[0]!);
        const p1 = to2D(hits[1]!);
        if (Math.hypot(p1.x - p0.x, p1.y - p0.y) > 0.5) {
          segs.push([p0, p1]);
        }
      }
    }
    if (segs.length < 3) continue;

    // Chain undirected segments into closed loops
    const keyOf = (p: { x: number; y: number }) => `${Math.round(p.x * 2)},${Math.round(p.y * 2)}`;
    const used = new Array<boolean>(segs.length).fill(false);
    const adj = new Map<string, number[]>();
    segs.forEach(([a, b], idx) => {
      const ka = keyOf(a), kb = keyOf(b);
      (adj.get(ka) ?? (adj.set(ka, []), adj.get(ka)!)).push(idx);
      (adj.get(kb) ?? (adj.set(kb, []), adj.get(kb)!)).push(idx);
    });

    for (let s = 0; s < segs.length; s++) {
      if (used[s]) continue;
      used[s] = true;
      const chain: { x: number; y: number }[] = [segs[s]![0], segs[s]![1]];
      let progressed = true;
      while (progressed) {
        progressed = false;
        const tail = chain[chain.length - 1]!;
        const candidates = adj.get(keyOf(tail)) ?? [];
        for (const ci of candidates) {
          if (used[ci]) continue;
          const [a, b] = segs[ci]!;
          used[ci] = true;
          const next = keyOf(a) === keyOf(tail) ? b : a;
          if (keyOf(next) !== keyOf(chain[0]!)) {
            chain.push(next);
            progressed = true;
          }
          break;
        }
      }
      if (chain.length >= 3) {
        // Check non-degenerate area
        let area = 0;
        for (let i = 0; i < chain.length; i++) {
          const p = chain[i]!, q = chain[(i + 1) % chain.length]!;
          area += p.x * q.y - q.x * p.y;
        }
        if (Math.abs(area) * 0.5 > 4) {
          loops.push({
            points: chain,
            partTag: partTagByName?.get(mesh.name),
            materialCode: mesh.materialName,
            hatchPattern: hatchForMaterial(mesh.materialName),
          });
        }
      }
    }
  }
  return loops;
}

/**
 * Generates Plan, Front, Side HLR views, Cross-Section A-A loops, and part balloon
 * anchors from a set of Z-up millimeter meshes and corresponding fabrication parts.
 */
export function buildAssemblyProjectedViews(
  meshes: readonly PartTriangleMeshMm[],
  parts: readonly FabricationPartSpec[],
): AssemblyProjectedViews {
  const tagByName = new Map<string, string>();
  for (const p of parts) {
    tagByName.set(p.name, p.partTag);
  }
  // Match instanced mesh names like "back_channel_0" -> part "back_channel"
  for (const m of meshes) {
    if (!tagByName.has(m.name)) {
      const base = m.name.replace(/_\d+$/, '');
      if (tagByName.has(base)) tagByName.set(m.name, tagByName.get(base)!);
    }
  }

  const plan = projectMeshesHlr(meshes, BASIS_PLAN, tagByName);
  const front = projectMeshesHlr(meshes, BASIS_FRONT, tagByName);
  const side = projectMeshesHlr(meshes, BASIS_SIDE, tagByName);

  // Slice side cross-section through X midpoint (shows depth x height board thicknesses!)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, minZ = Infinity;
  for (const m of meshes) {
    for (const v of m.verts) {
      if (v.x < minX) minX = v.x;
      if (v.x > maxX) maxX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.z < minZ) minZ = v.z;
    }
  }
  const midX = Number.isFinite(minX) ? (minX + maxX) * 0.5 : 0;
  const sectionLoops = Number.isFinite(minX)
    ? sliceMeshesAtPlane(meshes, 'X', midX, minY, minZ, tagByName)
    : [];

  const anchors: ProjectedPartAnchor2D[] = parts.slice(0, 16).map((p) => {
    const cx = (p.bboxMinMm[0] + p.bboxMaxMm[0]) * 0.5;
    const cy = (p.bboxMinMm[1] + p.bboxMaxMm[1]) * 0.5;
    const cz = (p.bboxMinMm[2] + p.bboxMaxMm[2]) * 0.5;
    return {
      partTag: p.partTag,
      label: p.name,
      plan: { x: cx - plan.minU, y: cy - plan.minV },
      front: { x: cx - front.minU, y: cz - front.minV },
      side: { x: cy - side.minU, y: cz - side.minV },
    };
  });

  return {
    plan: plan.edges,
    front: front.edges,
    side: side.edges,
    sectionLoops,
    anchors,
  };
}

/**
 * Convenience helper to synthesize projected views directly from a manifest's
 * part bounding boxes when no GLB bytes are attached.
 */
export function buildProjectedViewsFromParts(parts: readonly FabricationPartSpec[]): AssemblyProjectedViews {
  const meshes: PartTriangleMeshMm[] = parts
    .filter((p) => p.bboxMaxMm[0] > p.bboxMinMm[0] && p.bboxMaxMm[1] > p.bboxMinMm[1] && p.bboxMaxMm[2] > p.bboxMinMm[2])
    .map((p) => makeBoxPartMeshMm(p.name, p.group, p.materialCode, p.bboxMinMm, p.bboxMaxMm));
  return buildAssemblyProjectedViews(meshes, parts);
}

// apps/design-build-editor/src/features/sculta/glb-box-builder.ts
// Zero-dependency binary glTF 2.0 (.glb) multi-part mesh encoder supporting:
//   - Axis-aligned boxes
//   - Extruded 2D elevation polygons (curved gypsum sweeps, organic pavilion ribs, arches)
//   - Hollow vertical cylinders / rings (hanging exhibition canopies, curved aprons)
// Accepts geometry in Sculta Z-up millimeters and writes a spec-compliant Y-up
// meters GLB (`[x, z, -y] / 1000`) with named nodes, normals, and PBR materials.

export interface GlbExtrudePolySpec {
  /** Closed 2D contour points `[xMm, zMm]` in CCW elevation order. */
  polyXZ: [number, number][];
  /** Back Y plane in Sculta Z-up mm (extrudes forward toward `-Y` by `depthMm`). */
  yBackMm: number;
  depthMm: number;
}

export interface GlbPipeRingSpec {
  outerRadiusMm: number;
  innerRadiusMm: number;
  heightMm: number;
  cxMm: number;
  cyMm: number;
  z0Mm: number;
  segs?: number;
}

export interface GlbBoxPartMm {
  name: string;
  /** Center in Sculta Z-up millimeters [x, y, z]. */
  centerMm: [number, number, number];
  /** Full extents in Sculta Z-up millimeters [sx, sy, sz]. */
  sizeMm: [number, number, number];
  /** Linear or display sRGB 0..1 RGB tuple. */
  colorRgb: [number, number, number];
  metallic?: number;
  roughness?: number;
  alpha?: number;
  emissiveRgb?: [number, number, number];
  /** Optional custom 2D elevation extrusion (overrides plain box mesh when present). */
  extrudePoly?: GlbExtrudePolySpec;
  /** Optional hollow circular ring / pipe cylinder (overrides plain box mesh when present). */
  pipeRing?: GlbPipeRingSpec;
}

function srgbToLinear(c: number): number {
  const v = Math.max(0, Math.min(1, c));
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

const UNIT_BOX_POS = new Float32Array([
  // +Z (front)
  -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
  // -Z (back)
  0.5, -0.5, -0.5, -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5,
  // +Y (top)
  -0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, -0.5, -0.5, 0.5, -0.5,
  // -Y (bottom)
  -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5,
  // +X (right)
  0.5, -0.5, 0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5,
  // -X (left)
  -0.5, -0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5,
]);

const UNIT_BOX_NORM = new Float32Array([
  0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
  0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
  0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
  1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
  -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
]);

const UNIT_BOX_INDICES = new Uint16Array([
  0, 1, 2, 0, 2, 3,
  4, 5, 6, 4, 6, 7,
  8, 9, 10, 8, 10, 11,
  12, 13, 14, 12, 14, 15,
  16, 17, 18, 16, 18, 19,
  20, 21, 22, 20, 22, 23,
]);

function pad4(n: number): number {
  return (n + 3) & ~3;
}

/** Simple ear-clipping triangulation for arbitrary simple 2D polygons (concave or convex). */
function triangulateSimple2D(pts: readonly [number, number][]): [number, number, number][] {
  const n = pts.length;
  if (n < 3) return [];
  // Ensure CCW winding
  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  const idx = Array.from({ length: n }, (_, i) => i);
  if (area2 < 0) idx.reverse();

  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const pointInTri = (p: [number, number], a: [number, number], b: [number, number], c: [number, number]) => {
    const c1 = cross(a, b, p);
    const c2 = cross(b, c, p);
    const c3 = cross(c, a, p);
    return c1 >= -1e-6 && c2 >= -1e-6 && c3 >= -1e-6;
  };

  const tris: [number, number, number][] = [];
  let guard = n * n + 10;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i + idx.length - 1) % idx.length]!;
      const i1 = idx[i]!;
      const i2 = idx[(i + 1) % idx.length]!;
      const a = pts[i0]!, b = pts[i1]!, c = pts[i2]!;
      if (cross(a, b, c) <= 1e-6) continue;
      let anyInside = false;
      for (let j = 0; j < idx.length; j++) {
        const k = idx[j]!;
        if (k === i0 || k === i1 || k === i2) continue;
        if (pointInTri(pts[k]!, a, b, c)) {
          anyInside = true;
          break;
        }
      }
      if (!anyInside) {
        tris.push([i0, i1, i2]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (idx.length === 3) tris.push([idx[0]!, idx[1]!, idx[2]!]);
  return tris;
}

interface RawMeshBuffers {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array;
}

function buildBoxBuffersYUpM(p: GlbBoxPartMm): RawMeshBuffers {
  const cx = p.centerMm[0] / 1000;
  const cy = p.centerMm[2] / 1000;
  const cz = -p.centerMm[1] / 1000;
  const sx = p.sizeMm[0] / 1000;
  const sy = p.sizeMm[2] / 1000;
  const sz = p.sizeMm[1] / 1000;
  const positions = new Float32Array(UNIT_BOX_POS.length);
  for (let v = 0; v < 24; v++) {
    positions[v * 3] = UNIT_BOX_POS[v * 3]! * sx + cx;
    positions[v * 3 + 1] = UNIT_BOX_POS[v * 3 + 1]! * sy + cy;
    positions[v * 3 + 2] = UNIT_BOX_POS[v * 3 + 2]! * sz + cz;
  }
  return { positions, normals: UNIT_BOX_NORM, indices: UNIT_BOX_INDICES };
}

/** Converts an XZ-plane 2D polygon extruded along Sculta `-Y` into glTF Y-up meters. */
function buildExtrudePolyBuffersYUpM(spec: GlbExtrudePolySpec): RawMeshBuffers {
  const pts = spec.polyXZ;
  const n = pts.length;
  const capTris = triangulateSimple2D(pts);
  // In glTF Y-up meters: gltfX = x/1000, gltfY = z/1000, gltfZ = -y/1000
  // Sculta yBack -> zBack = -yBack/1000; Sculta (yBack - depth) -> zFront = -(yBack - depth)/1000 = zBack + depth/1000
  const zBack = -spec.yBackMm / 1000;
  const zFront = (-spec.yBackMm + spec.depthMm) / 1000;

  const posArr: number[] = [];
  const normArr: number[] = [];
  const idxArr: number[] = [];

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
  ) => {
    const base = posArr.length / 3;
    posArr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    normArr.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    idxArr.push(base, base + 1, base + 2);
  };

  // Front cap (+Z in glTF) and Back cap (-Z in glTF)
  for (const [i0, i1, i2] of capTris) {
    const a = pts[i0]!, b = pts[i1]!, c = pts[i2]!;
    pushTri(a[0] / 1000, a[1] / 1000, zFront, b[0] / 1000, b[1] / 1000, zFront, c[0] / 1000, c[1] / 1000, zFront, 0, 0, 1);
    pushTri(a[0] / 1000, a[1] / 1000, zBack, c[0] / 1000, c[1] / 1000, zBack, b[0] / 1000, b[1] / 1000, zBack, 0, 0, -1);
  }

  // Side walls around perimeter
  for (let i = 0; i < n; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % n]!;
    const ax = a[0] / 1000, ay = a[1] / 1000;
    const bx = b[0] / 1000, by = b[1] / 1000;
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const nx = dy / len, ny = -dx / len;
    pushTri(ax, ay, zBack, bx, by, zBack, bx, by, zFront, nx, ny, 0);
    pushTri(ax, ay, zBack, bx, by, zFront, ax, ay, zFront, nx, ny, 0);
  }

  return {
    positions: new Float32Array(posArr),
    normals: new Float32Array(normArr),
    indices: new Uint16Array(idxArr),
  };
}

/** Builds a hollow cylindrical ring (`pipe(ro, ri, h)`) in glTF Y-up meters. */
function buildPipeRingBuffersYUpM(spec: GlbPipeRingSpec): RawMeshBuffers {
  const segs = Math.max(16, Math.min(64, spec.segs ?? 32));
  const ro = spec.outerRadiusMm / 1000;
  const ri = Math.max(0.01, spec.innerRadiusMm / 1000);
  const cx = spec.cxMm / 1000;
  const cz = -spec.cyMm / 1000;
  const y0 = spec.z0Mm / 1000;
  const y1 = (spec.z0Mm + spec.heightMm) / 1000;

  const posArr: number[] = [];
  const normArr: number[] = [];
  const idxArr: number[] = [];

  const pushQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    n: [number, number, number],
  ) => {
    const base = posArr.length / 3;
    posArr.push(...p0, ...p1, ...p2, ...p3);
    normArr.push(...n, ...n, ...n, ...n);
    idxArr.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    const cm = Math.cos((a0 + a1) * 0.5), sm = Math.sin((a0 + a1) * 0.5);

    const o0b: [number, number, number] = [cx + ro * c0, y0, cz + ro * s0];
    const o1b: [number, number, number] = [cx + ro * c1, y0, cz + ro * s1];
    const o1t: [number, number, number] = [cx + ro * c1, y1, cz + ro * s1];
    const o0t: [number, number, number] = [cx + ro * c0, y1, cz + ro * s0];

    const i0b: [number, number, number] = [cx + ri * c0, y0, cz + ri * s0];
    const i1b: [number, number, number] = [cx + ri * c1, y0, cz + ri * s1];
    const i1t: [number, number, number] = [cx + ri * c1, y1, cz + ri * s1];
    const i0t: [number, number, number] = [cx + ri * c0, y1, cz + ri * s0];

    pushQuad(o0b, o1b, o1t, o0t, [cm, 0, sm]); // outer
    pushQuad(i1b, i0b, i0t, i1t, [-cm, 0, -sm]); // inner
    pushQuad(o0t, o1t, i1t, i0t, [0, 1, 0]); // top ring cap
    pushQuad(i0b, i1b, o1b, o0b, [0, -1, 0]); // bottom ring cap
  }

  return {
    positions: new Float32Array(posArr),
    normals: new Float32Array(normArr),
    indices: new Uint16Array(idxArr),
  };
}

/**
 * Encodes multi-part boxes, extruded curved 2D polygons, and hollow rings into
 * a binary glTF 2.0 `.glb` Uint8Array in Y-up meters.
 */
export function buildMultiPartGlbBytes(parts: readonly GlbBoxPartMm[]): Uint8Array {
  const safeParts = parts.filter(
    (p) => p.extrudePoly || p.pipeRing || (p.sizeMm[0] > 0.1 && p.sizeMm[1] > 0.1 && p.sizeMm[2] > 0.1),
  );
  if (safeParts.length === 0) {
    return buildMultiPartGlbBytes([
      { name: 'placeholder', centerMm: [0, 0, 500], sizeMm: [600, 600, 1000], colorRgb: [0.7, 0.7, 0.7] },
    ]);
  }

  const built = safeParts.map((p) => {
    if (p.extrudePoly && p.extrudePoly.polyXZ.length >= 3) return buildExtrudePolyBuffersYUpM(p.extrudePoly);
    if (p.pipeRing) return buildPipeRingBuffersYUpM(p.pipeRing);
    return buildBoxBuffersYUpM(p);
  });

  // Compute total padded BIN chunk length
  let binTotal = 0;
  for (const m of built) {
    binTotal += pad4(m.positions.byteLength) + pad4(m.normals.byteLength) + pad4(m.indices.byteLength);
  }
  const binPaddedLength = pad4(binTotal);
  const binBuf = new Uint8Array(binPaddedLength);

  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const materials: Record<string, unknown>[] = [];
  const matKeyToIdx = new Map<string, number>();
  const meshes: Record<string, unknown>[] = [];
  const nodes: Record<string, unknown>[] = [];

  let offset = 0;

  for (let i = 0; i < safeParts.length; i++) {
    const p = safeParts[i]!;
    const m = built[i]!;
    const vCount = m.positions.length / 3;
    const iCount = m.indices.length;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let v = 0; v < vCount; v++) {
      const vx = m.positions[v * 3]!;
      const vy = m.positions[v * 3 + 1]!;
      const vz = m.positions[v * 3 + 2]!;
      if (vx < minX) minX = vx;
      if (vy < minY) minY = vy;
      if (vz < minZ) minZ = vz;
      if (vx > maxX) maxX = vx;
      if (vy > maxY) maxY = vy;
      if (vz > maxZ) maxZ = vz;
    }

    const posBv = bufferViews.length;
    binBuf.set(new Uint8Array(m.positions.buffer, m.positions.byteOffset, m.positions.byteLength), offset);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: m.positions.byteLength, target: 34962 });
    const posAcc = accessors.length;
    accessors.push({
      bufferView: posBv,
      componentType: 5126,
      count: vCount,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });
    offset += pad4(m.positions.byteLength);

    const normBv = bufferViews.length;
    binBuf.set(new Uint8Array(m.normals.buffer, m.normals.byteOffset, m.normals.byteLength), offset);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: m.normals.byteLength, target: 34962 });
    const normAcc = accessors.length;
    accessors.push({ bufferView: normBv, componentType: 5126, count: vCount, type: 'VEC3' });
    offset += pad4(m.normals.byteLength);

    const idxBv = bufferViews.length;
    binBuf.set(new Uint8Array(m.indices.buffer, m.indices.byteOffset, m.indices.byteLength), offset);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: m.indices.byteLength, target: 34963 });
    const idxAcc = accessors.length;
    accessors.push({
      bufferView: idxBv,
      componentType: 5123,
      count: iCount,
      type: 'SCALAR',
      min: [0],
      max: [Math.max(0, vCount - 1)],
    });
    offset += pad4(m.indices.byteLength);

    const alpha = p.alpha ?? 1;
    const met = p.metallic ?? 0.05;
    const rough = p.roughness ?? 0.58;
    const em = p.emissiveRgb;
    const matKey = `${p.colorRgb.map((n) => n.toFixed(3)).join(',')}|${met.toFixed(2)}|${rough.toFixed(2)}|${alpha.toFixed(2)}|${em ? em.join(',') : ''}`;
    let matIdx = matKeyToIdx.get(matKey);
    if (matIdx === undefined) {
      matIdx = materials.length;
      const mat: Record<string, unknown> = {
        name: `mat_${matIdx}`,
        pbrMetallicRoughness: {
          baseColorFactor: [
            srgbToLinear(p.colorRgb[0]),
            srgbToLinear(p.colorRgb[1]),
            srgbToLinear(p.colorRgb[2]),
            alpha,
          ],
          metallicFactor: met,
          roughnessFactor: rough,
        },
      };
      if (alpha < 0.99) mat.alphaMode = 'BLEND';
      if (em) mat.emissiveFactor = [srgbToLinear(em[0]), srgbToLinear(em[1]), srgbToLinear(em[2])];
      materials.push(mat);
      matKeyToIdx.set(matKey, matIdx);
    }

    const meshIdx = meshes.length;
    meshes.push({
      name: p.name,
      primitives: [
        {
          attributes: { POSITION: posAcc, NORMAL: normAcc },
          indices: idxAcc,
          material: matIdx,
          mode: 4,
        },
      ],
    });
    nodes.push({ name: p.name, mesh: meshIdx });
  }

  const gltf = {
    asset: { version: '2.0', generator: 'design-build-sculta-fallback' },
    scene: 0,
    scenes: [{ name: 'ScultaAssembly', nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binPaddedLength }],
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf));
  const jsonPaddedLength = pad4(jsonBytes.length);
  const totalLength = 12 + 8 + jsonPaddedLength + 8 + binPaddedLength;
  const out = new Uint8Array(totalLength);
  const dv = new DataView(out.buffer);

  dv.setUint32(0, 0x46546c67, true); // 'glTF'
  dv.setUint32(4, 2, true); // version 2
  dv.setUint32(8, totalLength, true);

  dv.setUint32(12, jsonPaddedLength, true);
  dv.setUint32(16, 0x4e4f534a, true); // 'JSON'
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.length; i < jsonPaddedLength; i++) out[20 + i] = 0x20;

  const binChunkOffset = 20 + jsonPaddedLength;
  dv.setUint32(binChunkOffset, binPaddedLength, true);
  dv.setUint32(binChunkOffset + 4, 0x004e4942, true); // 'BIN\0'
  out.set(binBuf, binChunkOffset + 8);

  return out;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function base64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

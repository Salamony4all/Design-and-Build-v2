import { Matrix4, Vector3, type Mesh, type Object3D } from 'three';
import type { PlanFurniture, PlanFurniturePiece } from './plan-furniture';

type Point = PlanFurniturePiece['centerM'];
type Node = {
  type?: string;
  parentId?: string;
  metadata?: {
    source?: string;
    pieceId?: string;
    parentPieceId?: string;
    tiledBayCount?: number;
    tiledBayIndex?: number;
    modelSource?: { provider?: string };
    product?: { brand?: string; model?: string; photo?: boolean; productSpecificModel?: boolean };
    catalogId?: string;
    geometrySpec?: unknown;
  };
};
export type Placement = {
  piece: PlanFurniturePiece;
  footprint: Point[];
  status:
    | 'Fits'
    | 'Missing'
    | 'Duplicate'
    | 'Incomplete'
    | 'Unverified'
    | 'Offset'
    | 'Size'
    | 'Rotation'
    | 'Shape';
  model: string;
  substitute: boolean;
  offset?: number;
};

function hull(points: Point[]) {
  const sorted = points.sort((a, b) => a.x - b.x || a.y - b.y);
  function chain(list: Point[]) {
    const row: Point[] = [];
    for (const p of list) {
      while (row.length > 1) {
        const a = row[row.length - 2],
          b = row[row.length - 1];
        if ((b.x - a.x) * (p.y - a.y) > (b.y - a.y) * (p.x - a.x)) break;
        row.pop();
      }
      row.push(p);
    }
    row.pop();
    return row;
  }
  return [...chain(sorted), ...chain(sorted.reverse())];
}

// Project actual loaded mesh vertices onto the level's XZ plane. Exclude the
// renderer's loading/error boxes, product billboards and other helper objects.
function project(root: Object3D, level?: Object3D) {
  if (!root.visible || root.userData.itemModelSettled === false) return [];
  root.updateWorldMatrix(true, true);
  const inverse = level ? level.matrixWorld.clone().invert() : new Matrix4();
  const local = new Matrix4();
  const v = new Vector3();
  const points: Point[] = [];
  root.traverseVisible((o) => {
    const mesh = o as Mesh;
    if (
      !mesh.isMesh ||
      mesh.userData.dbProductCardMesh ||
      mesh.name === 'cutout' ||
      (mesh.parent === root && mesh.geometry.type === 'BoxGeometry')
    )
      return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (!materials.some((m) => m.visible && m.opacity > 0)) return;
    const xyz = mesh.geometry.getAttribute('position');
    if (!xyz) return;
    local.multiplyMatrices(inverse, mesh.matrixWorld);
    const step = Math.max(1, Math.ceil(xyz.count / 4096));
    for (let i = 0; i < xyz.count; i += step) {
      v.fromBufferAttribute(xyz, i).applyMatrix4(local);
      if (Number.isFinite(v.x) && Number.isFinite(v.z)) points.push({ x: v.x, y: v.z });
    }
  });
  return points.length >= 3 ? hull(points) : [];
}

function bounds(points: Point[], angle: number) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const u = points.map((p) => c * p.x + s * p.y),
    v = points.map((p) => -s * p.x + c * p.y);
  const left = Math.min(...u),
    top = Math.min(...v),
    right = Math.max(...u),
    bottom = Math.max(...v);
  return { w: right - left, d: bottom - top, x: (left + right) / 2, y: (top + bottom) / 2 };
}

export function auditPlacement(
  plan: PlanFurniture,
  nodes: Record<string, Node>,
  registry: ReadonlyMap<string, Object3D>,
) {
  const byPiece = new Map<string, [string, Node][]>();
  const expected = new Set(plan.pieces.map((p) => p.id));
  let extras = 0;
  for (const [id, node] of Object.entries(nodes)) {
    const meta = node.metadata;
    if (node.type !== 'item' || meta?.source !== 'plan-furniture') continue;
    const pid = meta.parentPieceId ?? meta.pieceId;
    if (!pid || !expected.has(pid)) {
      extras++;
      continue;
    }
    const group = byPiece.get(pid) ?? [];
    group.push([id, node]);
    byPiece.set(pid, group);
  }
  const rows = plan.pieces.map((piece): Placement => {
    const group = byPiece.get(piece.id) ?? [];
    const meta = group[0]?.[1]?.metadata;
    const asset =
      meta?.catalogId || meta?.modelSource?.provider || (meta?.geometrySpec ? 'Plan model' : 'Unspecified');
    const productName = [meta?.product?.brand, meta?.product?.model].filter(Boolean).join(' ');
    const linked = meta?.product?.productSpecificModel ?? meta?.modelSource?.provider === 'Manufacturer product';
    const model = !productName
      ? asset
      : productName + (linked ? ' · Linked 3D model' : ' · Substitute · ' + asset);
    const substitute = !!productName && !linked;
    const result: Placement = { piece, model, substitute, footprint: [], status: 'Missing' };
    if (!group.length) return result;
    const expectedBays = meta?.tiledBayCount ?? 1;
    if (
      group.length > expectedBays ||
      new Set(group.map(([, n]) => n.metadata?.tiledBayIndex ?? 0)).size < group.length
    )
      return { ...result, status: 'Duplicate' };
    if (group.length < expectedBays) return { ...result, status: 'Incomplete' };
    const points: Point[] = [];
    for (const [id, n] of group) {
      const obj = registry.get(id);
      const vertices = obj && project(obj, n.parentId ? registry.get(n.parentId) : undefined);
      if (
        !vertices ||
        vertices.length < 3 ||
        (n.metadata?.product?.photo && !n.metadata.modelSource && !n.metadata.catalogId)
      )
        return { ...result, status: 'Unverified' };
      points.push(...vertices);
    }
    if (piece.outlineM.length < 3) return { ...result, status: 'Unverified' };
    const footprint = hull(points);
    const angle = Number.isFinite(piece.angle) ? piece.angle : 0;
    const a = bounds(piece.outlineM, angle),
      b = bounds(footprint, angle);
    const offset = Math.hypot(a.x - b.x, a.y - b.y);
    const fits = (x: number, y: number) => Math.abs(x - y) <= Math.max(0.08, 0.18 * x);
    // A round table can have exactly the same width and depth as a square.
    const fill = (poly: Point[], area: number) =>
      Math.abs(
        poly.reduce((sum, p, i) => {
          const q = poly[(i + 1) % poly.length];
          return sum + p.x * q.y - q.x * p.y;
        }, 0),
      ) /
      (2 * area);
    const shapeMismatch =
      piece.kind === 'table' &&
      Math.abs(fill(hull([...piece.outlineM]), a.w * a.d) - fill(footprint, b.w * b.d)) > 0.15;
    const status = !(Math.min(a.w, a.d, b.w, b.d) > 0)
      ? 'Unverified'
      : offset > Math.max(0.08, Math.min(a.w, a.d) * 0.12)
        ? 'Offset'
        : fits(a.w, b.w) && fits(a.d, b.d)
          ? shapeMismatch
            ? 'Shape'
            : 'Fits'
          : fits(a.w, b.d) && fits(a.d, b.w)
            ? 'Rotation'
            : 'Size';
    return { piece, model, substitute, footprint, offset, status };
  });
  return { rows, extras };
}

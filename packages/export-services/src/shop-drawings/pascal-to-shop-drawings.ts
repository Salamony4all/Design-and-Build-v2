// packages/export-services/src/shop-drawings/pascal-to-shop-drawings.ts
// Generates a complete architectural & interior shop-drawing CAD database (in mm)
// directly from @pascal-app/core 3D scene nodes and optional BOQ rows:
//   - A-101: Dimensioned Architectural Floor & Partition Plan
//   - A-102: FF&E & Equipment Layout Plan (tagged to BOQ S.N / codes)
//   - A-103: Reflected Ceiling Plan (RCP)
//   - A-201..A-204: Building Exterior / Interior Orthographic Elevations (HLR)
//   - A-301: Longitudinal & Transverse Cross-Sections (A-A & B-B with ANSI31 poche)
//   - J-101..: Custom Joinery & Casework Details (Plan / Front / End elevations)

import type {
  BoundingBox2D,
  CadBlockDef,
  CadEntity,
  CadLayerDef,
  CadSheetSpec,
  Point2D,
  ShopDrawingBoqTag,
  ShopDrawingDocument,
  ShopDrawingProjectMeta,
} from './types';

type AnyNode = Record<string, unknown>;

const MM = 1000;
const STANDARD_SCALES = [10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500];
const ISO_A3 = { widthMm: 420, heightMm: 297 } as const;
const VP_BOX = { x0: 14, y0: 44, x1: 300, y1: 282 } as const;

export const SHOP_DRAWING_LAYERS: CadLayerDef[] = [
  { name: '0', colorIndex: 7, lineweightMm100: 18 },
  { name: 'A-WALL', colorIndex: 7, lineweightMm100: 35 },
  { name: 'A-WALL-PATT', colorIndex: 8, lineweightMm100: 13 },
  { name: 'A-WALL-GLAZ', colorIndex: 4, lineweightMm100: 18 },
  { name: 'A-DOOR', colorIndex: 3, lineweightMm100: 18 },
  { name: 'A-WIND', colorIndex: 5, lineweightMm100: 18 },
  { name: 'A-COLS', colorIndex: 1, lineweightMm100: 35 },
  { name: 'A-SLAB', colorIndex: 8, lineweightMm100: 25 },
  { name: 'A-CEIL', colorIndex: 6, lineweightMm100: 18, lineType: 'DASHED' },
  { name: 'A-FURN', colorIndex: 2, lineweightMm100: 18 },
  { name: 'A-MILL', colorIndex: 30, lineweightMm100: 25 },
  { name: 'A-ELEV-VIS', colorIndex: 7, lineweightMm100: 25 },
  { name: 'A-ELEV-HID', colorIndex: 8, lineweightMm100: 13, lineType: 'DASHED' },
  { name: 'A-SECT-CUT', colorIndex: 7, lineweightMm100: 50 },
  { name: 'A-SECT-PATT', colorIndex: 8, lineweightMm100: 13 },
  { name: 'A-ANNO-DIMS', colorIndex: 1, lineweightMm100: 13 },
  { name: 'A-ANNO-TAGS', colorIndex: 4, lineweightMm100: 15 },
  { name: 'A-ANNO-SYMB', colorIndex: 3, lineweightMm100: 18, lineType: 'CENTER' },
  { name: 'A-VIEWPORT', colorIndex: 8, lineweightMm100: 0, plot: false },
  { name: 'A-TTLB', colorIndex: 7, lineweightMm100: 25 },
];

interface ParsedWall {
  id: string;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  sagittaMm: number;
  thicknessMm: number;
  heightMm: number;
  glass: boolean;
}

interface ParsedDoor {
  id: string;
  wallId: string | null;
  cx: number;
  cy: number;
  angleRad: number;
  widthMm: number;
  heightMm: number;
  doubleLeaf: boolean;
  podGlass: boolean;
  swingSign: number;
}

interface ParsedWindow {
  id: string;
  wallId: string | null;
  cx: number;
  cy: number;
  angleRad: number;
  widthMm: number;
  sillMm: number;
  heightMm: number;
}

interface ParsedColumn {
  id: string;
  cx: number;
  cy: number;
  wMm: number;
  dMm: number;
  heightMm: number;
  angleRad: number;
}

interface ParsedSlab {
  id: string;
  poly: Point2D[];
  elevationMm: number;
  thicknessMm: number;
}

interface ParsedCeiling {
  id: string;
  cx: number;
  cy: number;
  wMm: number;
  dMm: number;
  heightMm: number;
  label: string;
  poly?: Point2D[];
}

interface ParsedItem {
  id: string;
  kind: string;
  subtype: string;
  label: string;
  cx: number;
  cy: number;
  wMm: number;
  dMm: number;
  hMm: number;
  elevationMm: number;
  angleRad: number;
  round: boolean;
  isJoinery: boolean;
  outlineMm?: Point2D[];
  tagKeys: string[];
  refSn?: string;
  code?: string;
  finishes?: { role: string; code: string; name: string; hex: string }[];
}

interface SceneGeometry {
  walls: ParsedWall[];
  doors: ParsedDoor[];
  windows: ParsedWindow[];
  columns: ParsedColumn[];
  slabs: ParsedSlab[];
  ceilings: ParsedCeiling[];
  items: ParsedItem[];
  bounds: BoundingBox2D;
  maxHeightMm: number;
}

const DEFAULT_HEIGHT_BY_KIND: Record<string, number> = {
  seat: 850,
  sofa: 800,
  table: 750,
  'side-table': 500,
  desk: 750,
  bed: 1000,
  storage: 1800,
  plant: 1600,
  screen: 1400,
  sanitary: 850,
  equipment: 1400,
  joinery: 2100,
};

function num(v: unknown, fb = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fb;
}

/** In CAD plan coordinates, X is right (+east) and Y = -Z (+north = up on sheet). */
const cadX = (worldXM: number) => worldXM * MM;
const cadY = (worldZM: number) => -worldZM * MM;

function rotatePt(x: number, y: number, angRad: number): Point2D {
  const c = Math.cos(angRad);
  const s = Math.sin(angRad);
  return { x: x * c - y * s, y: x * s + y * c };
}

function emptyBox(): BoundingBox2D {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

function growBox(box: BoundingBox2D, p: Point2D, pad = 0): void {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
  box.minX = Math.min(box.minX, p.x - pad);
  box.minY = Math.min(box.minY, p.y - pad);
  box.maxX = Math.max(box.maxX, p.x + pad);
  box.maxY = Math.max(box.maxY, p.y + pad);
}

function normalizeBox(box: BoundingBox2D, fallback: BoundingBox2D): BoundingBox2D {
  if (!Number.isFinite(box.minX) || box.maxX <= box.minX || box.maxY <= box.minY) {
    return { ...fallback };
  }
  return box;
}

function pickNiceScale(modelW: number, modelH: number, vpW = VP_BOX.x1 - VP_BOX.x0 - 16, vpH = VP_BOX.y1 - VP_BOX.y0 - 20): number {
  const raw = Math.max(modelW / Math.max(1, vpW), modelH / Math.max(1, vpH));
  return STANDARD_SCALES.find((s) => s >= raw * 1.05) ?? Math.max(500, Math.ceil(raw / 50) * 50);
}

function parseItemKeys(meta: AnyNode): string[] {
  const keys: string[] = [];
  if (meta.typeId) keys.push(`type:${String(meta.typeId)}`);
  const sub = typeof meta.subtype === 'string' ? meta.subtype : '';
  if (meta.kind === 'sanitary' || ['wc', 'basin', 'shower', 'bathtub', 'urinal'].includes(sub)) {
    keys.push(`sub:${sub || 'basin'}`);
  }
  return keys;
}

/**
 * Joins the modular bays of one drawn piece into a single item: the union of the bays in the
 * piece's own frame. A stack of different parts (a printer on its stand) is named after the part
 * on top and is not joinery; a run of identical modules keeps the module's own name.
 */
function mergeTiledBays(parentId: string, bays: ParsedItem[]): ParsedItem {
  const ordered = [...bays].sort((a, b) => a.id.localeCompare(b.id));
  const first = ordered[0];
  const ang = first.angleRad;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let top = 0;
  let base = Infinity;
  for (const b of ordered) {
    const local = rotatePt(b.cx - first.cx, b.cy - first.cy, -ang);
    minU = Math.min(minU, local.x - b.wMm / 2);
    maxU = Math.max(maxU, local.x + b.wMm / 2);
    minV = Math.min(minV, local.y - b.dMm / 2);
    maxV = Math.max(maxV, local.y + b.dMm / 2);
    base = Math.min(base, b.elevationMm);
    top = Math.max(top, b.elevationMm + b.hMm);
  }
  const mid = rotatePt((minU + maxU) / 2, (minV + maxV) / 2, ang);
  const mixed = new Set(ordered.map((b) => `${b.kind}/${b.subtype}`)).size > 1;
  const named = mixed ? ordered.reduce((hi, b) => (b.elevationMm + b.hMm > hi.elevationMm + hi.hMm ? b : hi), first) : first;
  const tagKeys = [...new Set(ordered.flatMap((b) => b.tagKeys))];
  const withRef = ordered.find((b) => b.refSn);
  return {
    ...first,
    id: parentId,
    kind: named.kind,
    subtype: named.subtype,
    label: named.label,
    cx: first.cx + mid.x,
    cy: first.cy + mid.y,
    wMm: maxU - minU,
    dMm: maxV - minV,
    elevationMm: Number.isFinite(base) ? base : 0,
    hMm: top - (Number.isFinite(base) ? base : 0),
    isJoinery: mixed ? false : first.isJoinery,
    tagKeys,
    ...(withRef ? { refSn: withRef.refSn } : {}),
  };
}

function parseSceneGeometry(
  rawNodes: Record<string, unknown>,
  boqTags: readonly ShopDrawingBoqTag[],
): SceneGeometry {
  const list = Object.values(rawNodes ?? {}).filter((n): n is AnyNode => Boolean(n && typeof n === 'object'));
  const wallById = new Map<string, ParsedWall>();
  const walls: ParsedWall[] = [];
  const doors: ParsedDoor[] = [];
  const windows: ParsedWindow[] = [];
  const columns: ParsedColumn[] = [];
  const slabs: ParsedSlab[] = [];
  const ceilings: ParsedCeiling[] = [];
  const items: ParsedItem[] = [];
  const tiledGroups = new Map<string, ParsedItem[]>();
  const bounds = emptyBox();
  let maxHeightMm = 3000;

  for (const n of list) {
    if (n.type === 'wall' && Array.isArray(n.start) && Array.isArray(n.end)) {
      const s = n.start as unknown[];
      const e = n.end as unknown[];
      const ax = cadX(num(s[0]));
      const ay = cadY(num(s[1]));
      const bx = cadX(num(e[0]));
      const by = cadY(num(e[1]));
      if (Math.hypot(bx - ax, by - ay) < 20) continue;
      const mat = n.material && typeof n.material === 'object' ? (n.material as AnyNode) : null;
      const meta = n.metadata && typeof n.metadata === 'object' ? (n.metadata as AnyNode) : {};
      const heightMm = Math.max(2000, num(n.height, 3.0) * MM);
      const thicknessMm = Math.max(50, num(n.thickness, 0.15) * MM);
      const sagittaMm = -num(n.curveOffset, 0) * MM;
      const wall: ParsedWall = {
        id: String(n.id ?? `w_${walls.length}`),
        ax, ay, bx, by,
        sagittaMm,
        thicknessMm,
        heightMm,
        glass: mat?.preset === 'glass' || String(meta.wallClassification || '') === 'GLASS_PARTITION',
      };
      walls.push(wall);
      wallById.set(wall.id, wall);
      maxHeightMm = Math.max(maxHeightMm, heightMm);
      growBox(bounds, { x: ax, y: ay }, thicknessMm);
      growBox(bounds, { x: bx, y: by }, thicknessMm);
    }
  }

  for (const n of list) {
    if (n.type === 'slab' && Array.isArray(n.polygon)) {
      const poly = (n.polygon as unknown[])
        .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2)
        .map((p) => ({ x: cadX(num(p[0])), y: cadY(num(p[1])) }));
      if (poly.length >= 3) {
        slabs.push({
          id: String(n.id ?? `slab_${slabs.length}`),
          poly,
          elevationMm: num(n.elevation, 0) * MM,
          thicknessMm: Math.max(100, num(n.thickness, 0.2) * MM),
        });
        poly.forEach((p) => growBox(bounds, p));
      }
      continue;
    }

    if (n.type === 'ceiling') {
      const pos = Array.isArray(n.position) ? (n.position as unknown[]) : [0, 3, 0];
      const size = Array.isArray(n.size) ? (n.size as unknown[]) : [2, 0.15, 2];
      const meta = (n.metadata && typeof n.metadata === 'object' ? n.metadata : {}) as AnyNode;
      const poly = Array.isArray(n.polygon)
        ? (n.polygon as unknown[])
            .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2)
            .map((p) => ({ x: cadX(num(p[0])), y: cadY(num(p[1])) }))
        : undefined;
      const heightMm = Math.max(2200, num(pos[1], num(n.elevation, 3.0)) * MM);
      maxHeightMm = Math.max(maxHeightMm, heightMm);
      ceilings.push({
        id: String(n.id ?? `ceil_${ceilings.length}`),
        cx: cadX(num(pos[0])),
        cy: cadY(num(pos[2])),
        wMm: Math.max(400, num(size[0], 2.0) * MM),
        dMm: Math.max(400, num(size[2] ?? size[1], 2.0) * MM),
        heightMm,
        label: String(meta.label ?? n.name ?? 'CH +3000 AFFL'),
        ...(poly && poly.length >= 3 ? { poly } : {}),
      });
      continue;
    }

    if (n.type === 'column') {
      const pos = Array.isArray(n.position) ? (n.position as unknown[]) : [0, 0, 0];
      const size = Array.isArray(n.size) ? (n.size as unknown[]) : [0.4, 3.0, 0.4];
      const rot = Array.isArray(n.rotation) ? num(n.rotation[1]) : num(n.rotation);
      const col: ParsedColumn = {
        id: String(n.id ?? `col_${columns.length}`),
        cx: cadX(num(pos[0])),
        cy: cadY(num(pos[2])),
        wMm: Math.max(150, num(size[0], 0.4) * MM),
        dMm: Math.max(150, num(size[2] ?? size[1], 0.4) * MM),
        heightMm: Math.max(2400, num(size[1], 3.0) * MM),
        angleRad: rot,
      };
      columns.push(col);
      growBox(bounds, { x: col.cx, y: col.cy }, Math.max(col.wMm, col.dMm) / 2);
      continue;
    }

    if (n.type === 'door' || n.type === 'window') {
      const meta = (n.metadata && typeof n.metadata === 'object' ? n.metadata : {}) as AnyNode;
      const parentId =
        typeof n.parentId === 'string'
          ? n.parentId
          : typeof n.wallId === 'string'
            ? n.wallId
            : typeof meta.wallId === 'string'
              ? meta.wallId
              : null;
      const host = parentId ? wallById.get(parentId) : undefined;
      let cx = 0;
      let cy = 0;
      let angleRad = 0;
      if (Array.isArray(n.position) && n.position.length >= 3) {
        const px = num(n.position[0]);
        const py = num(n.position[1]);
        const pz = num(n.position[2]);
        if (host) {
          angleRad = Math.atan2(host.by - host.ay, host.bx - host.ax);
          const wallLenMm = Math.hypot(host.bx - host.ax, host.by - host.ay);
          const wx = cadX(px);
          const wy = cadY(pz);
          // Distance from world (wx, wy) to host segment
          const ux = wallLenMm > 1 ? (host.bx - host.ax) / wallLenMm : 1;
          const uy = wallLenMm > 1 ? (host.by - host.ay) / wallLenMm : 0;
          const projT = (wx - host.ax) * ux + (wy - host.ay) * uy;
          const perpDist = Math.abs((wx - host.ax) * -uy + (wy - host.ay) * ux);
          const looksWorldOnWall = Math.abs(pz) > 0.05 && perpDist < 300 && projT >= -200 && projT <= wallLenMm + 200;
          if (looksWorldOnWall) {
            cx = wx;
            cy = wy;
          } else {
            // Standard @pascal-app/core wall-local coordinates: position = [localX_m, centerY_m, 0]
            let localXMm = px * MM;
            if (Math.abs(localXMm) < 1e-3 && typeof n.t === 'number') {
              localXMm = wallLenMm * num(n.t, 0.5);
            } else if (Math.abs(localXMm) < 1e-3) {
              localXMm = wallLenMm * 0.5;
            }
            cx = host.ax + ux * localXMm;
            cy = host.ay + uy * localXMm;
          }
          void py;
        } else {
          cx = cadX(px);
          cy = cadY(pz);
          angleRad = Array.isArray(n.rotation) ? num(n.rotation[1]) : num(n.rotation);
        }
      } else if (host) {
        const t = num(n.t ?? meta.t, 0.5);
        cx = host.ax + (host.bx - host.ax) * t;
        cy = host.ay + (host.by - host.ay) * t;
        angleRad = Math.atan2(host.by - host.ay, host.bx - host.ax);
      } else {
        continue;
      }

      if (n.type === 'door') {
        const wMm = Math.max(600, num(n.width ?? (Array.isArray(n.size) ? n.size[0] : undefined) ?? meta.widthM, 0.9) * MM);
        const hMm = Math.max(1900, num(n.height ?? (Array.isArray(n.size) ? n.size[1] : undefined), 2.1) * MM);
        const dType = String(n.doorType ?? meta.doorType ?? '');
        doors.push({
          id: String(n.id ?? `dr_${doors.length}`),
          wallId: parentId,
          cx,
          cy,
          angleRad,
          widthMm: wMm,
          heightMm: hMm,
          doubleLeaf: wMm >= 1350 || /double/i.test(dType),
          podGlass: /pod|glass/i.test(dType) || meta.glazed === true,
          swingSign: num(meta.swingSign ?? meta.swingNormalSign, 1) >= 0 ? 1 : -1,
        });
      } else {
        const wMm = Math.max(400, num(n.width ?? (Array.isArray(n.size) ? n.size[0] : undefined) ?? meta.widthM, 1.2) * MM);
        const hMm = Math.max(400, num(n.height ?? (Array.isArray(n.size) ? n.size[1] : undefined), 1.2) * MM);
        const sillMm = Math.max(0, num(n.sillHeight ?? meta.sillHeightM, 0.9) * MM);
        windows.push({
          id: String(n.id ?? `wn_${windows.length}`),
          wallId: parentId,
          cx,
          cy,
          angleRad,
          widthMm: wMm,
          sillMm,
          heightMm: hMm,
        });
      }
      continue;
    }

    if (n.type === 'item' && Array.isArray(n.position)) {
      const meta = (n.metadata && typeof n.metadata === 'object' ? n.metadata : {}) as AnyNode;
      if (meta.hidden === true || meta.isGuide === true) continue;
      const hasSemantic =
        meta.source === 'plan-furniture' ||
        meta.architecturalRole !== undefined ||
        typeof n.category === 'string' ||
        Array.isArray(meta.sizeM) ||
        Array.isArray(n.size);
      if (!hasSemantic) continue;
      const pos = n.position as unknown[];
      const sizeArr = Array.isArray(meta.sizeM)
        ? (meta.sizeM as unknown[])
        : Array.isArray(n.size)
          ? [n.size[0], (n.size as unknown[])[2] ?? (n.size as unknown[])[1]]
          : [0.6, 0.6];
      let wMm = Math.max(150, num(sizeArr[0], 0.6) * MM);
      let dMm = Math.max(150, num(sizeArr[1], 0.6) * MM);
      const dims = (n.asset && typeof n.asset === 'object' ? (n.asset as AnyNode).dimensions : null) as unknown[] | null;
      const kind = String(meta.kind ?? n.category ?? 'furniture');
      let hMm = DEFAULT_HEIGHT_BY_KIND[kind] ?? (Array.isArray(n.size) && num((n.size as unknown[])[1]) > 0.2 ? num((n.size as unknown[])[1]) * MM : 850);
      if (Array.isArray(dims) && num(dims[0]) > 0 && num(dims[2]) > 0) {
        const dx = num(dims[0]) * MM;
        const dy = num(dims[1]) * MM;
        const dz = num(dims[2]) * MM;
        if (Math.abs(dx - dMm) + Math.abs(dz - wMm) < Math.abs(dx - wMm) + Math.abs(dz - dMm)) {
          [wMm, dMm] = [dMm, wMm];
        }
        if (dy > 150 && dy < 4000) hMm = dy;
      }
      const rotY = Array.isArray(n.rotation) ? num(n.rotation[1]) : num(n.rotation);
      const spec = meta.geometrySpec && typeof meta.geometrySpec === 'object' ? (meta.geometrySpec as AnyNode) : null;
      let outlineMm: Point2D[] | undefined;
      if (meta.customModel === true && Array.isArray(spec?.outlineM)) {
        const cObj = spec.centerM && typeof spec.centerM === 'object' ? (spec.centerM as AnyNode) : null;
        const scx = num(cObj?.x);
        const scy = num(cObj?.y);
        const pts = (spec.outlineM as AnyNode[])
          .map((p) => {
            const dx = (num(p?.x) - scx) * MM;
            const dy = (num(p?.y) - scy) * MM;
            const rot = rotatePt(dx, -dy, rotY);
            return { x: cadX(num(pos[0])) + rot.x, y: cadY(num(pos[2])) + rot.y };
          })
          .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
        if (pts.length >= 3) outlineMm = pts;
      }
      const product = meta.product && typeof meta.product === 'object' ? (meta.product as AnyNode) : null;
      const productHeight = num(product?.heightM) * MM;
      if (productHeight > 150 && productHeight < 4000) hMm = productHeight;

      const subtype = String(meta.subtype ?? '');
      const isJoinery =
        kind === 'joinery' ||
        meta.customModel === true ||
        /credenza|counter|reception|millwork|kitchen|vanity|cabinet|banquette|booth|wardrobe|canopy/i.test(`${kind} ${subtype} ${String(n.name ?? '')}`);
      const item: ParsedItem = {
        id: String(n.id ?? `it_${items.length}`),
        kind,
        subtype,
        label: String(product?.model ?? n.name ?? subtype ?? kind),
        cx: cadX(num(pos[0])),
        cy: cadY(num(pos[2])),
        wMm,
        dMm,
        hMm,
        elevationMm: Math.max(0, num(pos[1], 0) * MM),
        angleRad: rotY,
        round: meta.shape === 'round' || meta.shape === 'circle',
        isJoinery,
        outlineMm,
        tagKeys: parseItemKeys(meta),
        ...(Array.isArray(product?.finishes) ? { finishes: product.finishes as ParsedItem['finishes'] } : {}),
      };
      const parentPieceId = typeof meta.parentPieceId === 'string' ? meta.parentPieceId : '';
      if (parentPieceId && num(meta.tiledBayCount) > 1) {
        const group = tiledGroups.get(parentPieceId) ?? [];
        group.push(item);
        tiledGroups.set(parentPieceId, group);
      } else {
        items.push(item);
      }
      growBox(bounds, { x: item.cx, y: item.cy }, Math.max(wMm, dMm) / 2);
    }
  }
  // Modular bays of one drawn piece (a tiled boardroom table, a printer on its stand) are one
  // piece on the drawings: one tag, one overall size.
  for (const [parentId, bays] of tiledGroups) items.push(mergeTiledBays(parentId, bays));

  // Match items to BOQ S.N / codes cleanly
  const tagByKey = new Map<string, ShopDrawingBoqTag>();
  for (const row of boqTags) {
    for (const k of row.tagKeys ?? []) {
      if (!tagByKey.has(k)) tagByKey.set(k, row);
    }
  }
  for (const item of items) {
    const hit = item.tagKeys.map((k) => tagByKey.get(k)).find(Boolean);
    if (hit) {
      item.refSn = hit.sn;
      item.code = hit.code;
      if (hit.finishes?.length && !item.finishes?.length) item.finishes = hit.finishes;
    }
  }

  const finalBounds = normalizeBox(bounds, { minX: 0, minY: 0, maxX: 10000, maxY: 8000 });
  return { walls, doors, windows, columns, slabs, ceilings, items, bounds: finalBounds, maxHeightMm };
}

function offsetEntities(entities: CadEntity[], dx: number, dy: number): CadEntity[] {
  const tr = (p: Point2D): Point2D => ({ x: p.x + dx, y: p.y + dy });
  return entities.map((e): CadEntity => {
    switch (e.kind) {
      case 'line':
        return { ...e, a: tr(e.a), b: tr(e.b) };
      case 'polyline':
        return { ...e, vertices: e.vertices.map((v) => ({ ...v, x: v.x + dx, y: v.y + dy })) };
      case 'arc':
      case 'circle':
        return { ...e, center: tr(e.center) };
      case 'text':
        return { ...e, position: tr(e.position) };
      case 'hatch':
        return { ...e, loops: e.loops.map((loop) => loop.map(tr)) };
      case 'dimLinear':
        return { ...e, p1: tr(e.p1), p2: tr(e.p2), dimLinePoint: tr(e.dimLinePoint) };
      case 'insert':
        return { ...e, position: tr(e.position) };
    }
  });
}

function computeEntitiesBounds(entities: readonly CadEntity[], fallback: BoundingBox2D): BoundingBox2D {
  const b = emptyBox();
  for (const e of entities) {
    if (e.kind === 'line') {
      growBox(b, e.a);
      growBox(b, e.b);
    } else if (e.kind === 'polyline') {
      for (const v of e.vertices) growBox(b, v);
    } else if (e.kind === 'arc' || e.kind === 'circle') {
      growBox(b, e.center, e.radius);
    } else if (e.kind === 'text') {
      growBox(b, e.position, e.height * 2);
    } else if (e.kind === 'hatch') {
      for (const loop of e.loops) for (const p of loop) growBox(b, p);
    } else if (e.kind === 'dimLinear') {
      growBox(b, e.p1);
      growBox(b, e.p2);
      growBox(b, e.dimLinePoint, 200);
    } else if (e.kind === 'insert') {
      growBox(b, e.position, 200);
    }
  }
  return normalizeBox(b, fallback);
}

function makeRectVerts(cx: number, cy: number, w: number, d: number, angleRad = 0) {
  const hw = w / 2;
  const hd = d / 2;
  return [
    { x: -hw, y: -hd },
    { x: hw, y: -hd },
    { x: hw, y: hd },
    { x: -hw, y: hd },
  ].map((p) => {
    const r = rotatePt(p.x, p.y, angleRad);
    return { x: cx + r.x, y: cy + r.y };
  });
}

function emitWallPlanEntities(walls: readonly ParsedWall[], opts: { includeHatch: boolean; dashed?: boolean }): CadEntity[] {
  const out: CadEntity[] = [];
  for (const w of walls) {
    const dx = w.bx - w.ax;
    const dy = w.by - w.ay;
    const len = Math.hypot(dx, dy);
    if (len < 10) continue;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy * (w.thicknessMm / 2);
    const ny = ux * (w.thicknessMm / 2);
    const layer = opts.dashed ? 'A-CEIL' : w.glass ? 'A-WALL-GLAZ' : 'A-WALL';

    if (Math.abs(w.sagittaMm) > 2) {
      // Quadratic bulge representation cleanly approximates curved arcs in DXF LWPOLYLINE
      const chord = len;
      const bulge = (2 * w.sagittaMm) / chord;
      out.push({
        kind: 'polyline',
        layer,
        closed: true,
        vertices: [
          { x: w.ax + nx, y: w.ay + ny, bulge },
          { x: w.bx + nx, y: w.by + ny, bulge: 0 },
          { x: w.bx - nx, y: w.by - ny, bulge: -bulge },
          { x: w.ax - nx, y: w.ay - ny, bulge: 0 },
        ],
      });
    } else {
      const loop = [
        { x: w.ax + nx, y: w.ay + ny },
        { x: w.bx + nx, y: w.by + ny },
        { x: w.bx - nx, y: w.by - ny },
        { x: w.ax - nx, y: w.ay - ny },
      ];
      out.push({ kind: 'polyline', layer, closed: true, vertices: loop });
      if (opts.includeHatch && !w.glass) {
        out.push({ kind: 'hatch', layer: 'A-WALL-PATT', pattern: 'ANSI31', loops: [loop], patternScale: 12 });
      }
      if (w.glass) {
        out.push({ kind: 'line', layer, a: { x: w.ax, y: w.ay }, b: { x: w.bx, y: w.by } });
      }
    }
  }
  return out;
}

function emitOpeningsPlanEntities(scene: SceneGeometry, opts: { tags: boolean }): CadEntity[] {
  const out: CadEntity[] = [];
  const wallThick = (id: string | null) => (id && scene.walls.find((w) => w.id === id)?.thicknessMm) || 150;

  for (const d of scene.doors) {
    const ux = Math.cos(d.angleRad);
    const uy = Math.sin(d.angleRad);
    const nx = -uy;
    const ny = ux;
    const t = wallThick(d.wallId) * 0.55;
    const hw = d.widthMm / 2;
    const jambA = { x: d.cx - ux * hw, y: d.cy - uy * hw };
    const jambB = { x: d.cx + ux * hw, y: d.cy + uy * hw };

    // Opening jamb ticks
    out.push(
      { kind: 'line', layer: 'A-DOOR', a: { x: jambA.x - nx * t, y: jambA.y - ny * t }, b: { x: jambA.x + nx * t, y: jambA.y + ny * t } },
      { kind: 'line', layer: 'A-DOOR', a: { x: jambB.x - nx * t, y: jambB.y - ny * t }, b: { x: jambB.x + nx * t, y: jambB.y + ny * t } },
    );
    const baseDeg = (d.angleRad * 180) / Math.PI;
    if (d.doubleLeaf) {
      const leafL = hw;
      out.push(
        { kind: 'line', layer: 'A-DOOR', a: jambA, b: { x: jambA.x + nx * d.swingSign * leafL, y: jambA.y + ny * d.swingSign * leafL } },
        { kind: 'line', layer: 'A-DOOR', a: jambB, b: { x: jambB.x + nx * d.swingSign * leafL, y: jambB.y + ny * d.swingSign * leafL } },
        {
          kind: 'arc',
          layer: 'A-DOOR',
          center: jambA,
          radius: leafL,
          startAngleDeg: d.swingSign > 0 ? baseDeg : baseDeg - 90,
          endAngleDeg: d.swingSign > 0 ? baseDeg + 90 : baseDeg,
        },
        {
          kind: 'arc',
          layer: 'A-DOOR',
          center: jambB,
          radius: leafL,
          startAngleDeg: d.swingSign > 0 ? baseDeg + 90 : baseDeg + 180,
          endAngleDeg: d.swingSign > 0 ? baseDeg + 180 : baseDeg + 270,
        },
      );
    } else {
      const tip = { x: jambA.x + nx * d.swingSign * d.widthMm, y: jambA.y + ny * d.swingSign * d.widthMm };
      out.push(
        { kind: 'line', layer: 'A-DOOR', a: jambA, b: tip },
        {
          kind: 'arc',
          layer: 'A-DOOR',
          center: jambA,
          radius: d.widthMm,
          startAngleDeg: d.swingSign > 0 ? baseDeg : baseDeg - 90,
          endAngleDeg: d.swingSign > 0 ? baseDeg + 90 : baseDeg,
        },
      );
    }
    if (opts.tags) {
      out.push({
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: d.cx + nx * d.swingSign * 260, y: d.cy + ny * d.swingSign * 260 },
        height: 120,
        text: `D-${Math.round(d.widthMm / 100)}`,
        hAlign: 'center',
        vAlign: 'middle',
      });
    }
  }

  for (const win of scene.windows) {
    const ux = Math.cos(win.angleRad);
    const uy = Math.sin(win.angleRad);
    const nx = -uy;
    const ny = ux;
    const t = wallThick(win.wallId) * 0.48;
    const hw = win.widthMm / 2;
    const p1 = { x: win.cx - ux * hw, y: win.cy - uy * hw };
    const p2 = { x: win.cx + ux * hw, y: win.cy + uy * hw };
    // Outer frame + twin glazing mullions
    out.push(
      { kind: 'line', layer: 'A-WIND', a: { x: p1.x - nx * t, y: p1.y - ny * t }, b: { x: p2.x - nx * t, y: p2.y - ny * t } },
      { kind: 'line', layer: 'A-WIND', a: { x: p1.x + nx * t, y: p1.y + ny * t }, b: { x: p2.x + nx * t, y: p2.y + ny * t } },
      { kind: 'line', layer: 'A-WIND', a: p1, b: p2 },
    );
    if (opts.tags) {
      out.push({
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: win.cx + nx * (t + 240), y: win.cy + ny * (t + 240) },
        height: 110,
        text: `W-${Math.round(win.widthMm / 100)}`,
        hAlign: 'center',
        vAlign: 'middle',
      });
    }
  }

  for (const col of scene.columns) {
    const loop = makeRectVerts(col.cx, col.cy, col.wMm, col.dMm, col.angleRad);
    out.push(
      { kind: 'polyline', layer: 'A-COLS', closed: true, vertices: loop },
      { kind: 'line', layer: 'A-COLS', a: loop[0]!, b: loop[2]! },
      { kind: 'line', layer: 'A-COLS', a: loop[1]!, b: loop[3]! },
      { kind: 'hatch', layer: 'A-COLS', pattern: 'SOLID', loops: [loop] },
    );
  }
  return out;
}

function emitItemsPlanEntities(items: readonly ParsedItem[], opts: { tags: boolean }): CadEntity[] {
  const out: CadEntity[] = [];
  let ffIndex = 0;
  for (const it of items) {
    const layer = it.isJoinery ? 'A-MILL' : 'A-FURN';
    if (it.outlineMm && it.outlineMm.length >= 3) {
      out.push({ kind: 'polyline', layer, closed: true, vertices: it.outlineMm });
    } else if (it.round) {
      out.push({ kind: 'circle', layer, center: { x: it.cx, y: it.cy }, radius: Math.max(it.wMm, it.dMm) / 2 });
    } else {
      const rect = makeRectVerts(it.cx, it.cy, it.wMm, it.dMm, it.angleRad);
      out.push({ kind: 'polyline', layer, closed: true, vertices: rect });
    }
    if (opts.tags) {
      // Every piece is tagged: BOQ refs where they exist, otherwise a running
      // FF-n so untagged furniture still reads on the sheet and in the DXF.
      const tag = it.refSn ? `#${it.refSn}` : `FF-${String((ffIndex += 1)).padStart(2, '0')}`;
      const tagR = Math.max(120, Math.min(220, Math.min(it.wMm, it.dMm) * 0.32));
      out.push(
        { kind: 'circle', layer: 'A-ANNO-TAGS', center: { x: it.cx, y: it.cy }, radius: tagR },
        {
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: it.cx, y: it.cy },
          height: 95,
          text: tag,
          hAlign: 'center',
          vAlign: 'middle',
        },
      );
      // Size callout under larger pieces, offset along the item's own up axis.
      if (Math.min(it.wMm, it.dMm) >= 600) {
        const off = Math.min(it.wMm, it.dMm) / 2 + 240;
        const rot = rotatePt(0, off, it.angleRad);
        out.push({
          kind: 'text',
          layer: 'A-ANNO-TAGS',
          position: { x: it.cx + rot.x, y: it.cy + rot.y },
          height: 80,
          text: `${Math.round(it.wMm)}x${Math.round(it.dMm)}`,
          hAlign: 'center',
          vAlign: 'middle',
        });
      }
    }
  }
  return out;
}

function emitPlanDimensionChains(scene: SceneGeometry): CadEntity[] {
  const out: CadEntity[] = [];
  const { minX, minY, maxX, maxY } = scene.bounds;
  const spanX = Math.max(1000, maxX - minX);
  const spanY = Math.max(1000, maxY - minY);

  // Overall West-East and South-North bounds dimensions (spaced clear of window tags and section arrows)
  out.push(
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: minX, y: maxY },
      p2: { x: maxX, y: maxY },
      dimLinePoint: { x: (minX + maxX) / 2, y: maxY + 1350 },
      textOverride: `${Math.round(spanX)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: minX, y: minY },
      p2: { x: maxX, y: minY },
      dimLinePoint: { x: (minX + maxX) / 2, y: minY - 1350 },
      textOverride: `${Math.round(spanX)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: minX, y: minY },
      p2: { x: minX, y: maxY },
      dimLinePoint: { x: minX - 1350, y: (minY + maxY) / 2 },
      textOverride: `${Math.round(spanY)}`,
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: maxX, y: minY },
      p2: { x: maxX, y: maxY },
      dimLinePoint: { x: maxX + 1350, y: (minY + maxY) / 2 },
      textOverride: `${Math.round(spanY)}`,
    },
  );

  // Top 18 longest distinct wall runs dimensioned along interior face
  const sortedWalls = [...scene.walls]
    .map((w) => ({ w, len: Math.hypot(w.bx - w.ax, w.by - w.ay) }))
    .filter(({ len }) => len >= 1200)
    .sort((a, b) => b.len - a.len)
    .slice(0, 18);

  for (const { w, len } of sortedWalls) {
    const ux = (w.bx - w.ax) / len;
    const uy = (w.by - w.ay) / len;
    const nx = -uy * 620;
    const ny = ux * 620;
    out.push({
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: w.ax, y: w.ay },
      p2: { x: w.bx, y: w.by },
      dimLinePoint: { x: (w.ax + w.bx) / 2 + nx, y: (w.ay + w.by) / 2 + ny },
      textOverride: `${Math.round(len)}`,
    });
  }

  // Section cut callout lines across plan centroids, well clear of overall dimensions
  const midY = (minY + maxY) / 2;
  const midX = (minX + maxX) / 2;
  out.push(
    { kind: 'line', layer: 'A-ANNO-SYMB', a: { x: minX - 2100, y: midY }, b: { x: maxX + 2100, y: midY } },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: minX - 2100, y: midY }, rotationDeg: 0 },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: maxX + 2100, y: midY }, rotationDeg: 180 },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: minX - 2550, y: midY }, height: 220, text: 'A', hAlign: 'center', vAlign: 'middle' },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: maxX + 2550, y: midY }, height: 220, text: 'A', hAlign: 'center', vAlign: 'middle' },
    { kind: 'line', layer: 'A-ANNO-SYMB', a: { x: midX, y: minY - 2100 }, b: { x: midX, y: maxY + 2100 } },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: midX, y: minY - 2100 }, rotationDeg: 90 },
    { kind: 'insert', layer: 'A-ANNO-SYMB', blockName: 'SECT_ARROW', position: { x: midX, y: maxY + 2100 }, rotationDeg: 270 },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: midX, y: minY - 2550 }, height: 220, text: 'B', hAlign: 'center', vAlign: 'middle' },
    { kind: 'text', layer: 'A-ANNO-SYMB', position: { x: midX, y: maxY + 2550 }, height: 220, text: 'B', hAlign: 'center', vAlign: 'middle' },
  );
  return out;
}

interface ProjectedBox3D {
  u0: number;
  u1: number;
  z0: number;
  z1: number;
  depth: number;
  kind: 'wall' | 'opening' | 'item' | 'col';
  label?: string;
}

/**
 * Orthographic 3D -> 2D projection with depth-interval HLR occlusion.
 * Projects walls (with door/window cutouts), columns, and furniture items
 * onto `(horizontal U, vertical elevation Z)`. Foreground solid walls occlude
 * background walls/items while windows and doors punch transparent apertures.
 */
function buildElevationView(
  scene: SceneGeometry,
  dir: 'NORTH' | 'SOUTH' | 'EAST' | 'WEST',
): CadEntity[] {
  const out: CadEntity[] = [];
  const proj = (x: number, y: number): { u: number; depth: number } => {
    switch (dir) {
      case 'SOUTH': // looking +Y (towards north wall)
        return { u: x, depth: y };
      case 'NORTH': // looking -Y (towards south wall)
        return { u: -x, depth: -y };
      case 'EAST': // looking -X (from east looking west)
        return { u: -y, depth: -x };
      case 'WEST': // looking +X (from west looking east)
        return { u: y, depth: x };
    }
  };

  const boxes: ProjectedBox3D[] = [];
  for (const w of scene.walls) {
    const a = proj(w.ax, w.ay);
    const b = proj(w.bx, w.by);
    const u0 = Math.min(a.u, b.u);
    const u1 = Math.max(a.u, b.u);
    if (u1 - u0 < 60) continue;
    const depth = (a.depth + b.depth) * 0.5;
    boxes.push({ u0, u1, z0: 0, z1: w.heightMm, depth, kind: 'wall' });

    for (const d of scene.doors) {
      if (d.wallId && d.wallId !== w.id) continue;
      const ux = Math.cos(d.angleRad) * (d.widthMm / 2);
      const uy = Math.sin(d.angleRad) * (d.widthMm / 2);
      const p1 = proj(d.cx - ux, d.cy - uy);
      const p2 = proj(d.cx + ux, d.cy + uy);
      const ou0 = Math.min(p1.u, p2.u);
      const ou1 = Math.max(p1.u, p2.u);
      if (ou1 > u0 && ou0 < u1 && (!d.wallId ? Math.abs(p1.depth - depth) < 400 : true)) {
        boxes.push({ u0: Math.max(u0, ou0), u1: Math.min(u1, ou1), z0: 0, z1: d.heightMm, depth: depth - 5, kind: 'opening', label: 'DR' });
      }
    }
    for (const win of scene.windows) {
      if (win.wallId && win.wallId !== w.id) continue;
      const ux = Math.cos(win.angleRad) * (win.widthMm / 2);
      const uy = Math.sin(win.angleRad) * (win.widthMm / 2);
      const p1 = proj(win.cx - ux, win.cy - uy);
      const p2 = proj(win.cx + ux, win.cy + uy);
      const ou0 = Math.min(p1.u, p2.u);
      const ou1 = Math.max(p1.u, p2.u);
      if (ou1 > u0 && ou0 < u1 && (!win.wallId ? Math.abs(p1.depth - depth) < 400 : true)) {
        boxes.push({ u0: Math.max(u0, ou0), u1: Math.min(u1, ou1), z0: win.sillMm, z1: win.sillMm + win.heightMm, depth: depth - 5, kind: 'opening', label: 'WN' });
      }
    }
  }

  for (const col of scene.columns) {
    const corners = makeRectVerts(col.cx, col.cy, col.wMm, col.dMm, col.angleRad).map((p) => proj(p.x, p.y));
    const u0 = Math.min(...corners.map((c) => c.u));
    const u1 = Math.max(...corners.map((c) => c.u));
    const depth = Math.min(...corners.map((c) => c.depth));
    boxes.push({ u0, u1, z0: 0, z1: col.heightMm, depth, kind: 'col' });
  }

  for (const it of scene.items) {
    const pts = it.outlineMm && it.outlineMm.length >= 3
      ? it.outlineMm
      : makeRectVerts(it.cx, it.cy, it.wMm, it.dMm, it.angleRad);
    const pr = pts.map((p) => proj(p.x, p.y));
    const u0 = Math.min(...pr.map((c) => c.u));
    const u1 = Math.max(...pr.map((c) => c.u));
    const depth = Math.min(...pr.map((c) => c.depth));
    boxes.push({
      u0,
      u1,
      z0: it.elevationMm,
      z1: it.elevationMm + it.hMm,
      depth,
      kind: 'item',
      label: it.refSn ? `#${it.refSn}` : undefined,
    });
  }

  // Sort front-to-back by depth; subtract occluded solid wall spans for simple HLR
  boxes.sort((a, b) => a.depth - b.depth);
  const opaqueWallSpans: { u0: number; u1: number; z1: number }[] = [];
  const allU0 = boxes.length ? Math.min(...boxes.map((b) => b.u0)) : 0;
  const allU1 = boxes.length ? Math.max(...boxes.map((b) => b.u1)) : 10000;

  // Ground datum + slab band + ceiling line
  out.push(
    { kind: 'line', layer: 'A-SLAB', a: { x: allU0 - 600, y: 0 }, b: { x: allU1 + 600, y: 0 } },
    { kind: 'line', layer: 'A-SLAB', a: { x: allU0 - 600, y: -200 }, b: { x: allU1 + 600, y: -200 } },
    { kind: 'hatch', layer: 'A-SECT-PATT', pattern: 'ANSI31', patternScale: 15, loops: [[
      { x: allU0 - 300, y: -200 },
      { x: allU1 + 300, y: -200 },
      { x: allU1 + 300, y: 0 },
      { x: allU0 - 300, y: 0 },
    ]] },
    { kind: 'line', layer: 'A-CEIL', a: { x: allU0 - 400, y: scene.maxHeightMm }, b: { x: allU1 + 400, y: scene.maxHeightMm } },
  );

  for (const b of boxes) {
    const fullyOccluded =
      b.kind === 'item' &&
      opaqueWallSpans.some((w) => w.u0 <= b.u0 + 40 && w.u1 >= b.u1 - 40 && w.z1 >= b.z1);
    const layer =
      b.kind === 'opening'
        ? (b.label === 'DR' ? 'A-DOOR' : 'A-WIND')
        : fullyOccluded
          ? 'A-ELEV-HID'
          : b.kind === 'item'
            ? 'A-FURN'
            : 'A-ELEV-VIS';

    const rect: Point2D[] = [
      { x: b.u0, y: b.z0 },
      { x: b.u1, y: b.z0 },
      { x: b.u1, y: b.z1 },
      { x: b.u0, y: b.z1 },
    ];
    out.push({ kind: 'polyline', layer, closed: true, vertices: rect });
    if (b.kind === 'opening') {
      // Tag every opening on the elevation so the sheet carries the same
      // door/window references as the plan and the FF&E sheet.
      out.push({
        kind: 'text',
        layer: 'A-ANNO-TAGS',
        position: { x: (b.u0 + b.u1) / 2, y: b.z1 + 160 },
        height: 120,
        text: `${b.label}-${Math.round(b.u1 - b.u0)}`,
        hAlign: 'center',
        vAlign: 'middle',
      });
    }
    if (b.kind === 'opening' && b.label === 'WN') {
      const midU = (b.u0 + b.u1) * 0.5;
      out.push(
        { kind: 'line', layer: 'A-WIND', a: { x: midU, y: b.z0 }, b: { x: midU, y: b.z1 } },
        { kind: 'line', layer: 'A-WIND', a: { x: b.u0 + 45, y: b.z0 + 45 }, b: { x: b.u1 - 45, y: b.z0 + 45 } },
      );
    }
    if (b.kind === 'wall' && !scene.walls.some((w) => Math.abs((proj(w.ax, w.ay).u + proj(w.bx, w.by).u) * 0.5 - (b.u0 + b.u1) * 0.5) < 10 && w.glass)) {
      opaqueWallSpans.push({ u0: b.u0, u1: b.u1, z1: b.z1 });
    }
  }

  // Height dimension string + title
  out.push(
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: allU1 + 350, y: 0 },
      p2: { x: allU1 + 350, y: scene.maxHeightMm },
      dimLinePoint: { x: allU1 + 800, y: scene.maxHeightMm * 0.5 },
      textOverride: `${Math.round(scene.maxHeightMm)}`,
    },
    {
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: allU0, y: -650 },
      height: 180,
      text: `${dir} ELEVATION`,
    },
    {
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: allU0 - 580, y: 80 },
      height: 100,
      text: 'FFL +0.000',
    },
    {
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: allU0 - 580, y: scene.maxHeightMm + 80 },
      height: 100,
      text: `CLG +${(scene.maxHeightMm / 1000).toFixed(3)}`,
    },
  );
  return out;
}

/**
 * Slices an orthogonal cross-section across `cutVal` along `axis`:
 * - `'X'` slices horizontally at Y = cutVal looking +Y (North) -> Section A-A
 * - `'Y'` slices vertically at X = cutVal looking +X (East) -> Section B-B
 */
function buildCrossSectionView(scene: SceneGeometry, axis: 'X' | 'Y'): CadEntity[] {
  const out: CadEntity[] = [];
  const { minX, minY, maxX, maxY } = scene.bounds;
  const cutCoord = axis === 'X' ? (minY + maxY) * 0.5 : (minX + maxX) * 0.5;
  const uMin = axis === 'X' ? minX : minY;
  const uMax = axis === 'X' ? maxX : maxY;

  // Slab cut rectangle across building width
  out.push(
    {
      kind: 'polyline',
      layer: 'A-SECT-CUT',
      closed: true,
      vertices: [
        { x: uMin - 400, y: -220 },
        { x: uMax + 400, y: -220 },
        { x: uMax + 400, y: 0 },
        { x: uMin - 400, y: 0 },
      ],
    },
    {
      kind: 'hatch',
      layer: 'A-SECT-PATT',
      pattern: 'ANSI31',
      patternScale: 14,
      loops: [[
        { x: uMin - 400, y: -220 },
        { x: uMax + 400, y: -220 },
        { x: uMax + 400, y: 0 },
        { x: uMin - 400, y: 0 },
      ]],
    },
  );

  // Intersect walls with the cut plane
  for (const w of scene.walls) {
    const aOrtho = axis === 'X' ? w.ay : w.ax;
    const bOrtho = axis === 'X' ? w.by : w.bx;
    const aPara = axis === 'X' ? w.ax : w.ay;
    const bPara = axis === 'X' ? w.bx : w.by;

    const minO = Math.min(aOrtho, bOrtho) - w.thicknessMm * 0.5;
    const maxO = Math.max(aOrtho, bOrtho) + w.thicknessMm * 0.5;
    if (cutCoord >= minO && cutCoord <= maxO) {
      let u0 = Math.min(aPara, bPara);
      let u1 = Math.max(aPara, bPara);
      if (u1 - u0 < w.thicknessMm * 1.2) {
        const midU = (u0 + u1) * 0.5;
        u0 = midU - w.thicknessMm * 0.5;
        u1 = midU + w.thicknessMm * 0.5;
      }
      const cutPoly = [
        { x: u0, y: 0 },
        { x: u1, y: 0 },
        { x: u1, y: w.heightMm },
        { x: u0, y: w.heightMm },
      ];
      out.push(
        { kind: 'polyline', layer: 'A-SECT-CUT', closed: true, vertices: cutPoly },
        { kind: 'hatch', layer: 'A-SECT-PATT', pattern: w.glass ? 'ANSI37' : 'ANSI31', patternScale: 10, loops: [cutPoly] },
      );
    } else if ((axis === 'X' && (aOrtho + bOrtho) * 0.5 > cutCoord) || (axis === 'Y' && (aOrtho + bOrtho) * 0.5 > cutCoord)) {
      // Background wall beyond cut plane shown as elevation lines
      const u0 = Math.min(aPara, bPara);
      const u1 = Math.max(aPara, bPara);
      if (u1 - u0 > 50) {
        out.push({
          kind: 'polyline',
          layer: 'A-ELEV-VIS',
          closed: true,
          vertices: [
            { x: u0, y: 0 },
            { x: u1, y: 0 },
            { x: u1, y: w.heightMm },
            { x: u0, y: w.heightMm },
          ],
        });
      }
    }
  }

  // Doors/windows on walls beyond the cut plane + furniture sliced by cut band
  for (const it of scene.items) {
    const itemDepth = axis === 'X' ? it.cy : it.cx;
    const itemU = axis === 'X' ? it.cx : it.cy;
    const span = axis === 'X' ? it.wMm : it.dMm;
    if (itemDepth >= cutCoord - 800) {
      out.push({
        kind: 'polyline',
        layer: 'A-FURN',
        closed: true,
        vertices: [
          { x: itemU - span * 0.5, y: it.elevationMm },
          { x: itemU + span * 0.5, y: it.elevationMm },
          { x: itemU + span * 0.5, y: it.elevationMm + it.hMm },
          { x: itemU - span * 0.5, y: it.elevationMm + it.hMm },
        ],
      });
    }
  }

  // Ceiling slab cap (same poché as the ground slab so the cut reads consistently)
  const capLoop: Point2D[] = [
    { x: uMin - 400, y: scene.maxHeightMm },
    { x: uMax + 400, y: scene.maxHeightMm },
    { x: uMax + 400, y: scene.maxHeightMm + 160 },
    { x: uMin - 400, y: scene.maxHeightMm + 160 },
  ];
  out.push(
    { kind: 'polyline', layer: 'A-SECT-CUT', closed: true, vertices: capLoop },
    {
      kind: 'hatch',
      layer: 'A-SECT-PATT',
      pattern: 'ANSI31',
      patternScale: 10,
      loops: [capLoop],
    },
    {
      kind: 'dimLinear',
      layer: 'A-ANNO-DIMS',
      p1: { x: uMax + 350, y: 0 },
      p2: { x: uMax + 350, y: scene.maxHeightMm },
      dimLinePoint: { x: uMax + 800, y: scene.maxHeightMm * 0.5 },
      textOverride: `${Math.round(scene.maxHeightMm)}`,
    },
    {
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: uMin, y: -550 },
      height: 180,
      text: axis === 'X' ? 'SECTION A-A (LONGITUDINAL)' : 'SECTION B-B (TRANSVERSE)',
    },
  );
  return out;
}

function buildJoineryDetailsView(items: readonly ParsedItem[]): CadEntity[] {
  const joinery = items.filter((it) => it.isJoinery);
  if (!joinery.length) return [];
  const seen = new Map<string, ParsedItem>();
  for (const j of joinery) {
    const key = `${j.label}|${Math.round(j.wMm)}x${Math.round(j.dMm)}x${Math.round(j.hMm)}`;
    if (!seen.has(key)) seen.set(key, j);
  }
  const unique = [...seen.values()].slice(0, 4);
  const out: CadEntity[] = [];
  let cursorX = 0;

  for (const j of unique) {
    const w = Math.max(400, j.wMm);
    const d = Math.max(300, j.dMm);
    const h = Math.max(400, j.hMm);
    // 1) Top Plan View
    out.push(
      { kind: 'polyline', layer: 'A-MILL', closed: true, vertices: makeRectVerts(cursorX + w / 2, d / 2, w, d) },
      { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: cursorX, y: -220 }, height: 95, text: 'PLAN VIEW' },
      { kind: 'dimLinear', layer: 'A-ANNO-DIMS', p1: { x: cursorX, y: d }, p2: { x: cursorX + w, y: d }, dimLinePoint: { x: cursorX + w / 2, y: d + 280 }, textOverride: `${Math.round(w)}` },
      { kind: 'dimLinear', layer: 'A-ANNO-DIMS', p1: { x: cursorX + w, y: 0 }, p2: { x: cursorX + w, y: d }, dimLinePoint: { x: cursorX + w + 280, y: d / 2 }, textOverride: `${Math.round(d)}` },
    );
    // 2) Front Elevation View
    const ey = d + 900;
    out.push(
      { kind: 'polyline', layer: 'A-MILL', closed: true, vertices: makeRectVerts(cursorX + w / 2, ey + h / 2, w, h) },
      { kind: 'line', layer: 'A-MILL', a: { x: cursorX, y: ey + h - 40 }, b: { x: cursorX + w, y: ey + h - 40 } }, // counter top line
      { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: cursorX, y: ey - 220 }, height: 95, text: 'FRONT ELEVATION' },
      { kind: 'dimLinear', layer: 'A-ANNO-DIMS', p1: { x: cursorX + w, y: ey }, p2: { x: cursorX + w, y: ey + h }, dimLinePoint: { x: cursorX + w + 280, y: ey + h / 2 }, textOverride: `${Math.round(h)}` },
    );
    // 3) Side End View
    const sx = cursorX + w + 900;
    out.push(
      { kind: 'polyline', layer: 'A-MILL', closed: true, vertices: makeRectVerts(sx + d / 2, ey + h / 2, d, h) },
      { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: sx, y: ey - 220 }, height: 95, text: 'SIDE SECTION' },
    );
    // Header label + finish summary
    const finishText = (j.finishes ?? []).slice(0, 2).map((f) => `${f.role}:${f.name}`).join(' | ');
    out.push({
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: cursorX, y: ey + h + 380 },
      height: 130,
      text: `${j.refSn ? `[#${j.refSn}] ` : ''}${j.label}${finishText ? ` — ${finishText}` : ''}`,
    });
    cursorX += w + d + 2400;
  }
  return out;
}

function buildSheetSpec(
  sheetNumber: string,
  title: string,
  discipline: CadSheetSpec['discipline'],
  modelBounds: BoundingBox2D,
  visibleLayers: string[],
): CadSheetSpec {
  const modelW = Math.max(1000, modelBounds.maxX - modelBounds.minX);
  const modelH = Math.max(1000, modelBounds.maxY - modelBounds.minY);
  const scaleDenominator = pickNiceScale(modelW, modelH);
  const allLayerNames = SHOP_DRAWING_LAYERS.map((l) => l.name);
  const visSet = new Set(visibleLayers);
  const frozenLayers = allLayerNames.filter((name) => !visSet.has(name));

  return {
    sheetNumber,
    title,
    discipline,
    paper: 'A3',
    widthMm: ISO_A3.widthMm,
    heightMm: ISO_A3.heightMm,
    modelBounds,
    scaleDenominator,
    visibleLayers,
    viewport: {
      paperCenter: { x: (VP_BOX.x0 + VP_BOX.x1) / 2, y: (VP_BOX.y0 + VP_BOX.y1) / 2 },
      paperWidth: VP_BOX.x1 - VP_BOX.x0,
      paperHeight: VP_BOX.y1 - VP_BOX.y0,
      modelCenter: {
        x: (modelBounds.minX + modelBounds.maxX) / 2,
        y: (modelBounds.minY + modelBounds.maxY) / 2,
      },
      scaleDenominator,
      frozenLayers,
    },
  };
}

/** Builds the complete multi-sheet Shop-Drawing CAD database from a live Pascal scene. */
export function buildShopDrawingDocument(
  rawNodes: Record<string, unknown>,
  opts: {
    projectMeta?: ShopDrawingProjectMeta;
    boqTags?: readonly ShopDrawingBoqTag[];
  } = {},
): ShopDrawingDocument {
  const boqTags = opts.boqTags ?? [];
  const meta: Required<ShopDrawingProjectMeta> = {
    projectName: opts.projectMeta?.projectName?.trim() || 'Design & Build Project',
    clientName: opts.projectMeta?.clientName?.trim() || 'Client',
    company: opts.projectMeta?.company?.trim() || 'Design & Build Studio',
    consultant: opts.projectMeta?.consultant?.trim() || 'Lead Consultant',
    revision: opts.projectMeta?.revision?.trim() || 'R0',
    date: opts.projectMeta?.date?.trim() || new Date().toISOString().slice(0, 10),
    drawingPrefix: opts.projectMeta?.drawingPrefix?.trim() || 'A',
  };

  const scene = parseSceneGeometry(rawNodes, boqTags);
  const b = scene.bounds;
  const planSpanX = Math.max(6000, b.maxX - b.minX);
  const planSpanY = Math.max(6000, b.maxY - b.minY);
  // Generous viewport isolation spacing ensures zero neighbor bleed in 1:50-1:200 A3 mviews
  const stepX = Math.max(90000, planSpanX * 5 + 35000);
  const stepY = Math.max(65000, Math.max(planSpanY, scene.maxHeightMm) * 5 + 25000);

  const normalizeX0 = (ents: CadEntity[]): CadEntity[] => {
    const eb = computeEntitiesBounds(ents, { minX: 0, minY: 0, maxX: 1000, maxY: 1000 });
    return offsetEntities(ents, -eb.minX, 0);
  };

  const modelEntities: CadEntity[] = [];
  const sheets: CadSheetSpec[] = [];

  const registerRegion = (
    sheetNumber: string,
    title: string,
    discipline: CadSheetSpec['discipline'],
    rawEnts: CadEntity[],
    originDx: number,
    originDy: number,
    visibleLayers: string[],
  ) => {
    const rawBounds = computeEntitiesBounds(rawEnts, b);
    const shifted = offsetEntities(rawEnts, originDx - rawBounds.minX, originDy - rawBounds.minY);
    modelEntities.push(...shifted);
    const sheetBounds = computeEntitiesBounds(shifted, b);
    sheets.push(buildSheetSpec(sheetNumber, title, discipline, sheetBounds, visibleLayers));
  };

  // Row 0: Plans (A-101, A-102, A-103)
  const planWallsWithHatch = emitWallPlanEntities(scene.walls, { includeHatch: true });
  const openingsTagged = emitOpeningsPlanEntities(scene, { tags: true });
  const openingsClean = emitOpeningsPlanEntities(scene, { tags: false });
  const planDims = emitPlanDimensionChains(scene);
  registerRegion(
    `${meta.drawingPrefix}-101`,
    'DIMENSIONED PARTITION & SETTING-OUT PLAN',
    'Architectural',
    [...planWallsWithHatch, ...openingsTagged, ...planDims],
    0,
    0,
    ['A-WALL', 'A-WALL-PATT', 'A-WALL-GLAZ', 'A-DOOR', 'A-WIND', 'A-COLS', 'A-ANNO-DIMS', 'A-ANNO-TAGS', 'A-ANNO-SYMB'],
  );

  const itemsTagged = emitItemsPlanEntities(scene.items, { tags: true });
  registerRegion(
    `${meta.drawingPrefix}-102`,
    'FF&E, SANITARY & EQUIPMENT LAYOUT PLAN',
    'FF&E',
    [...emitWallPlanEntities(scene.walls, { includeHatch: false }), ...openingsClean, ...itemsTagged, ...planDims.slice(0, 4)],
    stepX,
    0,
    ['A-WALL', 'A-WALL-GLAZ', 'A-DOOR', 'A-WIND', 'A-COLS', 'A-FURN', 'A-MILL', 'A-ANNO-DIMS', 'A-ANNO-TAGS'],
  );

  const rcpEnts: CadEntity[] = [...emitWallPlanEntities(scene.walls, { includeHatch: false, dashed: true })];
  for (const s of scene.slabs) {
    rcpEnts.push({ kind: 'polyline', layer: 'A-SLAB', closed: true, vertices: s.poly });
  }
  for (const c of scene.ceilings) {
    const poly = c.poly ?? makeRectVerts(c.cx, c.cy, c.wMm, c.dMm);
    rcpEnts.push(
      { kind: 'polyline', layer: 'A-CEIL', closed: true, vertices: poly },
      { kind: 'text', layer: 'A-ANNO-TAGS', position: { x: c.cx, y: c.cy }, height: 130, text: c.label, hAlign: 'center', vAlign: 'middle' },
    );
  }
  if (scene.ceilings.length === 0) {
    rcpEnts.push({
      kind: 'text',
      layer: 'A-ANNO-TAGS',
      position: { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 },
      height: 160,
      text: `SOFFIT LEVEL +${Math.round(scene.maxHeightMm)}mm AFFL`,
      hAlign: 'center',
      vAlign: 'middle',
    });
  }
  registerRegion(
    `${meta.drawingPrefix}-103`,
    'REFLECTED CEILING PLAN (RCP)',
    'RCP',
    rcpEnts,
    stepX * 2,
    0,
    ['A-CEIL', 'A-SLAB', 'A-COLS', 'A-ANNO-TAGS'],
  );

  // Row 1: Orthographic Building Elevations (North/South, East/West), left-aligned vertically
  const elevSouth = normalizeX0(buildElevationView(scene, 'SOUTH'));
  const elevNorth = normalizeX0(buildElevationView(scene, 'NORTH'));
  const elevNS = [...elevSouth, ...offsetEntities(elevNorth, 0, scene.maxHeightMm + 3000)];
  registerRegion(
    `${meta.drawingPrefix}-201`,
    'INTERIOR / BUILDING ELEVATIONS — SOUTH & NORTH',
    'Elevations',
    elevNS,
    0,
    -stepY,
    ['A-ELEV-VIS', 'A-ELEV-HID', 'A-DOOR', 'A-WIND', 'A-SLAB', 'A-CEIL', 'A-FURN', 'A-SECT-PATT', 'A-ANNO-DIMS', 'A-ANNO-TAGS'],
  );

  const elevEast = normalizeX0(buildElevationView(scene, 'EAST'));
  const elevWest = normalizeX0(buildElevationView(scene, 'WEST'));
  const elevEW = [...elevEast, ...offsetEntities(elevWest, 0, scene.maxHeightMm + 3000)];
  registerRegion(
    `${meta.drawingPrefix}-202`,
    'INTERIOR / BUILDING ELEVATIONS — EAST & WEST',
    'Elevations',
    elevEW,
    stepX,
    -stepY,
    ['A-ELEV-VIS', 'A-ELEV-HID', 'A-DOOR', 'A-WIND', 'A-SLAB', 'A-CEIL', 'A-FURN', 'A-SECT-PATT', 'A-ANNO-DIMS', 'A-ANNO-TAGS'],
  );

  // Row 2: Building Cross-Sections (A-A and B-B), left-aligned vertically
  const secA = normalizeX0(buildCrossSectionView(scene, 'X'));
  const secB = normalizeX0(buildCrossSectionView(scene, 'Y'));
  const secBoth = [...secA, ...offsetEntities(secB, 0, scene.maxHeightMm + 3000)];
  registerRegion(
    `${meta.drawingPrefix}-301`,
    'BUILDING CROSS SECTIONS — SECTION A-A & SECTION B-B',
    'Sections',
    secBoth,
    0,
    -stepY * 2,
    ['A-SECT-CUT', 'A-SECT-PATT', 'A-ELEV-VIS', 'A-FURN', 'A-ANNO-DIMS', 'A-ANNO-TAGS'],
  );

  // Row 3: Custom Joinery Shop Drawings (when present)
  const joineryEnts = buildJoineryDetailsView(scene.items);
  if (joineryEnts.length > 0) {
    registerRegion(
      'J-101',
      'CUSTOM JOINERY & CASEWORK SHOP DETAILS',
      'Joinery',
      joineryEnts,
      0,
      -stepY * 3,
      ['A-MILL', 'A-ANNO-DIMS', 'A-ANNO-TAGS'],
    );
  }

  const blocks: CadBlockDef[] = [
    {
      name: 'SECT_ARROW',
      basePoint: { x: 0, y: 0 },
      entities: [
        { kind: 'circle', layer: 'A-ANNO-SYMB', center: { x: 0, y: 0 }, radius: 180 },
        {
          kind: 'polyline',
          layer: 'A-ANNO-SYMB',
          closed: true,
          vertices: [
            { x: 0, y: 220 },
            { x: -120, y: 0 },
            { x: 120, y: 0 },
          ],
        },
      ],
    },
  ];

  return {
    meta,
    layers: SHOP_DRAWING_LAYERS,
    blocks,
    modelEntities,
    sheets,
    summary: {
      walls: scene.walls.length,
      doors: scene.doors.length,
      windows: scene.windows.length,
      columns: scene.columns.length,
      furniture: scene.items.length,
      joineryDetails: joineryEnts.length > 0 ? 1 : 0,
      sheetCount: sheets.length,
    },
  };
}

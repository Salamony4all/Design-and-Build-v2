// features/furniture/custom-model-builder.ts
// Production-grade procedural 3D furniture & fixture builder from MuPDF-extracted
// footprints, facing directions, and internal vector sub-parts (overhead cabinets,
// basin/tub/sink cutouts, WC cisterns, bed pillows, sofa cushions).
// Pure Three.js — runs in both browser and Node/Vitest without WebGL/DOM.

import { serviceReturn } from './service-return';
import * as THREE from 'three';
import { BACK, SIDE, depthAlong, edgeBands } from './stand-in-bands';

/** Height of the coloured pad under a BOQ product photo, in metres. */
export const PAD_TOP_M = 0.03;

export interface CustomModelSubPart {
  role: string;
  outlineM: { x: number; y: number }[];
  dashed?: boolean;
}

export type MaterialFinishPreset =
  | 'wood'
  | 'fluted-wood'
  | 'stone'
  | 'marble'
  | 'terrazzo'
  | 'boucle'
  | 'leather'
  | 'velvet'
  | 'matte-lacquer'
  | 'brushed-metal';

export interface CustomModelRecipe {
  kit?: import('./desk-kit').DeskKit;
  v: 1;
  kind: string;
  subtype?: string;
  shape: string;
  widthM: number;
  depthM: number;
  heightM: number;
  angle: number;
  facing?: number;
  centerM: { x: number; y: number };
  outlineM: { x: number; y: number }[];
  subParts?: CustomModelSubPart[];
  tint?: string;
  accentTint?: string;
  tertiaryTint?: string;
  materialPreset?: MaterialFinishPreset;
  glassDoors?: boolean;
  /** Suppress built-in workstation desktop monitors when CAD already extracted standalone monitor pieces on the desk. */
  hideMonitors?: boolean;
  pad?: boolean;
}

interface Look {
  body: string;
  accent: string;
  secondary: string;
}

function materialPropsOf(preset?: MaterialFinishPreset): { roughness: number; metalness: number } {
  switch (preset) {
    case 'marble':
    case 'stone':
      return { roughness: 0.24, metalness: 0.04 };
    case 'terrazzo':
      return { roughness: 0.38, metalness: 0.03 };
    case 'boucle':
    case 'velvet':
      return { roughness: 0.92, metalness: 0.01 };
    case 'leather':
      return { roughness: 0.48, metalness: 0.03 };
    case 'fluted-wood':
    case 'wood':
      return { roughness: 0.64, metalness: 0.04 };
    case 'matte-lacquer':
      return { roughness: 0.52, metalness: 0.05 };
    case 'brushed-metal':
      return { roughness: 0.32, metalness: 0.72 };
    default:
      return { roughness: 0.76, metalness: 0.04 };
  }
}

function lookOf(kind: string, subtype?: string, tint?: string, accentTint?: string, tertiaryTint?: string): Look {
  if (tint) {
    return {
      body: tint,
      accent: accentTint || '#6d665f',
      secondary: tertiaryTint || accentTint || '#dcd6cd',
    };
  }
  const key = subtype || kind;
  switch (key) {
    case 'chair':
    case 'task-chair':
    case 'dining-chair':
    case 'armchair':
    case 'stool':
    case 'seat':
    case 'sofa':
    case 'l-sofa':
    case 'curved-sofa':
    case 'bench':
      return { body: '#e7e1d8', accent: '#756e67', secondary: '#dcd4c8' };
    case 'booth':
    case 'banquette':
      return { body: '#d5cbb9', accent: '#5d3f2e', secondary: '#c9beab' };
    case 'wall-art':
      return { body: '#d8cdbf', accent: '#36322d', secondary: '#a9553c' };
    case 'table':
    case 'side-table':
    case 'coffee-table':
    case 'dining-table':
    case 'meeting-table':
    case 'boardroom-table':
      return { body: '#9a7652', accent: '#2f343b', secondary: '#c5b8a7' };
    case 'desk':
    case 'workstation':
    case 'workstation-bay-single':
    case 'workstation-l-modern':
    case 'cubicle-pod':
    case 'cubicle-single':
    case 'reception-counter':
      return { body: '#c9a67d', accent: '#333840', secondary: '#8c96a2' };
    case 'phone-booth':
    case 'meeting-pod':
      return { body: '#8f6949', accent: '#2a2e35', secondary: '#6c7782' };
    case 'retail-kiosk':
    case 'bar-counter':
      return { body: '#7c563a', accent: '#8c6f47', secondary: '#d8cfc0' };
    case 'feature-column':
      return { body: '#7c563a', accent: '#8c6f47', secondary: '#63432c' };
    case 'slat-screen':
      return { body: '#785236', accent: '#8c6f47', secondary: '#5e3f28' };
    case 'bed':
    case 'single-bed':
    case 'double-bed':
      return { body: '#efeae2', accent: '#8e857c', secondary: '#f8f6f2' };
    case 'wardrobe':
      return { body: '#7a5a42', accent: '#2c2926', secondary: '#c9b18f' };
    case 'island':
      return { body: '#75533a', accent: '#8a6d46', secondary: '#ece8df' };
    case 'storage':
    case 'cabinet':
    case 'credenza':
    case 'shelving':
    case 'joinery':
    case 'kitchen-counter':
      return { body: '#e5dfd6', accent: '#78726a', secondary: '#d2cac0' };
    case 'plant':
      return { body: '#6f9a63', accent: '#9b8e80', secondary: '#557a4b' };
    case 'screen':
      return { body: '#1f2328', accent: '#3a3f46', secondary: '#111418' };
    case 'sanitary':
    case 'wc':
    case 'basin':
    case 'bathtub':
    case 'shower':
    case 'urinal':
      return { body: '#f7f7f5', accent: '#b7bcc2', secondary: '#dde1e6' };
    case 'equipment':
    case 'appliance':
      return { body: '#c9ced6', accent: '#767d87', secondary: '#aeb5bf' };
    default:
      return { body: '#ece8e2', accent: '#8f8880', secondary: '#dad4cc' };
  }
}

const stdMat = (color: string, roughness = 0.78, metalness = 0.04) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });

function polyArea2D(pts: readonly { x: number; y: number }[]): number {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    s += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
  }
  return Math.abs(s) / 2;
}

/** Remove duplicate or ultra-close vertices (< 2 mm) and guard against degenerate polygons. */
export function sanitizeOutline(pts: readonly { x: number; y: number }[]): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= 0.002) {
      out.push({ x: p.x, y: p.y });
    }
  }
  if (out.length >= 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) < 0.002) {
    out.pop();
  }
  if (out.length < 3 || polyArea2D(out) < 1e-4) return [];
  return out;
}

function shapeFromPts(pts: readonly { x: number; y: number }[], center: { x: number; y: number }): THREE.Shape {
  return new THREE.Shape(pts.map((q) => new THREE.Vector2(q.x - center.x, -(q.y - center.y))));
}

function canBevel(pts: readonly { x: number; y: number }[], height: number): boolean {
  if (height < 0.04 || pts.length < 3 || pts.length > 48) return false;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[(i + pts.length - 1) % pts.length];
    const b = pts[i];
    const c = pts[(i + 1) % pts.length];
    const l1 = Math.hypot(b.x - a.x, b.y - a.y);
    const l2 = Math.hypot(c.x - b.x, c.y - b.y);
    if (l1 < 0.025 || l2 < 0.025) return false;
  }
  return true;
}

export function safeExtrude(
  pts: readonly { x: number; y: number }[],
  center: { x: number; y: number },
  fromY: number,
  toY: number,
  material: THREE.Material,
  bevel = false,
): THREE.Mesh | null {
  const clean = sanitizeOutline(pts);
  if (!clean.length) return null;
  const h = Math.max(0.01, toY - fromY);
  const shape = shapeFromPts(clean, center);
  const useBevel = bevel && canBevel(clean, h);
  let geom: THREE.ExtrudeGeometry;
  try {
    if (useBevel) {
      const bt = Math.min(0.012, h * 0.25);
      const bs = 0.01;
      geom = new THREE.ExtrudeGeometry(shape, {
        depth: Math.max(0.005, h - 2 * bt),
        bevelEnabled: true,
        bevelThickness: bt,
        bevelSize: bs,
        bevelSegments: 2,
        curveSegments: 1,
      });
      geom.rotateX(-Math.PI / 2);
      geom.translate(0, fromY + bt, 0);
    } else {
      geom = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments: 1 });
      geom.rotateX(-Math.PI / 2);
      geom.translate(0, fromY, 0);
    }
  } catch {
    geom = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, curveSegments: 1 });
    geom.rotateX(-Math.PI / 2);
    geom.translate(0, fromY, 0);
  }
  return new THREE.Mesh(geom, material);
}

/** Dispose every unique geometry and material inside a Three.js object tree. */
export function disposeObject3D(root: THREE.Object3D): void {
  const geoms = new Set<THREE.BufferGeometry>();
  const mats = new Set<THREE.Material>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) geoms.add(mesh.geometry);
    if (Array.isArray(mesh.material)) {
      for (const m of mesh.material) if (m) mats.add(m);
    } else if (mesh.material) {
      mats.add(mesh.material);
    }
  });
  for (const g of geoms) g.dispose();
  for (const m of mats) m.dispose();
}

export function recipeSignature(r: CustomModelRecipe): string {
  const qPt = (q: { x: number; y: number }) =>
    `${Math.round((q.x - r.centerM.x) * 200)},${Math.round((q.y - r.centerM.y) * 200)}`;
  const pts = r.outlineM.map(qPt).join(';');
  const subs = (r.subParts ?? [])
    .map((sp) => `${sp.role}${sp.dashed ? ':d' : ''}:${sp.outlineM.map(qPt).join(',')}`)
    .join('|');
  const facing = typeof r.facing === 'number' && Number.isFinite(r.facing) ? Math.round(r.facing * 1000) : 'none';
  return `v${r.v}|${JSON.stringify(r.kit ?? null)}|${r.kind}|${r.subtype ?? ''}|${Math.round(r.heightM * 100)}|${r.tint ?? ''}|${r.accentTint ?? ''}|${r.tertiaryTint ?? ''}|${r.materialPreset ?? ''}|${r.glassDoors ? 'glass' : 'solid'}|${r.hideMonitors ? 'nomon' : 'mon'}|${r.pad ? 'pad' : 'body'}|${Math.round(r.angle * 1000)}|${facing}|${pts}|${subs}`;
}

function addIf(group: THREE.Group, mesh: THREE.Mesh | null) {
  if (mesh) group.add(mesh);
}

function addAll(group: THREE.Group, meshes: readonly THREE.Object3D[]) {
  for (const m of meshes) group.add(m);
}

function insetRectCorners(w: number, d: number, inset: number, angle: number): [number, number][] {
  const hw = Math.max(0.05, w / 2 - inset);
  const hd = Math.max(0.05, d / 2 - inset);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const rot = (x: number, y: number): [number, number] => [x * c - y * s, x * s + y * c];
  return [rot(-hw, -hd), rot(hw, -hd), rot(hw, hd), rot(-hw, hd)];
}

function fallbackBox(r: CustomModelRecipe, fromY: number, toY: number, mat: THREE.Material): THREE.Mesh {
  const h = Math.max(0.01, toY - fromY);
  const m = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.1, r.widthM), h, Math.max(0.1, r.depthM)), mat);
  m.position.y = fromY + h / 2;
  m.rotation.y = -r.angle;
  return m;
}

/**
 * Build a multi-part Three.js model centred on `recipe.centerM`, standing on `y = 0`.
 * With `pad: true`, returns only the thin coloured pad for BOQ photo cutouts.
 */
function chaikinSmooth(pts: readonly { x: number; y: number }[]): { x: number; y: number }[] {
  if (pts.length < 5) return [...pts];
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    out.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 });
    out.push({ x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
  }
  return out;
}

export function buildCustomFurnitureGroup(recipe: CustomModelRecipe): THREE.Group {
  const group = new THREE.Group();
  // Task and dining chairs are built as chairs (no arms); the room only changes their name.
  const subtype = recipe.subtype === 'task-chair' || recipe.subtype === 'dining-chair' ? 'chair' : recipe.subtype;
  const look = lookOf(recipe.kind, subtype, recipe.tint, recipe.accentTint, recipe.tertiaryTint);
  let clean = sanitizeOutline(recipe.outlineM);
  if (recipe.shape === 'curved' && clean.length >= 6 && clean.length <= 40) {
    clean = sanitizeOutline(chaikinSmooth(clean));
  }
  const bandPiece = {
    outlineM: clean.length >= 3 ? clean : recipe.outlineM,
    centerM: recipe.centerM,
    widthM: recipe.widthM,
    depthM: recipe.depthM,
  };

  if (recipe.pad) {
    const pad = safeExtrude(clean, recipe.centerM, 0, PAD_TOP_M, stdMat(look.body, 0.7)) ?? fallbackBox(recipe, 0, PAD_TOP_M, stdMat(look.body, 0.7));
    group.add(pad);
    return group;
  }

  const facing = typeof recipe.facing === 'number' && Number.isFinite(recipe.facing) ? recipe.facing : null;
  const short = Math.max(0.2, Math.min(recipe.widthM, recipe.depthM));
  const long = Math.max(0.2, Math.max(recipe.widthM, recipe.depthM));
  const subParts = recipe.subParts ?? [];
  const pbr = materialPropsOf(recipe.materialPreset);
  const bodyMat = stdMat(look.body, pbr.roughness, pbr.metalness);
  const accentMat = stdMat(
    look.accent,
    recipe.materialPreset === 'brushed-metal' ? 0.3 : 0.45,
    recipe.materialPreset === 'brushed-metal' ? 0.78 : 0.25,
  );
  const secMat = stdMat(
    look.secondary,
    recipe.materialPreset === 'marble' || recipe.materialPreset === 'stone' || subtype === 'island' ? 0.24 : pbr.roughness,
    pbr.metalness,
  );

  // ── 1. Tables & Coffee/Side/Meeting/Boardroom/Dining Tables ───────────────
  if (
    recipe.kind === 'table' ||
    recipe.kind === 'side-table' ||
    subtype === 'coffee-table' ||
    subtype === 'dining-table' ||
    subtype === 'meeting-table' ||
    subtype === 'boardroom-table' ||
    subtype === 'side-table'
  ) {
    const defaultH = subtype === 'coffee-table' ? 0.42 : recipe.kind === 'side-table' || subtype === 'side-table' ? 0.5 : 0.74;
    const h = recipe.heightM > 0.25 && recipe.heightM <= 1.2 ? recipe.heightM : defaultH;
    const isBoardroom = subtype === 'boardroom-table' && long >= 2.2;
    const topMat = stdMat(look.body, isBoardroom ? 0.44 : 0.55, 0.04);
    const top = safeExtrude(clean, recipe.centerM, h - 0.042, h, topMat, true) ?? fallbackBox(recipe, h - 0.042, h, topMat);
    group.add(top);

    const legH = Math.max(0.05, h - 0.042);
    if (recipe.shape !== 'round' && long > 2.2) {
      // Twin pedestals for standard long tables; triple sculpted steel blade pedestals + AV/power grommets for boardrooms
      const pedCount = isBoardroom && long >= 4.4 ? 3 : 2;
      const ux = Math.cos(recipe.angle);
      const uz = Math.sin(recipe.angle);
      const span = long * 0.64;
      for (let i = 0; i < pedCount; i++) {
        const t = -0.5 + i / (pedCount - 1);
        const along = t * span;
        const px = along * ux;
        const pz = along * uz;
        if (isBoardroom) {
          // Architectural tapered steel blade pedestal + floor plinth bar
          const col = new THREE.Mesh(new THREE.BoxGeometry(0.11, legH - 0.03, Math.min(0.46, short * 0.34)), accentMat);
          col.position.set(px, 0.03 + (legH - 0.03) / 2, pz);
          col.rotation.y = -recipe.angle;
          const foot = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.03, Math.min(0.76, short * 0.56)), accentMat);
          foot.position.set(px, 0.015, pz);
          foot.rotation.y = -recipe.angle;
          group.add(col, foot);
        } else {
          const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, legH, 16), accentMat);
          ped.position.set(px, legH / 2, pz);
          const foot = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(0.26, short * 0.28), Math.min(0.28, short * 0.3), 0.025, 20), accentMat);
          foot.position.set(px, 0.0125, pz);
          group.add(ped, foot);
        }
      }
      // Structural under-table spine beam & cable trough
      const rail = new THREE.Mesh(new THREE.BoxGeometry(span + 0.2, 0.055, 0.12), accentMat);
      rail.position.y = legH - 0.04;
      rail.rotation.y = -recipe.angle;
      group.add(rail);
      // Recessed brushed-aluminum AV / power grommet boxes along boardroom centerline
      if (isBoardroom) {
        const grommetMat = stdMat('#aeb5bd', 0.32, 0.72);
        const grommetCount = Math.max(2, Math.min(5, Math.round(long / 1.35)));
        const grommetGeo = new THREE.BoxGeometry(0.32, 0.008, 0.14);
        for (let g = 0; g < grommetCount; g++) {
          const off = -long * 0.34 + (g / Math.max(1, grommetCount - 1)) * (long * 0.68);
          const box = new THREE.Mesh(grommetGeo, grommetMat);
          box.position.set(off * ux, h + 0.002, off * uz);
          box.rotation.y = -recipe.angle;
          group.add(box);
        }
      }
    } else if (recipe.shape === 'rect' && long > 1.35) {
      // 4 inset corner legs rotated along the table's axis
      const corners = insetRectCorners(recipe.widthM, recipe.depthM, Math.min(0.12, short * 0.18), recipe.angle);
      for (const [lx, lz] of corners) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.02, legH, 12), accentMat);
        leg.position.set(lx, legH / 2, lz);
        group.add(leg);
      }
    } else {
      // Central pedestal + base disc
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, legH, 16), accentMat);
      stem.position.y = legH / 2;
      const base = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(0.28, short * 0.3), Math.min(0.28, short * 0.3), 0.02, 24), accentMat);
      base.position.y = 0.01;
      group.add(stem, base);
    }
    return group;
  }

  // ── 2. Plants ─────────────────────────────────────────────────────────────
  if (recipe.kind === 'plant' || subtype === 'plant') {
    const r = short / 2;
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.55, r * 0.42, 0.36, 20), accentMat);
    pot.position.y = 0.18;
    const foliageMat = stdMat(look.body, 0.88, 0);
    const main = new THREE.Mesh(new THREE.IcosahedronGeometry(r * 0.85, 1), foliageMat);
    main.scale.set(1, 1.18, 1);
    main.position.y = 0.36 + r * 0.82;
    const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(r * 0.55, 1), stdMat(look.secondary, 0.9, 0));
    crown.position.set(r * 0.2, 0.36 + r * 1.25, -r * 0.15);
    group.add(pot, main, crown);
    return group;
  }

  // ── 3. Screens & Architectural Vertical Slat Privacy Screens ────────────────
  if (subtype === 'slat-screen') {
    const h = recipe.heightM >= 1.2 ? recipe.heightM : 2.5;
    const ux = Math.cos(recipe.angle);
    const uz = Math.sin(recipe.angle);
    const vx = -uz;
    const vz = ux;
    // Derive centerline spine across outline in local piece coordinates so curved screens follow their exact arc
    const spine: { x: number; z: number }[] = [];
    if (clean.length >= 4) {
      const bins = new Map<number, { u: number; sumV: number; n: number }>();
      const binSize = Math.max(0.08, long / 18);
      for (const p of clean) {
        const dx = p.x - recipe.centerM.x;
        const dz = p.y - recipe.centerM.y;
        const u = dx * ux + dz * uz;
        const v = dx * vx + dz * vz;
        const b = Math.round(u / binSize);
        const cur = bins.get(b) ?? { u: 0, sumV: 0, n: 0 };
        cur.u += u;
        cur.sumV += v;
        cur.n += 1;
        bins.set(b, cur);
      }
      const ordered = [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([, cur]) => {
        const u = cur.u / cur.n;
        const v = cur.sumV / cur.n;
        return { x: ux * u + vx * v, z: uz * u + vz * v };
      });
      if (ordered.length >= 2) spine.push(...ordered);
    }
    if (spine.length < 2) {
      const hw = long / 2;
      spine.push({ x: -ux * hw, z: -uz * hw }, { x: ux * hw, z: uz * hw });
    }
    let totalLen = 0;
    const cum: number[] = [0];
    for (let i = 1; i < spine.length; i++) {
      totalLen += Math.hypot(spine[i].x - spine[i - 1].x, spine[i].z - spine[i - 1].z);
      cum.push(totalLen);
    }
    const sampleAt = (s: number) => {
      for (let i = 1; i < spine.length; i++) {
        if (s <= cum[i] || i === spine.length - 1) {
          const span = Math.max(1e-5, cum[i] - cum[i - 1]);
          const t = Math.max(0, Math.min(1, (s - cum[i - 1]) / span));
          const x = spine[i - 1].x + (spine[i].x - spine[i - 1].x) * t;
          const z = spine[i - 1].z + (spine[i].z - spine[i - 1].z) * t;
          const ang = Math.atan2(spine[i].z - spine[i - 1].z, spine[i].x - spine[i - 1].x);
          return { x, z, ang };
        }
      }
      return { x: spine[0].x, z: spine[0].z, ang: recipe.angle };
    };
    const slatCount = Math.max(4, Math.min(64, Math.round(totalLen / 0.095)));
    const slatDepth = Math.min(0.14, Math.max(0.055, short * 0.72));
    const slatH = Math.max(0.8, h - 0.05);
    const slatGeo = new THREE.BoxGeometry(0.032, slatH, slatDepth);
    for (let i = 0; i < slatCount; i++) {
      const pt = sampleAt((i / Math.max(1, slatCount - 1)) * totalLen);
      const slat = new THREE.Mesh(slatGeo, bodyMat);
      slat.position.set(pt.x, 0.025 + slatH / 2, pt.z);
      slat.rotation.y = -pt.ang;
      group.add(slat);
    }
    for (let i = 1; i < spine.length; i++) {
      const dx = spine[i].x - spine[i - 1].x;
      const dz = spine[i].z - spine[i - 1].z;
      const segL = Math.hypot(dx, dz);
      if (segL < 0.02) continue;
      const railGeo = new THREE.BoxGeometry(segL + 0.02, 0.028, slatDepth + 0.015);
      const ang = Math.atan2(dz, dx);
      for (const y of [0.014, h - 0.014]) {
        const rail = new THREE.Mesh(railGeo, accentMat);
        rail.position.set((spine[i - 1].x + spine[i].x) / 2, y, (spine[i - 1].z + spine[i].z) / 2);
        rail.rotation.y = -ang;
        group.add(rail);
      }
    }
    group.userData.architecturalLock = true;
    return group;
  }

  if (subtype === 'wall-art') {
    const artW = Math.min(4.2, Math.max(0.55, long));
    const artH = Math.min(1.5, Math.max(0.75, recipe.heightM || 1.15));
    const mountBottom = 0.92;
    const holder = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.BoxGeometry(artW, artH, 0.045), accentMat);
    frame.position.y = mountBottom + artH / 2;
    const canvas = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.3, artW - 0.07), Math.max(0.3, artH - 0.07), 0.02), bodyMat);
    canvas.position.set(0, mountBottom + artH / 2, 0.016);
    holder.add(frame, canvas);
    const ribCount = Math.max(3, Math.min(9, Math.round(artW / 0.24)));
    const ribGeo = new THREE.BoxGeometry(0.022, Math.max(0.25, artH - 0.14), 0.016);
    for (let i = 0; i < ribCount; i++) {
      const rx = -artW * 0.36 + (i / Math.max(1, ribCount - 1)) * (artW * 0.72);
      const rib = new THREE.Mesh(ribGeo, secMat);
      rib.position.set(rx, mountBottom + artH / 2, 0.028);
      holder.add(rib);
    }
    holder.rotation.y = facing !== null ? Math.PI / 2 - facing : -recipe.angle;
    group.add(holder);
    group.userData.architecturalLock = true;
    return group;
  }

  if (recipe.kind === 'screen' || subtype === 'screen') {
    const len = recipe.widthM;
    const tall = len > 2 ? 1.6 : Math.min(1.1, len * 0.5625);
    const bottom = len > 2 ? 0.6 : 1.05;
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(len, tall, 0.045), bodyMat);
    bezel.position.y = bottom + tall / 2;
    const display = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.1, len - 0.04), Math.max(0.1, tall - 0.04), 0.015), accentMat);
    display.position.set(0, bottom + tall / 2, 0.02);
    const holder = new THREE.Group();
    holder.add(bezel, display);
    holder.rotation.y = facing !== null ? Math.PI / 2 - facing : -recipe.angle;
    group.add(holder);
    return group;
  }

  // ── 3b. Free-Standing Feature Columns & Duty-Free / Retail Kiosks ─────────
  if (subtype === 'feature-column') {
    const h = recipe.heightM >= 2.0 ? recipe.heightM : 3.0;
    const r = Math.max(0.22, Math.min(1.15, short / 2 - 0.02));
    const core = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 32), bodyMat);
    core.position.y = h / 2;
    group.add(core);
    const flutes = 24;
    const ribGeo = new THREE.BoxGeometry(0.028, h - 0.22, 0.024);
    for (let i = 0; i < flutes; i++) {
      const a = (i / flutes) * Math.PI * 2;
      const rib = new THREE.Mesh(ribGeo, secMat);
      rib.position.set(Math.cos(a) * (r + 0.008), h / 2, Math.sin(a) * (r + 0.008));
      rib.rotation.y = -a;
      group.add(rib);
    }
    const baseCollar = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.025, r + 0.028, 0.12, 32), accentMat);
    baseCollar.position.y = 0.06;
    const midTrim = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.022, r + 0.022, 0.045, 32), accentMat);
    midTrim.position.y = 1.04;
    const crownGlow = new THREE.Mesh(
      new THREE.CylinderGeometry(r + 0.026, r + 0.026, 0.06, 32),
      new THREE.MeshStandardMaterial({ color: '#ffdfa8', emissive: '#ffbe6b', emissiveIntensity: 0.45, roughness: 0.35 }),
    );
    crownGlow.position.y = h - 0.04;
    group.add(baseCollar, midTrim, crownGlow);
    group.userData.architecturalLock = true;
    return group;
  }

  if (subtype === 'retail-kiosk' || subtype === 'bar-counter') {
    const isKiosk = subtype === 'retail-kiosk';
    const deckH = isKiosk ? 0.90 : Math.min(1.08, Math.max(0.92, recipe.heightM || 1.05));
    const totalH = isKiosk ? Math.max(deckH + 0.26, recipe.heightM || 1.22) : deckH;
    const plinth = safeExtrude(clean, recipe.centerM, 0, 0.08, accentMat) ?? fallbackBox(recipe, 0, 0.08, accentMat);
    const body = safeExtrude(clean, recipe.centerM, 0.08, deckH - 0.04, bodyMat, true) ?? fallbackBox(recipe, 0.08, deckH - 0.04, bodyMat);
    const deck = safeExtrude(clean, recipe.centerM, deckH - 0.04, deckH, secMat, true) ?? fallbackBox(recipe, deckH - 0.04, deckH, secMat);
    group.add(plinth, body, deck);

    // Architectural vertical flute slats around kiosk/bar apron
    if (clean.length >= 4) {
      let perim = 0;
      for (let i = 0; i < clean.length; i++) {
        const a = clean[i];
        const b = clean[(i + 1) % clean.length];
        perim += Math.hypot(b.x - a.x, b.y - a.y);
      }
      const ribStep = Math.max(0.11, perim / 44);
      const ribH = Math.max(0.4, deckH - 0.14);
      const ribGeo = new THREE.BoxGeometry(0.018, ribH, 0.02);
      let acc = 0;
      let placedRibs = 0;
      for (let i = 0; i < clean.length && placedRibs < 48; i++) {
        const a = clean[i];
        const b = clean[(i + 1) % clean.length];
        const dx = b.x - a.x;
        const dz = b.y - a.y;
        const segL = Math.hypot(dx, dz);
        if (segL < 0.02) continue;
        acc += segL;
        if (acc >= ribStep) {
          acc = 0;
          placedRibs++;
          const mx = (a.x + b.x) / 2 - recipe.centerM.x;
          const mz = (a.y + b.y) / 2 - recipe.centerM.y;
          const rib = new THREE.Mesh(ribGeo, bodyMat);
          rib.position.set(mx, 0.08 + ribH / 2, mz);
          rib.rotation.y = -Math.atan2(dz, dx);
          group.add(rib);
        }
      }
    }

    // Upper illuminated display vitrine case on retail kiosks
    if (isKiosk && totalH > deckH + 0.08) {
      const vitrineGlassMat = new THREE.MeshStandardMaterial({
        color: '#d8eef5',
        roughness: 0.08,
        metalness: 0.1,
        opacity: 0.34,
        transparent: true,
        depthWrite: false,
      });
      const vitrine = safeExtrude(clean, recipe.centerM, deckH, totalH - 0.02, vitrineGlassMat) ?? fallbackBox(recipe, deckH, totalH - 0.02, vitrineGlassMat);
      const topRail = safeExtrude(clean, recipe.centerM, totalH - 0.025, totalH, accentMat) ?? fallbackBox(recipe, totalH - 0.025, totalH, accentMat);
      const ledStrip = new THREE.Mesh(
        new THREE.BoxGeometry(Math.max(0.2, long * 0.72), 0.015, Math.max(0.15, short * 0.45)),
        new THREE.MeshStandardMaterial({ color: '#ffdfa8', emissive: '#ffbe6b', emissiveIntensity: 0.4, roughness: 0.4 }),
      );
      ledStrip.position.y = deckH + 0.008;
      ledStrip.rotation.y = -recipe.angle;
      group.add(vitrine, topRail, ledStrip);
    }
    group.userData.architecturalLock = true;
    return group;
  }

  // ── 3c. Retail, Fashion Shop Fixtures, Kiosks & Exhibition Display Booths ──
  if (
    subtype === 'fashion-clothing-rail' ||
    subtype === 'fashion-wall-bay' ||
    subtype === 'retail-display-table' ||
    subtype === 'fashion-mannequin-podium' ||
    subtype === 'fitting-room' ||
    subtype === 'glass-vitrine' ||
    subtype === 'retail-wall-shelving' ||
    subtype === 'retail-gondola' ||
    subtype === 'retail-checkout' ||
    subtype === 'exhibition-booth' ||
    subtype === 'mall-kiosk'
  ) {
    const w = Math.max(0.55, recipe.widthM || 1.6);
    const d = Math.max(0.4, recipe.depthM || 0.7);
    const h = Math.max(0.85, recipe.heightM || 1.8);
    const holder = new THREE.Group();
    const brassMat = stdMat(look.accent || '#b5925b', 0.28, 0.78);
    const stoneMat = stdMat(look.secondary || '#ebe6de', 0.28, 0.05);
    const ledMat = new THREE.MeshStandardMaterial({
      color: '#ffebd0',
      emissive: '#ffc97a',
      emissiveIntensity: 0.55,
      roughness: 0.3,
    });
    const vitrineGlassMat = new THREE.MeshStandardMaterial({
      color: '#d8eef5',
      roughness: 0.08,
      metalness: 0.1,
      opacity: 0.34,
      transparent: true,
      depthWrite: false,
    });

    if (subtype === 'fashion-clothing-rail') {
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(w, 0.09, d), stoneMat);
      plinth.position.y = 0.045;
      holder.add(plinth);
      const railH = h - 0.09;
      for (const sx of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, railH, 12), brassMat);
        post.position.set(sx * (w / 2 - 0.08), 0.09 + railH / 2, 0);
        holder.add(post);
      }
      const topBar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, w - 0.14, 12), brassMat);
      topBar.rotation.z = Math.PI / 2;
      topBar.position.set(0, h - 0.03, 0);
      const midBar = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, w - 0.16, 12), brassMat);
      midBar.rotation.z = Math.PI / 2;
      midBar.position.set(0, h * 0.56, d * 0.16);
      holder.add(topBar, midBar);
      const palette = ['#d8cfc4', '#8f7d6e', '#2f353d', '#c3b2a0', '#606d7a', '#dfd8ce'];
      const garmentCount = Math.max(5, Math.min(14, Math.round((w - 0.28) / 0.11)));
      for (let i = 0; i < garmentCount; i++) {
        const gx = -(w - 0.32) / 2 + (i / Math.max(1, garmentCount - 1)) * (w - 0.32);
        const gMat = stdMat(palette[i % palette.length]!, 0.84, 0.02);
        const garment = new THREE.Mesh(new THREE.BoxGeometry(0.042, Math.min(0.86, railH * 0.56), Math.min(0.42, d * 0.68)), gMat);
        garment.position.set(gx, h - 0.08 - Math.min(0.43, railH * 0.28), 0);
        holder.add(garment);
      }
    } else if (subtype === 'fashion-wall-bay') {
      const back = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), stoneMat);
      back.position.set(0, h / 2, -d / 2 + 0.02);
      const baseCab = new THREE.Mesh(new THREE.BoxGeometry(w - 0.04, 0.44, d - 0.04), bodyMat);
      baseCab.position.set(0, 0.22, 0.01);
      const baseTop = new THREE.Mesh(new THREE.BoxGeometry(w, 0.03, d), stoneMat);
      baseTop.position.set(0, 0.455, 0);
      const header = new THREE.Mesh(new THREE.BoxGeometry(w, 0.08, d * 0.85), bodyMat);
      header.position.set(0, h - 0.04, -d * 0.075);
      const ledStrip = new THREE.Mesh(new THREE.BoxGeometry(w - 0.12, 0.018, 0.03), ledMat);
      ledStrip.position.set(0, h - 0.09, -d / 2 + 0.07);
      holder.add(back, baseCab, baseTop, header, ledStrip);
      for (const sx of [-1, 1]) {
        const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.045, h, d * 0.88), bodyMat);
        jamb.position.set(sx * (w / 2 - 0.0225), h / 2, -d * 0.06);
        holder.add(jamb);
      }
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, w - 0.12, 12), brassMat);
      rail.rotation.z = Math.PI / 2;
      rail.position.set(0, 1.48, 0.02);
      holder.add(rail);
      const tones = ['#dfd8cf', '#9e8b7a', '#353c45', '#c7b8a8', '#75685d'];
      const gCnt = Math.max(6, Math.min(14, Math.round((w - 0.3) / 0.15)));
      for (let i = 0; i < gCnt; i++) {
        const gx = -(w - 0.32) / 2 + (i / Math.max(1, gCnt - 1)) * (w - 0.32);
        const item = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.72, 0.34), stdMat(tones[i % tones.length]!, 0.84, 0.02));
        item.position.set(gx, 1.08, 0.02);
        holder.add(item);
      }
      for (const sy of [1.72, 2.04]) {
        if (sy >= h - 0.15) continue;
        const shelf = new THREE.Mesh(new THREE.BoxGeometry(w - 0.1, 0.028, d * 0.74), stoneMat);
        shelf.position.set(0, sy, -d * 0.1);
        holder.add(shelf);
        for (let f = 0; f < 4; f++) {
          const fx = -(w * 0.34) + (f / 3) * (w * 0.68);
          const stack = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.12, 0.24), stdMat(tones[(f + 1) % tones.length]!, 0.85, 0.02));
          stack.position.set(fx, sy + 0.075, -d * 0.08);
          holder.add(stack);
        }
      }
    } else if (subtype === 'retail-display-table') {
      const mainTop = new THREE.Mesh(new THREE.BoxGeometry(w, 0.045, d), stoneMat);
      mainTop.position.set(0, h - 0.0225, 0);
      holder.add(mainTop);
      for (const sx of [-1, 1]) {
        const frame = new THREE.Mesh(new THREE.BoxGeometry(0.04, h - 0.045, d - 0.08), brassMat);
        frame.position.set(sx * (w / 2 - 0.06), (h - 0.045) / 2, 0);
        holder.add(frame);
      }
      const lowerShelf = new THREE.Mesh(new THREE.BoxGeometry(w * 0.82, 0.035, d * 0.82), bodyMat);
      lowerShelf.position.set(0, h * 0.42, 0);
      const riser = new THREE.Mesh(new THREE.BoxGeometry(w * 0.42, 0.14, d * 0.45), bodyMat);
      riser.position.set(0, h + 0.07, 0);
      holder.add(lowerShelf, riser);
      const foldColors = ['#e4ddd4', '#b89f86', '#3a424d', '#9b8d80'];
      for (let i = 0; i < 4; i++) {
        const fx = -w * 0.34 + (i / 3) * (w * 0.68);
        const stack = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.11, 0.26), stdMat(foldColors[i % foldColors.length]!, 0.86, 0.02));
        stack.position.set(fx, h + 0.055, d * 0.24);
        holder.add(stack);
      }
    } else if (subtype === 'fashion-mannequin-podium') {
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(w, 0.28, d), stoneMat);
      plinth.position.y = 0.14;
      const trim = new THREE.Mesh(new THREE.BoxGeometry(w + 0.015, 0.03, d + 0.015), brassMat);
      trim.position.y = 0.015;
      const archBack = new THREE.Mesh(new THREE.BoxGeometry(w * 0.86, h - 0.28, 0.06), bodyMat);
      archBack.position.set(0, 0.28 + (h - 0.28) / 2, -d / 2 + 0.04);
      const halo = new THREE.Mesh(new THREE.BoxGeometry(w * 0.78, 0.025, 0.025), ledMat);
      halo.position.set(0, h - 0.06, -d / 2 + 0.08);
      holder.add(plinth, trim, archBack, halo);
      const manMat = stdMat('#ede9e2', 0.42, 0.04);
      const count = w >= 1.1 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        const mx = count === 1 ? 0 : (i === 0 ? -w * 0.22 : w * 0.22);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.016, 0.85, 10), brassMat);
        pole.position.set(mx, 0.28 + 0.425, 0.06);
        const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.11, 0.56, 16), manMat);
        torso.position.set(mx, 0.28 + 1.05, 0.06);
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.085, 14, 12), manMat);
        head.position.set(mx, 0.28 + 1.46, 0.06);
        holder.add(pole, torso, head);
      }
    } else if (subtype === 'fitting-room') {
      const wallT = 0.06;
      const back = new THREE.Mesh(new THREE.BoxGeometry(w, h, wallT), bodyMat);
      back.position.set(0, h / 2, -d / 2 + wallT / 2);
      const sideL = new THREE.Mesh(new THREE.BoxGeometry(wallT, h, d), bodyMat);
      sideL.position.set(-w / 2 + wallT / 2, h / 2, 0);
      const sideR = new THREE.Mesh(new THREE.BoxGeometry(wallT, h, d), bodyMat);
      sideR.position.set(w / 2 - wallT / 2, h / 2, 0);
      const mirror = new THREE.Mesh(new THREE.BoxGeometry(w * 0.55, Math.min(1.9, h - 0.3), 0.016), stdMat('#dce7ee', 0.06, 0.85));
      mirror.position.set(0, 1.08, -d / 2 + wallT + 0.012);
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, w - wallT * 2, 12), brassMat);
      rod.rotation.z = Math.PI / 2;
      rod.position.set(0, h - 0.14, d / 2 - 0.05);
      const drape = new THREE.Mesh(new THREE.BoxGeometry(w * 0.34, h - 0.18, 0.06), stdMat('#7a6a5e', 0.88, 0.02));
      drape.position.set(-w / 2 + wallT + w * 0.17, (h - 0.18) / 2, d / 2 - 0.05);
      const bench = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.44, d * 0.45), stoneMat);
      bench.position.set(w / 2 - wallT - 0.22, 0.22, -0.05);
      holder.add(back, sideL, sideR, mirror, rod, drape, bench);
    } else if (subtype === 'glass-vitrine') {
      const pedH = h >= 1.75 ? h * 0.46 : h * 0.62;
      const glassH = h - pedH - 0.04;
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(w - 0.04, 0.07, d - 0.04), accentMat);
      plinth.position.y = 0.035;
      const pedestal = new THREE.Mesh(new THREE.BoxGeometry(w, pedH - 0.07, d), bodyMat);
      pedestal.position.y = 0.07 + (pedH - 0.07) / 2;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(w + 0.01, 0.026, d + 0.01), stoneMat);
      deck.position.y = pedH + 0.013;
      const glassBox = new THREE.Mesh(new THREE.BoxGeometry(w - 0.02, glassH, d - 0.02), vitrineGlassMat);
      glassBox.position.y = pedH + 0.026 + glassH / 2;
      const topFrame = new THREE.Mesh(new THREE.BoxGeometry(w, 0.032, d), brassMat);
      topFrame.position.y = h - 0.016;
      const ledBar = new THREE.Mesh(new THREE.BoxGeometry(w - 0.1, 0.016, d - 0.1), ledMat);
      ledBar.position.y = h - 0.038;
      holder.add(plinth, pedestal, deck, glassBox, topFrame, ledBar);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.018, glassH, 0.018), brassMat);
          mullion.position.set(sx * (w / 2 - 0.014), pedH + 0.026 + glassH / 2, sz * (d / 2 - 0.014));
          holder.add(mullion);
        }
      }
    } else if (subtype === 'retail-wall-shelving') {
      const back = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.032), stoneMat);
      back.position.set(0, h / 2, -d / 2 + 0.016);
      const baseCab = new THREE.Mesh(new THREE.BoxGeometry(w, 0.42, d), bodyMat);
      baseCab.position.set(0, 0.21, 0);
      const header = new THREE.Mesh(new THREE.BoxGeometry(w, 0.18, d), accentMat);
      header.position.set(0, h - 0.09, 0);
      const headerGlow = new THREE.Mesh(new THREE.BoxGeometry(w - 0.14, 0.02, 0.03), ledMat);
      headerGlow.position.set(0, h - 0.19, d / 2 - 0.06);
      holder.add(back, baseCab, header, headerGlow);
      for (const sx of [-1, 1]) {
        const upright = new THREE.Mesh(new THREE.BoxGeometry(0.04, h, d), accentMat);
        upright.position.set(sx * (w / 2 - 0.02), h / 2, 0);
        holder.add(upright);
      }
      const tiers = 4;
      for (let t = 0; t < tiers; t++) {
        const sy = 0.72 + (t / (tiers - 1)) * (h - 1.05);
        const shelf = new THREE.Mesh(new THREE.BoxGeometry(w - 0.08, 0.026, d - 0.05), bodyMat);
        shelf.position.set(0, sy, 0.01);
        holder.add(shelf);
      }
    } else if (subtype === 'retail-gondola') {
      const spine = new THREE.Mesh(new THREE.BoxGeometry(w - 0.06, h - 0.06, 0.05), accentMat);
      spine.position.y = h / 2;
      const baseDeck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, d), bodyMat);
      baseDeck.position.y = 0.08;
      const topSign = new THREE.Mesh(new THREE.BoxGeometry(w, 0.1, 0.07), accentMat);
      topSign.position.y = h - 0.05;
      holder.add(spine, baseDeck, topSign);
      const shelfD = (d - 0.08) / 2;
      for (let t = 0; t < 3; t++) {
        const sy = 0.48 + t * ((h - 0.72) / 3);
        for (const sz of [-1, 1]) {
          const shelf = new THREE.Mesh(new THREE.BoxGeometry(w - 0.06, 0.024, shelfD * (1 - t * 0.1)), stoneMat);
          shelf.position.set(0, sy, sz * (0.03 + (shelfD * (1 - t * 0.1)) / 2));
          holder.add(shelf);
        }
      }
    } else if (subtype === 'retail-checkout') {
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(w - 0.06, 0.08, d - 0.06), accentMat);
      plinth.position.y = 0.04;
      const carcass = new THREE.Mesh(new THREE.BoxGeometry(w, h - 0.12, d - 0.04), bodyMat);
      carcass.position.y = 0.08 + (h - 0.12) / 2;
      const topSlab = new THREE.Mesh(new THREE.BoxGeometry(w + 0.02, 0.04, d), stoneMat);
      topSlab.position.y = h - 0.02;
      const posScreen = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.25, 0.03), stdMat('#1c2026', 0.28, 0.4));
      posScreen.position.set(-w * 0.22, h + 0.2, 0);
      const posStand = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.035, 0.12, 10), accentMat);
      posStand.position.set(-w * 0.22, h + 0.06, 0);
      const glassCube = new THREE.Mesh(new THREE.BoxGeometry(w * 0.28, 0.24, d * 0.52), vitrineGlassMat);
      glassCube.position.set(w * 0.28, h + 0.12, 0.06);
      holder.add(plinth, carcass, topSlab, posScreen, posStand, glassCube);
    } else if (subtype === 'exhibition-booth') {
      const deckH = 0.08;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(w, deckH, d), stdMat('#3c434d', 0.72, 0.08));
      deck.position.y = deckH / 2;
      const wallH = h - deckH;
      const backWall = new THREE.Mesh(new THREE.BoxGeometry(w, wallH, 0.12), stoneMat);
      backWall.position.set(0, deckH + wallH / 2, -d / 2 + 0.06);
      const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.12, wallH, d * 0.78), bodyMat);
      sideWall.position.set(-w / 2 + 0.06, deckH + wallH / 2, -d * 0.11);
      const fascia = new THREE.Mesh(new THREE.BoxGeometry(w, 0.36, 0.18), accentMat);
      fascia.position.set(0, h - 0.18, d * 0.18);
      const fasciaGlow = new THREE.Mesh(new THREE.BoxGeometry(w - 0.2, 0.04, 0.12), ledMat);
      fasciaGlow.position.set(0, h - 0.37, d * 0.18);
      const colR = new THREE.Mesh(new THREE.BoxGeometry(0.14, wallH, 0.14), accentMat);
      colR.position.set(w / 2 - 0.08, deckH + wallH / 2, d * 0.18);
      const counter = new THREE.Mesh(new THREE.BoxGeometry(Math.min(1.5, w * 0.42), 0.98, 0.58), bodyMat);
      counter.position.set(w * 0.18, deckH + 0.49, d * 0.24);
      const counterTop = new THREE.Mesh(new THREE.BoxGeometry(Math.min(1.54, w * 0.44), 0.036, 0.62), stoneMat);
      counterTop.position.set(w * 0.18, deckH + 0.998, d * 0.24);
      const screen = new THREE.Mesh(new THREE.BoxGeometry(Math.min(1.45, w * 0.44), 0.84, 0.04), stdMat('#1a1f26', 0.25, 0.4));
      screen.position.set(0.15, deckH + 1.55, -d / 2 + 0.14);
      holder.add(deck, backWall, sideWall, fascia, fasciaGlow, colR, counter, counterTop, screen);
    } else {
      const deckH = 0.07;
      const counterH = 1.02;
      const deck = new THREE.Mesh(new THREE.BoxGeometry(w, deckH, d), stdMat('#d8d2c8', 0.6, 0.05));
      deck.position.y = deckH / 2;
      const counterF = new THREE.Mesh(new THREE.BoxGeometry(w - 0.08, counterH - deckH, 0.56), bodyMat);
      counterF.position.set(0, deckH + (counterH - deckH) / 2, d / 2 - 0.3);
      const counterB = new THREE.Mesh(new THREE.BoxGeometry(w - 0.08, counterH - deckH, 0.52), bodyMat);
      counterB.position.set(0, deckH + (counterH - deckH) / 2, -d / 2 + 0.28);
      const counterL = new THREE.Mesh(new THREE.BoxGeometry(0.52, counterH - deckH, d - 1.15), bodyMat);
      counterL.position.set(-w / 2 + 0.28, deckH + (counterH - deckH) / 2, 0);
      const vitrine = new THREE.Mesh(new THREE.BoxGeometry(w * 0.52, 0.32, 0.46), vitrineGlassMat);
      vitrine.position.set(0, counterH + 0.16, d / 2 - 0.3);
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(w, 0.32, d), accentMat);
      canopy.position.y = h - 0.16;
      const canopyGlow = new THREE.Mesh(new THREE.BoxGeometry(w - 0.16, 0.035, d - 0.16), ledMat);
      canopyGlow.position.y = h - 0.33;
      holder.add(deck, counterF, counterB, counterL, vitrine, canopy, canopyGlow);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.09, h - deckH - 0.32, 0.09), brassMat);
          post.position.set(sx * (w / 2 - 0.07), deckH + (h - deckH - 0.32) / 2, sz * (d / 2 - 0.07));
          holder.add(post);
        }
      }
    }

    holder.rotation.y = facing !== null ? Math.PI / 2 - facing : -recipe.angle;
    group.add(holder);
    group.userData.architecturalLock = true;
    return group;
  }

  // ── 4. Seating (booth, banquette, stool, chair, armchair, bench, sofa) ────
  if (subtype === 'booth' || subtype === 'banquette') {
    const isBooth = subtype === 'booth';
    const shroudH = isBooth ? Math.max(1.22, recipe.heightM || 1.32) : Math.max(0.92, recipe.heightM || 0.98);
    const plinth = safeExtrude(clean, recipe.centerM, 0, 0.08, accentMat) ?? fallbackBox(recipe, 0, 0.08, accentMat);
    const seatBase = safeExtrude(clean, recipe.centerM, 0.08, 0.35, bodyMat, true) ?? fallbackBox(recipe, 0.08, 0.35, bodyMat);
    const cushionDeck = safeExtrude(clean, recipe.centerM, 0.35, 0.45, secMat, true) ?? fallbackBox(recipe, 0.35, 0.45, secMat);
    group.add(plinth, seatBase, cushionDeck);

    const effFacing = facing !== null ? facing : recipe.angle + Math.PI / 2;
    const depth = depthAlong(bandPiece, effFacing);
    const backThick = Math.min(0.22, Math.max(0.11, depth * 0.16));
    addAll(group, edgeBands(bandPiece, effFacing, BACK, backThick, 0.08, shroudH, bodyMat));
    if (isBooth || recipe.shape === 'l-shape' || recipe.shape === 'curved') {
      const wingThick = Math.min(0.16, Math.max(0.09, short * 0.1));
      addAll(group, edgeBands(bandPiece, effFacing, SIDE, wingThick, 0.08, shroudH, bodyMat));
    }

    // Channel-tufted vertical backrest flutes spaced ~0.18 m along back spine
    const ux = Math.cos(recipe.angle);
    const uz = Math.sin(recipe.angle);
    const fx = Math.cos(effFacing);
    const fz = Math.sin(effFacing);
    const backOffset = Math.max(0.12, depth / 2 - backThick - 0.012);
    const ribCount = Math.max(4, Math.min(28, Math.round((long - 0.16) / 0.18)));
    const ribH = Math.max(0.32, shroudH - 0.5);
    const ribGeo = new THREE.BoxGeometry(0.032, ribH, 0.035);
    for (let i = 0; i < ribCount; i++) {
      const along = -long * 0.42 + (i / Math.max(1, ribCount - 1)) * (long * 0.84);
      const rib = new THREE.Mesh(ribGeo, secMat);
      rib.position.set(ux * along - fx * backOffset, 0.45 + ribH / 2, uz * along - fz * backOffset);
      rib.rotation.y = Math.PI / 2 - effFacing;
      group.add(rib);
    }

    if (isBooth && short >= 1.25 && long >= 1.45 && !subParts.some((sp) => sp.role === 'cutout')) {
      const tblW = Math.max(0.55, long * 0.48);
      const tblD = Math.max(0.5, short * 0.42);
      const tableTop = new THREE.Mesh(new THREE.BoxGeometry(tblW, 0.035, tblD), accentMat);
      tableTop.position.set(fx * (depth * 0.06), 0.7375, fz * (depth * 0.06));
      tableTop.rotation.y = -recipe.angle;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.72, 14), accentMat);
      stem.position.set(fx * (depth * 0.06), 0.36, fz * (depth * 0.06));
      group.add(tableTop, stem);
    }
    group.userData.architecturalLock = true;
    return group;
  }

  if (
    recipe.kind === 'seat' ||
    recipe.kind === 'sofa' ||
    subtype === 'chair' ||
    subtype === 'armchair' ||
    subtype === 'stool' ||
    subtype === 'sofa' ||
    subtype === 'l-sofa' ||
    subtype === 'curved-sofa' ||
    subtype === 'bench'
  ) {
    const isStool = subtype === 'stool';
    const isBench = subtype === 'bench';
    const isCompactChair = (recipe.kind === 'seat' || subtype === 'chair') && long <= 0.72 && !isStool;
    if (isStool) {
      const h = recipe.heightM > 0.35 ? recipe.heightM : 0.48;
      const pan = safeExtrude(clean, recipe.centerM, h - 0.05, h, bodyMat, true) ?? fallbackBox(recipe, h - 0.05, h, bodyMat);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.035, h - 0.05, 14), accentMat);
      stem.position.y = (h - 0.05) / 2;
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(0.18, short * 0.4), Math.min(0.2, short * 0.45), 0.02, 18), accentMat);
      foot.position.y = 0.01;
      group.add(pan, stem, foot);
      return group;
    }

    if (isCompactChair) {
      // 4 legs + beveled seat pan + raised back
      const legs = insetRectCorners(recipe.widthM, recipe.depthM, 0.05, recipe.angle);
      for (const [lx, lz] of legs) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.014, 0.41, 10), accentMat);
        leg.position.set(lx, 0.205, lz);
        group.add(leg);
      }
      const seat = safeExtrude(clean, recipe.centerM, 0.4, 0.46, bodyMat, true) ?? fallbackBox(recipe, 0.4, 0.46, bodyMat);
      group.add(seat);
      if (facing !== null) {
        const depth = depthAlong(bandPiece, facing);
        const thick = Math.min(0.14, Math.max(0.08, depth * 0.18));
        addAll(group, edgeBands(bandPiece, facing, BACK, thick, 0.45, 0.82, bodyMat));
      }
      return group;
    }

    // Lounge armchair / sofa / L-sofa / curved sofa / bench
    const plinth = safeExtrude(clean, recipe.centerM, 0, 0.07, accentMat) ?? fallbackBox(recipe, 0, 0.07, accentMat);
    const base = safeExtrude(clean, recipe.centerM, 0.07, 0.34, bodyMat, true) ?? fallbackBox(recipe, 0.07, 0.34, bodyMat);
    group.add(plinth, base);

    const cushions = subParts.filter((sp) => sp.role === 'cushion');
    if (cushions.length >= 2) {
      for (const c of cushions) {
        addIf(group, safeExtrude(c.outlineM, recipe.centerM, 0.34, 0.44, secMat, true));
      }
    } else {
      const seatDeck = safeExtrude(clean, recipe.centerM, 0.34, 0.43, secMat, true) ?? fallbackBox(recipe, 0.34, 0.43, secMat);
      group.add(seatDeck);
    }

    if (facing !== null && !isBench) {
      const depth = depthAlong(bandPiece, facing);
      const backThick = recipe.kind === 'seat' ? Math.min(0.18, Math.max(0.12, depth * 0.2)) : Math.min(0.25, Math.max(0.15, depth * 0.22));
      const backTop = recipe.kind === 'seat' ? 0.82 : 0.78;
      addAll(group, edgeBands(bandPiece, facing, BACK, backThick, 0.42, backTop, bodyMat));
      if (subtype !== 'chair') {
        const armThick = Math.min(0.16, Math.max(0.09, short * 0.14));
        addAll(group, edgeBands(bandPiece, facing, SIDE, armThick, 0.42, 0.62, bodyMat));
      }
    }
    return group;
  }

  // ── 5. Workstations, Acoustic Cubicles, Pods, Desks & Reception Counters ─
  if (subtype === 'phone-booth') {
    const w = Math.max(0.95, recipe.widthM || 1.15);
    const d = Math.max(0.95, recipe.depthM || 1.15);
    const h = Math.max(2.1, recipe.heightM || 2.25);
    const wallT = 0.07;
    const feltMat = stdMat('#5f6b75', 0.9, 0.02);
    const oakMat = stdMat('#b98f61', 0.58, 0.04);
    const glassMat = new THREE.MeshStandardMaterial({
      color: '#cbe7f5',
      roughness: 0.08,
      metalness: 0.1,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });
    const holder = new THREE.Group();
    // Base floor deck + ceiling roof cap
    const floorDeck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.06, d), accentMat);
    floorDeck.position.y = 0.03;
    const roofCap = new THREE.Mesh(new THREE.BoxGeometry(w, 0.08, d), accentMat);
    roofCap.position.y = h - 0.04;
    // Back + Left + Right acoustic shell walls
    const backW = new THREE.Mesh(new THREE.BoxGeometry(w, h - 0.14, wallT), feltMat);
    backW.position.set(0, 0.06 + (h - 0.14) / 2, -d / 2 + wallT / 2);
    const leftW = new THREE.Mesh(new THREE.BoxGeometry(wallT, h - 0.14, d - wallT), feltMat);
    leftW.position.set(-w / 2 + wallT / 2, 0.06 + (h - 0.14) / 2, wallT / 2);
    const rightW = new THREE.Mesh(new THREE.BoxGeometry(wallT, h - 0.14, d - wallT), feltMat);
    rightW.position.set(w / 2 - wallT / 2, 0.06 + (h - 0.14) / 2, wallT / 2);
    // Exterior decorative timber slats on side walls
    const slatGeo = new THREE.BoxGeometry(0.018, h - 0.18, 0.03);
    for (let z = -d * 0.42; z <= d * 0.42; z += 0.075) {
      for (const sgn of [-1, 1]) {
        const slat = new THREE.Mesh(slatGeo, oakMat);
        slat.position.set(sgn * (w / 2 + 0.008), h / 2, z);
        holder.add(slat);
      }
    }
    // Front clear glass door + slim frame + stainless pull handle
    const frontGlass = new THREE.Mesh(new THREE.BoxGeometry(w - 0.16, h - 0.18, 0.014), glassMat);
    frontGlass.position.set(0, h / 2, d / 2 - 0.02);
    const pull = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.48, 12), stdMat('#cfd5dc', 0.25, 0.85));
    pull.position.set(w / 2 - 0.14, 1.05, d / 2 + 0.015);
    // Interior oak writing ledge + seated stool + ceiling LED glow panel
    const shelf = new THREE.Mesh(new THREE.BoxGeometry(w - 0.2, 0.035, 0.34), oakMat);
    shelf.position.set(0, 0.98, -d / 2 + wallT + 0.18);
    const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.16, 0.06, 16), feltMat);
    seat.position.set(0, 0.68, 0.08);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.035, 0.62, 12), accentMat);
    stem.position.set(0, 0.34, 0.08);
    const led = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.55, 0.015, d * 0.45),
      new THREE.MeshStandardMaterial({ color: '#fff4dc', emissive: '#ffdf9e', emissiveIntensity: 0.6 }),
    );
    led.position.set(0, h - 0.09, 0);
    holder.add(floorDeck, roofCap, backW, leftW, rightW, frontGlass, pull, shelf, seat, stem, led);
    holder.rotation.y = facing !== null ? Math.PI / 2 - facing : -recipe.angle;
    group.add(holder);
    group.userData.architecturalLock = true;
    return group;
  }

  if (subtype === 'meeting-pod') {
    const w = Math.max(1.8, recipe.widthM || 2.2);
    const d = Math.max(1.5, recipe.depthM || 1.75);
    const h = Math.max(1.9, recipe.heightM || 2.15);
    const wallT = 0.08;
    const feltMat = stdMat('#5f6b75', 0.9, 0.02);
    const cushionMat = stdMat('#8d97a1', 0.88, 0.01);
    const oakMat = stdMat('#c49b6c', 0.56, 0.04);
    const holder = new THREE.Group();
    const deck = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d), accentMat);
    deck.position.y = 0.025;
    const roof = new THREE.Mesh(new THREE.BoxGeometry(w, 0.07, d), feltMat);
    roof.position.y = h - 0.035;
    const back = new THREE.Mesh(new THREE.BoxGeometry(w, h - 0.12, wallT), feltMat);
    back.position.set(0, h / 2, -d / 2 + wallT / 2);
    const sideL = new THREE.Mesh(new THREE.BoxGeometry(wallT, h - 0.12, d - wallT), feltMat);
    sideL.position.set(-w / 2 + wallT / 2, h / 2, wallT / 2);
    const sideR = new THREE.Mesh(new THREE.BoxGeometry(wallT, h - 0.12, d - wallT), feltMat);
    sideR.position.set(w / 2 - wallT / 2, h / 2, wallT / 2);
    // Opposing upholstered booth benches along left & right walls
    const benchW = 0.52;
    const benchD = d - 0.24;
    for (const sgn of [-1, 1]) {
      const base = new THREE.Mesh(new THREE.BoxGeometry(benchW, 0.38, benchD), accentMat);
      base.position.set(sgn * (w / 2 - wallT - benchW / 2), 0.24, 0.04);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(benchW, 0.09, benchD), cushionMat);
      seat.position.set(sgn * (w / 2 - wallT - benchW / 2), 0.46, 0.04);
      const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.52, benchD), cushionMat);
      backrest.position.set(sgn * (w / 2 - wallT - 0.06), 0.74, 0.04);
      holder.add(base, seat, backrest);
    }
    // Central meeting table + wall-mounted huddle screen
    const tbl = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.65, w - benchW * 2 - 0.24), 0.04, d * 0.66), oakMat);
    tbl.position.set(0, 0.74, 0.02);
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.06, 0.7, 14), accentMat);
    ped.position.set(0, 0.37, 0.02);
    const tv = new THREE.Mesh(new THREE.BoxGeometry(Math.min(1.05, w * 0.5), 0.62, 0.04), stdMat('#1c2026', 0.25, 0.4));
    tv.position.set(0, 1.32, -d / 2 + wallT + 0.03);
    holder.add(deck, roof, back, sideL, sideR, tbl, ped, tv);
    holder.rotation.y = facing !== null ? Math.PI / 2 - facing : -recipe.angle;
    group.add(holder);
    group.userData.architecturalLock = true;
    return group;
  }

  if (
    subtype === 'cubicle-pod' ||
    subtype === 'cubicle-single' ||
    subtype === 'workstation-bay-single' ||
    subtype === 'workstation-l-modern' ||
    subtype === 'workstation-linear' ||
    subtype === 'workstation-glass' ||
    subtype === 'workstation-credenza' ||
    subtype === 'workstation-sitstand' ||
    subtype === 'workstation-callcenter' ||
    subtype === 'workstation-t-shape' ||
    subtype === 'workstation-u-shape' ||
    subtype === 'workstation-120' ||
    subtype === 'training-table' ||
    (subtype === 'workstation' && long >= 1.35)
  ) {
    const swapAxes = facing !== null && Math.abs(Math.cos(facing - recipe.angle)) > 0.707;
    const rawW = swapAxes ? recipe.depthM : recipe.widthM;
    const rawD = swapAxes ? recipe.widthM : recipe.depthM;
    const w = Math.max(0.95, rawW || 2.8);
    const d = Math.max(0.55, rawD || 1.55);
    const deskH = 0.74;
    const screenH =
      subtype === 'cubicle-single' || subtype === 'workstation-callcenter'
        ? Math.max(1.32, recipe.heightM || 1.36)
        : subtype === 'workstation-bay-single' || subtype === 'workstation-l-modern'
          ? Math.max(1.08, Math.min(1.18, recipe.heightM && recipe.heightM > 0.9 ? recipe.heightM : 1.1))
          : Math.max(1.2, recipe.heightM || 1.24);
    const oakMat = stdMat(look.body, 0.54, 0.04);
    const feltMat = stdMat(look.secondary, 0.88, 0.02);
    feltMat.name = 'workstation-acoustic-felt';
    const trimMat = stdMat('#b4bcc4', 0.32, 0.72);
    const screenMat = stdMat('#1c2026', 0.28, 0.35);
    const revealMat = stdMat('#707882', 0.62, 0.14);
    const pedMat = stdMat('#eef1f4', 0.48, 0.08);
    const glassSpineMat = new THREE.MeshStandardMaterial({
      color: '#cfe8f2',
      roughness: 0.14,
      metalness: 0.08,
      transparent: true,
      opacity: 0.42,
    });
    const holder = new THREE.Group();

    const chassis = new THREE.Group();
    chassis.name = 'desk-chassis';
    chassis.userData = { width: w, depth: d };
    holder.add(chassis);
    const family = recipe.kit?.family ?? 'U';
    const accessory = (parent: THREE.Group, name: string, x: number, y: number, z: number, width: number, height: number, depth: number, mat: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), mat);
      mesh.name = name;
      mesh.position.set(x,y,z);
      parent.add(mesh);
      return mesh;
    };
    // Origin at the back edge of one work surface. Local +Z points into the worktop.
    const addServices = (parent: THREE.Group, x: number, z: number, angle: number, span: number, modesty = true) => {
      const unit = new THREE.Group();
      unit.position.set(x,0,z);
      unit.rotation.y = angle;
      parent.add(unit);
      const dx = -Math.min(.32,span*.21);
      accessory(unit,'flip-top-bezel',dx,.742,.134,.265,.004,.092,accentMat);
      accessory(unit,'flip-top',dx,.745,.131,.25,.003,.074,trimMat);
      accessory(unit,'cable-tray',0,.65,.135,span*.67,.058,.13,accentMat);
      if (modesty) accessory(unit,'modesty',0,.535,.055,span-.2,.336,.018,pedMat);
      if (recipe.kit?.power) {
        accessory(unit,'power-module',dx,.77,.134,.25,.048,.076,accentMat);
        for (const off of [-.076,0,.076]) accessory(unit,'socket',dx+off,.795,.134,.043,.003,.043,trimMat);
      }
    };

    const addCastors = (unit: THREE.Group, width: number) => {
      for (const x of [-1,1]) for (const z of [-1,1]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(.023,.023,.027,12),screenMat);
        wheel.name = 'castor';
        wheel.rotation.z = Math.PI/2;
        wheel.position.set(x*(width/2-.042),.023,z*.19);
        unit.add(wheel);
      }
    };
    const addMonitorAt = (mx: number, mz: number, rotY: number) => {
      if (recipe.hideMonitors) return;
      const mGroup = new THREE.Group();
      const standBase = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.012, 0.14), accentMat);
      standBase.position.y = 0.006;
      const standNeck = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.025), accentMat);
      standNeck.position.set(0, 0.08, -0.04);
      const panel = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.33, 0.022), screenMat);
      panel.position.set(0, 0.28, -0.02);
      const kb = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.014, 0.13), accentMat);
      kb.position.set(0, 0.007, 0.15);
      mGroup.add(standBase, standNeck, panel, kb);
      mGroup.position.set(mx, deskH, mz);
      mGroup.rotation.y = rotY;
      holder.add(mGroup);
    };

    const addPedestalAt = (px: number, pz: number, rotY = 0) => {
      const pGroup = new THREE.Group();
      pGroup.name = "mobile-pedestal";
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.41, 0.58, 0.5), pedMat);
      body.position.y = 0.32;
      pGroup.add(body);
      addCastors(pGroup,.41);
      // 3 crisp drawer reveals & slim anodized aluminum pulls on the user-facing front (+Z)
      for (const gy of [0.22, 0.41, 0.54]) {
        const groove = new THREE.Mesh(new THREE.BoxGeometry(0.39, 0.008, 0.008), revealMat);
        groove.position.set(0, gy, 0.252);
        const pull = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.012, 0.012), trimMat);
        pull.position.set(0, gy - 0.03, 0.254);
        pGroup.add(groove, pull);
      }
      pGroup.position.set(px, 0, pz);
      pGroup.rotation.y = rotY;
      holder.add(pGroup);
    };

    function portal(span: number, height: number) {
      const frame = new THREE.Group();
      frame.name = 'frame-' + family;
      const wood = family === 'Wood';
      const spread = family === 'A' || wood ? Math.min(.13,span*.2) : 0;
      accessory(frame,'crossbar',0,height-.02,0,.045,.04,span-spread*2,accentMat);
      if (family === 'O') accessory(frame,'floor-rail',0,.016,0,.04,.032,span,accentMat);
      for (const sign of [-1,1]) {
        const length = Math.hypot(height-.03,spread);
        const post = new THREE.Mesh(wood ? new THREE.CylinderGeometry(.038,.021,length,12) :
          new THREE.BoxGeometry(.04,length,.04), wood ? oakMat : accentMat);
        post.position.set(0,height/2,sign*(span/2-.024-spread/2));
        post.rotation.x = -sign*Math.atan2(spread,height-.03);
        frame.add(post);
        accessory(frame,'glide',0,.008,sign*(span/2-.024),.038,.016,.038,accentMat);
      }
      return frame;
    }
    const addULoopLeg = (lx: number, zCenter: number, spanD: number, legH = deskH - .032) => {
      const frame = portal(spanD,legH);
      frame.position.set(lx,0,zCenter);
      chassis.add(frame);
    };

    const lowReturn = recipe.kit?.returnStyle !== 'flush';
    // The local origin is the back centre of the long worktop. +Z points to the user.
    function cabinetDesk(width: number, depth: number, topDepth: number, left: boolean) {
      const desk = new THREE.Group();
      const side = left ? -1 : 1;
      const length = Math.min(1.382, depth-.09);
      const cabinet = serviceReturn(length, left ? 1 : -1, pedMat);
      cabinet.position.set(side*(width/2-.185),0,depth-length/2);
      desk.add(cabinet);
      accessory(desk,'main-desk',0,.726,topDepth/2,width,.028,topDepth,oakMat);
      // Support the desktop above the cabinet without a second return slab.
      accessory(desk,'cabinet-riser',side*(width/2-.18),.641,topDepth-.14,.145,.142,.12,accentMat);
      const end = portal(topDepth-.06,.712);
      end.position.set(-side*(width/2-.055),0,topDepth/2);
      desk.add(end);
      addServices(desk,0,0,0,width);
      const panelHeight = screenH-deskH;
      accessory(desk,'front-screen',0,deskH+panelHeight/2,.02,width-.05,panelHeight,.029,feltMat);
      if (recipe.kit?.sidePanel || !recipe.kit)
        accessory(desk,'side-screen',side*(width/2-.02),deskH+panelHeight/2,topDepth/2,.029,panelHeight,topDepth-.04,feltMat);
      return desk;
    }

    if (subtype === 'workstation-bay-single') {
      // NARBUTAS NOVA U single architectural office workstation bay
      const top = new THREE.Mesh(new THREE.BoxGeometry(w - 0.02, 0.028, d - 0.02), oakMat);
      top.position.set(0, deskH - 0.014, 0);
      const cableBeam = new THREE.Mesh(new THREE.BoxGeometry(w - 0.14, 0.065, 0.09), accentMat);
      cableBeam.position.set(0, deskH - 0.09, -d * 0.16);
      chassis.add(top, cableBeam);
      addServices(holder,0,-d/2,0,w);
      if (recipe.kit?.sidePanel) accessory(holder,'side-screen',-w/2+.025,.91,0,.032,.34,d-.08,feltMat);
      // Twin open architectural U-loop steel portal legs
      addULoopLeg(-w / 2 + 0.055, 0, Math.max(0.48, d - 0.06));
      addULoopLeg(w / 2 - 0.055, 0, Math.max(0.48, d - 0.06));
      // Clean desk-mounted acoustic PET privacy screen with anodized aluminum top channel
      const screenPanelH = Math.max(0.32, screenH - deskH);
      const backScreen = new THREE.Mesh(new THREE.BoxGeometry(w - 0.04, screenPanelH, 0.032), feltMat);
      backScreen.position.set(0, deskH + screenPanelH / 2 - 0.02, -d / 2 + 0.02);
      const backCap = new THREE.Mesh(new THREE.BoxGeometry(w - 0.035, 0.016, 0.038), trimMat);
      backCap.position.set(0, deskH + screenPanelH - 0.015, -d / 2 + 0.02);
      holder.add(backScreen, backCap);
      // Tucked 3-drawer white steel mobile pedestal when desk is wide enough (>= 1.1m)
      if (w >= 1.1) {
        addPedestalAt(w / 2 - 0.31, Math.min(0.08, d * 0.12), 0);
      }
      addMonitorAt(w >= 1.1 ? -0.1 : 0, -d / 2 + 0.24, 0);
    } else if (subtype === 'workstation-l-modern') {
      // Exact CAD-polygon L-shaped architectural workstation (preserves BOTH left-handed & right-handed
      // mirrored CAD L-desks at any angle, even when facing is unknown, with zero pinwheel collisions).
      const cadPts = clean.map((q) => ({ x: q.x - recipe.centerM.x, z: q.y - recipe.centerM.y }));
      let signedArea2 = 0;
      for (let i = 0; i < cadPts.length; i++) {
        const a = cadPts[i]!;
        const b = cadPts[(i + 1) % cadPts.length]!;
        signedArea2 += a.x * b.z - b.x * a.z;
      }
      const inwardSign = signedArea2 >= 0 ? 1 : -1;
      const cadEdges = cadPts.map((a, i) => {
        const bIdx = (i + 1) % cadPts.length;
        const b = cadPts[bIdx]!;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        const tx = len > 1e-5 ? dx / len : 1;
        const tz = len > 1e-5 ? dz / len : 0;
        return {
          aIdx: i,
          bIdx,
          a,
          b,
          len,
          tx,
          tz,
          inX: -tz * inwardSign,
          inZ: tx * inwardSign,
          midX: (a.x + b.x) / 2,
          midZ: (a.z + b.z) / 2,
        };
      });

      const byLen = [...cadEdges].sort((u, v) => v.len - u.len);
      const e1 = byLen[0];
      const e2 = byLen[1];
      const sharesCorner =
        Boolean(e1 && e2) &&
        (e1!.bIdx === e2!.aIdx || e2!.bIdx === e1!.aIdx) &&
        Math.abs(e1!.tx * e2!.tx + e1!.tz * e2!.tz) < 0.35;
      if (lowReturn && sharesCorner && e1 && e2 && cadPts.length >= 5 && Math.min(e1.len,e2.len) >= 1.05) {
        // The wider arm carries the desktop. Derive handedness from the CAD
        // edges rather than the room rotation or the order of the vertices.
        const corner = e1.bIdx === e2.aIdx ? e1.bIdx : e1.aIdx;
        const armDepth = (e: typeof e1) => {
          const tip = e.aIdx === corner ? e.bIdx : e.aIdx;
          return cadEdges.find(other => other !== e && (other.aIdx === tip || other.bIdx === tip))?.len ?? .7;
        };
        const [main, wing] = armDepth(e1) >= armDepth(e2) ? [e1,e2] : [e2,e1];
        const c = cadPts[corner]!;
        const left = (c.x-main.midX)*main.inZ - (c.z-main.midZ)*main.inX < 0;
        const desk = cabinetDesk(main.len,wing.len,THREE.MathUtils.clamp(armDepth(main),.45,.95),left);
        desk.rotation.y = Math.atan2(main.inX,main.inZ);
        desk.position.set(main.midX,0,main.midZ);
        group.add(desk);
        return group;
      }
      const topExtruded =
        cadPts.length >= 5 && sharesCorner && e1!.len >= 1.05 && e2!.len >= 1.05
          ? safeExtrude(clean, recipe.centerM, deskH - 0.028, deskH, oakMat, false)
          : null;

      if (topExtruded && e1 && e2) {
        const exactGroup = new THREE.Group();
        topExtruded.name = 'desk-with-return';
        exactGroup.add(topExtruded);
        addServices(exactGroup,e1.midX,e1.midZ,Math.atan2(e1.inX,e1.inZ),e1.len);

        const screenPanelH = Math.max(0.32, screenH - deskH);
        const legH = deskH - 0.028;

        // 1. Clamp-on acoustic PET privacy screens + anodized aluminum top caps strictly along the 2 outer back edges
        for (const backEdge of [e1, e2]) {
          const rotY = Math.atan2(-backEdge.tz, backEdge.tx);
          const inset = 0.02;
          const sx = backEdge.midX + backEdge.inX * inset;
          const sz = backEdge.midZ + backEdge.inZ * inset;
          const panelLen = Math.max(0.4, backEdge.len - 0.03);
          const screenMesh = new THREE.Mesh(new THREE.BoxGeometry(panelLen, screenPanelH, 0.032), feltMat);
          screenMesh.position.set(sx, deskH + screenPanelH / 2 - 0.015, sz);
          screenMesh.rotation.y = rotY;
          const capMesh = new THREE.Mesh(new THREE.BoxGeometry(panelLen + 0.006, 0.016, 0.038), trimMat);
          capMesh.position.set(sx, deskH + screenPanelH - 0.01, sz);
          capMesh.rotation.y = rotY;
          if (!recipe.kit || backEdge === e1 || recipe.kit.sidePanel) exactGroup.add(screenMesh, capMesh);

          // Recessed under-desk steel cable beam running parallel to each back wing
          const beamInset = 0.24;
          const beamLen = Math.max(0.4, backEdge.len - 0.36);
          const beam = new THREE.Mesh(new THREE.BoxGeometry(beamLen, 0.055, 0.075), accentMat);
          beam.position.set(backEdge.midX + backEdge.inX * beamInset, deskH - 0.08, backEdge.midZ + backEdge.inZ * beamInset);
          beam.rotation.y = rotY;
          exactGroup.add(beam);
        }

        // 2. Outer 90-degree corner vertical support leg tucked cleanly inside the apex
        const cornerIdx = e1.bIdx === e2.aIdx ? e1.bIdx : e1.aIdx;
        const cornerPt = cadPts[cornerIdx]!;
        const cornerInX = e1.inX + e2.inX;
        const cornerInZ = e1.inZ + e2.inZ;
        const cornerPost = new THREE.Mesh(new THREE.BoxGeometry(0.044, legH, 0.044), accentMat);
        cornerPost.position.set(cornerPt.x + cornerInX * 0.075, legH / 2, cornerPt.z + cornerInZ * 0.075);
        exactGroup.add(cornerPost);

        // 3. Open architectural white steel U-loop portal legs on BOTH outer arm-end edges
        const outerTipA = e1.bIdx === cornerIdx ? e1.aIdx : e1.bIdx;
        const outerTipB = e2.bIdx === cornerIdx ? e2.aIdx : e2.bIdx;
        const armEndEdges = cadEdges.filter(
          (ed) =>
            ed !== e1 &&
            ed !== e2 &&
            ed.len >= 0.42 &&
            ed.len <= 1.1 &&
            (ed.aIdx === outerTipA || ed.bIdx === outerTipA || ed.aIdx === outerTipB || ed.bIdx === outerTipB),
        );

        const addAlignedULoop = (ed: (typeof cadEdges)[number]) => {
          const uGroup = portal(Math.max(.36,ed.len-.06),legH);
          const inset = .06;
          const rotY = Math.atan2(ed.tx, ed.tz);
          uGroup.position.set(ed.midX + ed.inX * inset, 0, ed.midZ + ed.inZ * inset);
          uGroup.rotation.y = rotY;
          exactGroup.add(uGroup);
        };

        for (const ed of armEndEdges.slice(0, 2)) {
          addAlignedULoop(ed);
        }

        // 4. Tucked 3-drawer white steel mobile pedestal under the narrower return arm, facing the inner chair cutout
        const pedEdge = [...armEndEdges].sort((u, v) => u.len - v.len)[0];
        if (pedEdge && pedEdge.len >= 0.5) {
          const pGroup = new THREE.Group();
          pGroup.name = 'mobile-pedestal';
          const pedW = Math.min(0.41, pedEdge.len - 0.14);
          const body = new THREE.Mesh(new THREE.BoxGeometry(pedW, 0.58, 0.48), pedMat);
          body.position.y = 0.32;
          pGroup.add(body);
          addCastors(pGroup,pedW);
          for (const gy of [0.22, 0.41, 0.54]) {
            const groove = new THREE.Mesh(new THREE.BoxGeometry(pedW - 0.02, 0.008, 0.008), revealMat);
            groove.position.set(0, gy, 0.242);
            const pull = new THREE.Mesh(new THREE.BoxGeometry(Math.min(0.12, pedW * 0.35), 0.012, 0.012), trimMat);
            pull.position.set(0, gy - 0.03, 0.244);
            pGroup.add(groove, pull);
          }
          pGroup.position.set(pedEdge.midX + pedEdge.inX * 0.32, 0, pedEdge.midZ + pedEdge.inZ * 0.32);
          pGroup.rotation.y = Math.atan2(pedEdge.inX, pedEdge.inZ);
          exactGroup.add(pGroup);
          if (recipe.kit?.service && e2.len >= 1.5) {
            const service = new THREE.Group();
            service.position.set(pedEdge.midX + pedEdge.inX*.81,0,pedEdge.midZ + pedEdge.inZ*.81);
            service.rotation.y = pGroup.rotation.y;
            accessory(service,'service-unit',0,.318,0,pedW,.636,.39,pedMat);
            accessory(service,'service-shelf',0,.46,0,pedW+.012,.02,.395,accentMat);
            exactGroup.add(service);
          }
        }

        group.add(exactGroup);
        return group;
      }

      // Fallback rectangular-footprint L-workstation (e.g. Library placement without 6-vertex CAD polygon)
      const mainD = Math.min(0.76, Math.max(0.58, d * 0.48));
      if (lowReturn) {
        const desk = cabinetDesk(w,d,mainD,!!recipe.kit?.left);
        desk.position.z = -d/2;
        holder.add(desk);
        holder.rotation.y = facing !== null ? Math.PI/2-facing : -recipe.angle;
        group.add(holder);
        return group;
      }
      const retW = Math.min(0.68, Math.max(0.52, w * 0.42));
      const retLen = Math.max(0.12, d - mainD);
      const mainTop = new THREE.Mesh(new THREE.BoxGeometry(w - 0.02, 0.028, mainD), oakMat);
      mainTop.position.set(0, deskH - 0.014, -d / 2 + mainD / 2);
      const retTop = new THREE.Mesh(new THREE.BoxGeometry(retW, 0.028, retLen), oakMat);
      retTop.position.set(w / 2 - retW / 2, deskH - 0.014, d / 2 - retLen / 2);
      const cableBeam = new THREE.Mesh(new THREE.BoxGeometry(w - 0.16, 0.06, 0.08), accentMat);
      cableBeam.position.set(0, deskH - 0.085, -d / 2 + mainD * 0.36);
      retTop.name = 'side-return';
      chassis.add(mainTop, retTop, cableBeam);
      addServices(holder,0,-d/2,0,w);
      addPedestalAt(-w/2+.31,-d/2+mainD*.55);
      if (recipe.kit?.left) holder.scale.x = -1;

      addULoopLeg(-w / 2 + 0.055, -d / 2 + mainD / 2, Math.max(0.46, mainD - 0.06));
      addULoopLeg(w / 2 - 0.055, -d / 2 + mainD / 2, Math.max(0.46, mainD - 0.06));

      const credH = deskH - 0.032;
      const credD = Math.max(0.1, retLen - 0.04);
      const credW = Math.max(0.1, retW - 0.04);
      const credBody = new THREE.Mesh(new THREE.BoxGeometry(credW, credH - 0.04, credD), pedMat);
      credBody.position.set(w / 2 - retW / 2, 0.04 + (credH - 0.04) / 2, d / 2 - retLen / 2);
      const credPlinth = new THREE.Mesh(new THREE.BoxGeometry(credW - 0.04, 0.04, credD - 0.04), accentMat);
      credPlinth.position.set(w / 2 - retW / 2, 0.02, d / 2 - retLen / 2);
      credBody.name = 'side-unit';
      holder.add(credBody, credPlinth);
      for (const gy of [0.22, 0.42, 0.58]) {
        const groove = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.008, credD - 0.06), revealMat);
        groove.position.set(w / 2 - retW + 0.018, gy, d / 2 - retLen / 2);
        const pull = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, Math.min(0.16, credD * 0.3)), trimMat);
        pull.position.set(w / 2 - retW + 0.016, gy - 0.03, d / 2 - retLen / 2);
        holder.add(groove, pull);
      }

      const screenPanelH = Math.max(0.32, screenH - deskH);
      const backScreen = new THREE.Mesh(new THREE.BoxGeometry(w - 0.04, screenPanelH, 0.032), feltMat);
      backScreen.position.set(0, deskH + screenPanelH / 2 - 0.02, -d / 2 + 0.02);
      const backCap = new THREE.Mesh(new THREE.BoxGeometry(w - 0.035, 0.016, 0.038), trimMat);
      backCap.position.set(0, deskH + screenPanelH - 0.015, -d / 2 + 0.02);
      const sideScreen = new THREE.Mesh(new THREE.BoxGeometry(0.032, screenPanelH, d - 0.04), feltMat);
      sideScreen.position.set(w / 2 - 0.02, deskH + screenPanelH / 2 - 0.02, 0);
      const sideCap = new THREE.Mesh(new THREE.BoxGeometry(0.038, 0.016, d - 0.035), trimMat);
      sideCap.position.set(w / 2 - 0.02, deskH + screenPanelH - 0.015, 0);
      holder.add(backScreen, backCap);
      if (recipe.kit?.sidePanel) holder.add(sideScreen,sideCap);

      addMonitorAt(-w * 0.14, -d / 2 + 0.24, 0);
    } else if (subtype === 'training-table') {
      // Flip-top modular folding training desk with steel T-legs, castors & modesty panel
      const top = new THREE.Mesh(new THREE.BoxGeometry(w, 0.03, d), oakMat);
      top.position.set(0, deskH - 0.015, 0);
      const modesty = new THREE.Mesh(new THREE.BoxGeometry(w - 0.18, 0.28, 0.02), feltMat);
      modesty.position.set(0, deskH - 0.19, -d / 2 + 0.09);
      const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(w - 0.16, 0.045, 0.045), accentMat);
      crossBeam.position.set(0, deskH - 0.06, 0);
      holder.add(top, modesty, crossBeam);
      for (const sx of [-1, 1]) {
        const lx = sx * (w / 2 - 0.1);
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.045, deskH - 0.08, 0.045), accentMat);
        post.position.set(lx, 0.05 + (deskH - 0.08) / 2, 0);
        const foot = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.032, d - 0.08), accentMat);
        foot.position.set(lx, 0.045, 0);
        holder.add(post, foot);
        for (const sz of [-1, 1]) {
          const castor = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.026, 12), trimMat);
          castor.rotation.z = Math.PI / 2;
          castor.position.set(lx, 0.025, sz * (d / 2 - 0.08));
          holder.add(castor);
        }
      }
    } else if (subtype === 'workstation-120') {
      // True 3-seat 120-degree Y-shape radial workstation cluster (M&W 120 Degree Combination)
      const armLen = Math.min(w, d) * 0.48;
      const armW = 0.72;
      const partT = 0.05;
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, screenH, 16), trimMat);
      hub.position.y = screenH / 2;
      holder.add(hub);
      for (let i = 0; i < 3; i++) {
        const ang = (i * 2 * Math.PI) / 3;
        const wingGroup = new THREE.Group();
        wingGroup.rotation.y = ang;
        // Radial acoustic felt divider arm
        const fin = new THREE.Mesh(new THREE.BoxGeometry(armLen, screenH, partT), feltMat);
        fin.position.set(armLen / 2, screenH / 2, 0);
        const finCap = new THREE.Mesh(new THREE.BoxGeometry(armLen + 0.01, 0.024, partT + 0.008), trimMat);
        finCap.position.set(armLen / 2, screenH + 0.012, 0);
        // 120-degree angled desk leaf between divider i and divider i+1 (bisector at +60 deg)
        const sectorGroup = new THREE.Group();
        sectorGroup.rotation.y = Math.PI / 3;
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(armLen * 0.94, 0.032, armW), oakMat);
        leaf.position.set(armLen * 0.46, deskH - 0.016, 0);
        const endLeg = new THREE.Mesh(new THREE.BoxGeometry(0.04, deskH - 0.03, armW * 0.8), accentMat);
        endLeg.position.set(armLen * 0.88, (deskH - 0.03) / 2, 0);
        const mon = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.32, 0.52), screenMat);
        mon.position.set(armLen * 0.28, deskH + 0.25, 0);
        const monNeck = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.16, 0.03), accentMat);
        monNeck.position.set(armLen * 0.26, deskH + 0.08, 0);
        const ped = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.6, 0.48), stdMat('#e4e6e8', 0.55, 0.08));
        ped.position.set(armLen * 0.66, 0.3, 0.16);
        sectorGroup.add(leaf, endLeg, mon, monNeck, ped);
        wingGroup.add(fin, finCap, sectorGroup);
        holder.add(wingGroup);
      }
    } else if (subtype === 'workstation-t-shape' || subtype === 'workstation-u-shape') {
      // 2-Pax L-Desk Cluster: T-Shape (central shared return) or U-Shape (outer return wings)
      const partT = 0.05;
      const topD = Math.min(0.74, d * 0.46);
      const retW = 0.62;
      const retLen = Math.max(0.55, d - topD - 0.04);
      // Back acoustic spine running full width
      const backSpine = new THREE.Mesh(new THREE.BoxGeometry(w, screenH, partT), feltMat);
      backSpine.position.set(0, screenH / 2, -d / 2 + partT / 2);
      const backCap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.01, 0.024, partT + 0.008), trimMat);
      backCap.position.set(0, screenH + 0.012, -d / 2 + partT / 2);
      holder.add(backSpine, backCap);

      // Main worktop spanning both seats along back spine
      const mainTop = new THREE.Mesh(new THREE.BoxGeometry(w - 0.02, 0.032, topD), oakMat);
      mainTop.position.set(0, deskH - 0.016, -d / 2 + partT + topD / 2 + 0.005);
      holder.add(mainTop);

      if (subtype === 'workstation-t-shape') {
        // Central shared divider wing + twin center returns forming a T
        const midDiv = new THREE.Mesh(new THREE.BoxGeometry(partT, screenH, d), feltMat);
        midDiv.position.set(0, screenH / 2, 0);
        const midCap = new THREE.Mesh(new THREE.BoxGeometry(partT + 0.008, 0.024, d + 0.01), trimMat);
        midCap.position.set(0, screenH + 0.012, 0);
        holder.add(midDiv, midCap);
        for (const sx of [-1, 1]) {
          const retTop = new THREE.Mesh(new THREE.BoxGeometry(retW, 0.032, retLen), oakMat);
          retTop.position.set(sx * (partT / 2 + retW / 2 + 0.005), deskH - 0.016, d / 2 - retLen / 2 - 0.01);
          const outerLeg = new THREE.Mesh(new THREE.BoxGeometry(0.045, deskH - 0.03, topD * 0.85), accentMat);
          outerLeg.position.set(sx * (w / 2 - 0.05), (deskH - 0.03) / 2, -d / 2 + partT + topD / 2);
          const retLeg = new THREE.Mesh(new THREE.BoxGeometry(retW * 0.82, deskH - 0.03, 0.045), accentMat);
          retLeg.position.set(sx * (partT / 2 + retW / 2 + 0.005), (deskH - 0.03) / 2, d / 2 - 0.06);
          holder.add(retTop, outerLeg, retLeg);
          addMonitorAt(sx * (w * 0.27), -d / 2 + partT + 0.24, 0);
          addPedestalAt(sx * (partT / 2 + retW / 2 + 0.02), d / 2 - 0.34);
        }
      } else {
        // U-Shape: twin outer returns + outer side privacy screens framing an open center U-bay
        const centerDiv = new THREE.Mesh(new THREE.BoxGeometry(partT, screenH - 0.2, topD), feltMat);
        centerDiv.position.set(0, 0.2 + (screenH - 0.2) / 2, -d / 2 + partT + topD / 2);
        holder.add(centerDiv);
        for (const sx of [-1, 1]) {
          const sidePanel = new THREE.Mesh(new THREE.BoxGeometry(partT, screenH, d), feltMat);
          sidePanel.position.set(sx * (w / 2 - partT / 2), screenH / 2, 0);
          const retTop = new THREE.Mesh(new THREE.BoxGeometry(retW, 0.032, retLen), oakMat);
          retTop.position.set(sx * (w / 2 - partT - retW / 2 - 0.005), deskH - 0.016, d / 2 - retLen / 2 - 0.01);
          const retLeg = new THREE.Mesh(new THREE.BoxGeometry(retW * 0.82, deskH - 0.03, 0.045), accentMat);
          retLeg.position.set(sx * (w / 2 - partT - retW / 2 - 0.005), (deskH - 0.03) / 2, d / 2 - 0.06);
          holder.add(sidePanel, retTop, retLeg);
          addMonitorAt(sx * (w * 0.24), -d / 2 + partT + 0.24, 0);
          addPedestalAt(sx * (w / 2 - partT - retW / 2), d / 2 - 0.34);
        }
      }
    } else if (subtype === 'cubicle-pod') {
      // 4-seat cross-partitioned acoustic cubicle pod (Plus / + / X-Shape)
      const partT = 0.055;
      const spineX = new THREE.Mesh(new THREE.BoxGeometry(w, screenH, partT), feltMat);
      spineX.position.y = screenH / 2;
      const spineZ = new THREE.Mesh(new THREE.BoxGeometry(partT, screenH, d), feltMat);
      spineZ.position.y = screenH / 2;
      const capX = new THREE.Mesh(new THREE.BoxGeometry(w + 0.01, 0.025, partT + 0.01), trimMat);
      capX.position.y = screenH + 0.012;
      const capZ = new THREE.Mesh(new THREE.BoxGeometry(partT + 0.01, 0.025, d + 0.01), trimMat);
      capZ.position.y = screenH + 0.012;
      holder.add(spineX, spineZ, capX, capZ);

      const qW = w / 2 - 0.06;
      const qD = d / 2 - 0.06;
      const topDepth = Math.min(0.7, qD * 0.48);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          // Main wing along X + return wing along Z (L-cubicle desk)
          const mainTop = new THREE.Mesh(new THREE.BoxGeometry(qW - 0.04, 0.032, topDepth), oakMat);
          mainTop.position.set(sx * (w / 4 + 0.01), deskH - 0.016, sz * (partT / 2 + topDepth / 2 + 0.01));
          const retLen = Math.max(0.45, qD - topDepth - 0.06);
          const retTop = new THREE.Mesh(new THREE.BoxGeometry(topDepth * 0.85, 0.032, retLen), oakMat);
          retTop.position.set(sx * (partT / 2 + topDepth * 0.425 + 0.01), deskH - 0.016, sz * (partT / 2 + topDepth + retLen / 2 + 0.01));
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.04, deskH - 0.03, topDepth * 0.82), accentMat);
          leg.position.set(sx * (w / 2 - 0.08), (deskH - 0.03) / 2, sz * (partT / 2 + topDepth / 2 + 0.01));
          holder.add(mainTop, retTop, leg);
          addMonitorAt(sx * (w * 0.28), sz * (partT / 2 + 0.24), sz > 0 ? 0 : Math.PI);
          addPedestalAt(sx * (w / 2 - 0.34), sz * (partT / 2 + 0.32));
        }
      }
    } else if (subtype === 'cubicle-single') {
      // 3-sided acoustic felt privacy cubicle with desk, monitor & mobile pedestal
      const partT = 0.055;
      const back = new THREE.Mesh(new THREE.BoxGeometry(w, screenH, partT), feltMat);
      back.position.set(0, screenH / 2, -d / 2 + partT / 2);
      const sideL = new THREE.Mesh(new THREE.BoxGeometry(partT, screenH, d), feltMat);
      sideL.position.set(-w / 2 + partT / 2, screenH / 2, 0);
      const sideR = new THREE.Mesh(new THREE.BoxGeometry(partT, screenH, d), feltMat);
      sideR.position.set(w / 2 - partT / 2, screenH / 2, 0);
      const capBack = new THREE.Mesh(new THREE.BoxGeometry(w + 0.01, 0.025, partT + 0.01), trimMat);
      capBack.position.set(0, screenH + 0.012, -d / 2 + partT / 2);
      const deskD = Math.min(0.75, d * 0.48);
      const deskTop = new THREE.Mesh(new THREE.BoxGeometry(w - partT * 2 - 0.02, 0.032, deskD), oakMat);
      deskTop.position.set(0, deskH - 0.016, -d / 2 + partT + deskD / 2 + 0.01);
      holder.add(back, sideL, sideR, capBack, deskTop);
      addMonitorAt(0, -d / 2 + partT + 0.24, 0);
      addPedestalAt(w / 2 - partT - 0.25, -d / 2 + partT + 0.34);
    } else {
      // Modular linear single-side OR back-to-back workstation train
      // Variants: standard PET spine, glass divider spine, integrated side credenza, dual sit-stand, call-center privacy wings
      const isLinear = subtype === 'workstation-linear';
      const isGlass = subtype === 'workstation-glass';
      const wantsSides = recipe.kit?.returns || recipe.kit?.service || subtype === 'workstation-credenza';
      const isCredenza = wantsSides && d < 2.3 && w >= 2.1;
      const isSitStand = subtype === 'workstation-sitstand';
      const isCallCenter = subtype === 'workstation-callcenter';
      const credW = isCredenza ? 0.52 : 0;
      const deskSpanW = Math.max(1.35, w - credW);
      const deskOffsetX = isCredenza ? -credW / 2 : 0;
      const rows = isLinear ? 1 : d >= 1.18 ? 2 : 1;
      const cols = Math.max(1, Math.min(6, Math.round(deskSpanW / 1.45)));
      const bayW = deskSpanW / cols;
      const returns = wantsSides && rows === 2 && d >= 2.3 && bayW >= 1.15;
      const benchDepth = returns ? 1.56 : d;
      const bayD = rows === 2 ? (benchDepth - 0.06) / 2 : d;

      if (rows === 2) {
        if (isGlass) {
          // Frosted tempered glass acoustic divider + brushed aluminum clamps & base channel
          const lowerRail = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.04, 0.04, 0.045), trimMat);
          lowerRail.position.set(deskOffsetX, deskH + 0.01, 0);
          const glassPane = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.06, screenH - deskH, 0.014), glassSpineMat);
          glassPane.position.set(deskOffsetX, deskH + (screenH - deskH) / 2, 0);
          const topTrim = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.04, 0.018, 0.024), trimMat);
          topTrim.position.set(deskOffsetX, screenH + 0.008, 0);
          holder.add(lowerRail, glassPane, topTrim);
        } else {
          const spineBaseY = isCallCenter ? 0.08 : 0.35;
          const spine = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.04, screenH - spineBaseY, 0.045), feltMat);
          spine.position.set(deskOffsetX, spineBaseY + (screenH - spineBaseY) / 2, 0);
          const cap = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.03, 0.022, 0.052), trimMat);
          cap.position.set(deskOffsetX, screenH + 0.01, 0);
          holder.add(spine, cap);
        }
        // Per-seat acoustic side privacy wings for Call Center / Modular Cubicle trains
        if (isCallCenter) {
          for (let i = 0; i <= cols; i++) {
            const wx = deskOffsetX - deskSpanW / 2 + i * bayW;
            const wing = new THREE.Mesh(new THREE.BoxGeometry(0.042, screenH - 0.08, d - 0.04), feltMat);
            wing.position.set(wx, 0.08 + (screenH - 0.08) / 2, 0);
            const wingCap = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.022, d - 0.02), trimMat);
            wingCap.position.set(wx, screenH + 0.01, 0);
            holder.add(wing, wingCap);
          }
        }
      } else {
        // Linear single-line train: continuous back acoustic PET screen + aluminum top cap + bay dividers
        const backScreen = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.02, screenH - 0.32, 0.042), feltMat);
        backScreen.position.set(deskOffsetX, 0.32 + (screenH - 0.32) / 2, -d / 2 + 0.024);
        const backCap = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.01, 0.022, 0.05), trimMat);
        backCap.position.set(deskOffsetX, screenH + 0.01, -d / 2 + 0.024);
        holder.add(backScreen, backCap);
        // Subtle between-bay desk divider fins along linear run
        for (let i = 1; i < cols; i++) {
          const bx = deskOffsetX - deskSpanW / 2 + i * bayW;
          const fin = new THREE.Mesh(new THREE.BoxGeometry(0.032, screenH - deskH, d * 0.72), feltMat);
          fin.position.set(bx, deskH + (screenH - deskH) / 2, -d * 0.1);
          holder.add(fin);
        }
      }

      // Legs: either motorized dual telescopic sit-stand columns or shared architectural A-frame portal legs
      if (isSitStand) {
        const cableTray = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.12, 0.09, 0.14), accentMat);
        cableTray.position.set(deskOffsetX, deskH - 0.11, 0);
        holder.add(cableTray);
        for (let c = 0; c < cols; c++) {
          const bx = deskOffsetX - deskSpanW / 2 + (c + 0.5) * bayW;
          for (const sx of [-1, 1]) {
            const colX = bx + sx * (bayW * 0.42);
            for (let r = 0; r < rows; r++) {
              const rz = rows === 2 ? (r === 0 ? -(bayD / 2 + 0.03) : bayD / 2 + 0.03) : 0;
              const col = new THREE.Mesh(new THREE.BoxGeometry(0.065, deskH - 0.04, 0.085), accentMat);
              col.position.set(colX, (deskH - 0.04) / 2, rz);
              const foot = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.028, bayD * 0.78), accentMat);
              foot.position.set(colX, 0.014, rz);
              holder.add(col, foot);
            }
          }
        }
      } else {
        // Shared architectural NARBUTAS NOVA U-loop steel portal legs + central under-desk cable spine
        const cableBeam = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.14, 0.075, rows === 2 ? 0.16 : 0.09), accentMat);
        cableBeam.position.set(deskOffsetX, deskH - 0.095, rows === 2 ? 0 : -d * 0.15);
        chassis.add(cableBeam);
        for (let i = 0; i <= cols; i++) {
          if (returns && lowReturn && i > 0 && i < cols && i % 2 === 1) continue;
          const lx = deskOffsetX - deskSpanW / 2 + i * bayW;
          const insetX = i === 0 ? lx + 0.055 : i === cols ? lx - 0.055 : lx;
          addULoopLeg(insetX, 0, Math.max(0.5, benchDepth - 0.08));
        }
      }

      // Integrated end credenza storage tower (Ottimo 4 Pax with Credenza / M&W Fixed Pedestal Bench)
      if (isCredenza) {
        const credX = deskSpanW / 2;
        if (lowReturn) {
          const cabinet = serviceReturn(d,-1,pedMat);
          cabinet.position.x = credX;
          holder.add(cabinet);
        } else {
        const credBody = new THREE.Mesh(new THREE.BoxGeometry(credW - 0.02, deskH - 0.04, d - 0.04), stdMat('#eaecef', 0.52, 0.06));
        credBody.position.set(credX, (deskH - 0.04) / 2, 0);
        const credTop = new THREE.Mesh(new THREE.BoxGeometry(credW, 0.032, d - 0.02), oakMat);
        credTop.position.set(credX, deskH - 0.016, 0);
        const credPlinth = new THREE.Mesh(new THREE.BoxGeometry(credW - 0.04, 0.05, d - 0.08), accentMat);
        credPlinth.position.set(credX, 0.025, 0);
        credBody.name = 'service-unit';
        holder.add(credBody, credTop, credPlinth);
        for (const sign of [-1,1]) {
          accessory(holder,'service-door',credX,.38,sign*(d/2-.018),credW-.04,.6,.018,pedMat);
          accessory(holder,'service-pull',credX,.58,sign*(d/2-.007),.16,.018,.012,accentMat);
        }
        }
      }

      for (let r = 0; r < rows; r++) {
        const rz = rows === 2 ? (r === 0 ? -(bayD / 2 + 0.03) : bayD / 2 + 0.03) : 0;
        const topSlab = new THREE.Mesh(new THREE.BoxGeometry(deskSpanW - 0.02, 0.032, bayD - 0.02), oakMat);
        topSlab.position.set(deskOffsetX, deskH - 0.016, rz);
        chassis.add(topSlab);
        for (let c = 0; c < cols; c++) {
          const bx = deskOffsetX - deskSpanW / 2 + (c + 0.5) * bayW;
          const mZ = rows === 2 ? (r === 0 ? -0.24 : 0.24) : -d / 2 + 0.24;
          const rotY = rows === 2 ? (r === 0 ? Math.PI : 0) : 0;
          addServices(holder,bx,rows === 2 ? (r === 0 ? -.03 : .03) : -d/2,rotY,bayW,rows === 1);
          if (recipe.kit?.sidePanel && rows === 2 && !isCallCenter)
            accessory(holder,'side-screen',bx-bayW/2+.025,.91,rz,.032,.34,bayD-.06,feltMat);
          if (returns && lowReturn) {
            const side = c % 2 === 0 && c+1 < cols ? 1 : -1;
            const inset = cols === 1 || (c === cols-1 && c%2 === 0) ? .275 : .182;
            const length = Math.min(1.382,d/2-.09);
            const cabinet = serviceReturn(length,side === 1 ? -1 : 1,pedMat);
            cabinet.position.set(bx + side*(bayW/2-inset),0,(r===0?-1:1)*(d/2-length/2));
            holder.add(cabinet);
            accessory(holder,'cabinet-riser',cabinet.position.x,.639,rz,.14,.138,.12,accentMat);
          } else if (returns) {
            const length = (d-benchDepth)/2;
            const x = bx-bayW/2+.295;
            const z = (r === 0 ? -1 : 1)*(benchDepth/2+length/2);
            accessory(holder,'side-return',x,deskH-.016,z,.56,.032,length-.008,oakMat);
            accessory(holder,'side-unit',x,.357,z,.52,.69,length-.045,pedMat);
            accessory(holder,'side-pull',x+.264,.55,z,.01,.018,.16,accentMat);
          }
          addMonitorAt(bx, mZ, rotY);
          if (!(returns && lowReturn) && !isSitStand && bayW > .92 && bayD >= .53) addPedestalAt(bx + bayW/2-.31, rz, rotY);
        }
      }
    }
    holder.rotation.y = facing !== null ? Math.PI / 2 - facing : -recipe.angle;
    group.add(holder);
    return group;
  }

  if (recipe.kind === 'desk' || subtype === 'desk' || subtype === 'reception-counter') {
    if (recipe.shape === 'l-shape' && subtype !== 'reception-counter' && clean.length >= 6) {
      const height = recipe.heightM > 0.55 ? recipe.heightM : 0.75;
      const top = safeExtrude(clean, recipe.centerM, height - 0.032, height, bodyMat);
      if (top) {
        group.add(top);
        const area = clean.reduce((sum, p, i) => {
          const next = clean[(i + 1) % clean.length];
          return sum + p.x * next.y - p.y * next.x;
        }, 0);
        const supports: { x: number; y: number }[] = [];
        for (let i = 0; i < clean.length; i++) {
          const p = clean[i], a = clean[(i + clean.length - 1) % clean.length], b = clean[(i + 1) % clean.length];
          const ax = a.x - p.x, ay = a.y - p.y, bx = b.x - p.x, by = b.y - p.y;
          const al = Math.hypot(ax, ay), bl = Math.hypot(bx, by);
          if (Math.min(al, bl) < 0.21 || (ax * by - ay * bx) * area >= 0) continue;
          const leg = { x: p.x + 0.095 * (ax / al + bx / bl), y: p.y + 0.095 * (ay / al + by / bl) };
          if (supports.some(q => Math.hypot(leg.x - q.x, leg.y - q.y) < 0.28)) continue;
          supports.push(leg);
          const support = new THREE.Mesh(new THREE.BoxGeometry(0.045, height - 0.032, 0.045), accentMat);
          support.position.set(leg.x - recipe.centerM.x, (height - 0.032) / 2, leg.y - recipe.centerM.y);
          support.rotation.y = -recipe.angle;
          group.add(support);
        }
        return group;
      }
    }
    const isReception = subtype === 'reception-counter' || recipe.widthM > 2.4;
    if (isReception) {
      const plinth = safeExtrude(clean, recipe.centerM, 0, 0.08, accentMat) ?? fallbackBox(recipe, 0, 0.08, accentMat);
      const body = safeExtrude(clean, recipe.centerM, 0.08, 0.75, bodyMat, true) ?? fallbackBox(recipe, 0.08, 0.75, bodyMat);
      group.add(plinth, body);
      if (facing !== null) {
        addAll(group, edgeBands(bandPiece, facing, BACK, 0.28, 0.75, 1.06, bodyMat));
        addAll(group, edgeBands(bandPiece, facing, BACK, 0.34, 1.06, 1.095, secMat));
      } else {
        const cap = safeExtrude(clean, recipe.centerM, 0.75, 1.05, bodyMat, true) ?? fallbackBox(recipe, 0.75, 1.05, bodyMat);
        const ledge = safeExtrude(clean, recipe.centerM, 1.05, 1.085, secMat, true) ?? fallbackBox(recipe, 1.05, 1.085, secMat);
        group.add(cap, ledge);
      }
      // Decorative vertical oak flutes along front face
      const ux = Math.cos(recipe.angle);
      const uz = Math.sin(recipe.angle);
      const vx = -uz;
      const vz = ux;
      const fluteCount = Math.max(6, Math.min(34, Math.round(long / 0.09)));
      const fluteGeo = new THREE.BoxGeometry(0.022, 0.94, 0.02);
      for (let i = 0; i < fluteCount; i++) {
        const along = -long * 0.46 + (i / Math.max(1, fluteCount - 1)) * (long * 0.92);
        const flute = new THREE.Mesh(fluteGeo, bodyMat);
        flute.position.set(ux * along + vx * (short / 2 + 0.008), 0.56, uz * along + vz * (short / 2 + 0.008));
        flute.rotation.y = -recipe.angle;
        group.add(flute);
      }
      return group;
    }
    if (facing === null) {
      const desk = safeExtrude(clean, recipe.centerM, 0, 0.75, bodyMat, true) ?? fallbackBox(recipe, 0, 0.75, bodyMat);
      group.add(desk);
      return group;
    }
    const top = safeExtrude(clean, recipe.centerM, 0.71, 0.75, bodyMat, true) ?? fallbackBox(recipe, 0.71, 0.75, bodyMat);
    group.add(top);
    addAll(group, edgeBands(bandPiece, facing, BACK, 0.025, 0.3, 0.71, secMat));
    addAll(group, edgeBands(bandPiece, facing, SIDE, 0.03, 0, 0.71, accentMat));
    return group;
  }

  // ── 6. Beds ───────────────────────────────────────────────────────────────
  if (recipe.kind === 'bed' || subtype === 'single-bed' || subtype === 'double-bed') {
    const frame = safeExtrude(clean, recipe.centerM, 0.05, 0.26, accentMat) ?? fallbackBox(recipe, 0.05, 0.26, accentMat);
    const mattress = safeExtrude(clean, recipe.centerM, 0.26, 0.52, bodyMat, true) ?? fallbackBox(recipe, 0.26, 0.52, bodyMat);
    group.add(frame, mattress);
    if (facing !== null) {
      addAll(group, edgeBands(bandPiece, facing, BACK, 0.07, 0, 1.05, accentMat));
    }
    const pillows = subParts.filter((sp) => sp.role === 'pillow');
    if (pillows.length) {
      for (const p of pillows) {
        addIf(group, safeExtrude(p.outlineM, recipe.centerM, 0.52, 0.64, secMat, true));
      }
    } else if (facing !== null) {
      // Synthesize 1 or 2 pillows near the headboard
      const count = short >= 1.3 ? 2 : 1;
      const depth = depthAlong(bandPiece, facing);
      const backDist = Math.max(0.25, depth / 2 - 0.28);
      const fx = Math.cos(facing);
      const fz = Math.sin(facing);
      const sx = -fz;
      const sz = fx;
      for (let i = 0; i < count; i++) {
        const lat = count === 1 ? 0 : (i === 0 ? -1 : 1) * Math.min(0.36, short * 0.23);
        const pil = new THREE.Mesh(new THREE.BoxGeometry(Math.min(0.62, short * 0.42), 0.11, 0.36), secMat);
        pil.position.set(-fx * backDist + sx * lat, 0.575, -fz * backDist + sz * lat);
        pil.rotation.y = Math.PI / 2 - facing;
        group.add(pil);
      }
    }
    return group;
  }

  // ── 7. Sanitary (WC, Basin, Bathtub, Shower, Urinal) ──────────────────────
  if (
    recipe.kind === 'sanitary' ||
    subtype === 'wc' ||
    subtype === 'basin' ||
    subtype === 'bathtub' ||
    subtype === 'shower' ||
    subtype === 'urinal'
  ) {
    if (subtype === 'shower') {
      const tray = safeExtrude(clean, recipe.centerM, 0, 0.08, bodyMat, true) ?? fallbackBox(recipe, 0, 0.08, bodyMat);
      group.add(tray);
      const glassMat = new THREE.MeshStandardMaterial({
        color: '#cce4ee',
        roughness: 0.1,
        metalness: 0.1,
        transparent: true,
        opacity: 0.35,
      });
      if (facing !== null) {
        addAll(group, edgeBands(bandPiece, facing, BACK, 0.025, 0.08, 2.05, glassMat));
        addAll(group, edgeBands(bandPiece, facing, SIDE, 0.025, 0.08, 2.05, glassMat));
      } else {
        const panel = new THREE.Mesh(new THREE.BoxGeometry(recipe.widthM, 1.97, 0.025), glassMat);
        panel.position.y = 0.08 + 1.97 / 2;
        panel.rotation.y = -recipe.angle;
        group.add(panel);
      }
      const drain = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.01, 16), accentMat);
      drain.position.y = 0.085;
      group.add(drain);
      return group;
    }

    if (subtype === 'wc') {
      const base = safeExtrude(clean, recipe.centerM, 0, 0.18, secMat) ?? fallbackBox(recipe, 0, 0.18, secMat);
      group.add(base);
      const bowlSub = subParts.find((sp) => sp.role === 'cutout');
      const bowl = bowlSub
        ? safeExtrude(bowlSub.outlineM, recipe.centerM, 0.18, 0.42, bodyMat, true)
        : safeExtrude(clean, recipe.centerM, 0.18, 0.42, bodyMat, true);
      addIf(group, bowl);
      const cisternSub = subParts.find((sp) => sp.role === 'cistern');
      if (cisternSub) {
        addIf(group, safeExtrude(cisternSub.outlineM, recipe.centerM, 0.35, 0.8, bodyMat, true));
      } else if (facing !== null) {
        addAll(group, edgeBands(bandPiece, facing, BACK, 0.16, 0.35, 0.8, bodyMat));
      }
      return group;
    }

    if (subtype === 'bathtub') {
      const tub = safeExtrude(clean, recipe.centerM, 0, 0.55, bodyMat, true) ?? fallbackBox(recipe, 0, 0.55, bodyMat);
      group.add(tub);
      const cavitySub = subParts.find((sp) => sp.role === 'cutout');
      if (cavitySub) {
        addIf(group, safeExtrude(cavitySub.outlineM, recipe.centerM, 0.48, 0.555, secMat));
      }
      return group;
    }

    // Basin / Vanity / Generic sanitary
    const base = safeExtrude(clean, recipe.centerM, 0, 0.78, secMat) ?? fallbackBox(recipe, 0, 0.78, secMat);
    const rim = safeExtrude(clean, recipe.centerM, 0.78, 0.85, bodyMat, true) ?? fallbackBox(recipe, 0.78, 0.85, bodyMat);
    group.add(base, rim);
    const bowlSub = subParts.find((sp) => sp.role === 'cutout');
    if (bowlSub) {
      addIf(group, safeExtrude(bowlSub.outlineM, recipe.centerM, 0.82, 0.855, accentMat));
    }
    const tap = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.018, 0.14, 10), accentMat);
    if (facing !== null) {
      const d = depthAlong(bandPiece, facing);
      tap.position.set(-Math.cos(facing) * (d * 0.35), 0.92, -Math.sin(facing) * (d * 0.35));
    } else {
      tap.position.y = 0.92;
    }
    group.add(tap);
    return group;
  }

  // ── 8. Wardrobes, Kitchen Islands, Storage & Custom Joinery ───────────────
  if (subtype === 'wardrobe') {
    const h = recipe.heightM >= 1.7 ? recipe.heightM : 2.25;
    const carcassMat = bodyMat;
    const plinth = safeExtrude(clean, recipe.centerM, 0, 0.07, accentMat) ?? fallbackBox(recipe, 0, 0.07, accentMat);
    const carcass = safeExtrude(clean, recipe.centerM, 0.07, h - 0.04, carcassMat) ?? fallbackBox(recipe, 0.07, h - 0.04, carcassMat);
    // An outward bevel would extend the top 10 mm into the backing wall and adjacent bays.
    const cornice = safeExtrude(clean, recipe.centerM, h - 0.04, h, secMat) ?? fallbackBox(recipe, h - 0.04, h, secMat);
    group.add(plinth, carcass, cornice);

    const effFacing = facing !== null ? facing : recipe.angle + Math.PI / 2;
    const depth = Math.max(0.35, depthAlong(bandPiece, effFacing));
    const doorCount = Math.max(2, Math.min(8, Math.round(long / 0.55)));
    const doorW = (long - 0.02 * (doorCount + 1)) / doorCount;
    const doorH = Math.max(1.4, h - 0.14);
    const doorMat = recipe.glassDoors
      ? new THREE.MeshStandardMaterial({
          color: '#7e7060',
          roughness: 0.14,
          metalness: 0.2,
          opacity: 0.38,
          transparent: true,
        })
      : secMat;

    const fx = Math.cos(effFacing);
    const fz = Math.sin(effFacing);
    const ux = -fz;
    const uz = fx;
    const frontOff = depth / 2 + 0.009;
    const doorRotY = Math.PI / 2 - effFacing;

    if (recipe.glassDoors) {
      const shelfGeo = new THREE.BoxGeometry(Math.max(0.4, long - 0.06), 0.022, Math.max(0.28, depth - 0.08));
      for (const y of [0.45, 0.9, 1.35, 1.8]) {
        if (y >= h - 0.15) continue;
        const shelf = new THREE.Mesh(shelfGeo, secMat);
        shelf.position.y = y;
        shelf.rotation.y = doorRotY;
        group.add(shelf);
      }
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, Math.max(0.4, long - 0.08), 10), accentMat);
      rail.rotation.order = 'YXZ';
      rail.rotation.y = doorRotY;
      rail.rotation.z = Math.PI / 2;
      rail.position.y = h - 0.28;
      group.add(rail);
    }

    const leafGeo = new THREE.BoxGeometry(Math.max(0.25, doorW), doorH, 0.018);
    const pullGeo = new THREE.BoxGeometry(0.016, 0.85, 0.024);
    for (let i = 0; i < doorCount; i++) {
      const along = -long / 2 + 0.02 + doorW / 2 + i * (doorW + 0.02);
      const leaf = new THREE.Mesh(leafGeo, doorMat);
      leaf.position.set(fx * frontOff + ux * along, 0.08 + doorH / 2, fz * frontOff + uz * along);
      leaf.rotation.y = doorRotY;
      group.add(leaf);

      const handleOffset = (i % 2 === 0 ? 1 : -1) * Math.max(0.06, doorW * 0.36);
      const pull = new THREE.Mesh(pullGeo, accentMat);
      pull.position.set(
        fx * (frontOff + 0.02) + ux * (along + handleOffset),
        Math.min(h - 0.55, 1.08),
        fz * (frontOff + 0.02) + uz * (along + handleOffset),
      );
      pull.rotation.y = doorRotY;
      group.add(pull);
    }

    group.userData.architecturalLock = true;
    return group;
  }

  if (subtype === 'island') {
    const h = recipe.heightM >= 0.8 && recipe.heightM <= 1.15 ? recipe.heightM : 0.9;
    const ux = Math.cos(recipe.angle);
    const uz = Math.sin(recipe.angle);
    const vx = -uz;
    const vz = ux;
    const overhang = Math.min(0.24, short * 0.24);
    const cabDepth = Math.max(0.45, short - overhang);
    const cabLen = Math.max(0.8, long - 0.09);

    // Recessed plinth + fluted cabinetry core shifted back to leave seating knee overhang
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(cabLen - 0.08, 0.08, Math.max(0.38, cabDepth - 0.06)), accentMat);
    plinth.position.set(-vx * (overhang / 2), 0.04, -vz * (overhang / 2));
    plinth.rotation.y = -recipe.angle;
    const cabinet = new THREE.Mesh(new THREE.BoxGeometry(cabLen, h - 0.125, cabDepth), bodyMat);
    cabinet.position.set(-vx * (overhang / 2), 0.08 + (h - 0.125) / 2, -vz * (overhang / 2));
    cabinet.rotation.y = -recipe.angle;
    group.add(plinth, cabinet);

    // Architectural vertical flutes along front apron
    const fluteCount = Math.max(6, Math.min(36, Math.round(cabLen / 0.1)));
    const fluteGeo = new THREE.BoxGeometry(0.022, h - 0.15, 0.018);
    const frontDist = cabDepth / 2 - overhang / 2 + 0.009;
    for (let i = 0; i < fluteCount; i++) {
      const along = -cabLen * 0.47 + (i / Math.max(1, fluteCount - 1)) * (cabLen * 0.94);
      const flute = new THREE.Mesh(fluteGeo, bodyMat);
      flute.position.set(ux * along + vx * frontDist, 0.08 + (h - 0.125) / 2, uz * along + vz * frontDist);
      flute.rotation.y = -recipe.angle;
      group.add(flute);
    }

    // Mitered stone/marble top slab + twin full-height waterfall stone end-slabs
    const stoneMat = stdMat(look.secondary, 0.24, 0.04);
    const topSlab = safeExtrude(clean, recipe.centerM, h - 0.045, h, stoneMat, true) ?? fallbackBox(recipe, h - 0.045, h, stoneMat);
    group.add(topSlab);
    const legGeo = new THREE.BoxGeometry(0.045, h, short);
    for (const sgn of [-1, 1]) {
      const wf = new THREE.Mesh(legGeo, stoneMat);
      wf.position.set(sgn * ux * (long / 2 - 0.0225), h / 2, sgn * uz * (long / 2 - 0.0225));
      wf.rotation.y = -recipe.angle;
      group.add(wf);
    }

    const cutouts = subParts.filter((sp) => sp.role === 'cutout');
    if (cutouts.length > 0) {
      for (const cut of cutouts) {
        addIf(group, safeExtrude(cut.outlineM, recipe.centerM, h - 0.01, h + 0.008, accentMat));
      }
      const tap = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.018, 0.24, 10), accentMat);
      tap.position.set(-vx * (short * 0.18), h + 0.12, -vz * (short * 0.18));
      group.add(tap);
    } else {
      const hob = new THREE.Mesh(new THREE.BoxGeometry(Math.min(0.75, cabLen * 0.3), 0.01, Math.min(0.48, cabDepth * 0.55)), accentMat);
      hob.position.set(ux * (long * 0.16), h + 0.005, uz * (long * 0.16));
      hob.rotation.y = -recipe.angle;
      const tap = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.24, 10), accentMat);
      tap.position.set(-ux * (long * 0.16), h + 0.12, -uz * (long * 0.16));
      group.add(hob, tap);
    }

    group.userData.architecturalLock = true;
    return group;
  }

  if (
    recipe.kind === 'storage' ||
    recipe.kind === 'joinery' ||
    subtype === 'cabinet' ||
    subtype === 'credenza' ||
    subtype === 'shelving' ||
    subtype === 'kitchen-counter'
  ) {
    const h = recipe.heightM > 0.3 ? recipe.heightM : subtype === 'wardrobe' || subtype === 'shelving' ? 2.1 : 0.9;
    const plinth = safeExtrude(clean, recipe.centerM, 0, 0.08, accentMat) ?? fallbackBox(recipe, 0, 0.08, accentMat);
    const carcass = safeExtrude(clean, recipe.centerM, 0.08, Math.max(0.15, h - 0.03), bodyMat) ?? fallbackBox(recipe, 0.08, Math.max(0.15, h - 0.03), bodyMat);
    const cap = safeExtrude(clean, recipe.centerM, Math.max(0.15, h - 0.03), h, secMat, true) ?? fallbackBox(recipe, Math.max(0.15, h - 0.03), h, secMat);
    group.add(plinth, carcass, cap);

    // Wall-hung upper cabinets from dashed overhead CAD lines
    for (const ov of subParts.filter((sp) => sp.role === 'overhead')) {
      addIf(group, safeExtrude(ov.outlineM, recipe.centerM, 1.45, 2.15, secMat, true));
    }

    // Recessed sink / hob cutouts in kitchen counters or islands
    for (const cut of subParts.filter((sp) => sp.role === 'cutout')) {
      addIf(group, safeExtrude(cut.outlineM, recipe.centerM, h - 0.005, h + 0.008, accentMat));
    }
    return group;
  }

  // ── 9. Equipment / Default fallback ───────────────────────────────────────
  const defaultH = recipe.kind === 'equipment' ? 1.2 : Math.max(0.3, recipe.heightM || 0.6);
  const body = safeExtrude(clean, recipe.centerM, 0, defaultH, bodyMat, true) ?? fallbackBox(recipe, 0, defaultH, bodyMat);
  group.add(body);
  return group;
}

export type CeilingCanopyStyle = 'slatted-ring' | 'baffle-cloud' | 'recessed-cove';

export interface CeilingCanopyInput {
  id: string;
  shape: 'round' | 'oval' | 'polygon' | string;
  centerM: { x: number; y: number };
  widthM: number;
  depthM: number;
  radiusM?: number;
  innerRadiiM?: number[];
  outlineM: { x: number; y: number }[];
  wallTopM?: number;
  dropM?: number;
  style?: CeilingCanopyStyle;
  primaryHex?: string;
  accentHex?: string;
}

/**
 * Build an architectural suspended decorative ceiling assembly (circular slatted canopy,
 * acoustic wood/felt baffle cloud, or stepped recessed LED gypsum bulkhead) anchored at
 * `y = wallTopM` hanging down by `dropM`. Tagged with `userData.architecturalLock = true`
 * so `captureModelPasses` keeps its silhouette edges in Image 2.
 */
export function buildCeilingCanopyMesh(input: CeilingCanopyInput): THREE.Group {
  const group = new THREE.Group();
  const wallTop = input.wallTopM ?? 3.0;
  const dropM = Math.min(0.55, Math.max(0.14, input.dropM ?? 0.28));
  const style: CeilingCanopyStyle =
    input.style ?? (input.shape === 'round' || input.shape === 'oval' ? 'slatted-ring' : 'baffle-cloud');
  const primaryMat = stdMat(input.primaryHex || '#7c563a', 0.68, 0.05);
  const accentMat = stdMat(input.accentHex || '#8c6f47', 0.36, 0.65);
  const coveMat = new THREE.MeshStandardMaterial({
    color: '#ffe4b5',
    emissive: '#ffbe6b',
    emissiveIntensity: 0.55,
    roughness: 0.35,
  });

  group.position.set(input.centerM.x, wallTop, input.centerM.y);
  group.userData = {
    architecturalLock: true,
    architecturalKind: 'ceiling-canopy',
    ceilingFeatureId: input.id,
    ceilingStyle: style,
  };

  const rx = Math.max(0.9, (input.radiusM ?? input.widthM / 2));
  const rz = Math.max(0.9, (input.radiusM ?? input.depthM / 2));

  if (style === 'slatted-ring') {
    const outerR = Math.max(rx, rz);
    const innerRingR = Math.max(0.7, Math.min(outerR * 0.65, input.innerRadiiM?.[0] ?? outerR * 0.32));
    const scaleZ = outerR > 0 ? rz / outerR : 1;

    // Outer metallic fascia drum ring
    const outerRingShape = new THREE.Shape();
    outerRingShape.absarc(0, 0, outerR, 0, Math.PI * 2, false);
    const outerHole = new THREE.Path();
    outerHole.absarc(0, 0, Math.max(innerRingR + 0.1, outerR - 0.1), 0, Math.PI * 2, true);
    outerRingShape.holes.push(outerHole);
    const fasciaGeo = new THREE.ExtrudeGeometry(outerRingShape, { depth: dropM, bevelEnabled: false, curveSegments: 36 });
    fasciaGeo.rotateX(Math.PI / 2);
    const fascia = new THREE.Mesh(fasciaGeo, accentMat);
    fascia.scale.set(1, 1, scaleZ);
    group.add(fascia);

    // Warm 2700K LED cove ring tucked inside outer fascia
    const coveGeo = new THREE.TorusGeometry(Math.max(0.3, outerR - 0.14), 0.025, 8, 48);
    coveGeo.rotateX(Math.PI / 2);
    const coveRing = new THREE.Mesh(coveGeo, coveMat);
    coveRing.position.y = -dropM * 0.72;
    coveRing.scale.set(1, 1, scaleZ);
    group.add(coveRing);

    // Inner core collar ring
    const innerRingShape = new THREE.Shape();
    innerRingShape.absarc(0, 0, innerRingR + 0.08, 0, Math.PI * 2, false);
    const innerHole = new THREE.Path();
    innerHole.absarc(0, 0, Math.max(0.25, innerRingR), 0, Math.PI * 2, true);
    innerRingShape.holes.push(innerHole);
    const collarGeo = new THREE.ExtrudeGeometry(innerRingShape, { depth: dropM * 0.85, bevelEnabled: false, curveSegments: 28 });
    collarGeo.rotateX(Math.PI / 2);
    const collar = new THREE.Mesh(collarGeo, accentMat);
    collar.scale.set(1, 1, scaleZ);
    group.add(collar);

    // Radial timber acoustic slat fins spanning inner collar to outer fascia
    const spanLen = Math.max(0.4, outerR - innerRingR - 0.14);
    const midR = (outerR - 0.07 + innerRingR + 0.07) / 2;
    const finCount = 44;
    const finGeo = new THREE.BoxGeometry(spanLen, dropM * 0.72, 0.036);
    for (let i = 0; i < finCount; i++) {
      const a = (i / finCount) * Math.PI * 2;
      const fin = new THREE.Mesh(finGeo, primaryMat);
      fin.position.set(Math.cos(a) * midR, -dropM * 0.42, Math.sin(a) * midR * scaleZ);
      fin.rotation.y = -a;
      group.add(fin);
    }
    return group;
  }

  if (style === 'baffle-cloud') {
    const w = Math.max(1.4, input.widthM);
    const d = Math.max(1.4, input.depthM);
    const count = Math.max(5, Math.min(28, Math.round(w / 0.22)));
    const pitch = w / count;
    const baffleGeo = new THREE.BoxGeometry(0.04, dropM * 0.78, d);
    for (let i = 0; i < count; i++) {
      const b = new THREE.Mesh(baffleGeo, primaryMat);
      b.position.set(-w / 2 + (i + 0.5) * pitch, -dropM * 0.45, 0);
      group.add(b);
    }
    for (const zOff of [-d * 0.35, d * 0.35]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(w, 0.035, 0.04), accentMat);
      rail.position.set(0, -0.025, zOff);
      group.add(rail);
    }
    return group;
  }

  // 'recessed-cove': stepped gypsum perimeter bulkhead + warm LED reveal
  const w = Math.max(1.6, input.widthM);
  const d = Math.max(1.6, input.depthM);
  const rim = 0.42;
  const frameShape = new THREE.Shape();
  frameShape.moveTo(-w / 2, -d / 2);
  frameShape.lineTo(w / 2, -d / 2);
  frameShape.lineTo(w / 2, d / 2);
  frameShape.lineTo(-w / 2, d / 2);
  frameShape.closePath();
  if (w > rim * 2.5 && d > rim * 2.5) {
    const inner = new THREE.Path();
    inner.moveTo(-w / 2 + rim, -d / 2 + rim);
    inner.lineTo(-w / 2 + rim, d / 2 - rim);
    inner.lineTo(w / 2 - rim, d / 2 - rim);
    inner.lineTo(w / 2 - rim, -d / 2 + rim);
    inner.closePath();
    frameShape.holes.push(inner);
  }
  const bulkGeo = new THREE.ExtrudeGeometry(frameShape, { depth: dropM, bevelEnabled: false });
  bulkGeo.rotateX(Math.PI / 2);
  group.add(new THREE.Mesh(bulkGeo, accentMat));
  const coveBar = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.4, w - rim * 1.9), 0.025, Math.max(0.4, d - rim * 1.9)), coveMat);
  coveBar.position.y = -dropM * 0.78;
  group.add(coveBar);
  return group;
}

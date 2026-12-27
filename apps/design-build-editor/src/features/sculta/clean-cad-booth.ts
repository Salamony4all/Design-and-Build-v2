// Pure-TypeScript, Vercel-safe compiler & clash-repair gate converting a
// `Hunyuan3D` reverse-engineered `CleanCadAssembly` into an editable, clash-free
// Sculta B-Rep script + Pascal commercial library furniture placements.

import { z } from 'zod';
import { cleanPolygonCCW } from './spec-to-sculta';
import { fmtPolyRound, fmtPts3Round } from './booth-sculta-helpers';
import { classifyBoothMaterial, type BoothMaterialRole, type Rgb01 } from './divine-eye';
import type { BoothReconstructionSpec } from './deterministic-booth-scene';

const Rgb01Schema = z.tuple([
  z.number().finite().min(0).max(1),
  z.number().finite().min(0).max(1),
  z.number().finite().min(0).max(1),
]);
const Pt2Schema = z.tuple([z.number().finite(), z.number().finite()]);
const Pt3Schema = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const Box2Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const CleanCadDecalSchema = z.object({
  targetPartId: z.string().min(1).max(48),
  faceNormalSculta: Pt3Schema,
  jpegBase64: z.string().min(32),
  widthPx: z.number().int().positive(),
  heightPx: z.number().int().positive(),
});

export const CleanCadPartSchema = z.object({
  id: z.string().min(1).max(48),
  role: z.enum([
    'canopy',
    'wave_canopy',
    'swept_rib',
    'wall',
    'slat_screen',
    'column',
    'counter',
    'tv_enclosure',
    'kiosk',
    'planter',
    'ring',
  ]),
  geometry: z.enum(['box', 'polygon', 'slat_array', 'ring', 'wave_sheet', 'rib_profile']),
  boxMm: Box2Schema.optional(),
  polygonMm: z.array(Pt2Schema).min(3).max(48).optional(),
  grid3d: z.array(z.array(Pt3Schema).min(3).max(15)).min(3).max(15).optional(),
  xMm: z.number().finite().optional(),
  profileYZ: z.array(Pt2Schema).min(4).max(48).optional(),
  cutoutCenterMm: Pt2Schema.optional(),
  cutoutRadiusMm: z.number().finite().min(160).max(2000).optional(),
  cxMm: z.number().finite().optional(),
  cyMm: z.number().finite().optional(),
  outerRadiusMm: z.number().finite().min(300).max(4800).optional(),
  thicknessMm: z.number().finite().min(48).max(400).optional(),
  zBottomMm: z.number().finite(),
  zTopMm: z.number().finite(),
  colorRgb: Rgb01Schema,
  accentColorRgb: Rgb01Schema.optional(),
  slatCount: z.number().int().min(3).max(24).optional(),
  slatAxis: z.enum(['x', 'y']).optional(),
});

export const BoothLibraryFurnitureSchema = z.object({
  id: z.string().min(1).max(48),
  slug: z.string().min(1).max(64),
  xMm: z.number().finite(),
  yMm: z.number().finite(),
  zMm: z.number().finite().default(90),
  yawDeg: z.number().finite().default(0),
  scale: z.number().finite().min(0.4).max(2.0).default(1),
});

export const CleanCadAssemblySchema = z.object({
  archetype: z.enum(['manhattan', 'organic']),
  dominantAngleDeg: z.number().finite().default(0),
  orthoFraction: z.number().finite().min(0).max(1).default(0.5),
  overallMm: z.object({
    W: z.number().finite().min(800).max(20000),
    D: z.number().finite().min(800).max(20000),
    H: z.number().finite().min(1200).max(8000),
  }),
  floor: z.object({
    polygonMm: z.array(Pt2Schema).min(3).max(48),
    heightMm: z.number().finite().min(40).max(220).default(90),
    topColorRgb: Rgb01Schema,
    skirtColorRgb: Rgb01Schema,
  }),
  parts: z.array(CleanCadPartSchema).max(24),
  furniture: z.array(BoothLibraryFurnitureSchema).max(12).default([]),
  decals: z.array(CleanCadDecalSchema).max(8).default([]),
});

export type CleanCadDecal = z.infer<typeof CleanCadDecalSchema>;
export type CleanCadPart = z.infer<typeof CleanCadPartSchema>;
export type BoothLibraryFurnitureItem = z.infer<typeof BoothLibraryFurnitureSchema>;
export type CleanCadAssembly = z.infer<typeof CleanCadAssemblySchema>;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const roundMm = (v: number) => Math.round(v);
const fmtRgb = (c: Rgb01) => `[${c.map((v) => clamp(v, 0.03, 0.98).toFixed(3)).join(', ')}]`;
const rectPoly = (x0: number, y0: number, x1: number, y1: number): [number, number][] => [
  [roundMm(x0), roundMm(y0)],
  [roundMm(x1), roundMm(y0)],
  [roundMm(x1), roundMm(y1)],
  [roundMm(x0), roundMm(y1)],
];
const fmtPoly = fmtPolyRound;
const fmtPts3 = fmtPts3Round;

function matExpr(rgb: Rgb01, role: BoothMaterialRole) {
  const res = classifyBoothMaterial(rgb, role);
  const parts = [`"${res.material}"`, `color=${fmtRgb(rgb)}`];
  if (res.emissive) {
    parts.push(`emissive=${fmtRgb(res.emissive)}`, `emissive_strength=${res.emissiveStrength ?? 2.2}`);
  }
  return {
    mat: `mat(${parts.join(', ')})`,
    material: res.material,
    grain: res.grain,
    edge: res.edge,
    partRole: res.role,
  };
}

function polyBounds(pts: [number, number][]) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, d: maxY - minY };
}

function circlePolyCW(cx: number, cy: number, r: number, segs = 20): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < segs; i++) {
    const a = (-2 * Math.PI * i) / segs; // CW hole winding
    pts.push([roundMm(cx + Math.cos(a) * r), roundMm(cy + Math.sin(a) * r)]);
  }
  return pts;
}

function boxesOverlapXY(a: [number, number, number, number], b: [number, number, number, number], pad = 0): boolean {
  return a[2] + pad > b[0] && a[0] - pad < b[2] && a[3] + pad > b[1] && a[1] - pad < b[3];
}

function trimBoxAgainst(
  target: [number, number, number, number],
  fixed: [number, number, number, number],
  gap = 2,
): [number, number, number, number] | null {
  if (!boxesOverlapXY(target, fixed, 0)) return target;
  const [x0, y0, x1, y1] = target;
  const candidates: Array<{ box: [number, number, number, number]; area: number }> = [];
  const tryPush = (bx0: number, by0: number, bx1: number, by1: number) => {
    if (bx1 - bx0 >= 48 && by1 - by0 >= 48) {
      candidates.push({ box: [bx0, by0, bx1, by1], area: (bx1 - bx0) * (by1 - by0) });
    }
  };
  // Evaluate all 4 axis-aligned cuts and keep the largest surviving rectangle
  tryPush(x0, y0, Math.min(x1, fixed[0] - gap), y1); // left of fixed
  tryPush(Math.max(x0, fixed[2] + gap), y0, x1, y1); // right of fixed
  tryPush(x0, y0, x1, Math.min(y1, fixed[1] - gap)); // below fixed
  tryPush(x0, Math.max(y0, fixed[3] + gap), x1, y1); // above fixed
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.area - a.area);
  return candidates[0]!.box;
}

export interface CompiledCleanCad {
  script: string;
  scriptWithoutOpenings: string;
  params: { W: number; D: number; H: number };
  sceneSpec: BoothReconstructionSpec;
  furniture: BoothLibraryFurnitureItem[];
  decals: CleanCadDecal[];
  notes: string[];
  partOwners: Map<string, string>;
}

/**
 * Compiles a reverse-engineered `CleanCadAssembly` into a crisp, multi-part,
 * clash-free Sculta B-Rep script where every architectural component is a
 * named top-level assignment editable in `BoothEditStudio.tsx`.
 */
export function compileCleanCadAssemblyToSculta(
  rawAssembly: CleanCadAssembly,
  opts?: { title?: string; skipPartIds?: Set<string> },
): CompiledCleanCad {
  const skipIds = opts?.skipPartIds ?? new Set<string>();
  const floorH = roundMm(clamp(rawAssembly.floor.heightMm, 60, 140));
  const title = (opts?.title || 'Clean CAD Booth').replace(/[^\w\s-]/g, '').trim() || 'Clean CAD Booth';

  const cleanFloor = cleanPolygonCCW(rawAssembly.floor.polygonMm);
  const flPts: [number, number][] =
    cleanFloor.length >= 3
      ? cleanFloor.map(([x, y]) => [roundMm(x), roundMm(y)])
      : rectPoly(-rawAssembly.overallMm.W / 2, -rawAssembly.overallMm.D / 2, rawAssembly.overallMm.W / 2, rawAssembly.overallMm.D / 2);
  const flB = polyBounds(flPts);

  // Establish exact integer canopy datum shared by all full-height vertical parts
  const canopyParts = rawAssembly.parts.filter(
    (p) => (p.role === 'canopy' || p.role === 'ring' || p.role === 'wave_canopy') && !skipIds.has(p.id),
  );
  const canopyZs = canopyParts.map((p) => roundMm(p.zBottomMm));
  const hasSteppedCanopy =
    rawAssembly.archetype === 'manhattan' &&
    canopyParts.length >= 2 &&
    Math.max(...canopyZs) - Math.min(...canopyZs) > 300;
  const rawCanopyZ = canopyZs.length
    ? Math.min(...canopyZs)
    : Math.max(2400, roundMm(rawAssembly.overallMm.H - 420));
  const canopyZBot = roundMm(clamp(rawCanopyZ, floorH + 1900, Math.max(floorH + 2000, roundMm(rawAssembly.overallMm.H - 220))));
  const canopyZTop = roundMm(Math.max(canopyZBot + 240, rawAssembly.overallMm.H));

  const W = roundMm(Math.max(rawAssembly.overallMm.W, flB.w));
  const D = roundMm(Math.max(rawAssembly.overallMm.D, flB.d));
  const H = roundMm(Math.max(rawAssembly.overallMm.H, canopyZTop));

  const partOwners = new Map<string, string>();
  const usedNames = new Set<string>();
  const uniq = (raw: string) => {
    const base = raw.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'part';
    if (!usedNames.has(base)) {
      usedNames.add(base);
      return base;
    }
    let k = 2;
    while (usedNames.has(`${base}_${k}`)) k++;
    const name = `${base}_${k}`;
    usedNames.add(name);
    return name;
  };

  const lines: string[] = [
    `# @assembly type=booth | division=10-Specialties-Booth | engine=hunyuan3d-to-sculta-cad | title=${title}`,
    'units("mm")',
    `W = ${W}`,
    `D = ${D}`,
    `H = ${H}`,
    `# Clean editable Sculta B-Rep assembly reverse-engineered from Hunyuan3D 3D scaffold.`,
  ];

  const pushPart = (
    nameRaw: string,
    ownerId: string,
    meta: ReturnType<typeof matExpr>,
    geom: string,
    groupName: string,
    extraAnn?: string,
  ) => {
    const name = uniq(nameRaw);
    partOwners.set(name, ownerId);
    const ann = extraAnn ? ` | ${extraAnn}` : '';
    lines.push(
      `# @part ${name} | role=${meta.partRole} | grain=${meta.grain} | edge=${meta.edge} | material=${meta.material}${ann}`,
    );
    lines.push(`${name} = ${geom} | ${meta.mat} | group("${groupName}")`);
  };

  // 1. Floor plinth + top finish (two crisp layers)
  const plinthH = Math.max(36, roundMm(floorH * 0.56));
  const skirtMat = matExpr(rawAssembly.floor.skirtColorRgb, 'pedestal');
  const floorTopMat = matExpr(rawAssembly.floor.topColorRgb, 'floor');
  pushPart('floor_plinth', 'floor', skirtMat, `extrude2d(${fmtPoly(flPts)}, 0, ${plinthH})`, 'booth/floor');
  pushPart('floor_top_finish', 'floor', floorTopMat, `extrude2d(${fmtPoly(flPts)}, ${plinthH}, ${floorH})`, 'booth/floor');

  // 2. Canopy / Wave Sheet / Swept Ribs / Fascia / Rings
  const placedCanopyBoxes: Array<[number, number, number, number]> = [];
  for (const p of canopyParts) {
    if (p.role === 'wave_canopy' && p.geometry === 'wave_sheet' && p.grid3d) {
      const gridExpr = `[${p.grid3d.map((row) => fmtPts3(row)).join(',')}]`;
      const thick = Math.max(54, roundMm(p.thicknessMm ?? 92));
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'overhead'),
        `sheet(${gridExpr}, t=${thick})`,
        'booth/canopy',
        'support=suspended',
      );
      continue;
    }
    if (p.role === 'ring' && p.geometry === 'ring' && p.cxMm !== undefined && p.cyMm !== undefined && p.outerRadiusMm) {
      const rOut = roundMm(p.outerRadiusMm);
      const rIn = Math.max(120, rOut - Math.max(58, roundMm(p.thicknessMm ?? 120)));
      const zb = Math.max(floorH + 1800, roundMm(p.zBottomMm));
      const zt = Math.max(zb + 220, roundMm(p.zTopMm));
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'overhead'),
        `pipe(${rOut}, ${rIn}, ${zt - zb}) | move(${roundMm(p.cxMm)}, ${roundMm(p.cyMm)}, 0) | align(z, min, ${zb})`,
        'booth/overhead',
        'support=suspended',
      );
      continue;
    }
    if (p.geometry === 'box' && p.boxMm) {
      let box: [number, number, number, number] | null = [
        roundMm(p.boxMm[0]),
        roundMm(p.boxMm[1]),
        roundMm(p.boxMm[2]),
        roundMm(p.boxMm[3]),
      ];
      for (const prev of placedCanopyBoxes) {
        if (!box) break;
        box = trimBoxAgainst(box, prev, 2);
      }
      if (!box || box[2] - box[0] < 120 || box[3] - box[1] < 120) continue;
      placedCanopyBoxes.push(box);
      const zb = hasSteppedCanopy ? Math.max(floorH + 1800, roundMm(p.zBottomMm)) : canopyZBot;
      const zt = hasSteppedCanopy ? Math.max(zb + 220, roundMm(p.zTopMm)) : canopyZTop;
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'overhead'),
        `extrude2d(${fmtPoly(rectPoly(...box))}, ${zb}, ${zt})`,
        'booth/overhead',
      );
    } else if (p.geometry === 'polygon' && p.polygonMm) {
      const poly = cleanPolygonCCW(p.polygonMm).map(([x, y]) => [roundMm(x), roundMm(y)] as [number, number]);
      if (poly.length < 3) continue;
      let holeClause = '';
      if (p.cutoutCenterMm && p.cutoutRadiusMm) {
        const hole = circlePolyCW(p.cutoutCenterMm[0], p.cutoutCenterMm[1], p.cutoutRadiusMm, 20);
        holeClause = `, holes=[${fmtPoly(hole)}]`;
      }
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'overhead'),
        `extrude2d(${fmtPoly(poly)}, ${canopyZBot}, ${canopyZTop}${holeClause})`,
        'booth/overhead',
      );
    }
  }

  // Sweeping vertical ribs under wave canopy
  for (const p of rawAssembly.parts) {
    if (p.role !== 'swept_rib' || p.geometry !== 'rib_profile' || !p.profileYZ || p.xMm === undefined || skipIds.has(p.id)) {
      continue;
    }
    const cleanProf = cleanPolygonCCW(p.profileYZ).map(([y, z]) => [roundMm(y), Math.max(0, roundMm(z))] as [number, number]);
    if (cleanProf.length < 4) continue;
    const rt = Math.max(58, roundMm(p.thicknessMm ?? 64));
    pushPart(
      p.id,
      p.id,
      matExpr(p.colorRgb, 'column'),
      `extrude2d(${fmtPoly(cleanProf)}, ${roundMm(-rt / 2)}, ${roundMm(rt / 2)}) | rot(90, 0, 90) | move(${roundMm(p.xMm)}, 0, 0) | align(z, min, ${floorH})`,
      'booth/canopy',
    );
  }

  // 3. Structural full-height walls, slat screens & columns (flush between floorH and canopyZBot!)
  const placedStructBoxes: Array<[number, number, number, number]> = [];
  const structural = rawAssembly.parts.filter(
    (p) => (p.role === 'wall' || p.role === 'slat_screen' || p.role === 'column') && !skipIds.has(p.id),
  );
  // Process walls first so columns & secondary partitions butt cleanly against primary walls
  structural.sort((a, b) => {
    const rank = { wall: 0, slat_screen: 1, column: 2 } as Record<string, number>;
    return (rank[a.role] ?? 9) - (rank[b.role] ?? 9);
  });

  for (const p of structural) {
    if (p.geometry === 'polygon' && p.polygonMm) {
      const poly = cleanPolygonCCW(p.polygonMm).map(([x, y]) => [roundMm(x), roundMm(y)] as [number, number]);
      if (poly.length < 3) continue;
      const pb = polyBounds(poly);
      placedStructBoxes.push([pb.minX, pb.minY, pb.maxX, pb.maxY]);
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'wall'),
        `extrude2d(${fmtPoly(poly)}, ${floorH}, ${canopyZBot})`,
        'booth/partition',
      );
      continue;
    }
    if (!p.boxMm) continue;
    let box: [number, number, number, number] | null = [
      roundMm(p.boxMm[0]),
      roundMm(p.boxMm[1]),
      roundMm(p.boxMm[2]),
      roundMm(p.boxMm[3]),
    ];
    for (const prev of placedStructBoxes) {
      if (!box) break;
      box = trimBoxAgainst(box, prev, 2);
    }
    if (!box) continue;
    const bw = box[2] - box[0];
    const bd = box[3] - box[1];
    if (bw < 48 || bd < 48) continue;

    if (p.role === 'slat_screen' && p.geometry === 'slat_array') {
      const axis = p.slatAxis ?? (bw >= bd ? 'x' : 'y');
      const longLen = axis === 'x' ? bw : bd;
      const count = clamp(p.slatCount ?? Math.round(longLen / 115), 4, 16);
      const slatThick = Math.max(48, Math.min(92, Math.floor((longLen - 24 * (count - 1)) / count)));
      if (slatThick < 48 || count < 3) {
        placedStructBoxes.push(box);
        pushPart(
          p.id,
          p.id,
          matExpr(p.colorRgb, 'wall'),
          `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${canopyZBot})`,
          'booth/slats',
        );
        continue;
      }
      const step = (longLen - slatThick) / Math.max(1, count - 1);
      const mat = matExpr(p.colorRgb, 'wall');
      let emitted = 0;
      for (let i = 0; i < count; i++) {
        if (axis === 'x') {
          const sx0 = roundMm(box[0] + i * step);
          const sx1 = sx0 + slatThick;
          if (sx1 > box[2]) break;
          pushPart(
            `${p.id}_${i + 1}`,
            p.id,
            mat,
            `extrude2d(${fmtPoly(rectPoly(sx0, box[1], sx1, box[3]))}, ${floorH}, ${canopyZBot})`,
            'booth/slats',
          );
          emitted++;
        } else {
          const sy0 = roundMm(box[1] + i * step);
          const sy1 = sy0 + slatThick;
          if (sy1 > box[3]) break;
          pushPart(
            `${p.id}_${i + 1}`,
            p.id,
            mat,
            `extrude2d(${fmtPoly(rectPoly(box[0], sy0, box[2], sy1))}, ${floorH}, ${canopyZBot})`,
            'booth/slats',
          );
          emitted++;
        }
      }
      if (emitted > 0) placedStructBoxes.push(box);
    } else if (p.role === 'column') {
      placedStructBoxes.push(box);
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'column'),
        `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${canopyZBot})`,
        'booth/structure',
      );
    } else {
      placedStructBoxes.push(box);
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'wall'),
        `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${canopyZBot})`,
        'booth/partition',
      );
    }
  }

  // 4. Mid-height millwork: floating TV enclosures, counters, kiosks & planters
  const secondary = rawAssembly.parts.filter(
    (p) =>
      (p.role === 'tv_enclosure' || p.role === 'counter' || p.role === 'kiosk' || p.role === 'planter') &&
      !skipIds.has(p.id),
  );
  const placedMidBoxes: Array<[number, number, number, number]> = [];

  for (const p of secondary) {
    if (!p.boxMm) continue;
    let box: [number, number, number, number] | null = [
      roundMm(p.boxMm[0]),
      roundMm(p.boxMm[1]),
      roundMm(p.boxMm[2]),
      roundMm(p.boxMm[3]),
    ];
    for (const prev of [...placedStructBoxes, ...placedMidBoxes]) {
      if (!box) break;
      box = trimBoxAgainst(box, prev, p.role === 'tv_enclosure' ? 4 : 18);
    }
    if (!box) continue;
    const bw = box[2] - box[0];
    const bd = box[3] - box[1];
    if (bw < 60 || bd < 60) continue;

    if (p.role === 'tv_enclosure') {
      const zb = roundMm(clamp(p.zBottomMm, floorH + 650, canopyZBot - 600));
      const zt = roundMm(clamp(p.zTopMm, zb + 520, canopyZBot - 80));
      placedMidBoxes.push(box);
      const frameMat = matExpr(p.colorRgb, 'counter');
      const scrMat = matExpr(p.accentColorRgb ?? [0.09, 0.16, 0.28], 'wall');
      if (bw >= bd && bd >= 96) {
        const splitY = roundMm(box[1] + bd * 0.22);
        pushPart(`${p.id}_frame`, p.id, frameMat, `extrude2d(${fmtPoly(rectPoly(box[0], splitY, box[2], box[3]))}, ${zb}, ${zt})`, 'booth/display');
        const insX = Math.min(90, roundMm(bw * 0.08));
        const insZ = Math.min(70, roundMm((zt - zb) * 0.1));
        pushPart(`${p.id}_scr`, p.id, scrMat, `extrude2d(${fmtPoly(rectPoly(box[0] + insX, box[1], box[2] - insX, splitY - 2))}, ${zb + insZ}, ${zt - insZ})`, 'booth/display');
      } else {
        pushPart(p.id, p.id, frameMat, `extrude2d(${fmtPoly(rectPoly(...box))}, ${zb}, ${zt})`, 'booth/display');
      }
      continue;
    }

    if (p.role === 'kiosk') {
      const zt = roundMm(clamp(p.zTopMm, floorH + 920, floorH + 1450));
      const pedTop = zt - 180;
      const cx = roundMm((box[0] + box[2]) / 2);
      const cy = roundMm((box[1] + box[3]) / 2);
      const pw = Math.max(180, Math.min(360, roundMm(bw * 0.6)));
      const pd = Math.max(160, Math.min(300, roundMm(bd * 0.6)));
      placedMidBoxes.push(box);
      pushPart(
        `${p.id}_ped`,
        p.id,
        matExpr(p.colorRgb, 'pedestal'),
        `extrude2d(${fmtPoly(rectPoly(cx - pw / 2, cy - pd / 2, cx + pw / 2, cy + pd / 2))}, ${floorH}, ${pedTop})`,
        'booth/kiosk',
      );
      pushPart(
        `${p.id}_head`,
        p.id,
        matExpr(p.accentColorRgb ?? [0.1, 0.16, 0.28], 'wall'),
        `extrude2d(${fmtPoly(rectPoly(cx - Math.max(220, bw / 2), cy - Math.max(160, bd / 2), cx + Math.max(220, bw / 2), cy + Math.max(160, bd / 2)))}, ${pedTop}, ${zt})`,
        'booth/kiosk',
      );
      continue;
    }

    if (p.role === 'planter') {
      const zt = roundMm(clamp(p.zTopMm, floorH + 280, floorH + 660));
      placedMidBoxes.push(box);
      pushPart(
        p.id,
        p.id,
        matExpr(p.colorRgb, 'pedestal'),
        `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${zt})`,
        'booth/decor',
      );
      continue;
    }

    // Reception counter / millwork
    const zt = roundMm(clamp(p.zTopMm, floorH + 740, floorH + 1160));
    const topH = 44;
    const bodyTop = zt - topH;
    placedMidBoxes.push(box);
    pushPart(
      `${p.id}_body`,
      p.id,
      matExpr(p.colorRgb, 'counter'),
      `extrude2d(${fmtPoly(rectPoly(...box))}, ${floorH}, ${bodyTop})`,
      'booth/furniture',
    );
    pushPart(
      `${p.id}_top`,
      p.id,
      matExpr(p.accentColorRgb ?? [0.88, 0.85, 0.79], 'counter'),
      `extrude2d(${fmtPoly(rectPoly(...box))}, ${bodyTop}, ${zt})`,
      'booth/furniture',
    );
  }

  // Clamp library furniture cleanly inside floor bounds & clear of walls
  const furniture = rawAssembly.furniture.map((f) => ({
    ...f,
    xMm: roundMm(clamp(f.xMm, flB.minX + 240, flB.maxX - 240)),
    yMm: roundMm(clamp(f.yMm, flB.minY + 240, flB.maxY - 240)),
    zMm: floorH,
  }));

  const script = lines.join('\n') + '\n';
  const topo =
    rawAssembly.archetype === 'organic'
      ? canopyParts.some((p) => p.role === 'ring')
        ? 'open-island'
        : 'sculpted-shell'
      : canopyParts.length >= 2
        ? 'canopy-pavilion'
        : 'inline-alcove';

  const decals = rawAssembly.decals ?? [];
  const notes = [
    `Clean editable Sculta B-Rep assembly (${rawAssembly.archetype}, ortho=${Math.round(rawAssembly.orthoFraction * 100)}%, ${partOwners.size} CAD part(s), ${furniture.length} library furniture item(s), ${decals.length} flat decal(s)).`,
    `Reverse-engineered from Hunyuan3D 3D scaffold · ${W}×${D}×${H} mm.`,
  ];

  const sceneSpec: BoothReconstructionSpec = {
    topology: topo,
    topologyConfidence: 0.9,
    cameraYawDeg: roundMm(rawAssembly.dominantAngleDeg),
    sizeMm: { W, D, H },
    floorSlabHeightMm: floorH,
    openAirMidFrac: 0.35,
    overheadDetachedFrac: canopyParts.some((p) => p.role === 'ring') ? 0.6 : 0,
    paletteBands: {
      overhead: canopyParts[0]?.colorRgb ?? [0.2, 0.21, 0.23],
      mid: structural.find((p) => p.role === 'wall')?.colorRgb ?? [0.88, 0.87, 0.85],
      lower: secondary.find((p) => p.role === 'counter')?.colorRgb ?? [0.26, 0.27, 0.29],
      floor: rawAssembly.floor.topColorRgb,
    },
    components: [],
    usedRawDepth: true,
    clutteredBackground: false,
    notes,
    promptEvidenceSummary: notes.join('\n'),
  };

  return {
    script,
    scriptWithoutOpenings: script,
    params: { W, D, H },
    sceneSpec,
    furniture,
    decals,
    notes,
    partOwners,
  };
}

export interface CleanCadCheckResult {
  ok: boolean;
  clashCount: number;
  verified?: boolean;
  contacts: Array<{ a: string; b: string; kind: string; allowedJoint?: boolean }>;
  unsupportedParts?: string[];
  error?: string;
}

/**
 * Compiles & verifies a `CleanCadAssembly` through Sculta, dropping only
 * offending secondary parts if any volumetric overlap persists (max 2 passes).
 */
export async function verifyAndRepairCleanCadAssembly(
  assembly: CleanCadAssembly,
  verifyFn: (script: string) => Promise<CleanCadCheckResult | null>,
  opts?: { title?: string; maxPasses?: number; onStatus?: (msg: string) => void },
): Promise<{
  assembly: CleanCadAssembly;
  compiled: CompiledCleanCad;
  repairsApplied: number;
  verified: boolean;
  clashCount: number;
}> {
  const maxPasses = Math.max(0, opts?.maxPasses ?? 2);
  const skipIds = new Set<string>();
  let compiled = compileCleanCadAssemblyToSculta(assembly, { title: opts?.title, skipPartIds: skipIds });
  let repairsApplied = 0;

  for (let pass = 0; pass <= maxPasses; pass++) {
    opts?.onStatus?.(pass === 0 ? 'Verifying clean CAD contacts…' : `Auto-resolving CAD clash (pass ${pass})…`);
    const res = await verifyFn(compiled.script);
    if (!res) {
      return { assembly, compiled, repairsApplied, verified: false, clashCount: 0 };
    }
    const bad = res.contacts.filter((c) => c.kind === 'Intersecting' && !c.allowedJoint);
    if (res.ok && res.clashCount === 0 && bad.length === 0) {
      return { assembly, compiled, repairsApplied, verified: res.verified !== false, clashCount: 0 };
    }
    if (pass === maxPasses) {
      return {
        assembly,
        compiled,
        repairsApplied,
        verified: res.ok && res.clashCount === 0,
        clashCount: res.clashCount,
      };
    }

    const priority = (id: string) => {
      const p = assembly.parts.find((x) => x.id === id);
      if (!p) return 99;
      const map: Record<string, number> = {
        kiosk: 1,
        tv_enclosure: 2,
        planter: 3,
        counter: 4,
        slat_screen: 5,
        column: 6,
        wall: 7,
        canopy: 8,
        ring: 9,
      };
      return map[p.role] ?? 10;
    };

    let changed = false;
    for (const c of bad) {
      const oa = compiled.partOwners.get(c.a);
      const ob = compiled.partOwners.get(c.b);
      if (!oa || !ob || oa === ob || oa === 'floor' || ob === 'floor') continue;
      const drop = priority(oa) <= priority(ob) ? oa : ob;
      if (!skipIds.has(drop)) {
        skipIds.add(drop);
        changed = true;
      }
    }
    if (!res.ok && !changed) {
      const removable = [...assembly.parts].reverse().find((p) => !skipIds.has(p.id) && p.role !== 'canopy' && p.role !== 'wall');
      if (removable) {
        skipIds.add(removable.id);
        changed = true;
      }
    }
    if (!changed) break;
    repairsApplied++;
    compiled = compileCleanCadAssemblyToSculta(assembly, { title: opts?.title, skipPartIds: skipIds });
  }

  return { assembly, compiled, repairsApplied, verified: false, clashCount: 0 };
}

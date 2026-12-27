import {
  cleanAndSimplifyPolygon,
  ensureCCW,
  inflatePolygons,
  signedArea,
  type Point2D,
} from './polygon-clean';
import type { DeterministicExtract } from './deterministic-extract';
import type { Vertex } from './wall-shape';
import { classifyBoothMaterial, deltaERgb, type BoothMaterialRole, type Rgb01 } from './divine-eye';
import {
  analyzeBoothSceneFromPhoto,
  type AnalyzeBoothSceneInput,
  type BoothCadComponent,
  type BoothReconstructionSpec,
} from './deterministic-booth-scene';

export interface BoothSizeMm {
  widthMm: number;
  depthMm: number;
  heightMm: number;
}

const mm = (n: number) => Math.round(n * 10) / 10;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function cleanMm(points: Point2D[], minArea: number): Point2D[] {
  const cleaned = cleanAndSimplifyPolygon(points, {
    maxPoints: 48,
    minArea,
    minEdge: 8,
    tolerance: 6,
    decimalPlaces: 1,
  });
  if (!cleaned || cleaned.length < 3) {
    throw new Error('A recovered outline is too small to build. Crop closer and try again.');
  }
  return ensureCCW(cleaned);
}

type Bounds01 = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  spanX: number;
  spanY: number;
};

function silhouetteBounds(points: Vertex[]): Bounds01 {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    minX,
    maxX,
    minY,
    maxY,
    spanX: Math.max(1e-4, maxX - minX),
    spanY: Math.max(1e-4, maxY - minY),
  };
}

function elevPoints(points: Vertex[], bounds: Bounds01, widthMm: number, heightMm: number): Point2D[] {
  return cleanMm(
    points.map(([x, y]) => [
      mm(((x - bounds.minX) / bounds.spanX - 0.5) * widthMm),
      mm(((bounds.maxY - y) / bounds.spanY) * heightMm),
    ]),
    800,
  );
}

function pointInPoly(point: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const hit = yi > point[1] !== yj > point[1] && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

function insetHole(hole: Point2D[], outer: Point2D[]): Point2D[] | null {
  const inset = inflatePolygons([hole], -18, { minArea: 400, maxPoints: 32, decimalPlaces: 1 })[0];
  if (!inset || inset.length < 3) return null;
  if (!inset.every((p) => pointInPoly(p, outer))) return null;
  const cw = ensureCCW(inset);
  cw.reverse();
  return cw;
}

function planPoints(extract: DeterministicExtract, bounds: Bounds01, widthMm: number, depthMm: number): Point2D[] {
  const silLeft = mm(-widthMm / 2);
  const silRight = mm(widthMm / 2);
  const halfD = mm(depthMm / 2);
  const band = extract.floorBand.length >= 2 ? extract.floorBand : extract.silhouette.points;
  const front = [...band]
    .sort((a, b) => a[0] - b[0])
    .map(([x, y]) => {
      const xMm = mm(((x - bounds.minX) / bounds.spanX - 0.5) * widthMm);
      // Keep the front deck edge >= D/2 so front_shell (Y ∈ [D/2 - wallT, D/2]) always sits fully on the slab.
      const yOffset = Math.max(0, Math.min(20, (y - bounds.maxY + 0.05) * 40));
      return [xMm, mm(halfD + yOffset)] as Point2D;
    });
  const unique: Point2D[] = [];
  for (const p of front) {
    const prev = unique[unique.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 8) unique.push(p);
  }
  if (unique.length < 2) {
    unique.length = 0;
    unique.push([silLeft, halfD], [silRight, halfD]);
  }
  unique[0] = [silLeft, Math.max(halfD, unique[0][1])];
  unique[unique.length - 1] = [silRight, Math.max(halfD, unique[unique.length - 1][1])];
  return cleanMm([...unique, [silRight, -halfD], [silLeft, -halfD]], 20_000);
}

const pts = (points: Point2D[]) => '[' + points.map(([x, y]) => `(${mm(x)},${mm(y)})`).join(',') + ']';
const rgb = (color: [number, number, number]) =>
  '(' + color.map((v) => Number(v.toFixed(3))).join(', ') + ')';

function buildScript(
  extract: DeterministicExtract,
  bounds: Bounds01,
  size: { W: number; D: number; H: number },
  holes: Point2D[][],
) {
  const { W, D, H } = size;
  const slab = 110;
  const wallT = 90;
  const returnDepth = D - 2 * wallT;
  const elev = elevPoints(extract.silhouette.points, bounds, W, H - slab);
  const plan = planPoints(extract, bounds, W, D);
  const color = extract.silhouette.color;
  const holeExpr = holes.length ? `, holes=[${holes.map(pts).join(',')}]` : '';
  const script = [
    '# @assembly type=booth | division=10-Specialties-Booth',
    'units("mm")',
    `# Deterministic booth from recovered photo outlines. Hidden back edges use entered depth ${D} mm.`,
    `# @part floor_slab | role=floor | grain=N | edge=NONE | material=PLASTER`,
    `floor_slab = extrude2d(${pts(plan)}, 0, ${slab}) | mat("PLASTER", color=${rgb(color)}) | group("booth/floor")`,
    `# @part front_shell | role=wall | grain=N | edge=NONE | material=PLASTER`,
    `front_shell = extrude2d(${pts(elev)}, ${mm(-wallT / 2)}, ${mm(wallT / 2)}${holeExpr}) | rot(90, 0, 0) | move(0, ${mm(D / 2 - wallT / 2)}, ${slab}) | mat("PLASTER", color=${rgb(color)}) | group("booth/shell")`,
    `# @part back_wall | role=wall | grain=N | edge=NONE | material=PLASTER`,
    `back_wall = box(${W}, ${wallT}, ${H - slab}) | move(0, ${mm(-D / 2 + wallT / 2)}, 0) | align(z, min, ${slab}) | mat("PLASTER", color=${rgb(color)}) | group("booth/shell")`,
    `# @part left_return | role=wall | grain=N | edge=NONE | material=PLASTER`,
    `left_return = box(${wallT}, ${returnDepth}, ${H - slab}) | move(${mm(-W / 2 + wallT / 2)}, 0, 0) | align(z, min, ${slab}) | mat("PLASTER", color=${rgb(color)}) | group("booth/shell")`,
    `# @part right_return | role=wall | grain=N | edge=NONE | material=PLASTER`,
    `right_return = box(${wallT}, ${returnDepth}, ${H - slab}) | move(${mm(W / 2 - wallT / 2)}, 0, 0) | align(z, min, ${slab}) | mat("PLASTER", color=${rgb(color)}) | group("booth/shell")`,
  ].join('\n');
  if (script.length > 64000) {
    throw new Error('The recovered outlines are too detailed to compile. Crop closer and try again.');
  }
  return script;
}

export function deterministicBoothCad(extract: DeterministicExtract, size: BoothSizeMm) {
  const W = clamp(Math.round(size.widthMm), 1600, 16000);
  const D = clamp(Math.round(size.depthMm), 1400, 14000);
  const H = clamp(Math.round(size.heightMm), 2200, 6500);
  const bounds = silhouetteBounds(extract.silhouette.points);
  const elev = elevPoints(extract.silhouette.points, bounds, W, H - 110);
  const holes = extract.openings
    .map((opening) => {
      try {
        return insetHole(elevPoints(opening.points, bounds, W, H - 110), elev);
      } catch {
        return null;
      }
    })
    .filter((hole): hole is Point2D[] => !!hole && Math.abs(signedArea(hole)) > 400)
    .slice(0, 6);
  const script = buildScript(extract, bounds, { W, D, H }, holes);
  const scriptWithoutOpenings = holes.length ? buildScript(extract, bounds, { W, D, H }, []) : script;
  return {
    script,
    scriptWithoutOpenings,
    params: { W, D, H },
    notes: [
      ...extract.notes,
      `Scale uses the entered size ${W} × ${D} × ${H} mm.`,
      holes.length
        ? `${holes.length} opening${holes.length === 1 ? '' : 's'} cut in the front shell.`
        : 'No opening was stable enough to cut; the front shell stays closed.',
      'Front outline comes from the photo. Back and side walls close the entered depth.',
    ],
  };
}

function fmtRgb(c: Rgb01): string {
  return `(${c.map((v) => clamp(v, 0.04, 0.98).toFixed(3)).join(', ')})`;
}

function matExpr(
  rgb: Rgb01,
  role: BoothMaterialRole,
  opts?: { raisedFloor?: boolean; forceColor?: boolean },
) {
  const res = classifyBoothMaterial(rgb, role, opts);
  const parts = [`"${res.material}"`, `color=${fmtRgb(opts?.forceColor ? rgb : res.colorRgb)}`];
  if (res.emissive) {
    parts.push(`emissive=${fmtRgb(res.emissive)}`, `emissive_strength=${res.emissiveStrength ?? 1.8}`);
  }
  return {
    mat: `mat(${parts.join(', ')})`,
    material: res.material,
    grain: res.grain,
    edge: res.edge,
    partRole: res.role,
  };
}

function pushPart(
  lines: string[],
  name: string,
  meta: { material: string; grain: 'L' | 'N'; edge: 'ALL' | 'NONE'; partRole: string; mat: string },
  geom: string,
  groupName: string,
  extraAnn?: string,
) {
  const ann = extraAnn ? ` | ${extraAnn}` : '';
  lines.push(
    `# @part ${name} | role=${meta.partRole} | grain=${meta.grain} | edge=${meta.edge} | material=${meta.material}${ann}`,
  );
  lines.push(`${name} = ${geom} | ${meta.mat} | group("${groupName}")`);
}

function emitComponent(lines: string[], c: BoothCadComponent) {
  if (c.kind === 'floor-slab') {
    const t = Math.round(c.thicknessMm);
    const deckMat = matExpr(c.colorRgb, 'floor', { raisedFloor: c.raisedPlinth, forceColor: true });
    if (c.raisedPlinth && t >= 70) {
      const deckT = 36;
      const plinthH = t - deckT;
      const inset = 50;
      const plinthW = Math.max(400, c.widthMm - 2 * inset);
      const plinthD = Math.max(400, c.depthMm - 2 * inset);
      const plinthMat = matExpr(c.plinthColorRgb, 'pedestal', { forceColor: true });
      pushPart(
        lines,
        'floor_plinth',
        plinthMat,
        `box(${mm(plinthW)}, ${mm(plinthD)}, ${mm(plinthH)}) | align(z, min, 0)`,
        'booth/floor',
      );
      pushPart(
        lines,
        'floor_slab',
        deckMat,
        `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${mm(deckT)}) | align(z, min, ${mm(plinthH)})`,
        'booth/floor',
      );
      if (c.perimeterLed && plinthH >= 40) {
        const ledH = 34;
        const ledD = 28;
        const ledMat = matExpr([1, 0.9, 0.66], 'led');
        const totalLen = Math.max(400, plinthW - 80);
        // Segment LED cove so aspect ratio stays comfortably below Sculta's 45:1 lint cap
        const segCount = Math.max(1, Math.ceil(totalLen / 900));
        const segLen = totalLen / segCount;
        for (let i = 0; i < segCount; i++) {
          const sx = -totalLen / 2 + segLen * (i + 0.5);
          pushPart(
            lines,
            segCount === 1 ? 'floor_led_front' : `floor_led_front_${i + 1}`,
            ledMat,
            `box(${mm(segLen)}, ${ledD}, ${ledH}) | move(${mm(sx)}, ${mm(-plinthD / 2 - ledD / 2)}, 0) | align(z, max, ${mm(plinthH)})`,
            'booth/lighting',
          );
        }
      }
    } else {
      pushPart(
        lines,
        'floor_slab',
        deckMat,
        `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${mm(t)}) | align(z, min, 0)`,
        'booth/floor',
      );
    }
    return;
  }

  if (c.kind === 'hanging-ring') {
    const rOut = Math.round(c.outerRadiusMm);
    const thick = Math.round(c.thicknessMm);
    const rIn = Math.max(120, rOut - thick);
    const h = Math.round(c.heightMm);
    const zBot = Math.round(c.zBottomMm);
    const outerMat = matExpr(c.colorRgb, 'overhead', { forceColor: true });
    const hasInner =
      c.innerColorRgb &&
      deltaERgb(
        [c.colorRgb[0] * 255, c.colorRgb[1] * 255, c.colorRgb[2] * 255],
        [c.innerColorRgb[0] * 255, c.innerColorRgb[1] * 255, c.innerColorRgb[2] * 255],
      ) > 10;
    if (hasInner && c.innerColorRgb) {
      const rMid = Math.round((rOut + rIn) / 2);
      const innerMat = matExpr(c.innerColorRgb, 'overhead', { forceColor: true });
      pushPart(
        lines,
        `${c.id}_outer`,
        outerMat,
        `pipe(${rOut}, ${rMid}, ${h}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${zBot})`,
        'booth/overhead',
        'support=suspended',
      );
      pushPart(
        lines,
        `${c.id}_inner`,
        innerMat,
        `pipe(${rMid}, ${rIn}, ${h}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${zBot})`,
        'booth/overhead',
        'support=suspended',
      );
    } else {
      pushPart(
        lines,
        c.id,
        outerMat,
        `pipe(${rOut}, ${rIn}, ${h}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${zBot})`,
        'booth/overhead',
        'support=suspended',
      );
    }
    if (c.ledBottom) {
      const ledMat = matExpr([1, 0.9, 0.66], 'led');
      const ledOuter = Math.max(rIn + 42, rOut - 6);
      const ledInner = Math.max(100, Math.min(rIn + 6, ledOuter - 38));
      pushPart(
        lines,
        `${c.id}_led`,
        ledMat,
        `pipe(${ledOuter}, ${ledInner}, 38) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, max, ${zBot})`,
        'booth/lighting',
        'support=suspended',
      );
    }
    return;
  }

  if (c.kind === 'canopy-slab') {
    const m = matExpr(c.colorRgb, 'overhead', { forceColor: true });
    pushPart(
      lines,
      c.id,
      m,
      `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${mm(c.thicknessMm)}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm)})`,
      'booth/overhead',
    );
    if (c.perimeterLed) {
      const ledMat = matExpr([1, 0.9, 0.66], 'led');
      const ledD = 32;
      const ledH = 34;
      const totalLen = Math.max(400, c.widthMm - 120);
      const segCount = Math.max(1, Math.ceil(totalLen / 950));
      const segLen = totalLen / segCount;
      for (let i = 0; i < segCount; i++) {
        const sx = c.xMm - totalLen / 2 + segLen * (i + 0.5);
        pushPart(
          lines,
          segCount === 1 ? `${c.id}_led_front` : `${c.id}_led_front_${i + 1}`,
          ledMat,
          `box(${mm(segLen)}, ${ledD}, ${ledH}) | move(${mm(sx)}, ${mm(c.yMm - c.depthMm / 2 + 80)}, 0) | align(z, max, ${mm(c.zBottomMm)})`,
          'booth/lighting',
        );
      }
    }
    return;
  }

  if (c.kind === 'column-tower') {
    const m = matExpr(c.colorRgb, 'column', { forceColor: true });
    const geom =
      c.shape === 'round'
        ? `cyl(${mm(Math.min(c.widthMm, c.depthMm) / 2)}, ${mm(c.heightMm)}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm)})`
        : `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${mm(c.heightMm)}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm)})`;
    pushPart(lines, c.id, m, geom, 'booth/structure');
    if (c.hasLightbox && c.shape === 'rect') {
      const lbW = Math.max(220, Math.round(c.widthMm * 0.72));
      const lbH = Math.max(320, Math.round(c.heightMm * 0.34));
      const lbD = 14;
      const lbMat = matExpr(c.lightboxColorRgb ?? [0.95, 0.95, 0.92], 'lightbox');
      pushPart(
        lines,
        `${c.id}_sign`,
        lbMat,
        `box(${lbW}, ${lbD}, ${lbH}) | move(${mm(c.xMm)}, ${mm(c.yMm - c.depthMm / 2 - lbD / 2)}, 0) | align(z, min, ${mm(c.zBottomMm + c.heightMm * 0.45)})`,
        'booth/signage',
      );
    }
    return;
  }

  if (c.kind === 'partition-wall') {
    const m = matExpr(c.colorRgb, 'wall', { forceColor: true });
    pushPart(
      lines,
      c.id,
      m,
      `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${mm(c.heightMm)}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm)})`,
      'booth/shell',
    );
    if (c.headerHeightMm && c.headerHeightMm >= 80 && c.headerColorRgb) {
      const hm = matExpr(c.headerColorRgb, 'overhead', { forceColor: true });
      pushPart(
        lines,
        `${c.id}_header`,
        hm,
        `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${mm(c.headerHeightMm)}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm + c.heightMm)})`,
        'booth/overhead',
      );
    }
    if (c.hasLightbox && c.role === 'back') {
      const lbW = Math.max(600, Math.round(c.widthMm * 0.42));
      const lbH = Math.max(420, Math.round(c.heightMm * 0.28));
      const lbD = 18;
      const lbMat = matExpr(c.lightboxColorRgb ?? [0.96, 0.95, 0.92], 'lightbox');
      pushPart(
        lines,
        `${c.id}_sign`,
        lbMat,
        `box(${lbW}, ${lbD}, ${lbH}) | move(${mm(c.xMm)}, ${mm(c.yMm - c.depthMm / 2 - lbD / 2)}, 0) | align(z, min, ${mm(c.zBottomMm + c.heightMm * 0.56)})`,
        'booth/signage',
      );
    }
    return;
  }

  if (c.kind === 'counter-kiosk') {
    const kickH = 60;
    const topT = 36;
    const bodyH = Math.max(420, c.heightMm - kickH - topT);
    const kickInset = c.ledToeKick ? 24 : 0;
    const kickW = Math.max(300, c.widthMm - 2 * kickInset);
    const kickD = Math.max(240, c.depthMm - 2 * kickInset);
    const kickMat = matExpr([0.14, 0.14, 0.15], 'pedestal', { forceColor: true });
    const bodyMat = matExpr(c.bodyColorRgb, 'counter', { forceColor: true });
    const topMat = matExpr(c.topColorRgb, 'counter', { forceColor: true });
    pushPart(
      lines,
      `${c.id}_kick`,
      kickMat,
      `box(${mm(kickW)}, ${mm(kickD)}, ${kickH}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm)})`,
      'booth/furniture',
    );
    pushPart(
      lines,
      `${c.id}_body`,
      bodyMat,
      `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${mm(bodyH)}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm + kickH)})`,
      'booth/furniture',
    );
    pushPart(
      lines,
      `${c.id}_top`,
      topMat,
      `box(${mm(c.widthMm)}, ${mm(c.depthMm)}, ${topT}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(c.zBottomMm + kickH + bodyH)})`,
      'booth/furniture',
    );
    if (c.accentBandRgb) {
      const bandH = Math.max(90, Math.round(bodyH * 0.18));
      const bandD = 12;
      const bandMat = matExpr(c.accentBandRgb, 'counter', { forceColor: true });
      pushPart(
        lines,
        `${c.id}_band`,
        bandMat,
        `box(${mm(c.widthMm - 40)}, ${bandD}, ${bandH}) | move(${mm(c.xMm)}, ${mm(c.yMm - c.depthMm / 2 - bandD / 2)}, 0) | align(z, min, ${mm(c.zBottomMm + kickH + bodyH * 0.62)})`,
        'booth/furniture',
      );
    }
    if (c.ledToeKick) {
      const ledMat = matExpr([1, 0.9, 0.66], 'led');
      const ledD = 22;
      const ledH = 30;
      const totalLen = Math.max(240, kickW - 40);
      const segCount = Math.max(1, Math.ceil(totalLen / 650));
      const segLen = totalLen / segCount;
      for (let i = 0; i < segCount; i++) {
        const sx = c.xMm - totalLen / 2 + segLen * (i + 0.5);
        pushPart(
          lines,
          segCount === 1 ? `${c.id}_led` : `${c.id}_led_${i + 1}`,
          ledMat,
          `box(${mm(segLen)}, ${ledD}, ${ledH}) | move(${mm(sx)}, ${mm(c.yMm - kickD / 2 - ledD / 2)}, 0) | align(z, max, ${mm(c.zBottomMm + kickH)})`,
          'booth/lighting',
        );
      }
    }
    return;
  }

  if (c.kind === 'display-pedestal') {
    const tiers = clamp(Math.round(c.tiers), 1, 3);
    const tierH = Math.round(c.heightMm / tiers);
    let curZ = c.zBottomMm;
    let curR = Math.round(c.diameterMm / 2);
    for (let t = 0; t < tiers; t++) {
      const h = t === tiers - 1 ? Math.max(80, c.heightMm - (curZ - c.zBottomMm)) : tierH;
      const m = matExpr(t === tiers - 1 ? c.topColorRgb : c.colorRgb, 'pedestal', { forceColor: true });
      pushPart(
        lines,
        `${c.id}_t${t + 1}`,
        m,
        `cyl(${curR}, ${h}) | move(${mm(c.xMm)}, ${mm(c.yMm)}, 0) | align(z, min, ${mm(curZ)})`,
        'booth/display',
      );
      curZ += h;
      curR = Math.max(120, Math.round(curR * 0.78));
    }
    return;
  }

  // shelf-bay
  const sideT = 24;
  const backT = 20;
  const shelfT = 22;
  const innerW = Math.max(240, c.widthMm - 2 * sideT);
  const shelfD = Math.max(180, c.depthMm - backT);
  const frameMat = matExpr(c.frameColorRgb, 'shelf', { forceColor: true });
  const shelfMat = matExpr(c.shelfColorRgb, 'shelf', { forceColor: true });
  pushPart(
    lines,
    `${c.id}_back`,
    frameMat,
    `box(${mm(c.widthMm)}, ${backT}, ${mm(c.heightMm)}) | move(${mm(c.xMm)}, ${mm(c.yMm + c.depthMm / 2 - backT / 2)}, 0) | align(z, min, ${mm(c.zBottomMm)})`,
    'booth/shelving',
  );
  pushPart(
    lines,
    `${c.id}_left`,
    frameMat,
    `box(${sideT}, ${mm(shelfD)}, ${mm(c.heightMm)}) | move(${mm(c.xMm - c.widthMm / 2 + sideT / 2)}, ${mm(c.yMm - backT / 2)}, 0) | align(z, min, ${mm(c.zBottomMm)})`,
    'booth/shelving',
  );
  pushPart(
    lines,
    `${c.id}_right`,
    frameMat,
    `box(${sideT}, ${mm(shelfD)}, ${mm(c.heightMm)}) | move(${mm(c.xMm + c.widthMm / 2 - sideT / 2)}, ${mm(c.yMm - backT / 2)}, 0) | align(z, min, ${mm(c.zBottomMm)})`,
    'booth/shelving',
  );
  const count = clamp(c.shelfCount, 2, 6);
  const usableSpan = Math.max(300, c.heightMm - shelfT);
  for (let s = 0; s < count; s++) {
    const z = Math.round(c.zBottomMm + (usableSpan * s) / (count - 1));
    pushPart(
      lines,
      `${c.id}_s${s + 1}`,
      shelfMat,
      `box(${mm(innerW)}, ${mm(shelfD)}, ${shelfT}) | move(${mm(c.xMm)}, ${mm(c.yMm - backT / 2)}, 0) | align(z, min, ${z})`,
      'booth/shelving',
    );
  }
}

export function compileBoothReconstructionToSculta(spec: BoothReconstructionSpec) {
  const { W, D, H } = spec.sizeMm;
  const lines: string[] = [
    `# @assembly type=booth | division=10-Specialties-Booth | topology=${spec.topology}`,
    'units("mm")',
    `W = ${W}`,
    `D = ${D}`,
    `H = ${H}`,
    `# Deterministic multi-part booth (${spec.topology}, rawDepth=${spec.usedRawDepth ? 'yes' : 'no'}, yaw=${spec.cameraYawDeg}deg).`,
  ];
  for (const c of spec.components) {
    emitComponent(lines, c);
  }
  const script = lines.join('\n') + '\n';
  if (script.length > 64_000) {
    throw new Error('The reconstructed booth script exceeds the compiler limit. Reduce part detail and try again.');
  }
  return {
    script,
    scriptWithoutOpenings: script,
    params: { W, D, H },
    sceneSpec: spec,
    notes: [
      ...spec.notes,
      `Scale uses the entered size ${W} × ${D} × ${H} mm.`,
    ],
  };
}

export function reconstructBoothCadFromPhoto(input: AnalyzeBoothSceneInput) {
  const spec = analyzeBoothSceneFromPhoto(input);
  return compileBoothReconstructionToSculta(spec);
}

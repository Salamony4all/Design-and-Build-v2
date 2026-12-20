// apps/design-build-editor/src/features/sculta/wall-context.ts
// Pure geometry helper extracting host wall length (straight or curved face arc),
// height, thickness, curvature radius, arc midpoint, and hosted door/window openings
// (in mm) from a Pascal scene nodes map. Zero DOM/Three.js dependencies.

import type { HostWallContextMm } from 'design-build-export-services';

export interface ExtractedHostWallGeometry {
  context: HostWallContextMm;
  start: [number, number];
  end: [number, number];
  midX: number;
  midZ: number;
  angle: number;
  nx: number;
  nz: number;
  halfThicknessM: number;
  isCurved: boolean;
  concave: boolean;
  faceRadiusM: number;
  parentId?: string;
}

/**
 * Extracts exact wall length (developed mounted-face arc length when curved,
 * straight length when flat), height, thickness, curveOffset, curvature radius,
 * arc midpoint, and all child door/window openings (in mm) from a Pascal WallNode.
 */
export function extractHostWallContext(
  wallId: string,
  nodes: Record<string, Record<string, unknown>>,
  side: 'front' | 'back' = 'front',
): ExtractedHostWallGeometry | null {
  const wall = nodes[wallId];
  if (!wall || wall.type !== 'wall') return null;
  const start = wall.start as [number, number] | undefined;
  const end = wall.end as [number, number] | undefined;
  if (!Array.isArray(start) || !Array.isArray(end) || start.length < 2 || end.length < 2) return null;

  const dx = end[0] - start[0];
  const dz = end[1] - start[1];
  const chordM = Math.hypot(dx, dz);
  if (chordM < 0.2) return null;

  const angle = Math.atan2(dz, dx);
  const nx = -Math.sin(angle);
  const nz = Math.cos(angle);
  const heightM = typeof wall.height === 'number' && Number.isFinite(wall.height) ? Math.max(0.5, wall.height) : 3.0;
  const thicknessM = typeof wall.thickness === 'number' && Number.isFinite(wall.thickness) ? Math.max(0.05, wall.thickness) : 0.2;
  const halfT = thicknessM / 2;
  const rawCurveOffsetM = typeof wall.curveOffset === 'number' && Number.isFinite(wall.curveOffset) ? wall.curveOffset : 0;
  // Clamp sagitta to <= chord/2 (matches @pascal-app/core wall-curve.js)
  const curveOffsetM = Math.max(-chordM / 2, Math.min(chordM / 2, rawCurveOffsetM));
  const isCurved = Math.abs(curveOffsetM) >= 0.015;
  const sgn = side === 'back' ? -1 : 1;
  const concave = isCurved && curveOffsetM * sgn > 0;

  let centerRadiusM = Infinity;
  let faceRadiusM = Infinity;
  let effectiveLengthM = chordM;
  let midX = (start[0] + end[0]) / 2;
  let midZ = (start[1] + end[1]) / 2;

  if (isCurved) {
    const absSag = Math.abs(curveOffsetM);
    centerRadiusM = (chordM * chordM) / (8 * absSag) + absSag / 2;
    const sweepRad = 4 * Math.atan2(absSag, chordM / 2);
    faceRadiusM = Math.max(0.25, concave ? centerRadiusM - halfT : centerRadiusM + halfT);
    effectiveLengthM = Math.max(chordM * 0.5, faceRadiusM * sweepRad);
    // Exact arc midpoint matching @pascal-app/core wall-curve.js (`midpoint - normal * sagitta`)
    midX = (start[0] + end[0]) / 2 - nx * curveOffsetM;
    midZ = (start[1] + end[1]) / 2 - nz * curveOffsetM;
  }

  const arcScale = effectiveLengthM / chordM;
  const openingsMm: HostWallContextMm['openingsMm'] = [];
  const candidateOpeningIds = new Set<string>();
  if (Array.isArray(wall.children)) {
    for (const cid of wall.children) {
      if (typeof cid === 'string') candidateOpeningIds.add(cid);
    }
  }
  for (const [id, child] of Object.entries(nodes)) {
    if (!child) continue;
    const childMeta = child.metadata as Record<string, unknown> | undefined;
    if (
      child.parentId === wallId ||
      child.wallId === wallId ||
      childMeta?.runtimeWallId === wallId
    ) {
      candidateOpeningIds.add(id);
    }
  }

  for (const id of candidateOpeningIds) {
    const child = nodes[id];
    if (!child || (child.type !== 'door' && child.type !== 'window')) continue;
    const pos = Array.isArray(child.position)
      ? (child.position as number[])
      : [chordM / 2, child.type === 'door' ? 1.05 : 1.5, 0];
    const widthM =
      typeof child.width === 'number' && Number.isFinite(child.width) && child.width > 0.05
        ? child.width
        : child.type === 'door'
          ? 0.9
          : 1.2;
    const opHeightM =
      typeof child.height === 'number' && Number.isFinite(child.height) && child.height > 0.05
        ? child.height
        : child.type === 'door'
          ? 2.1
          : 1.2;
    let sillM: number;
    if (typeof child.sillHeight === 'number' && Number.isFinite(child.sillHeight)) {
      sillM = Math.max(0, child.sillHeight);
    } else if (typeof pos[1] === 'number' && Number.isFinite(pos[1])) {
      const rawBottom = pos[1] - opHeightM / 2;
      // Match Pascal wall-system.js (`bottom = pos[1] - height/2`); floor doors clamp cleanly to 0
      sillM = child.type === 'door' && rawBottom < 0.08 ? 0 : Math.max(0, rawBottom);
    } else {
      sillM = child.type === 'window' ? 0.9 : 0;
    }
    const centerOffsetM = Math.max(0, Math.min(chordM, Number.isFinite(pos[0]) ? pos[0] : chordM / 2)) * arcScale;
    const wallLenMm = Math.round(effectiveLengthM * 1000);
    const u0 = Math.max(0, Math.round((centerOffsetM - widthM / 2) * 1000));
    const u1 = Math.min(wallLenMm, Math.round((centerOffsetM + widthM / 2) * 1000));
    const z0 = Math.max(0, Math.round(sillM * 1000));
    const z1 = Math.min(Math.round(heightM * 1000), Math.round((sillM + opHeightM) * 1000));
    if (u1 - u0 < 40 || z1 - z0 < 80) continue;
    openingsMm.push({
      id,
      kind: child.type === 'door' ? 'door' : 'window',
      u0,
      u1,
      z0,
      z1,
    });
  }
  openingsMm.sort((a, b) => a.u0 - b.u0);

  return {
    context: {
      wallId,
      side: side === 'back' ? 'exterior' : 'interior',
      wallLengthMm: Math.round(effectiveLengthM * 1000),
      chordLengthMm: Math.round(chordM * 1000),
      ...(isCurved ? { arcRadiusMm: Math.round(centerRadiusM * 1000) } : {}),
      wallHeightMm: Math.round(heightM * 1000),
      wallThicknessMm: Math.round(thicknessM * 1000),
      curveOffsetMm: Math.round(curveOffsetM * 1000),
      openingsMm,
    },
    start,
    end,
    midX,
    midZ,
    angle,
    nx,
    nz,
    halfThicknessM: halfT,
    isCurved,
    concave,
    faceRadiusM,
    parentId: typeof wall.parentId === 'string' ? wall.parentId : undefined,
  };
}

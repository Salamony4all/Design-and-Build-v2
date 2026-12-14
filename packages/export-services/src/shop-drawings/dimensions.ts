// packages/export-services/src/shop-drawings/dimensions.ts
// Builds the anonymous geometry block (`*D1`, `*D2`, ...) referenced by each
// DXF `DIMENSION` entity.
//
// Per the AutoCAD DXF specification (AC1015+), a DIMENSION's anonymous `*D<n>`
// block carries its geometry directly in WORLD / OCS coordinates with
// `basePoint = (0, 0)` (CAD engines such as AutoCAD, BricsCAD, ODA, ezdxf, and
// storytold/cadcraft render `*D<n>` at the WCS origin without translating by
// group 10/20 or rotating by group 50).

import type { CadBlockDef, CadDimLinearEntity, CadEntity } from './types';

function line(layer: string, x1: number, y1: number, x2: number, y2: number): CadEntity {
  return { kind: 'line', layer, a: { x: x1, y: y1 }, b: { x: x2, y: y2 } };
}

export interface DimensionBlockEntry {
  entity: CadDimLinearEntity;
  block: CadBlockDef;
}

/** Builds one anonymous world-coordinate block per linear dimension, in model-space order. */
export function buildDimensionBlocks(
  doc: { modelEntities: readonly CadEntity[] },
): DimensionBlockEntry[] {
  const out: DimensionBlockEntry[] = [];
  let index = 0;
  for (const e of doc.modelEntities) {
    if (e.kind !== 'dimLinear') continue;
    out.push({ entity: e, block: makeDimensionBlock(e, index) });
    index += 1;
  }
  return out;
}

function makeDimensionBlock(e: CadDimLinearEntity, index: number): CadBlockDef {
  const dx = e.p2.x - e.p1.x;
  const dy = e.p2.y - e.p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  // Signed perpendicular offset from the measured chord p1..p2 to the dimension line
  const off = (e.dimLinePoint.x - e.p1.x) * nx + (e.dimLinePoint.y - e.p1.y) * ny;
  const sgn = off >= 0 ? 1 : -1;
  const absOff = Math.abs(off);

  // Dimension line endpoints in world coordinates
  const d1x = e.p1.x + nx * off;
  const d1y = e.p1.y + ny * off;
  const d2x = e.p2.x + nx * off;
  const d2y = e.p2.y + ny * off;

  // Scale text & architectural 45-degree tick marks cleanly for joinery details vs full plans
  // (Joinery details always use small offsets <= 450 mm even on 6-8 m wide walls; full plans use >= 550 mm.)
  const isDetailScale = absOff <= 450;
  const textHeight = isDetailScale ? 82 : Math.min(240, Math.max(150, Math.round(len * 0.0085)));
  const tickHalf = isDetailScale
    ? (len < 240 ? Math.min(34, Math.max(18, Math.round(len * 0.22))) : 42)
    : Math.round(textHeight * 0.48);
  const extGap = Math.min(absOff * 0.25, isDetailScale ? 35 : 90);
  const extPast = isDetailScale ? 55 : Math.round(textHeight * 0.65);

  // Witness lines from measured points (with clean offset gap) past the dimension line
  const w1ax = e.p1.x + nx * sgn * extGap;
  const w1ay = e.p1.y + ny * sgn * extGap;
  const w1bx = d1x + nx * sgn * extPast;
  const w1by = d1y + ny * sgn * extPast;

  const w2ax = e.p2.x + nx * sgn * extGap;
  const w2ay = e.p2.y + ny * sgn * extGap;
  const w2bx = d2x + nx * sgn * extPast;
  const w2by = d2y + ny * sgn * extPast;

  // 45-degree architectural tick slashes at both endpoints
  const diagX = (ux + nx) * 0.70710678 * tickHalf;
  const diagY = (uy + ny) * 0.70710678 * tickHalf;

  // Normalize text reading angle into (-90, +90] so labels are never upside down
  let rotDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  let readSign = sgn;
  if (rotDeg > 90) {
    rotDeg -= 180;
    readSign = -readSign;
  } else if (rotDeg <= -90) {
    rotDeg += 180;
    readSign = -readSign;
  }
  // Place text cleanly just outside the dimension line, away from measured geometry
  const textOffset = isDetailScale && len < 240 ? textHeight * 1.15 : textHeight * 0.85;
  const midX = (d1x + d2x) * 0.5 + nx * sgn * textOffset;
  const midY = (d1y + d2y) * 0.5 + ny * sgn * textOffset;
  const text = e.textOverride ?? String(Math.round(len));
  const layer = e.layer;
  void readSign;

  return {
    name: `*D${index + 1}`,
    basePoint: { x: 0, y: 0 },
    anonymous: true,
    entities: [
      // Witness extension lines
      line(layer, w1ax, w1ay, w1bx, w1by),
      line(layer, w2ax, w2ay, w2bx, w2by),
      // Dimension line
      line(layer, d1x, d1y, d2x, d2y),
      // Architectural 45-degree tick marks at d1 and d2
      line(layer, d1x - diagX, d1y - diagY, d1x + diagX, d1y + diagY),
      line(layer, d2x - diagX, d2y - diagY, d2x + diagX, d2y + diagY),
      // Centered dimension value
      {
        kind: 'text',
        layer,
        position: { x: midX, y: midY },
        height: textHeight,
        rotationDeg: Number(rotDeg.toFixed(2)),
        text,
        hAlign: 'center',
        vAlign: 'middle',
      },
    ],
  };
}

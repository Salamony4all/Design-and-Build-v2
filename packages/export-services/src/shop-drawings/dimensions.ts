// packages/export-services/src/shop-drawings/dimensions.ts
// Builds the anonymous geometry block that each `dimLinear` entity references.
//
// A DXF DIMENSION is only legal when group 2 names a block that exists in the
// BLOCKS section and carries the visible geometry. A dimension with no (or a
// non-existent) block is dropped by CAD engines on open — ezdxf's auditor
// reports "DIMENSION ... without valid geometry block" and removes every one.
//
// The block is drawn in a local frame whose origin is the dimension's
// definition point (group 10) and whose +X axis runs along the measured line:
//   extension witness lines  from the measured points back past the dim line
//   dim line                 arrow-to-arrow, split by the arrow tips
//   text                     centred below/above the line, away from the geometry
// ezdxf's own writer bakes the measured length into the block and inserts it at
// the definition point with unit scale, which is the convention reproduced here.

import type { CadBlockDef, CadDimLinearEntity, CadEntity } from './types';

const ARROW_MM = 180;
const TEXT_H_MM = 250;
const WITNESS_PAST_MM = 220;

function line(layer: string, x1: number, y1: number, x2: number, y2: number): CadEntity {
  return { kind: 'line', layer, a: { x: x1, y: y1 }, b: { x: x2, y: y2 } };
}

export interface DimensionBlockEntry {
  entity: CadDimLinearEntity;
  block: CadBlockDef;
}

/** Builds one anonymous block per linear dimension, in model-space order. */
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

  // Project p1/p2 into the block frame: origin on the dim-line point, +X along the measurement.
  const ox = e.p1.x - e.dimLinePoint.x;
  const oy = e.p1.y - e.dimLinePoint.y;
  const originX = ox * ux + oy * uy;
  const offset = ox * nx + oy * ny;

  const arrow = Math.min(ARROW_MM, len * 0.12);
  const witness = Math.max(WITNESS_PAST_MM, len * 0.01);
  const textHeight = TEXT_H_MM;
  // Keep the note off the measured geometry: opposite side of the dim line.
  const textY = offset >= 0 ? -textHeight * 1.9 : textHeight * 1.9;
  const witnessEnd = offset >= 0 ? -witness * 0.4 : witness * 0.4;
  const text = e.textOverride ?? String(Math.round(len));
  const layer = e.layer;

  return {
    name: `*D${index + 1}`,
    basePoint: { x: 0, y: 0 },
    anonymous: true,
    entities: [
      // witness lines: measured point -> past the dim line
      line(layer, originX, offset, originX, witnessEnd),
      line(layer, originX + len, offset, originX + len, witnessEnd),
      // dim line, broken at the arrow tips
      line(layer, originX + arrow, 0, originX + len - arrow, 0),
      // note
      {
        kind: 'text',
        layer,
        position: { x: originX + len / 2, y: textY },
        height: textHeight,
        text,
        hAlign: 'center',
        vAlign: 'middle',
      },
    ],
  };
}
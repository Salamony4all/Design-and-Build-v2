// packages/export-services/src/shop-drawings/dxf-writer.ts
// Writes an AutoCAD R2000-compatible (AC1015, UTF-8 / ASCII safe) DXF file
// carrying true AIA layers, linetypes, blocks, polylines (with bulges), arcs,
// circles, text, boundary ANSI31/SOLID hatches, and aligned linear dimensions.
// Readable natively by AutoCAD, BricsCAD, QCAD, ODA, ezdxf, and storytold/cadcraft.

import type {
  BoundingBox2D,
  CadBlockDef,
  CadEntity,
  CadHatchEntity,
  CadLayerDef,
  Point2D,
  ShopDrawingDocument,
} from './types';
import { buildDimensionBlocks } from './dimensions';

function pair(code: number, value: string | number): string {
  const v = typeof value === 'number' ? (Number.isInteger(value) ? String(value) : value.toFixed(4)) : value;
  return `${String(code).padStart(3, ' ')}\n${v}`;
}

class HandleGen {
  private next = 0x100;
  take(): string {
    return (this.next++).toString(16).toUpperCase();
  }
}

function modelExtents(doc: ShopDrawingDocument): BoundingBox2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of doc.sheets) {
    minX = Math.min(minX, s.modelBounds.minX);
    minY = Math.min(minY, s.modelBounds.minY);
    maxX = Math.max(maxX, s.modelBounds.maxX);
    maxY = Math.max(maxY, s.modelBounds.maxY);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 10000, maxY: 10000 };
  return { minX, minY, maxX, maxY };
}

function safeDxfText(v: string): string {
  return String(v ?? '').replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7E]/g, '-');
}

function emitCommonEntity(out: string[], entityType: string, handles: HandleGen, ownerHandle: string, layer: string, subclass: string): void {
  out.push(
    pair(0, entityType),
    pair(5, handles.take()),
    pair(330, ownerHandle),
    pair(100, 'AcDbEntity'),
    pair(8, layer || '0'),
    pair(100, subclass),
  );
}

function emitHatch(out: string[], e: CadHatchEntity, handles: HandleGen, ownerHandle: string): void {
  emitCommonEntity(out, 'HATCH', handles, ownerHandle, e.layer, 'AcDbHatch');
  const isSolid = e.pattern === 'SOLID';
  const scale = e.patternScale ?? 12;
  const angle = e.patternAngleDeg ?? (e.pattern === 'ANSI31' ? 45 : 0);
  out.push(
    pair(10, 0), pair(20, 0), pair(30, 0),
    pair(210, 0), pair(220, 0), pair(230, 1),
    pair(2, e.pattern),
    pair(70, isSolid ? 1 : 0),
    pair(71, 0),
    pair(91, e.loops.length),
  );
  for (const loop of e.loops) {
    out.push(
      pair(92, 3), // external polyline boundary
      pair(72, 0),
      pair(73, 1), // closed
      pair(93, loop.length),
    );
    for (const p of loop) {
      out.push(pair(10, p.x), pair(20, p.y));
    }
    out.push(pair(97, 0));
  }
  out.push(pair(75, 0), pair(76, 1));
  if (!isSolid) {
    const rad = (angle * Math.PI) / 180;
    const step = 3.175 * scale;
    const dx = -Math.sin(rad) * step;
    const dy = Math.cos(rad) * step;
    const lines = e.pattern === 'ANSI37' ? [angle + 45, angle + 135] : [angle];
    out.push(pair(52, 0), pair(41, scale), pair(77, e.pattern === 'ANSI37' ? 1 : 0), pair(78, lines.length));
    for (const la of lines) {
      const lr = (la * Math.PI) / 180;
      out.push(
        pair(53, la),
        pair(43, 0),
        pair(44, 0),
        pair(45, -Math.sin(lr) * step),
        pair(46, Math.cos(lr) * step),
        pair(79, 0),
      );
    }
    void dx;
    void dy;
  }
  out.push(pair(47, 0.05), pair(98, 1), pair(10, 0), pair(20, 0));
}

function emitEntity(
  out: string[],
  e: CadEntity,
  handles: HandleGen,
  ownerHandle: string,
  dimBlockName?: string,
): void {
  switch (e.kind) {
    case 'line': {
      emitCommonEntity(out, 'LINE', handles, ownerHandle, e.layer, 'AcDbLine');
      out.push(pair(10, e.a.x), pair(20, e.a.y), pair(30, 0), pair(11, e.b.x), pair(21, e.b.y), pair(31, 0));
      break;
    }
    case 'polyline': {
      if (e.vertices.length < 2) break;
      emitCommonEntity(out, 'LWPOLYLINE', handles, ownerHandle, e.layer, 'AcDbPolyline');
      out.push(pair(90, e.vertices.length), pair(70, e.closed ? 1 : 0), pair(43, 0));
      for (const v of e.vertices) {
        out.push(pair(10, v.x), pair(20, v.y));
        if (v.bulge && Math.abs(v.bulge) > 1e-6) out.push(pair(42, v.bulge));
      }
      break;
    }
    case 'arc': {
      emitCommonEntity(out, 'ARC', handles, ownerHandle, e.layer, 'AcDbCircle');
      out.push(
        pair(10, e.center.x), pair(20, e.center.y), pair(30, 0),
        pair(40, Math.max(0.1, e.radius)),
        pair(100, 'AcDbArc'),
        pair(50, e.startAngleDeg),
        pair(51, e.endAngleDeg),
      );
      break;
    }
    case 'circle': {
      emitCommonEntity(out, 'CIRCLE', handles, ownerHandle, e.layer, 'AcDbCircle');
      out.push(pair(10, e.center.x), pair(20, e.center.y), pair(30, 0), pair(40, Math.max(0.1, e.radius)));
      break;
    }
    case 'text': {
      const hCode = e.hAlign === 'center' ? 1 : e.hAlign === 'right' ? 2 : 0;
      const vCode = e.vAlign === 'middle' ? 2 : e.vAlign === 'top' ? 3 : 0;
      emitCommonEntity(out, 'TEXT', handles, ownerHandle, e.layer, 'AcDbText');
      out.push(
        pair(10, e.position.x), pair(20, e.position.y), pair(30, 0),
        pair(40, Math.max(1, e.height)),
        pair(1, safeDxfText(e.text)),
        pair(50, e.rotationDeg ?? 0),
        pair(7, 'Standard'),
        pair(72, hCode),
      );
      if (hCode !== 0 || vCode !== 0) {
        out.push(pair(11, e.position.x), pair(21, e.position.y), pair(31, 0));
      }
      out.push(pair(100, 'AcDbText'), pair(73, vCode));
      break;
    }
    case 'hatch': {
      if (e.loops.length > 0 && e.loops.every((l) => l.length >= 3)) {
        emitHatch(out, e, handles, ownerHandle);
      }
      break;
    }
    case 'dimLinear': {
      const dx = e.p2.x - e.p1.x;
      const dy = e.p2.y - e.p1.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) break;
      // A DIMENSION must reference a geometry block that exists in the BLOCKS
      // section. Without group 2 the entity is unrenderable and CAD engines
      // drop it, so it is skipped rather than written invalid.
      if (!dimBlockName) break;
      const rotDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const ux = dx / len;
      const uy = dy / len;
      const nx = -uy;
      const ny = ux;
      const off = (e.dimLinePoint.x - e.p1.x) * nx + (e.dimLinePoint.y - e.p1.y) * ny;
      const midTextX = (e.p1.x + e.p2.x) * 0.5 + nx * off;
      const midTextY = (e.p1.y + e.p2.y) * 0.5 + ny * off;
      emitCommonEntity(out, 'DIMENSION', handles, ownerHandle, e.layer, 'AcDbDimension');
      out.push(
        pair(2, dimBlockName), // geometry block (the old code put the dim style name here)
        pair(10, e.dimLinePoint.x), pair(20, e.dimLinePoint.y), pair(30, 0),
        pair(11, midTextX), pair(21, midTextY), pair(31, 0),
        pair(70, 32), // aligned
        pair(71, 5), // rotated
        pair(1, '<>'), // let the block supply the text
        pair(100, 'AcDbAlignedDimension'),
        pair(13, e.p1.x), pair(23, e.p1.y), pair(33, 0),
        pair(14, e.p2.x), pair(24, e.p2.y), pair(34, 0),
        pair(50, rotDeg),
        pair(100, 'AcDbRotatedDimension'),
      );
      break;
    }
    case 'insert': {
      emitCommonEntity(out, 'INSERT', handles, ownerHandle, e.layer, 'AcDbBlockReference');
      out.push(
        pair(2, e.blockName),
        pair(10, e.position.x), pair(20, e.position.y), pair(30, 0),
        pair(41, e.scaleX ?? 1), pair(42, e.scaleY ?? 1), pair(43, 1),
        pair(50, e.rotationDeg ?? 0),
      );
      break;
    }
  }
}

function emitLayerRecord(out: string[], layer: CadLayerDef, handles: HandleGen, owner: string): void {
  out.push(
    pair(0, 'LAYER'),
    pair(5, handles.take()),
    pair(330, owner),
    pair(100, 'AcDbSymbolTableRecord'),
    pair(100, 'AcDbLayerTableRecord'),
    pair(2, layer.name),
    pair(70, 0),
    pair(62, layer.colorIndex || 7),
    pair(6, layer.lineType || 'CONTINUOUS'),
    pair(290, layer.plot === false ? 0 : 1),
    pair(370, layer.lineweightMm100 ?? 25),
  );
}

function emitBlockRecord(out: string[], name: string, handles: HandleGen, owner: string): string {
  const h = handles.take();
  out.push(
    pair(0, 'BLOCK_RECORD'),
    pair(5, h),
    pair(330, owner),
    pair(100, 'AcDbSymbolTableRecord'),
    pair(100, 'AcDbBlockTableRecord'),
    pair(2, name),
  );
  return h;
}

function emitBlockDef(
  out: string[],
  name: string,
  base: Point2D,
  entities: CadEntity[],
  handles: HandleGen,
  ownerRecordHandle: string,
  anonymous = false,
): void {
  out.push(
    pair(0, 'BLOCK'),
    pair(5, handles.take()),
    pair(330, ownerRecordHandle),
    pair(100, 'AcDbEntity'),
    pair(8, '0'),
    pair(100, 'AcDbBlockBegin'),
    pair(2, name),
    pair(70, anonymous ? 1 : 0),
    pair(10, base.x), pair(20, base.y), pair(30, 0),
    pair(3, name),
    pair(1, ''),
  );
  for (const ent of entities) emitEntity(out, ent, handles, ownerRecordHandle);
  out.push(
    pair(0, 'ENDBLK'),
    pair(5, handles.take()),
    pair(330, ownerRecordHandle),
    pair(100, 'AcDbEntity'),
    pair(8, '0'),
    pair(100, 'AcDbBlockEnd'),
  );
}

/** Serializes a `ShopDrawingDocument` to an AutoCAD R2000+ (AC1015) ASCII `.dxf` string. */
export function writeShopDrawingsDxf(doc: ShopDrawingDocument): string {
  const handles = new HandleGen();
  const ext = modelExtents(doc);
  const out: string[] = [];

  // DIMENSION entities are only legal when group 2 resolves to a geometry block
  // in the BLOCKS section, so the generated blocks join the block table.
  const dimensionEntries = buildDimensionBlocks(doc);
  const allBlocks: CadBlockDef[] = [...doc.blocks, ...dimensionEntries.map((d) => d.block)];
  const dimBlockByEntity = new Map<CadEntity, string>(
    dimensionEntries.map((d) => [d.entity, d.block.name]),
  );

  // HEADER
  out.push(
    pair(0, 'SECTION'), pair(2, 'HEADER'),
    pair(9, '$ACADVER'), pair(1, 'AC1015'),
    pair(9, '$DWGCODEPAGE'), pair(3, 'ANSI_1252'),
    pair(9, '$INSUNITS'), pair(70, 4), // 4 = millimetres
    pair(9, '$MEASUREMENT'), pair(70, 1), // 1 = metric
    pair(9, '$LUNITS'), pair(70, 2),
    pair(9, '$LUPREC'), pair(70, 0),
    pair(9, '$DIMSCALE'), pair(40, 1),
    pair(9, '$DIMSTYLE'), pair(2, 'ARCH_MM'),
    pair(9, '$LTSCALE'), pair(40, 20),
    pair(9, '$EXTMIN'), pair(10, ext.minX), pair(20, ext.minY), pair(30, 0),
    pair(9, '$EXTMAX'), pair(10, ext.maxX), pair(20, ext.maxY), pair(30, 0),
    pair(9, '$HANDSEED'), pair(5, 'FFFFF'),
    pair(0, 'ENDSEC'),
  );

  // TABLES
  out.push(pair(0, 'SECTION'), pair(2, 'TABLES'));

  // LTYPE
  const ltypeOwner = handles.take();
  out.push(pair(0, 'TABLE'), pair(2, 'LTYPE'), pair(5, ltypeOwner), pair(100, 'AcDbSymbolTable'), pair(70, 4));
  for (const [name, desc, pat] of [
    ['ByBlock', '', []],
    ['ByLayer', '', []],
    ['CONTINUOUS', 'Solid line', []],
    ['DASHED', 'Dashed __ __ __', [2, 12, -6]],
    ['CENTER', 'Center ____ _ ____', [4, 24, -4, 4, -4]],
  ] as [string, string, number[]][]) {
    out.push(
      pair(0, 'LTYPE'), pair(5, handles.take()), pair(330, ltypeOwner),
      pair(100, 'AcDbSymbolTableRecord'), pair(100, 'AcDbLinetypeTableRecord'),
      pair(2, name), pair(70, 0), pair(3, desc), pair(72, 65),
      pair(73, Math.max(0, pat.length - 1)),
      pair(40, pat[0] ? pat.slice(1).reduce((s, n) => s + Math.abs(n), 0) : 0),
    );
    for (const seg of pat.slice(1)) {
      out.push(pair(49, seg), pair(74, 0));
    }
  }
  out.push(pair(0, 'ENDTAB'));

  // LAYER
  const layerOwner = handles.take();
  out.push(pair(0, 'TABLE'), pair(2, 'LAYER'), pair(5, layerOwner), pair(100, 'AcDbSymbolTable'), pair(70, doc.layers.length));
  for (const layer of doc.layers) emitLayerRecord(out, layer, handles, layerOwner);
  out.push(pair(0, 'ENDTAB'));

  // STYLE
  const styleOwner = handles.take();
  out.push(pair(0, 'TABLE'), pair(2, 'STYLE'), pair(5, styleOwner), pair(100, 'AcDbSymbolTable'), pair(70, 1));
  out.push(
    pair(0, 'STYLE'), pair(5, handles.take()), pair(330, styleOwner),
    pair(100, 'AcDbSymbolTableRecord'), pair(100, 'AcDbTextStyleTableRecord'),
    pair(2, 'Standard'), pair(70, 0), pair(40, 0), pair(41, 1), pair(50, 0), pair(71, 0), pair(42, 120), pair(3, 'txt'),
  );
  out.push(pair(0, 'ENDTAB'));

  // DIMSTYLE
  const dimOwner = handles.take();
  out.push(pair(0, 'TABLE'), pair(2, 'DIMSTYLE'), pair(5, dimOwner), pair(100, 'AcDbSymbolTable'), pair(70, 2));
  for (const dsName of ['Standard', 'ARCH_MM']) {
    out.push(
      pair(0, 'DIMSTYLE'), pair(105, handles.take()), pair(330, dimOwner),
      pair(100, 'AcDbSymbolTableRecord'), pair(100, 'AcDbDimStyleTableRecord'),
      pair(2, dsName), pair(70, 0),
      pair(40, dsName === 'ARCH_MM' ? 50 : 1), // overall dimscale
      pair(41, 2.5), // arrow size (paper mm)
      pair(42, 1.5), // ext line offset
      pair(43, 4.0),
      pair(44, 1.5),
      pair(77, 1), // text above dim line
      pair(140, 2.5), // text height (paper mm)
      pair(147, 1.0), // gap around text
      pair(271, 0), // 0 decimal places (whole mm)
    );
  }
  out.push(pair(0, 'ENDTAB'));

  // BLOCK_RECORD
  const blockTableOwner = handles.take();
  out.push(pair(0, 'TABLE'), pair(2, 'BLOCK_RECORD'), pair(5, blockTableOwner), pair(100, 'AcDbSymbolTable'), pair(70, 2 + allBlocks.length));
  const modelBlockRec = emitBlockRecord(out, '*Model_Space', handles, blockTableOwner);
  const paperBlockRec = emitBlockRecord(out, '*Paper_Space', handles, blockTableOwner);
  const blockHandles = new Map<string, string>();
  for (const blk of allBlocks) {
    blockHandles.set(blk.name, emitBlockRecord(out, blk.name, handles, blockTableOwner));
  }
  out.push(pair(0, 'ENDTAB'));
  out.push(pair(0, 'ENDSEC'));

  // BLOCKS
  out.push(pair(0, 'SECTION'), pair(2, 'BLOCKS'));
  emitBlockDef(out, '*Model_Space', { x: 0, y: 0 }, [], handles, modelBlockRec);
  emitBlockDef(out, '*Paper_Space', { x: 0, y: 0 }, [], handles, paperBlockRec);
  for (const blk of allBlocks) {
    emitBlockDef(out, blk.name, blk.basePoint, blk.entities, handles, blockHandles.get(blk.name)!, blk.anonymous ?? false);
  }
  out.push(pair(0, 'ENDSEC'));

  // ENTITIES
  out.push(pair(0, 'SECTION'), pair(2, 'ENTITIES'));
  for (const e of doc.modelEntities) {
    emitEntity(out, e, handles, modelBlockRec, dimBlockByEntity.get(e));
  }
  out.push(pair(0, 'ENDSEC'));

  // EOF
  out.push(pair(0, 'EOF'));
  return out.join('\n') + '\n';
}

export type { CadBlockDef };

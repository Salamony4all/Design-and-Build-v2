// apps/design-build-editor/src/features/project-export/shop-drawing-pdf.ts
// Pure-vector ISO A3 (420 x 297 mm) architectural shop-drawing PDF plotter
// powered by jsPDF. Renders every sheet of a `ShopDrawingDocument` using
// scaled vector geometry, ANSI31/SOLID hatches, architectural dimensions, and
// a full ISO title block — usable everywhere (browser & Vercel serverless) even
// when an external `cadcraft-cli` binary/worker is not attached.

import { jsPDF } from 'jspdf';
import type { CadEntity, CadSheetSpec, Point2D, ShopDrawingDocument } from 'design-build-export-services';

const LAYER_RGB: Record<string, [number, number, number]> = {
  'A-WALL': [15, 23, 42],
  'A-WALL-PATT': [148, 163, 184],
  'A-WALL-GLAZ': [2, 132, 199],
  'A-DOOR': [22, 163, 74],
  'A-WIND': [37, 99, 235],
  'A-COLS': [220, 38, 38],
  'A-SLAB': [100, 116, 139],
  'A-CEIL': [124, 58, 237],
  'A-FURN': [180, 83, 9],
  'A-MILL': [147, 51, 234],
  'A-ELEV-VIS': [15, 23, 42],
  'A-ELEV-HID': [148, 163, 184],
  'A-SECT-CUT': [15, 23, 42],
  'A-SECT-PATT': [100, 116, 139],
  'A-ANNO-DIMS': [190, 18, 60],
  'A-ANNO-TAGS': [3, 105, 161],
  'A-ANNO-SYMB': [13, 148, 136],
};

function drawTitleBlock(pdf: jsPDF, sheet: CadSheetSpec, doc: ShopDrawingDocument): void {
  const { meta } = doc;
  pdf.setDrawColor(15, 23, 42);
  pdf.setTextColor(15, 23, 42);
  pdf.setLineDashPattern([], 0);

  // Outer trim margin & inner drawing border
  pdf.setLineWidth(0.35);
  pdf.rect(8, 8, 404, 281);
  pdf.setLineWidth(0.2);
  pdf.rect(12, 12, 396, 273);

  // Title strip along bottom (y = 257..285 in PDF top-down Y coordinates)
  pdf.line(12, 257, 408, 257);
  pdf.line(132, 257, 132, 285);
  pdf.line(282, 257, 282, 285);
  pdf.line(356, 257, 356, 285);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(10.5);
  pdf.text(meta.company.slice(0, 38), 16, 265);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.2);
  pdf.text(`PROJECT: ${meta.projectName.slice(0, 42)}`, 16, 272);
  pdf.setFontSize(7.2);
  pdf.setTextColor(71, 85, 105);
  pdf.text(`CLIENT: ${meta.clientName.slice(0, 22)} | CONS: ${meta.consultant.slice(0, 20)}`, 16, 279);

  pdf.setTextColor(71, 85, 105);
  pdf.setFontSize(7);
  pdf.text('SHEET TITLE', 136, 263);
  pdf.setTextColor(15, 23, 42);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(9);
  pdf.text(pdf.splitTextToSize(sheet.title, 140), 136, 270);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(7.2);
  pdf.text(`DISCIPLINE: ${sheet.discipline}`, 286, 264);
  pdf.text(`SCALE: 1:${sheet.scaleDenominator} @ A3`, 286, 272);
  pdf.text(`DATE: ${meta.date}`, 286, 279);

  pdf.setFontSize(7);
  pdf.setTextColor(71, 85, 105);
  pdf.text('SHEET NO.', 360, 263);
  pdf.setTextColor(15, 23, 42);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(14);
  pdf.text(sheet.sheetNumber, 360, 277);
  pdf.setFontSize(8.5);
  pdf.text(meta.revision, 396, 277);
}

function insideBounds(p: Point2D, b: CadSheetSpec['modelBounds'], pad = 1500): boolean {
  return p.x >= b.minX - pad && p.x <= b.maxX + pad && p.y >= b.minY - pad && p.y <= b.maxY + pad;
}

function entityTouchesSheet(e: CadEntity, sheet: CadSheetSpec): boolean {
  const b = sheet.modelBounds;
  switch (e.kind) {
    case 'line':
      return insideBounds(e.a, b) || insideBounds(e.b, b);
    case 'polyline':
      return e.vertices.some((v) => insideBounds(v, b));
    case 'arc':
    case 'circle':
      return insideBounds(e.center, b, e.radius + 1500);
    case 'text':
    case 'insert':
      return insideBounds(e.position, b);
    case 'hatch':
      return e.loops.some((l) => l.some((p) => insideBounds(p, b)));
    case 'dimLinear':
      return insideBounds(e.p1, b) || insideBounds(e.p2, b);
  }
}

/**
 * Clips a segment to a convex polygon (Sutherland–Hodgman applied to one
 * segment). Returns the clipped segment, or null when it misses.
 */
export function clipSegmentToPolygon(p0: Point2D, p1: Point2D, poly: readonly Point2D[]): [Point2D, Point2D] | null {
  if (poly.length < 3) return null;
  const ccw = polygonArea(poly) < 0 ? [...poly].reverse() : poly;
  let out: Point2D[] = [p0, p1];
  for (let i = 0; i < ccw.length && out.length === 2; i++) {
    const a = ccw[i]!;
    const b = ccw[(i + 1) % ccw.length]!;
    // Inward normal for a counter-clockwise loop.
    const nx = -(b.y - a.y);
    const ny = b.x - a.x;
    const side = (p: Point2D) => (p.x - a.x) * nx + (p.y - a.y) * ny;
    const d0 = side(out[0]!);
    const d1 = side(out[1]!);
    const next: Point2D[] = [];
    if (d0 >= 0) next.push(out[0]!);
    if (d1 >= 0) next.push(out[1]!);
    if ((d0 >= 0) !== (d1 >= 0)) {
      const t = d0 / (d0 - d1);
      next.push({
        x: out[0]!.x + (out[1]!.x - out[0]!.x) * t,
        y: out[0]!.y + (out[1]!.y - out[0]!.y) * t,
      });
    }
    out = next;
  }
  return out.length === 2 ? [out[0]!, out[1]!] : null;
}

function polygonArea(poly: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/**
 * Rasterises a pattern hatch into real line segments clipped to the loop.
 * jsPDF has no hatch patterns, so drawing one flat fill (the old behaviour)
 * is what destroyed ANSI31/ANSI37 poché in the PDF fallback.
 */
export function hatchSegmentsForLoop(
  loop: readonly Point2D[],
  pattern: string,
  spacingPaperMm: number,
  angleDeg: number,
): { a: Point2D; b: Point2D }[] {
  if (loop.length < 3 || spacingPaperMm <= 0) return [];
  const angles = pattern === 'ANSI37' ? [angleDeg, angleDeg + 45] : [angleDeg];
  const out: { a: Point2D; b: Point2D }[] = [];
  for (const deg of angles) {
    const r = (deg * Math.PI) / 180;
    const dx = Math.cos(r);
    const dy = Math.sin(r);
    const px = -dy;
    const py = dx;
    let minP = Infinity;
    let maxP = -Infinity;
    for (const p of loop) {
      const along = p.x * px + p.y * py;
      if (along < minP) minP = along;
      if (along > maxP) maxP = along;
    }
    const bbox = (() => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of loop) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
      return { minX, minY, maxX, maxY };
    })();
    const center = { x: (bbox.minX + bbox.maxX) / 2, y: (bbox.minY + bbox.maxY) / 2 };
    const centerProj = center.x * px + center.y * py;
    // Longest possible chord through the loop along this direction, plus margin.
    const chord =
      Math.abs(bbox.maxX - bbox.minX) * Math.abs(dx) +
      Math.abs(bbox.maxY - bbox.minY) * Math.abs(dy) +
      2;
    for (let t = minP; t <= maxP + 1e-9; t += spacingPaperMm) {
      // Anchor the segment on the loop's centre, shifted to this offset, so the
      // segment always spans the loop regardless of where it sits on the sheet.
      const anchorX = center.x + px * (t - centerProj);
      const anchorY = center.y + py * (t - centerProj);
      const a: Point2D = { x: anchorX - dx * chord, y: anchorY - dy * chord };
      const b: Point2D = { x: anchorX + dx * chord, y: anchorY + dy * chord };
      const clipped = clipSegmentToPolygon(a, b, loop);
      if (clipped) out.push({ a: clipped[0]!, b: clipped[1]! });
    }
  }
  return out;
}

/** Renders all sheets of a `ShopDrawingDocument` into a multi-page ISO A3 vector PDF Blob. */
export function renderShopDrawingsVectorPdfBlob(doc: ShopDrawingDocument): Blob {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  const layerWeight = new Map(doc.layers.map((l) => [l.name, Math.max(0.12, (l.lineweightMm100 || 20) / 100)]));

  doc.sheets.forEach((sheet, idx) => {
    if (idx > 0) pdf.addPage('a3', 'landscape');
    drawTitleBlock(pdf, sheet, doc);

    const vpW = sheet.viewport.paperWidth;
    const vpH = sheet.viewport.paperHeight;
    const vpCenterX = sheet.viewport.paperCenter.x;
    // CAD Y goes upward (+Y), PDF Y goes downward from top (297 - y).
    const vpCenterY = sheet.heightMm - sheet.viewport.paperCenter.y;
    const fitDenom = Math.max(
      sheet.scaleDenominator,
      (sheet.modelBounds.maxX - sheet.modelBounds.minX) / Math.max(10, vpW - 12),
      (sheet.modelBounds.maxY - sheet.modelBounds.minY) / Math.max(10, vpH - 12),
    );
    const k = 1 / fitDenom; // paper mm per model mm
    const tx = (mx: number) => vpCenterX + (mx - sheet.viewport.modelCenter.x) * k;
    const ty = (my: number) => vpCenterY - (my - sheet.viewport.modelCenter.y) * k;

    // Light viewport border guide
    pdf.setDrawColor(226, 232, 240);
    pdf.setLineWidth(0.15);
    pdf.rect(vpCenterX - vpW / 2, vpCenterY - vpH / 2, vpW, vpH);

    const visibleSet = new Set(sheet.visibleLayers);
    for (const ent of doc.modelEntities) {
      if (!visibleSet.has(ent.layer) || !entityTouchesSheet(ent, sheet)) continue;
      const col = LAYER_RGB[ent.layer] ?? [15, 23, 42];
      pdf.setDrawColor(col[0], col[1], col[2]);
      pdf.setTextColor(col[0], col[1], col[2]);
      pdf.setLineWidth(layerWeight.get(ent.layer) ?? 0.2);
      const isDashed = ent.layer === 'A-CEIL' || ent.layer === 'A-ELEV-HID';
      const isCenter = ent.layer === 'A-ANNO-SYMB';
      pdf.setLineDashPattern(isDashed ? [1.8, 1.2] : isCenter ? [4.0, 1.0, 0.8, 1.0] : [], 0);

      switch (ent.kind) {
        case 'line': {
          pdf.line(tx(ent.a.x), ty(ent.a.y), tx(ent.b.x), ty(ent.b.y));
          break;
        }
        case 'polyline': {
          if (ent.vertices.length < 2) break;
          const n = ent.vertices.length;
          const end = ent.closed ? n : n - 1;
          for (let i = 0; i < end; i++) {
            const p0 = ent.vertices[i]!;
            const p1 = ent.vertices[(i + 1) % n]!;
            const bulge = p0.bulge ?? 0;
            if (Math.abs(bulge) > 1e-4) {
              const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y);
              if (chord > 1e-3) {
                const theta = 4 * Math.atan(bulge);
                const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
                const mx = (p0.x + p1.x) * 0.5;
                const my = (p0.y + p1.y) * 0.5;
                const ux = (p1.x - p0.x) / chord;
                const uy = (p1.y - p0.y) / chord;
                const h = radius * Math.cos(theta / 2) * (bulge >= 0 ? 1 : -1);
                const cx = mx - uy * h;
                const cy = my + ux * h;
                const a0 = Math.atan2(p0.y - cy, p0.x - cx);
                const steps = 12;
                let prev = p0;
                for (let s = 1; s <= steps; s++) {
                  const ang = a0 + (theta * s) / steps;
                  const nxt = s === steps ? p1 : { x: cx + Math.cos(ang) * radius, y: cy + Math.sin(ang) * radius };
                  pdf.line(tx(prev.x), ty(prev.y), tx(nxt.x), ty(nxt.y));
                  prev = nxt;
                }
                continue;
              }
            }
            pdf.line(tx(p0.x), ty(p0.y), tx(p1.x), ty(p1.y));
          }
          break;
        }
        case 'circle': {
          pdf.circle(tx(ent.center.x), ty(ent.center.y), Math.max(0.25, ent.radius * k), 'S');
          break;
        }
        case 'arc': {
          const steps = 16;
          let a0 = (ent.startAngleDeg * Math.PI) / 180;
          let a1 = (ent.endAngleDeg * Math.PI) / 180;
          if (a1 < a0) a1 += Math.PI * 2;
          for (let s = 0; s < steps; s++) {
            const t0 = a0 + ((a1 - a0) * s) / steps;
            const t1 = a0 + ((a1 - a0) * (s + 1)) / steps;
            pdf.line(
              tx(ent.center.x + Math.cos(t0) * ent.radius),
              ty(ent.center.y + Math.sin(t0) * ent.radius),
              tx(ent.center.x + Math.cos(t1) * ent.radius),
              ty(ent.center.y + Math.sin(t1) * ent.radius),
            );
          }
          break;
        }
        case 'text': {
          const ptSize = Math.max(4.5, Math.min(14, ent.height * k * 2.835));
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(ptSize);
          const align = ent.hAlign === 'center' ? 'center' : ent.hAlign === 'right' ? 'right' : 'left';
          pdf.text(ent.text, tx(ent.position.x), ty(ent.position.y), { align, baseline: ent.vAlign === 'middle' ? 'middle' : 'alphabetic' });
          break;
        }
        case 'dimLinear': {
          const dx = ent.p2.x - ent.p1.x;
          const dy = ent.p2.y - ent.p1.y;
          const len = Math.hypot(dx, dy);
          if (len < 1) break;
          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          const off = (ent.dimLinePoint.x - ent.p1.x) * nx + (ent.dimLinePoint.y - ent.p1.y) * ny;
          const d1 = { x: ent.p1.x + nx * off, y: ent.p1.y + ny * off };
          const d2 = { x: ent.p2.x + nx * off, y: ent.p2.y + ny * off };
          pdf.setLineWidth(0.12);
          pdf.line(tx(ent.p1.x), ty(ent.p1.y), tx(d1.x), ty(d1.y));
          pdf.line(tx(ent.p2.x), ty(ent.p2.y), tx(d2.x), ty(d2.y));
          pdf.line(tx(d1.x), ty(d1.y), tx(d2.x), ty(d2.y));
          const midX = tx((d1.x + d2.x) * 0.5);
          const midY = ty((d1.y + d2.y) * 0.5);
          pdf.setFontSize(5.5);
          pdf.text(ent.textOverride ?? `${Math.round(len)}`, midX, midY - 0.8, { align: 'center' });
          break;
        }
        case 'hatch': {
          if (ent.pattern === 'SOLID') {
            const fillCol: [number, number, number] = col;
            pdf.setFillColor(fillCol[0], fillCol[1], fillCol[2]);
            for (const loop of ent.loops) {
              if (loop.length < 3) continue;
              const start = loop[0]!;
              const segs: [number, number][] = [];
              for (let i = 1; i < loop.length; i++) {
                segs.push([tx(loop[i]!.x) - tx(loop[i - 1]!.x), ty(loop[i]!.y) - ty(loop[i - 1]!.y)]);
              }
              pdf.lines(segs, tx(start.x), ty(start.y), [1, 1], 'F', true);
            }
            break;
          }
          // Pattern hatches are drawn as clipped real lines: jsPDF has no
          // pattern fills, and a flat grey fill destroys ANSI31/ANSI37 poché.
          const spacingPaperMm = Math.max(3.175 * (ent.patternScale ?? 12) * k, 1.0);
          const angleDeg = ent.patternAngleDeg ?? 45;
          pdf.setDrawColor(100, 116, 139);
          pdf.setLineWidth(0.1);
          pdf.setLineDashPattern([], 0);
          for (const loop of ent.loops) {
            if (loop.length < 3) continue;
            const paperLoop = loop.map((p) => ({ x: tx(p.x), y: ty(p.y) }));
            const segs = hatchSegmentsForLoop(paperLoop, ent.pattern, spacingPaperMm, angleDeg);
            for (const s of segs) pdf.line(s.a.x, s.a.y, s.b.x, s.b.y);
          }
          break;
        }
        case 'insert': {
          pdf.circle(tx(ent.position.x), ty(ent.position.y), 1.4, 'S');
          break;
        }
      }
    }
    pdf.setLineDashPattern([], 0);
  });

  return pdf.output('blob');
}

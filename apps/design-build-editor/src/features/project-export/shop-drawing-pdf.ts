// apps/design-build-editor/src/features/project-export/shop-drawing-pdf.ts
// Pure-vector ISO A3 (420 x 297 mm) architectural & workshop shop-drawing PDF plotter
// powered by jsPDF. Renders every sheet of a `ShopDrawingDocument` using scaled vector
// geometry, concave-safe clipped ANSI31/ANSI37 hatches, rotated architectural dimensions
// with 45-degree ticks, ISO zone grid markings, optional Sculta 3/4 isometric studio
// insets on J-10x sheets, and a full-height right-hand Architectural Side Title Block
// carrying Company Logo, Client Logo, Stakeholders, Revisions, Scale Bar & Legend.

import { jsPDF } from 'jspdf';
import type { CadEntity, CadSheetSpec, Point2D, ShopDrawingDocument } from 'design-build-export-services';

const LAYER_RGB: Record<string, [number, number, number]> = {
  'A-WALL': [15, 23, 42],
  'A-WALL-PATT': [148, 163, 184],
  'A-WALL-GLAZ': [2, 132, 199],
  'A-WALL-CLAD': [120, 82, 54],
  'A-WALL-DECOR': [147, 51, 234],
  'A-DOOR': [22, 163, 74],
  'A-WIND': [37, 99, 235],
  'A-COLS': [220, 38, 38],
  'A-SLAB': [100, 116, 139],
  'A-CEIL': [124, 58, 237],
  'A-FURN': [180, 83, 9],
  'A-MILL': [147, 51, 234],
  'A-MILL-DETL': [126, 34, 206],
  'A-MILL-HID': [148, 163, 184],
  'A-MILL-CUT': [15, 23, 42],
  'A-MILL-PART': [3, 105, 161],
  'A-ELEV-VIS': [15, 23, 42],
  'A-ELEV-HID': [148, 163, 184],
  'A-SECT-CUT': [15, 23, 42],
  'A-SECT-PATT': [100, 116, 139],
  'A-ANNO-DIMS': [190, 18, 60],
  'A-ANNO-TAGS': [3, 105, 161],
  'A-ANNO-SYMB': [13, 148, 136],
};

// Deep architectural slate-navy for title block header/footer bars (kept distinct from
// #0f172a [15,23,42] which is reserved strictly for the graphic scale bar segments).
const TB_NAVY: [number, number, number] = [17, 34, 56];
const TB_SLATE: [number, number, number] = [71, 85, 105];
const TB_MUTED: [number, number, number] = [100, 116, 139];
const TB_BORDER: [number, number, number] = [148, 163, 184];
const TB_HAIRLINE: [number, number, number] = [203, 213, 225];
const TB_SOFT: [number, number, number] = [248, 250, 252];
const TB_TINT: [number, number, number] = [241, 245, 249];

function parseHexRgb(hex: string | undefined, fallback: [number, number, number] = [37, 99, 235]): [number, number, number] {
  if (!hex) return fallback;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function decodeBase64Prefix(b64: string, maxBytes = 65536): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const charsNeeded = Math.min(clean.length, Math.ceil((maxBytes * 4) / 3) + 4);
  const slice = clean.slice(0, charsNeeded - (charsNeeded % 4));
  if (typeof Buffer !== 'undefined') {
    return Uint8Array.from(Buffer.from(slice, 'base64'));
  }
  const bin = atob(slice);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Pure-TS PNG/JPEG pixel dimension reader that works identically in Browser and Node.js
 * so company & client logos always preserve exact aspect ratios inside jsPDF title blocks.
 */
function readImageDataUrlMeta(
  dataUrl: string | undefined,
  explicitW?: number,
  explicitH?: number,
): { format: 'PNG' | 'JPEG'; width: number; height: number } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = /^data:image\/(png|jpeg|jpg);base64,(.+)$/i.exec(dataUrl.trim());
  if (!m) return null;
  const format: 'PNG' | 'JPEG' = m[1]!.toLowerCase() === 'png' ? 'PNG' : 'JPEG';
  if (explicitW && explicitW > 0 && explicitH && explicitH > 0) {
    return { format, width: explicitW, height: explicitH };
  }
  try {
    const bytes = decodeBase64Prefix(m[2]!, 65536);
    if (format === 'PNG' && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
      const w = ((bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!) >>> 0;
      const h = ((bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!) >>> 0;
      if (w > 0 && h > 0) return { format, width: w, height: h };
    } else if (format === 'JPEG' && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = bytes[i + 1]!;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          const h = (bytes[i + 5]! << 8) | bytes[i + 6]!;
          const w = (bytes[i + 7]! << 8) | bytes[i + 8]!;
          if (w > 0 && h > 0) return { format, width: w, height: h };
          break;
        }
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = (bytes[i + 2]! << 8) | bytes[i + 3]!;
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
  } catch {
    // fallback aspect ratio below
  }
  return { format, width: 320, height: 110 };
}

function fitContain(
  srcW: number,
  srcH: number,
  box: { x: number; y: number; w: number; h: number },
  alignX: 'left' | 'center' = 'center',
): { x: number; y: number; w: number; h: number } {
  const s = Math.min(box.w / Math.max(1, srcW), box.h / Math.max(1, srcH));
  const rw = srcW * s;
  const rh = srcH * s;
  const rx = alignX === 'left' ? box.x : box.x + (box.w - rw) / 2;
  const ry = box.y + (box.h - rh) / 2;
  return { x: rx, y: ry, w: rw, h: rh };
}

function clipText(v: string | undefined, max: number, fallback = '—'): string {
  const s = (v || '').replace(/\s+/g, ' ').trim();
  if (!s) return fallback;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Clips text accurately to an exact millimeter box width using jsPDF's font metrics. */
function fitToWidth(pdf: jsPDF, v: string | undefined, maxMm: number, fallback = '—'): string {
  const s = (v || '').replace(/\s+/g, ' ').trim();
  if (!s) return fallback;
  if (pdf.getTextWidth(s) <= maxMm) return s;
  let out = s;
  while (out.length > 3 && pdf.getTextWidth(`${out}…`) > maxMm) {
    out = out.slice(0, -1).trimEnd();
  }
  return `${out}…`;
}

function initialsOf(name: string | undefined, fallback = 'DB'): string {
  const words = (name || '')
    .trim()
    .split(/\s+/)
    .filter((w) => w && !/^(eng|dr|mr|mrs|ms|arch)\.?$/i.test(w));
  if (!words.length) return fallback;
  const init = words
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');
  return init || fallback;
}

/** Draws the ISO A3 outer/inner frame and architectural zone reference ticks (1–6, A–D). */
function drawSheetFrame(pdf: jsPDF): void {
  pdf.setLineDashPattern([], 0);
  // Outer neatline border (8..412, 8..289)
  pdf.setDrawColor(148, 163, 184);
  pdf.setLineWidth(0.22);
  pdf.rect(8, 8, 404, 281);

  // Inner heavy architectural border (12..408, 12..285)
  pdf.setDrawColor(...TB_NAVY);
  pdf.setLineWidth(0.55);
  pdf.rect(12, 12, 396, 273);

  // Zone grid ticks & indices inside the 4 mm frame band
  pdf.setDrawColor(148, 163, 184);
  pdf.setLineWidth(0.16);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(4.6);
  pdf.setTextColor(...TB_MUTED);

  const cols = 6;
  const colW = 396 / cols;
  for (let i = 0; i < cols; i++) {
    const cx = 12 + (i + 0.5) * colW;
    pdf.text(String(i + 1), cx, 10.7, { align: 'center' });
    pdf.text(String(i + 1), cx, 287.7, { align: 'center' });
    if (i > 0) {
      const tx = 12 + i * colW;
      pdf.line(tx, 8, tx, 12);
      pdf.line(tx, 285, tx, 289);
    }
  }
  const rows = ['A', 'B', 'C', 'D'];
  const rowH = 273 / rows.length;
  for (let i = 0; i < rows.length; i++) {
    const cy = 12 + (i + 0.5) * rowH;
    pdf.text(rows[i]!, 10.0, cy + 0.8, { align: 'center' });
    pdf.text(rows[i]!, 410.0, cy + 0.8, { align: 'center' });
    if (i > 0) {
      const ty = 12 + i * rowH;
      pdf.line(8, ty, 12, ty);
      pdf.line(408, ty, 412, ty);
    }
  }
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
 * Clips a segment against ANY simple polygon (convex OR concave — e.g. L-shaped
 * booths, curved wall arcs, notched joinery panels) via exact even-odd ray-edge
 * intersections. Returns all interior spans.
 */
export function clipSegmentToPolygonMulti(
  p0: Point2D,
  p1: Point2D,
  poly: readonly Point2D[],
): [Point2D, Point2D][] {
  if (poly.length < 3) return [];
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return [];

  const ts: number[] = [];
  const eps = 1e-9;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]!;
    const b = poly[i]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-12) continue;
    const rx = a.x - p0.x;
    const ry = a.y - p0.y;
    const t = (rx * ey - ry * ex) / denom;
    const u = (rx * dy - ry * dx) / denom;
    if (t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps) {
      ts.push(Math.max(0, Math.min(1, t)));
    }
  }
  ts.push(0, 1);
  ts.sort((a, b) => a - b);

  const uniq: number[] = [];
  for (const t of ts) {
    if (!uniq.length || t - uniq[uniq.length - 1]! > 1e-7) uniq.push(t);
  }

  const pointInPoly = (pt: Point2D): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i]!.x, yi = poly[i]!.y;
      const xj = poly[j]!.x, yj = poly[j]!.y;
      if ((yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi || 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };

  const out: [Point2D, Point2D][] = [];
  for (let k = 0; k + 1 < uniq.length; k++) {
    const t0 = uniq[k]!;
    const t1 = uniq[k + 1]!;
    if (t1 - t0 < 1e-7) continue;
    const tm = (t0 + t1) * 0.5;
    const mid: Point2D = { x: p0.x + dx * tm, y: p0.y + dy * tm };
    if (pointInPoly(mid)) {
      const a: Point2D = { x: p0.x + dx * t0, y: p0.y + dy * t0 };
      const b: Point2D = { x: p0.x + dx * t1, y: p0.y + dy * t1 };
      if (out.length > 0) {
        const prev = out[out.length - 1]!;
        if (Math.hypot(prev[1].x - a.x, prev[1].y - a.y) < 1e-5) {
          prev[1] = b;
          continue;
        }
      }
      out.push([a, b]);
    }
  }
  return out;
}

/**
 * Clips a segment to a polygon (backwards-compatible single-span helper; returns
 * the first clipped span, or null when it misses).
 */
export function clipSegmentToPolygon(p0: Point2D, p1: Point2D, poly: readonly Point2D[]): [Point2D, Point2D] | null {
  const spans = clipSegmentToPolygonMulti(p0, p1, poly);
  return spans.length > 0 ? spans[0]! : null;
}

/**
 * Rasterises a pattern hatch into real line segments clipped to the loop
 * (supports both convex and concave loops).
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
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of loop) {
      const along = p.x * px + p.y * py;
      if (along < minP) minP = along;
      if (along > maxP) maxP = along;
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    const centerProj = center.x * px + center.y * py;
    const chord =
      Math.abs(maxX - minX) * Math.abs(dx) +
      Math.abs(maxY - minY) * Math.abs(dy) +
      2;
    for (let t = minP + spacingPaperMm * 0.5; t < maxP - 1e-9; t += spacingPaperMm) {
      const anchorX = center.x + px * (t - centerProj);
      const anchorY = center.y + py * (t - centerProj);
      const a: Point2D = { x: anchorX - dx * chord, y: anchorY - dy * chord };
      const b: Point2D = { x: anchorX + dx * chord, y: anchorY + dy * chord };
      for (const span of clipSegmentToPolygonMulti(a, b, loop)) {
        out.push({ a: span[0], b: span[1] });
      }
    }
  }
  return out;
}

function entityInSheetBounds(e: CadEntity, b: CadSheetSpec['modelBounds']): boolean {
  switch (e.kind) {
    case 'line':
      return insideBounds(e.a, b, 1) || insideBounds(e.b, b, 1);
    case 'polyline':
      return e.vertices.some((v) => insideBounds(v, b, 1));
    case 'arc':
    case 'circle':
      return insideBounds(e.center, b, e.radius + 1);
    case 'text':
    case 'insert':
      return insideBounds(e.position, b);
    case 'hatch':
      return e.loops.some((l) => l.some((p) => insideBounds(p, b, 1)));
    case 'dimLinear':
      return insideBounds(e.p1, b) || insideBounds(e.p2, b);
  }
}

interface SheetStats {
  walls: number;
  columns: number;
  furniture: number;
  openings: number;
  dimensions: number;
  entities: number;
}

function computeSheetStats(doc: ShopDrawingDocument, sheet: CadSheetSpec): SheetStats {
  const s: SheetStats = { walls: 0, columns: 0, furniture: 0, openings: 0, dimensions: 0, entities: 0 };
  for (const e of doc.modelEntities) {
    if (!sheet.visibleLayers.includes(e.layer)) continue;
    if (!entityInSheetBounds(e, sheet.modelBounds)) continue;
    s.entities++;
    if (e.kind === 'polyline' && e.closed) {
      if (/^A-WALL/.test(e.layer)) s.walls++;
      else if (e.layer === 'A-COLS') s.columns++;
      else if (e.layer === 'A-FURN' || e.layer === 'A-MILL') s.furniture++;
    } else if (e.kind === 'circle' && (e.layer === 'A-FURN' || e.layer === 'A-MILL')) {
      s.furniture++;
    } else if (e.kind === 'dimLinear') {
      s.dimensions++;
    } else if (e.kind === 'text' && /^(?:DR|WN|D|W)-/.test(e.text)) {
      s.openings++;
    }
  }
  if (typeof sheet.sheetMeta?.ffePieceCount === 'number') {
    s.furniture = sheet.sheetMeta.ffePieceCount;
  }
  return s;
}

/** Draws a crisp architectural North Arrow compass emblem inside the side title block on Plan sheets. */
function drawNorthArrow(pdf: jsPDF, cx: number, cy: number, r = 6.2): void {
  pdf.setDrawColor(...TB_NAVY);
  pdf.setLineWidth(0.28);
  pdf.circle(cx, cy, r, 'S');
  // Crosshairs
  pdf.setDrawColor(...TB_HAIRLINE);
  pdf.setLineWidth(0.14);
  pdf.line(cx - r - 1.2, cy, cx + r + 1.2, cy);
  pdf.line(cx, cy + 1.5, cx, cy + r + 1.2);

  // Left dark half of north pointer
  pdf.setFillColor(...TB_NAVY);
  pdf.triangle(cx, cy - r + 0.6, cx - 2.3, cy + 2.2, cx, cy + 0.8, 'F');
  // Right outlined half
  pdf.setDrawColor(...TB_NAVY);
  pdf.setLineWidth(0.22);
  pdf.triangle(cx, cy - r + 0.6, cx + 2.3, cy + 2.2, cx, cy + 0.8, 'S');

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(5.2);
  pdf.setTextColor(...TB_NAVY);
  pdf.text('N', cx, cy - r - 1.2, { align: 'center' });
}

/**
 * Full-height ISO A3 Architectural Right-Hand Side Title Block (x = 316..408, y = 12..285).
 * Houses:
 *   1. Company Logo & Studio Identity
 *   2. Client Logo & Employer Identity
 *   3. Project Name, Project/Tender No., Location / Zone
 *   4. Stakeholders & Sign-Off Grid (Contractor, Consultant, PM, Site Eng, Drawn By, Checked By)
 *   5. Drawing Status & Issue Date Strip
 *   6. Context-Aware Sheet Data (+ North Arrow on Plans, Fabrication Verification on Joinery)
 *   7. Metric Graphic Scale Bar
 *   8. 3D Isometric Preview Inset (when present) OR 2-Column Architectural Vector Legend
 *   9. General Notes
 *  10. Revision History Log
 *  11. Drawing Title & Discipline Badge
 *  12. Sheet Control Strip (Scale @ A3, Paper, Sheet X of Y)
 *  13. Executive Corner Drawing Number & Revision Footer
 */
function drawSideTitleBlock(pdf: jsPDF, sheet: CadSheetSpec, doc: ShopDrawingDocument): void {
  const { meta } = doc;
  const accent = parseHexRgb(meta.accentColor, [37, 99, 235]);
  const x0 = 316;
  const x1 = 408;
  const W = x1 - x0; // 92 mm
  const midX = x0 + W / 2; // 362

  const hRule = (y: number, weight = 0.2, color: [number, number, number] = TB_BORDER) => {
    pdf.setDrawColor(...color);
    pdf.setLineWidth(weight);
    pdf.line(x0, y, x1, y);
  };
  const vRule = (x: number, ya: number, yb: number, weight = 0.16, color: [number, number, number] = TB_HAIRLINE) => {
    pdf.setDrawColor(...color);
    pdf.setLineWidth(weight);
    pdf.line(x, ya, x, yb);
  };
  const microLabel = (txt: string, x: number, y: number) => {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(4.2);
    pdf.setTextColor(...TB_MUTED);
    pdf.text(txt, x, y);
  };

  pdf.setLineDashPattern([], 0);
  // Opaque white canvas for the full right-hand side title block
  pdf.setFillColor(255, 255, 255);
  pdf.rect(x0, 12, W, 273, 'F');
  // Bold vertical separator dividing viewport from title block
  pdf.setDrawColor(...TB_NAVY);
  pdf.setLineWidth(0.55);
  pdf.line(x0, 12, x0, 285);

  // ------------------------------------------------------------------ 0. Crown Accent Bar (12.0 .. 14.5)
  pdf.setFillColor(...TB_NAVY);
  pdf.rect(x0, 12, W * 0.68, 2.5, 'F');
  pdf.setFillColor(...accent);
  pdf.rect(x0 + W * 0.68, 12, W * 0.32, 2.5, 'F');

  // ------------------------------------------------------------------ 1. Company / Studio Bay (14.5 .. 36.0)
  microLabel('DESIGN & BUILD / PREPARED BY', x0 + 3, 17.2);
  const compImgMeta = readImageDataUrlMeta(meta.companyLogo, meta.companyLogoWidth, meta.companyLogoHeight);
  if (compImgMeta && meta.companyLogo) {
    const fitted = fitContain(compImgMeta.width, compImgMeta.height, { x: x0 + 4, y: 18.0, w: W - 8, h: 12.6 }, 'center');
    if (meta.companyLogoIsLight) {
      pdf.setFillColor(...TB_NAVY);
      pdf.roundedRect(fitted.x - 2, fitted.y - 0.9, fitted.w + 4, fitted.h + 1.8, 1.4, 1.4, 'F');
    }
    try {
      pdf.addImage(meta.companyLogo, compImgMeta.format, fitted.x, fitted.y, fitted.w, fitted.h);
    } catch {
      // ignore corrupted image bytes cleanly
    }
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(5.3);
    pdf.setTextColor(...TB_NAVY);
    const footLine = [meta.company, meta.companyWebsite || ''].filter(Boolean).join('  ·  ');
    pdf.text(fitToWidth(pdf, footLine, W - 6), x0 + W / 2, 34.4, { align: 'center' });
  } else {
    // Crisp typographic architectural lockup with monogram when no logo is uploaded
    pdf.setFillColor(...TB_NAVY);
    pdf.roundedRect(x0 + 3.5, 20.5, 9.5, 9.5, 1.5, 1.5, 'F');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7.2);
    pdf.setTextColor(255, 255, 255);
    pdf.text(initialsOf(meta.company, 'DB'), x0 + 8.25, 26.5, { align: 'center' });

    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.4);
    pdf.setTextColor(...TB_NAVY);
    pdf.text(clipText(meta.company, 28), x0 + 15.2, 25.0);
    if (meta.companyWebsite) {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(5.4);
      pdf.setTextColor(...TB_SLATE);
      pdf.text(clipText(meta.companyWebsite, 38), x0 + 15.2, 29.4);
    } else {
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(5.0);
      pdf.setTextColor(...TB_MUTED);
      pdf.text('Architecture · Interior Fit-Out · Bespoke Joinery', x0 + 15.2, 29.4);
    }
  }
  hRule(36.0, 0.22, TB_BORDER);

  // ------------------------------------------------------------------ 2. Client / Employer Bay (36.0 .. 56.0)
  microLabel('CLIENT / EMPLOYER', x0 + 3, 38.8);
  const clientImgMeta = readImageDataUrlMeta(meta.clientLogo, meta.clientLogoWidth, meta.clientLogoHeight);
  if (clientImgMeta && meta.clientLogo) {
    const fitted = fitContain(clientImgMeta.width, clientImgMeta.height, { x: x0 + 4, y: 39.6, w: W - 8, h: 11.6 }, 'center');
    try {
      pdf.addImage(meta.clientLogo, clientImgMeta.format, fitted.x, fitted.y, fitted.w, fitted.h);
    } catch {
      // ignore malformed image cleanly
    }
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(5.3);
    pdf.setTextColor(...TB_SLATE);
    pdf.text(fitToWidth(pdf, meta.clientName, W - 6), x0 + W / 2, 54.4, { align: 'center' });
  } else {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.0);
    pdf.setTextColor(...TB_NAVY);
    const clientLines = pdf.splitTextToSize(clipText(meta.clientName, 60), W - 7).slice(0, 2);
    pdf.text(clientLines, x0 + 3, 46.5);
  }
  hRule(56.0, 0.28, TB_NAVY);

  // ------------------------------------------------------------------ 3. Project Details (56.0 .. 76.5)
  pdf.setFillColor(...TB_SOFT);
  pdf.rect(x0 + 0.3, 56.2, W - 0.6, 20.1, 'F');
  microLabel('PROJECT', x0 + 3, 59.1);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.5);
  pdf.setTextColor(...TB_NAVY);
  const projLines = pdf.splitTextToSize(meta.projectName, W - 6).slice(0, 2);
  pdf.text(projLines, x0 + 3, 63.0);

  hRule(68.6, 0.16, TB_HAIRLINE);
  const locSplitX = x0 + 34;
  vRule(locSplitX, 68.6, 76.5);
  microLabel('PROJECT NO.', x0 + 3, 71.3);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(5.5);
  pdf.setTextColor(...TB_NAVY);
  pdf.text(fitToWidth(pdf, meta.projectNumber, 29), x0 + 3, 74.8);

  microLabel('LOCATION / ZONE', locSplitX + 2.5, 71.3);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(5.3);
  pdf.setTextColor(...TB_NAVY);
  pdf.text(fitToWidth(pdf, meta.locationZone, x1 - locSplitX - 5), locSplitX + 2.5, 74.8);
  hRule(76.5, 0.24, TB_BORDER);

  // ------------------------------------------------------------------ 4. Stakeholders & Sign-off Grid (76.5 .. 101.5)
  const row1Y = 76.5;
  const row2Y = 84.8;
  const row3Y = 93.2;
  const rowEnd = 101.5;
  hRule(row2Y, 0.15, TB_HAIRLINE);
  hRule(row3Y, 0.15, TB_HAIRLINE);
  vRule(midX, row1Y, rowEnd);

  const cellField = (lbl: string, val: string, cx: number, cy: number) => {
    microLabel(lbl, cx + 2.6, cy + 2.7);
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(5.2);
    pdf.setTextColor(...TB_NAVY);
    pdf.text(fitToWidth(pdf, val, W / 2 - 5.2), cx + 2.6, cy + 6.4);
  };

  const contractorDisplay = meta.includeContractor === false ? '—' : (meta.contractor || meta.company);
  const consultantDisplay = meta.includeConsultant === false ? '—' : meta.consultant;
  cellField('MAIN CONTRACTOR', contractorDisplay, x0, row1Y);
  cellField('CONSULTANT', consultantDisplay, midX, row1Y);
  cellField('PROJECT MANAGER', meta.projectManager || '—', x0, row2Y);
  cellField('SITE ENGINEER', meta.siteEngineer || '—', midX, row2Y);
  cellField('DRAWN / ORIGINATED BY', meta.originatorName || '—', x0, row3Y);
  cellField('CHECKED / APPROVED BY', meta.clientRepName || '—', midX, row3Y);
  hRule(rowEnd, 0.24, TB_BORDER);

  // ------------------------------------------------------------------ 5. Status & Issue Date Bar (101.5 .. 108.5)
  pdf.setFillColor(239, 246, 255);
  pdf.rect(x0 + 0.3, 101.7, W - 0.6, 6.6, 'F');
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(4.6);
  pdf.setTextColor(...TB_SLATE);
  pdf.text('STATUS:', x0 + 3, 105.9);
  pdf.setFontSize(5.5);
  pdf.setTextColor(...accent);
  pdf.text(clipText(meta.issueStatus || 'FOR APPROVAL', 20), x0 + 16, 105.9);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(5.1);
  pdf.setTextColor(...TB_NAVY);
  pdf.text(`DATE: ${meta.date}`, x1 - 3, 105.9, { align: 'right' });
  hRule(108.5, 0.24, TB_NAVY);

  // ------------------------------------------------------------------ 6. Sheet Data + North Arrow (108.5 .. 136.5)
  const stats = computeSheetStats(doc, sheet);
  const spanX = Math.max(0, sheet.modelBounds.maxX - sheet.modelBounds.minX) / 1000;
  const spanY = Math.max(0, sheet.modelBounds.maxY - sheet.modelBounds.minY) / 1000;
  const isPlanSheet = sheet.discipline === 'Architectural' || sheet.discipline === 'FF&E' || sheet.discipline === 'RCP';
  const isJoinerySheet = sheet.discipline === 'Joinery';
  const isRcpSheet = sheet.discipline === 'RCP';

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(5.5);
  pdf.setTextColor(...TB_NAVY);
  pdf.text('SHEET DATA', x0 + 3, 112.5);
  pdf.setDrawColor(...TB_HAIRLINE);
  pdf.setLineWidth(0.15);
  pdf.line(x0 + 3, 113.8, x1 - 3, 113.8);

  const statRightX = isPlanSheet ? x1 - 24 : x1 - 3;
  const clashCount = sheet.sheetMeta?.clashCount ?? 0;
  const warningCount = sheet.sheetMeta?.warningCount ?? 0;
  const clashLabel =
    clashCount > 0
      ? `${clashCount} CLASH(ES)`
      : sheet.sheetMeta?.verified === true
        ? 'VERIFIED · PASS'
        : warningCount > 0
          ? `REVIEW REQ (${warningCount}W)`
          : 'REVIEW REQUIRED';
  const dataRows: [string, string][] = isJoinerySheet
    ? [
        ['SCALE', `1:${sheet.scaleDenominator} @ A3`],
        ['EXTENT', `${spanX.toFixed(2)} × ${spanY.toFixed(2)} m`],
        ['DIMENSIONS', String(stats.dimensions)],
        ['ASSEMBLIES', String(doc.summary.joineryDetails)],
        ['FAB PARTS', String(doc.summary.fabricationParts ?? 0)],
        ['CLASH CHECK', clashLabel],
      ]
    : isRcpSheet
      ? [
          ['SCALE', `1:${sheet.scaleDenominator}`],
          ['EXTENT', `${spanX.toFixed(2)} × ${spanY.toFixed(2)} m`],
          ['NET CEILING', sheet.sheetMeta?.netFloorAreaM2 ? `${sheet.sheetMeta.netFloorAreaM2.toFixed(1)} m²` : '—'],
          ['SOFFIT LEVEL', `+${sheet.sheetMeta?.soffitMm ?? 3000} mm`],
          ['LIGHT POINTS', String(sheet.sheetMeta?.lightPointCount ?? 0)],
          ['ROOMS', String(sheet.sheetMeta?.roomCount ?? 0)],
        ]
      : [
          ['SCALE', `1:${sheet.scaleDenominator}`],
          [
            sheet.sheetMeta?.netFloorAreaM2 ? 'NET FLOOR' : 'EXTENT',
            sheet.sheetMeta?.netFloorAreaM2
              ? `${sheet.sheetMeta.netFloorAreaM2.toFixed(1)} m² (${sheet.sheetMeta.roomCount ?? 1} rms)`
              : `${spanX.toFixed(2)} × ${spanY.toFixed(2)} m`,
          ],
          ['WALLS / COLS', `${stats.walls} / ${stats.columns}`],
          ['OPENING TAGS', String(stats.openings)],
          ['FF&E PIECES', String(stats.furniture)],
          ['DIMENSIONS', String(stats.dimensions)],
        ];

  let sy = 117.3;
  pdf.setFontSize(5.0);
  for (const [label, value] of dataRows) {
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(...TB_SLATE);
    pdf.text(label, x0 + 3, sy);
    pdf.setFont('helvetica', 'bold');
    if (label === 'CLASH CHECK' && (value.includes('PASS') || value.includes('READY'))) {
      pdf.setTextColor(22, 163, 74);
    } else if (label === 'CLASH CHECK' && value.includes('CLASH(ES)')) {
      pdf.setTextColor(220, 38, 38);
    } else if (label === 'CLASH CHECK' && value.includes('REVIEW')) {
      pdf.setTextColor(217, 119, 6);
    } else {
      pdf.setTextColor(...TB_NAVY);
    }
    pdf.text(value, statRightX, sy, { align: 'right' });
    sy += 3.5;
  }

  if (isPlanSheet) {
    vRule(x1 - 21.5, 114.8, 135.2, 0.14, TB_HAIRLINE);
    drawNorthArrow(pdf, x1 - 10.8, 125.8, 5.8);
  }
  hRule(136.5, 0.2, TB_BORDER);

  // ------------------------------------------------------------------ 7. Graphic Scale Bar (136.5 .. 149.5)
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(5.3);
  pdf.setTextColor(...TB_NAVY);
  pdf.text('SCALE BAR', x0 + 3, 140.2);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(4.8);
  pdf.setTextColor(...TB_SLATE);
  pdf.text(`1:${sheet.scaleDenominator} @ A3`, x1 - 3, 140.2, { align: 'right' });

  const scaleMmPerMetre = 1000 / Math.max(1, sheet.scaleDenominator);
  const niceSegs = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50];
  const segM = [...niceSegs].reverse().find((m) => scaleMmPerMetre * m <= 14) ?? niceSegs[0]!;
  const segW = scaleMmPerMetre * segM;
  const segs = Math.max(2, Math.min(6, Math.floor((W - 12) / Math.max(1, segW))));
  const barW = segW * segs;
  const bx = x0 + 4;
  const barY = 142.0;
  for (let i = 0; i < segs; i++) {
    // Keep exact [15, 23, 42] fill on alternating scale-bar segments (each segment <= 14mm < 60pt)
    pdf.setFillColor(i % 2 === 0 ? 15 : 255, i % 2 === 0 ? 23 : 255, i % 2 === 0 ? 42 : 255);
    pdf.rect(bx + i * segW, barY, segW, 2.2, 'F');
  }
  pdf.setDrawColor(15, 23, 42);
  pdf.setLineWidth(0.16);
  pdf.rect(bx, barY, barW, 2.2);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(4.6);
  pdf.setTextColor(...TB_SLATE);
  for (let i = 0; i <= segs; i++) {
    pdf.text(`${+(i * segM).toFixed(2)}`, bx + i * segW, barY + 5.0, { align: 'center' });
  }
  pdf.text('m', bx + barW + 1.5, barY + 5.0, { align: 'left' });
  hRule(149.5, 0.2, TB_BORDER);

  // ------------------------------------------------------------------ 8. 3D Isometric Preview OR 2-Column Legend (149.5 .. 197.5)
  const previewUrl = sheet.sheetMeta?.previewPngDataUrl;
  const previewMeta = readImageDataUrlMeta(previewUrl);
  if (previewMeta && previewUrl) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(5.3);
    pdf.setTextColor(...TB_NAVY);
    pdf.text('3D ISOMETRIC VIEW', x0 + 3, 153.2);
    const box = fitContain(previewMeta.width, previewMeta.height, { x: x0 + 3.5, y: 154.8, w: W - 7, h: 40.5 }, 'center');
    try {
      pdf.addImage(previewUrl, previewMeta.format, box.x, box.y, box.w, box.h);
      pdf.setDrawColor(...TB_HAIRLINE);
      pdf.setLineWidth(0.15);
      pdf.rect(x0 + 3.5, 154.8, W - 7, 40.5);
    } catch {
      // ignore malformed image cleanly
    }
  } else {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(5.3);
    pdf.setTextColor(...TB_NAVY);
    pdf.text('LEGEND', x0 + 3, 153.2);
    pdf.setDrawColor(...TB_HAIRLINE);
    pdf.setLineWidth(0.14);
    pdf.line(x0 + 3, 154.4, x1 - 3, 154.4);

    const drawLegendCell = (cx: number, cy: number, drawIcon: () => void, label: string) => {
      pdf.setLineDashPattern([], 0);
      drawIcon();
      pdf.setLineDashPattern([], 0);
      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(4.7);
      pdf.setTextColor(30, 41, 59);
      pdf.text(label, cx + 11.5, cy + 0.8);
    };

    const c1 = x0 + 3.2;
    const c2 = midX + 1.5;
    const ly = [159.5, 169.0, 178.5, 188.0];

    // Row 1 Col 1: Cut Wall ANSI31 Poché
    drawLegendCell(
      c1,
      ly[0]!,
      () => {
        const lw = 9.5;
        const loop = [
          { x: c1, y: ly[0]! - 2.6 },
          { x: c1 + lw, y: ly[0]! - 2.6 },
          { x: c1 + lw, y: ly[0]! + 1.2 },
          { x: c1, y: ly[0]! + 1.2 },
        ];
        pdf.setDrawColor(100, 116, 139);
        pdf.setLineWidth(0.09);
        for (const s of hatchSegmentsForLoop(loop, 'ANSI31', 0.95, 45)) pdf.line(s.a.x, s.a.y, s.b.x, s.b.y);
        pdf.setDrawColor(15, 23, 42);
        pdf.setLineWidth(0.4);
        pdf.rect(c1, ly[0]! - 2.6, lw, 3.8);
      },
      'Cut wall poché',
    );
    // Row 1 Col 2: Custom Joinery (#e8f0fb -> 0.91 0.94 0.98 rg)
    drawLegendCell(
      c2,
      ly[0]!,
      () => {
        pdf.setFillColor(232, 240, 251);
        pdf.setDrawColor(147, 51, 234);
        pdf.setLineWidth(0.24);
        pdf.rect(c2, ly[0]! - 2.6, 9.5, 3.8, 'F');
        pdf.rect(c2, ly[0]! - 2.6, 9.5, 3.8);
        pdf.setFillColor(255, 255, 255);
      },
      'Custom joinery',
    );

    // Row 2 Col 1: Glazing / Window
    drawLegendCell(
      c1,
      ly[1]!,
      () => {
        pdf.setDrawColor(2, 132, 199);
        pdf.setLineWidth(0.45);
        pdf.line(c1, ly[1]! - 1.6, c1 + 9.5, ly[1]! - 1.6);
        pdf.setLineWidth(0.16);
        pdf.line(c1, ly[1]! - 0.5, c1 + 9.5, ly[1]! - 0.5);
        pdf.line(c1, ly[1]! + 0.6, c1 + 9.5, ly[1]! + 0.6);
      },
      'Glazing / glass',
    );
    // Row 2 Col 2: Furniture FF&E (#fcf5ea -> 0.99 0.96 0.92 rg)
    drawLegendCell(
      c2,
      ly[1]!,
      () => {
        pdf.setFillColor(252, 245, 234);
        pdf.setDrawColor(180, 83, 9);
        pdf.setLineWidth(0.24);
        pdf.rect(c2, ly[1]! - 2.6, 9.5, 3.8, 'F');
        pdf.rect(c2, ly[1]! - 2.6, 9.5, 3.8);
        pdf.setFillColor(255, 255, 255);
      },
      'FF&E furniture',
    );

    // Row 3 Col 1: Door Leaf & Swing
    drawLegendCell(
      c1,
      ly[2]!,
      () => {
        const cx = c1 + 2.5;
        const cy = ly[2]! - 1.8;
        const r = 3.2;
        let prev = { x: cx, y: cy };
        pdf.setDrawColor(22, 163, 74);
        pdf.setLineWidth(0.26);
        for (let i = 1; i <= 8; i++) {
          const a = -Math.PI / 2 + ((Math.PI / 2) * i) / 8;
          const p = { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
          pdf.line(prev.x, prev.y, p.x, p.y);
          prev = p;
        }
        pdf.setLineWidth(0.38);
        pdf.line(cx, cy, cx, cy + r);
      },
      'Door swing',
    );
    // Row 3 Col 2: Section Marker
    drawLegendCell(
      c2,
      ly[2]!,
      () => {
        pdf.setDrawColor(13, 148, 136);
        pdf.setLineWidth(0.24);
        pdf.circle(c2 + 4.8, ly[2]! - 0.8, 1.8, 'S');
        pdf.line(c2 + 3.0, ly[2]! - 0.8, c2 + 4.8, ly[2]! - 3.0);
        pdf.line(c2 + 6.6, ly[2]! - 0.8, c2 + 4.8, ly[2]! - 3.0);
      },
      'Section cut',
    );

    // Row 4 Col 1: Ceiling / Hidden Dashed
    drawLegendCell(
      c1,
      ly[3]!,
      () => {
        pdf.setDrawColor(124, 58, 237);
        pdf.setLineWidth(0.24);
        pdf.setLineDashPattern([1.4, 0.9], 0);
        pdf.line(c1, ly[3]! - 0.8, c1 + 9.5, ly[3]! - 0.8);
      },
      'RCP / hidden',
    );
    // Row 4 Col 2: Dimension (mm)
    drawLegendCell(
      c2,
      ly[3]!,
      () => {
        pdf.setDrawColor(190, 18, 60);
        pdf.setLineWidth(0.2);
        pdf.line(c2, ly[3]! - 0.8, c2 + 9.5, ly[3]! - 0.8);
        pdf.line(c2, ly[3]! - 2.0, c2, ly[3]! + 0.4);
        pdf.line(c2 + 9.5, ly[3]! - 2.0, c2 + 9.5, ly[3]! + 0.4);
      },
      'Dimension (mm)',
    );
  }
  hRule(197.5, 0.2, TB_BORDER);

  // ------------------------------------------------------------------ 9. General Notes (197.5 .. 216.5)
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(5.2);
  pdf.setTextColor(...TB_NAVY);
  pdf.text('NOTES', x0 + 3, 201.0);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(4.55);
  pdf.setTextColor(...TB_SLATE);
  const notes = [
    '1. All dimensions in millimetres (mm). Do not scale from drawing.',
    '2. Verify all site dimensions & levels prior to fabrication.',
    '3. Refer to BOQ, Finishes Schedule & Cutting List for specs.',
  ];
  let ny = 204.5;
  for (const n of notes) {
    const wrapped = pdf.splitTextToSize(n, W - 6);
    pdf.text(wrapped, x0 + 3, ny);
    ny += wrapped.length * 2.4 + 1.1;
  }
  hRule(216.5, 0.2, TB_BORDER);

  // ------------------------------------------------------------------ 10. Revision History Log (216.5 .. 238.5)
  pdf.setFillColor(...TB_TINT);
  pdf.rect(x0 + 0.3, 216.7, W - 0.6, 5.2, 'F');
  const revC1 = x0 + 13;
  const revC2 = x0 + 33;
  const revC3 = x0 + 78;
  hRule(221.9, 0.16, TB_BORDER);
  hRule(227.4, 0.14, TB_HAIRLINE);
  hRule(232.9, 0.14, TB_HAIRLINE);
  vRule(revC1, 216.5, 238.5);
  vRule(revC2, 216.5, 238.5);
  vRule(revC3, 216.5, 238.5);

  microLabel('REV', x0 + 2.4, 220.2);
  microLabel('DATE', revC1 + 2.0, 220.2);
  microLabel('REVISION DESCRIPTION', revC2 + 2.0, 220.2);
  microLabel('BY', revC3 + 2.5, 220.2);

  // Populate active revision row
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(4.8);
  pdf.setTextColor(...TB_NAVY);
  pdf.text(clipText(meta.revision, 6), x0 + 2.4, 225.7);
  pdf.setFont('helvetica', 'normal');
  pdf.setTextColor(...TB_SLATE);
  pdf.text(meta.date.slice(0, 10), revC1 + 2.0, 225.7);
  pdf.text(clipText(`Issued ${(meta.issueStatus || 'for approval').toLowerCase()}`, 26), revC2 + 2.0, 225.7);
  pdf.setFont('helvetica', 'bold');
  pdf.text(initialsOf(meta.originatorName || meta.company, 'DB'), revC3 + 2.5, 225.7);
  hRule(238.5, 0.28, TB_NAVY);

  // ------------------------------------------------------------------ 11. Drawing Title & Discipline (238.5 .. 260.0)
  pdf.setFillColor(...TB_SOFT);
  pdf.rect(x0 + 0.3, 238.7, W - 0.6, 21.1, 'F');
  microLabel('DRAWING TITLE', x0 + 3, 241.8);

  // Discipline pill badge top-right of title cell
  const discTxt = sheet.discipline.toUpperCase();
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(4.4);
  const discW = Math.min(36, pdf.getTextWidth(discTxt) + 4.4);
  pdf.setFillColor(...accent);
  pdf.roundedRect(x1 - 3 - discW, 239.5, discW, 3.8, 0.9, 0.9, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.text(discTxt, x1 - 3 - discW / 2, 242.1, { align: 'center' });

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(7.8);
  pdf.setTextColor(...TB_NAVY);
  const titleLines = pdf.splitTextToSize(sheet.title, W - 6).slice(0, 3);
  pdf.text(titleLines, x0 + 3, 247.4);
  hRule(260.0, 0.24, TB_BORDER);

  // ------------------------------------------------------------------ 12. Sheet Control Strip (260.0 .. 269.5)
  const ctrl1 = x0 + 31;
  const ctrl2 = x0 + 61;
  vRule(ctrl1, 260.0, 269.5);
  vRule(ctrl2, 260.0, 269.5);

  const sheetIdx = doc.sheets.indexOf(sheet) + 1;
  microLabel('SCALE @ A3', x0 + 3, 263.0);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(6.6);
  pdf.setTextColor(...TB_NAVY);
  pdf.text(`1:${sheet.scaleDenominator}`, x0 + 3, 267.5);

  microLabel('PAPER SIZE', ctrl1 + 2.5, 263.0);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(6.4);
  pdf.setTextColor(...TB_NAVY);
  pdf.text('ISO A3', ctrl1 + 2.5, 267.5);

  microLabel('SHEET', ctrl2 + 2.5, 263.0);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(6.4);
  pdf.setTextColor(...TB_NAVY);
  pdf.text(`${sheetIdx} OF ${doc.sheets.length}`, ctrl2 + 2.5, 267.5);
  hRule(269.5, 0.28, TB_NAVY);

  // ------------------------------------------------------------------ 13. Executive Corner Footer: Drawing No. & Rev (269.5 .. 285.0)
  const revBoxW = 26;
  const numBoxW = W - revBoxW;
  pdf.setFillColor(...TB_NAVY);
  pdf.rect(x0, 269.5, numBoxW, 15.5, 'F');
  pdf.setFillColor(...accent);
  pdf.rect(x0 + numBoxW, 269.5, revBoxW, 15.5, 'F');

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(4.4);
  pdf.setTextColor(186, 204, 226);
  pdf.text('DRAWING NUMBER', x0 + 3.2, 273.3);
  pdf.setFontSize(13.2);
  pdf.setTextColor(255, 255, 255);
  pdf.text(sheet.sheetNumber, x0 + 3.2, 281.8);

  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(4.4);
  pdf.setTextColor(219, 234, 254);
  pdf.text('REVISION', x0 + numBoxW + revBoxW / 2, 273.3, { align: 'center' });
  pdf.setFontSize(8.2);
  pdf.setTextColor(255, 255, 255);
  pdf.text(clipText(meta.revision, 8), x0 + numBoxW + revBoxW / 2, 281.0, { align: 'center' });

  // Crisp outer perimeter stroke around the full side title block
  pdf.setDrawColor(...TB_NAVY);
  pdf.setLineWidth(0.55);
  pdf.rect(x0, 12, W, 273);
}

/** Renders all sheets of a `ShopDrawingDocument` into a multi-page ISO A3 vector PDF Blob. */
export function renderShopDrawingsVectorPdfBlob(doc: ShopDrawingDocument): Blob {
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  const layerWeight = new Map(doc.layers.map((l) => [l.name, Math.max(0.12, (l.lineweightMm100 || 20) / 100)]));

  doc.sheets.forEach((sheet, idx) => {
    if (idx > 0) pdf.addPage('a3', 'landscape');
    drawSheetFrame(pdf);

    const vpW = sheet.viewport.paperWidth;
    const vpH = sheet.viewport.paperHeight;
    const vpCenterX = sheet.viewport.paperCenter.x;
    const vpCenterY = sheet.heightMm - sheet.viewport.paperCenter.y;
    const fitDenom = Math.max(
      sheet.scaleDenominator,
      (sheet.modelBounds.maxX - sheet.modelBounds.minX) / Math.max(10, vpW - 12),
      (sheet.modelBounds.maxY - sheet.modelBounds.minY) / Math.max(10, vpH - 12),
    );
    const k = 1 / fitDenom;
    const tx = (mx: number) => vpCenterX + (mx - sheet.viewport.modelCenter.x) * k;
    const ty = (my: number) => vpCenterY - (my - sheet.viewport.modelCenter.y) * k;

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
      const isDashed = ent.layer === 'A-CEIL' || ent.layer === 'A-ELEV-HID' || ent.layer === 'A-MILL-HID';
      const isCenter = ent.layer === 'A-ANNO-SYMB';
      pdf.setLineDashPattern(isDashed ? [1.6, 1.1] : isCenter ? [4.0, 1.0, 0.8, 1.0] : [], 0);

      switch (ent.kind) {
        case 'line': {
          pdf.line(tx(ent.a.x), ty(ent.a.y), tx(ent.b.x), ty(ent.b.y));
          break;
        }
        case 'polyline': {
          if (ent.vertices.length < 2) break;
          const n = ent.vertices.length;
          const end = ent.closed ? n : n - 1;
          if (ent.closed && ent.vertices.length >= 3 && (ent.layer === 'A-FURN' || ent.layer === 'A-MILL')) {
            const fill = ent.layer === 'A-MILL' ? [232, 240, 251] : [252, 245, 234];
            pdf.setFillColor(fill[0]!, fill[1]!, fill[2]!);
            const start = ent.vertices[0]!;
            const segs: [number, number][] = [];
            for (let i = 1; i < ent.vertices.length; i++) {
              const p = ent.vertices[i]!;
              const q = ent.vertices[i - 1]!;
              segs.push([tx(p.x) - tx(q.x), ty(p.y) - ty(q.y)]);
            }
            segs.push([
              tx(start.x) - tx(ent.vertices[ent.vertices.length - 1]!.x),
              ty(start.y) - ty(ent.vertices[ent.vertices.length - 1]!.y),
            ]);
            pdf.lines(segs, tx(start.x), ty(start.y), [1, 1], 'F', true);
            pdf.setFillColor(255, 255, 255);
          }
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
          const rPaper = Math.max(0.25, ent.radius * k);
          if (ent.layer === 'A-FURN' || ent.layer === 'A-MILL') {
            const fill = ent.layer === 'A-MILL' ? [232, 240, 251] : [252, 245, 234];
            pdf.setFillColor(fill[0]!, fill[1]!, fill[2]!);
            pdf.circle(tx(ent.center.x), ty(ent.center.y), rPaper, 'F');
            pdf.setFillColor(255, 255, 255);
          } else if (ent.layer === 'A-MILL-PART') {
            pdf.setFillColor(255, 255, 255);
            pdf.circle(tx(ent.center.x), ty(ent.center.y), rPaper, 'F');
          }
          pdf.circle(tx(ent.center.x), ty(ent.center.y), rPaper, 'S');
          break;
        }
        case 'arc': {
          const steps = 16;
          const a0 = (ent.startAngleDeg * Math.PI) / 180;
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
          const minPt = ent.height <= 55 ? 3.5 : 4.2;
          const ptSize = Math.max(minPt, Math.min(14, ent.height * k * 2.835));
          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(ptSize);
          const align = ent.hAlign === 'center' ? 'center' : ent.hAlign === 'right' ? 'right' : 'left';
          pdf.text(ent.text, tx(ent.position.x), ty(ent.position.y), {
            align,
            baseline: ent.vAlign === 'middle' ? 'middle' : 'alphabetic',
            ...(ent.rotationDeg ? { angle: ent.rotationDeg } : {}),
          });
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
          const x1p = tx(d1.x), y1p = ty(d1.y);
          const x2p = tx(d2.x), y2p = ty(d2.y);
          pdf.setLineWidth(0.12);
          pdf.line(tx(ent.p1.x), ty(ent.p1.y), x1p, y1p);
          pdf.line(tx(ent.p2.x), ty(ent.p2.y), x2p, y2p);
          pdf.line(x1p, y1p, x2p, y2p);
          const tick = 0.85;
          pdf.setLineWidth(0.22);
          pdf.line(x1p - tick, y1p + tick, x1p + tick, y1p - tick);
          pdf.line(x2p - tick, y2p + tick, x2p + tick, y2p - tick);
          const midX = (x1p + x2p) * 0.5;
          const midY = (y1p + y2p) * 0.5;
          const isVertical = Math.abs(dy) > Math.abs(dx) * 1.4;
          pdf.setFontSize(5.5);
          if (isVertical) {
            pdf.text(ent.textOverride ?? `${Math.round(len)}`, midX - 1.1, midY, { align: 'center', angle: 90 });
          } else {
            pdf.text(ent.textOverride ?? `${Math.round(len)}`, midX, midY - 0.8, { align: 'center' });
          }
          break;
        }
        case 'hatch': {
          if (ent.pattern === 'SOLID') {
            pdf.setFillColor(col[0], col[1], col[2]);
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

    drawSideTitleBlock(pdf, sheet, doc);
    pdf.setLineDashPattern([], 0);
  });

  return pdf.output('blob');
}

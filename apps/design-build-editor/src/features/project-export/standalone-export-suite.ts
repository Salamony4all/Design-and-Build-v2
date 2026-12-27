// features/project-export/standalone-export-suite.ts
// Generates the complete BOQFLOW-equivalent Design & Build export suite directly
// inside standalone Design & Build (http://localhost:3003):
// BOQ/, Submittals/, Programme/, Drawings/, Presentation/, FF&E/, Renders/, Model/, Reports/.

import type { ViewerHandle } from 'design-build-simplified-viewer-shell';
import { getPascalStores } from 'design-build-simplified-viewer-shell';
import {
  computeSceneGeometricTakeoff,
  synthesizeStandaloneBoqFromTakeoff,
  type GeometricTakeoff,
  type StandaloneBoqRow,
} from '@/features/boq/geometric-takeoff';
import {
  buildStandaloneMsProjectXml,
  buildStandaloneProjectPlan,
  buildStandaloneProjectPlanExcel,
  type ProjectPlanMetaInput,
} from '@/features/project-export/dynamic-project-planner';
import { filterCommercialNodes } from '@/features/project-export/ExportRail';
import { hasCurrentCadArtifacts } from '@/features/sculta/geometry-revision';
import { captureViewForRender, readPlanUnderlay } from '@/features/render/capture-view';
import type { PlanFurniture } from '@/features/furniture/plan-furniture';
import { recordDeck, deckToPdfBlob } from './slide-deck-pdf';
import { planLayout, renderAnnotatedPlanPng } from './annotated-plan';
import {
  buildShopDrawingDocument,
  writeShopDrawingsDxf,
  type ArchitecturalFeatureSnapshot,
  type ScultaAssemblyMetadata,
  type ShopDrawingBoqTag,
} from 'design-build-export-services';
import { getActiveArchitecturalFeatures } from '@/features/furniture/architectural-features';
import { renderShopDrawingsVectorPdfBlob } from './shop-drawing-pdf';
import { makeCuttingListExcelBlob } from './cutting-list-excel';
import { linesWithProducts, type PictureSource } from './line-pictures';
import { brandCatalogue, catalogueImageUrl, CARD_PICTURE_SHARE } from './brand-catalogue';
import type { ProjectSettingsState } from '@/features/project-settings/project-settings-store';

export type StandaloneExportKind =
  | 'BOQ Excel'
  | 'BOQ Summary'
  | 'Submittals (MAS/MIR/WIR/DN)'
  | 'Project Plan (.xlsx)'
  | 'MS Project (.xml)'
  | 'Mood Board'
  | 'Design & Build Presentation'
  | 'FF&E Schedule'
  | 'Shop Drawings (CAD/PDF)'
  | 'Drawing Package'
  | '3D Model (.glb)'
  | '3D Model (.obj)'
  | '3D Model (.stl)'
  | 'Scene JSON'
  | 'Photorealistic Renders'
  | 'Extraction Audit'
  | 'Full Design & Build Package';

export interface StandaloneRenderEntry {
  id: string;
  imageUrl: string;
  style?: string;
  viewKind?: string;
  modelLabel?: string;
  score?: number;
  approved?: boolean;
}

export interface StandaloneExportContext {
  viewerHandle: ViewerHandle | null;
  projectMeta: Partial<ProjectSettingsState> &
    ProjectPlanMetaInput & {
      company?: string;
      website?: string;
      consultant?: string;
      revision?: string;
    };
  planFileName?: string;
  sourcePdfBytes?: Uint8Array | null;
  planFurniture?: PlanFurniture | null;
  boqRows?: StandaloneBoqRow[] | null;
  takeoff?: GeometricTakeoff | null;
  renders?: StandaloneRenderEntry[];
  onProgress?: (label: string, fraction?: number) => void;
}

interface DivisionInfo {
  key: 'furniture' | 'joinery' | 'fitout';
  title: string;
  shortTitle: string;
  accent: string;
}

const DIVISIONS: DivisionInfo[] = [
  { key: 'furniture', title: 'Loose Furniture & Seating Systems', shortTitle: 'Loose Furniture', accent: '2563EB' },
  { key: 'joinery', title: 'Custom Joinery & Bespoke Millwork', shortTitle: 'Custom Joinery', accent: '7C3AED' },
  { key: 'fitout', title: 'Architectural Fit-Out & Surface Finishes', shortTitle: 'Architectural Fit-Out', accent: '0D9488' },
];

const NAVY = '0F172A';
const ACCENT = '2563EB';
const INK = '1E293B';
const MUTED = '64748B';
const LINE = 'CBD5E1';
const SOFT = 'F8FAFC';

function clip(v: unknown, max = 90): string {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Older takeoff rows ended their description with "— Extracted from 3D plan (shape)". */
function cleanDescription(v: string): string {
  return String(v ?? '').replace(/\s+—\s+Extracted from 3D plan(\s*\([^)]*\))?\s*$/i, '').trim();
}

/** A line's amount, rounded to the cent as every document and workbook shows it. */
function lineAmount(b: StandaloneBoqRow): number {
  return Math.round(Number(b.qty || 0) * Number(b.rate || 0) * 100) / 100;
}

function money(v: number): string {
  return Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function rgb(hex: string): [number, number, number] {
  const c = String(hex || '#0F172A').replace('#', '');
  return [
    parseInt(c.slice(0, 2), 16) || 15,
    parseInt(c.slice(2, 4), 16) || 23,
    parseInt(c.slice(4, 6), 16) || 42,
  ];
}

function safeSlug(title: string): string {
  return (title || 'Design_Build_Project').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'Design_Build_Project';
}

function containBox(w: number, h: number, box: { x: number; y: number; w: number; h: number }) {
  if (!w || !h) return box;
  const s = Math.min(box.w / w, box.h / h);
  const rw = w * s;
  const rh = h * s;
  return { x: box.x + (box.w - rw) / 2, y: box.y + (box.h - rh) / 2, w: rw, h: rh };
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [head, body] = dataUrl.split(',');
  const mimeMatch = head.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
  const bin = atob(body || '');
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Blob([u8], { type: mime });
}

function loadImg(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = url;
  });
}

interface ParsedLogoImage {
  dataUrl: string;
  base64: string;
  format: 'PNG' | 'JPEG';
  ext: 'png' | 'jpeg';
  width: number;
  height: number;
}

function decodeBase64Head(b64: string, maxBytes = 65536): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const chars = Math.min(clean.length, Math.ceil((maxBytes * 4) / 3) + 4);
  const slice = clean.slice(0, chars - (chars % 4));
  if (typeof Buffer !== 'undefined') return Uint8Array.from(Buffer.from(slice, 'base64'));
  const bin = atob(slice);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseLogoDataUrl(dataUrl?: string, explicitW?: number, explicitH?: number): ParsedLogoImage | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const m = /^data:image\/(png|jpeg|jpg);base64,(.+)$/i.exec(dataUrl.trim());
  if (!m) return null;
  const isPng = m[1]!.toLowerCase() === 'png';
  const format: 'PNG' | 'JPEG' = isPng ? 'PNG' : 'JPEG';
  const ext: 'png' | 'jpeg' = isPng ? 'png' : 'jpeg';
  const base64 = m[2]!;
  if (explicitW && explicitW > 0 && explicitH && explicitH > 0) {
    return { dataUrl: dataUrl.trim(), base64, format, ext, width: explicitW, height: explicitH };
  }
  let width = 320;
  let height = 110;
  try {
    const bytes = decodeBase64Head(base64, 65536);
    if (isPng && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
      const w = ((bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!) >>> 0;
      const h = ((bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!) >>> 0;
      if (w > 0 && h > 0) {
        width = w;
        height = h;
      }
    } else if (!isPng && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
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
          if (w > 0 && h > 0) {
            width = w;
            height = h;
          }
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
    // default aspect ratio
  }
  return { dataUrl: dataUrl.trim(), base64, format, ext, width, height };
}

async function imageToJpegData(url: string, maxDim = 1800): Promise<{ dataUrl: string; width: number; height: number } | null> {
  try {
    const img = await loadImg(url);
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round((img.naturalWidth || 800) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || 600) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.88), width: w, height: h };
  } catch {
    return null;
  }
}

/** A line's picture, drawn and safe to put in the documents. */
interface Picture {
  canvas: HTMLCanvasElement;
  kind: PictureSource['kind'];
}

/** Said under a picture that is not the product itself. */
const PICTURE_NOTE: Record<Picture['kind'], string> = { photo: '', proposed: 'Proposed product', reference: 'Catalogue reference', model: 'Indicative model', outline: 'Plan outline' };

const DIVISION_TINT: Record<StandaloneBoqRow['division'], { fill: string; stroke: string }> = {
  furniture: { fill: '#DBEAFE', stroke: '#2563EB' },
  joinery: { fill: '#EDE9FE', stroke: '#7C3AED' },
  fitout: { fill: '#CCFBF1', stroke: '#0D9488' },
};

/** A picture on a white canvas (at most 480 px), or null when it cannot be read. `keepTop` keeps the top share. */
async function pictureCanvas(url: string, keepTop = 1): Promise<HTMLCanvasElement | null> {
  let objectUrl: string | null = null;
  try {
    let src = url;
    if (/^https:\/\//i.test(url) || url.startsWith('/api/')) {
      // The model's own downloads can hold the connection a while: wait, and try twice.
      let blob: Blob | null = null;
      for (let attempt = 0; attempt < 2 && !blob; attempt++) {
        try {
          const r = await fetch(url, { mode: 'cors', signal: AbortSignal.timeout(20000) });
          if (!r.ok) break;
          blob = await r.blob();
        } catch (e) {
          if (attempt) console.warn('[export] picture not loaded', url, e);
        }
      }
      if (!blob || !blob.type.startsWith('image/')) return null;
      src = objectUrl = URL.createObjectURL(blob);
    } else if (!/^data:image\//i.test(url)) {
      return null;
    }
    const img = await loadImg(src);
    const w0 = img.naturalWidth || img.width;
    const h0 = (img.naturalHeight || img.height) * Math.min(1, Math.max(0.2, keepTop));
    if (!w0 || !h0) return null;
    const scale = Math.min(1, 480 / Math.max(w0, h0));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * scale));
    c.height = Math.max(1, Math.round(h0 * scale));
    const g = c.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, w0, h0, 0, 0, c.width, c.height);
    c.toDataURL(); // throws if the picture would taint the documents
    return c;
  } catch {
    return null;
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/** A built piece drawn from above by its outline. */
function outlineCanvas(outline: [number, number][], division: StandaloneBoqRow['division']): HTMLCanvasElement | null {
  const c = document.createElement('canvas');
  c.width = 400;
  c.height = 300;
  const g = c.getContext('2d');
  if (!g) return null;
  const xs = outline.map((q) => q[0]);
  const ys = outline.map((q) => q[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const w = Math.max(0.05, Math.max(...xs) - minX);
  const h = Math.max(0.05, Math.max(...ys) - minY);
  const sc = Math.min(340 / w, 240 / h);
  const ox = (400 - w * sc) / 2 - minX * sc;
  const oy = (300 - h * sc) / 2 - minY * sc;
  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, 400, 300);
  const tint = DIVISION_TINT[division] ?? DIVISION_TINT.furniture;
  g.beginPath();
  outline.forEach(([x, y], k) => (k ? g.lineTo(ox + x * sc, oy + y * sc) : g.moveTo(ox + x * sc, oy + y * sc)));
  g.closePath();
  g.fillStyle = tint.fill;
  g.fill();
  g.strokeStyle = tint.stroke;
  g.lineWidth = 3;
  g.lineJoin = 'round';
  g.stroke();
  return c;
}

/** Each line's picture, from the best of its sources that can be read. */
async function loadPictures(snap: ReturnType<typeof resolveSnapshotData>): Promise<Map<string, Picture>> {
  const cache = new Map<string, Promise<HTMLCanvasElement | null>>();
  const fetchOnce = (url: string, keepTop = 1) => {
    const k = `${keepTop}|${url}`;
    let job = cache.get(k);
    if (!job) {
      job = pictureCanvas(url, keepTop);
      cache.set(k, job);
    }
    return job;
  };
  const out = new Map<string, Picture>();
  await Promise.all(
    snap.boqRows.map(async (row) => {
      for (const src of snap.pictureSources.get(row.sn) ?? []) {
        const canvas =
          src.kind === 'outline' ? outlineCanvas(src.outline, row.division) : await fetchOnce(src.url, src.kind === 'reference' ? src.keepTop ?? 1 : 1);
        if (canvas) {
          out.set(row.sn, { canvas, kind: src.kind });
          return;
        }
      }
    }),
  );
  return out;
}

/**
 * Pictures and products from BOQ Flow's brand database: loose furniture takes a brand product
 * that is the item (named on its line, its photo shown), bespoke joinery and fit-out a catalogue
 * picture of their kind. Lines with a BOQ Flow product already placed keep it.
 */
async function applyBrandCatalogue(snap: ReturnType<typeof resolveSnapshotData>): Promise<void> {
  let picks: Awaited<ReturnType<typeof brandCatalogue>>;
  // Lines BOQ Flow matched keep their product (fit-out lines still take the catalogue's picture).
  const skip = new Set(snap.placed);
  for (const r of snap.boqRows) if (r.division !== 'fitout' && /BOQ Flow/.test(r.source ?? '')) skip.add(r.sn);
  try {
    picks = await brandCatalogue(snap.boqRows, snap.traits, skip);
  } catch (e) {
    console.warn('[export] brand catalogue', e);
    return;
  }
  if (!picks.size) return;
  snap.boqRows = snap.boqRows.map((row) => {
    const pick = picks.get(row.sn);
    if (!pick) return row;
    const sources = snap.pictureSources.get(row.sn) ?? [];
    if (!row.source) snap.productSource.set(row.sn, pick.note);
    if (pick.kind === 'product') {
      snap.pictureSources.set(row.sn, [{ kind: 'proposed', url: catalogueImageUrl(pick.productId) }, ...sources]);
      snap.proposed++;
      return { ...row, brand: pick.brand, model: pick.model };
    }
    const card = /\/(fitout-v2|fabrication)\//.test(pick.url);
    snap.pictureSources.set(row.sn, [{ kind: 'reference', url: pick.url, ...(card ? { keepTop: CARD_PICTURE_SHARE } : {}) }, ...sources]);
    return row;
  });
}

/** Shortens text with an ellipsis until it fits. */
function fitText(g: CanvasRenderingContext2D, value: string, maxW: number): string {
  let t = value;
  if (g.measureText(t).width <= maxW) return t;
  while (t.length > 1 && g.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function drawContained(g: CanvasRenderingContext2D, src: HTMLCanvasElement, x: number, y: number, w: number, h: number): void {
  const k = Math.min(w / src.width, h / src.height);
  const dw = src.width * k;
  const dh = src.height * k;
  g.drawImage(src, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

/** A picture alone, contained in a white w × h JPEG. */
function pictureJpeg(p: Picture, w: number, h: number): string {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  if (!g) return '';
  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, w, h);
  drawContained(g, p.canvas, 4, 4, w - 8, h - 8);
  return c.toDataURL('image/jpeg', 0.88);
}

/** A line's card: its picture (the product's photo, the model's view or its outline) beside its finishes. */
function renderSwatchCardJpeg(row: StandaloneBoqRow, picture?: Picture, W = 480, H = 300): { dataUrl: string; width: number; height: number } {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) return { dataUrl: '', width: W, height: H };

  const sws = (row.finishes?.length
    ? row.finishes
    : [{ role: 'Finish', code: row.code, name: 'Manufacturer Standard', hex: row.division === 'fitout' ? '#0D9488' : row.division === 'joinery' ? '#7C3AED' : '#2563EB' }]
  ).slice(0, 3);
  const headH = Math.round(H * 0.15);
  const footY = H - Math.round(H * 0.09);
  const top = headH + 14;
  const bottom = footY - 22;

  g.fillStyle = '#F8FAFC';
  g.fillRect(0, 0, W, H);

  // Header band
  g.fillStyle = '#0F172A';
  g.fillRect(0, 0, W, headH);
  g.fillStyle = '#FFFFFF';
  g.font = `bold ${Math.round(headH * 0.36)}px Arial, sans-serif`;
  g.fillText(fitText(g, `${row.sn}  ${row.model.replace(/^[A-Z]{2,4}[- ][A-Z0-9-]+ — /, '')}`, W - 36), 18, Math.round(headH * 0.64));

  if (picture) {
    // The picture on the left, the finishes stacked beside it
    const ph = bottom - top;
    const pw = Math.round(Math.min(W * 0.44, ph * 1.3));
    g.fillStyle = '#FFFFFF';
    g.fillRect(16, top, pw, ph);
    g.strokeStyle = '#CBD5E1';
    g.lineWidth = 2;
    g.strokeRect(16, top, pw, ph);
    const note = PICTURE_NOTE[picture.kind];
    drawContained(g, picture.canvas, 22, top + 6, pw - 12, ph - 12 - (note ? 14 : 0));
    if (note) {
      g.fillStyle = '#94A3B8';
      g.font = '11px Arial, sans-serif';
      g.fillText(note, 22, top + ph - 7);
    }
    const fx = 16 + pw + 16;
    const rowH = ph / 3;
    const sq = Math.min(40, rowH - 10);
    sws.forEach((sw, i) => {
      const y = top + i * rowH;
      g.fillStyle = sw.hex || '#94A3B8';
      g.fillRect(fx, y, sq, sq);
      g.strokeStyle = '#CBD5E1';
      g.lineWidth = 1.5;
      g.strokeRect(fx, y, sq, sq);
      const tx = fx + sq + 10;
      g.fillStyle = '#0F172A';
      g.font = 'bold 12px Arial, sans-serif';
      g.fillText(fitText(g, sw.role, W - tx - 12), tx, y + 14);
      g.fillStyle = '#334155';
      g.font = '12px Arial, sans-serif';
      g.fillText(fitText(g, sw.name ? `${sw.code} — ${sw.name}` : sw.code, W - tx - 12), tx, y + 30);
    });
  } else {
    // No picture: large finish panels
    const ph = bottom - top - 40;
    const panelW = Math.floor((W - 36 - (sws.length - 1) * 12) / sws.length);
    sws.forEach((sw, i) => {
      const x = 18 + i * (panelW + 12);
      g.fillStyle = sw.hex || '#94A3B8';
      g.fillRect(x, top, panelW, ph);
      g.strokeStyle = '#CBD5E1';
      g.lineWidth = 2;
      g.strokeRect(x, top, panelW, ph);
      g.fillStyle = '#0F172A';
      g.font = 'bold 12px Arial, sans-serif';
      g.fillText(fitText(g, sw.role, panelW), x, top + ph + 18);
      g.fillStyle = '#334155';
      g.font = '12px Arial, sans-serif';
      g.fillText(fitText(g, `${sw.code} — ${sw.name}`, panelW), x, top + ph + 34);
    });
  }

  g.fillStyle = '#64748B';
  g.font = '12px Arial, sans-serif';
  g.fillText(fitText(g, `${row.qty} ${row.unit}  ·  ${row.brand}  ·  ${row.code}`, W - 36), 18, footY);

  return { dataUrl: canvas.toDataURL('image/jpeg', 0.9), width: W, height: H };
}

function resolveSnapshotData(ctx: StandaloneExportContext) {
  const stores = getPascalStores();
  const rawNodes = (stores?.useScene.getState().nodes ?? {}) as Record<string, unknown>;
  const safeNodes = filterCommercialNodes(rawNodes);
  const takeoff = ctx.takeoff ?? computeSceneGeometricTakeoff(safeNodes, ctx.planFurniture);
  const source = ctx.boqRows && ctx.boqRows.length ? ctx.boqRows : synthesizeStandaloneBoqFromTakeoff(takeoff);
  // Grouped by division (furniture, joinery, fit-out) in the BOQ's own order, then numbered
  // 1.01, 1.02 … 2.01 … 3.01 so every document lists and tags the lines alike.
  const divOrder: Record<string, number> = { furniture: 1, joinery: 2, fitout: 3 };
  const counters: Record<number, number> = {};
  const numbered = source
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (divOrder[a.row.division] ?? 9) - (divOrder[b.row.division] ?? 9) || a.index - b.index)
    .map(({ row }) => {
      const div = divOrder[row.division] ?? 9;
      counters[div] = (counters[div] ?? 0) + 1;
      return { ...row, sn: `${div}.${String(counters[div]).padStart(2, '0')}`, description: cleanDescription(row.description) };
    });
  // A BOQ Flow product placed on a line's pieces gives the line its brand, model, finishes and photo.
  const lines = linesWithProducts(safeNodes, numbered);
  const pm = ctx.projectMeta;
  const title = clip(pm.projectName || ctx.planFileName?.replace(/\.[^.]+$/, '') || 'Design & Build Project', 72);
  const company = clip(pm.company || 'Design & Build Studio', 48);
  const client = clip(pm.clientName || '', 48);
  const currency = clip(pm.currency || 'OMR', 8);
  const dateStr = pm.issueDate || new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const vatPct = Number.isFinite(Number(pm.vatPercent)) ? Number(pm.vatPercent) : 5;
  const accentHex = typeof pm.accentColor === 'string' && /^#[0-9a-f]{6}$/i.test(pm.accentColor.trim())
    ? pm.accentColor.trim().slice(1).toUpperCase()
    : ACCENT;

  const companyLogoParsed = parseLogoDataUrl(pm.companyLogo, pm.companyLogoWidth, pm.companyLogoHeight);
  const companyLogoWhiteParsed = parseLogoDataUrl(pm.companyLogoWhite, pm.companyLogoWidth, pm.companyLogoHeight);
  const clientLogoParsed = parseLogoDataUrl(pm.clientLogo, pm.clientLogoWidth, pm.clientLogoHeight);

  const productSource = new Map<string, string>();
  for (const sn of lines.products.keys()) productSource.set(sn, 'Placed from BOQ Flow (matched product)');
  for (const row of lines.rows) if (row.source) productSource.set(row.sn, row.source);
  /** Lines whose product and price BOQ Flow matched (furniture, joinery and fit-out). */
  const boqFlowLines = lines.rows.filter((r) => /BOQ Flow/.test(r.source ?? '')).length;
  return {
    safeNodes,
    takeoff,
    boqRows: lines.rows,
    pictureSources: lines.pictures,
    traits: lines.traits,
    placed: new Set(lines.products.keys()),
    productSource,
    /** Lines whose brand and model were proposed from the brand catalogue. */
    proposed: 0,
    boqFlowLines,
    title,
    slug: safeSlug(title),
    company,
    companyWebsite: clip(pm.companyWebsite || pm.website || '', 60),
    client,
    projectNumber: clip(pm.projectNumber || '', 40),
    locationZone: clip(pm.locationZone || pm.projectLocation || '', 64),
    contractor: clip(pm.contractor || company, 48),
    includeContractor: pm.includeContractor !== false,
    consultant: clip(pm.consultant || 'Lead Consultant', 48),
    includeConsultant: pm.includeConsultant !== false,
    projectManager: clip(pm.projectManager || '', 44),
    siteEngineer: clip(pm.siteEngineer || '', 44),
    originatorName: clip(pm.originatorName || '', 44),
    originatorDesignation: clip(pm.originatorDesignation || '', 44),
    clientRepName: clip(pm.clientRepName || '', 44),
    clientRepDesignation: clip(pm.clientRepDesignation || '', 44),
    revision: clip(pm.revision || 'Rev 00', 18),
    issueStatus: clip(pm.issueStatus || 'FOR APPROVAL', 28),
    masReference: clip(pm.masReference || 'MAS-001', 28),
    mirReference: clip(pm.mirReference || 'MIR-001', 28),
    wirReference: clip(pm.wirReference || 'WIR-001', 28),
    dnReference: clip(pm.dnReference || 'DN-001', 28),
    accentHex,
    companyLogo: companyLogoParsed,
    companyLogoOnDark: companyLogoWhiteParsed || companyLogoParsed,
    companyLogoIsLight: Boolean(pm.companyLogoIsLight),
    clientLogo: clientLogoParsed,
    currency,
    dateStr,
    vatPct,
  };
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function captureSceneViews(handle: ViewerHandle | null) {
  const out: { overview?: string; plain?: string } = {};
  if (handle) {
    try {
      const ov = await captureViewForRender(handle, { frameBuilding: true, pads: true });
      out.overview = ov?.dataUrl;
    } catch { /* ignore */ }
  }
  try {
    const u = await readPlanUnderlay(2200);
    if (u) out.plain = u;
  } catch { /* ignore */ }
  return out;
}

// ------------------------------------------------------------------ BOQ Excel

async function makeBoqExcelBlob(snap: ReturnType<typeof resolveSnapshotData>): Promise<Blob> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = snap.company;
  wb.created = new Date();
  const ws = wb.addWorksheet('Detailed BOQ', { properties: { tabColor: { argb: `FF${ACCENT}` } } });
  const headers = ['Ref', 'Division', 'Category', 'Brand', 'Model / Code', 'Specification & Scope', 'Official Brand Finishes', 'Qty', 'Unit', `Rate (${snap.currency})`, `Amount (${snap.currency})`, '3D Geometric Basis'];
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };

  ws.mergeCells(1, 1, 1, headers.length);
  ws.getCell(1, 1).value = `${snap.title} — Post-Build Geometric Bill of Quantities`;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: `FF${NAVY}` } };
  ws.getRow(1).height = snap.companyLogo || snap.clientLogo ? 32 : 26;

  ws.mergeCells(2, 1, 2, headers.length);
  ws.getCell(2, 1).value = [
    snap.projectNumber ? `Project No: ${snap.projectNumber}` : '',
    snap.client ? `Client: ${snap.client}` : '',
    snap.locationZone ? `Location: ${snap.locationZone}` : '',
    `Rev: ${snap.revision}`,
    `Issue Date: ${snap.dateStr}`,
    `Net Floor: ${snap.takeoff.netFloorAreaM2.toFixed(2)} m²`,
  ]
    .filter(Boolean)
    .join('  ·  ');
  ws.getCell(2, 1).font = { size: 9.5, color: { argb: `FF${MUTED}` } };
  ws.getRow(2).height = 20;

  if (snap.companyLogo) {
    try {
      const id = wb.addImage({ base64: snap.companyLogo.base64, extension: snap.companyLogo.ext });
      const s = Math.min(110 / snap.companyLogo.width, 40 / snap.companyLogo.height);
      ws.addImage(id, { tl: { col: headers.length - (snap.clientLogo ? 2.15 : 1.1), row: 0.1 }, ext: { width: Math.round(snap.companyLogo.width * s), height: Math.round(snap.companyLogo.height * s) }, editAs: 'oneCell' });
    } catch { /* ignore */ }
  }
  if (snap.clientLogo) {
    try {
      const id = wb.addImage({ base64: snap.clientLogo.base64, extension: snap.clientLogo.ext });
      const s = Math.min(105 / snap.clientLogo.width, 40 / snap.clientLogo.height);
      ws.addImage(id, { tl: { col: headers.length - 1.05, row: 0.1 }, ext: { width: Math.round(snap.clientLogo.width * s), height: Math.round(snap.clientLogo.height * s) }, editAs: 'oneCell' });
    } catch { /* ignore */ }
  }

  [9, 18, 22, 18, 22, 48, 36, 10, 9, 14, 16, 30].forEach((w, i) => {
    ws.getColumn(i + 1).width = w;
  });

  const hr = ws.getRow(4);
  hr.values = headers;
  hr.height = 24;
  hr.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${NAVY}` } };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  let r = 5;
  let activeDiv = '';
  let netTotal = 0;
  for (const item of snap.boqRows) {
    if (item.division !== activeDiv) {
      activeDiv = item.division;
      const dInfo = DIVISIONS.find((d) => d.key === activeDiv) ?? DIVISIONS[0];
      ws.mergeCells(r, 1, r, headers.length);
      const dr = ws.getRow(r);
      dr.getCell(1).value = dInfo.title.toUpperCase();
      dr.getCell(1).font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
      dr.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${dInfo.accent}` } };
      dr.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
      dr.height = 21;
      r++;
    }
    const amt = lineAmount(item);
    netTotal += amt;
    const finishText = item.finishes.map((f) => `${f.role}: ${f.code} (${f.name})`).join(' | ');
    const xr = ws.getRow(r);
    xr.values = [
      item.sn,
      DIVISIONS.find((d) => d.key === item.division)?.shortTitle ?? item.division,
      item.category,
      item.brand,
      item.model,
      item.description,
      finishText,
      item.qty,
      item.unit,
      item.rate,
      { formula: `ROUND(H${r}*J${r},2)`, result: amt },
      item.basis,
    ];
    xr.height = 34;
    xr.eachCell((cell, col) => {
      cell.font = { size: 9.5, color: { argb: `FF${INK}` } };
      cell.alignment = { vertical: 'middle', horizontal: [6, 7, 12].includes(col) ? 'left' : 'center', wrapText: [6, 7, 12].includes(col) };
      cell.border = { bottom: { style: 'hair', color: { argb: `FF${LINE}` } } };
      if (col === 8) cell.numFmt = '#,##0.##';
      if (col === 10 || col === 11) cell.numFmt = '#,##0.00';
    });
    r++;
  }

  const vatAmt = Math.round(netTotal * (snap.vatPct / 100) * 100) / 100;
  const grandTotal = netTotal + vatAmt;
  // Live totals: a rate or quantity changed in Excel carries through to the grand total.
  const subRow = r + 1;
  const totals: [string, { formula: string; result: number }][] = [
    ['Subtotal (Excl. VAT)', { formula: `SUM(K5:K${r - 1})`, result: netTotal }],
    [`VAT (${snap.vatPct}%)`, { formula: `ROUND(K${subRow}*${snap.vatPct / 100},2)`, result: vatAmt }],
    [`Grand Total (${snap.currency})`, { formula: `K${subRow}+K${subRow + 1}`, result: grandTotal }],
  ];
  totals.forEach(([lbl, val], idx) => {
    const tr = ws.getRow(r + 1 + idx);
    tr.getCell(10).value = lbl;
    tr.getCell(11).value = val;
    tr.getCell(11).numFmt = '#,##0.00';
    [10, 11].forEach((c) => {
      tr.getCell(c).font = { bold: true, size: idx === 2 ? 11 : 10, color: { argb: `FF${NAVY}` } };
      tr.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${SOFT}` } };
    });
  });

  const notesRow = r + 5;
  [
    'Notes',
    'Quantities are measured from the 3D model built from the drawing; the last column gives each line\'s basis. Pieces of one kind within 10% in size share a line.',
    snap.boqFlowLines
      ? `Products and rates on ${snap.boqFlowLines} lines were matched by BOQ Flow (each line's MAS says where its rate comes from); the other rates are the takeoff's indicative planning rates (${snap.currency}). Confirm with suppliers before issue.`
      : `Rates set by the takeoff are indicative budget rates for planning (${snap.currency}); replace them with supplier prices before issue.`,
    'Line refs match the tags on Drawings/Annotated_Plan.png and every submittal.',
    ...(snap.proposed ? ['Brand products on furniture lines are proposed from the BOQ Flow brand catalogue by item type: confirm or replace them before ordering.'] : []),
  ].forEach((text, k) => {
    ws.mergeCells(notesRow + k, 1, notesRow + k, headers.length);
    const c = ws.getCell(notesRow + k, 1);
    c.value = text;
    c.font = { size: 9, bold: k === 0, color: { argb: `FF${k === 0 ? NAVY : MUTED}` } };
    c.alignment = { wrapText: true, vertical: 'top' };
  });

  ws.views = [{ state: 'frozen', ySplit: 4 }];
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ------------------------------------------------------------------ BOQ Summary PDF

type PdfDoc = InstanceType<typeof import('jspdf').jsPDF>;

const lastY = (doc: PdfDoc, fallback: number): number =>
  (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? fallback;

/** Starts a new page when fewer than `need` mm are left above the bottom margin. */
function ensureSpace(doc: PdfDoc, y: number, need: number, bottom = 14): number {
  const H = doc.internal.pageSize.getHeight();
  if (y + need <= H - bottom) return y;
  doc.addPage();
  return 18;
}

/** Every page: project and document on the left, page numbers on the right. */
function stampPages(doc: PdfDoc, left: string): void {
  const n = doc.getNumberOfPages();
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...rgb(MUTED));
    doc.text(clip(left, 110), 14, H - 5);
    doc.text(`Page ${i} of ${n}`, W - 14, H - 5, { align: 'right' });
  }
}

/** The title of a document carried over to another page. */
function continuation(doc: PdfDoc, title: string): number {
  const W = doc.internal.pageSize.getWidth();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...rgb(NAVY));
  doc.text(`${title} (continued)`, 14, 13);
  doc.setDrawColor(...rgb(ACCENT));
  doc.setLineWidth(0.6);
  doc.line(14, 16, W - 14, 16);
  return 22;
}

function drawSignatures(doc: PdfDoc, y: number, parties: string[]): number {
  const W = doc.internal.pageSize.getWidth();
  // Fits above the page footer: a summary's last page keeps its signatures when it can.
  y = ensureSpace(doc, y, 26, 9);
  const gap = 6;
  const colW = (W - 28 - gap * (parties.length - 1)) / parties.length;
  parties.forEach((party, i) => {
    const x = 14 + i * (colW + gap);
    doc.setDrawColor(...rgb(LINE));
    doc.setLineWidth(0.3);
    doc.rect(x, y, colW, 26);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...rgb(NAVY));
    // The party's full name, set smaller to fit the box before it is cut short.
    let size = 8;
    doc.setFontSize(size);
    while (size > 6.4 && doc.getTextWidth(party) > colW - 5) {
      size -= 0.4;
      doc.setFontSize(size);
    }
    let label = party;
    while (label.length > 4 && doc.getTextWidth(label) > colW - 5) label = `${label.slice(0, -2).trimEnd()}…`;
    doc.text(label, x + 2.5, y + 5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...rgb(MUTED));
    ['Name', 'Signature', 'Date'].forEach((lbl, k) => {
      const ly = y + 11.5 + k * 6;
      doc.text(lbl, x + 2.5, ly);
      doc.line(x + 20, ly + 0.6, x + colW - 3, ly + 0.6);
    });
  });
  return y + 29;
}

function drawNotes(doc: PdfDoc, y: number, title: string, notes: string[]): number {
  const W = doc.internal.pageSize.getWidth();
  doc.setFontSize(7.6);
  const lines = notes.map((n, i) => doc.splitTextToSize(`${i + 1}. ${n}`, W - 34) as string[]);
  const h = 10 + lines.reduce((s, l) => s + l.length * 3.6, 0);
  y = ensureSpace(doc, y, h + 4);
  doc.setFillColor(...rgb(SOFT));
  doc.setDrawColor(...rgb(LINE));
  doc.rect(14, y, W - 28, h, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...rgb(NAVY));
  doc.text(title, 17, y + 6);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(...rgb(INK));
  let ly = y + 11;
  for (const l of lines) {
    doc.text(l, 17, ly);
    ly += l.length * 3.6;
  }
  return y + h + 4;
}

/** Brand and model as one line, without repeating a model that is only the item's name. */
function brandModel(b: StandaloneBoqRow): string {
  const model = b.model.replace(/^[A-Z]{2,4}[- ][A-Z0-9-]+ — /, '');
  return b.division === 'fitout' ? `${b.brand} · ${b.code}` : `${b.brand} · ${model}`;
}

/** The item as a client reads it: name and size for furniture, name for fit-out lines. */
function itemText(b: StandaloneBoqRow): string {
  return b.division === 'fitout' ? b.model.replace(/^[A-Z]{2,4}[- ][A-Z0-9-]+ — /, '') : b.description;
}

function divisionRows(snap: ReturnType<typeof resolveSnapshotData>, columns: number, row: (b: StandaloneBoqRow) => string[]) {
  const body: unknown[] = [];
  for (const div of DIVISIONS) {
    const items = snap.boqRows.filter((b) => b.division === div.key);
    if (!items.length) continue;
    body.push([{ content: div.title.toUpperCase(), colSpan: columns, styles: { fillColor: rgb(div.accent), textColor: 255, fontStyle: 'bold' } }]);
    for (const b of items) body.push(row(b));
  }
  return body;
}

/** Draws an executive dark navy PDF header band with Company Logo (left) and Client Logo (right). */
function drawBrandedPdfBanner(
  doc: PdfDoc,
  snap: ReturnType<typeof resolveSnapshotData>,
  title: string,
  subtitle: string,
  opts: { centered?: boolean } = {},
): number {
  const W = doc.internal.pageSize.getWidth();
  const barH = 30;
  doc.setFillColor(...rgb(NAVY));
  doc.rect(0, 0, W, barH, 'F');
  doc.setFillColor(...rgb(snap.accentHex));
  doc.rect(0, barH, W, 1.3, 'F');

  let leftCursor = 14;
  const compLogo = snap.companyLogoOnDark;
  if (compLogo) {
    const f = containBox(compLogo.width, compLogo.height, { x: 12, y: 5, w: 34, h: 19 });
    if (!snap.companyLogoIsLight && compLogo === snap.companyLogo) {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(f.x - 1.8, f.y - 1.3, f.w + 3.6, f.h + 2.6, 1.6, 1.6, 'F');
    }
    try {
      doc.addImage(compLogo.dataUrl, compLogo.format, f.x, f.y, f.w, f.h);
      leftCursor = f.x + f.w + 6;
    } catch { /* ignore */ }
  }

  let rightCursor = W - 14;
  if (snap.clientLogo) {
    const f = containBox(snap.clientLogo.width, snap.clientLogo.height, { x: W - 46, y: 5, w: 34, h: 19 });
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(f.x - 1.8, f.y - 1.3, f.w + 3.6, f.h + 2.6, 1.6, 1.6, 'F');
    try {
      doc.addImage(snap.clientLogo.dataUrl, snap.clientLogo.format, f.x, f.y, f.w, f.h);
      rightCursor = f.x - 6;
    } catch { /* ignore */ }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  const titleMaxW = Math.max(60, rightCursor - leftCursor);
  let titleSize = opts.centered ? 13 : 14.5;
  doc.setFontSize(titleSize);
  while (titleSize > 9.5 && doc.getTextWidth(title) > titleMaxW) {
    titleSize -= 0.6;
    doc.setFontSize(titleSize);
  }
  const textX = opts.centered ? W / 2 : leftCursor;
  doc.text(title, textX, 13.5, { align: opts.centered ? 'center' : 'left' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(203, 213, 225);
  let sub = clip(subtitle, 108);
  while (sub.length > 14 && doc.getTextWidth(sub) > titleMaxW) sub = `${sub.slice(0, -2).trimEnd()}…`;
  doc.text(sub, textX, 22.0, { align: opts.centered ? 'center' : 'left' });
  return barH + 6;
}

async function makeBoqSummaryPdfBlob(snap: ReturnType<typeof resolveSnapshotData>): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  const startY = drawBrandedPdfBanner(
    doc,
    snap,
    'BOQ SUMMARY',
    [
      snap.title,
      snap.projectNumber || '',
      snap.client ? `Client: ${snap.client}` : '',
      snap.revision,
      snap.dateStr,
    ]
      .filter(Boolean)
      .join(' · '),
  );

  const divTotals = DIVISIONS.map((d) => {
    const items = snap.boqRows.filter((b) => b.division === d.key);
    const total = items.reduce((s, b) => s + lineAmount(b), 0);
    return [d.title, String(items.length), money(total)];
  });
  const net = snap.boqRows.reduce((s, b) => s + lineAmount(b), 0);
  const vat = net * (snap.vatPct / 100);

  autoTable(doc, {
    startY,
    theme: 'grid',
    margin: { left: 14, right: 14 },
    styles: { fontSize: 8.5, cellPadding: 2.2, lineColor: rgb(LINE), lineWidth: 0.15, textColor: rgb(INK) },
    headStyles: { fillColor: rgb(NAVY), textColor: 255, fontStyle: 'bold' },
    head: [['Division', 'Lines', `Amount (${snap.currency})`]],
    body: divTotals,
    foot: [
      ['Subtotal', String(snap.boqRows.length), money(net)],
      [`VAT (${snap.vatPct}%)`, '', money(vat)],
      [`Grand Total (${snap.currency})`, '', money(net + vat)],
    ],
    footStyles: { fillColor: rgb(SOFT), textColor: rgb(NAVY), fontStyle: 'bold' },
    columnStyles: { 1: { halign: 'center', cellWidth: 20 }, 2: { halign: 'right', cellWidth: 38 } },
  });

  autoTable(doc, {
    startY: lastY(doc, 110) + 8,
    theme: 'grid',
    margin: { left: 14, right: 14, top: 22 },
    didDrawPage: (data: { pageNumber: number }) => {
      if (data.pageNumber > 1) continuation(doc, 'BOQ SUMMARY');
    },
    styles: { fontSize: 7.6, cellPadding: 1.8, lineColor: rgb(LINE), lineWidth: 0.12, textColor: rgb(INK), overflow: 'linebreak', valign: 'middle' },
    headStyles: { fillColor: rgb(NAVY), textColor: 255, fontStyle: 'bold' },
    head: [['Ref', 'Item', 'Brand', 'Qty', 'Unit', 'Rate', 'Amount']],
    body: divisionRows(snap, 7, (b) => [b.sn, itemText(b), b.brand, String(b.qty), b.unit, money(b.rate), money(lineAmount(b))]),
    columnStyles: {
      0: { cellWidth: 12, halign: 'center' },
      2: { cellWidth: 34 },
      3: { cellWidth: 14, halign: 'center' },
      4: { cellWidth: 11, halign: 'center' },
      5: { cellWidth: 19, halign: 'right' },
      6: { cellWidth: 22, halign: 'right' },
    },
  } as never);

  let y = lastY(doc, 200) + 6;
  y = drawNotes(doc, y, 'Notes & assumptions', [
    'Quantities are measured from the 3D model built from the drawing; each line in the Detailed BOQ states its basis. Pieces of one kind within 10% in size share a line.',
    snap.boqFlowLines
      ? `Products and rates on ${snap.boqFlowLines} lines were matched by BOQ Flow: catalogue prices where the brand lists one, otherwise BOQ Flow's market benchmark, fabrication or fit-out rates, other currencies converted at fixed rates. The other rates are indicative planning rates, in ${snap.currency}. Confirm all with suppliers before this BOQ is issued for contract.`
      : `Rates set by the takeoff are indicative budget rates for planning, in ${snap.currency}; replace them with supplier prices before this BOQ is issued for pricing or contract.`,
    'Heights, specifications and finishes not shown on the drawing are assumed (standard ceiling and wall heights, the finishes named per line).',
    ...(snap.proposed ? ['Brand products on furniture lines are proposed from the BOQ Flow brand catalogue by item type: confirm or replace them before ordering.'] : []),
    'Excluded unless listed: structural works, MEP services other than the sanitary fittings and displays listed, authority fees, and loose items not drawn.',
    `VAT is shown at ${snap.vatPct}%. Valid for 30 days from ${snap.dateStr}.`,
  ]);
  drawSignatures(doc, y, [
    `Prepared by (${snap.originatorName || snap.company})`,
    snap.projectManager ? `Reviewed by (${snap.projectManager})` : 'Checked by',
    `Approved by${snap.clientRepName ? ` (${snap.clientRepName})` : snap.client ? ` (${snap.client})` : ''}`,
  ]);
  stampPages(doc, `${snap.title}${snap.projectNumber ? ` · ${snap.projectNumber}` : ''} · BOQ Summary · ${snap.revision} · ${snap.dateStr}`);
  return doc.output('blob');
}

// ------------------------------------------------------------------ Submittals (MAS/MIR/WIR/DN)

async function makeSubmittalsBlobs(snap: ReturnType<typeof resolveSnapshotData>, pics: Map<string, Picture>) {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const project = {
    contractor: snap.includeContractor ? (snap.contractor || snap.company) : '',
    consultant: snap.includeConsultant ? snap.consultant : '',
    client: snap.client || 'Client',
    revision: snap.revision || 'Rev 00',
  };

  const header = (doc: PdfDoc, title: string, refCode: string) =>
    drawBrandedPdfBanner(
      doc,
      snap,
      title,
      `Ref: ${refCode}  ·  ${clip(snap.title, 48)}${snap.projectNumber ? `  ·  ${snap.projectNumber}` : ''}  ·  ${snap.dateStr}`,
      { centered: true },
    );

  /** Project, parties and the document's own fields, two pairs per row. */
  const infoBlock = (doc: PdfDoc, y: number, fields: [string, string][]): number => {
    const body: string[][] = [];
    for (let i = 0; i < fields.length; i += 2) {
      body.push([fields[i][0], fields[i][1], fields[i + 1]?.[0] ?? '', fields[i + 1]?.[1] ?? '']);
    }
    autoTable(doc, {
      startY: y,
      theme: 'grid',
      margin: { left: 14, right: 14 },
      styles: { fontSize: 7.6, cellPadding: 1.6, lineColor: rgb(LINE), lineWidth: 0.12, textColor: rgb(INK) },
      body,
      columnStyles: {
        0: { fontStyle: 'bold', fillColor: rgb(SOFT), cellWidth: 30 },
        2: { fontStyle: 'bold', fillColor: rgb(SOFT), cellWidth: 30 },
      },
    });
    return lastY(doc, y + 20) + 4;
  };

  /** Ticked outcome, comments box, then the signatures. */
  const actionBlock = (doc: PdfDoc, y: number, docTitle: string, title: string, outcomes: string[], parties: string[]): number => {
    const W = doc.internal.pageSize.getWidth();
    const pages = doc.getNumberOfPages();
    y = ensureSpace(doc, y, 76);
    if (doc.getNumberOfPages() > pages) y = continuation(doc, docTitle);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...rgb(NAVY));
    doc.text(title, 14, y + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(...rgb(INK));
    const colW = (W - 28) / outcomes.length;
    outcomes.forEach((o, i) => {
      const x = 14 + i * colW;
      doc.setDrawColor(...rgb(INK));
      doc.rect(x, y + 7, 3.4, 3.4);
      doc.text(o, x + 5, y + 9.8);
    });
    y += 15;
    doc.setDrawColor(...rgb(LINE));
    doc.rect(14, y, W - 28, 24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...rgb(MUTED));
    doc.text('Comments', 16.5, y + 4.5);
    for (let k = 1; k <= 3; k++) doc.line(16.5, y + 4.5 + k * 5.6, W - 16.5, y + 4.5 + k * 5.6);
    return drawSignatures(doc, y + 28, parties);
  };

  const pictures = snap.boqRows.map((b) => renderSwatchCardJpeg(b, pics.get(b.sn)));

  // MAS: one sheet per line
  const masDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const masPrefix = snap.masReference.replace(/-\d+$/, '') || 'MAS';
  snap.boqRows.forEach((b, idx) => {
    if (idx > 0) masDoc.addPage();
    const refCode = `${masPrefix}-${String(idx + 1).padStart(3, '0')}`;
    let y = header(masDoc, 'MATERIAL APPROVAL SHEET', refCode);
    const masFields: [string, string][] = [
      ['Project', clip(snap.title, 46)],
      ['Submittal No.', `${refCode} · ${project.revision}`],
      ['Client', project.client],
      ['Project No.', snap.projectNumber || '—'],
      ['Location / Zone', snap.locationZone || 'As per drawings'],
      ['Issue Date', snap.dateStr],
      ...(project.contractor ? ([['Contractor', project.contractor]] as [string, string][]) : []),
      ...(project.consultant ? ([['Consultant', project.consultant]] as [string, string][]) : []),
    ];
    y = infoBlock(masDoc, y, masFields);
    const pic = pictures[idx];
    if (pic?.dataUrl) {
      const f = containBox(pic.width, pic.height, { x: 14, y, w: 92, h: 57.5 });
      masDoc.addImage(pic.dataUrl, 'JPEG', f.x, f.y, f.w, f.h);
    }
    masDoc.setFont('helvetica', 'bold');
    masDoc.setFontSize(11);
    masDoc.setTextColor(...rgb(NAVY));
    masDoc.text(masDoc.splitTextToSize(`${b.sn}  ${itemText(b)}`, 84).slice(0, 3), 112, y + 6);
    masDoc.setFont('helvetica', 'normal');
    masDoc.setFontSize(8.2);
    masDoc.setTextColor(...rgb(INK));
    masDoc.text(masDoc.splitTextToSize(b.division === 'fitout' ? b.description : brandModel(b), 84).slice(0, 8), 112, y + 22);
    y += 62;
    autoTable(masDoc, {
      startY: y,
      theme: 'grid',
      margin: { left: 14, right: 14 },
      styles: { fontSize: 8.2, cellPadding: 2, lineColor: rgb(LINE), lineWidth: 0.15, textColor: rgb(INK), overflow: 'linebreak' },
      headStyles: { fillColor: rgb(NAVY), textColor: 255 },
      head: [['Parameter', 'Specification']],
      body: [
        ['BOQ Ref / Division', `${b.sn} — ${DIVISIONS.find((d) => d.key === b.division)?.shortTitle ?? b.division}`],
        ['Brand & Model', brandModel(b)],
        ['Finishes', b.finishes.map((f) => `${f.role}: ${f.code} (${f.name})`).join('\n') || 'Manufacturer standard'],
        ['Quantity', `${b.qty} ${b.unit}`],
        ['Location', b.tagKeys?.length && b.division !== 'fitout' ? `Tagged ${b.sn} on the annotated plan` : 'As per drawings'],
        ...(snap.productSource.has(b.sn) ? [['Product source', snap.productSource.get(b.sn)!]] : []),
        ['Samples / data sheets', 'Attached: [ ] sample  [ ] data sheet  [ ] shop drawing'],
      ],
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 46, fillColor: rgb(SOFT) } },
    });
    actionBlock(masDoc, lastY(masDoc, y + 40) + 6, `MATERIAL APPROVAL SHEET · ${refCode}`, 'Consultant action', ['A  Approved', 'B  Approved as noted', 'C  Revise & resubmit', 'D  Rejected'], [
      `Submitted by (${snap.originatorName || project.contractor || snap.company})`,
      `Reviewed by (${project.consultant || 'Consultant'})`,
      `Approved by (${snap.clientRepName || project.client})`,
    ]);
  });
  stampPages(masDoc, `${snap.title} · Material Approval Sheets · ${project.revision} · ${snap.dateStr}`);

  // MIR, WIR, Delivery Note: one schedule of every line
  const makeScheduleSubmittal = (opts: {
    title: string;
    docRef: string;
    statusLabel: string;
    fields: [string, string][];
    actionTitle: string;
    outcomes: string[];
    parties: string[];
    footer: string;
  }) => {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    let y = header(doc, opts.title, opts.docRef);
    y = infoBlock(doc, y, [
      ['Project', clip(snap.title, 46)],
      ['Document No.', `${opts.docRef} · ${project.revision}`],
      ...(snap.projectNumber ? ([['Project No.', snap.projectNumber], ['Location / Zone', snap.locationZone || 'Project site']] as [string, string][]) : []),
      ...opts.fields,
    ]);
    const docTitle = `${opts.title} · ${opts.docRef}`;
    autoTable(doc, {
      startY: y,
      theme: 'grid',
      margin: { left: 12, right: 12, top: 22 },
      // Later pages of a long schedule carry the document's title.
      didDrawPage: (data: { pageNumber: number }) => {
        if (data.pageNumber > 1) continuation(doc, docTitle);
      },
      styles: { fontSize: 7.4, cellPadding: 1.6, lineColor: rgb(LINE), lineWidth: 0.12, textColor: rgb(INK), overflow: 'linebreak', valign: 'middle' },
      headStyles: { fillColor: rgb(NAVY), textColor: 255, fontStyle: 'bold' },
      head: [['Ref', 'Item', 'Brand & Model', 'Finishes', 'Qty', 'Unit', 'Status']],
      body: divisionRows(snap, 7, (b) => [
        b.sn,
        itemText(b),
        brandModel(b),
        b.finishes.map((f) => `${f.role}: ${f.code}`).join('; '),
        String(b.qty),
        b.unit,
        opts.statusLabel,
      ]),
      columnStyles: {
        0: { halign: 'center', cellWidth: 11 },
        1: { cellWidth: 46 },
        2: { cellWidth: 40 },
        4: { halign: 'center', cellWidth: 13 },
        5: { halign: 'center', cellWidth: 11 },
        6: { halign: 'center', cellWidth: 20 },
      },
    } as never);
    actionBlock(doc, lastY(doc, 200) + 6, docTitle, opts.actionTitle, opts.outcomes, opts.parties);
    stampPages(doc, `${snap.title} · ${opts.footer} · ${snap.dateStr}`);
    return doc.output('blob');
  };

  return [
    { path: 'Submittals/MAS.pdf', blob: masDoc.output('blob') },
    {
      path: 'Submittals/MIR.pdf',
      blob: makeScheduleSubmittal({
        title: 'MATERIAL INSPECTION REQUEST',
        docRef: snap.mirReference || 'MIR-001',
        statusLabel: '[ ] Pass',
        fields: [
          ['Inspection location', snap.locationZone || 'Site store / delivery point'],
          ['Inspection date & time', ''],
          ['Client', project.client],
          ...(project.contractor ? ([['Contractor', project.contractor]] as [string, string][]) : []),
          ...(project.consultant ? ([['Consultant', project.consultant]] as [string, string][]) : []),
          ...(snap.siteEngineer ? ([['Site Engineer', snap.siteEngineer]] as [string, string][]) : []),
        ],
        actionTitle: 'Inspection result',
        outcomes: ['Accepted', 'Accepted with comments', 'Rejected'],
        parties: [
          `Contractor QA/QC (${snap.originatorName || project.contractor || snap.company})`,
          `Inspected by (${project.consultant || snap.clientRepName || 'Consultant'})`,
        ],
        footer: 'Material Inspection Request',
      }),
    },
    {
      path: 'Submittals/WIR.pdf',
      blob: makeScheduleSubmittal({
        title: 'WORK INSPECTION REQUEST',
        docRef: snap.wirReference || 'WIR-001',
        statusLabel: '[ ] Approved',
        fields: [
          ['Area / level', snap.locationZone || 'As per annotated plan'],
          ['Inspection date & time', ''],
          ['Client', project.client],
          ...(project.contractor ? ([['Contractor', project.contractor]] as [string, string][]) : []),
          ...(project.consultant ? ([['Consultant', project.consultant]] as [string, string][]) : []),
          ...(snap.siteEngineer ? ([['Site Engineer', snap.siteEngineer]] as [string, string][]) : []),
        ],
        actionTitle: 'Inspection result',
        outcomes: ['Work accepted', 'Accepted with comments', 'Not accepted, re-inspect'],
        parties: [
          `Requested by (${snap.siteEngineer || project.contractor || snap.company})`,
          `Inspected by (${project.consultant || snap.clientRepName || 'Consultant'})`,
        ],
        footer: 'Work Inspection Request',
      }),
    },
    {
      path: 'Submittals/Delivery_Note.pdf',
      blob: makeScheduleSubmittal({
        title: 'DELIVERY NOTE',
        docRef: snap.dnReference || 'DN-001',
        statusLabel: '[ ] Good',
        fields: [
          ['Delivered to', snap.locationZone || 'Project site'],
          ['Delivery date', ''],
          ['Supplier', project.contractor || snap.company],
          ['Vehicle / driver', ''],
        ],
        actionTitle: 'Condition on receipt',
        outcomes: ['Received in good condition', 'Received with remarks', 'Refused'],
        parties: [
          `Delivered by (${project.contractor || snap.company})`,
          `Received by (${snap.siteEngineer || snap.clientRepName || 'Site Store Keeper'})`,
        ],
        footer: 'Delivery Note',
      }),
    },
  ];
}

// ------------------------------------------------------------------ FF&E Schedule & Mood Board & Catalogue Links

async function makeFfeScheduleBlob(snap: ReturnType<typeof resolveSnapshotData>, pics: Map<string, Picture>): Promise<Blob> {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = snap.company;
  const ws = wb.addWorksheet('FF&E Schedule', { properties: { tabColor: { argb: `FF${ACCENT}` } } });
  const headers = ['Ref', 'Image', 'Division', 'Brand', 'Model', 'Description', 'Official Brand Finishes', 'Qty', 'Unit', `Rate (${snap.currency})`, `Amount (${snap.currency})`];
  ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  ws.mergeCells(1, 1, 1, headers.length);
  ws.getCell(1, 1).value = `${snap.title} — FF&E & Finish Schedule`;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: `FF${NAVY}` } };
  ws.getRow(1).height = snap.companyLogo || snap.clientLogo ? 32 : 24;
  ws.mergeCells(2, 1, 2, headers.length);
  ws.getCell(2, 1).value = [
    snap.projectNumber ? `Project No: ${snap.projectNumber}` : '',
    snap.client ? `Client: ${snap.client}` : '',
    snap.locationZone || '',
    `Rev: ${snap.revision}`,
    `Date: ${snap.dateStr}`,
  ]
    .filter(Boolean)
    .join('  ·  ');
  ws.getCell(2, 1).font = { size: 9.5, color: { argb: `FF${MUTED}` } };
  ws.getRow(2).height = 18;
  if (snap.companyLogo) {
    try {
      const id = wb.addImage({ base64: snap.companyLogo.base64, extension: snap.companyLogo.ext });
      const s = Math.min(110 / snap.companyLogo.width, 40 / snap.companyLogo.height);
      ws.addImage(id, { tl: { col: headers.length - (snap.clientLogo ? 2.15 : 1.1), row: 0.1 }, ext: { width: Math.round(snap.companyLogo.width * s), height: Math.round(snap.companyLogo.height * s) }, editAs: 'oneCell' });
    } catch { /* ignore */ }
  }
  if (snap.clientLogo) {
    try {
      const id = wb.addImage({ base64: snap.clientLogo.base64, extension: snap.clientLogo.ext });
      const s = Math.min(105 / snap.clientLogo.width, 40 / snap.clientLogo.height);
      ws.addImage(id, { tl: { col: headers.length - 1.05, row: 0.1 }, ext: { width: Math.round(snap.clientLogo.width * s), height: Math.round(snap.clientLogo.height * s) }, editAs: 'oneCell' });
    } catch { /* ignore */ }
  }
  [9, 16, 18, 18, 22, 42, 34, 10, 9, 14, 16].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const hr = ws.getRow(3);
  hr.values = headers;
  hr.height = 24;
  hr.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${NAVY}` } };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });

  snap.boqRows.forEach((b, i) => {
    const r = 4 + i;
    const xr = ws.getRow(r);
    const finishText = b.finishes.map((f) => `${f.role}: ${f.code} (${f.name})`).join(' | ');
    const amount = lineAmount(b);
    xr.values = [b.sn, '', DIVISIONS.find((d) => d.key === b.division)?.shortTitle ?? b.division, b.brand, b.model, b.description, finishText, b.qty, b.unit, b.rate, { formula: `ROUND(H${r}*J${r},2)`, result: amount }];
    xr.height = 62;
    // The line's picture (product photo, model view or outline), else its finish card
    const pic = pics.get(b.sn);
    const image = pic ? pictureJpeg(pic, 208, 148) : renderSwatchCardJpeg(b).dataUrl;
    if (image) {
      const id = wb.addImage({ base64: image.split(',')[1], extension: 'jpeg' });
      ws.addImage(id, { tl: { col: 1.08, row: r - 1 + 0.08 }, ext: pic ? { width: 104, height: 74 } : { width: 104, height: 65 }, editAs: 'oneCell' });
    }
    xr.eachCell((cell, col) => {
      cell.font = { size: 9.5, color: { argb: `FF${INK}` } };
      cell.alignment = { vertical: 'middle', wrapText: [6, 7].includes(col), horizontal: [6, 7].includes(col) ? 'left' : 'center' };
      if (col === 10 || col === 11) cell.numFmt = '#,##0.00';
    });
  });
  const lastRow = 3 + snap.boqRows.length;
  const tr = ws.getRow(lastRow + 2);
  tr.getCell(10).value = `Total (${snap.currency}, excl. VAT)`;
  tr.getCell(11).value = {
    formula: `SUM(K4:K${lastRow})`,
    result: Math.round(snap.boqRows.reduce((sum, b) => sum + lineAmount(b), 0) * 100) / 100,
  };
  tr.getCell(11).numFmt = '#,##0.00';
  [10, 11].forEach((c) => {
    tr.getCell(c).font = { bold: true, size: 10, color: { argb: `FF${NAVY}` } };
    tr.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${SOFT}` } };
  });
  ws.views = [{ state: 'frozen', ySplit: 3 }];

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

async function makeMoodBoardPdfBlob(snap: ReturnType<typeof resolveSnapshotData>, pics: Map<string, Picture>, heroImg?: string): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  const W = doc.internal.pageSize.getWidth();
  const H = doc.internal.pageSize.getHeight();
  const top = (sub: string) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.setTextColor(...rgb(NAVY));
    doc.text(clip(snap.title, 60), 15, 20);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.5);
    doc.setTextColor(...rgb(MUTED));
    const subLine = [
      sub,
      snap.projectNumber || '',
      snap.client ? `Client: ${snap.client}` : '',
      snap.locationZone || '',
      snap.revision,
      snap.dateStr,
    ]
      .filter(Boolean)
      .join('  ·  ');
    doc.text(clip(subLine, 118), 15, 27);
    doc.setDrawColor(...rgb(snap.accentHex));
    doc.setLineWidth(0.9);
    doc.line(15, 31, 72, 31);

    // Dual logos top-right on A3 Mood Board header
    let rx = W - 15;
    if (snap.clientLogo) {
      const f = containBox(snap.clientLogo.width, snap.clientLogo.height, { x: rx - 42, y: 10, w: 42, h: 17 });
      try {
        doc.addImage(snap.clientLogo.dataUrl, snap.clientLogo.format, f.x, f.y, f.w, f.h);
        rx = f.x - 8;
      } catch { /* ignore */ }
    }
    if (snap.companyLogo) {
      const f = containBox(snap.companyLogo.width, snap.companyLogo.height, { x: rx - 44, y: 10, w: 44, h: 17 });
      if (snap.companyLogoIsLight) {
        doc.setFillColor(...rgb(NAVY));
        doc.roundedRect(f.x - 2, f.y - 1.5, f.w + 4, f.h + 3, 1.8, 1.8, 'F');
      }
      try {
        doc.addImage(snap.companyLogo.dataUrl, snap.companyLogo.format, f.x, f.y, f.w, f.h);
      } catch { /* ignore */ }
    }
  };

  // Materials only: preliminaries carry no finish to choose.
  const moodRows = snap.boqRows.filter((b) => !/^MOB\b/.test(b.code));
  // Each finish once, with the lines that use it.
  const palette = new Map<string, { role: string; code: string; name: string; hex: string; refs: string[] }>();
  for (const b of moodRows) {
    for (const f of b.finishes) {
      const k = `${f.code}|${f.name}`.toLowerCase();
      const entry = palette.get(k) ?? { role: f.role, code: f.code, name: f.name, hex: f.hex, refs: [] };
      if (!entry.refs.includes(b.sn)) entry.refs.push(b.sn);
      palette.set(k, entry);
    }
  }
  const finishes = [...palette.values()].sort((a, b) => b.refs.length - a.refs.length);

  const refsText = (refs: string[]) => (refs.length > 10 ? `${refs.slice(0, 10).join(', ')} +${refs.length - 10}` : refs.join(', '));
  const swatchTile = (f: (typeof finishes)[number], x: number, y: number, w: number, h: number) => {
    doc.setDrawColor(...rgb(LINE));
    doc.setLineWidth(0.3);
    doc.roundedRect(x, y, w, h, 2, 2, 'S');
    doc.setFillColor(...rgb(f.hex));
    doc.rect(x + 3, y + 3, w - 6, h - 27, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...rgb(NAVY));
    doc.text(clip(f.code, 30), x + 3, y + h - 18);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...rgb(INK));
    doc.text(clip(`${f.role} · ${f.name}`, 40), x + 3, y + h - 12.5);
    doc.setTextColor(...rgb(MUTED));
    doc.text(doc.splitTextToSize(`Used on ${refsText(f.refs)}`, w - 6).slice(0, 2), x + 3, y + h - 7);
  };

  // Page 1: the model and the palette
  top('Mood Board · Finish Palette');
  let heroBottom = 38;
  if (heroImg) {
    const j = await imageToJpegData(heroImg, 1800);
    if (j?.dataUrl) {
      const f = containBox(j.width, j.height, { x: 15, y: 38, w: 230, h: 175 });
      doc.addImage(j.dataUrl, 'JPEG', f.x, f.y, f.w, f.h);
      heroBottom = f.y + f.h;
    }
  }
  const tileW = 52;
  const tileH = 58;
  // Three columns beside the model, then rows of four under it while they fit.
  const slots: [number, number][] = [];
  for (let k = 0; k < 12; k++) slots.push([255 + (k % 3) * (tileW + 4), 38 + Math.floor(k / 3) * (tileH + 4)]);
  for (let rowY = heroBottom + 6; rowY + tileH <= H - 12; rowY += tileH + 4) {
    for (let c = 0; c < 4; c++) slots.push([15 + c * (tileW + 4.5), rowY]);
  }
  const perPage1 = Math.min(slots.length, finishes.length);
  finishes.slice(0, perPage1).forEach((f, k) => swatchTile(f, slots[k][0], slots[k][1], tileW, tileH));
  // More finishes than fit beside the model continue on their own page.
  for (let start = perPage1; start < finishes.length; start += 24) {
    doc.addPage();
    top('Mood Board · Finish Palette (continued)');
    finishes.slice(start, start + 24).forEach((f, k) => {
      swatchTile(f, 15 + (k % 6) * (tileW + 14), 38 + Math.floor(k / 6) * (tileH + 6), tileW + 10, tileH);
    });
  }

  // Products: each line's picture with its ref, name and quantity.
  const shown = moodRows.filter((b) => pics.has(b.sn));
  const prodCols = 6;
  const prodGap = 6;
  const prodW = (W - 30 - prodGap * (prodCols - 1)) / prodCols;
  const prodH = 72;
  const prodImgH = 50;
  for (let start = 0; start < shown.length; start += prodCols * 3) {
    doc.addPage();
    top(start ? 'Mood Board · Products (continued)' : 'Mood Board · Products');
    shown.slice(start, start + prodCols * 3).forEach((b, k) => {
      const x = 15 + (k % prodCols) * (prodW + prodGap);
      const y = 38 + Math.floor(k / prodCols) * (prodH + 8);
      const p = pics.get(b.sn)!;
      doc.setDrawColor(...rgb(LINE));
      doc.setLineWidth(0.3);
      doc.roundedRect(x, y, prodW, prodH, 2, 2, 'S');
      const jpg = pictureJpeg(p, 480, 400);
      if (jpg) {
        const f = containBox(480, 400, { x: x + 3, y: y + 3, w: prodW - 6, h: prodImgH });
        doc.addImage(jpg, 'JPEG', f.x, f.y, f.w, f.h);
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(...rgb(NAVY));
      doc.text(doc.splitTextToSize(`${b.sn}  ${itemText(b).replace(/,\s*[~Ø].*$/, '')}`, prodW - 6).slice(0, 2), x + 3, y + prodImgH + 8);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(...rgb(MUTED));
      const note = PICTURE_NOTE[p.kind];
      let caption = clip(`${b.qty} ${b.unit} · ${b.brand}${note ? ` · ${note.toLowerCase()}` : ''}`, 52);
      while (caption.length > 12 && doc.getTextWidth(caption) > prodW - 6) caption = `${caption.slice(0, -2).trimEnd()}…`;
      doc.text(caption, x + 3, y + prodH - 3.5);
    });
  }

  // Selections: lines that share a finish set, together, in two columns.
  const sets = new Map<string, { finishes: StandaloneBoqRow['finishes']; rows: StandaloneBoqRow[] }>();
  for (const b of moodRows) {
    const k = b.finishes.map((f) => `${f.role}:${f.code}`).join('|') || 'standard';
    const s = sets.get(k) ?? { finishes: b.finishes, rows: [] };
    s.rows.push(b);
    sets.set(k, s);
  }
  doc.addPage();
  top('Mood Board · Selections by Finish');
  const colGap = 8;
  const colW = (W - 30 - colGap) / 2;
  const swW = 30;
  const colY = [40, 40];
  let col = 0;
  for (const set of sets.values()) {
    const shown = set.finishes.slice(0, 3);
    const textX = 4 + Math.max(1, shown.length) * (swW + 3) + 3;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    const textLines = set.rows.flatMap((b) => doc.splitTextToSize(`${b.sn}  ${itemText(b)}  ·  ${b.qty} ${b.unit}`, colW - textX - 4) as string[]);
    const blockH = Math.max(36, 10 + textLines.length * 4.8);
    if (colY[col] + blockH > H - 12) {
      if (col === 0 && colY[1] + blockH <= H - 12) col = 1;
      else {
        doc.addPage();
        top('Mood Board · Selections by Finish (continued)');
        colY[0] = 40;
        colY[1] = 40;
        col = 0;
      }
    }
    const x = 15 + col * (colW + colGap);
    const y = colY[col];
    doc.setDrawColor(...rgb(LINE));
    doc.setLineWidth(0.3);
    doc.roundedRect(x, y, colW, blockH, 2, 2, 'S');
    shown.forEach((f, i) => {
      const sx = x + 4 + i * (swW + 3);
      doc.setFillColor(...rgb(f.hex));
      doc.setDrawColor(...rgb(LINE));
      doc.rect(sx, y + 4, swW, blockH - 15, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7);
      doc.setTextColor(...rgb(INK));
      doc.text(clip(f.code, 20), sx, y + blockH - 7);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.setTextColor(...rgb(MUTED));
      doc.text(clip(f.role, 24), sx, y + blockH - 3.5);
    });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...rgb(INK));
    doc.text(textLines, x + textX, y + 8);
    colY[col] = y + blockH + 5;
  }
  stampPages(doc, `${snap.title}${snap.projectNumber ? ` · ${snap.projectNumber}` : ''} · ${snap.company} · Mood Board · ${snap.revision} · ${snap.dateStr}`);
  return doc.output('blob');
}

// ------------------------------------------------------------------ Presentation PPTX

async function makePresentationBlob(
  snap: ReturnType<typeof resolveSnapshotData>,
  pics: Map<string, Picture>,
  views: { overview?: string; annotated?: string; annotatedSlide?: string },
  renders: StandaloneRenderEntry[],
): Promise<{ pptx: Blob; pdf: Blob | null }> {
  const PptxGenJS = (await import('pptxgenjs')).default;
  // recorded as it is built, so the same slides are also drawn into a PDF (slide-deck-pdf.ts)
  const pres = recordDeck(new PptxGenJS());
  pres.layout = 'LAYOUT_WIDE';
  pres.author = snap.company;
  // pptxgenjs writes the company into docProps/app.xml unescaped: an "&" there makes the
  // file invalid (PowerPoint asks to repair it, cloud editors refuse it).
  pres.company = snap.company.replace(/&/g, 'and').replace(/[<>]/g, '');
  pres.title = `${snap.title} - Design & Build`;

  // Cover
  const cover = pres.addSlide();
  cover.background = { color: NAVY };
  const hero = renders[0]?.imageUrl || views.overview;
  if (hero) {
    const j = await imageToJpegData(hero, 1800);
    if (j?.dataUrl) cover.addImage({ data: j.dataUrl, x: 0, y: 0, w: 13.333, h: 7.5 });
  }
  // Dual Company + Client Logos on top cover header pills
  if (snap.companyLogoOnDark) {
    const f = containBox(snap.companyLogoOnDark.width, snap.companyLogoOnDark.height, { x: 0.62, y: 0.42, w: 2.3, h: 0.72 });
    const useLightPill = !snap.companyLogoIsLight && snap.companyLogoOnDark === snap.companyLogo;
    cover.addShape(pres.ShapeType.rect, {
      x: 0.5,
      y: 0.34,
      w: 2.54,
      h: 0.88,
      fill: { color: useLightPill ? 'FFFFFF' : NAVY, transparency: useLightPill ? 6 : 22 },
      line: { color: useLightPill ? LINE : NAVY, transparency: 100 },
    });
    cover.addImage({ data: snap.companyLogoOnDark.dataUrl, ...f });
  }
  if (snap.clientLogo) {
    const f = containBox(snap.clientLogo.width, snap.clientLogo.height, { x: 10.42, y: 0.42, w: 2.25, h: 0.72 });
    cover.addShape(pres.ShapeType.rect, {
      x: 10.28,
      y: 0.34,
      w: 2.55,
      h: 0.88,
      fill: { color: 'FFFFFF', transparency: 6 },
      line: { color: LINE, transparency: 100 },
    });
    cover.addImage({ data: snap.clientLogo.dataUrl, ...f });
  }
  cover.addShape(pres.ShapeType.rect, { x: 0.5, y: 4.5, w: 7.6, h: 2.45, fill: { color: NAVY, transparency: 15 }, line: { color: NAVY, transparency: 100 } });
  cover.addText('DESIGN & BUILD PROPOSAL', { x: 0.8, y: 4.7, w: 6.8, h: 0.35, fontSize: 12, bold: true, color: 'A5B4FC', charSpacing: 2 });
  cover.addText(clip(snap.title, 65), { x: 0.8, y: 5.08, w: 6.8, h: 0.9, fontSize: 26, bold: true, color: 'FFFFFF', fit: 'shrink' });
  cover.addText(
    [
      snap.projectNumber || '',
      snap.client ? `Client: ${snap.client}` : '',
      snap.locationZone || '',
      snap.revision,
      snap.dateStr,
      snap.company,
    ]
      .filter(Boolean)
      .join(' · '),
    { x: 0.8, y: 6.1, w: 7.0, h: 0.5, fontSize: 11, color: 'CBD5E1' },
  );

  const stampSlideChrome = (slide: ReturnType<typeof pres.addSlide>, dark = false) => {
    const logo = dark ? snap.companyLogoOnDark : snap.companyLogo;
    if (logo) {
      const f = containBox(logo.width, logo.height, { x: 11.45, y: 0.24, w: 1.45, h: 0.48 });
      if (!dark && snap.companyLogoIsLight) {
        slide.addShape(pres.ShapeType.rect, { x: f.x - 0.08, y: f.y - 0.05, w: f.w + 0.16, h: f.h + 0.1, fill: { color: NAVY }, line: { color: NAVY, transparency: 100 } });
      }
      slide.addImage({ data: logo.dataUrl, ...f });
    }
    slide.addText(
      [snap.title, snap.projectNumber || '', snap.client || '', snap.company, snap.revision].filter(Boolean).join('  ·  '),
      { x: 0.5, y: 7.15, w: 12.3, h: 0.25, fontSize: 8, color: dark ? '94A3B8' : MUTED },
    );
  };

  // 3D Geometry & Surface Takeoff Slide
  if (views.overview) {
    const s = pres.addSlide();
    stampSlideChrome(s);
    s.addText('3D Model & Pure Geometric Takeoff', { x: 0.5, y: 0.35, w: 10, h: 0.55, fontSize: 22, bold: true, color: NAVY });
    const j = await imageToJpegData(views.overview, 1600);
    if (j?.dataUrl) {
      const f = containBox(j.width, j.height, { x: 0.5, y: 1.2, w: 8.2, h: 5.6 });
      s.addImage({ data: j.dataUrl, ...f });
    }
    const facts: [string, string][] = [
      [`${snap.takeoff.netFloorAreaM2.toFixed(1)} m²`, 'Net 3D Floor Slab Area'],
      [`${snap.takeoff.solidWallNetPaintAreaM2.toFixed(1)} m²`, 'Net Solid Wall Paint Area'],
      [`${snap.takeoff.glassPartitionAreaM2.toFixed(1)} m²`, 'Curved & Straight Glass Partitions'],
      [`${snap.takeoff.doors.total} · ${snap.takeoff.windows.total}`, 'Doors & Windows Installed'],
      [`${snap.takeoff.furnitureTotalCount}`, 'Furniture & Fit-Out Elements'],
    ];
    facts.forEach(([val, lbl], i) => {
      const fy = 1.3 + i * 1.05;
      s.addText(val, { x: 9.1, y: fy, w: 3.8, h: 0.5, fontSize: 24, bold: true, color: ACCENT });
      s.addText(lbl, { x: 9.1, y: fy + 0.48, w: 3.8, h: 0.3, fontSize: 11, color: MUTED });
    });
  }

  // The plan, every piece tagged with its BOQ line, the key beside it as text
  if (views.annotated) {
    const s = pres.addSlide();
    stampSlideChrome(s);
    s.addText('Furniture Layout, Keyed to the BOQ', { x: 0.5, y: 0.35, w: 10.5, h: 0.55, fontSize: 22, bold: true, color: NAVY });
    const key = planLayout(snap.safeNodes, snap.boqRows)?.key ?? [];
    const keyed = Boolean(views.annotatedSlide && key.length);
    const j = await imageToJpegData(keyed ? views.annotatedSlide! : views.annotated, 2400);
    if (j?.dataUrl) {
      const f = containBox(j.width, j.height, keyed ? { x: 0.4, y: 1.05, w: 8.0, h: 6.15 } : { x: 0.4, y: 1.05, w: 12.5, h: 6.15 });
      s.addImage({ data: j.dataUrl, ...f });
    }
    if (keyed) {
      const lines = key.map((k) => `${k.ref}  ${k.label}  ×${k.qty}`);
      const two = lines.length > 28;
      const perCol = two ? Math.ceil(lines.length / 2) : lines.length;
      const cols = two ? [lines.slice(0, perCol), lines.slice(perCol)] : [lines];
      const fontSize = lines.length > 64 ? 6 : two ? 7.5 : 9.5;
      cols.forEach((col, c) => {
        s.addText(col.map((text) => ({ text, options: { breakLine: true } })), {
          x: 8.6 + c * 2.2, y: 1.1, w: two ? 2.15 : 4.3, h: 6.1, fontSize, color: INK, valign: 'top', margin: 0,
        });
      });
    }
  }

  // Renders
  for (let i = 0; i < renders.length; i++) {
    const rs = pres.addSlide();
    rs.background = { color: NAVY };
    const j = await imageToJpegData(renders[i].imageUrl, 1800);
    if (j?.dataUrl) {
      const f = containBox(j.width, j.height, { x: 0.4, y: 0.35, w: 12.5, h: 6.3 });
      rs.addImage({ data: j.dataUrl, ...f });
    }
    rs.addText(`Perspective ${String(i + 1).padStart(2, '0')} · ${renders[i].style || 'Photorealistic'}`, { x: 0.5, y: 6.8, w: 8, h: 0.35, fontSize: 11, color: 'CBD5E1' });
  }

  // Division Cards
  for (const div of DIVISIONS) {
    const items = snap.boqRows.filter((b) => b.division === div.key);
    for (let start = 0; start < items.length; start += 6) {
      const ds = pres.addSlide();
      stampSlideChrome(ds);
      ds.addText(div.shortTitle, { x: 0.5, y: 0.35, w: 10, h: 0.55, fontSize: 22, bold: true, color: NAVY });
      items.slice(start, start + 6).forEach((b, k) => {
        const col = k % 3;
        const row = Math.floor(k / 3);
        const x = 0.5 + col * 4.16;
        const y = 1.25 + row * 2.85;
        ds.addShape(pres.ShapeType.rect, { x, y, w: 4.0, h: 2.7, fill: { color: 'FFFFFF' }, line: { color: LINE, width: 0.75 } });
        const card = renderSwatchCardJpeg(b, pics.get(b.sn), 600, 251);
        if (card.dataUrl) ds.addImage({ data: card.dataUrl, x: x + 0.15, y: y + 0.1, w: 3.7, h: 1.55 });
        ds.addText(clip(`${b.sn}  ${itemText(b).replace(/,\s*[~Ø].*$/, '')}`, 40), { x: x + 0.15, y: y + 1.72, w: 3.7, h: 0.3, fontSize: 11, bold: true, color: NAVY });
        ds.addText(clip(b.division === 'fitout' ? `${b.brand} · ${b.code}` : `${b.brand} · ${itemText(b).replace(/^[^,]*,\s*/, '')}`, 88), { x: x + 0.15, y: y + 2.02, w: 3.7, h: 0.35, fontSize: 8.5, color: MUTED });
        ds.addText(`${b.qty} ${b.unit} · ${snap.currency} ${money(lineAmount(b))}`, { x: x + 0.15, y: y + 2.38, w: 3.7, h: 0.25, fontSize: 9, bold: true, color: INK });
      });
    }
  }

  const ab = await pres.write({ outputType: 'arraybuffer' });
  const pptx = new Blob([ab as ArrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
  let pdf: Blob | null = null;
  try {
    pdf = await deckToPdfBlob(pres);
  } catch (e) {
    console.warn('[export] presentation PDF', e);
  }
  return { pptx, pdf };
}

// ------------------------------------------------------------------ Audit PDF

async function makeExtractionAuditPdfBlob(snap: ReturnType<typeof resolveSnapshotData>, pics: Map<string, Picture>): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const startY = drawBrandedPdfBanner(
    doc,
    snap,
    'EXTRACTION & 3D GEOMETRIC AUDIT',
    [snap.title, snap.projectNumber || '', snap.client ? `Client: ${snap.client}` : '', snap.revision, snap.dateStr].filter(Boolean).join(' · '),
  );

  const t = snap.takeoff;
  const san = t.sanitaryCounts;
  const fittings = san.wc + san.basin + (san.shower ?? 0) + (san.bathtub ?? 0) + (san.urinal ?? 0);
  const pieceLines = snap.boqRows.filter((b) => b.tagKeys?.some((k) => k.startsWith('type:'))).length;
  const plan = planLayout(snap.safeNodes, snap.boqRows);
  const tagged = plan ? plan.items.filter((i) => i.ref).length : 0;
  const pictureCount = (kind: Picture['kind']) => [...pics.values()].filter((p) => p.kind === kind).length;
  autoTable(doc, {
    startY,
    theme: 'grid',
    margin: { left: 14, right: 14 },
    styles: { fontSize: 8.6, cellPadding: 2.2, lineColor: rgb(LINE), lineWidth: 0.12, textColor: rgb(INK), overflow: 'linebreak', valign: 'middle' },
    headStyles: { fillColor: rgb(NAVY), textColor: 255 },
    head: [['Measured in the 3D model', 'Value', 'How it is measured']],
    body: [
      [
        'Floor area (Net Internal)',
        `${t.netFloorAreaM2.toFixed(2)} m²`,
        t.measurementMethod === 'enclosed-rooms' && t.grossEnclosedAreaM2
          ? `Measured across ${t.roomCount ?? 1} enclosed spaces via 2D wall-enclosure flood-fill (Gross enclosed ${t.grossEnclosedAreaM2.toFixed(2)} m² minus ${t.wallFootprintAreaM2?.toFixed(2) ?? '0.00'} m² solid wall & column footprint; exterior courtyards/notches excluded${t.slabBoxAreaM2 ? `; raw ROI slab box was ${t.slabBoxAreaM2.toFixed(2)} m²` : ''})`
          : 'Area of the floor slab outline (85% of the walls\' extent when the model has no slab)',
      ],
      ...(t.wetFloorAreaM2 && t.wetFloorAreaM2 > 0
        ? [['Wet / dry floor split', `Wet ${t.wetFloorAreaM2.toFixed(2)} m² · Dry ${(t.dryFloorAreaM2 ?? 0).toFixed(2)} m²`, 'Wet areas identified from enclosed rooms containing WC, basin, shower, bath or kitchen fittings']]
        : []),
      ['Ceiling area', `${t.ceilingAreaM2.toFixed(2)} m²`, 'Matches Net Internal Floor Area across enclosed spaces'],
      [
        'Solid walls',
        `${t.solidWallLengthLm.toFixed(2)} lm · ${t.solidWallGrossAreaM2.toFixed(2)} m²`,
        t.measurementMethod === 'enclosed-rooms'
          ? `${t.wallsTotalCount} walls (curved along arc); each side probed against enclosed interior (1× exterior perimeter face, 2× internal partition faces)`
          : `${t.wallsTotalCount} walls; curved walls along the arc. Area: both faces of internal walls, 1.5 × the face of perimeter walls`,
      ],
      ['Wall paint', `${t.solidWallNetPaintAreaM2.toFixed(2)} m²`, 'Interior solid wall face area less door (1×/2× per host wall) and window openings'],
      ['Glass partitions', `${t.glassPartitionLengthLm.toFixed(2)} lm · ${t.glassPartitionAreaM2.toFixed(2)} m²`, 'Length along the arc for curved glass; one face'],
      [
        'Skirting',
        `${t.skirtingLengthLm.toFixed(2)} lm`,
        t.measurementMethod === 'enclosed-rooms'
          ? 'Exact sum of interior-facing solid wall lengths (1× perimeter, 2× internal partitions), less door opening widths'
          : '1.4 × the solid wall length, less both sides of each door opening',
      ],
      ['Doors · windows', `${t.doors.total} · ${t.windows.total}`, t.doors.podGlass ? `${t.doors.podGlass} of the doors are glass or pod doors` : 'Counted in the model'],
      ['Sanitary fittings', `${san.wc} WC · ${san.basin} basin · ${san.shower ?? 0} shower · ${san.bathtub ?? 0} bath · ${san.urinal ?? 0} urinal`, 'Counted in the model; each kind on its own BOQ line'],
      ['Furniture and joinery', `${t.furnitureTotalCount - fittings} pieces · ${pieceLines} BOQ lines`, 'Pieces of one kind within 10% in size share a line'],
      ['Annotated plan', plan ? `${tagged} of ${plan.items.length} pieces tagged` : 'No walls to draw', 'Each tag is the BOQ ref of the line that counts the piece'],
      ['Pictures', `${pictureCount('photo')} placed products · ${pictureCount('proposed')} proposed products · ${pictureCount('reference')} catalogue references · ${pictureCount('model')} model views · ${pictureCount('outline')} outlines`, 'From BOQ Flow\'s brand database (the product placed or proposed, or a catalogue picture of the kind), else the 3D model, else the drawn outline'],
    ],
    columnStyles: { 0: { cellWidth: 40, fontStyle: 'bold' }, 1: { cellWidth: 58 } },
  } as never);
  stampPages(doc, `${snap.title} · Extraction Audit · ${snap.dateStr}`);
  return doc.output('blob');
}

// ------------------------------------------------------------------ Public Dispatcher

/** Re-encode any browser-decodable logo (SVG, WebP, or quirky-CRC PNG from BOQ v2) to a valid PNG data URL. */
async function normalizeBrowserLogo(dataUrl?: string): Promise<{ dataUrl: string; width: number; height: number } | null> {
  if (!dataUrl || typeof document === 'undefined') return null;
  try {
    const img = await loadImg(dataUrl);
    const natW = Math.max(1, img.naturalWidth || img.width);
    const natH = Math.max(1, img.naturalHeight || img.height);
    const scale = Math.min(1, 720 / Math.max(natW, natH));
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    if (!g) return null;
    g.clearRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL('image/png'), width: w, height: h };
  } catch {
    return null;
  }
}

export async function runStandaloneExport(kind: StandaloneExportKind, ctx: StandaloneExportContext): Promise<{ fileCount: number; filename: string }> {
  const progress = ctx.onProgress || (() => {});
  progress(`Preparing ${kind}…`, 0.08);

  // Normalize browser logos once so SVG / WebP / quirky-CRC PNGs from BOQ v2 always embed cleanly in jsPDF & ExcelJS
  let effectiveCtx = ctx;
  if (typeof document !== 'undefined' && (ctx.projectMeta.companyLogo || ctx.projectMeta.companyLogoWhite || ctx.projectMeta.clientLogo)) {
    const [normComp, normWhite, normClient] = await Promise.all([
      normalizeBrowserLogo(ctx.projectMeta.companyLogo),
      normalizeBrowserLogo(ctx.projectMeta.companyLogoWhite),
      normalizeBrowserLogo(ctx.projectMeta.clientLogo),
    ]);
    effectiveCtx = {
      ...ctx,
      projectMeta: {
        ...ctx.projectMeta,
        ...(normComp ? { companyLogo: normComp.dataUrl, companyLogoWidth: normComp.width, companyLogoHeight: normComp.height } : {}),
        ...(normWhite ? { companyLogoWhite: normWhite.dataUrl } : {}),
        ...(normClient ? { clientLogo: normClient.dataUrl, clientLogoWidth: normClient.width, clientLogoHeight: normClient.height } : {}),
      },
    };
  }

  const snap = resolveSnapshotData(effectiveCtx);
  if (
    kind !== 'Drawing Package' &&
    kind !== 'Scene JSON' &&
    kind !== '3D Model (.glb)' &&
    kind !== '3D Model (.obj)' &&
    kind !== '3D Model (.stl)' &&
    kind !== 'Photorealistic Renders'
  ) {
    progress('Finding products in the brand catalogue…', 0.1);
    await applyBrandCatalogue(snap);
  }
  const views: { overview?: string; plain?: string; annotated?: string; annotatedSlide?: string } = await captureSceneViews(ctx.viewerHandle);
  const renders = ctx.renders || [];
  if (kind === 'Design & Build Presentation' || kind === 'Drawing Package' || kind === 'Full Design & Build Package') {
    try {
      const [compImg, cliImg] = await Promise.all([
        snap.companyLogoOnDark?.dataUrl ? loadImg(snap.companyLogoOnDark.dataUrl).catch(() => null) : Promise.resolve(null),
        snap.clientLogo?.dataUrl ? loadImg(snap.clientLogo.dataUrl).catch(() => null) : Promise.resolve(null),
      ]);
      const planMeta = {
        title: snap.title,
        date: snap.dateStr,
        company: snap.company,
        client: snap.client,
        projectNumber: snap.projectNumber,
        locationZone: snap.locationZone,
        revision: snap.revision,
        accentColor: `#${snap.accentHex}`,
        companyLogoImg: compImg,
        companyLogoIsLight: snap.companyLogoIsLight || Boolean(snap.companyLogoOnDark && snap.companyLogoOnDark !== snap.companyLogo),
        clientLogoImg: cliImg,
      };
      views.annotated = renderAnnotatedPlanPng(snap.safeNodes, snap.boqRows, planMeta);
      if (kind !== 'Drawing Package') {
        views.annotatedSlide = renderAnnotatedPlanPng(snap.safeNodes, snap.boqRows, planMeta, { forSlide: true });
      }
    } catch (e) {
      console.warn('[export] annotated plan', e);
    }
  }

  const getPlanData = () =>
    buildStandaloneProjectPlan(snap.boqRows, snap.takeoff, effectiveCtx.projectMeta);

  // Pictures for the documents that show them, loaded once.
  let picturesJob: Promise<Map<string, Picture>> | null = null;
  const pictures = (): Promise<Map<string, Picture>> => {
    if (!picturesJob) {
      progress('Loading product pictures…', 0.12);
      picturesJob = loadPictures(snap);
    }
    return picturesJob;
  };

  if (kind === 'BOQ Excel') {
    const blob = await makeBoqExcelBlob(snap);
    const filename = `${snap.slug}_Detailed_BOQ.xlsx`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }
  if (kind === 'BOQ Summary') {
    const blob = await makeBoqSummaryPdfBlob(snap);
    const filename = `${snap.slug}_BOQ_Summary.pdf`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }
  if (kind === 'Project Plan (.xlsx)') {
    const blob = await buildStandaloneProjectPlanExcel(getPlanData());
    const filename = `${snap.slug}_Action_and_Project_Plan.xlsx`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }
  if (kind === 'MS Project (.xml)') {
    const blob = buildStandaloneMsProjectXml(getPlanData());
    const filename = `${snap.slug}_MS_Project_Schedule.xml`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }
  if (kind === 'Mood Board') {
    const blob = await makeMoodBoardPdfBlob(snap, await pictures(), renders[0]?.imageUrl || views.overview);
    const filename = `${snap.slug}_Mood_Board.pdf`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }
  if (kind === 'Design & Build Presentation') {
    // the .pptx, and the same slides as a PDF
    const { pptx, pdf } = await makePresentationBlob(snap, await pictures(), views, renders);
    const filename = `${snap.slug}_Design_and_Build_Presentation.pptx`;
    downloadBlob(pptx, filename);
    if (pdf) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      downloadBlob(pdf, filename.replace(/\.pptx$/, '.pdf'));
    }
    return { fileCount: pdf ? 2 : 1, filename };
  }
  if (kind === 'FF&E Schedule') {
    const blob = await makeFfeScheduleBlob(snap, await pictures());
    const filename = `${snap.slug}_FFE_Schedule.xlsx`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }
  if (kind === 'Extraction Audit') {
    const blob = await makeExtractionAuditPdfBlob(snap, await pictures());
    const filename = `${snap.slug}_Extraction_Audit.pdf`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }
  if (kind === '3D Model (.glb)' || kind === '3D Model (.obj)' || kind === '3D Model (.stl)') {
    const fmt = kind === '3D Model (.glb)' ? 'glb' : kind === '3D Model (.obj)' ? 'obj' : 'stl';
    progress(`Exporting full 3D model (.${fmt.toUpperCase()})…`, 0.4);
    const { buildFullScene3DBlob } = await import('@/features/sculta/model-3d-export');
    const blob = await buildFullScene3DBlob(fmt);
    const filename = `${snap.slug}_3D_Model.${fmt}`;
    downloadBlob(blob, filename);
    progress('Download ready', 1);
    return { fileCount: 1, filename };
  }
  if (kind === 'Scene JSON') {
    const blob = new Blob([JSON.stringify(snap.safeNodes, null, 2)], { type: 'application/json' });
    const filename = `${snap.slug}_Pascal_Scene.json`;
    downloadBlob(blob, filename);
    return { fileCount: 1, filename };
  }

  // Multi-file or Full Package ZIP
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  const root = zip.folder(snap.slug)!;
  let fileCount = 0;
  const addFile = (path: string, blob: Blob) => {
    root.file(path, blob, { compression: /\.(png|jpe?g|pptx|xlsx)$/i.test(path) ? 'STORE' : 'DEFLATE' });
    fileCount++;
  };

  const wantAll = kind === 'Full Design & Build Package';

  if (wantAll || kind === 'Submittals (MAS/MIR/WIR/DN)') {
    progress('Generating MAS, MIR, WIR & Delivery Note…', 0.2);
    const subs = await makeSubmittalsBlobs(snap, await pictures());
    subs.forEach((f) => addFile(f.path, f.blob));
  }

  if (wantAll) {
    progress('Generating Detailed BOQ & Summary…', 0.32);
    addFile('BOQ/Detailed_BOQ.xlsx', await makeBoqExcelBlob(snap));
    addFile('BOQ/BOQ_Summary.pdf', await makeBoqSummaryPdfBlob(snap));

    progress('Building Action Plan & MS Project XML…', 0.45);
    const plan = getPlanData();
    addFile('Programme/Action_and_Project_Plan.xlsx', await buildStandaloneProjectPlanExcel(plan));
    addFile('Programme/MS_Project_Schedule.xml', buildStandaloneMsProjectXml(plan));

    progress('Building Design & Build Presentation & FF&E…', 0.62);
    const presentation = await makePresentationBlob(snap, await pictures(), views, renders);
    addFile('Presentation/Design_and_Build_Presentation.pptx', presentation.pptx);
    if (presentation.pdf) addFile('Presentation/Design_and_Build_Presentation.pdf', presentation.pdf);
    addFile('FF&E/FF&E_Schedule.xlsx', await makeFfeScheduleBlob(snap, await pictures()));
    addFile('FF&E/Mood_Board.pdf', await makeMoodBoardPdfBlob(snap, await pictures(), renders[0]?.imageUrl || views.overview));
    addFile('Model/Pascal_Scene.json', new Blob([JSON.stringify(snap.safeNodes, null, 2)], { type: 'application/json' }));
    if (typeof window !== 'undefined') {
      try {
        progress('Exporting 3D Model (.glb)…', 0.72);
        const { buildFullScene3DBlob } = await import('@/features/sculta/model-3d-export');
        addFile('Model/Project_Model.glb', await buildFullScene3DBlob('glb'));
      } catch {
        // Non-fatal in headless / empty-mesh tests
      }
    }
    addFile('Reports/Extraction_Audit.pdf', await makeExtractionAuditPdfBlob(snap, await pictures()));
  }

  if (wantAll || kind === 'Drawing Package' || kind === 'Shop Drawings (CAD/PDF)') {
    progress('Generating CAD Shop Drawings (DWG/DXF/PDF)…', 0.78);
    if (ctx.sourcePdfBytes?.byteLength && kind !== 'Shop Drawings (CAD/PDF)') {
      addFile('Drawings/Source_Drawing.pdf', new Blob([ctx.sourcePdfBytes as BlobPart], { type: 'application/pdf' }));
    }
    if (views.plain && kind !== 'Shop Drawings (CAD/PDF)') addFile('Drawings/Extracted_Plan.png', dataUrlToBlob(views.plain));
    if (views.annotated && kind !== 'Shop Drawings (CAD/PDF)') addFile('Drawings/Annotated_Plan.png', dataUrlToBlob(views.annotated));

    const boqTags: ShopDrawingBoqTag[] = snap.boqRows.map((r) => ({
      sn: r.sn,
      code: r.code,
      division: r.division,
      brand: r.brand,
      model: r.model,
      qty: r.qty,
      unit: r.unit,
      dimensionsMm: r.dimensionsMm,
      finishes: r.finishes,
      tagKeys: r.tagKeys,
    }));
    const cadProjectMeta = {
      projectName: snap.title,
      projectNumber: snap.projectNumber || undefined,
      clientName: snap.client || ctx.projectMeta.clientName,
      company: snap.company,
      companyWebsite: snap.companyWebsite || undefined,
      contractor: snap.contractor || undefined,
      includeContractor: snap.includeContractor,
      consultant: snap.consultant || undefined,
      includeConsultant: snap.includeConsultant,
      locationZone: snap.locationZone || undefined,
      projectManager: snap.projectManager || undefined,
      siteEngineer: snap.siteEngineer || undefined,
      originatorName: snap.originatorName || undefined,
      originatorDesignation: snap.originatorDesignation || undefined,
      clientRepName: snap.clientRepName || undefined,
      clientRepDesignation: snap.clientRepDesignation || undefined,
      issueStatus: snap.issueStatus || undefined,
      revision: snap.revision,
      date: snap.dateStr,
      companyLogo: snap.companyLogo?.dataUrl,
      companyLogoWhite: snap.companyLogoOnDark?.dataUrl,
      companyLogoIsLight: snap.companyLogoIsLight,
      companyLogoWidth: snap.companyLogo?.width,
      companyLogoHeight: snap.companyLogo?.height,
      clientLogo: snap.clientLogo?.dataUrl,
      clientLogoWidth: snap.clientLogo?.width,
      clientLogoHeight: snap.clientLogo?.height,
      accentColor: `#${snap.accentHex}`,
    };
    const activeArch = getActiveArchitecturalFeatures();
    const architecturalFeatures: ArchitecturalFeatureSnapshot = {
      ceilings: activeArch.ceilings.map((c) => ({
        id: c.id,
        kind: c.kind,
        shape: c.shape,
        style: c.style,
        centerM: c.centerM,
        widthM: c.widthM,
        depthM: c.depthM,
        radiusM: c.radiusM,
        wallTopM: c.wallTopM,
        dropM: c.dropM,
        label: c.label,
        code: c.code,
        colourName: c.colourName,
      })),
      wallCladdings: activeArch.wallCladdings.map((w) => ({
        productId: w.productId,
        wallIds: w.wallIds,
        curved: w.curved,
        style: w.style,
        label: w.label,
        code: w.code,
        colourName: w.colourName,
      })),
      wallArtworks: activeArch.wallArtworks.map((a) => ({
        productId: a.productId,
        wallIds: a.wallIds,
        style: a.style,
        label: a.label,
        code: a.code,
        widthM: a.widthM,
        heightM: a.heightM,
        frameName: a.frameName,
      })),
      glazingExecutions: activeArch.glazingExecutions.map((g) => ({
        productId: g.productId,
        wallIds: g.wallIds,
        curved: g.curved,
        style: g.style,
        label: g.label,
        frameName: g.frameName,
      })),
    };
    const shopDoc = buildShopDrawingDocument(snap.safeNodes, {
      projectMeta: cadProjectMeta,
      boqTags,
      architecturalFeatures,
    });
    let dxfText = writeShopDrawingsDxf(shopDoc);
    let pdfBlob: Blob = renderShopDrawingsVectorPdfBlob(shopDoc);
    let dwgBlob: Blob | null = null;

    if (typeof fetch === 'function') {
      try {
        const res = await fetch('/api/export/shop-drawings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nodes: snap.safeNodes,
            projectMeta: cadProjectMeta,
            boqTags,
            architecturalFeatures,
          }),
        });
        if (res.ok) {
          const data = (await res.json()) as { dxfText?: string; dwgBase64?: string | null; pdfBase64?: string | null };
          if (data.dxfText) dxfText = data.dxfText;
          if (data.dwgBase64) dwgBlob = dataUrlToBlob(`data:application/acad;base64,${data.dwgBase64}`);
          if (data.pdfBase64) pdfBlob = dataUrlToBlob(`data:application/pdf;base64,${data.pdfBase64}`);
        }
      } catch {
        // Offline / unit-test fallback uses built-in DXF + vector jsPDF output cleanly.
      }
    }

    addFile('Drawings/Shop_Drawings_Model.dxf', new Blob([dxfText], { type: 'application/dxf' }));
    addFile('Drawings/Shop_Drawings_Package.pdf', pdfBlob);
    if (dwgBlob) addFile('Drawings/Shop_Drawings_Model.dwg', dwgBlob);

    if (shopDoc.cuttingList && shopDoc.cuttingList.assemblies.length > 0) {
      progress('Generating Working Cutting List & Nesting (.xlsx)…', 0.84);
      const cutListBlob = await makeCuttingListExcelBlob(shopDoc.cuttingList, cadProjectMeta);
      addFile('Drawings/Cutting_List_&_Nesting.xlsx', cutListBlob);
    }

    // Bundle ISO 10303-21 STEP AP214 CNC solid files, native 3-view SVG blueprints,
    // and 3-axis CNC Relief Heightmap PNGs for every compiled Sculta assembly
    let stepIdx = 0;
    let svgIdx = 0;
    let reliefIdx = 0;
    for (const [nodeId, rawNode] of Object.entries(snap.safeNodes)) {
      const node = rawNode as Record<string, unknown> | undefined;
      if (!node || node.type !== 'item') continue;
      const meta = (node.metadata ?? {}) as Record<string, unknown>;
      const sculta = meta.scultaAssembly as ScultaAssemblyMetadata | undefined;
      const asmSlug = safeSlug(sculta?.manifest?.name || String(node.name || nodeId));
      const currentCad = hasCurrentCadArtifacts(sculta);
      if (currentCad && sculta?.stepBase64) {
        stepIdx++;
        addFile(
          `Drawings/CNC/${String(stepIdx).padStart(2, '0')}_${asmSlug}.step`,
          dataUrlToBlob(`data:application/step;base64,${sculta.stepBase64}`),
        );
      }
      if (currentCad && sculta?.blueprintSvg) {
        svgIdx++;
        addFile(
          `Drawings/CNC/${String(svgIdx).padStart(2, '0')}_${asmSlug}_Blueprint.svg`,
          new Blob([sculta.blueprintSvg], { type: 'image/svg+xml' }),
        );
      }
      if (sculta?.cncHeightmapPngBase64) {
        reliefIdx++;
        addFile(
          `Drawings/CNC/${String(reliefIdx).padStart(2, '0')}_${asmSlug}_Relief_Heightmap.png`,
          dataUrlToBlob(`data:image/png;base64,${sculta.cncHeightmapPngBase64}`),
        );
      }
    }
  }

  if (wantAll || kind === 'Photorealistic Renders') {
    progress('Bundling Renders…', 0.88);
    if (renders.length) {
      renders.forEach((r, i) => {
        if (r.imageUrl?.startsWith('data:')) {
          addFile(`Renders/Perspective_${String(i + 1).padStart(2, '0')}.png`, dataUrlToBlob(r.imageUrl));
        }
      });
    } else if (views.overview) {
      addFile('Renders/3D_Model_Overview.png', dataUrlToBlob(views.overview));
    }
  }

  progress('Compressing ZIP package…', 0.95);
  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const suffix = kind === 'Full Design & Build Package' ? 'Full_Design_Build_Suite' : safeSlug(kind);
  const filename = `${snap.slug}_${suffix}.zip`;
  downloadBlob(zipBlob, filename);
  progress('Download ready', 1);
  return { fileCount, filename };
}

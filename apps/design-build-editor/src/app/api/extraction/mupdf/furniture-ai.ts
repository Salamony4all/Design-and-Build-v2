// apps/design-build-editor/src/app/api/extraction/mupdf/furniture-ai.ts
import { reconcileInventory, type InventoryView } from './room-inventory';
import type { AiModelRuntime } from 'design-build-extraction-ai';
import type { BroadPieceRow, CheckCandidate, CheckChange, CheckView, FurniturePiece, FurnitureType, MeasuredSymbol, SpaceRegionLike } from 'design-build-extraction-mupdf';

type CheckLib = Pick<
  typeof import('design-build-extraction-mupdf'),
  'pickCheckCandidates' | 'checkCropRect' | 'furnitureCheckPrompt' | 'parseFurnitureCheck' | 'applyFurnitureCheck' | 'combineCheckVerdicts'
> & Partial<Pick<
  typeof import('design-build-extraction-mupdf'),
  'groupFurnitureTypes' | 'findEmptyInkedSpaces' | 'emptySpaceRecoveryPrompt' | 'parseEmptySpaceRecovery'
>>;
type Mupdf = typeof import('mupdf');
type Pt = { x: number; y: number };

/** What the check did, sent with the furniture. */
export interface FurnitureCheckReport {
  model: string;
  contextualPieces?: number;
  roomViews?: number;
  inventoryViews?: number;
  reservedSymbols?: number;
  uncheckedCandidates?: number;
  unmatchedDetections?: number;
  uncheckedPieces?: number;
  /** Questions asked (types and groups of doubted symbols). */
  asked: number;
  answered: number;
  changes: CheckChange[];
  /** Each question and its answers: what the readers had, what the model said with and without their name, what stands. */
  answers?: { id: string; source: 'kept' | 'dropped'; was: string | null; count: number; w: number; d: number; withGuess: string | null; blind: string | null; label: string | null; confidence: number | null }[];
  ms: number;
  /** Why nothing was asked or applied, if so. */
  skipped?: 'nothing to ask' | 'timed out' | 'failed';
  /** Some groups of questions went unanswered, and why (the others were applied). */
  partial?: 'timed out' | 'failed';
  /** The provider refused the key, when its message says why: so the user knows what to fix. */
  refused?: CheckRefusal;
}

/** Why a provider refused a request: the key's spending cap or credit is used up, it is out of quota or rate limited, or the key was not accepted. */
export type CheckRefusal = 'spending cap' | 'quota' | 'key';

/**
 * The refusal a provider's error message names, if any. A spending cap or an empty credit
 * balance does not clear by asking again; a quota message may be a per-minute limit, which
 * does ("billing" alone says neither: rate limit messages mention it too).
 */
export function refusalOf(message: string): CheckRefusal | null {
  if (/spend(ing)? cap|insufficient[_ ]quota|credit balance|out of credits?/i.test(message)) return 'spending cap';
  if (/\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit/i.test(message)) return 'quota';
  if (/api[_ ]?key not valid|API_KEY_INVALID|invalid[_ ]api[_ ]key|incorrect api key|PERMISSION_DENIED|unauthenticated|unauthori[sz]ed|\b401\b/i.test(message)) return 'key';
  return null;
}

/** Side of one crop, pixels: fits inside one 512px VLM tile with 2.2x more detail than 300px. */
export const CROP_PX = 448;
/** The check's time limit: past it the readers' furniture goes out as it was. */
export const FURNITURE_CHECK_TIMEOUT_MS = Math.max(5000, Number(process.env.FURNITURE_CHECK_TIMEOUT_MS) || 45000);
/** Questions per request: larger sheets are asked in parallel requests of this many. */
export const QUESTIONS_PER_REQUEST = 20;
// Use the previous six room and two local batches as one shared budget.
const MAX_BATCHES = 8;
/** A crop with less drawing than this (share of its pixels) shows nothing to judge, and is not asked about. */
export const MIN_CROP_INK = 0.002;

/**
 * Adaptive high-contrast blueprint enhancer for CAD floor-plan crops:
 *  1. Estimates the dominant bright background color (handles white paper AND colored
 *     CAD zone fills like pink/cyan/yellow office hatching that previously turned dark
 *     muddy purple under naive multiplication).
 *  2. Normalizes colored background fills cleanly to crisp near-white (253,253,253).
 *  3. Stretches genuine CAD ink contrast via a steep gamma curve (preserving colored
 *     accent lines while pulling faint gray hairlines to deep jet-black).
 *  4. Applies a subtle 3x3 cross anti-fade reinforcement so 1px CAD symbols (WCs, chairs,
 *     monitors, showers) stay crisp under Vision-model patch downsampling.
 * Returns the true ink pixel ratio (after background normalization).
 */
export function enhanceBlueprintContrast(
  px: Uint8ClampedArray,
  stride: number,
  n: number,
  w: number,
  h: number,
): number {
  const totalPx = Math.max(1, w * h);
  // 1. Estimate dominant bright background color using 5-bit quantized RGB buckets
  const step = totalPx > 60_000 ? 2 : 1;
  const hist = new Map<number, { cnt: number; sumR: number; sumG: number; sumB: number }>();
  let bestCnt = 0;
  let bestBucket = -1;
  for (let y = 0; y < h; y += step) {
    const rowOff = y * stride;
    for (let x = 0; x < w; x += step) {
      const o = rowOff + x * n;
      const r = px[o]!;
      const g = px[o + 1]!;
      const b = px[o + 2]!;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < 150) continue;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let entry = hist.get(key);
      if (!entry) {
        entry = { cnt: 0, sumR: 0, sumG: 0, sumB: 0 };
        hist.set(key, entry);
      }
      entry.cnt++;
      entry.sumR += r;
      entry.sumG += g;
      entry.sumB += b;
      if (entry.cnt > bestCnt) {
        bestCnt = entry.cnt;
        bestBucket = key;
      }
    }
  }
  let bgR = 255;
  let bgG = 255;
  let bgB = 255;
  if (bestBucket >= 0 && bestCnt >= (totalPx / (step * step)) * 0.12) {
    const b = hist.get(bestBucket)!;
    bgR = b.sumR / b.cnt;
    bgG = b.sumG / b.cnt;
    bgB = b.sumB / b.cnt;
  }
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  // 2. Normalize background fills to crisp white & gamma-boost genuine CAD ink
  const lumaGrid = new Uint8Array(w * h);
  let inked = 0;
  for (let y = 0; y < h; y++) {
    const rowOff = y * stride;
    const lOff = y * w;
    for (let x = 0; x < w; x++) {
      const o = rowOff + x * n;
      const r = px[o]!;
      const g = px[o + 1]!;
      const b = px[o + 2]!;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const bgDist = Math.max(Math.abs(r - bgR), Math.abs(g - bgG), Math.abs(b - bgB));
      const lumDrop = Math.max(0, bgLum - lum);
      const signal = Math.max(lumDrop, bgDist * 0.72);

      // Erase uniform paper or colored zone background fill -> clean white
      if (bgDist < 22 && lum >= 145) {
        px[o] = 253;
        px[o + 1] = 253;
        px[o + 2] = 253;
        lumaGrid[lOff + x] = 253;
        continue;
      }
      // Subtle near-background anti-aliasing fringe
      if (signal < 16 && lum >= 195) {
        px[o] = 250;
        px[o + 1] = 250;
        px[o + 2] = 250;
        lumaGrid[lOff + x] = 250;
        continue;
      }

      // True ink pixel: steep contrast stretch toward deep black while preserving chroma on colored lines
      const t = Math.min(1, Math.max(0, (signal - 14) / 105));
      const boosted = Math.pow(t, 0.52); // lifts faint 0.25-contrast gray hairlines to ~0.49 dark ink
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      let nr: number;
      let ng: number;
      let nb: number;
      if (chroma < 26) {
        // Neutral gray/black CAD line -> crisp high-contrast ink
        const v = Math.round(252 * (1 - boosted * 0.94));
        nr = v;
        ng = v;
        nb = v;
      } else {
        // Colored CAD line (e.g., blue glazing, green door, cyan fixture) -> deepen & saturate cleanly
        const scale = 1 - boosted * 0.62;
        nr = Math.max(0, Math.min(255, Math.round(r * scale)));
        ng = Math.max(0, Math.min(255, Math.round(g * scale)));
        nb = Math.max(0, Math.min(255, Math.round(b * scale)));
      }
      px[o] = nr;
      px[o + 1] = ng;
      px[o + 2] = nb;
      const nLum = Math.round(0.299 * nr + 0.587 * ng + 0.114 * nb);
      lumaGrid[lOff + x] = nLum;
      if (nLum < 205) inked++;
    }
  }

  // 3. Gentle 3x3 cross anti-fade reinforcement for ultra-thin CAD hairlines
  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * stride;
    const lOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const curL = lumaGrid[lOff + x]!;
      if (curL < 160) continue; // already bold dark ink
      const nbMin = Math.min(
        lumaGrid[lOff + x - 1]!,
        lumaGrid[lOff + x + 1]!,
        lumaGrid[lOff - w + x]!,
        lumaGrid[lOff + w + x]!,
      );
      if (nbMin < 155) {
        // Pull white/faint neighbor 36% toward the adjacent dark hairline so thin CAD strokes never fade out
        const factor = 0.64 + 0.36 * (nbMin / 255);
        const o = rowOff + x * n;
        px[o] = Math.round(px[o]! * factor);
        px[o + 1] = Math.round(px[o + 1]! * factor);
        px[o + 2] = Math.round(px[o + 2]! * factor);
      }
    }
  }

  return inked / totalPx;
}

/** A closed target outline drawn into RGB pixels: crisp crimson core with 1px white halo for visibility over dark walls. */
function strokeOutline(px: Uint8ClampedArray, stride: number, n: number, w: number, h: number, pts: Pt[]) {
  const drawSegments = (radius: number, r: number, g: number, b: number) => {
    const plot = (x: number, y: number) => {
      const cx = Math.round(x);
      const cy = Math.round(y);
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (radius > 1 && dx * dx + dy * dy > radius * radius + 1) continue;
          const X = cx + dx;
          const Y = cy + dy;
          if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
          const o = Y * stride + X * n;
          px[o] = r;
          px[o + 1] = g;
          px[o + 2] = b;
        }
      }
    };
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const bPt = pts[(i + 1) % pts.length]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(bPt.x - a.x, bPt.y - a.y)));
      for (let s = 0; s <= steps; s++) {
        plot(a.x + ((bPt.x - a.x) * s) / steps, a.y + ((bPt.y - a.y) * s) / steps);
      }
    }
  };
  // White outer halo first, then crisp vivid crimson core
  drawSegments(2, 255, 255, 255);
  drawSegments(1, 225, 20, 28);
}

/**
 * One image per question: each copy cropped square from the page's display list (page
 * points), side by side with a grey bar between, the piece outlined in red. PNG bytes.
 */
export function renderCheckImage(mupdf: Mupdf, list: any, views: { rect: [number, number, number, number]; outline: Pt[] }[], sidePx = CROP_PX): { png: Uint8Array; ink: number } {
  const gap = views.length > 1 ? 8 : 0;
  const W = sidePx * views.length + gap * (views.length - 1);
  const H = sidePx;
  const out = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, W, H], false);
  out.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, out);
  views.forEach((v, i) => {
    const zoom = sidePx / (v.rect[2] - v.rect[0]);
    const ox = i * (sidePx + gap);
    const m = mupdf.Matrix.concat(
      mupdf.Matrix.concat(mupdf.Matrix.translate(-v.rect[0], -v.rect[1]), mupdf.Matrix.scale(zoom, zoom)),
      mupdf.Matrix.translate(ox, 0),
    );
    const clip = new mupdf.Path();
    clip.moveTo(ox, 0);
    clip.lineTo(ox + sidePx, 0);
    clip.lineTo(ox + sidePx, H);
    clip.lineTo(ox, H);
    clip.closePath();
    dev.clipPath(clip, false, mupdf.Matrix.identity);
    list.run(dev, m);
    dev.popClip();
  });
  dev.close();
  const stride = out.getStride();
  const n = out.getNumberOfComponents();
  const px = out.getPixels();
  // Adaptive high-contrast blueprint enhancement + true background-normalized ink ratio
  const ink = enhanceBlueprintContrast(px, stride, n, W, H);
  if (gap) {
    for (let y = 0; y < H; y++) {
      for (let x = sidePx; x < sidePx + gap; x++) {
        const o = y * stride + x * n;
        px[o] = 150;
        px[o + 1] = 150;
        px[o + 2] = 150;
      }
    }
  }
  views.forEach((v, i) => {
    const zoom = sidePx / (v.rect[2] - v.rect[0]);
    const ox = i * (sidePx + gap);
    strokeOutline(px, stride, n, W, H, v.outline.map((q) => ({ x: (q.x - v.rect[0]) * zoom + ox, y: (q.y - v.rect[1]) * zoom })));
  });
  const png = new Uint8Array(out.asPNG());
  dev.destroy?.();
  out.destroy?.();
  return { png, ink };
}

/**
 * Draws subtle emerald-green outlines over already-extracted furniture pieces on room recovery crops
 * so the Vision AI sees what is already placed and focuses strictly on MISSING pieces.
 */
function strokeExistingOutline(px: Uint8ClampedArray, stride: number, n: number, w: number, h: number, pts: Pt[]): void {
  if (pts.length < 2) return;
  const dot = (x: number, y: number, r: number, g: number, b: number, alpha = 0.85) => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > 1) continue;
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const o = yy * stride + xx * n;
        px[o] = Math.round(px[o]! * (1 - alpha) + r * alpha);
        px[o + 1] = Math.round(px[o + 1]! * (1 - alpha) + g * alpha);
        px[o + 2] = Math.round(px[o + 2]! * (1 - alpha) + b * alpha);
      }
    }
  };
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
    for (let s = 0; s <= steps; s++) {
      if ((s >> 2) % 2 === 1) continue; // clean dashed green outline so underlying CAD ink stays legible
      dot(Math.round(a.x + ((b.x - a.x) * s) / steps), Math.round(a.y + ((b.y - a.y) * s) / steps), 16, 185, 129, 0.9);
    }
  }
}

/**
 * Renders one room crop (aspect-preserving, max side `maxPx`) with adaptive high-contrast
 * blueprint enhancement and optional dashed emerald-green outlines around already-detected pieces,
 * used by empty/under-populated room AI Vision recovery.
 */
export function renderRoomCrop(
  mupdf: Mupdf,
  list: any,
  rect: [number, number, number, number],
  maxPx = 832,
  existingOutlines?: readonly Pt[][],
  marks?: CheckCandidate[],
): { png: Uint8Array; ink: number } {
  const rw = Math.max(1e-3, rect[2] - rect[0]);
  const rh = Math.max(1e-3, rect[3] - rect[1]);
  const zoom = maxPx / Math.max(rw, rh);
  const W = Math.max(32, Math.round(rw * zoom));
  const H = Math.max(32, Math.round(rh * zoom));
  const out = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, W, H], false);
  out.clear(255);
  const dev = new mupdf.DrawDevice(mupdf.Matrix.identity, out);
  const m = mupdf.Matrix.concat(mupdf.Matrix.translate(-rect[0], -rect[1]), mupdf.Matrix.scale(zoom, zoom));
  list.run(dev, m);
  dev.close();
  const stride = out.getStride();
  const n = out.getNumberOfComponents();
  const px = out.getPixels();
  const ink = enhanceBlueprintContrast(px, stride, n, W, H);
  if (existingOutlines?.length) {
    for (const ol of existingOutlines) {
      strokeExistingOutline(
        px,
        stride,
        n,
        W,
        H,
        ol.map((q) => ({ x: (q.x - rect[0]) * zoom, y: (q.y - rect[1]) * zoom })),
      );
    }
  }
  if (marks) {
    // 3 by 5 pixel digits, drawn directly into the key to avoid a font dependency.
    const digits = [31599, 11415, 29671, 29647, 23497, 31183, 31215, 29257, 31727, 31695];
    for (const c of marks) {
      const tag = c.id.slice(1), q = c.views[0].center;
      const scale = 3;
      const advance = 4 * scale;
      const x = Math.round((q.x - rect[0]) * zoom - tag.length * advance / 2);
      const y = Math.round((q.y - rect[1]) * zoom - 2.5 * scale);
      for (let j = -scale; j < 6*scale; j++) for (let i = -scale; i < tag.length * advance; i++) {
        if (x+i < 0 || y+j < 0 || x+i >= W || y+j >= H) continue;
        const offset = (y+j)*stride + (x+i)*n;
        const inked = i >= 0 && j >= 0 && j < 5*scale && i%advance < 3*scale &&
          (digits[Number(tag[Math.floor(i/advance)])] & (1 << (14 - Math.floor(j/scale)*3 - Math.floor(i%advance/scale))));
        px[offset] = inked ? 255 : 15;
        px[offset+1] = inked ? 255 : 55;
        px[offset+2] = inked ? 255 : 190;
      }
    }
  }
  const png = new Uint8Array(out.asPNG());
  dev.destroy?.();
  out.destroy?.();
  return { png, ink };
}

type RoomView = { bounds: [number,number,number,number]; label: string; pieceIds: string[]; reserves?: MeasuredSymbol[] };

/** Split dense rooms spatially. Every detail keeps a full overview. */
function splitRoom(items: CheckCandidate[]): CheckCandidate[][] {
  if (items.length <= QUESTIONS_PER_REQUEST) return [items];
  const span = (k: 'x'|'y') => {
    const values = items.map(p => p.views[0].center[k]);
    return Math.max(...values) - Math.min(...values);
  };
  const key = span('x') > span('y') ? 'x' : 'y';
  items.sort((a,b) => a.views[0].center[key] - b.views[0].center[key]);
  const mid = Math.floor(items.length/2);
  return [...splitRoom(items.slice(0,mid)), ...splitRoom(items.slice(mid))];
}

/**
 * The readers' furniture with the model's names applied, and a report. `found` is the
 * furniture reader's result in page points; `dropped` the symbols it doubted (broad reading).
 */
export async function checkFurnitureWithAi(args: {
  lib: CheckLib;
  mupdf: Mupdf;
  page: any;
  found: { pieces: FurniturePiece[]; types: FurnitureType[]; spaces?: SpaceRegionLike[]; visionRooms?: RoomView[] };
  dropped: BroadPieceRow[];
  vectors?: readonly { id: string; bounds: [number, number, number, number]; sourceRootId?: string }[];
  claimedVectorIds?: ReadonlySet<string>;
  mPerPt: number;
  runtime: AiModelRuntime;
  modelId: string;
  timeoutMs?: number;
  extendedReview?: boolean;
  /** The crops, for checks and debugging. */
  onImages?: (images: { id: string; png: Uint8Array }[]) => void;
}): Promise<{ pieces: FurniturePiece[]; types: FurnitureType[]; check: FurnitureCheckReport }> {
  const { lib, mupdf, page, found, dropped, mPerPt, runtime, modelId } = args;
  const t0 = Date.now();
  const timeoutMs = args.timeoutMs ?? FURNITURE_CHECK_TIMEOUT_MS;
  const report = (r: Partial<FurnitureCheckReport>): FurnitureCheckReport => ({ model: modelId, asked: 0, answered: 0, changes: [], ms: Date.now() - t0, ...r });

  const runEmptySpaceRecovery = async (
    currentPieces: FurniturePiece[],
    currentTypes: FurnitureType[],
    currentChanges: CheckChange[],
  ): Promise<{ pieces: FurniturePiece[]; types: FurnitureType[]; changes: CheckChange[]; recoveredCount: number }> => {
    const remainingMs = timeoutMs - (Date.now() - t0);
    if (
      !args.found.spaces?.length ||
      !args.vectors?.length ||
      remainingMs < 6000 ||
      !lib.findEmptyInkedSpaces ||
      !lib.emptySpaceRecoveryPrompt ||
      !lib.parseEmptySpaceRecovery ||
      !lib.groupFurnitureTypes
    ) {
      return { pieces: currentPieces, types: currentTypes, changes: currentChanges, recoveredCount: 0 };
    }
    try {
      const emptySpaces = lib.findEmptyInkedSpaces(args.found.spaces, currentPieces, args.vectors, mPerPt, {
        claimed: args.claimedVectorIds,
      });
      if (!emptySpaces.length) {
        return { pieces: currentPieces, types: currentTypes, changes: currentChanges, recoveredCount: 0 };
      }
      const list = page.toDisplayList(false);
      const crops = emptySpaces.map((sp) => ({ sp, ...renderRoomCrop(mupdf, list, sp.cropRect, 832, sp.existingOutlines) }));
      list.destroy?.();
      const visible = crops.filter((c) => c.ink >= MIN_CROP_INK);
      if (!visible.length) {
        return { pieces: currentPieces, types: currentTypes, changes: currentChanges, recoveredCount: 0 };
      }
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), Math.max(4000, remainingMs - 500));
      try {
        const spacesShown = visible.map((v) => v.sp);
        const recAnswer = await runtime.generate({
          prompt: lib.emptySpaceRecoveryPrompt(spacesShown, mPerPt),
          images: visible.map((v) => ({
            base64: Buffer.from(v.png).toString('base64'),
            mimeType: 'image/png',
            label: `${v.sp.id} (${v.sp.label}):`,
          })),
          modelId,
          json: true,
          signal: ac.signal,
        });
        // An AI box is a search hint only. Accept a missing object only when
        // there is an unused, measured CAD footprint at the predicted location.
        const proposals = lib.parseEmptySpaceRecovery(recAnswer.text, spacesShown, mPerPt, currentPieces);
        const used = new Set(currentPieces.flatMap(p => p.vectorIds));
        const recovered: FurniturePiece[] = [];
        for (const proposal of proposals) {
          const matches = dropped.filter(row => {
            if (!row.vectorIds.length || row.vectorIds.some(id => used.has(id)) || row.outline.length < 3) return false;
            const d = Math.hypot(row.center.x-proposal.center.x,row.center.y-proposal.center.y)*mPerPt;
            return d < Math.min(0.35, 0.4*Math.min(row.widthM,row.depthM)) &&
              Math.abs(Math.max(row.widthM,row.depthM)-proposal.widthM) < proposal.widthM*0.25 &&
              Math.abs(Math.min(row.widthM,row.depthM)-proposal.depthM) < proposal.depthM*0.25;
          });
          if (matches.length !== 1) continue;
          const row = matches[0];
          if ([...currentPieces,...recovered].some(p => Math.hypot(p.center.x-row.center.x,p.center.y-row.center.y)*mPerPt < 0.25)) continue;
          row.vectorIds.forEach(id=>used.add(id));
          const areaM2 = Math.abs(row.outline.reduce((sum, point, i, polygon) => {
            const next = polygon[(i + 1) % polygon.length];
            return sum + point.x * next.y - next.x * point.y;
          }, 0)) * mPerPt * mPerPt / 2;
          recovered.push({...proposal, center:row.center, outline:row.outline, angle:row.angle, shape:row.shape,
            vectorIds:row.vectorIds, widthM:row.widthM, depthM:row.depthM, areaM2});
        }
        if (!recovered.length) {
          return { pieces: currentPieces, types: currentTypes, changes: currentChanges, recoveredCount: 0 };
        }
        const nextPieces = [...currentPieces, ...recovered];
        const nextTypes = lib.groupFurnitureTypes(nextPieces);
        const nextChanges = [...currentChanges];
        for (const sp of spacesShown) {
          const count = recovered.filter((p) => p.label === sp.label).length;
          if (count > 0) {
            nextChanges.push({ id: sp.id, action: 'added', to: `${sp.room}-recovery`, count, confidence: 0.85 });
          }
        }
        return { pieces: nextPieces, types: nextTypes, changes: nextChanges, recoveredCount: recovered.length };
      } finally {
        clearTimeout(timer);
      }
    } catch (re) {
      console.warn('[MuPdfRoute] empty-space recovery skipped:', re instanceof Error ? re.message : re);
      return { pieces: currentPieces, types: currentTypes, changes: currentChanges, recoveredCount: 0 };
    }
  };

  const assigned = new Set<string>();
  const byId = new Map(found.pieces.map(p => [p.id,p]));
  type Picture = { label: string; base64: string; mimeType: 'image/png' };
  const batches: { items: CheckCandidate[]; pictures: Picture[]; clean: Picture[]; views: InventoryView[] }[] = [];
  let roomViews = 0;
  const picture = (label: string, png: Uint8Array) => ({ label, base64: Buffer.from(png).toString('base64'), mimeType: 'image/png' as const });
  const zones: RoomView[] = (found.visionRooms ? [] : found.spaces ?? []).map(s => ({
    bounds: s.bounds, label: s.label,
    pieceIds: found.pieces.filter(({center: q}) => q.x >= s.bounds[0] && q.x <= s.bounds[2] && q.y >= s.bounds[1] && q.y <= s.bounds[3]).map(p => p.id),
  }));
  let next = 1;
  const regions = found.visionRooms ?? zones;
  // Reserve space for known anchors before adding unclassified symbols.
  const batchLimit = args.extendedReview ? 20 : MAX_BATCHES;
  let spare = Math.max(0, batchLimit * QUESTIONS_PER_REQUEST - found.pieces.length);
  const reserveCount = regions.reduce((n, r) => n + (r.reserves?.length ?? 0), 0);
  if (regions.length) {
    let list;
    try {
      list = page.toDisplayList(false);
      for (const room of regions) {
        if (batches.length >= batchLimit && batches.every(b => b.pictures.length >= 6 || b.items.length >= QUESTIONS_PER_REQUEST)) break;
        if (!room.bounds.every(Number.isFinite)) continue;
        const members: CheckCandidate[] = room.pieceIds.flatMap(id =>
          !assigned.has(id) && byId.has(id) ? lib.pickCheckCandidates([byId.get(id)!]) : []);
        const candidates = [...(room.reserves ?? [])].sort((a, b) => (b.verdict?.p ?? 0) - (a.verdict?.p ?? 0));
        const limit = members.length && !args.extendedReview ? Math.min(spare, Math.max(1, QUESTIONS_PER_REQUEST - (members.length % QUESTIONS_PER_REQUEST))) : spare;
        const possible = candidates.map((row): CheckCandidate => ({
            id: '', source: 'dropped', pieceIds: [], rows: [row], views: [{ center: row.center, outline: row.outline }],
            widthM: row.widthM, depthM: row.depthM, shape: row.shape, kind: null, layered: false,
            confidence: row.verdict?.p ?? 0, count: 1,
        }));
        members.push(...possible.slice(0, limit));
        // A budget cut must never turn two plausible anchors into a unique match.
        const neighbors = [...members, ...possible.slice(limit)];
        for (const member of members) member.id = 'c' + next++;
        if (!members.length) continue;
        const pad = 0.25 / mPerPt;
        const [x,y,r,b] = room.bounds;
        if (r <= x || b <= y) continue;
        const rect: RoomView['bounds'] = [x-pad,y-pad,r+pad,b+pad];
        const full = renderRoomCrop(mupdf,list,rect,1152);
        if (full.ink < MIN_CROP_INK) continue;
        for (const part of splitRoom([...members])) {
          let batch = batches.find(b => b.items.length + part.length <= QUESTIONS_PER_REQUEST && b.pictures.length < 6);
          if (!batch && batches.length >= batchLimit) continue;
          const items = part;
          const detail = part.length < members.length || Math.max(r-x,b-y)*mPerPt > 14;
          let target = rect;
          if (detail) {
            const pts = part.flatMap(p => [...p.views[0].outline,p.views[0].center]);
            const xs = pts.map(q => q.x), ys = pts.map(q => q.y);
            target = [Math.min(...xs)-4*pad,Math.min(...ys)-4*pad,Math.max(...xs)+4*pad,Math.max(...ys)+4*pad];
          }
          const key = renderRoomCrop(mupdf,list,target,1152,part.map(p => p.views[0].outline),items);
          const ids = items.map(c => c.id).join(', ');
          const pictures = [picture('Room overview ' + room.label.slice(0,60) + ' (' + ids + ')',full.png),
            picture((detail ? 'Detail key ' : 'Room key ') + ids,key.png)];
          const id = 'r' + (roomViews + 1);
          const clean = [picture(id + ' complete room', full.png)];
          if (detail) clean.push(picture(id + ' clean detail', renderRoomCrop(mupdf,list,target,1152).png));
          if (!batch) {
            batch = { items: [], pictures: [], clean: [], views: [] };
            batches.push(batch);
          }
          spare -= items.filter(c => c.source === 'dropped').length;
          batch.items.push(...items);
          batch.pictures.push(...pictures);
          batch.clean.push(...clean);
          batch.views.push({ id, rect: target, items, neighbors });
          for (const candidate of part) for (const pieceId of candidate.pieceIds) assigned.add(pieceId);
          roomViews++;
          args.onImages?.([{ id: 'room' + roomViews, png: full.png },{ id: 'key' + roomViews, png: key.png }]);
        }
      }
    } catch (e) {
      console.warn('[MuPdfRoute] Room view failed, using local crops for remaining symbols',e);
    } finally { list?.destroy?.(); }
  }
  // If the request budget is reached, a local fallback must never propagate
  // one symbol's verdict into a different room.
  const residual = found.pieces.filter(p => !assigned.has(p.id));
  let cands = lib.pickCheckCandidates(regions.length ? residual.map(p=>({...p,typeId:p.id})) : residual, found.visionRooms ? [] : dropped);
  if (roomViews) cands = cands.slice(0, (batchLimit - batches.length) * QUESTIONS_PER_REQUEST).map(c => ({ ...c, id: 'c' + next++ }));
  if (!cands.length && !roomViews) {
    const rec = await runEmptySpaceRecovery(found.pieces, found.types, []);
    if (rec.recoveredCount > 0) {
      return { pieces: rec.pieces, types: rec.types, check: report({ asked: rec.changes.length, answered: rec.changes.length, changes: rec.changes }) };
    }
    return { ...found, check: report({ skipped: 'nothing to ask' }) };
  }
  let images: { id: string; png: Uint8Array; ink: number }[];
  let localList: InstanceType<Mupdf['DisplayList']> | null = null;
  try {
    localList = cands.length ? page.toDisplayList(false) : null;
    images = cands.map((c) => ({
      id: c.id,
      ...renderCheckImage(mupdf, localList, c.views.map((v: CheckView) => ({ rect: lib.checkCropRect(v, mPerPt), outline: v.outline }))),
    }));
  } catch (e) {
    console.warn('[MuPdfRoute] furniture check: crops failed:', e);
    images = [];
  } finally { localList?.destroy?.(); }
  if (images.length) args.onImages?.(images);
  const shown = new Set(images.filter((im) => im.ink >= MIN_CROP_INK).map((im) => im.id));
  cands = cands.filter((c) => shown.has(c.id));
  if (!cands.length && !roomViews) {
    const rec = await runEmptySpaceRecovery(found.pieces, found.types, []);
    if (rec.recoveredCount > 0) {
      return { pieces: rec.pieces, types: rec.types, check: report({ asked: rec.changes.length, answered: rec.changes.length, changes: rec.changes }) };
    }
    return { ...found, check: report({ skipped: 'nothing to ask' }) };
  }
  const pngOf = new Map(images.map((im) => [im.id, im.png]));
  // One request per group of questions, all at once: a large sheet is answered in about
  // the time of a small one, and a group that fails costs only its own answers.
  const groups: (typeof cands)[] = [];
  for (let i = 0; i < cands.length; i += QUESTIONS_PER_REQUEST) groups.push(cands.slice(i, i + QUESTIONS_PER_REQUEST));
  const roomBatches = new Map(batches.map(b => [b.items, b] as const));
  const contexts = new Map<string, string>();
  let inventoryViews = 0;
  let unmatchedDetections = 0;
  groups.unshift(...batches.map(b => b.items));
  cands = groups.flat();
  const checkedIds = new Set(cands.flatMap(c => c.pieceIds));
  const coverage = { contextualPieces: assigned.size, roomViews, uncheckedPieces: found.pieces.filter(p => !checkedIds.has(p.id)).length };
  const ask = async (group: typeof cands, guess: boolean) => {
    const remainingMs = timeoutMs - (Date.now() - t0);
    if (remainingMs <= 0) return { verdicts: [], problem: 'timed out' as const, refused: null };
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new Error('furniture check timed out'));
      }, remainingMs);
    });
    const batch = roomBatches.get(group);
    const inventory = !guess && batch ? batch.clean.map(p => p.label) : undefined;
    const request = {
      prompt: lib.furnitureCheckPrompt(group, { guess, roomView: !!batch, inventory }),
      images: batch ? (inventory ? batch.clean : batch.pictures) : group.map((c) => ({ base64: Buffer.from(pngOf.get(c.id)!).toString('base64'), mimeType: 'image/png', label: `${c.id}:` })),
      modelId,
      json: true,
      signal: ac.signal,
    };
    const started = Date.now();
    // A provider that is busy or rate limited (several requests go out at once) is asked
    // once more after a moment, if there is time; a spending cap is not asked again.
    const once = async () => {
      try {
        return await runtime.generate(request);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const busy = /429|RESOURCE_EXHAUSTED|rate.?limit|quota|503|UNAVAILABLE|overloaded/i.test(message) && refusalOf(message) !== 'spending cap';
        if (!busy || ac.signal.aborted || Date.now() - started > remainingMs - 15000) throw e;
        await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
        return runtime.generate(request);
      }
    };
    try {
      const answer = await Promise.race([once(), late]);
      if (batch && inventory) {
        const result = reconcileInventory(answer.text, batch.views, mPerPt, lib.parseFurnitureCheck);
        inventoryViews += result.validViews;
        unmatchedDetections += result.unmatched;
        for (const [id, room] of result.contexts) contexts.set(id, room);
        return { verdicts: result.verdicts, problem: result.validViews < batch.views.length ? 'failed' as const : null, refused: null };
      }
      return { verdicts: lib.parseFurnitureCheck(answer.text, group.map((c) => c.id)), problem: null as null | 'timed out' | 'failed', refused: null as CheckRefusal | null };
    } catch (e) {
      const timedOut = ac.signal.aborted;
      const message = e instanceof Error ? e.message : String(e);
      // The provider's message only, with anything key-like taken out.
      if (!timedOut) console.warn('[MuPdfRoute] furniture check failed:', message.replace(/(key=|api[_-]?key["':\s]+)[^&\s"',}]+/gi, '$1hidden').slice(0, 300));
      return { verdicts: [], problem: timedOut ? ('timed out' as const) : ('failed' as const), refused: timedOut ? null : refusalOf(message) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  // Independent clean inventory and numbered symbol read share the existing two-request budget.
  // Only results reconciled to the same measured symbol can change the model.
  const replies: Awaited<ReturnType<typeof ask>>[] = [];
  // Keep extended reviews within the same concurrency ceiling. Stop scheduling
  // more work if the provider has already refused this key.
  for (let i = 0; i < groups.length; i += MAX_BATCHES) {
    const slice = groups.slice(i, i + MAX_BATCHES);
    replies.push(...await Promise.all(slice.flatMap(g => [ask(g, true), ask(g, false)])));
    if (replies.some(reply => reply.refused)) break;
  }
  const stats = { ...coverage, inventoryViews, unmatchedDetections,
    reservedSymbols: batches.reduce((sum, b) => sum + b.items.filter(c => c.source === 'dropped').length, 0) };
  const remaining = reserveCount - stats.reservedSymbols;
  const review = { ...stats, uncheckedCandidates: remaining };
  const withGuess = replies.filter((_, i) => i % 2 === 0).flatMap((r) => r.verdicts);
  const blind = replies.filter((_, i) => i % 2 === 1).flatMap((r) => r.verdicts);
  const additions = new Set(batches.flatMap(b => b.items.filter(c => c.source === 'dropped').map(c => c.id)));
  const keyedLabels = new Map(withGuess.map(v => [v.id, v.label]));
  const cleanLabels = new Map(blind.map(v => [v.id, v.label]));
  const verdicts = lib.combineCheckVerdicts(cands, withGuess, blind).map(v =>
    additions.has(v.id) && keyedLabels.get(v.id) !== cleanLabels.get(v.id)
      ? { ...v, label: 'unsure' as const, confidence: 0 } : v);
  const refused = replies.find((r) => r.refused)?.refused;
  if (!verdicts.length) {
    const problem = replies.find((r) => r.problem)?.problem ?? 'failed';
    return { ...found, check: report({ ...review, asked: cands.length, skipped: problem, ...(refused ? { refused } : {}) }) };
  }
  const agreedRooms = new Map<string, string>();
  for (const v of verdicts) {
    const room = contexts.get(v.id);
    if (room && v.confidence >= 0.75 && v.label !== 'unsure' && v.label !== 'not-furniture') agreedRooms.set(v.id, room);
  }
  const roomByPiece = new Map<string, string>();
  for (const c of cands) {
    const room = agreedRooms.get(c.id);
    if (!room) continue;
    c.room = room;
    for (const id of c.pieceIds) roomByPiece.set(id, room);
  }
  const anchored = found.pieces.map(p => ({ ...p, ...(roomByPiece.has(p.id) ? { room: roomByPiece.get(p.id) } : {}) }));
  const out = lib.applyFurnitureCheck(anchored, cands, verdicts.filter(v => v.label !== 'not-furniture'), mPerPt);
  const rec = roomViews ? out : await runEmptySpaceRecovery(out.pieces, out.types, out.changes);
  const finalPieces = rec.pieces;
  const finalTypes = rec.types;
  const finalChanges = rec.changes;

  const said = new Map(verdicts.map((v) => [v.id, v]));
  const a = new Map(withGuess.map((v) => [v.id, v.label]));
  const b = new Map(blind.map((v) => [v.id, v.label]));
  const answers = cands.map((c) => ({
    id: c.id,
    source: c.source,
    was: c.subtype ?? c.kind ?? null,
    count: c.count,
    w: Math.round(c.widthM * 100) / 100,
    d: Math.round(c.depthM * 100) / 100,
    withGuess: a.get(c.id) ?? null,
    blind: b.get(c.id) ?? null,
    label: said.get(c.id)?.label ?? null,
    confidence: said.get(c.id)?.confidence ?? null,
  }));
  const partial = replies.find((r) => r.problem)?.problem;
  return { pieces: finalPieces, types: finalTypes, check: report({ ...review, asked: cands.length, answered: verdicts.length, changes: finalChanges, answers, ...(partial ? { partial } : {}), ...(partial && refused ? { refused } : {}) }) };
}

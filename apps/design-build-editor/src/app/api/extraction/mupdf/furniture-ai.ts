// apps/design-build-editor/src/app/api/extraction/mupdf/furniture-ai.ts
/**
 * The AI check of the drawing's furniture, inside the extraction route: each type of piece
 * (and each group of symbols the readers doubted) is cropped from the drawing with the
 * piece outlined in red, and all crops go in one request to the user's own vision model
 * (the provider the browser sends, as for AI extraction; the key is used for this request
 * only). Its names are applied by furniture-check.ts: the geometry keeps every place, size
 * and turn. Never fatal: no provider, a slow or failed answer, or nothing to ask leaves the
 * readers' furniture as it was.
 */
import type { AiModelRuntime } from 'design-build-extraction-ai';
import type { BroadPieceRow, CheckChange, CheckView, FurniturePiece, FurnitureType, SpaceRegionLike } from 'design-build-extraction-mupdf';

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
  const png = new Uint8Array(out.asPNG());
  dev.destroy?.();
  out.destroy?.();
  return { png, ink };
}

/**
 * The readers' furniture with the model's names applied, and a report. `found` is the
 * furniture reader's result in page points; `dropped` the symbols it doubted (broad reading).
 */
export async function checkFurnitureWithAi(args: {
  lib: CheckLib;
  mupdf: Mupdf;
  page: any;
  found: { pieces: FurniturePiece[]; types: FurnitureType[]; spaces?: SpaceRegionLike[] };
  dropped: BroadPieceRow[];
  vectors?: readonly { id: string; bounds: [number, number, number, number]; sourceRootId?: string }[];
  claimedVectorIds?: ReadonlySet<string>;
  mPerPt: number;
  runtime: AiModelRuntime;
  modelId: string;
  timeoutMs?: number;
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
        const recovered = lib.parseEmptySpaceRecovery(recAnswer.text, spacesShown, mPerPt, currentPieces);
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

  let cands = lib.pickCheckCandidates(found.pieces, dropped);
  if (!cands.length) {
    const rec = await runEmptySpaceRecovery(found.pieces, found.types, []);
    if (rec.recoveredCount > 0) {
      return { pieces: rec.pieces, types: rec.types, check: report({ asked: rec.changes.length, answered: rec.changes.length, changes: rec.changes }) };
    }
    return { ...found, check: report({ skipped: 'nothing to ask' }) };
  }
  let images: { id: string; png: Uint8Array; ink: number }[];
  try {
    const list = page.toDisplayList(false);
    images = cands.map((c) => ({
      id: c.id,
      ...renderCheckImage(mupdf, list, c.views.map((v: CheckView) => ({ rect: lib.checkCropRect(v, mPerPt), outline: v.outline }))),
    }));
    list.destroy?.();
  } catch (e) {
    console.warn('[MuPdfRoute] furniture check: crops failed:', e);
    return { ...found, check: report({ asked: cands.length, skipped: 'failed' }) };
  }
  args.onImages?.(images);
  const shown = new Set(images.filter((im) => im.ink >= MIN_CROP_INK).map((im) => im.id));
  cands = cands.filter((c) => shown.has(c.id));
  if (!cands.length) {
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
  const ask = async (group: typeof cands, guess: boolean) => {
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new Error('furniture check timed out'));
      }, timeoutMs);
    });
    const request = {
      prompt: lib.furnitureCheckPrompt(group, { guess }),
      images: group.map((c) => ({ base64: Buffer.from(pngOf.get(c.id)!).toString('base64'), mimeType: 'image/png', label: `${c.id}:` })),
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
        if (!busy || ac.signal.aborted || Date.now() - started > timeoutMs - 15000) throw e;
        await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
        return runtime.generate(request);
      }
    };
    try {
      const answer = await Promise.race([once(), late]);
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
  // Each group is asked twice at once, with and without the readers' names: a change stands
  // only where both answers back it (combineCheckVerdicts).
  const replies = await Promise.all(groups.flatMap((g) => [ask(g, true), ask(g, false)]));
  const withGuess = replies.filter((_, i) => i % 2 === 0).flatMap((r) => r.verdicts);
  const blind = replies.filter((_, i) => i % 2 === 1).flatMap((r) => r.verdicts);
  const verdicts = lib.combineCheckVerdicts(cands, withGuess, blind);
  const refused = replies.find((r) => r.refused)?.refused;
  if (!verdicts.length) {
    const problem = replies.find((r) => r.problem)?.problem ?? 'failed';
    return { ...found, check: report({ asked: cands.length, skipped: problem, ...(refused ? { refused } : {}) }) };
  }
  const out = lib.applyFurnitureCheck(found.pieces, cands, verdicts, mPerPt);
  const rec = await runEmptySpaceRecovery(out.pieces, out.types, out.changes);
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
  return { pieces: finalPieces, types: finalTypes, check: report({ asked: cands.length, answered: verdicts.length, changes: finalChanges, answers, ...(partial ? { partial } : {}), ...(partial && refused ? { refused } : {}) }) };
}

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

/** Side of one crop, pixels: small enough to cost the least a model charges for an image. */
export const CROP_PX = 300;
/** The check's time limit: past it the readers' furniture goes out as it was. */
export const FURNITURE_CHECK_TIMEOUT_MS = Math.max(5000, Number(process.env.FURNITURE_CHECK_TIMEOUT_MS) || 45000);
/** Questions per request: larger sheets are asked in parallel requests of this many. */
export const QUESTIONS_PER_REQUEST = 20;
/** A crop with less drawing than this (share of its pixels) shows nothing to judge, and is not asked about. */
export const MIN_CROP_INK = 0.002;

/** Faint grey linework made darker, so thin CAD lines survive at crop size. */
function darken(px: Uint8ClampedArray, stride: number, n: number, w: number, h: number) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * stride + x * n;
      if (Math.min(px[o], px[o + 1], px[o + 2]) >= 250) continue;
      px[o] *= 0.55;
      px[o + 1] *= 0.55;
      px[o + 2] *= 0.55;
    }
  }
}

/** A closed outline drawn into RGB pixels, two pixels wide. */
function strokeOutline(px: Uint8ClampedArray, stride: number, n: number, w: number, h: number, pts: Pt[]) {
  const plot = (x: number, y: number) => {
    for (let dy = -1; dy < 1; dy++) {
      for (let dx = -1; dx < 1; dx++) {
        const X = Math.round(x) + dx;
        const Y = Math.round(y) + dy;
        if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const o = Y * stride + X * n;
        px[o] = 230;
        px[o + 1] = 20;
        px[o + 2] = 20;
      }
    }
  };
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
    for (let s = 0; s <= steps; s++) plot(a.x + ((b.x - a.x) * s) / steps, a.y + ((b.y - a.y) * s) / steps);
  }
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
  // How much drawing the crop holds (before the outline is drawn): some drawings hide their
  // furniture linework, and a blank crop would only invite a guess.
  let inked = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = y * stride + x * n;
      if (Math.min(px[o], px[o + 1], px[o + 2]) < 200) inked++;
    }
  }
  darken(px, stride, n, W, H);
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
  return { png, ink: inked / (W * H) };
}

/**
 * Renders one room crop (aspect-preserving, max side `maxPx`) with darkened CAD linework
 * and no red overlay, used by empty-space AI Vision recovery.
 */
function renderRoomCrop(mupdf: Mupdf, list: any, rect: [number, number, number, number], maxPx = 512): { png: Uint8Array; ink: number } {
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
  let inked = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = y * stride + x * n;
      if (Math.min(px[o], px[o + 1], px[o + 2]) < 200) inked++;
    }
  }
  darken(px, stride, n, W, H);
  const png = new Uint8Array(out.asPNG());
  dev.destroy?.();
  out.destroy?.();
  return { png, ink: inked / (W * H) };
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
      const crops = emptySpaces.map((sp) => ({ sp, ...renderRoomCrop(mupdf, list, sp.cropRect) }));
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

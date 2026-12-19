// apps/design-build-editor/app/api/extraction/mupdf/route.ts
// Dedicated clean Pure MuPDF extraction boundary (Change Set 2, §7).
// Does NOT use the legacy Fusion route. Never mutates Pascal. Never imports
// apps/editor at runtime. Returns the neutral ExtractionResult (or typed errors).

import { NextRequest, NextResponse, after } from 'next/server';
import { planViewport } from './plan-viewport';
import { specialistFurniture } from './specialist-furniture';
import type { ExtractionResult } from 'design-build-extraction-contracts';
import type { MuPdfPureWindowResult, MuPdfPureDoorResult } from 'design-build-extraction-mupdf';
import { completeWalls } from 'design-build-extraction-mupdf';
import type { AcceptedWall, RawSegment, ProtectedOpening } from 'design-build-extraction-mupdf';
import { choosePlanPage } from './plan-page';
import { createExtractionRunStore, extractionKey, streamRun, type ExtractionRunStore } from './extraction-runs';
import { checkFurnitureWithAi, type FurnitureCheckReport } from './furniture-ai';
import { readRequestProvider } from '@/features/providers/request-provider';
import { automaticModelRoutingEnabled, rankAutomaticModels, type AutoModelTask } from '@/features/providers/model-routing';
import { convertCadFileToPdf, detectCadFileFormat, type CadGlazingSegment, type CadImportResult, type CadSemanticBlock } from '@/features/cad-import/cad-import';
import { buildingBoundsFromPureWalls, fuseCadBlocksIntoColumns, fuseCadBlocksIntoFurniture } from '@/features/cad-import/cad-semantic-fusion';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_BYTES = 25 * 1024 * 1024; // 25 MB
const ALLOWED_MIME = new Set([
  'application/pdf',
  'application/octet-stream', // some clients send this for .pdf / .dwg / .dxf
  'application/acad',
  'application/x-acad',
  'application/dwg',
  'image/vnd.dwg',
  'application/dxf',
  'image/vnd.dxf',
  'text/plain',
]);

/**
 * Streamed reads of this server instance, by file: a client whose connection dropped
 * comes back to the read it started (see extraction-runs.ts). Kept on globalThis so
 * that every copy of this module in the process shares one store.
 */
function extractionRuns(): ExtractionRunStore {
  const g = globalThis as { __dbExtractionRuns?: ExtractionRunStore };
  // A store from before reads took turns (a dev server reloading this module) is replaced.
  if (typeof g.__dbExtractionRuns?.acquire !== 'function') g.__dbExtractionRuns = createExtractionRunStore();
  return g.__dbExtractionRuns;
}

/**
 * The page that holds the plan, with its vectors and walls. `step` is called before
 * each long stretch of work: a streamed answer says there where the read is, which
 * also keeps the connection from standing silent for the whole read.
 */
async function extractMultiPagePlanCandidate(
  doc: any,
  bytes: Uint8Array,
  collectPageVectors: (page: any, skipImages: boolean, pageIndex: number) => any,
  extractPureWallResult: (bytes: Uint8Array, pageIndex: number, a: undefined, b: undefined, c: false, aiScaleHintMmPerPt?: number, exactCadScaleMmPerPt?: number, precollected?: any) => any,
  step?: (message: string) => Promise<void>,
  /** 0-based page the user chose in the page chooser; skips the search for the plan. */
  chosenPage?: number,
  scaleHintForPage?: (page: any) => Promise<number | undefined>,
  exactCadScaleMmPerPt?: number,
) {
  function trace(pageIndex: number, page: any, captured: any, hint?: number) {
    if (!exactCadScaleMmPerPt) {
      try {
        const text = page.toStructuredText();
        try {
          if (/\b(section|elevation)\b/i.test(text.asText())) {
            const labels = JSON.parse(text.asJSON()).blocks.flatMap((b: any) => b.lines ?? []);
            captured.vectors = planViewport(captured.vectors, labels);
          }
        } finally { text.destroy(); }
      } catch { /* Unreadable captions leave the sheet intact. */ }
    }
    const all = captured.vectors;
    // Dense layered plots often contain more floor hatch and equipment marks
    // than architecture. Keep furniture for the symbol detector, not wall pairing.
    const dense = all.length > 40000;
    const wallLayer = /(?:^|[-_])(?:WALLS?|WLL)(?:[-_]|$)/i;
    const structural = /(?:^|[-_])(?:WALLS?|WLL|GLAZ|CURT|COLS?|DOOR|WIND|OPN|PART|SPS-BW|FNS-SWF|FNS-CRT)(?:[-_]|$)/i;
    const layered = dense && all.filter((v: any) => wallLayer.test(v.layer)).length >= 500;
    const frame = layered ? all.filter((v: any) => structural.test(v.layer) && !/PATT|HATCH/i.test(v.layer)
      && Math.max(v.bounds[2]-v.bounds[0], v.bounds[3]-v.bounds[1]) >= 1) : all;
    // Keep short swing arcs for scale checks. Their chords are often
    // below the minimum drawing detail kept for furniture placement.
    const plotVectors = layered ? all.filter((v: any) =>
      !/PATT|HATCH|G-IMPT|[-_]VIDEO|[-_]GRID|HSL|CSX/i.test(v.layer)) : undefined;
    const result = extractPureWallResult(bytes, pageIndex, undefined, undefined, false, hint, exactCadScaleMmPerPt,
      {...captured, vectors: frame, plotVectors});
    if (dense) {
      const minSpan = Math.min(8, 160 / (result.scaleMmPerPt || 25));
      // Short strokes are useful to the bench reader but join neighbouring
      // seats into a single cluster in the main furniture detector.
      captured.benchVectors = all.filter((v: any) => /(?:^|[-_])FURN(?:ITURE)?$/i.test(v.layer));
      captured.vectors = all.filter(({bounds: b, layer}: any) => {
        if (/door|wind|glaz|[-_]OPN[-_]/i.test(layer)) return true;
        if (layered && /PATT|HATCH|G-IMPT|[-_]VIDEO|[-_]GRID/i.test(layer)) return false;
        return Math.max(b[2]-b[0], b[3]-b[1]) >= minSpan;
      });
    }
    return result;
  }
  const count = typeof doc.countPages === 'function' ? doc.countPages() : 1;
  if (chosenPage !== undefined && chosenPage >= 0 && chosenPage < count && count > 1) {
    const page = doc.loadPage(chosenPage);
    const captured = collectPageVectors(page, false, chosenPage);
    await step?.(`Tracing the walls of page ${chosenPage + 1}`);
    const scaleHint = exactCadScaleMmPerPt ? undefined : await scaleHintForPage?.(page);
    const wallRaw = trace(chosenPage, page, captured, scaleHint);
    return { pageIndex: chosenPage, page, captured, wallRaw };
  }
  if (count <= 1) {
    const page = doc.loadPage(0);
    const captured = collectPageVectors(page, false, 0);
    await step?.('Tracing the walls');
    const scaleHint = exactCadScaleMmPerPt ? undefined : await scaleHintForPage?.(page);
    const wallRaw = trace(0, page, captured, scaleHint);
    return { pageIndex: 0, page, captured, wallRaw };
  }
  const limit = Math.min(count, 25);
  const scored: { idx: number; score: number }[] = [];
  for (let i = 0; i < limit; i++) {
    try {
      const p = doc.loadPage(i);
      const cap = collectPageVectors(p, false, i);
      const st = p.toStructuredText('preserve-whitespace');
      const txt = String(st.asText?.() ?? '');
      st.destroy?.();
      const planBoost = /\b(floor\s*plan|proposed\s*ground|ground\s*floor|first\s*floor|layout\s*plan|ga\s*plan|kitchen|wardrobe|banquette|booth)\b/i.test(txt)
        ? 2.5
        : /\b(cover|title\s*sheet|table\s*of\s*contents|general\s*notes|schedule)\b/i.test(txt)
          ? 0.4
          : 1.0;
      scored.push({ idx: i, score: (cap?.vectors?.length ?? 0) * planBoost });
      p.destroy?.();
    } catch {
      scored.push({ idx: i, score: 0 });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  // Walls of the likeliest pages; choosePlanPage says which of them is the plan to read.
  // Only the counts are kept. A page's full wall result, with its audit trail, runs to
  // hundreds of megabytes: six of them held at once is more than a hosted function has.
  const candidates: { pageIndex: number; wallCount: number; scaled: boolean }[] = [];
  const likeliest = scored.slice(0, 6);
  for (const [n, cand] of likeliest.entries()) {
    await step?.(`Finding the plan: sheet ${n + 1} of ${likeliest.length}`);
    try {
      const pure = extractPureWallResult(bytes, cand.idx, undefined, undefined, false);
      candidates.push({
        pageIndex: cand.idx,
        wallCount: pure?.accepted?.length ?? 0,
        scaled: pure?.scaleSource !== 'fallback',
      });
    } catch {
      /* skip failing page candidate */
    }
  }
  const planIdx = choosePlanPage(candidates)?.pageIndex ?? scored[0]?.idx ?? 0;
    const page = doc.loadPage(planIdx);
    const captured = collectPageVectors(page, false, planIdx);
    await step?.(`Tracing the walls of page ${planIdx + 1}`);
    const scaleHint = exactCadScaleMmPerPt ? undefined : await scaleHintForPage?.(page);
    const wallRaw = trace(planIdx, page, captured, scaleHint);
    return { pageIndex: planIdx, page, captured, wallRaw };
}

type ApiError = { error: string; code: string; detail?: string };

function fail(code: string, message: string, status: number, detail?: string) {
  const body: ApiError = { error: message, code, detail };
  return NextResponse.json(body, { status });
}

type MupdfLib = typeof import('design-build-extraction-mupdf');
type Pt = { x: number; y: number };
type ScaleAi = { runtime: import('design-build-extraction-ai').AiModelRuntime; modelId: string };

function requestModelForTask(p: ReturnType<typeof readRequestProvider>, task: AutoModelTask): string | undefined {
  if (!p) return undefined;
  if (p.automatic && automaticModelRoutingEnabled()) {
    return rankAutomaticModels(p.modelCandidates, p.providerType, task)[0] || p.modelId;
  }
  return p.modelId || p.modelCandidates?.[0];
}

/** Resolve the active provider only for this request; its key is never persisted. */
async function scaleAiFor(req: NextRequest): Promise<ScaleAi | null> {
  const p = readRequestProvider(req);
  const modelId = requestModelForTask(p, 'scale-recognition');
  if (!p?.apiKey || !modelId || (p.providerType === 'openai-compatible' && !p.baseUrl)) return null;
  try {
    const { createModelRuntime, GOOGLE_MODEL_MAP } = await import('design-build-extraction-ai');
    return {
      runtime: createModelRuntime({
        providerId: p.providerId ?? 'browser',
        providerType: p.providerType,
        ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
        apiKey: p.apiKey,
        ...(p.headers ? { headers: p.headers } : {}),
      }),
      modelId: GOOGLE_MODEL_MAP[modelId] || modelId,
    };
  } catch {
    console.warn('[MuPdfRoute] Scale model setup unavailable; continuing with in-house scale detection.');
    return null;
  }
}

/** Read an explicit printed ratio from the chosen sheet. A short timeout and every failure
 *  fall back to the in-house dimension and title-block detectors. */
async function recognizePrintedScale(
  mupdf: typeof import('mupdf'),
  page: any,
  ai: ScaleAi | null,
): Promise<number | undefined> {
  if (!ai) return undefined;
  let pix: any;
  try {
    const bounds = page.getBounds() as number[];
    const width = Math.max(1, (bounds[2] ?? 1) - (bounds[0] ?? 0));
    const height = Math.max(1, (bounds[3] ?? 1) - (bounds[1] ?? 0));
    const zoom = 1600 / Math.max(width, height);
    pix = page.toPixmap(mupdf.Matrix.scale(zoom, zoom), mupdf.ColorSpace.DeviceRGB, false, true);
    const png = Buffer.from(pix.asPNG());
    pix.destroy?.();
    pix = null;
    if (png.length > 4_000_000) return undefined;
    const answer = await ai.runtime.generate({
      prompt: 'Read only the explicit printed architectural drawing scale on this sheet. Do not estimate scale from room sizes, dimensions, page size, or visual appearance. If an explicit ratio such as SCALE 1:50 is legible, return JSON {"denominator":50,"evidence":"SCALE 1:50","confidence":0.95}. If no explicit ratio is legible, return {"denominator":null,"evidence":"","confidence":0}.',
      imageBase64: png.toString('base64'),
      imageMimeType: 'image/png',
      modelId: ai.modelId,
      json: true,
      timeoutMs: 6000,
    });
    const raw = answer.text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    const parsed = JSON.parse(raw) as { denominator?: unknown; evidence?: unknown; confidence?: unknown };
    const denominator = Number(parsed.denominator);
    const evidence = typeof parsed.evidence === 'string' ? parsed.evidence : '';
    const confidence = Number(parsed.confidence);
    if (!Number.isInteger(denominator) || denominator < 5 || denominator > 1000 || !Number.isFinite(confidence) || confidence < 0.82) return undefined;
    const ratio = new RegExp(`\\b1\\s*[:/]\\s*${denominator}\\b`);
    if (!/scale/i.test(evidence) || !ratio.test(evidence)) return undefined;
    return denominator * 25.4 / 72;
  } catch {
    console.warn('[MuPdfRoute] Printed-scale AI hint unavailable; continuing with in-house scale detection.');
    return undefined;
  } finally {
    pix?.destroy?.();
  }
}

function completionMetersPerPoint(pureResult: any): number {
  const scale = (pureResult.scaleMmPerPt ?? 13.12766664766308) / 1000;
  return Number.isFinite(scale) && scale > 0 ? scale : 13.12766664766308 / 1000;
}

function completionPointToMeters(point: Pt, metersPerPoint: number): Pt {
  return { x: point.x * metersPerPoint, y: point.y * metersPerPoint };
}

function completionMetersToPoint(point: Pt, metersPerPoint: number): Pt {
  return { x: point.x / metersPerPoint, y: point.y / metersPerPoint };
}

function acceptedWallsForCompletion(pureResult: any): AcceptedWall[] {
  const metersPerPoint = completionMetersPerPoint(pureResult);
  return (pureResult.accepted ?? []).filter((wall: any) => wall.centerline?.a && wall.centerline?.b).map((wall: any) => ({
    physicalWallId: wall.physicalWallId ?? wall.id,
    startM: completionPointToMeters(wall.centerline.a, metersPerPoint),
    endM: completionPointToMeters(wall.centerline.b, metersPerPoint),
    thicknessM: typeof wall.thickness === 'number'
      ? wall.thickness * metersPerPoint
      : (wall.thicknessM ?? 0.2),
    sourceSegmentIds: [...new Set([...(wall.sourceSubpathIds ?? []), ...(wall.sourceStrokeIds ?? [])])],
  }));
}

function completionSegmentsForVectors(
  vectors: any[],
  collectSegments: (vectors: any[]) => any[],
  metersPerPoint: number,
  roiMupdf?: [number, number, number, number],
  applyRoi = false,
): RawSegment[] {
  const layerByOp = new Map<string, string>();
  for (const v of vectors) {
    const layer = typeof v?.layer === 'string' ? v.layer.trim() : '';
    if (!layer) continue;
    const keys = [v.id, v.opId, v.sourceRootId, ...(Array.isArray(v.subpathIds) ? v.subpathIds : [])];
    for (const k of keys) {
      if (typeof k === 'string' && k) layerByOp.set(k, layer);
    }
  }
  const padPt = applyRoi && Array.isArray(roiMupdf) && roiMupdf.length === 4 ? (4.0 / metersPerPoint) : 0;
  const rx0 = applyRoi && roiMupdf ? roiMupdf[0] - padPt : -Infinity;
  const ry0 = applyRoi && roiMupdf ? roiMupdf[1] - padPt : -Infinity;
  const rx1 = applyRoi && roiMupdf ? roiMupdf[2] + padPt : Infinity;
  const ry1 = applyRoi && roiMupdf ? roiMupdf[3] + padPt : Infinity;
  const inRoi = (x: number, y: number) => x >= rx0 && x <= rx1 && y >= ry0 && y <= ry1;

  const out: RawSegment[] = [];
  for (const segment of collectSegments(vectors)) {
    if (applyRoi && roiMupdf) {
      const mx = (segment.a.x + segment.b.x) * 0.5;
      const my = (segment.a.y + segment.b.y) * 0.5;
      if (!inRoi(segment.a.x, segment.a.y) && !inRoi(segment.b.x, segment.b.y) && !inRoi(mx, my)) continue;
    }
    const layer =
      layerByOp.get(segment.op) ??
      (Array.isArray(segment.sourceSubpathIds)
        ? segment.sourceSubpathIds.map((id: string) => layerByOp.get(id)).find(Boolean)
        : undefined);
    out.push({
      id: segment.id,
      a: completionPointToMeters(segment.a, metersPerPoint),
      b: completionPointToMeters(segment.b, metersPerPoint),
      sourceOperationId: segment.op,
      sourceSubpathIds: segment.sourceSubpathIds ?? [],
      strokeWidthPt: typeof segment.w === 'number' ? segment.w : undefined,
      hasStroke: typeof segment.stroke === 'boolean' ? segment.stroke : undefined,
      hasFill: typeof segment.fill === 'boolean' ? segment.fill : undefined,
      shade: typeof segment.shade === 'number' ? segment.shade : undefined,
      fillShade: typeof segment.fillShade === 'number' ? segment.fillShade : undefined,
      ...(layer ? { layer } : {}),
    });
  }
  return out;
}

function protectedOpeningFromInterval(
  openingId: string,
  openingType: ProtectedOpening['openingType'],
  physicalWallId: string | undefined,
  interval: { from: number; to: number; unit?: string } | undefined,
  acceptedWalls: AcceptedWall[],
  metersPerPoint: number,
): ProtectedOpening | null {
  if (!physicalWallId || !interval || interval.unit && interval.unit !== 'mupdf-point') return null;
  const wall = acceptedWalls.find((candidate) => candidate.physicalWallId === physicalWallId);
  if (!wall) return null;
  const dx = wall.endM.x - wall.startM.x;
  const dy = wall.endM.y - wall.startM.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return null;
  const fromM = Math.min(interval.from, interval.to) * metersPerPoint;
  const toM = Math.max(interval.from, interval.to) * metersPerPoint;
  if (!(toM > fromM)) return null;
  const ux = dx / length;
  const uy = dy / length;
  const worldStart = { x: wall.startM.x + ux * fromM, y: wall.startM.y + uy * fromM };
  const worldEnd = { x: wall.startM.x + ux * toM, y: wall.startM.y + uy * toM };
  return {
    openingId,
    openingType,
    selectedPhysicalWallId: physicalWallId,
    worldStart,
    worldEnd,
    worldCentre: { x: (worldStart.x + worldEnd.x) / 2, y: (worldStart.y + worldEnd.y) / 2 },
    widthM: toM - fromM,
    confidence: 'VERIFIED',
    protectionStatus: 'VERIFIED_OPENING',
  };
}

/**
 * Drops from the wall reader's walls what is no wall: where the drawing hatches its walls,
 * short ones drawn as two bare lines (a counter, a hob, a breakfast bar), and anywhere, a
 * tight box round a label (a room or door tag). Their lines go back to the furniture readers.
 * Windows and doors are still read against every wall (`full`, so they come out as before);
 * a wall that holds a door (`keep`) stays whatever it looks like, and windows in a dropped wall
 * (`gone`) are left out. Never fatal: on any failure every wall stays.
 */
function dropWallsNotWalls(
  lib: Pick<MupdfLib, 'wallsNotWalls' | 'furnitureTextsFromStructuredText'>,
  pureResult: any,
  vectors: any[],
  page: any,
  keep: ReadonlySet<string> = new Set(),
): { full: any; gone: Set<string> } {
  const full = { ...pureResult, accepted: pureResult.accepted };
  const none = { full, gone: new Set<string>() };
  try {
    if (pureResult.scaleSource === 'fallback' || !(pureResult.scaleMmPerPt > 0)) return none;
    const accepted: any[] = pureResult.accepted ?? [];
    const index: number[] = [];
    const walls: { a: Pt; b: Pt; t?: number }[] = [];
    accepted.forEach((w, i) => {
      if (!w?.centerline?.a || !w?.centerline?.b) return;
      index.push(i);
      walls.push({ a: w.centerline.a, b: w.centerline.b, t: w.thickness });
    });
    let texts: any[] = [];
    try {
      texts = lib.furnitureTextsFromStructuredText(page.toStructuredText('preserve-whitespace').asJSON());
    } catch {
      texts = [];
    }
    const drop = lib.wallsNotWalls(walls, vectors, pureResult.scaleMmPerPt / 1000, texts);
    if (!drop.size) return none;
    const at = new Set([...drop.keys()].map((k) => index[k]).filter((i) => !keep.has(String(accepted[i].physicalWallId ?? accepted[i].id))));
    if (!at.size) return none;
    const gone = new Set<string>([...at].map((i) => String(accepted[i].physicalWallId ?? accepted[i].id)));
    pureResult.accepted = accepted.filter((_, i) => !at.has(i));
    return { full, gone };
  } catch {
    return none;
  }
}

function buildClaimedVectorIds(
  pureResult: any,
  curvedWalls: any[] = [],
  windowSpecs: any[] = [],
  doorSpecs: any[] = [],
  columnContracts: any[] = [],
): Set<string> {
  const claimed = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id !== 'string' || !id) return;
    claimed.add(id.split(':')[0]);
  };
  for (const w of pureResult?.accepted ?? []) {
    for (const id of w?.sourceRootIds ?? []) add(id);
    for (const id of w?.sourceSubpathIds ?? []) add(id);
    for (const id of w?.sourceStrokeIds ?? []) add(id);
  }
  for (const cw of curvedWalls ?? []) {
    for (const id of cw?.sourceOperationIds ?? []) add(id);
  }
  for (const ws of windowSpecs ?? []) {
    for (const id of ws?.provenance?.sourcePrimitiveIds ?? []) add(id);
  }
  for (const ds of doorSpecs ?? []) {
    for (const id of ds?.sourceOperationIds ?? []) add(id);
    for (const id of ds?.sourceSegmentIds ?? []) add(id);
    for (const id of ds?.provenance?.sourcePrimitiveIds ?? []) add(id);
  }
  for (const col of columnContracts ?? []) {
    for (const id of col?.sourceOperationIds ?? []) add(id);
  }
  return claimed;
}

/**
 * Loose furniture, fittings and fixtures read from the drawing's furniture layers
 * (or unclaimed interior blocks on layerless drawings), with each footprint in Pascal
 * metres (x, z), internal sub-parts, subtype classification, and facing direction.
 * Never fatal: a failure or a drawing without a real scale only means no furniture.
 */
type FurnitureLib = Pick<
  MupdfLib,
  'detectFurniture' | 'furnitureTextsFromStructuredText' | 'documentFrameFromPure' | 'pickCheckCandidates' | 'checkCropRect' | 'furnitureCheckPrompt' | 'parseFurnitureCheck' | 'applyFurnitureCheck' | 'combineCheckVerdicts' | 'groupFurnitureTypes' | 'findEmptyInkedSpaces' | 'emptySpaceRecoveryPrompt' | 'parseEmptySpaceRecovery'
>;

/** The user's vision model for the AI furniture check (furniture-ai.ts), when asked for. */
interface FurnitureAi {
  runtime: import('design-build-extraction-ai').AiModelRuntime;
  modelId: string;
  mupdf: typeof import('mupdf');
  /** furniture-check.ts's version: a kept read made with older rules is not handed out. */
  version: number;
  extendedReview: boolean;
}

/**
 * The AI furniture check is run when the request asks for it (?furnitureCheck=ai) and
 * sends a provider with a key and a model (header x-db-provider, as for AI extraction).
 */
async function furnitureAiFor(req: NextRequest, mupdf: typeof import('mupdf')): Promise<FurnitureAi | null> {
  if (req.nextUrl.searchParams.get('furnitureCheck') !== 'ai') return null;
  const p = readRequestProvider(req);
  const selectedModelId = requestModelForTask(p, 'furniture-check');
  if (!p?.apiKey || !selectedModelId) return null;
  if (p.providerType === 'openai-compatible' && !p.baseUrl) return null;
  const { createModelRuntime, GOOGLE_MODEL_MAP } = await import('design-build-extraction-ai');
  const { FURNITURE_CHECK_VERSION } = await import('design-build-extraction-mupdf');
  return {
    runtime: createModelRuntime({
      providerId: p.providerId ?? 'browser',
      providerType: p.providerType,
      ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
      apiKey: p.apiKey,
      ...(p.headers ? { headers: p.headers } : {}),
    }),
    modelId: GOOGLE_MODEL_MAP[selectedModelId] || selectedModelId,
    mupdf,
    version: FURNITURE_CHECK_VERSION,
    extendedReview: req.nextUrl.searchParams.get('roomReview') === 'extended',
  };
}

/**
 * Furniture is read from the drawing only when asked for: ?furniture=on on the request, or
 * DB_FURNITURE_READ=on on the server (?furniture=off turns it off again). On a sheet whose
 * furniture layers hold a hundred thousand strokes it took two minutes and more, after the
 * model itself was ready, and the read did not end until it had.
 */
function furnitureWanted(req: NextRequest): boolean {
  const asked = req.nextUrl.searchParams.get('furniture');
  if (asked === 'on') return true;
  if (asked === 'off') return false;
  return process.env.DB_FURNITURE_READ === 'on';
}

/** The answer's furniture when none was read. */
const NO_FURNITURE = { pieces: [] as any[], types: [] as any[], zones: [] as any[], layers: [] as string[] };

/**
 * The plan's picture under the model: the page drawn at about 1600 px on its longer side,
 * cut to the building. Never fatal: undefined when it cannot be drawn.
 */
async function renderGuide(mupdf: typeof import('mupdf'), page: any, pureResult: any, logLabel: string): Promise<string | undefined> {
  try {
    const [px0, py0, px1, py1] = pureResult.pageBoundsMupdf;
    const [rx0, ry0, rx1, ry1] = pureResult.activeBuildingRegionMupdf;
    const pageWpt = px1 - px0;
    const pageHpt = py1 - py0;
    const zoom = Math.max(1600 / pageWpt, 1600 / pageHpt);
    const matrix = mupdf.Matrix.scale(zoom, zoom);
    const pix = page.toPixmap(matrix, mupdf.ColorSpace.DeviceRGB, false, false);
    const W = pix.getWidth();
    const H = pix.getHeight();
    const left = Math.max(0, Math.min(Math.round((rx0 - px0) * zoom), Math.round((rx1 - px0) * zoom)));
    const right = Math.min(W, Math.max(Math.round((rx0 - px0) * zoom), Math.round((rx1 - px0) * zoom)));
    const top = Math.max(0, Math.min(Math.round((ry0 - py0) * zoom), Math.round((ry1 - py0) * zoom)));
    const bottom = Math.min(H, Math.max(Math.round((ry0 - py0) * zoom), Math.round((ry1 - py0) * zoom)));
    const cw = right - left;
    const ch = bottom - top;
    if (!(cw > 10 && ch > 10)) return undefined;
    const full = Buffer.from(pix.getPixels() as unknown as Uint8Array);
    const cropped = Buffer.alloc(cw * ch * 4);
    for (let y = 0; y < ch; y++) {
      const srcRow = (top + y) * pix.getStride() + left * 3;
      const dstRow = y * cw * 4;
      for (let x = 0; x < cw; x++) {
        cropped[dstRow + x * 4] = full[srcRow + x * 3];
        cropped[dstRow + x * 4 + 1] = full[srcRow + x * 3 + 1];
        cropped[dstRow + x * 4 + 2] = full[srcRow + x * 3 + 2];
        cropped[dstRow + x * 4 + 3] = 255;
      }
    }
    const { encodePng } = await import('@/harness/encode-png');
    const pngBuf = encodePng(cropped, cw, ch);
    return `data:image/png;base64,${pngBuf.toString('base64')}`;
  } catch (ge) {
    console.warn(`[${logLabel}] guide rendering skipped:`, ge);
    return undefined;
  }
}

/**
 * What the client needs to show the drawing and the slab before the walls arrive: the page
 * frame, the slab (the building's rectangle) and the building region the guide is cut to.
 * All three come from the traced page alone, so they are the ones the walls arrive with.
 */
function planShell(toExtractionResult: MupdfLib['toExtractionResult'], pureResult: any, fileName: string) {
  const plan = toExtractionResult(pureResult, { fileName });
  return { document: plan.document, slab: plan.slab, activeBuildingRegionMupdf: pureResult.activeBuildingRegionMupdf };
}

/** A drawing too dense for face pairing (FACE_PAIR_LIMITS) keeps only its endpoint bridges. */
function logFacePairing(logLabel: string, facePairing: { skipped: boolean; tested?: number; kept?: number }) {
  if (!facePairing.skipped) return;
  console.log(`[${logLabel}] Wall completion: the drawing is too dense for face pairing (${facePairing.tested} segment pairs looked at, ${facePairing.kept} face pairs); endpoint bridges only.`);
}

async function furnitureFor(
  lib: FurnitureLib,
  createCoordinateFrame: typeof import('design-build-coordinate-frame').createCoordinateFrame,
  vectors: any[],
  page: any,
  pureResult: any,
  extraWalls: { a: Pt; b: Pt; t?: number }[] = [],
  claimedVectorIds?: ReadonlySet<string>,
  ai?: FurnitureAi | null,
  onDetected?: (furniture: any) => Promise<void> | void,
  cadBlocks?: readonly CadSemanticBlock[],
  benchVectors?: import('design-build-extraction-mupdf').MuVector[],
) {
  const none = { pieces: [] as any[], types: [] as any[], zones: [] as any[], layers: [] as string[] };
  if (pureResult.scaleSource === 'fallback') return none;
  try {
    const accepted: any[] = pureResult.accepted ?? [];
    let within: [number, number, number, number] | undefined;
    if (accepted.length >= 4) {
      const xs = accepted.flatMap((w) => [w.centerline.a.x, w.centerline.b.x]);
      const ys = accepted.flatMap((w) => [w.centerline.a.y, w.centerline.b.y]);
      const m = 1 / (pureResult.scaleMmPerPt / 1000);
      within = [Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m];
    }
    let texts: any[] = [];
    try {
      texts = lib.furnitureTextsFromStructuredText(page.toStructuredText('preserve-whitespace').asJSON());
    } catch {
      texts = [];
    }
    const walls = [
      ...accepted.filter((w) => w?.centerline?.a && w?.centerline?.b).map((w) => ({ a: w.centerline.a, b: w.centerline.b, t: w.thickness })),
      ...extraWalls,
    ];
    let dropped: any[] = [];
    const read = lib.detectFurniture(
      { vectors, benchVectors, scaleMmPerPt: pureResult.scaleMmPerPt, within, texts, walls, claimedVectorIds, roomVision: !!ai },
      undefined,
      ai ? { broadPieces: (rows) => { dropped = rows.filter((r) => !r.decision); } } : undefined,
    );
    const enrich = (initial: typeof read.pieces) => {
      const pieces = specialistFurniture(initial, vectors, texts, pureResult.scaleMmPerPt / 1000, within);
      if (pieces === initial) return {};
      return { pieces, types: lib.groupFurnitureTypes(pieces),
        layers: [...new Set([...read.layers,...pieces.map(p=>p.layer)])] };
    };
    if (!ai) Object.assign(read, enrich(read.pieces));
    // Keep the drawing anchors internal until recognition finishes. Streaming an
    // early furniture payload installs provisional models and can bind stale VE types.
    if (!ai && onDetected) {
      try { await onDetected(serializeFurniture(lib, createCoordinateFrame, pureResult, read, undefined, cadBlocks)); }
      catch { /* a disconnected stream does not stop extraction */ }
    }
    let found: { pieces: any[]; types: any[]; zones?: any[]; layers: string[]; diagnostics: any } = read;
    // AI is optional. Failures keep all measured pieces available for placement.
    let check: FurnitureCheckReport | undefined;
    if (ai && (read.pieces.length || dropped.length || read.spaces?.length || read.visionRooms?.length)) {
      const checked = await checkFurnitureWithAi({
        lib,
        mupdf: ai.mupdf,
        page,
        found: read,
        dropped,
        vectors,
        claimedVectorIds,
        mPerPt: pureResult.scaleMmPerPt / 1000,
        runtime: ai.runtime,
        modelId: ai.modelId,
        extendedReview: ai.extendedReview,
        timeoutMs: ai.extendedReview ? 90_000 : 45_000,
      }).catch(() => ({
        pieces: read.pieces, types: read.types,
        check: { model: ai.modelId, asked: 0, answered: 0, changes: [], ms: 0, skipped: 'failed' } as FurnitureCheckReport,
      }));
      found = { ...read, pieces: checked.pieces, types: checked.types };
      check = checked.check;
      console.log(`[MuPdfRoute] Furniture check (${check.model}): ${check.asked} asked, ${check.answered} answered, ${check.changes.length} changes in ${check.ms} ms${check.skipped ? ` (${check.skipped}${check.refused ? `: ${check.refused}` : ''})` : ''}.`);
    }
    if (ai) Object.assign(found, enrich(found.pieces));
    const output = serializeFurniture(lib, createCoordinateFrame, pureResult, found, check, cadBlocks);
    const facing = output.pieces.filter((p: any) => typeof p.facing === 'number').length;
    const broadCount = output.pieces.filter((p: any) => p.sourceMode === 'broad').length;
    console.log(`[MuPdfRoute] Furniture: ${output.pieces.length} pieces (${broadCount} broad) in ${output.types.length} types, ${(output.zones ?? []).length} zones from ${output.layers.length} layers, ${facing} facing a known way (${read.diagnostics.ms} ms).`);
    return output;
  } catch (e) {
    console.warn('[MuPdfRoute] furniture detection skipped:', e);
    return none;
  }
}

function serializeFurniture(
  lib: FurnitureLib,
  createCoordinateFrame: typeof import('design-build-coordinate-frame').createCoordinateFrame,
  pureResult: any,
  found: { pieces: any[]; types: any[]; zones?: any[]; layers: string[]; visionRooms?: import('design-build-extraction-mupdf').FurnitureResult['visionRooms'] },
  check?: FurnitureCheckReport,
  cadBlocks?: readonly CadSemanticBlock[],
) {
  const hasCadBlocks = Array.isArray(cadBlocks) && cadBlocks.some((b) => b.category === 'sanitary' || b.category === 'furniture');
  if (!found.pieces.length && !(found.zones?.length ?? 0) && !hasCadBlocks) {
    return { ...NO_FURNITURE, layers: found.layers ?? [], ...(check ? { check } : {}) };
  }
  const frameIn = lib.documentFrameFromPure(pureResult);
  const cf = createCoordinateFrame({
    pageBoundsPt: frameIn.pageBoundsPt,
    scaleMmPerPt: frameIn.scaleMmPerPt,
    pageWidthM: frameIn.widthM,
    pageHeightM: frameIn.heightM,
  });
  const toM = (p: Pt) => {
    const [x, y] = cf.toPascal(p.x, p.y);
    return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
  };
  const planAngle = (c: Pt, a: number) => {
    const [x0, y0] = cf.toPascal(c.x, c.y);
    const [x1, y1] = cf.toPascal(c.x + Math.cos(a) * 10, c.y + Math.sin(a) * 10);
    return Math.round(Math.atan2(y1 - y0, x1 - x0) * 1000) / 1000;
  };
  const roomAt = new Map<string, { roomId: string; roomLabel: string }>();
  found.visionRooms?.forEach((room, i) => {
    const local = !room.label || /^local context/i.test(room.label);
    const group = { roomId: 'room-' + (i + 1), roomLabel: local ? 'Area ' + (i + 1) : room.label };
    for (const id of room.pieceIds) roomAt.set(id, group);
    for (const r of room.reserves ?? []) for (const id of r.vectorIds) roomAt.set('ink:' + id, group);
  });
  let pieces = found.pieces.map((p: any) => ({
    id: p.id,
    ...(roomAt.get(p.id) ?? (p.aiCheck?.added ? roomAt.get('ink:' + p.vectorIds?.[0]) : undefined)),
    typeId: p.typeId,
    layer: p.layer,
    family: p.family,
    kind: p.kind,
    ...(p.subtype ? { subtype: p.subtype } : {}),
    ...(p.room ? { room: p.room } : {}),
    ...(p.sourceMode ? { sourceMode: p.sourceMode } : {}),
    ...(typeof p.confidence === 'number' ? { confidence: p.confidence } : {}),
    ...(typeof p.clusterCount === 'number' ? { clusterCount: p.clusterCount } : {}),
    ...(p.customModel ? { customModel: true } : {}),
    shape: p.shape,
    widthM: p.widthM,
    depthM: p.depthM,
    heightM: p.heightM,
    areaM2: p.areaM2,
    angle: p.angle,
    ...(p.label ? { label: p.label } : {}),
    ...(typeof p.facing === 'number' ? { facing: planAngle(p.center, p.facing), facingBy: p.facingBy } : {}),
    ...(p.libraryModelId ? {libraryModelId:p.libraryModelId} : {}),
    ...(p.rowPath ? {rowPathM:p.rowPath.map(toM)} : {}),
    centerM: toM(p.center),
    outlineM: p.outline.map(toM),
    ...(Array.isArray(p.subParts) && p.subParts.length
      ? { subParts: p.subParts.map((sp: any) => ({ role: sp.role, outlineM: sp.outline.map(toM), ...(sp.dashed ? { dashed: true } : {}) })) }
      : {}),
    ...(p.aiCheck ? { aiCheck: p.aiCheck } : {}),
  }));
  let types = found.types;
  let layers = found.layers;
  if (hasCadBlocks && cadBlocks) {
    const bounds = buildingBoundsFromPureWalls(pureResult.accepted ?? [], (x, y) => cf.toPascal(x, y));
    const fused = fuseCadBlocksIntoFurniture({
      pieces,
      types,
      layers,
      cadBlocks,
      toPascal: (x, y) => cf.toPascal(x, y),
      buildingBounds: bounds,
    });
    pieces = fused.pieces;
    types = fused.types;
    layers = fused.layers;
    if (fused.stats.relabelledCount > 0 || fused.stats.recoveredCount > 0) {
      console.log(
        `[MuPdfRoute] CAD-native blocks fused: ${fused.stats.relabelledCount} relabelled, ${fused.stats.recoveredCount} missed symbols recovered (out of ${cadBlocks.length} CAD blocks).`,
      );
    }
  }
  const zones = (found.zones ?? []).map((z: any) => ({
    id: z.id,
    kind: z.kind,
    shape: z.shape,
    centerM: toM(z.center),
    widthM: z.widthM,
    depthM: z.depthM,
    ...(typeof z.radiusM === 'number' ? { radiusM: z.radiusM } : {}),
    ...(Array.isArray(z.innerRadiiM) && z.innerRadiiM.length ? { innerRadiiM: z.innerRadiiM } : {}),
    outlineM: (z.outline ?? []).map(toM),
    ...(z.label ? { label: z.label } : {}),
    ...(z.roomContext ? { roomContext: z.roomContext } : {}),
    ...(z.layer ? { layer: z.layer } : {}),
  }));
  return { pieces, types, ...(zones.length ? { zones } : {}), layers, ...(check ? { check } : {}) };
}

/**
 * Curved walls, glass partitions and pods read from the drawing's own arcs, cut into
 * Pascal walls (start, end, curveOffset). Straight walls read from the same curves are
 * dropped in their favour. Never fatal: a failure only means no curved walls.
 */
function curvedWallsFor(
  lib: Pick<MupdfLib, 'detectCurvedWalls' | 'curvedWallPieces' | 'curvedBandUnder' | 'documentFrameFromPure' | 'arcWalls'>,
  createCoordinateFrame: typeof import('design-build-coordinate-frame').createCoordinateFrame,
  vectors: any[],
  pureResult: any,
  geometryHash: string,
) {
  const none = { walls: [] as any[], pods: [] as any[], doorSpecs: [] as any[], dropWallIds: new Set<string>(), onCurve: (_a?: Pt, _b?: Pt) => false, facingWalls: [] as { a: Pt; b: Pt; t?: number }[] };
  // curved walls are matched in metres: without a real scale there is nothing to match
  if (pureResult.scaleSource === 'fallback') return none;
  try {
    // Only inside the building's extent (straight walls plus 3 m): not title blocks, logos or legends.
    const accepted: any[] = pureResult.accepted ?? [];
    let within: [number, number, number, number] | undefined;
    if (accepted.length >= 4) {
      const xs = accepted.flatMap((w) => [w.centerline.a.x, w.centerline.b.x]);
      const ys = accepted.flatMap((w) => [w.centerline.a.y, w.centerline.b.y]);
      const m = 3 / (pureResult.scaleMmPerPt / 1000);
      within = [Math.min(...xs) - m, Math.min(...ys) - m, Math.max(...xs) + m, Math.max(...ys) + m];
    }
    const found = lib.detectCurvedWalls({ vectors, scaleMmPerPt: pureResult.scaleMmPerPt, within });
    if (found.segments.length === 0) return none;
    const frameIn = lib.documentFrameFromPure(pureResult);
    const cf = createCoordinateFrame({
      pageBoundsPt: frameIn.pageBoundsPt,
      scaleMmPerPt: frameIn.scaleMmPerPt,
      pageWidthM: frameIn.widthM,
      pageHeightM: frameIn.heightM,
    });
    const walls: any[] = lib.curvedWallPieces(found.segments, (x, y) => cf.toPascal(x, y)).map((p) => ({ ...p, sourceHash: geometryHash }));
    // Doors in pod gaps: a straight wall across the gap holds an ordinary door (Pascal
    // curved walls cannot hold openings). The door uses the door installer's contract.
    const doorSpecs: any[] = [];
    for (const d of found.podDoors) {
      const [sx, sy] = cf.toPascal(d.start.x, d.start.y);
      const [ex, ey] = cf.toPascal(d.end.x, d.end.y);
      walls.push({
        id: d.id, segmentId: d.id, podId: d.podId, kind: d.kind, role: 'pod-door',
        start: { x: sx, y: sy }, end: { x: ex, y: ey }, curveOffset: 0,
        thicknessM: d.thicknessM, lengthM: d.widthM, sourceOperationIds: d.sourceOperationIds, sourceHash: geometryHash,
      });
      const margin = Math.min(0.02, d.widthM * 0.02);
      doorSpecs.push({
        id: d.id,
        doorAssemblyId: d.id,
        wallId: d.id,
        doorType: 'POD_SWING',
        intervalStartM: margin,
        intervalEndM: d.widthM - margin,
        widthM: d.widthM - 2 * margin,
        hingeSide: d.hingeSide,
        swingDirection: d.swingDirection,
        evidenceMode: 'GEOMETRY_ONLY',
        annotationIds: [],
        sourceSegmentIds: [],
        sourceOperationIds: d.sourceOperationIds,
        glazed: d.kind === 'glass',
        provenance: { confidence: 0.85, extractionType: 'curved-pod-door', note: d.podId },
      });
    }
    const pods = found.pods.map((p) => {
      const [x, y] = cf.toPascal(p.center.x, p.center.y);
      return { ...p, centerPascal: { x, y } };
    });
    const tolPt = 0.1 / (pureResult.scaleMmPerPt / 1000);
    const onCurve = (a?: Pt, b?: Pt) => !!a && !!b && !!lib.curvedBandUnder(a, b, found.segments, tolPt);
    const dropWallIds = new Set<string>();
    for (const w of pureResult.accepted ?? []) {
      if (onCurve(w.centerline?.a, w.centerline?.b)) dropWallIds.add(w.physicalWallId);
    }
    // Curved walls and pod doors in page points, for turning furniture with its back to them.
    const ptPerM = 1 / (pureResult.scaleMmPerPt / 1000);
    const facingWalls = [...lib.arcWalls(found.segments), ...found.podDoors.map((d) => ({ a: d.start, b: d.end, t: d.thicknessM * ptPerM }))];
    console.log(`[MuPdfRoute] Curved walls: ${found.segments.length} arcs -> ${walls.length} walls, ${pods.length} pods, ${doorSpecs.length} pod doors, ${dropWallIds.size} straight duplicates dropped.`);
    return { walls, pods, doorSpecs, dropWallIds, onCurve, facingWalls };
  } catch (e) {
    console.warn('[MuPdfRoute] curved wall detection skipped:', e);
    return none;
  }
}

export async function POST(req: NextRequest) {
  console.log('[MuPdfRoute] POST request received');
  let bytes: Uint8Array;
  let fileName = 'upload.pdf';

  try {
    const contentType = req.headers.get('content-type') ?? '';

    // Support multipart/form-data (file field) and raw application/pdf body.
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return fail('invalid-input', 'No PDF file field in multipart upload.', 400);
      }
      fileName = file.name || fileName;
      const buf = Buffer.from(await file.arrayBuffer());
      bytes = new Uint8Array(buf);
    } else if (contentType.includes('application/json')) {
      const json = await req.json();
      if (json?.attachment?.bytes && Array.isArray(json.attachment.bytes)) {
        bytes = Uint8Array.from(json.attachment.bytes);
        fileName = json.attachment.fileName || fileName;
      } else if (typeof json?.pdfBase64 === 'string') {
        bytes = Uint8Array.from(Buffer.from(json.pdfBase64, 'base64'));
        fileName = json.fileName || fileName;
      } else {
        return fail('invalid-input', 'JSON body must carry attachment.bytes or pdfBase64.', 400);
      }
    } else {
      // Raw PDF / DWG / DXF body.
      const headerName = req.headers.get('x-file-name');
      if (headerName) {
        try { fileName = decodeURIComponent(headerName); } catch { fileName = headerName; }
      }
      const buf = Buffer.from(await req.arrayBuffer());
      bytes = new Uint8Array(buf);
    }
  } catch (e) {
    return fail('invalid-input', 'Could not read request body.', 400, e instanceof Error ? e.message : String(e));
  }

  console.log(`[MuPdfRoute] Request body parsed, filename: ${fileName}, bytes length: ${bytes?.length ?? 0}`);

  // Validate MIME + size.
  const declaredMime = (req.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (declaredMime.includes('multipart/form-data') || declaredMime.includes('application/json')) {
    // multipart/json is fine; magic-byte check below is authoritative.
  } else if (declaredMime && !ALLOWED_MIME.has(declaredMime) && !declaredMime.includes('pdf') && !/acad|dwg|dxf/i.test(declaredMime)) {
    // PNG/JPEG must be routed to AI extraction, not Pure MuPDF.
    return fail('unsupported-input', 'Pure MuPDF accepts vector PDF, DWG, or DXF. Use the AI (Gemini) method for PNG/JPEG.', 415);
  }
  if (!bytes || bytes.length === 0) {
    return fail('empty-document', 'Empty document.', 400);
  }
  if (bytes.length > MAX_BYTES) {
    return fail('unsupported-input', `File exceeds ${MAX_BYTES} bytes.`, 413);
  }

  const inputFormat = detectCadFileFormat(bytes, fileName);
  if (inputFormat === 'unknown') {
    return fail('invalid-pdf', 'File is not a valid PDF, DWG, or DXF drawing.', 400);
  }

  // ?page=N (1-based): the sheet/layout the user picked in the page chooser
  const pageParam = Number(req.nextUrl.searchParams.get('page'));
  const chosenPage = Number.isInteger(pageParam) && pageParam >= 1 ? pageParam - 1 : undefined;
  const reqLayout = req.nextUrl.searchParams.get('layout')?.trim() || undefined;

  // Native AutoCAD .dwg / .dxf -> clean title-block-filtered exact-scale vector PDF
  const originalBytesForHash = bytes;
  let cadImportInfo: CadImportResult | null = null;
  let effectiveChosenPage = chosenPage;
  let exactCadScaleMmPerPt: number | undefined;
  if (inputFormat === 'dwg' || inputFormat === 'dxf') {
    try {
      cadImportInfo = await convertCadFileToPdf(bytes, fileName, {
        mode: 'extract',
        chosenPage: chosenPage !== undefined ? chosenPage + 1 : undefined,
        layout: reqLayout,
        stripTitleBlocks: true,
      });
      bytes = cadImportInfo.pdfBytes;
      effectiveChosenPage = 0; // single plotted sheet
      exactCadScaleMmPerPt = cadImportInfo.selectedSheet?.scaleMmPerPt ?? undefined;
      console.log(
        `[MuPdfRoute] CAD ${cadImportInfo.sourceFormat.toUpperCase()} imported via ${cadImportInfo.engine}: layout="${cadImportInfo.selectedSheet?.layout ?? 'Model'}" units=${cadImportInfo.units} scale=1:${cadImportInfo.selectedSheet?.scaleDenominator ?? '?'} (${exactCadScaleMmPerPt ?? 'auto'} mm/pt) hiddenTitleBlockLayers=[${cadImportInfo.hiddenTitleBlockLayers.join(',')}] in ${cadImportInfo.elapsedMs}ms`,
      );
    } catch (cadErr) {
      return fail(
        'cad-import-failed',
        cadErr instanceof Error ? cadErr.message : 'Could not import CAD drawing.',
        422,
      );
    }
  }
  const cadImportSummary = cadImportInfo
    ? {
        engine: cadImportInfo.engine,
        sourceFormat: cadImportInfo.sourceFormat,
        dwgHeader: cadImportInfo.dwgHeader,
        units: cadImportInfo.units,
        selectedLayout: cadImportInfo.selectedSheet?.layout ?? 'Model',
        selectedTitle: cadImportInfo.selectedSheet?.title ?? '',
        scaleDenominator: cadImportInfo.selectedSheet?.scaleDenominator ?? null,
        scaleMmPerPt: exactCadScaleMmPerPt ?? null,
        hiddenTitleBlockLayers: cadImportInfo.hiddenTitleBlockLayers,
        hiddenMepLayers: cadImportInfo.hiddenMepLayers,
        hiddenRcpLayers: cadImportInfo.hiddenRcpLayers,
        glazingLayers: cadImportInfo.glazingLayers,
        wallLayers: cadImportInfo.wallLayers,
        cadGlazingCount: cadImportInfo.cadGlazingSegments.length,
        cadBlockCount: cadImportInfo.cadBlocks.length,
        detectedModelBorder: cadImportInfo.detectedModelBorder,
        totalLayouts: cadImportInfo.sheets.length,
        hasPaperSpaceLayouts: cadImportInfo.hasPaperSpaceLayouts,
      }
    : undefined;

  // CAD-native glazing enrichment: tags extracted straight & curved walls whose geometry lies on
  // an explicit CAD glazing layer (`A-WALL-GLAZ`, `A-GLASS`, `GLAZING`, `3T_GLASS`, etc.) as `glass: true`!
  const applyCadGlazingToStraightWalls = (pureResult: any) => {
    const segs: CadGlazingSegment[] = cadImportInfo?.cadGlazingSegments ?? [];
    if (!segs.length || !Array.isArray(pureResult?.accepted)) return 0;
    const mPerPt = (pureResult.scaleMmPerPt ?? 14) / 1000;
    const tolPt = Math.max(4, 0.28 / Math.max(1e-4, mPerPt));
    const straightSegs = segs.filter((g) => !g.curved && Math.hypot(g.bx - g.ax, g.by - g.ay) >= 2);
    if (!straightSegs.length) return 0;

    const ptSegDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      if (l2 < 1e-6) return Math.hypot(px - ax, py - ay);
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };

    let marked = 0;
    for (const w of pureResult.accepted) {
      if (w.glass || !w.centerline?.a || !w.centerline?.b) continue;
      const wa = w.centerline.a, wb = w.centerline.b;
      const wdx = wb.x - wa.x, wdy = wb.y - wa.y;
      const wLen = Math.hypot(wdx, wdy);
      if (wLen < 2) continue;
      const wux = wdx / wLen, wuy = wdy / wLen;
      const wMidX = (wa.x + wb.x) * 0.5, wMidY = (wa.y + wb.y) * 0.5;
      const hitTol = Math.max(tolPt, (w.thickness ?? 4) * 1.15);

      let coveredLen = 0;
      for (const g of straightSegs) {
        const gdx = g.bx - g.ax, gdy = g.by - g.ay;
        const gLen = Math.hypot(gdx, gdy);
        if (gLen < 2) continue;
        const dot = Math.abs((wux * gdx + wuy * gdy) / gLen);
        if (dot < 0.92) continue;
        const dMid = ptSegDist(g.mx, g.my, wa.x, wa.y, wb.x, wb.y);
        const dA = ptSegDist(g.ax, g.ay, wa.x, wa.y, wb.x, wb.y);
        const dB = ptSegDist(g.bx, g.by, wa.x, wa.y, wb.x, wb.y);
        if (dMid <= hitTol && Math.min(dA, dB) <= hitTol * 1.4) {
          coveredLen += Math.min(gLen, wLen);
        } else if (ptSegDist(wMidX, wMidY, g.ax, g.ay, g.bx, g.by) <= hitTol) {
          coveredLen += wLen;
        }
        if (coveredLen >= wLen * 0.45) break;
      }
      if (coveredLen >= wLen * 0.45) {
        w.glass = true;
        w.glassSource = 'cad-layer';
        marked++;
      }
    }
    if (marked > 0) console.log(`[MuPdfRoute] CAD-native glazing tagged ${marked} straight glass walls from [${cadImportInfo!.glazingLayers.join(',')}].`);
    return marked;
  };

  const applyCadGlazingToCurvedWalls = (
    curved: { walls: any[]; pods: any[]; doorSpecs: any[]; dropWallIds: Set<string>; onCurve: any; facingWalls: any[] },
    pureResult: any,
    createCoordinateFrame: typeof import('design-build-coordinate-frame').createCoordinateFrame,
    documentFrameFromPure: MupdfLib['documentFrameFromPure'],
  ) => {
    const segs: CadGlazingSegment[] = (cadImportInfo?.cadGlazingSegments ?? []).filter((g) => g.curved);
    if (!segs.length || !curved.walls.length) return 0;
    const frameIn = documentFrameFromPure(pureResult);
    const cf = createCoordinateFrame({
      pageBoundsPt: frameIn.pageBoundsPt,
      scaleMmPerPt: frameIn.scaleMmPerPt,
      pageWidthM: frameIn.widthM,
      pageHeightM: frameIn.heightM,
    });
    const curvedGlazPascal = segs.map((g) => {
      const [ax, ay] = cf.toPascal(g.ax, g.ay);
      const [bx, by] = cf.toPascal(g.bx, g.by);
      const [mx, my] = cf.toPascal(g.mx, g.my);
      return { ax, ay, bx, by, mx, my };
    });

    let marked = 0;
    for (const cw of curved.walls) {
      if (cw.kind === 'glass' || !cw.start || !cw.end) continue;
      // Compute curved wall midpoint in Pascal space including curveOffset sagitta
      const dx = cw.end.x - cw.start.x;
      const dy = cw.end.y - cw.start.y;
      const chord = Math.hypot(dx, dy) || 1;
      const sag = Number(cw.curveOffset) || 0;
      const cwMx = (cw.start.x + cw.end.x) * 0.5 + (-dy / chord) * sag;
      const cwMy = (cw.start.y + cw.end.y) * 0.5 + (dx / chord) * sag;
      const cwMxAlt = (cw.start.x + cw.end.x) * 0.5 - (-dy / chord) * sag;
      const cwMyAlt = (cw.start.y + cw.end.y) * 0.5 - (dx / chord) * sag;

      const hit = curvedGlazPascal.some((g) => {
        const dMid = Math.min(Math.hypot(cwMx - g.mx, cwMy - g.my), Math.hypot(cwMxAlt - g.mx, cwMyAlt - g.my));
        const dEnd = Math.min(
          Math.hypot(cw.start.x - g.ax, cw.start.y - g.ay) + Math.hypot(cw.end.x - g.bx, cw.end.y - g.by),
          Math.hypot(cw.start.x - g.bx, cw.start.y - g.by) + Math.hypot(cw.end.x - g.ax, cw.end.y - g.ay),
        );
        return dMid <= 0.45 || dEnd <= 0.7;
      });
      if (hit) {
        cw.kind = 'glass';
        marked++;
      }
    }
    if (marked > 0) console.log(`[MuPdfRoute] CAD-native glazing tagged ${marked} curved glass walls/pods from [${cadImportInfo!.glazingLayers.join(',')}].`);
    return marked;
  };

  const isStream = req.nextUrl.searchParams.get('stream') === 'true' ||
    req.headers.get('accept')?.includes('application/x-ndjson') ||
    req.headers.get('accept')?.includes('text/event-stream');

  let release: (() => void) | null = null;
  try {
    const { extractPureWallResult, toExtractionResult, documentFrameFromPure, runWindowPipeline, runDoorPipeline, collectPageVectors, collectSegments, mupdf, PURE_WINDOW_DEFAULTS, PURE_DOOR_DEFAULTS, acceptedGeometryHash, acceptedEvidenceHash, buildDoorProductionManifest, extractColumnsFromCapturedGeometry, detectCurvedWalls, curvedWallPieces, curvedBandUnder, alongWalls, detectFurniture, furnitureTextsFromStructuredText, arcWalls, wallsNotWalls } = await import('design-build-extraction-mupdf');
    const curvedLib = { detectCurvedWalls, curvedWallPieces, curvedBandUnder, documentFrameFromPure, arcWalls };
    const { pickCheckCandidates, checkCropRect, furnitureCheckPrompt, parseFurnitureCheck, applyFurnitureCheck, combineCheckVerdicts, groupFurnitureTypes, findEmptyInkedSpaces, emptySpaceRecoveryPrompt, parseEmptySpaceRecovery } = await import('design-build-extraction-mupdf');
    const furnitureLib = { detectFurniture, furnitureTextsFromStructuredText, documentFrameFromPure, pickCheckCandidates, checkCropRect, furnitureCheckPrompt, parseFurnitureCheck, applyFurnitureCheck, combineCheckVerdicts, groupFurnitureTypes, findEmptyInkedSpaces, emptySpaceRecoveryPrompt, parseEmptySpaceRecovery };
    // Furniture only when asked for (furnitureWanted); then the user's vision model checks
    // the furniture names when the request asks for that too.
    const readFurniture = furnitureWanted(req);
    const scaleAi = await scaleAiFor(req);
    const furnitureAi = readFurniture ? await furnitureAiFor(req, mupdf) : null;
    // Glass partitions are walls too: wall completion must not lay solid copies over them.
    const offGlass = (pureResult: any, walls: any[]) => {
      const glass = (pureResult.accepted ?? []).filter((w: any) => w.glass)
        .map((w: any) => ({ a: w.centerline.a, b: w.centerline.b, thickness: w.thickness }));
      const metersPerPoint = completionMetersPerPoint(pureResult);
      return glass.length ? walls.filter((c) => !alongWalls(
        glass,
        completionMetersToPoint(c.centrelineStartProjectM, metersPerPoint),
        completionMetersToPoint(c.centrelineEndProjectM, metersPerPoint),
        2,
      )) : walls;
    };
    const { createCoordinateFrame } = await import('design-build-coordinate-frame');
    const { captureDoorAnnotations, DEFAULT_ANNOTATION_OPTIONS } = await import('design-build-extraction-annotations');
    const t0 = Date.now();

    if (isStream) {
      // The read is kept under the file's own hash. The answer starts at once, the read a
      // moment later; a request that comes back with the same file after its connection
      // dropped joins the read, or is sent the finished one.
      // A read with the AI furniture check is a read of its own (another answer for the same file).
      const runKey = extractionKey(originalBytesForHash) + ':specialist-furniture-v2' + (chosenPage !== undefined ? `:p${chosenPage + 1}` : '') + (reqLayout ? `:lay:${reqLayout}` : '') + (readFurniture ? ':furniture' : '') + (furnitureAi ? `:ai${furnitureAi.version}:${furnitureAi.extendedReview ? 'extended' : 'standard'}:${furnitureAi.modelId}` : '') + (scaleAi ? `:scale:${scaleAi.modelId}` : '');
      const { run, state } = extractionRuns().open(runKey, async (sendChunk) => {
        try {
          if (cadImportSummary) {
            await sendChunk({
              type: 'stage-progress',
              message: `CAD ${cadImportSummary.sourceFormat.toUpperCase()} (${cadImportSummary.selectedLayout}, 1:${cadImportSummary.scaleDenominator ?? '?'}) · ${cadImportSummary.hiddenTitleBlockLayers.length} title-block layers filtered`,
            });
          }
          const tPdf0 = Date.now();
          const doc = mupdf.Document.openDocument(bytes as any, 'application/pdf');
          const { pageIndex, page, captured, wallRaw } = await extractMultiPagePlanCandidate(
            doc,
            bytes,
            collectPageVectors,
            extractPureWallResult as any,
            (message) => sendChunk({ type: 'stage-progress', message }),
            effectiveChosenPage,
            scaleAi && !exactCadScaleMmPerPt ? async (scalePage) => {
              await sendChunk({ type: 'stage-progress', message: 'Checking the printed scale' });
              return recognizePrintedScale(mupdf, scalePage, scaleAi);
            } : undefined,
            exactCadScaleMmPerPt,
          );
          const pageBoundsMupdf: [number, number, number, number] = (() => {
            const b = page.getBounds() as unknown as number[];
            return [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0, b[3] ?? 0];
          })();
          const pureResult = wallRaw;

          applyCadGlazingToStraightWalls(pureResult);
          if (pureResult.ocgLayerFilter) {
            console.log(
              `[MuPdfRoute Stream] PDF OCG layers: filtered=${pureResult.ocgLayerFilter.filteredLayers.length} (${pureResult.ocgLayerFilter.filteredVectorCount} vecs), glazingLayers=${pureResult.ocgLayerFilter.glazingLayers.length} (${pureResult.ocgLayerFilter.ocgGlazingMarked} glass walls tagged).`,
            );
          }
          console.log(`[MuPdfRoute Stream] Scale resolved: ${pureResult.scaleSource} (${Number(pureResult.scaleMmPerPt).toFixed(4)} mm/PDF pt) on sheet ${pageIndex + 1}.`);

          // STAGE 1 CHUNK: the plan. The drawing under the model and the slab it stands on are
          // known once the walls are traced: the client shows them while the rest is read.
          if ((pureResult.accepted ?? []).length > 0) {
            await sendChunk({ type: 'stage-progress', message: 'Drawing the plan' });
            const guideDataUrl = await renderGuide(mupdf, page, pureResult, 'MuPdfRoute Stream');
            if (guideDataUrl) {
              await sendChunk({ type: 'stage-guide', guideDataUrl, shell: planShell(toExtractionResult, pureResult, fileName) });
            }
          }

          await sendChunk({ type: 'stage-progress', message: 'Finding the doors' });
          const tAnn0 = Date.now();
          const annCapture = captureDoorAnnotations(page, DEFAULT_ANNOTATION_OPTIONS, undefined, pageIndex);
          const annotationCaptureMs = Date.now() - tAnn0;

          // doors are read first, against every wall: a wall that holds one stays
          let earlyDoorResult: MuPdfPureDoorResult | null = null;
          try {
            earlyDoorResult = runDoorPipeline({
              vectors: captured.vectors,
              wallResult: pureResult,
              pageBoundsMupdf,
              annotations: annCapture.annotations,
              annotationIndex: annCapture.index,
              annotationCaptureMs,
            }, PURE_DOOR_DEFAULTS, false) as MuPdfPureDoorResult;
          } catch (de) {
            console.warn('[MuPdfRoute Stream] door extraction warning:', de);
          }

          const doorHosts = new Set((earlyDoorResult?.accepted ?? []).map((a) => String(a.selectedPhysicalWallId ?? '')));
          const { full: wallsForOpenings, gone: notWalls } = dropWallsNotWalls({ wallsNotWalls, furnitureTextsFromStructuredText }, pureResult, captured.vectors as any[], page, doorHosts);
          if (notWalls.size) console.log(`[MuPdfRoute Stream] dropped ${notWalls.size} walls that are furniture or label boxes`);
          let earlyWindowResult: MuPdfPureWindowResult | null = null;
          try {
            earlyWindowResult = runWindowPipeline({
              vectors: captured.vectors,
              wallResult: wallsForOpenings,
              pageBoundsMupdf,
            }, PURE_WINDOW_DEFAULTS, false) as MuPdfPureWindowResult;
          } catch (we) {
            console.warn('[MuPdfRoute Stream] early window extraction warning:', we);
          }
          const geometryHash = acceptedGeometryHash(pureResult.accepted);
          const evidenceHash = acceptedEvidenceHash(pureResult.accepted);
          const result = toExtractionResult(pureResult, { fileName });

          if (!result.walls || result.walls.length === 0) {
            await sendChunk({ type: 'error', error: 'No building region / walls detected in document.' });
            return false;
          }

          // Wall completion calculation
          await sendChunk({ type: 'stage-progress', message: 'Closing the gaps between walls' });
          let completionWalls: any[] = [];
          let completionReviewCount = 0;
          let finalizedWallCount = pureResult.accepted.length;
          let wallCompletionHash = '';
          let finalizedTopologyHash = '';
          try {
            const metersPerPoint = completionMetersPerPoint(pureResult);
            const acceptedPhysicalWalls = acceptedWallsForCompletion(pureResult);
            const wcLines = completionSegmentsForVectors(
              captured.vectors as any[],
              collectSegments,
              metersPerPoint,
              pureResult.activeBuildingRegionMupdf,
              acceptedPhysicalWalls.length >= 4,
            );
            const protectedOpenings: ProtectedOpening[] = [
              ...((earlyWindowResult?.accepted ?? []).filter((w) => !notWalls.has(String(w.selectedPhysicalWallId ?? ''))).map((w) =>
                protectedOpeningFromInterval(w.openingRegionId, 'WINDOW', w.selectedPhysicalWallId, w.wallLocalInterval, acceptedPhysicalWalls, metersPerPoint),
              )),
              ...((earlyDoorResult?.accepted ?? []).filter((d) => !notWalls.has(String(d.selectedPhysicalWallId ?? ''))).map((d) =>
                protectedOpeningFromInterval(d.doorAssemblyId, 'DOOR', d.selectedPhysicalWallId, d.wallLocalInterval, acceptedPhysicalWalls, metersPerPoint),
              )),
            ].filter((opening): opening is ProtectedOpening => Boolean(opening));
            const wcClaimedIds = [
              ...(earlyWindowResult?.accepted ?? []).flatMap((w) => [...(w.sourceSegmentIds ?? []), ...(w.sourceSubpathIds ?? [])]),
              ...(earlyDoorResult?.accepted ?? []).flatMap((d) => [...(d.leafSegmentIds ?? []), ...(d.swingSegmentIds ?? [])]),
            ];
            const frameIn = documentFrameFromPure(pureResult);
            const cf = createCoordinateFrame({
              pageBoundsPt: frameIn.pageBoundsPt,
              scaleMmPerPt: frameIn.scaleMmPerPt,
              pageWidthM: frameIn.widthM,
              pageHeightM: frameIn.heightM,
            });
            const wc = completeWalls({
              acceptedPhysicalWalls,
              capturedLines: wcLines,
              claimedSourceIds: wcClaimedIds,
              acceptedWindows: protectedOpenings.filter((o) => o.openingType === 'WINDOW'),
              acceptedDoors: protectedOpenings.filter((o) => o.openingType === 'DOOR'),
              scaleMmPerPt: pureResult.scaleMmPerPt,
              sourceHash: geometryHash,
              config: { joinTolM: 0.35, maxAutoExtensionM: 2, scaleMmPerPt: pureResult.scaleMmPerPt },
            });
            completionWalls = wc.completionWalls.map((c) => {
              const startPt = completionMetersToPoint(c.centrelineStartProjectM, metersPerPoint);
              const endPt = completionMetersToPoint(c.centrelineEndProjectM, metersPerPoint);
              const [ax, az] = cf.toPascal(startPt.x, startPt.y);
              const [bx, bz] = cf.toPascal(endPt.x, endPt.y);
              return {
                ...c,
                sourceHash: geometryHash,
                centrelineStartPascal: { x: ax, y: az },
                centrelineEndPascal: { x: bx, y: bz },
              };
            });
            completionReviewCount = completionWalls.filter((c) => c.verdict === 'REVIEW').length;
            completionWalls = completionWalls.filter((c) => c.verdict === 'ACCEPT');
            finalizedWallCount = pureResult.accepted.length + completionWalls.length;
            wallCompletionHash = wc.finalized.wallCompletionHash;
            finalizedTopologyHash = wc.finalized.finalizedTopologyHash;
            logFacePairing('MuPdfRoute Stream', wc.facePairing);
          } catch (wce) {
            console.warn('[MuPdfRoute Stream] wall completion warning:', wce);
          }

          // Curved walls, glass partitions and pods; straight copies of them are dropped.
          const curved = curvedWallsFor(curvedLib, createCoordinateFrame, captured.vectors as any[], pureResult, geometryHash);
          applyCadGlazingToCurvedWalls(curved, pureResult, createCoordinateFrame, documentFrameFromPure);
          const wallsResult = curved.dropWallIds.size
            ? { ...result, walls: result.walls.filter((w) => !curved.dropWallIds.has(w.id)) }
            : result;
          const metersPerPoint = completionMetersPerPoint(pureResult);
          completionWalls = offGlass(pureResult, completionWalls.filter((c) => !curved.onCurve(
            completionMetersToPoint(c.centrelineStartProjectM, metersPerPoint),
            completionMetersToPoint(c.centrelineEndProjectM, metersPerPoint),
          )));

          // STAGE 2 CHUNK: the walls (the plan went first)
          await sendChunk({
            type: 'stage-walls',
            scaleSource: pureResult.scaleSource,
            result: wallsResult,
            completionWalls,
            curvedWalls: curved.walls,
            curvedPods: curved.pods,
            coordinateFrame: {
              scaleMmPerPt: pureResult.scaleMmPerPt,
              pageBoundsMupdf: pureResult.pageBoundsMupdf,
            },
            sourceHash: geometryHash,
            originalWallCount: pureResult.accepted.length,
            completionWallCount: completionWalls.length,
            completionReviewCount,
            finalizedWallCount,
          });

          // STAGE 3: Window extraction
          let windowSpecs: import('@/features/window-pilot/install-pilot-windows').LiveWindowContract[] = [];
          let windowLines: { provenance: { sourcePrimitiveIds: string[] } }[] = [];
          let windowAudit: any = null;
          try {
            const winResult = earlyWindowResult;
            if (!winResult) throw new Error('window extraction failed');
            const mPerPt = (pureResult.scaleMmPerPt ?? 13.12766664766308) / 1000;
            windowLines = (winResult.accepted ?? []).map((r) => ({ provenance: { sourcePrimitiveIds: [...(r.sourceSegmentIds ?? []), ...(r.sourceSubpathIds ?? [])] } }));
            const accepted = (winResult.accepted ?? []).filter((r) => !notWalls.has(String(r.selectedPhysicalWallId ?? '')));
            windowSpecs = accepted.map((r) => {
              const from = r.wallLocalInterval?.from ?? 0;
              const to = r.wallLocalInterval?.to ?? 0;
              return {
                id: r.openingRegionId,
                wallId: r.selectedPhysicalWallId ?? '',
                intervalStartM: from * mPerPt,
                intervalEndM: to * mPerPt,
                widthM: (to - from) * mPerPt,
                sillM: 0.9,
                headM: 2.1,
                provenance: {
                  sourcePrimitiveIds: r.sourceSegmentIds,
                  confidence: r.score,
                  extractionType: 'pure-mupdf-window',
                  note: (r.positiveEvidence ?? []).join('|'),
                },
              };
            });
            windowAudit = {
              candidates: winResult.rawCandidateCount,
              accepted: accepted.length,
              review: (winResult.review ?? []).length,
              rejected: (winResult.rejected ?? []).length,
              hostSummary: winResult.hostSummary,
              candidateHash: winResult.candidateHash,
              timings: winResult.timings,
            };
          } catch (we) {
            console.warn('[MuPdfRoute Stream] window extraction warning:', we);
          }

          // STAGE 3 CHUNK: Stream Windows
          await sendChunk({
            type: 'stage-windows',
            windowSpecs,
            windowAudit,
          });

          // STAGE 4: Door extraction
          let doorSpecs: Array<{
            id: string;
            wallId: string;
            doorType: string;
            intervalStartM: number;
            intervalEndM: number;
            widthM: number;
            hingeSide: string;
            swingDirection: string;
            sourceSegmentIds: string[];
            sourceOperationIds: string[];
            provenance: { sourcePrimitiveIds: string[]; confidence: number; extractionType: string; note: string };
          }> = [];
          let doorAudit: any = null;
          let doorManifest: any = undefined;
          try {
            const doorResult = earlyDoorResult;
            if (!doorResult) throw new Error('door extraction failed');
            const mPerPt = (pureResult.scaleMmPerPt ?? 13.12766664766308) / 1000;
            const glassWallIds = new Set<string>(
              (pureResult.accepted ?? [])
                .filter((w: any) => Boolean(w?.glass || w?.metadata?.glass || w?.wallClassification === 'GLASS_PARTITION'))
                .map((w: any) => String(w.physicalWallId ?? w.id ?? '')),
            );
            const acceptedDoors = (doorResult.accepted ?? []).filter((a) => !notWalls.has(String(a.selectedPhysicalWallId ?? '')));
            doorSpecs = acceptedDoors.map((a) => {
              const from = a.wallLocalInterval?.from ?? 0;
              const to = a.wallLocalInterval?.to ?? 0;
              const hostWallId = a.selectedPhysicalWallId ?? '';
              const hostIsGlass = glassWallIds.has(hostWallId);
              return {
                id: a.doorAssemblyId,
                doorAssemblyId: a.doorAssemblyId,
                wallId: hostWallId,
                doorType: a.doorType,
                intervalStartM: from * mPerPt,
                intervalEndM: to * mPerPt,
                widthM: (to - from) * mPerPt,
                hingeSide: (a.hingeSide ?? 'left') as 'left' | 'right',
                swingDirection: (a.swingDirection ?? 'inward') as 'inward' | 'outward',
                ...(hostIsGlass ? { glazed: true } : {}),
                evidenceMode: (a.evidenceMode ?? 'GEOMETRY_ONLY') as 'GEOMETRY_ONLY' | 'ANNOTATION_ASSISTED_GEOMETRY_VERIFIED',
                annotationIds: a.assistedByAnnotationId ? [a.assistedByAnnotationId] : [],
                sourceSegmentIds: [...(a.leafSegmentIds || []), ...(a.swingSegmentIds || [])],
                sourceOperationIds: a.sourceOperationIds || [],
                provenance: {
                  sourcePrimitiveIds: [...(a.leafSegmentIds || []), ...(a.swingSegmentIds || [])],
                  confidence: 1,
                  extractionType: 'pure-mupdf-door',
                  note: (a.positiveEvidence ?? []).join('|'),
                },
              };
            });
            doorAudit = {
              candidates: doorResult.rawCandidateCount,
              accepted: acceptedDoors.length,
              review: (doorResult.review ?? []).length,
              rejected: (doorResult.rejected ?? []).length,
              annotationAssisted: (doorResult.annotationAssisted ?? []).length,
              evidenceModeSummary: doorResult.evidenceModeSummary,
              candidateHash: doorResult.candidateHash,
              assemblyHash: doorResult.assemblyHash,
              annotationHash: doorResult.annotationHash,
              timings: doorResult.timings,
            };
            doorManifest = buildDoorProductionManifest(doorResult, pureResult.scaleMmPerPt, geometryHash);
          } catch (de) {
            console.warn('[MuPdfRoute Stream] door extraction warning:', de);
          }

          // STAGE 4 CHUNK: Stream Doors
          await sendChunk({
            type: 'stage-doors',
            acceptedDoors: [...doorSpecs, ...curved.doorSpecs],
            reviewDoors: doorAudit?.review ?? 0,
            doorAudit,
            doorManifest,
          });

          // Start furniture after the windows and doors have been sent. The browser
          // has already started the staged 3D build, so furniture and its optional AI
          // name check run while the model continues to install and validate.
          let furniturePromise: Promise<Awaited<ReturnType<typeof furnitureFor>>> | null = null;
          let initialFurnitureSent = false;
          if (readFurniture) {
            const claimedForFurniture = buildClaimedVectorIds(wallsForOpenings, curved.walls, windowLines, doorSpecs);
            if (furnitureAi) await sendChunk({ type: 'stage-progress', stage: 'furniture', message: 'Reading rooms and matching visible furniture to drawing symbols' });
            furniturePromise = furnitureFor(
              furnitureLib,
              createCoordinateFrame,
              captured.vectors as any[],
              page,
              wallsForOpenings,
              curved.facingWalls,
              claimedForFurniture,
              furnitureAi,
              async (detected) => {
                const hasFurniture = detected.pieces.length || (detected.zones?.length ?? 0) > 0;
                if (hasFurniture) {
                  await sendChunk({ type: 'stage-furniture', furniture: detected });
                  initialFurnitureSent = true;
                }
              },
              cadImportInfo?.cadBlocks, captured.benchVectors,
            );
          }

          // STAGE 5 CHUNK: furniture, fittings and fixtures from the drawing's furniture layers
          // (or unclaimed interior blocks on layerless drawings; runs after walls, windows and doors),
          // only when asked for (furnitureWanted).
          // furniture reads against every wall the wall reader found (its own readers set aside
          // what is furniture), so a dropped tag or bar never comes back as a piece
          let furniture: Awaited<ReturnType<typeof furnitureFor>> = NO_FURNITURE;
          if (furniturePromise) {
            furniture = await furniturePromise;
            // With AI enabled this is the first and only placement payload.
            const furnitureCheck = (furniture as { check?: FurnitureCheckReport }).check;
            if (furnitureCheck || (!initialFurnitureSent && (furniture.pieces.length || ((furniture as any).zones?.length ?? 0) > 0))) {
              await sendChunk({ type: 'stage-furniture', furniture });
            }
          }

          // FINAL CHUNK: Stream complete
          await sendChunk({
            type: 'stage-complete',
            ok: true,
            ...(cadImportSummary ? { cadImport: cadImportSummary } : {}),
            ...(pureResult.ocgLayerFilter ? { ocgLayerFilter: pureResult.ocgLayerFilter } : {}),
            timings: { totalMs: Date.now() - t0 },
          });
          // A read whose AI furniture check went unanswered, in whole or in part, is not kept:
          // the same drawing sent again (once the user has fixed the key, say) is asked again.
          const check = (furniture as { check?: FurnitureCheckReport }).check;
          return check && (check.skipped === 'failed' || check.skipped === 'timed out' || check.partial) ? 'unkept' : true;
        } catch (streamErr) {
          console.error('[MuPdfRoute Stream] internal error:', streamErr);
          await sendChunk({ type: 'error', error: streamErr instanceof Error ? streamErr.message : String(streamErr) });
          return false;
        }
      });
      // The read goes on to its end when the client has gone, so that it is there when the client comes back.
      try {
        after(run.finished);
      } catch {
        /* no request scope to extend: the read still runs while this instance does */
      }
      if (state !== 'new') {
        console.log(`[MuPdfRoute] ${state === 'replay' ? 'Sent the finished read again' : 'Joined the read in progress'}, ${Math.round((Date.now() - run.startedAt) / 1000)} s after it started.`);
      }

      return new Response(streamRun(run, { type: 'stage-open', run: state, elapsedMs: Date.now() - run.startedAt }), {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
        },
      });
    }

    // One read at a time in this process (extraction-runs.ts), as streamed reads are.
    release = await extractionRuns().acquire();
    console.log('[MuPdfRoute] Opening PDF once + selecting best floor-plan page...');
    const tPdf0 = Date.now();
    const doc = mupdf.Document.openDocument(bytes as any, 'application/pdf');
    const { pageIndex, page, captured, wallRaw } = await extractMultiPagePlanCandidate(
      doc,
      bytes,
      collectPageVectors,
      extractPureWallResult as any,
      undefined,
      effectiveChosenPage,
      scaleAi && !exactCadScaleMmPerPt ? async (scalePage) => recognizePrintedScale(mupdf, scalePage, scaleAi) : undefined,
      exactCadScaleMmPerPt,
    );
    const pageBoundsMupdf: [number, number, number, number] = (() => {
      const b = page.getBounds() as unknown as number[];
      return [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0, b[3] ?? 0];
    })();
    // Annotation capture in the SAME single PDF pass (no reopen). PDF open count = 1.
    const tAnn0 = Date.now();
    const annCapture = captureDoorAnnotations(page, DEFAULT_ANNOTATION_OPTIONS, undefined, pageIndex);
    const annotationCaptureMs = Date.now() - tAnn0;
    const tCaptureMs = Date.now() - tPdf0;

    // The pure wall extractor reads this selected sheet into the neutral result.
    // Windows below REUSE the captured vectors above so
    // the geometric window pipeline never re-opens or re-parses the PDF.
    const pureResult = wallRaw;

    applyCadGlazingToStraightWalls(pureResult);
    console.log(`[MuPdfRoute] Scale resolved: ${pureResult.scaleSource} (${Number(pureResult.scaleMmPerPt).toFixed(4)} mm/PDF pt) on sheet ${pageIndex + 1}.`);
    // doors are read first, against every wall: a wall that holds one stays
    let earlyDoorResult: MuPdfPureDoorResult | null = null;
    try {
      earlyDoorResult = runDoorPipeline({
        vectors: captured.vectors,
        wallResult: pureResult,
        pageBoundsMupdf,
        annotations: annCapture.annotations,
        annotationIndex: annCapture.index,
        annotationCaptureMs,
      }, PURE_DOOR_DEFAULTS, false) as MuPdfPureDoorResult;
    } catch (de) {
      console.warn('[MuPdfRoute] door extraction failed:', de);
    }
    const doorHosts = new Set((earlyDoorResult?.accepted ?? []).map((a) => String(a.selectedPhysicalWallId ?? '')));
    const { full: wallsForOpenings, gone: notWalls } = dropWallsNotWalls({ wallsNotWalls, furnitureTextsFromStructuredText }, pureResult, captured.vectors as any[], page, doorHosts);
    if (notWalls.size) console.log(`[MuPdfRoute] dropped ${notWalls.size} walls that are furniture or label boxes`);

    const tWallMs = Date.now() - tPdf0;

    const geometryHash = acceptedGeometryHash(pureResult.accepted);
    const evidenceHash = acceptedEvidenceHash(pureResult.accepted);
    console.log(`[MuPdfRoute] Wall extraction done: ${pureResult.accepted.length} accepted; geometryHash=${geometryHash} evidenceHash=${evidenceHash}`);

    console.log('[MuPdfRoute] Adapting to neutral ExtractionResult...');
    const result = toExtractionResult(pureResult, { fileName });
    console.log(`[MuPdfRoute] Wall adaptation completed: ${result.walls?.length ?? 0} walls found.`);

    if (!result.walls || result.walls.length === 0) {
      return fail('no-building-region', 'No building region / walls detected in the document.', 422);
    }

    // --- Single-pass window extraction (reuses captured vectors) -------------
    let windowSpecs: import('@/features/window-pilot/install-pilot-windows').LiveWindowContract[] = [];
    // every window read, in kept walls or not: what furniture may not take
    let windowLines: { provenance: { sourcePrimitiveIds: string[] } }[] = [];
    let windowAudit: any = null;
    let winResult: MuPdfPureWindowResult | null = null;
    const tWin0 = Date.now();
    try {
      console.log('[MuPdfRoute] Running companion window extractor from captured vectors (single-pass)...');
      winResult = runWindowPipeline({
        vectors: captured.vectors,
        wallResult: wallsForOpenings,
        pageBoundsMupdf,
      }, PURE_WINDOW_DEFAULTS, false) as MuPdfPureWindowResult;
      const mPerPt = (pureResult.scaleMmPerPt ?? 13.12766664766308) / 1000;
      windowLines = (winResult.accepted ?? []).map((r) => ({ provenance: { sourcePrimitiveIds: r.sourceSegmentIds ?? [] } }));
      const accepted = (winResult.accepted ?? []).filter((r) => !notWalls.has(String(r.selectedPhysicalWallId ?? '')));
      windowSpecs = accepted.map((r) => {
        const from = r.wallLocalInterval?.from ?? 0;
        const to = r.wallLocalInterval?.to ?? 0;
        return {
          id: r.openingRegionId,
          wallId: r.selectedPhysicalWallId ?? '',
          intervalStartM: from * mPerPt,
          intervalEndM: to * mPerPt,
          widthM: (to - from) * mPerPt,
          sillM: 0.9,
          headM: 2.1,
          provenance: {
            sourcePrimitiveIds: r.sourceSegmentIds,
            confidence: r.score,
            extractionType: 'pure-mupdf-window',
            note: (r.positiveEvidence ?? []).join('|'),
          },
        };
      });
      windowAudit = {
        candidates: winResult.rawCandidateCount,
        accepted: accepted.length,
        review: (winResult.review ?? []).length,
        rejected: (winResult.rejected ?? []).length,
        hostSummary: winResult.hostSummary,
        candidateHash: winResult.candidateHash,
        timings: winResult.timings,
      };
      console.log(`[MuPdfRoute] Window extraction completed: ${windowSpecs.length} windows accepted (candidates=${winResult.rawCandidateCount}).`);
    } catch (we) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[MuPdfRoute] window extraction failed:', we);
      }
    }
    const tWinMs = Date.now() - tWin0;

    // --- Single-pass door extraction (reuses the SAME captured vectors) --------
    let doorSpecs: Array<{
      id: string;
      wallId: string;
      doorType: string;
      intervalStartM: number;
      intervalEndM: number;
      widthM: number;
      hingeSide: string;
      swingDirection: string;
      sourceSegmentIds: string[];
      sourceOperationIds: string[];
      provenance: { sourcePrimitiveIds: string[]; confidence: number; extractionType: string; note: string };
    }> = [];
    let doorAudit: any = null;
    let doorManifest: any = undefined;
    let doorResult: MuPdfPureDoorResult | null = null;
    const tDoor0 = Date.now();
    try {
      console.log('[MuPdfRoute] Running companion door extractor from captured vectors (single-pass)...');
      doorResult = earlyDoorResult;
      if (!doorResult) throw new Error('door extraction failed');
      const mPerPt = (pureResult.scaleMmPerPt ?? 13.12766664766308) / 1000;
      const glassWallIds = new Set<string>(
        (pureResult.accepted ?? [])
          .filter((w: any) => Boolean(w?.glass || w?.metadata?.glass || w?.wallClassification === 'GLASS_PARTITION'))
          .map((w: any) => String(w.physicalWallId ?? w.id ?? '')),
      );
      const acceptedDoors = (doorResult.accepted ?? []).filter((a) => !notWalls.has(String(a.selectedPhysicalWallId ?? '')));
      doorSpecs = acceptedDoors.map((a) => {
        const from = a.wallLocalInterval?.from ?? 0;
        const to = a.wallLocalInterval?.to ?? 0;
        const hostWallId = a.selectedPhysicalWallId ?? '';
        const hostIsGlass = glassWallIds.has(hostWallId);
        return {
          id: a.doorAssemblyId,
          wallId: hostWallId,
          doorType: a.doorType,
          intervalStartM: from * mPerPt,
          intervalEndM: to * mPerPt,
          widthM: (to - from) * mPerPt,
          hingeSide: a.hingeSide ?? 'left',
          swingDirection: a.swingDirection ?? 'inward',
          ...(hostIsGlass ? { glazed: true } : {}),
          sourceSegmentIds: [...a.leafSegmentIds, ...a.swingSegmentIds],
          sourceOperationIds: a.sourceOperationIds,
          provenance: {
            sourcePrimitiveIds: [...a.leafSegmentIds, ...a.swingSegmentIds],
            confidence: 1,
            extractionType: 'pure-mupdf-door',
            note: (a.positiveEvidence ?? []).join('|'),
          },
        };
      });
      doorAudit = {
        candidates: doorResult.rawCandidateCount,
        accepted: acceptedDoors.length,
        review: (doorResult.review ?? []).length,
        rejected: (doorResult.rejected ?? []).length,
        annotationAssisted: (doorResult.annotationAssisted ?? []).length,
        evidenceModeSummary: doorResult.evidenceModeSummary,
        candidateHash: doorResult.candidateHash,
        assemblyHash: doorResult.assemblyHash,
        annotationHash: doorResult.annotationHash,
        timings: doorResult.timings,
      };
      // Deterministic production manifest: only the verified ACCEPT set (excludes
      // REVIEW/REJECT and ANNOTATION_ONLY / ANNOTATION_ASSISTED_REVIEW_REQUIRED).
      // DR-16 and other review records are surfaced separately (never installed).
      doorManifest = buildDoorProductionManifest(doorResult, pureResult.scaleMmPerPt, geometryHash);
      console.log(`[MuPdfRoute] Door manifest: ${doorManifest.acceptedCount} accepted / ${doorManifest.reviewCount} review (manifestHash=${doorManifest.manifestHash}).`);
      console.log(`[MuPdfRoute] Door extraction completed: ${doorSpecs.length} doors accepted (candidates=${doorResult.rawCandidateCount}, review=${(doorResult.review ?? []).length}).`);
    } catch (de) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[MuPdfRoute] door extraction failed:', de);
      }
    }
    const tDoorMs = Date.now() - tDoor0;

    // --- Single-pass column extraction (reuses the SAME captured vectors) -----
    // Columns are structural: they consume the already-captured vectors and the
    // claimed-source registry (wall/window/door/annotation ids). They NEVER open
    // or recapture the PDF. This honors Item 4: the route calls ONLY
    // extractColumnsFromCapturedGeometry (never extractColumnsFromPdf).
    let columnContracts: ReturnType<typeof extractColumnsFromCapturedGeometry> = [];
    let columnAudit: any = null;
    const tCol0 = Date.now();
    try {
      console.log('[MuPdfRoute] Running companion column extractor from captured vectors (single-pass)...');
      // Flatten captured vectors into the column contract's line/cubic shape.
      const lines: Array<{ id: string; a: { x: number; y: number }; b: { x: number; y: number }; sourceOperationId?: string }> = [];
      const cubics: Array<{ id: string; p0: { x: number; y: number }; p1: { x: number; y: number }; p2: { x: number; y: number }; p3: { x: number; y: number }; sourceOperationId?: string }> = [];
      for (const v of captured.vectors as any[]) {
        const op = (v as any).id;
        const subpaths = (v as any).subpaths as Array<Array<{ x: number; y: number }>>;
        for (let si = 0; si < (subpaths?.length ?? 0); si++) {
          const sp = subpaths[si];
          if (sp.length >= 2) lines.push({ id: `${op}:s${si}`, a: sp[0], b: sp[sp.length - 1], sourceOperationId: op });
        }
        let cur: { x: number; y: number } | undefined;
        let cidx = 0;
        for (const c of ((v as any).commands ?? []) as Array<any>) {
          if (c.op === 'M') cur = c.p0 ?? c.p1;
          else if (c.op === 'L') cur = c.p1;
          else if (c.op === 'C') {
            cubics.push({ id: `${op}:c${cidx}`, p0: cur ?? c.p0 ?? c.p1, p1: c.p1, p2: c.p2, p3: c.p3, sourceOperationId: op });
            cur = c.p3;
            cidx++;
          }
        }
        const pts = (v as any).points as Array<{ x: number; y: number }>;
        for (let i = 0; i + 1 < (pts?.length ?? 0); i++) {
          lines.push({ id: `${op}:L${i}`, a: pts[i], b: pts[i + 1], sourceOperationId: op });
          lines.push({ id: `${op}:seg:${i}`, a: pts[i], b: pts[i + 1], sourceOperationId: op });
        }
      }
      // Claimed-source registry: exclude every id already owned by walls/windows/doors.
      const claimedIds: string[] = [
        ...(pureResult.accepted ?? []).flatMap((w: any) => w.sourceSubpathIds ?? []),
        ...(winResult?.accepted ?? []).flatMap((w: any) => w.sourceSegmentIds ?? []),
        ...(doorResult?.accepted ?? []).flatMap((d: any) => [...(d.leafSegmentIds ?? []), ...(d.swingSegmentIds ?? [])]),
      ];
      columnContracts = extractColumnsFromCapturedGeometry({
        lines: lines as any,
        cubics: cubics as any,
        claimedSourceIds: claimedIds,
        scaleMmPerPt: pureResult.scaleMmPerPt,
        sourceHash: geometryHash,
        // solid-filled rectangles in the wall network are the primary column evidence
        vectors: captured.vectors as any,
        walls: (pureResult.accepted ?? []) as any,
      });
      if (cadImportInfo?.cadBlocks?.length) {
        const frameInCol = documentFrameFromPure(pureResult);
        const cfCol = createCoordinateFrame({
          pageBoundsPt: frameInCol.pageBoundsPt,
          scaleMmPerPt: frameInCol.scaleMmPerPt,
          pageWidthM: frameInCol.widthM,
          pageHeightM: frameInCol.heightM,
        });
        const colBounds = buildingBoundsFromPureWalls(pureResult.accepted ?? [], (x, y) => cfCol.toPascal(x, y));
        const colFused = fuseCadBlocksIntoColumns({
          columns: columnContracts,
          cadBlocks: cadImportInfo.cadBlocks,
          toPascal: (x, y) => cfCol.toPascal(x, y),
          buildingBounds: colBounds,
          scaleMmPerPt: pureResult.scaleMmPerPt,
          sourceHash: geometryHash,
        });
        columnContracts = colFused.columns;
        if (colFused.recoveredColumns > 0) {
          console.log(`[MuPdfRoute] CAD-native column blocks recovered ${colFused.recoveredColumns} columns.`);
        }
      }
      columnAudit = {
        accepted: columnContracts.length,
        allRectangularAccept: columnContracts.every((c) => c.footprintType === 'RECTANGULAR' && c.verdict === 'ACCEPT'),
        passage: { columnPdfOpenCount: 0, columnVectorCaptureCount: 0 },
      };
      console.log(`[MuPdfRoute] Column extraction completed: ${columnContracts.length} proven rectangular columns (columnPdfOpenCount=0).`);
    } catch (ce) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[MuPdfRoute] column extraction failed:', ce);
      }
    }
    const tColMs = Date.now() - tCol0;

    // --- Wall-completion stage (MASTER CHECKPOINT §3-§14): recover missing wall
    // and partition boundaries from paired parallel source faces. Runs AFTER the
    // primary wall extraction, consumes the SAME captured vectors, never reopens
    // the PDF. Produces a finalized wall-topology result; completion walls become
    // Pascal WallNodes downstream (§16). Columns are NOT used to close rooms.
    let completionWalls: any[] = [];
    let completionReviewCount = 0;
    let finalizedWallCount = pureResult.accepted.length;
    let wallCompletionHash = '';
    let finalizedTopologyHash = '';
    const tWc0 = Date.now();
    try {
      const metersPerPoint = completionMetersPerPoint(pureResult);
      const acceptedPhysicalWalls = acceptedWallsForCompletion(pureResult);
      const wcLines = completionSegmentsForVectors(
        captured.vectors as any[],
        collectSegments,
        metersPerPoint,
        pureResult.activeBuildingRegionMupdf,
        acceptedPhysicalWalls.length >= 4,
      );
      const protectedOpenings: ProtectedOpening[] = [
        ...(winResult?.accepted ?? []).map((w: any) => protectedOpeningFromInterval(
          w.openingRegionId,
          'WINDOW',
          w.selectedPhysicalWallId,
          w.wallLocalInterval,
          acceptedPhysicalWalls,
          metersPerPoint,
        )),
        ...(doorResult?.accepted ?? []).map((d: any) => protectedOpeningFromInterval(
          d.doorAssemblyId,
          'DOOR',
          d.selectedPhysicalWallId,
          d.wallLocalInterval,
          acceptedPhysicalWalls,
          metersPerPoint,
        )),
      ].filter((opening): opening is ProtectedOpening => Boolean(opening));
      const wcClaimedIds: string[] = [
        ...(winResult?.accepted ?? []).flatMap((w: any) => [...(w.sourceSegmentIds ?? []), ...(w.sourceSubpathIds ?? [])]),
        ...(doorResult?.accepted ?? []).flatMap((d: any) => [...(d.leafSegmentIds ?? []), ...(d.swingSegmentIds ?? [])]),
      ];
      const frameIn = documentFrameFromPure(pureResult);
      const cf = createCoordinateFrame({
        pageBoundsPt: frameIn.pageBoundsPt,
        scaleMmPerPt: frameIn.scaleMmPerPt,
        pageWidthM: frameIn.widthM,
        pageHeightM: frameIn.heightM,
      });
      const wc = completeWalls({
        acceptedPhysicalWalls,
        capturedLines: wcLines,
        claimedSourceIds: wcClaimedIds,
        acceptedWindows: protectedOpenings.filter((o) => o.openingType === 'WINDOW'),
        acceptedDoors: protectedOpenings.filter((o) => o.openingType === 'DOOR'),
        scaleMmPerPt: pureResult.scaleMmPerPt,
        sourceHash: geometryHash,
        config: { joinTolM: 0.35, maxAutoExtensionM: 2, scaleMmPerPt: pureResult.scaleMmPerPt },
      });
      // Transform completion-wall centreline into the Pascal world frame so the
      // staged build installs them in the SAME coordinate space as the primary
      // walls (cf.toPascal); otherwise they land in raw PDF-point space.
      completionWalls = wc.completionWalls.map((c) => {
        const startPt = completionMetersToPoint(c.centrelineStartProjectM, metersPerPoint);
        const endPt = completionMetersToPoint(c.centrelineEndProjectM, metersPerPoint);
        const [ax, az] = cf.toPascal(startPt.x, startPt.y);
        const [bx, bz] = cf.toPascal(endPt.x, endPt.y);
        return {
          ...c,
          sourceHash: geometryHash,
          centrelineStartPascal: { x: ax, y: az },
          centrelineEndPascal: { x: bx, y: bz },
        };
      });
      completionReviewCount = completionWalls.filter((c) => c.verdict === 'REVIEW').length;
      completionWalls = completionWalls.filter((c) => c.verdict === 'ACCEPT');
      finalizedWallCount = pureResult.accepted.length + completionWalls.length;
      wallCompletionHash = wc.finalized.wallCompletionHash;
      finalizedTopologyHash = wc.finalized.finalizedTopologyHash;
      logFacePairing('MuPdfRoute', wc.facePairing);
      console.log(`[MuPdfRoute] Wall completion: ${completionWalls.length} completion walls (finalized=${finalizedWallCount}).`);
    } catch (wce) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[MuPdfRoute] wall completion failed:', wce);
      }
    }
    const tWcMs = Date.now() - tWc0;

    // Curved walls, glass partitions and pods; straight copies of them are dropped.
    const curved = curvedWallsFor(curvedLib, createCoordinateFrame, captured.vectors as any[], pureResult, geometryHash);
    applyCadGlazingToCurvedWalls(curved, pureResult, createCoordinateFrame, documentFrameFromPure);
    // furniture (only when asked for: furnitureWanted) reads against every wall the wall reader
    // found (its own readers set aside what is furniture), so a dropped tag or bar never comes
    // back as a piece
    const furniture = readFurniture
      ? await furnitureFor(furnitureLib, createCoordinateFrame, captured.vectors as any[], page, wallsForOpenings, curved.facingWalls, buildClaimedVectorIds(wallsForOpenings, curved.walls, windowLines, doorSpecs, columnContracts), furnitureAi, undefined, cadImportInfo?.cadBlocks, captured.benchVectors)
      : NO_FURNITURE;
    const wallsResult = curved.dropWallIds.size
      ? { ...result, walls: result.walls.filter((w) => !curved.dropWallIds.has(w.id)) }
      : result;
    const metersPerPoint = completionMetersPerPoint(pureResult);
    completionWalls = offGlass(pureResult, completionWalls.filter((c) => !curved.onCurve(
      completionMetersToPoint(c.centrelineStartProjectM, metersPerPoint),
      completionMetersToPoint(c.centrelineEndProjectM, metersPerPoint),
    )));

    const guideDataUrl = await renderGuide(mupdf, page, pureResult, 'MuPdfRoute');

    console.log('[MuPdfRoute] Returning compact production response.');
    const payload = {
      ok: true,
      fileName,
      ...(cadImportSummary ? { cadImport: cadImportSummary } : {}),
      result: wallsResult,
      curvedWalls: curved.walls,
      curvedPods: curved.pods,
      furniture,
      guideDataUrl,
      windowSpecs,
      windowAudit,
      acceptedDoors: [...doorSpecs, ...curved.doorSpecs],
      reviewDoors: doorAudit?.review ?? 0,
      doorAudit,
      doorManifest: (typeof doorManifest !== 'undefined') ? doorManifest : undefined,
      columnContracts,
      columnAudit,
      completionWalls,
      completionReviewCount,
      finalizedWallCount,
      wallCompletionHash,
      finalizedTopologyHash,
      extractionMetrics: {
        acceptedWalls: pureResult.accepted.length,
        acceptedWindows: windowSpecs.length,
        acceptedDoors: doorSpecs.length,
        ...(pureResult.ocgLayerFilter ? { ocgLayerFilter: pureResult.ocgLayerFilter } : {}),
        geometryHash,
        evidenceHash,
        passage: {
          pdfOpenCount: 1,
          vectorCaptureCount: 1,
          textSearchCount: 1,
          annotationIndexBuildCount: 1,
          fullPageOcrCount: 0,
          columnPdfOpenCount: 0,
          columnVectorCaptureCount: 0,
        },
        annotation: {
          storageMode: annCapture.storageClassified,
          recoveredDtAnchors: annCapture.annotations.length,
          byKind: annCapture.byKind,
          annotationCaptureMs,
        },
      },
      coordinateFrame: {
        scaleMmPerPt: pureResult.scaleMmPerPt,
        pageBoundsMupdf: pureResult.pageBoundsMupdf,
      },
      sourceHash: geometryHash,
      timings: {
        pdfOpenMs: tWallMs,
        wallExtractionMs: tWallMs,
        windowExtractionMs: tWinMs,
        doorExtractionMs: tDoorMs,
        annotationCaptureMs,
        totalPipelineMs: Date.now() - t0,
      },
    };
    return NextResponse.json(payload, { status: 200 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // MuPDF throws on encrypted / corrupt PDFs.
    if (/encrypt|password|decrypt/i.test(msg)) {
      return fail('encrypted-pdf', 'PDF is encrypted and cannot be read.', 422, msg);
    }
    if (/page|out of range|index/i.test(msg)) {
      return fail('page-out-of-range', 'Requested page is out of range.', 422, msg);
    }
    return fail('extraction-failure', 'Pure MuPDF extraction failed.', 500, msg);
  } finally {
    release?.();
  }
}

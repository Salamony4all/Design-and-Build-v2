// app/api/render/route.ts
// Edit the exact captured 3D view using an image model listed by the active
// render provider. The browser compares the generated view with its capture.

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadRegistry, getProvider, getApiKey } from 'design-build-provider-registry';
import { readRequestProvider, type RequestProvider } from '@/features/providers/request-provider';
import { discoverImageModels, modelProfile, outputSizeFor, OUTPUT_SIZES, qualityLabel } from '@/features/render/image-models';
import {
  MAX_LOOK_REFERENCES,
  RENDER_PROMPT_VERSION,
  RENDER_TIERS,
  buildGeometryLockPrompt,
  getRenderStyle,
  isSupportedAspect,
  modelSupportsImageSize,
  referencePlan,
  type PromptArchitecturalContext,
  type PromptFurniture,
  type RenderTierId,
} from '@/features/render/render-presets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const SERVER_SENTINEL = '__SERVER_RESOLVED_FROM_ENV__';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';
const DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;
const MAX_IMAGE_CHARS = 6_000_000; // ~4.4 MB of image bytes per image
/** Product pictures and look references are small thumbnails. */
const MAX_PRODUCT_IMAGE_CHARS = 1_500_000;

const BodySchema = z.object({
  image: z.string().max(MAX_IMAGE_CHARS),
  edgeGuide: z.string().max(MAX_IMAGE_CHARS).optional(),
  depthGuide: z.string().max(MAX_IMAGE_CHARS).optional(),
  plan: z.string().max(MAX_IMAGE_CHARS).optional(),
  style: z.enum(['daylight', 'golden-hour', 'overcast', 'dusk', 'clay']).default('daylight'),
  tier: z.enum(['fast', 'balanced', 'pro']).default('fast'),
  model: z.string().max(120).optional(),
  imageSize: z.enum(OUTPUT_SIZES).optional(),
  aspectRatio: z.string().max(8),
  viewKind: z.enum(['cutaway', 'eye-level', 'interior']).default('cutaway'),
  lensMm: z.number().min(6).max(200).optional(),
  ceiling: z.boolean().optional(),
  /** The capture already shows a plain ceiling on top of the walls. */
  ceilingInView: z.boolean().optional(),
  /** The edge guide is a line drawing made from the 3D model. */
  lineGuide: z.boolean().optional(),
  /** Image 2 includes 3-tier depth-weighted edges and a steel-blue 3D perspective floor/millwork mesh frame. */
  meshFramedGuide: z.boolean().optional(),
  /** Metric camera-space near..far depth range (in metres) represented by depthGuide. */
  depthRangeM: z.object({ nearM: z.number().min(0).max(500), farM: z.number().min(0.1).max(1000) }).optional(),
  /** The view is a parallel projection (orthographic camera, e.g. isometric). */
  parallel: z.boolean().optional(),
  /** Look references: pictures whose materials, colours and mood the render follows. */
  looks: z.array(z.string().max(MAX_PRODUCT_IMAGE_CHARS)).max(MAX_LOOK_REFERENCES).optional(),
  fovDeg: z.object({ h: z.number().min(1).max(179), v: z.number().min(1).max(179) }).optional(),
  pitchDeg: z.number().min(-90).max(90).optional(),
  /** Doors and windows in view, from the 3D scene (normalized to the image). */
  openings: z
    .array(
      z.object({
        kind: z.enum(['door', 'window']),
        x0: z.number().min(0).max(1),
        y0: z.number().min(0).max(1),
        x1: z.number().min(0).max(1),
        y1: z.number().min(0).max(1),
      }),
    )
    .max(60)
    .optional(),
  furnish: z.boolean().default(false),
  /** Furniture stand-ins in view (placed from the drawing) and the BOQ Flow products they carry. */
  furniture: z
    .object({
      standIns: z.number().int().min(0).max(10_000),
      products: z
        .array(
          z.object({
            label: z.string().max(300),
            colour: z.string().max(30),
            kinds: z.array(z.string().max(30)).max(8),
            count: z.number().int().min(1).max(10_000),
            where: z.string().max(300).optional(),
            /** The product's own photo stands in the view (not a solid stand-in). */
            photo: z.boolean().optional(),
            architecturalLock: z.boolean().optional(),
            finishes: z
              .array(
                z.object({
                  role: z.string().max(40),
                  code: z.string().max(40).optional(),
                  name: z.string().max(80),
                  hex: z.string().max(20),
                }),
              )
              .max(4)
              .optional(),
            image: z.string().max(MAX_PRODUCT_IMAGE_CHARS).optional(),
          }),
        )
        .max(16),
      /** Stand-ins without a product, by kind. */
      plain: z
        .array(
          z.object({
            kind: z.string().max(30),
            count: z.number().int().min(1).max(10_000),
            where: z.string().max(300).optional(),
          }),
        )
        .max(12)
        .optional(),
      /** Stand-ins seen through glass. */
      behindGlass: z.number().int().min(0).max(10_000).optional(),
    })
    .optional(),
  architectural: z
    .object({
      ceilings: z
        .array(
          z.object({
            label: z.string().max(240),
            code: z.string().max(40).optional(),
            shape: z.string().max(30),
            style: z.string().max(40),
            where: z.string().max(200).optional(),
            widthM: z.number().min(0.2).max(50),
            depthM: z.number().min(0.2).max(50),
            dropM: z.number().min(0.05).max(3),
            finishes: z
              .array(
                z.object({
                  role: z.string().max(40),
                  code: z.string().max(40).optional(),
                  name: z.string().max(80),
                  hex: z.string().max(20),
                }),
              )
              .max(4)
              .optional(),
            image: z.string().max(MAX_PRODUCT_IMAGE_CHARS).optional(),
          }),
        )
        .max(6)
        .optional(),
      wallCladdings: z
        .array(
          z.object({
            label: z.string().max(240),
            code: z.string().max(40).optional(),
            style: z.string().max(40),
            curved: z.boolean(),
            where: z.string().max(200).optional(),
            colourHex: z.string().max(20),
            finishes: z
              .array(
                z.object({
                  role: z.string().max(40),
                  code: z.string().max(40).optional(),
                  name: z.string().max(80),
                  hex: z.string().max(20),
                }),
              )
              .max(4)
              .optional(),
            image: z.string().max(MAX_PRODUCT_IMAGE_CHARS).optional(),
          }),
        )
        .max(8)
        .optional(),
      glazingExecutions: z
        .array(
          z.object({
            label: z.string().max(240),
            code: z.string().max(40).optional(),
            style: z.string().max(40),
            curved: z.boolean(),
            where: z.string().max(200).optional(),
            frameName: z.string().max(80),
            finishes: z
              .array(
                z.object({
                  role: z.string().max(40),
                  code: z.string().max(40).optional(),
                  name: z.string().max(80),
                  hex: z.string().max(20),
                }),
              )
              .max(4)
              .optional(),
            image: z.string().max(MAX_PRODUCT_IMAGE_CHARS).optional(),
          }),
        )
        .max(6)
        .optional(),
      wallArtworks: z
        .array(
          z.object({
            label: z.string().max(240),
            code: z.string().max(40).optional(),
            style: z.string().max(40),
            where: z.string().max(200).optional(),
            widthM: z.number().min(0.2).max(12),
            heightM: z.number().min(0.2).max(6),
            frameName: z.string().max(80),
            finishes: z
              .array(
                z.object({
                  role: z.string().max(40),
                  code: z.string().max(40).optional(),
                  name: z.string().max(80),
                  hex: z.string().max(20),
                }),
              )
              .max(4)
              .optional(),
            image: z.string().max(MAX_PRODUCT_IMAGE_CHARS).optional(),
          }),
        )
        .max(6)
        .optional(),
      slabFinishes: z
        .array(
          z.object({
            slabId: z.string().max(80).optional(),
            label: z.string().max(120),
            description: z.string().max(240),
            colourHex: z.string().max(20),
          }),
        )
        .max(8)
        .optional(),
    })
    .optional(),
  note: z.string().max(2000).optional(),
  strict: z.boolean().default(false),
  attempt: z.number().int().min(1).max(5).default(1),
  debugSave: z.boolean().optional(),
  /** Dev only: skip the model and echo the view back (UI testing without spend). */
  dryRun: z.boolean().optional(),
});

type Body = z.infer<typeof BodySchema>;

interface ResolvedGemini {
  apiKey: string;
  baseUrl: string;
  providerLabel: string;
}

function fail(status: number, code: string, error: string) {
  return NextResponse.json({ ok: false, code, error }, { status });
}

function envKey(): string {
  return process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? '';
}

/**
 * Gemini credentials in priority order: the key this browser sent with the
 * request (providers live in the user's browser), then — for local
 * development — the active render provider, the extraction provider, any other
 * Gemini provider, then the server env key.
 * Discovery and generation use the same first provider. Never switch providers
 * on a generation error because the selected model belongs to that catalogue.
 */
function resolveGeminiCandidates(fromBrowser: RequestProvider | null = null): ResolvedGemini[] {
  const out: ResolvedGemini[] = [];
  const seenKeys = new Set<string>();
  // The browser's own key first (keys live in the user's browser, like BOQ Flow).
  if (fromBrowser?.apiKey && fromBrowser.providerType === 'gemini') {
    return [{
      apiKey: fromBrowser.apiKey,
      baseUrl: (fromBrowser.baseUrl || DEFAULT_GEMINI_BASE).replace(/\/+$/, ''),
      providerLabel: fromBrowser.label || 'Your Gemini key',
    }];
  }
  if (fromBrowser && fromBrowser.providerType !== 'gemini') return [];
  const state = loadRegistry();
  const selectedId = fromBrowser?.providerId ?? state.activeRenderProvider?.providerId;
  const order = selectedId ? [selectedId] : [
    state.activeExtractionModel?.providerId,
    ...state.providers.filter((p) => p.providerType === 'gemini').map((p) => p.id),
  ].filter((x): x is string => !!x);
  for (const id of [...new Set(order)]) {
    const p = getProvider(state, id);
    if (!p || !p.enabled || p.providerType !== 'gemini') continue;
    const stored = getApiKey(state, id);
    const apiKey = stored === SERVER_SENTINEL ? envKey() : stored;
    if (!apiKey || seenKeys.has(apiKey)) continue;
    seenKeys.add(apiKey);
    out.push({ apiKey, baseUrl: (p.baseUrl || DEFAULT_GEMINI_BASE).replace(/\/+$/, ''), providerLabel: p.label });
  }
  const k = envKey();
  if (!selectedId && k && !seenKeys.has(k)) out.push({ apiKey: k, baseUrl: DEFAULT_GEMINI_BASE, providerLabel: 'Gemini (server env)' });
  return out;
}

/** Google answers an invalid key with 400 "API key not valid", a revoked or restricted one with 401/403. */
function keyRejected(r: { status: number; json: GeminiResponse }): boolean {
  return r.status === 401 || r.status === 403 || (r.status === 400 && /api key not valid|api_key_invalid/i.test(upstreamMessage(r.json)));
}

function parseDataUrl(s: string | undefined): { mimeType: string; data: string } | null {
  if (!s) return null;
  const m = DATA_URL.exec(s);
  return m ? { mimeType: m[1], data: m[2] } : null;
}

/** Look references the tier takes (none for the white presentation model), as sent. */
function lookRefs(body: Body): { mimeType: string; data: string }[] {
  if (getRenderStyle(body.style).materials) return [];
  const looks = (body.looks ?? []).map(parseDataUrl).filter((x): x is { mimeType: string; data: string } => !!x);
  return looks.slice(0, referencePlan(body.tier as RenderTierId, looks.length, 0).looks);
}

/**
 * The furniture facts for the prompt, and the product pictures that go with them
 * (numbered after the view, the edge map and the plan, in the order sent). The tier's
 * reference budget, less the look references, caps the pictures.
 */
function furnitureRefs(body: Body, firstIndex: number, looks: number): { furniture?: PromptFurniture; images: { mimeType: string; data: string }[] } {
  const f = body.furniture;
  if (!f || f.standIns <= 0) return { images: [] };
  const maxImages = body.strict ? 0 : referencePlan(body.tier as RenderTierId, looks, Number.MAX_SAFE_INTEGER).products;
  const images: { mimeType: string; data: string }[] = [];
  const products = f.products.map((p) => {
    const img = images.length < maxImages ? parseDataUrl(p.image) : null;
    if (img) images.push(img);
    return {
      label: p.label,
      colour: p.colour.replace(/[^a-z -]/gi, '').trim() || 'coloured',
      kinds: p.kinds,
      count: p.count,
      where: p.where,
      photo: p.photo === true,
      ...(p.architecturalLock ? { architecturalLock: true } : {}),
      ...(p.finishes?.length ? { finishes: p.finishes } : {}),
      imageIndex: img ? firstIndex + images.length - 1 : undefined,
    };
  });
  const plain = (f.plain ?? []).map((k) => ({ kind: k.kind.replace(/[^a-z-]/gi, '').toLowerCase() || 'unknown', count: k.count, where: k.where }));
  return { furniture: { standIns: f.standIns, products, plain, behindGlass: Math.min(f.behindGlass ?? 0, f.standIns) }, images };
}

function architecturalRefs(
  body: Body,
  firstIndex: number,
  looks: number,
  usedImages: number,
): { architectural?: PromptArchitecturalContext; images: { mimeType: string; data: string }[] } {
  const a = body.architectural;
  if (!a) return { images: [] };
  const maxTotal = body.strict ? 0 : referencePlan(body.tier as RenderTierId, looks, Number.MAX_SAFE_INTEGER).products;
  const rem = Math.max(0, maxTotal - usedImages);
  const images: { mimeType: string; data: string }[] = [];
  const take = (dataUrl?: string) => {
    if (images.length >= rem) return undefined;
    const parsed = parseDataUrl(dataUrl);
    if (!parsed) return undefined;
    images.push(parsed);
    return firstIndex + images.length - 1;
  };
  const ceilings = (a.ceilings ?? []).map((c) => {
    const imageIndex = take(c.image);
    return { ...c, ...(imageIndex ? { imageIndex } : {}) };
  });
  const wallCladdings = (a.wallCladdings ?? []).map((w) => {
    const imageIndex = take(w.image);
    return { ...w, ...(imageIndex ? { imageIndex } : {}) };
  });
  const glazingExecutions = (a.glazingExecutions ?? []).map((g) => {
    const imageIndex = take(g.image);
    return { ...g, ...(imageIndex ? { imageIndex } : {}) };
  });
  const wallArtworks = (a.wallArtworks ?? []).map((aw) => {
    const imageIndex = take(aw.image);
    return { ...aw, ...(imageIndex ? { imageIndex } : {}) };
  });
  const slabFinishes = a.slabFinishes ?? [];
  if (!ceilings.length && !wallCladdings.length && !glazingExecutions.length && !wallArtworks.length && !slabFinishes.length) return { images: [] };
  return {
    architectural: {
      ceilings,
      wallCladdings,
      glazingExecutions,
      ...(wallArtworks.length ? { wallArtworks } : {}),
      ...(slabFinishes.length ? { slabFinishes } : {}),
    },
    images,
  };
}

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
  inline_data?: { mime_type: string; data: string };
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: GeminiPart[] }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: Record<string, number>;
  error?: { code?: number; message?: string; status?: string };
}

async function generate(
  g: ResolvedGemini,
  model: string,
  parts: GeminiPart[],
  imageConfig: Record<string, string>,
  modalities: string[],
  signal: AbortSignal,
): Promise<{ status: number; json: GeminiResponse }> {
  const res = await fetch(`${g.baseUrl.replace(/\/v1beta$/, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': g.apiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: modalities, imageConfig },
    }),
    signal,
  });
  const json = (await res.json().catch(() => ({}))) as GeminiResponse;
  return { status: res.status, json };
}

function upstreamMessage(j: GeminiResponse): string {
  return (j.error?.message ?? '').replace(/\s+/g, ' ').slice(0, 300);
}

async function saveDebug(
  id: string,
  body: Body,
  prompt: string,
  out: { mimeType: string; data: string } | null,
  meta: Record<string, unknown>,
  refs: { mimeType: string; data: string }[] = [],
) {
  const dir = path.join(process.cwd(), '.data', 'render-debug');
  await fs.mkdir(dir, { recursive: true });
  const write = (name: string, d: { data: string } | null) => (d ? fs.writeFile(path.join(dir, `${id}-${name}`), Buffer.from(d.data, 'base64')) : Promise.resolve());
  const ext = (m?: string) => (m === 'image/png' ? 'png' : m === 'image/webp' ? 'webp' : 'jpg');
  const inp = parseDataUrl(body.image);
  await Promise.all([
    write(`input.${ext(inp?.mimeType)}`, inp),
    write('edges.png', parseDataUrl(body.edgeGuide)),
    write('depth.png', parseDataUrl(body.depthGuide)),
    write('plan.jpg', parseDataUrl(body.plan)),
    write(`output.${ext(out?.mimeType)}`, out),
    ...refs.map((r, i) => write(`ref-${i + 1}.${ext(r.mimeType)}`, r)),
    fs.writeFile(path.join(dir, `${id}-meta.json`), JSON.stringify({ ...meta, prompt }, null, 2)),
  ]);
}

export async function GET(req: NextRequest) {
  const provider = resolveGeminiCandidates(readRequestProvider(req))[0];
  let models: Awaited<ReturnType<typeof discoverImageModels>> = [];
  let error: string | undefined;
  if (provider) {
    try {
      models = await discoverImageModels(provider.baseUrl, provider.apiKey, AbortSignal.any([req.signal, AbortSignal.timeout(10_000)]));
    } catch {
      error = 'Could not discover image models. Check your render provider in AI Studio or refresh the list.';
    }
    if (!models.length && !error) error = 'The active render provider lists no Gemini image-editing models.';
  }
  return NextResponse.json({
    ready: models.length > 0,
    providerLabel: provider?.providerLabel ?? null,
    models,
    ...(error ? { error } : {}),
    promptVersion: RENDER_PROMPT_VERSION,
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(req: NextRequest) {
  let body: Body;
  try {
    body = BodySchema.parse(await req.json());
  } catch (e) {
    return fail(400, 'RENDER_BAD_REQUEST', e instanceof z.ZodError ? 'Invalid render request.' : 'Request body must be JSON.');
  }
  const view = parseDataUrl(body.image);
  if (!view) return fail(400, 'RENDER_BAD_REQUEST', 'The 3D view must be a PNG, JPEG or WebP data URL.');
  if (!isSupportedAspect(body.aspectRatio)) return fail(400, 'RENDER_BAD_REQUEST', `Unsupported aspect ratio ${body.aspectRatio}.`);
  const edge = parseDataUrl(body.edgeGuide);
  const depth = edge ? parseDataUrl(body.depthGuide) : null;
  // Photoreal rendering uses only the geometry already present in the capture.
  // Old clients may still send a floor plan, a furnish request or a ceiling toggle.
  const looks = lookRefs(body);
  const firstRef = 2 + (edge ? 1 : 0) + (depth ? 1 : 0);
  const refs = furnitureRefs(body, firstRef, looks.length);
  const arch = architecturalRefs(body, firstRef + refs.images.length, looks.length, refs.images.length);
  const allProductImages = [...refs.images, ...arch.images];
  // Look references come after the product & architectural pictures.
  const lookNumbers = looks.map((_, i) => firstRef + allProductImages.length + i);

  const tier = RENDER_TIERS[body.tier as RenderTierId];
  const promptOpts = {
    style: body.style,
    viewKind: body.viewKind,
    furnish: false,
    sceneLocked: true,
    withEdgeGuide: !!edge,
    withDepthGuide: !!depth,
    withPlan: false,
    note: body.note,
    strict: body.strict,
    lensMm: body.lensMm,
    ceiling: false,
    ceilingInView: body.ceilingInView,
    lineGuide: body.lineGuide && !!edge,
    meshFramedGuide: !!body.meshFramedGuide && !!edge,
    depthRangeM: body.depthRangeM,
    fovDeg: body.fovDeg,
    pitchDeg: body.pitchDeg,
    openings: body.openings,
    furniture: refs.furniture,
    architectural: arch.architectural,
    parallel: body.parallel,
    looks: lookNumbers,
  };

  if (body.dryRun && process.env.NODE_ENV !== 'production') {
    return NextResponse.json({
      ok: true,
      renderId: `dryrun_${Date.now().toString(36)}`,
      image: body.image,
      mimeType: view.mimeType,
      model: 'dry-run',
      modelLabel: 'Dry run (no model call)',
      tier: tier.id,
      providerLabel: 'dev',
      aspectRatio: body.aspectRatio,
      ms: 0,
      attempt: body.attempt,
      promptVersion: RENDER_PROMPT_VERSION,
      prompt: buildGeometryLockPrompt(promptOpts),
      depthGuide: !!depth,
      meshFramedGuide: promptOpts.meshFramedGuide,
      productImages: allProductImages.length,
      lookImages: looks.length,
    });
  }

  const provider = resolveGeminiCandidates(readRequestProvider(req))[0];
  if (!provider) {
    return fail(412, 'RENDER_PROVIDER_NOT_CONFIGURED', 'No Gemini key yet. Add your Gemini provider in AI Studio — it is kept in this browser.');
  }
  let models: Awaited<ReturnType<typeof discoverImageModels>>;
  try {
    models = await discoverImageModels(provider.baseUrl, provider.apiKey, AbortSignal.any([req.signal, AbortSignal.timeout(10_000)]));
  } catch {
    return fail(502, 'RENDER_DISCOVERY_FAILED', 'Could not verify available image models for the active render provider.');
  }
  const selection = body.model ? models.find((entry) => entry.id === body.model) : models[0];
  if (!selection) return fail(422, 'RENDER_MODEL_UNAVAILABLE', 'The selected image model is unavailable for this provider. Refresh the list and choose an available model.');
  const model = selection.id;
  const profile = modelProfile(model);
  if (body.imageSize && !profile.sizes.includes(body.imageSize)) {
    return fail(422, 'RENDER_SIZE_UNAVAILABLE', 'This model does not support the selected output size. Refresh the model list.');
  }
  const imageSize = outputSizeFor(model, body.imageSize ?? tier.imageSize);

  const prompt = buildGeometryLockPrompt(promptOpts);

  // Images first, in the order the prompt numbers them; the instruction last.
  const parts: GeminiPart[] = [{ inlineData: view }];
  if (edge) parts.push({ inlineData: edge });
  if (depth) parts.push({ inlineData: depth });
  for (const img of allProductImages) parts.push({ inlineData: img });
  for (const img of looks) parts.push({ inlineData: img });
  parts.push({ text: prompt });

  const baseImageConfig: Record<string, string> = { aspectRatio: body.aspectRatio };
  if (imageSize && modelSupportsImageSize(model)) baseImageConfig.imageSize = imageSize;

  const started = Date.now();
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(104_000)]);
  let resp: { status: number; json: GeminiResponse } | null = null;
  const g = provider;
  try {
    let imageConfig = { ...baseImageConfig };
    let modalities = ['IMAGE'];
    for (let i = 0; i < 3; i++) {
      resp = await generate(g, model, parts, imageConfig, modalities, signal);
      if (resp.status === 200) break;
      const msg = upstreamMessage(resp.json).toLowerCase();
      if (resp.status === 400 && imageConfig.imageSize && /image[_ ]?size|resolution/.test(msg)) {
        if (body.imageSize) return fail(422, 'RENDER_SIZE_UNAVAILABLE', 'The provider rejected this size. Choose another resolution or image model.');
        imageConfig = { aspectRatio: body.aspectRatio };
        continue;
      }
      if (resp.status === 400 && modalities.length === 1 && /modalit/.test(msg)) {
        modalities = ['TEXT', 'IMAGE'];
        continue;
      }
      if ([500, 502, 503, 504].includes(resp.status) && i === 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      break;
    }
  } catch (e) {
    const timeout = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
    return fail(504, 'RENDER_TIMEOUT', timeout ? 'The image model took too long. Try a smaller resolution or a faster model.' : 'Could not reach the image model.');
  }
  if (!resp) return fail(502, 'RENDER_UPSTREAM', 'No response from the image model.');

  if (resp.status !== 200) {
    if (keyRejected(resp)) return fail(502, 'RENDER_AUTH', 'The Gemini key was rejected. Check it in AI Studio.');
    if (resp.status === 404) return fail(502, 'RENDER_MODEL_UNAVAILABLE', `Model ${model} is not available for this key.`);
    if (resp.status === 429) {
      return fail(429, 'RENDER_RATE_LIMIT', 'Image generation quota or rate limit reached for the active render provider.');
    }
    return fail(502, 'RENDER_UPSTREAM', `Image model error (${resp.status}). Check the selected model and provider in AI Studio.`);
  }

  const cand = resp.json.candidates?.[0];
  const outParts = cand?.content?.parts ?? [];
  const imgPart = outParts.find((p) => p.inlineData?.data || p.inline_data?.data);
  const out = imgPart
    ? imgPart.inlineData
      ? { mimeType: imgPart.inlineData.mimeType || 'image/png', data: imgPart.inlineData.data }
      : { mimeType: imgPart.inline_data!.mime_type || 'image/png', data: imgPart.inline_data!.data }
    : null;
  const text = outParts.map((p) => p.text).filter(Boolean).join(' ').slice(0, 500) || undefined;
  const ms = Date.now() - started;
  const renderId = `render_${started.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  if (body.debugSave && process.env.NODE_ENV !== 'production') {
    await saveDebug(renderId, body, prompt, out, {
      model, tier: tier.id, style: body.style, aspectRatio: body.aspectRatio, viewKind: body.viewKind,
      furnish: body.furnish, strict: body.strict, attempt: body.attempt, ms, finishReason: cand?.finishReason,
      standIns: body.furniture?.standIns ?? 0, productImages: refs.images.length, lookImages: looks.length, parallel: !!body.parallel,
      usage: resp.json.usageMetadata, text, promptVersion: RENDER_PROMPT_VERSION, provider: g.providerLabel,
    }, [...refs.images, ...looks]).catch(() => undefined);
  }

  if (!out) {
    const reason = resp.json.promptFeedback?.blockReason ?? cand?.finishReason ?? 'NO_IMAGE';
    return fail(422, 'RENDER_NO_IMAGE', `The model returned no image (${reason}).${text ? ` It said: ${text}` : ''}`);
  }

  return NextResponse.json({
    ok: true,
    renderId,
    image: `data:${out.mimeType};base64,${out.data}`,
    mimeType: out.mimeType,
    model,
    modelLabel: qualityLabel(selection),
    imageSize,
    tier: tier.id,
    providerLabel: g.providerLabel,
    aspectRatio: body.aspectRatio,
    ms,
    attempt: body.attempt,
    promptVersion: RENDER_PROMPT_VERSION,
    usage: resp.json.usageMetadata ?? null,
    text,
  });
}

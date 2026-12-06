// apps/design-build-editor/app/api/extraction/ai/route.ts
// Clean AI (Gemini Multipass) extraction boundary (Change Set 3, §13).
// Never mutates Pascal. Never imports apps/editor at runtime. Resolves the
// active EXTRACTION provider server-side from the persisted registry
// (design-build-provider-registry) — the API key is NEVER sent to the client.
// Accepts PDF/PNG/JPEG (the type read from the bytes); the selected PDF sheet is rendered to an
// image, within Claude's picture limits when needed (page-picture.ts), then the provider-agnostic
// multipass controller runs with long answers and a time budget. Returns the
// neutral ExtractionResult + typed multipass events (+ a notice when a pass was
// cut off or failed).

import { NextRequest, NextResponse } from 'next/server';
import { readRequestProvider, type RequestProvider } from '@/features/providers/request-provider';
import { automaticModelRoutingEnabled, chooseAutomaticModel, rankAutomaticModels } from '@/features/providers/model-routing';
import {
  loadRegistry,
  getProvider,
  getApiKey,
  getResolvedParameters,
  summarize,
} from 'design-build-provider-registry';
import {
  createModelRuntime,
  AiConfigurationError,
  GOOGLE_MODEL_MAP,
  isAnthropicApi,
  runMultipass,
  MultipassCancelledError,
  type MultipassEvent,
  type MultipassResult,
} from 'design-build-extraction-ai';
import { adaptMultipassResult } from 'design-build-extraction-ai';
import {
  addAttachment,
  getActiveAttachments,
  createEmptyRepository,
  kindFromMime,
} from 'design-build-attachment-service';
import type { ProviderRuntime } from 'design-build-extraction-ai';
import { prepareModelPicture, readImageDimensions, readableAiFailure, aiExtractionNotice } from './page-picture';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** The hosted function may run 300 s (the Hobby plan's limit): four passes by a slower model need it. */
export const maxDuration = 300;

const MAX_BYTES = 25 * 1024 * 1024;
// (Not exported: a route file may export only Next.js's own fields.)
/** The run's time budget, inside the function's 300 s: passes stop at their share, keeping what was written. */
const AI_EXTRACTION_BUDGET_MS = Math.max(30_000, Number(process.env.AI_EXTRACTION_BUDGET_MS) || 270_000);
/** Longest answer per pass, in tokens: a whole sheet's walls and furniture are far longer than the legacy 4096. */
const AI_EXTRACTION_MAX_TOKENS = Math.max(4096, Number(process.env.AI_EXTRACTION_MAX_TOKENS) || 32_000);

type ApiError = { error: string; code: string; detail?: string };

function fail(code: string, message: string, status: number, detail?: string) {
  return NextResponse.json({ error: message, code, detail } as ApiError, { status });
}

function canRetryAutomaticModel(message: string): boolean {
  return /timeout|timed out|did not answer|429|quota|resource.?exhausted|rate.?limit|503|502|504|high demand|overloaded|unavailable|empty response|malformed|invalid json|unexpected end/i.test(message);
}

/**
 * Resolve the ProviderRuntime for this request. A provider sent by the browser
 * (key kept in the user's browser, like BOQ Flow) wins; otherwise the persisted
 * registry (local development) is used.
 */
function resolveRuntime(fromBrowser: RequestProvider | null): { runtime: ProviderRuntime; providerId: string; modelId: string; automatic: boolean; modelCandidates: string[] } | ApiError {
  if (fromBrowser?.providerId?.startsWith('bprov_') && !fromBrowser.apiKey) {
    return { error: 'Your AI Studio provider has no API key or is turned off. Edit it in AI Studio.', code: 'AI_PROVIDER_NOT_CONFIGURED' } as ApiError;
  }
  if (fromBrowser?.apiKey && fromBrowser.providerType === 'openai-compatible' && !fromBrowser.baseUrl) {
    return { error: 'Your provider needs a public https:// base URL. Edit it in AI Studio.', code: 'AI_PROVIDER_NOT_CONFIGURED' } as ApiError;
  }
  if (fromBrowser?.apiKey) {
    const automatic = automaticModelRoutingEnabled() && (fromBrowser.automatic === true || !fromBrowser.modelId);
    const modelCandidates = automatic
      ? rankAutomaticModels(fromBrowser.modelCandidates?.length ? fromBrowser.modelCandidates : undefined, fromBrowser.providerType, 'plan-extraction').slice(0, 2)
      : [];
    const modelId = automatic ? (modelCandidates[0] || fromBrowser.modelId || '') : (fromBrowser.modelId || '');
    if (!modelId) {
      return { error: 'Pick an extraction model for your provider in AI Studio.', code: 'AI_MODEL_NOT_CONFIGURED' } as ApiError;
    }
    const providerId = fromBrowser.providerId ?? 'browser';
    return {
      runtime: {
        providerId,
        providerType: fromBrowser.providerType,
        ...(fromBrowser.baseUrl ? { baseUrl: fromBrowser.baseUrl } : {}),
        apiKey: fromBrowser.apiKey,
        ...(fromBrowser.headers ? { headers: fromBrowser.headers } : {}),
      },
      providerId,
      modelId: GOOGLE_MODEL_MAP[modelId] || modelId,
      automatic,
      modelCandidates: (modelCandidates.length ? modelCandidates : [modelId]).map((m) => GOOGLE_MODEL_MAP[m] || m),
    };
  }
  const state = loadRegistry();
  let sel: { providerId: string; modelId: string; automatic?: boolean } | null = fromBrowser?.providerId && fromBrowser.modelId
    ? { providerId: fromBrowser.providerId, modelId: fromBrowser.modelId }
    : state.activeExtractionModel;
  if (!sel && automaticModelRoutingEnabled()) {
    const choice = chooseAutomaticModel(summarize(state), 'extraction', 'plan-extraction');
    if (choice) sel = { ...choice, automatic: true };
    else if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) {
      sel = { providerId: '__server_env__', modelId: 'gemini-3.8-flash', automatic: true };
    }
  }
  if (!sel) {
    return { error: 'No AI provider yet. Open AI Studio, add your provider and pick an extraction model (it is saved in this browser).',
      code: 'AI_MODEL_NOT_CONFIGURED' } as ApiError;
  }
  const provider = sel.providerId === '__server_env__' ? undefined : getProvider(state, sel.providerId);
  if (sel.providerId !== '__server_env__' && (!provider || !provider.enabled)) {
    return { error: 'Selected extraction provider is missing or disabled.',
      code: 'AI_PROVIDER_NOT_CONFIGURED' } as ApiError;
  }
  // Resolve credential SERVER-SIDE only. A stored sentinel means "resolve from
  // the server environment" — the key is never persisted to disk or sent to
  // the browser.
  const storedKey = sel.providerId === '__server_env__' ? undefined : getApiKey(state, sel.providerId);
  const apiKey =
    storedKey && storedKey !== '__SERVER_RESOLVED_FROM_ENV__'
      ? storedKey
      : (process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? '');
  if (!apiKey) {
    return { error: 'Selected extraction provider has no API key (add one in AI Studio or set the GEMINI_API_KEY env var).',
      code: 'AI_PROVIDER_NOT_CONFIGURED' } as ApiError;
  }
  // Model id: explicit selection; GOOGLE_MODEL_MAP friendly-name resolution only
  // (§2: NO silent fallback to an arbitrary model).
  const automatic = automaticModelRoutingEnabled() && sel.automatic === true;
  const autoModels = automatic
    ? rankAutomaticModels(provider?.customModels, provider?.providerType ?? 'gemini', 'plan-extraction').slice(0, 2)
    : [];
  const modelId = GOOGLE_MODEL_MAP[(automatic ? autoModels[0] : sel.modelId) || sel.modelId] || (automatic ? autoModels[0] : sel.modelId) || sel.modelId;
  if (!modelId) {
    return { error: 'Selected extraction model is empty. Choose a model explicitly.',
      code: 'AI_MODEL_NOT_CONFIGURED' } as ApiError;
  }
  const params = getResolvedParameters(state, sel.providerId);
  const providerType = provider?.providerType ?? 'gemini';
  const rt: ProviderRuntime = {
    providerId: sel.providerId,
    providerType,
    ...(provider?.baseUrl ? { baseUrl: provider.baseUrl } : {}),
    apiKey,
    ...(Object.keys(params).length ? { headers: params } : {}),
  };
  const modelCandidates = autoModels.length ? autoModels : [modelId];
  return { runtime: rt, providerId: sel.providerId, modelId, automatic, modelCandidates: modelCandidates.map((m) => GOOGLE_MODEL_MAP[m] || m) };
}

export async function POST(req: NextRequest) {
  let raw: Uint8Array | undefined;
  let declaredMime = '';
  let fileName = 'upload';
  let pageNumber = 1;

  try {
    const contentType = req.headers.get('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const file = form.get('file');
      if (!(file instanceof File)) {
        return fail('invalid-input', 'No file field in multipart upload.', 400);
      }
      fileName = file.name || fileName;
      raw = new Uint8Array(await file.arrayBuffer());
      declaredMime = file.type;
      const pageField = form.get('page');
      if (typeof pageField === 'string' && pageField.trim()) {
        const parsedPage = Number(pageField);
        if (!Number.isInteger(parsedPage) || parsedPage < 1) return fail('invalid-page', 'Choose a valid sheet number.', 400);
        pageNumber = parsedPage;
      }
    } else if (contentType.includes('application/json')) {
      const json = await req.json();
      const att = json?.attachment;
      if (json?.page !== undefined && json?.page !== null && json?.page !== '') {
        const parsedPage = Number(json.page);
        if (!Number.isInteger(parsedPage) || parsedPage < 1) return fail('invalid-page', 'Choose a valid sheet number.', 400);
        pageNumber = parsedPage;
      }
      if (att?.bytes && Array.isArray(att.bytes)) {
        raw = Uint8Array.from(att.bytes);
        // The type comes from the bytes (PNG, JPEG, PDF), else an explicit att.mimeType:
        // Gemini rejects application/octet-stream for inline image data.
        declaredMime = att.mimeType || 'application/octet-stream';
        fileName = att.fileName || fileName;
      } else {
        return fail('invalid-input', 'JSON body must carry attachment.bytes.', 400);
      }
    } else {
      return fail('invalid-input', 'Expected multipart/form-data or application/json.', 415);
    }
  } catch (e) {
    return fail('invalid-input', 'Could not read request body.', 400, e instanceof Error ? e.message : String(e));
  }

  if (!raw || raw.length === 0) {
    return fail('empty-document', 'Empty document.', 400);
  }
  if (raw.length > MAX_BYTES) {
    return fail('unsupported-input', 'Document exceeds 25 MB.', 413);
  }

  const resolved = resolveRuntime(readRequestProvider(req));
  if ('code' in resolved) {
    const status = resolved.code === 'AI_MODEL_NOT_CONFIGURED' ? 400 : 409;
    return fail(resolved.code, resolved.error, status);
  }

  // The page picture: the selected PDF sheet drawn as a PNG (within Claude's picture limits when
  // Claude reads it); a PNG or JPEG as it is, or drawn smaller when too large for Claude.
  const forClaude = resolved.runtime.providerType !== 'gemini' && isAnthropicApi(resolved.runtime.baseUrl);
  let picture: ReturnType<typeof prepareModelPicture>;
  try {
    picture = prepareModelPicture(raw, declaredMime, forClaude, pageNumber);
  } catch (e) {
    return fail('invalid-input', 'Could not draw the document as a picture.', 400, e instanceof Error ? e.message : String(e));
  }
  if ('error' in picture) {
    return fail('unsupported-input', picture.error, picture.status);
  }
  const imageBytes = picture.bytes;
  const mimeType = picture.mime;

  const repo = createEmptyRepository();
  const ref = addAttachment(repo, {
    id: 'primary', name: fileName, mimeType, kind: kindFromMime(mimeType), enabled: true,
  });
  const active = getActiveAttachments(ref);
  if (active.length === 0) {
    return fail('no-active-attachment', 'No active attachment provided.', 400);
  }

  const base64 = Buffer.from(imageBytes).toString('base64');
  const runId = `ai-run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  let events: MultipassEvent[] = [];
  const modelAttempts: { modelId: string; status: 'completed' | 'failed'; durationMs: number; reason?: string }[] = [];

  // Source image dimensions (for versioned passes like window V4). Reads PNG
  // IHDR or JPEG SOF; falls back to a sane default if undecodable.
  const imageDims = readImageDimensions(imageBytes);

  // Bridge provider runtime → AiModelRuntime adapter.
  const modelRuntime = createModelRuntime(resolved.runtime);
  const startedAt = Date.now();

  try {
    const modelCandidates = resolved.automatic
      ? Array.from(new Set([resolved.modelId, ...resolved.modelCandidates])).slice(0, 2)
      : [resolved.modelId];
    let multipass: MultipassResult | undefined;
    let selectedModelId = resolved.modelId;
    for (let attempt = 0; attempt < modelCandidates.length; attempt++) {
      const modelId = modelCandidates[attempt];
      const remaining = startedAt + AI_EXTRACTION_BUDGET_MS - Date.now();
      if (remaining <= 0) throw new Error('The AI extraction budget ended before another model could be tried.');
      const attemptsLeft = modelCandidates.length - attempt;
      const attemptBudgetMs = attemptsLeft > 1 ? Math.floor(remaining / attemptsLeft) : remaining;
      const attemptStartedAt = Date.now();
      const attemptEvents: MultipassEvent[] = [];
      try {
        multipass = await runMultipass(
          modelRuntime,
          {
            runId, imageBase64: base64, imageMimeType: mimeType, modelId, signal: controller.signal,
            imageWidthPx: imageDims.width, imageHeightPx: imageDims.height,
            maxTokens: AI_EXTRACTION_MAX_TOKENS,
            deadlineAt: attemptStartedAt + attemptBudgetMs,
          },
          (e) => attemptEvents.push(e),
        );
        events = attemptEvents;
        selectedModelId = modelId;
        modelAttempts.push({ modelId, status: 'completed', durationMs: Date.now() - attemptStartedAt });
        break;
      } catch (attemptError) {
        const reason = String((attemptError as Error)?.message ?? attemptError).slice(0, 200);
        modelAttempts.push({ modelId, status: 'failed', durationMs: Date.now() - attemptStartedAt, reason });
        const hasNext = attempt + 1 < modelCandidates.length;
        if (!resolved.automatic || !hasNext || !canRetryAutomaticModel(reason)) throw attemptError;
        console.warn(`[AiExtraction] Automatic model ${modelId} failed; trying ${modelCandidates[attempt + 1]} (${reason}).`);
      }
    }
    if (!multipass) throw new Error('No automatic extraction model completed the plan.');
    const result = adaptMultipassResult(multipass, { pageId: fileName });
    result.providerEvidence = { ...(result.providerEvidence ?? {}), sourcePage: pageNumber };
    const notice = aiExtractionNotice(multipass.passes);
    console.log(`[AiExtraction] ${selectedModelId}, ${imageDims.width}x${imageDims.height} ${mimeType} (${Math.round(imageBytes.length / 1024)} KB): `
      + `${multipass.passes.map((p) => `${p.passId} ${p.status}${p.cutOff ? ` cut at ${p.cutOff}` : ''} ${p.durationMs} ms`).join(', ')}; ${multipass.totalDurationMs} ms.`);
    return NextResponse.json({ ok: true, runId, fileName, modelId: selectedModelId, modelAttempts, pageNumber, events, result, ...(notice ? { notice } : {}) }, { status: 200 });
  } catch (e: any) {
    console.warn(`[AiExtraction] ${resolved.modelId} failed after ${Date.now() - startedAt} ms: ${String(e?.message ?? e).slice(0, 300)}`);
    if (e instanceof MultipassCancelledError) {
      return fail('extraction-cancelled', 'Extraction was cancelled.', 499);
    }
    if (e instanceof AiConfigurationError) {
      const status = e.code === 'AI_MODEL_NOT_CONFIGURED' ? 400 : 409;
      return fail(e.code, e.message, status);
    }
    if (/no longer available|not found|404/i.test(String(e.message))) {
      return fail('AI_MODEL_UNAVAILABLE',
        `Model '${resolved.modelId}' is unavailable on the selected provider. Choose another model in AI Studio.`,
        409);
    }
    if (/api key|unauthorized|401|403|permission|connection|ENOTFOUND|ECONNREFUSED|fetch failed|network/i.test(String(e.message))) {
      return fail('AI_PROVIDER_CONNECTION_FAILED',
        `Provider connection failed: ${String(e.message).slice(0, 200)}. Check the Base URL / API key in AI Studio.`,
        502);
    }
    return fail('extraction-failure', readableAiFailure(String(e?.message ?? e)), 500, e.message);
  }
}

/** GET returns only the masked provider summaries (never secrets). */
export async function GET() {
  const state = loadRegistry();
  return NextResponse.json({ providers: summarize(state), activeExtractionModel: state.activeExtractionModel });
}

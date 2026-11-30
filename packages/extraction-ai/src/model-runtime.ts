// packages/extraction-ai/src/model-runtime.ts
// §8 — ONE clean internal interface with two provider adapters.
// Request/transport shapes preserve the legacy payloads EXACTLY:
//  - Gemini native: @google/genai generateContent([prompt, { inlineData }])
//    (legacy executePass; no temperature; provider-default params).
//  - OpenAI-compatible: POST {base}/chat/completions with a single user message
//    [text, image_url(data URL)] and max_tokens: 4096 (legacy executePassOpenAI);
//    a request may ask for a longer answer (back to 4096 if the endpoint refuses it).
//  - Anthropic (Claude, base URL api.anthropic.com): its own Messages API, streamed,
//    so a long answer (a whole sheet's walls) is not cut at 4096 tokens and what was
//    written is kept if the time limit comes first.
// §2 — NO hard-coded model fallback. modelId is REQUIRED.

import { GoogleGenAI } from '@google/genai';

export interface ModelImage {
  base64: string;
  mimeType: string;
  /** Text sent just before the image (e.g. "Candidate c3:"). */
  label?: string;
}

export interface ModelRequest {
  prompt: string;
  /** The single image of a multipass request. */
  imageBase64?: string;
  imageMimeType?: string;
  /** Several images, each after its label (the furniture check's crops). Used instead of the single image. */
  images?: ModelImage[];
  modelId: string;
  signal?: AbortSignal;
  /** Ask for a JSON answer where the provider supports it. */
  json?: boolean;
  /** Longest answer allowed, in tokens (Claude and OpenAI-compatible endpoints; Gemini keeps its own). Default 4096. */
  maxTokens?: number;
  /** Stop waiting after this long. A streamed answer (Claude) keeps what was written; otherwise it is an error. */
  timeoutMs?: number;
}

/** The images of a request: the list, else the single image. */
export function requestImages(req: ModelRequest): ModelImage[] {
  if (req.images?.length) return req.images;
  return req.imageBase64 ? [{ base64: req.imageBase64, mimeType: req.imageMimeType || 'image/png' }] : [];
}

export interface ModelResponse {
  text: string;
  /** The answer stopped early, at the length limit or the time limit: the text is what was written by then. */
  truncated?: 'length' | 'time';
}

/** The default answer length, in tokens (the legacy OpenAI-compatible value). */
export const DEFAULT_MAX_TOKENS = 4096;
/** The most an OpenAI-compatible endpoint other than Claude is asked for (many models stop at 16k). */
export const OPENAI_COMPAT_MAX_TOKENS = 16384;
export const ANTHROPIC_VERSION = '2023-06-01';
/** An answer length every current Claude model allows: a model refusing a longer one is asked again with it. */
export const CLAUDE_SAFE_MAX_TOKENS = 8192;
/** Picture types Claude reads. */
export const CLAUDE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Anthropic's own API (Claude): spoken to natively, not through its OpenAI-compatible layer. */
export function isAnthropicApi(baseUrl: string | undefined | null): boolean {
  return /^https?:\/\/api\.anthropic\.com(\/|$)/i.test(String(baseUrl ?? '').trim());
}

/** An AbortSignal that fires on the caller's signal or after timeoutMs; `timedOut()` tells which. */
function deadlineSignal(signal: AbortSignal | undefined, timeoutMs: number | undefined) {
  const ctrl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctrl.abort();
  if (signal?.aborted) ctrl.abort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = timeoutMs && timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
  return {
    signal: ctrl.signal,
    timedOut: () => timedOut,
    done: () => { if (timer) clearTimeout(timer); signal?.removeEventListener('abort', onAbort); },
  };
}

function seconds(ms: number | undefined): number {
  return Math.round((ms ?? 0) / 1000);
}

export interface AiModelRuntime {
  readonly providerType: 'gemini' | 'openai-compatible';
  generate(request: ModelRequest): Promise<ModelResponse>;
}

/** Server-side resolved provider runtime. NEVER serialized to the browser. */
export interface ProviderRuntime {
  providerId: string;
  providerType: 'gemini' | 'openai-compatible';
  baseUrl?: string;
  /** Resolved credential (server-side only). */
  apiKey: string;
  /** Extra headers for custom providers (names+values stay server-side). */
  headers?: Record<string, string>;
}

export class AiConfigurationError extends Error {
  public code: 'AI_MODEL_NOT_CONFIGURED' | 'AI_MODEL_UNAVAILABLE' | 'AI_PROVIDER_NOT_CONFIGURED';
  constructor(code: 'AI_MODEL_NOT_CONFIGURED' | 'AI_MODEL_UNAVAILABLE' | 'AI_PROVIDER_NOT_CONFIGURED', message: string) {
    super(message);
    this.code = code;
    this.name = 'AiConfigurationError';
  }
}

/** Legacy /api/extract google-vs-openai branch detection, preserved verbatim. */
export function isGoogleEndpoint(baseUrl: string | undefined | null): boolean {
  return (
    !baseUrl ||
    baseUrl.trim() === '' ||
    baseUrl.includes('googleapis.com') ||
    baseUrl.includes('generativelanguage')
  );
}

/** Legacy GOOGLE_MODEL_MAP from apps/editor/src/app/api/extract/route.ts —
 *  friendly-name mapping preserved. NOTE: legacy fell back to 'gemma-4-31b-it'
 *  when model was empty; per §2 the clean runtime REQUIRES an explicit model
 *  (AI_MODEL_NOT_CONFIGURED) — documented EXPECTED_SECURITY/BEHAVIOR change. */
export const GOOGLE_MODEL_MAP: Record<string, string> = {
  'gemma-4-31b': 'gemma-4-31b-it',
  'gemma-4-31b-it': 'gemma-4-31b-it',
  'gemma-4-26b': 'gemma-4-26b-a4b-it',
  'gemini-2.5-series': 'gemini-2.5-flash',
};

// ── Native Gemini adapter (legacy executePass transport) ──────────────────────
export class GeminiRequestAdapter implements AiModelRuntime {
  readonly providerType = 'gemini' as const;
  private readonly runtime: ProviderRuntime;
  constructor(runtime: ProviderRuntime) {
    this.runtime = runtime;
  }

  async generate(req: ModelRequest): Promise<ModelResponse> {
    if (!req.modelId) throw new AiConfigurationError('AI_MODEL_NOT_CONFIGURED', 'No model selected for the active extraction provider.');
    const modelId = GOOGLE_MODEL_MAP[req.modelId] || req.modelId;
    const ai = new GoogleGenAI({ apiKey: this.runtime.apiKey });
    const deadline = req.timeoutMs ? deadlineSignal(req.signal, req.timeoutMs) : null;
    const abortSignal = deadline ? deadline.signal : req.signal;
    let response;
    try {
      // The legacy single-image shape is kept exactly; several images go each after its label.
      const contents = req.images?.length
        ? [req.prompt, ...req.images.flatMap((im) => [...(im.label ? [im.label] : []), { inlineData: { data: im.base64, mimeType: im.mimeType } }])]
        : [req.prompt, { inlineData: { data: req.imageBase64 ?? '', mimeType: req.imageMimeType ?? 'image/png' } }];
      const config = {
        ...(abortSignal ? { abortSignal } : {}),
        ...(req.json ? { responseMimeType: 'application/json' } : {}),
      };
      response = await ai.models.generateContent({
        model: modelId,
        contents,
        ...(Object.keys(config).length ? { config } : {}),
      });
    } catch (e: any) {
      if (deadline?.timedOut()) throw new Error(`The model did not answer within ${seconds(req.timeoutMs)} s.`);
      if (e && (e.status === 404 || /no longer available|not found/i.test(String(e.message)))) {
        throw new AiConfigurationError('AI_MODEL_UNAVAILABLE', `Model '${modelId}' is unavailable on this provider. Choose another model from the provider's model list.`);
      }
      throw e;
    } finally {
      deadline?.done();
    }
    const text = response.text;
    if (!text) throw new Error('Empty response from AI model.');
    const finish = (response as { candidates?: { finishReason?: string }[] }).candidates?.[0]?.finishReason;
    return finish === 'MAX_TOKENS' ? { text, truncated: 'length' } : { text };
  }
}

// ── OpenAI-compatible adapter (legacy executePassOpenAI transport) ────────────
export class OpenAiCompatibleRequestAdapter implements AiModelRuntime {
  readonly providerType = 'openai-compatible' as const;
  private readonly runtime: ProviderRuntime;
  constructor(runtime: ProviderRuntime) {
    this.runtime = runtime;
  }

  async generate(req: ModelRequest): Promise<ModelResponse> {
    if (!req.modelId) throw new AiConfigurationError('AI_MODEL_NOT_CONFIGURED', 'No model selected for the active extraction provider.');
    if (!this.runtime.baseUrl) throw new AiConfigurationError('AI_PROVIDER_NOT_CONFIGURED', 'OpenAI-compatible provider requires a Base URL.');
    const base = this.runtime.baseUrl.replace(/\/$/, '');
    // The legacy 4096 unless a longer answer is asked for (capped: many models stop at 16k).
    const wanted = Math.min(req.maxTokens ?? DEFAULT_MAX_TOKENS, OPENAI_COMPAT_MAX_TOKENS);
    const deadline = req.timeoutMs ? deadlineSignal(req.signal, req.timeoutMs) : null;
    const send = (maxTokens: number) => fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.runtime.apiKey}`,
        'Content-Type': 'application/json',
        ...(this.runtime.headers ?? {}),
      },
      signal: deadline ? deadline.signal : req.signal,
      body: JSON.stringify({
        model: req.modelId,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: req.prompt },
              ...requestImages(req).flatMap((im) => [
                ...(req.images?.length && im.label ? [{ type: 'text', text: im.label }] : []),
                { type: 'image_url', image_url: { url: `data:${im.mimeType};base64,${im.base64}` } },
              ]),
            ],
          },
        ],
        max_tokens: maxTokens,
      }),
    });

    let data: any;
    try {
      let res = await send(wanted);
      // An endpoint that refuses the longer answer is asked again with the legacy 4096.
      if (!res.ok && res.status === 400 && wanted > DEFAULT_MAX_TOKENS) {
        await res.text().catch(() => '');
        res = await send(DEFAULT_MAX_TOKENS);
      }
      if (!res.ok) {
        const err = await res.text();
        if (res.status === 404) {
          throw new AiConfigurationError('AI_MODEL_UNAVAILABLE', `Model '${req.modelId}' is unavailable on this provider (${res.status}). Choose another model.`);
        }
        throw new Error(`OpenAI-compatible API error (${res.status}): ${err.slice(0, 300)}`);
      }
      data = await res.json();
    } catch (e) {
      if (deadline?.timedOut()) throw new Error(`The model did not answer within ${seconds(req.timeoutMs)} s.`);
      throw e;
    } finally {
      deadline?.done();
    }

    const text: string | undefined = data.choices?.[0]?.message?.content;
    if (!text) throw new Error('Empty response from OpenAI-compatible model.');
    return data.choices?.[0]?.finish_reason === 'length' ? { text, truncated: 'length' } : { text };
  }
}

// ── Anthropic adapter (Claude's own Messages API, streamed) ───────────────────
export class AnthropicRequestAdapter implements AiModelRuntime {
  readonly providerType = 'openai-compatible' as const;
  private readonly runtime: ProviderRuntime;
  constructor(runtime: ProviderRuntime) {
    this.runtime = runtime;
  }

  async generate(req: ModelRequest): Promise<ModelResponse> {
    if (!req.modelId) throw new AiConfigurationError('AI_MODEL_NOT_CONFIGURED', 'No model selected for the active extraction provider.');
    const base = (this.runtime.baseUrl || 'https://api.anthropic.com/v1').trim().replace(/\/+$/, '');
    const url = /\/v1$/i.test(base) ? `${base}/messages` : `${base}/v1/messages`;
    const content: unknown[] = [{ type: 'text', text: req.prompt }];
    for (const im of requestImages(req)) {
      if (req.images?.length && im.label) content.push({ type: 'text', text: im.label });
      if (!CLAUDE_IMAGE_TYPES.includes(im.mimeType)) {
        throw new Error(`Claude reads PNG, JPEG, GIF or WebP pictures, not ${im.mimeType}.`);
      }
      content.push({ type: 'image', source: { type: 'base64', media_type: im.mimeType, data: im.base64 } });
    }
    const deadline = deadlineSignal(req.signal, req.timeoutMs);
    const out: ClaudeStreamOut = { text: '', stopReason: '' };
    const send = (maxTokens: number) => fetch(url, {
      method: 'POST',
      headers: {
        'x-api-key': this.runtime.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'content-type': 'application/json',
        ...(this.runtime.headers ?? {}),
      },
      signal: deadline.signal,
      body: JSON.stringify({
        model: req.modelId,
        max_tokens: maxTokens,
        stream: true,
        messages: [{ role: 'user', content }],
      }),
    });
    const failure = async (res: Response) => {
      const raw = await res.text().catch(() => '');
      let message = raw;
      try { message = JSON.parse(raw)?.error?.message || raw; } catch { /* keep the raw text */ }
      return String(message);
    };
    try {
      const wanted = req.maxTokens ?? DEFAULT_MAX_TOKENS;
      let res = await send(wanted);
      if (!res.ok) {
        let message = await failure(res);
        // An older model with a shorter answer limit is asked again within it.
        if (res.status === 400 && /max_tokens/i.test(message) && wanted > CLAUDE_SAFE_MAX_TOKENS) {
          res = await send(CLAUDE_SAFE_MAX_TOKENS);
          message = res.ok ? '' : await failure(res);
        }
        if (!res.ok) {
          if (res.status === 404) {
            throw new AiConfigurationError('AI_MODEL_UNAVAILABLE', `Model '${req.modelId}' is unavailable on this provider (${res.status}). Choose another model.`);
          }
          throw new Error(`Claude API error (${res.status}): ${message.slice(0, 300)}`);
        }
      }
      await readClaudeStream(res, out);
    } catch (e) {
      // The time limit came first: what Claude had written is kept.
      if (deadline.timedOut() && out.text) return { text: out.text, truncated: 'time' };
      if (deadline.timedOut()) throw new Error(`Claude did not answer within ${seconds(req.timeoutMs)} s.`);
      throw e;
    } finally {
      deadline.done();
    }
    if (!out.text) throw new Error(out.stopReason === 'refusal' ? 'Claude declined to answer.' : 'Empty response from Claude.');
    return out.stopReason === 'max_tokens' ? { text: out.text, truncated: 'length' } : { text: out.text };
  }
}

interface ClaudeStreamOut { text: string; stopReason: string }

/** Reads Claude's answer into `out` as it streams in (server-sent events), so a cut-off answer keeps what came. */
export async function readClaudeStream(res: Response, out: ClaudeStreamOut): Promise<void> {
  if (!/event-stream/i.test(res.headers?.get?.('content-type') ?? '') || !res.body) {
    // A whole message (not streamed).
    const data = await res.json();
    out.text = (data?.content ?? []).filter((b: any) => b?.type === 'text').map((b: any) => b.text ?? '').join('');
    out.stopReason = data?.stop_reason ?? '';
    return;
  }
  const handle = (block: string) => {
    const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    if (!data) return;
    let ev: any;
    try { ev = JSON.parse(data); } catch { return; }
    if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') out.text += ev.delta.text ?? '';
    else if (ev?.type === 'message_delta' && ev.delta?.stop_reason) out.stopReason = ev.delta.stop_reason;
    else if (ev?.type === 'error') throw new Error(`Claude API error: ${ev.error?.message ?? 'the answer stopped'}`);
  };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let cut: number;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      handle(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
    }
  }
  if (buffer.trim()) handle(buffer);
}

export function createModelRuntime(runtime: ProviderRuntime): AiModelRuntime {
  if (runtime.providerType === 'gemini') return new GeminiRequestAdapter(runtime);
  return isAnthropicApi(runtime.baseUrl)
    ? new AnthropicRequestAdapter(runtime)
    : new OpenAiCompatibleRequestAdapter(runtime);
}

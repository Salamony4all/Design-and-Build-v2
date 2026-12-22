// apps/design-build-editor/src/features/sculta/booth-ai-provider.ts
// Shared, thin, Vercel-safe AI provider credential resolver & multimodal caller
// used by `/api/models/booth/generate` and `/api/models/booth/stage`.

import { getApiKey, getProvider, loadRegistry } from 'design-build-provider-registry';
import type { RequestProvider } from '../providers/request-provider';

const SERVER_SENTINEL = '__SERVER_RESOLVED_FROM_ENV__';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';

export const VALID_SCULTA_CALL_RE =
  /\b(box|cyl|cylinder|pipe|hollow_cyl|cone|frustum|sphere|torus|extrude2d|loft|sheet|revolve|tube|arc_tube|sweep|bezier|nurbs|bspline|text3d|text|inst|instance)\s*\(/;

export interface ResolvedBoothAiProvider {
  providerType: 'gemini' | 'openai-compatible';
  apiKey: string;
  baseUrl?: string;
  modelId?: string;
  modelCandidates?: string[];
  headers?: Record<string, string>;
}

export interface InlineImage {
  mimeType: string;
  base64: string;
}

function envGeminiKey(): string {
  return (
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    ''
  );
}

export function parseDataImageUrl(dataUrl?: string): InlineImage | null {
  if (!dataUrl) return null;
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  return {
    mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(),
    base64: m[2].replace(/\s+/g, ''),
  };
}

export function stripCodeFences(raw: string): string {
  const fenced = raw.match(/```(?:sculta|python|dsl|pipe|json|text)?\s*\n([\s\S]*?)```/i);
  const body = (fenced ? fenced[1]! : raw).trim();
  return body.replace(/^```[a-z0-9_-]*\s*/i, '').replace(/```\s*$/i, '').trim();
}

function stripJsonCommentsAndTrailingCommas(jsonText: string): string {
  // Walk string-safely to strip // line comments and /* block comments */ outside string literals
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i]!;
    const next = jsonText[i + 1];
    if (inStr) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < jsonText.length && jsonText[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < jsonText.length && !(jsonText[i] === '*' && jsonText[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  // Remove trailing commas before } or ]
  return out.replace(/,\s*([}\]])/g, '$1');
}

export function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = stripCodeFences(raw);
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  const slice = cleaned.slice(s, e + 1);
  for (const candidate of [slice, stripJsonCommentsAndTrailingCommas(slice)]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // try next cleanup pass
    }
  }
  return null;
}

/**
 * Resolves active AI credentials in the same priority order as `/api/render`:
 *   1. Browser-supplied `x-db-provider` key
 *   2. Local server `design-build-provider-registry` (`.data/provider-registry.json`)
 *   3. Server environment variables (`GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` / `GOOGLE_API_KEY`)
 */
export function resolveBoothAiProvider(fromBrowser: RequestProvider | null): ResolvedBoothAiProvider | null {
  if (fromBrowser?.apiKey && fromBrowser.apiKey !== SERVER_SENTINEL) {
    return {
      providerType: fromBrowser.providerType,
      apiKey: fromBrowser.apiKey,
      baseUrl: fromBrowser.baseUrl,
      modelId: fromBrowser.modelId,
      modelCandidates: fromBrowser.modelCandidates,
      headers: fromBrowser.headers,
    };
  }

  try {
    const state = loadRegistry();
    const preferredIds = [
      fromBrowser?.providerId,
      state.activeExtractionModel?.providerId,
      state.activeChatModel?.providerId,
      state.activeRenderProvider?.providerId,
      ...state.providers.map((p) => p.id),
    ].filter((id): id is string => Boolean(id));

    for (const id of [...new Set(preferredIds)]) {
      const p = getProvider(state, id);
      if (!p || !p.enabled) continue;
      const stored = getApiKey(state, id);
      const apiKey = stored === SERVER_SENTINEL ? envGeminiKey() : stored?.trim() ?? '';
      if (!apiKey) continue;
      const modelFromState =
        state.activeExtractionModel?.providerId === id
          ? state.activeExtractionModel.modelId
          : state.activeChatModel?.providerId === id
            ? state.activeChatModel.modelId
            : undefined;
      return {
        providerType: p.providerType === 'openai-compatible' ? 'openai-compatible' : 'gemini',
        apiKey,
        baseUrl: p.baseUrl,
        modelId: fromBrowser?.modelId ?? modelFromState,
        modelCandidates: fromBrowser?.modelCandidates,
        headers: fromBrowser?.headers,
      };
    }
  } catch {
    // Stateless serverless host without local .data registry
  }

  const envKey = envGeminiKey();
  if (envKey) {
    return {
      providerType: 'gemini',
      apiKey: envKey,
      modelId: fromBrowser?.modelId,
      modelCandidates: fromBrowser?.modelCandidates,
    };
  }

  return null;
}

async function callGeminiOnce(
  apiKey: string,
  baseUrl: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  images: InlineImage[],
  opts: {
    jsonMode?: boolean;
    withThinking?: boolean;
    thinkingBudget?: number;
    maxOutputTokens?: number;
    temperature?: number;
    timeoutMs?: number;
  },
): Promise<{ ok: boolean; status: number; text?: string; errorText?: string }> {
  const parts: Record<string, unknown>[] = [{ text: userPrompt }];
  for (const img of images) {
    parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
  }

  const generationConfig: Record<string, unknown> = {
    temperature: opts.temperature ?? (opts.jsonMode ? 0.1 : 0.2),
    maxOutputTokens: opts.maxOutputTokens ?? 4096,
    ...(opts.jsonMode ? { responseMimeType: 'application/json' } : {}),
  };
  if (
    opts.withThinking &&
    /gemini-2\.5|gemini-3|gemini-4|helium|hydrogen|neon|carbon/i.test(model) &&
    (opts.thinkingBudget ?? 0) > 0
  ) {
    generationConfig.thinkingConfig = { thinkingBudget: opts.thinkingBudget };
  }

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig,
    }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    return { ok: false, status: res.status, errorText: errBody.slice(0, 260) || `HTTP ${res.status}` };
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  };
  const text = data.candidates?.[0]?.content?.parts
    ?.filter((p) => !p.thought)
    .map((p) => p.text ?? '')
    .join('')
    .trim();
  return text
    ? { ok: true, status: 200, text }
    : { ok: false, status: 502, errorText: 'Empty response from Gemini' };
}

export async function callBoothAi(
  resolved: ResolvedBoothAiProvider,
  systemPrompt: string,
  userPrompt: string,
  images: InlineImage[],
  opts: {
    jsonMode?: boolean;
    thinkingBudget?: number;
    maxOutputTokens?: number;
    temperature?: number;
    timeoutMs?: number;
    preferredModel?: string | null;
    requireScultaCode?: boolean;
    onStatus?: (message: string) => void;
  } = {},
): Promise<{ text: string | null; modelUsed: string | null; error?: string }> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const maxOutputTokens = opts.maxOutputTokens ?? 4096;

  if (resolved.providerType === 'openai-compatible' && resolved.baseUrl) {
    const model =
      opts.preferredModel ||
      (resolved.modelId && !/^auto(matic)?$/i.test(resolved.modelId) ? resolved.modelId : 'gpt-4o-mini');
    const content: unknown[] = [{ type: 'text', text: userPrompt }];
    for (const img of images) {
      content.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } });
    }
    const res = await fetch(`${resolved.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resolved.apiKey}`,
        ...(resolved.headers ?? {}),
      },
      body: JSON.stringify({
        model,
        temperature: opts.temperature ?? (opts.jsonMode ? 0.1 : 0.2),
        max_tokens: maxOutputTokens,
        ...(opts.jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { text: null, modelUsed: model, error: `OpenAI-compatible error (${res.status}): ${txt.slice(0, 200)}` };
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = data.choices?.[0]?.message?.content?.trim() ?? '';
    const cleaned = opts.jsonMode ? raw : stripCodeFences(raw);
    if (!cleaned) return { text: null, modelUsed: model, error: 'AI returned empty output.' };
    if (opts.requireScultaCode && !VALID_SCULTA_CALL_RE.test(cleaned)) {
      return { text: null, modelUsed: model, error: 'AI returned non-Sculta output.' };
    }
    return { text: cleaned, modelUsed: model };
  }

  const geminiBase = resolved.baseUrl || DEFAULT_GEMINI_BASE;
  const isUsableGeminiModel = (m?: string | null): m is string => {
    const id = (m ?? '').trim();
    if (!id || /^auto(matic)?$/i.test(id)) return false;
    if (/^gemini-(?:1\.|2\.0-flash)/i.test(id)) return false;
    if (/(embedding|aqa|tts|audio|live|transcribe|veo-|imagen-|robotics|deep-research)/i.test(id)) return false;
    return true;
  };

  // Rank discovered backup candidates so strong reasoning models (helium/hydrogen/pro/3.x) precede lightweight flash fallbacks
  const scoreBackupModel = (id: string): number => {
    const l = id.toLowerCase();
    const ver = Number(l.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);
    const frontier = /helium|hydrogen|neon|carbon/i.test(l) ? 20 : 0;
    const pro = /\bpro\b/i.test(l) ? 8 : /\bflash\b/i.test(l) ? 3 : 1;
    const litePenalty = /lite/i.test(l) ? -5 : 0;
    return ver * 10 + frontier + pro + litePenalty;
  };

  const rankedDiscovered = (resolved.modelCandidates ?? [])
    .filter(isUsableGeminiModel)
    .map((m) => m.trim())
    .sort((a, b) => scoreBackupModel(b) - scoreBackupModel(a) || a.localeCompare(b))
    .slice(0, 5);

  // ALWAYS honor the user's selected AI Studio model FIRST, then ranked live discovered models,
  // then strong spatial CAD fallbacks (gemini-2.5-pro BEFORE gemini-2.5-flash; NEVER retired gemini-2.0-flash!)
  const rawCandidates = [
    ...(isUsableGeminiModel(opts.preferredModel) ? [opts.preferredModel.trim()] : []),
    ...(isUsableGeminiModel(resolved.modelId) ? [resolved.modelId.trim()] : []),
    ...rankedDiscovered,
    'gemini-2.5-pro',
    'gemini-3.8-flash',
    'gemini-2.5-flash',
  ];
  const candidates = rawCandidates.filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx).slice(0, 6);

  let lastErr = '';
  for (let ci = 0; ci < candidates.length; ci++) {
    const model = candidates[ci]!;
    if (ci > 0) {
      opts.onStatus?.(`${candidates[ci - 1]} busy — trying ${model}…`);
    }
    try {
      const invoke = async (withThinking: boolean) =>
        callGeminiOnce(resolved.apiKey, geminiBase, model, systemPrompt, userPrompt, images, {
          jsonMode: opts.jsonMode,
          withThinking,
          thinkingBudget: withThinking ? (opts.thinkingBudget ?? 512) : 0,
          maxOutputTokens,
          temperature: opts.temperature,
          timeoutMs,
        });

      let resp = await invoke((opts.thinkingBudget ?? 0) > 0);
      const isBillingCap = resp.status === 429 && /spending cap|billing|monthly spend/i.test(resp.errorText ?? '');
      // Retry primary/current model once after short backoff on transient 503 UNAVAILABLE / rate-limit 429 (never on billing cap)
      if (!resp.ok && !isBillingCap && (resp.status === 503 || resp.status === 429)) {
        opts.onStatus?.(`${model} busy (${resp.status}) — retrying once…`);
        await new Promise((r) => setTimeout(r, 1400));
        resp = await invoke((opts.thinkingBudget ?? 0) > 0);
      }
      if (!resp.ok && resp.status === 400 && /thinking|responseMimeType|json/i.test(resp.errorText ?? '')) {
        resp = await invoke(false);
      }
      if (resp.ok && resp.text) {
        const cleaned = opts.jsonMode ? resp.text : stripCodeFences(resp.text);
        if (opts.jsonMode && !extractJsonObject(cleaned)) {
          lastErr = `${model}: returned truncated/invalid JSON (${cleaned.slice(0, 120).replace(/\s+/g, ' ')})`;
          console.warn('[Booth AI] Gemini invalid JSON:', lastErr);
          continue;
        }
        if (!opts.requireScultaCode || VALID_SCULTA_CALL_RE.test(cleaned)) {
          return { text: cleaned, modelUsed: model };
        }
        lastErr = `${model}: returned non-Sculta output`;
      } else {
        lastErr = `${model}: ${resp.errorText || `HTTP ${resp.status}`}`;
        console.warn('[Booth AI] Gemini candidate failed:', lastErr);
        if (resp.status === 401 || resp.status === 403 || isBillingCap) break;
      }
    } catch (err) {
      lastErr = `${model}: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[Booth AI] Gemini candidate error:', lastErr);
    }
  }

  return { text: null, modelUsed: null, error: lastErr || 'All AI model candidates failed.' };
}

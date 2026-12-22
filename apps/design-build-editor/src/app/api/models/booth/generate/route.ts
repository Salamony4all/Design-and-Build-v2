// apps/design-build-editor/src/app/api/models/booth/generate/route.ts
// Thin, Vercel-safe Vision-AI endpoint that analyzes an uploaded booth photo
// (and optional design brief + live scene scale/selected wall context) to emit
// a strict, Zod-validated `BoothSpec` JSON driving both Pascal and Sculta CAD.
// NEVER silently falls back to a hardcoded mock booth on AI failure.

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getApiKey, getProvider, loadRegistry } from 'design-build-provider-registry';
import { readRequestProvider, type RequestProvider } from '../../../../../features/providers/request-provider';
import {
  BoothSpecSchema,
  compileBoothSpecToPascalExtraction,
  parseAndNormalizeBoothSpec,
  type BoothSpec,
} from '../../../../../features/sculta/booth-spec';
import { BOOTH_VISION_SYSTEM_PROMPT } from '../../../../../features/sculta/booth-prompt';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SceneAnchorContextSchema = z
  .object({
    mode: z.enum(['picked-point', 'selected-wall', 'open-floor']).optional(),
    ceilingHeightMm: z.number().finite().min(2400).max(6500).optional(),
    selectedWallLengthMm: z.number().finite().min(1500).max(30000).optional(),
    selectedWallHeightMm: z.number().finite().min(2200).max(6500).optional(),
    availableFloorMm: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    paletteHints: z.array(z.string().max(80)).max(8).optional(),
  })
  .optional();

const RequestBodySchema = z.object({
  prompt: z.string().max(4000).optional(),
  referenceImageDataUrl: z
    .string()
    .max(3_800_000)
    .regex(/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i)
    .optional(),
  currentSpec: z.unknown().optional(),
  sceneAnchor: SceneAnchorContextSchema,
});

function parseDataImageUrl(dataUrl?: string): { mimeType: string; base64: string } | null {
  if (!dataUrl) return null;
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  return {
    mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(),
    base64: m[2].replace(/\s+/g, ''),
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(s, e + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const SERVER_SENTINEL = '__SERVER_RESOLVED_FROM_ENV__';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';

function envGeminiKey(): string {
  return (
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    ''
  );
}

interface ResolvedBoothProvider {
  providerType: 'gemini' | 'openai-compatible';
  apiKey: string;
  baseUrl?: string;
  modelId?: string;
  modelCandidates?: string[];
  headers?: Record<string, string>;
}

/**
 * Resolves the active AI credentials in the same priority order as `/api/render`
 * and `/api/extraction/ai`:
 *   1. Browser-supplied `x-db-provider` key (Vercel / browser localStorage)
 *   2. Local server `design-build-provider-registry` (`.data/provider-registry.json`)
 *   3. Server env vars (`GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` / `GOOGLE_API_KEY`)
 */
function resolveBoothProvider(fromBrowser: RequestProvider | null): ResolvedBoothProvider | null {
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
    // Read-only / stateless serverless host without local .data registry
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

async function callGeminiBoothOnce(
  apiKey: string,
  baseUrl: string,
  model: string,
  userPrompt: string,
  img: { mimeType: string; base64: string } | null,
  withThinking: boolean,
): Promise<{ ok: boolean; status: number; raw?: string; errorText?: string }> {
  const parts: Record<string, unknown>[] = [{ text: userPrompt }];
  if (img) parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });

  const generationConfig: Record<string, unknown> = {
    temperature: 0.15,
    maxOutputTokens: 8192,
    responseMimeType: 'application/json',
  };
  if (withThinking && /gemini-2\.5|gemini-3/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 1024 };
  }

  const endpoint = `${baseUrl.replace(/\/+$/, '')}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: BOOTH_VISION_SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts }],
      generationConfig,
    }),
    signal: AbortSignal.timeout(45_000),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    return { ok: false, status: res.status, errorText: errBody.slice(0, 260) || `HTTP ${res.status}` };
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const raw = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
  return raw ? { ok: true, status: 200, raw } : { ok: false, status: 502, errorText: 'Empty response from Gemini' };
}

async function callAiForBoothJson(
  fromBrowser: RequestProvider | null,
  userPrompt: string,
  img: { mimeType: string; base64: string } | null,
): Promise<{ raw: string | null; modelUsed: string | null; error?: string }> {
  const resolved = resolveBoothProvider(fromBrowser);
  if (!resolved) {
    return {
      raw: null,
      modelUsed: null,
      error: 'No AI API key configured. Open AI Studio (top right) and add your Gemini or OpenAI API key.',
    };
  }

  if (resolved.providerType === 'openai-compatible' && resolved.baseUrl) {
    const model =
      resolved.modelId && !/^auto(matic)?$/i.test(resolved.modelId) ? resolved.modelId : 'gpt-4o-mini';
    const content: unknown[] = [{ type: 'text', text: userPrompt }];
    if (img) {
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
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: BOOTH_VISION_SYSTEM_PROMPT },
          { role: 'user', content },
        ],
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { raw: null, modelUsed: model, error: `OpenAI-compatible error (${res.status}): ${txt.slice(0, 200)}` };
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content?.trim();
    return text
      ? { raw: text, modelUsed: model }
      : { raw: null, modelUsed: model, error: 'AI provider returned empty JSON output.' };
  }

  const geminiBase = resolved.baseUrl || DEFAULT_GEMINI_BASE;
  const rawCandidates = [
    'gemini-2.5-flash',
    ...(resolved.modelId && !/^auto(matic)?$/i.test(resolved.modelId) ? [resolved.modelId] : []),
    ...(resolved.modelCandidates ?? []).filter((m) => m && !/^auto(matic)?$/i.test(m)),
    'gemini-2.0-flash',
  ];
  const candidates = rawCandidates.filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

  let lastErr = '';
  for (const model of candidates) {
    try {
      let resp = await callGeminiBoothOnce(resolved.apiKey, geminiBase, model, userPrompt, img, true);
      if (!resp.ok && resp.status === 400 && /thinking|responseMimeType/i.test(resp.errorText ?? '')) {
        resp = await callGeminiBoothOnce(resolved.apiKey, geminiBase, model, userPrompt, img, false);
      }
      if (resp.ok && resp.raw) {
        return { raw: resp.raw, modelUsed: model };
      }
      lastErr = `${model}: ${resp.errorText || `HTTP ${resp.status}`}`;
      console.warn('[Booth Generate] Gemini candidate failed:', lastErr);
      if (resp.status === 401 || resp.status === 403) break;
    } catch (err) {
      lastErr = `${model}: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[Booth Generate] Gemini candidate error:', lastErr);
    }
  }

  return { raw: null, modelUsed: null, error: lastErr || 'All AI model candidates failed.' };
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.json().catch(() => null);
    const parsedReq = RequestBodySchema.safeParse(rawBody);
    if (!parsedReq.success) {
      return NextResponse.json(
        { ok: false, error: 'Invalid booth generation request.', issues: parsedReq.error.issues.slice(0, 4) },
        { status: 400 },
      );
    }

    const prompt = (parsedReq.data.prompt ?? '').trim();
    const img = parseDataImageUrl(parsedReq.data.referenceImageDataUrl);
    let currentSpec: BoothSpec | null = null;
    if (parsedReq.data.currentSpec) {
      const checked = BoothSpecSchema.safeParse(parsedReq.data.currentSpec);
      if (checked.success) currentSpec = parseAndNormalizeBoothSpec(checked.data);
    }

    if (!prompt && !img && !currentSpec) {
      return NextResponse.json(
        { ok: false, error: 'Upload a booth reference image or enter a design description.' },
        { status: 400 },
      );
    }

    const anchor = parsedReq.data.sceneAnchor;
    const contextLines: string[] = [];
    if (anchor?.selectedWallLengthMm) {
      contextLines.push(
        `HOST CONTEXT: Mounting flush against an existing interior wall (${Math.round(anchor.selectedWallLengthMm)} mm long × ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)} mm tall). Fit booth width <= ${Math.round(anchor.selectedWallLengthMm)} mm and height <= ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)} mm.`,
      );
    } else if (anchor?.mode === 'picked-point') {
      contextLines.push(
        'HOST CONTEXT: Freestanding open exhibition site / plaza point picked by user. Use the true architectural height visible in the photo (up to 6000 mm for double-height hanging trade-show signage rings, or 2800..3800 mm for single-story pavilions).',
      );
    } else if (anchor?.availableFloorMm || anchor?.ceilingHeightMm) {
      const [fw, fd] = anchor.availableFloorMm ?? [10000, 8000];
      contextLines.push(
        `HOST CONTEXT: Open exhibition floor (${Math.round(fw)} × ${Math.round(fd)} mm). Size booth proportionally to what is actually shown in the photo.`,
      );
    }
    if (anchor?.paletteHints?.length) {
      contextLines.push(`EXISTING SITE PALETTE: ${anchor.paletteHints.join(', ')}`);
    }

    const userMessage = [
      img
        ? 'REFERENCE PHOTO ATTACHED: First fill observedArchitecture honestly (roofType, hasSolidRoof, hasFloorPlinth, visibleLayers). Then compose ONLY the physical elements actually visible in the photo using our 9 universal cad-module primitives (hanging-ring, extruded-slab, partition-panel, post-and-beam, shelf-rack, counter-kiosk, linear-array, sculpted-monolith, light-feature), plus structure-addon or wall-feature only if appropriate. Sample true colors from the photo.'
        : '',
      prompt
        ? `USER BRIEF: ${prompt}`
        : 'USER BRIEF: Faithfully reconstruct the exact booth architecture shown in the attached photo using universal deterministic CAD primitives.',
      ...contextLines,
      currentSpec
        ? `CURRENT_BOOTH_JSON (apply requested edits while preserving unaffected fields):\n${JSON.stringify(currentSpec)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const provider = readRequestProvider(req);
    const aiRes = await callAiForBoothJson(provider, userMessage, img);
    if (!aiRes.raw) {
      const missingKey = /No AI API key configured/i.test(aiRes.error ?? '');
      return NextResponse.json(
        {
          ok: false,
          error: aiRes.error || 'AI could not analyze the booth photo. Please verify your API key in AI Studio.',
        },
        { status: missingKey ? 400 : 502 },
      );
    }

    const obj = extractJsonObject(aiRes.raw);
    if (!obj) {
      return NextResponse.json(
        { ok: false, error: `AI (${aiRes.modelUsed ?? 'model'}) returned non-JSON output. Please retry.` },
        { status: 502 },
      );
    }

    let spec: BoothSpec;
    try {
      spec = parseAndNormalizeBoothSpec(obj);
    } catch (schemaErr) {
      return NextResponse.json(
        {
          ok: false,
          error: `AI JSON did not match BoothSpec schema: ${schemaErr instanceof Error ? schemaErr.message : 'validation error'}`,
        },
        { status: 422 },
      );
    }

    const { extraction, normalizationNotes } = compileBoothSpecToPascalExtraction(spec);

    const moduleSummary = spec.sculta
      .map((s) =>
        s.kind === 'cad-module'
          ? s.primitive.kind
          : s.kind === 'floor-unit'
            ? s.spec.modules.map((m) => m.kind).join('+')
            : s.kind === 'structure-addon'
              ? s.structureKind
              : 'wall-feature',
      )
      .join(', ');
    console.info(
      `[Booth Generate] ${aiRes.modelUsed} -> "${spec.title}" (${spec.footprintMm.width}x${spec.footprintMm.depth}x${spec.footprintMm.height}mm, ${spec.boothType}, roof=${spec.observedArchitecture?.roofType ?? 'unspecified'}, ${spec.sculta.length} Sculta: [${moduleSummary}])`,
    );

    return NextResponse.json({
      ok: true,
      engine: 'ai-json',
      modelUsed: aiRes.modelUsed,
      spec,
      summary: {
        footprintMm: spec.footprintMm,
        boothType: spec.boothType,
        wallCount: extraction.walls.length,
        doorCount: extraction.doors.length,
        furnitureCount: extraction.furniture.length,
        scultaCount: spec.sculta.length,
      },
      warnings: normalizationNotes,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Booth generation failed.' },
      { status: 500 },
    );
  }
}

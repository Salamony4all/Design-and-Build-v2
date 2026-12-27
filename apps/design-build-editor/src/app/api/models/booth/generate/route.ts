// apps/design-build-editor/src/app/api/models/booth/generate/route.ts
// Thin, Vercel-safe Free Sculta-Direct Vision-AI CAD generator.
//
// Pipeline (ZERO rigid booth JSON middleman schema, ZERO mocks):
//   1. Vision AI writes native Sculta-Pipe v0.4.6 CAD directly from the photo + brief
//      (building its own clay-modeled/curved walls, roofs, hanging rings, counters,
//      shelving, lighting, arches, and 3D signage).
//   2. Compiles live through the isolated GPLv3 Sculta v0.4.6 worker (`SCULTA_WORKER_URL`)
//      with up to 2 automatic compile-repair rounds if Sculta reports any eval error.
//   3. Runs 1 closed-loop visual critique pass (when a reference photo is attached)
//      showing Gemini BOTH the reference photo AND Sculta's 4-view quad PNG render
//      + lint findings, accepting the upgrade under a strict monotonic safety gate.

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getApiKey, getProvider, loadRegistry } from 'design-build-provider-registry';
import { readRequestProvider, type RequestProvider } from '../../../../../features/providers/request-provider';
import { compileScultaServerRequest, ScultaScriptRejected } from '../../../../../features/sculta/compile-sculta-server';
import {
  FREE_SCULTA_REPAIR_PROMPT,
  FREE_SCULTA_SYSTEM_PROMPT,
  FREE_SCULTA_VISUAL_CRITIQUE_PROMPT,
} from '../../../../../features/sculta/booth-prompt';
import type { ScultaCompiledAssemblyResult } from '../../../../../features/sculta/sculta-templates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SceneAnchorContextSchema = z
  .object({
    mode: z.enum(['picked-point', 'selected-wall', 'open-floor']).optional(),
    ceilingHeightMm: z.number().finite().min(2000).max(8000).optional(),
    selectedWallLengthMm: z.number().finite().min(1000).max(30000).optional(),
    selectedWallHeightMm: z.number().finite().min(2000).max(8000).optional(),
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
  currentScript: z.string().max(65_536).optional(),
  currentPreviewPngBase64: z.string().max(2_000_000).optional(),
  sceneAnchor: SceneAnchorContextSchema,
  enableVisualCritique: z.boolean().optional(),
});

const SERVER_SENTINEL = '__SERVER_RESOLVED_FROM_ENV__';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';
const VALID_SCULTA_CALL_RE =
  /\b(box|cyl|pipe|cone|sphere|torus|extrude2d|loft|sheet|revolve|tube|arc_tube|sweep|text3d)\s*\(/;

function envGeminiKey(): string {
  return (
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    ''
  );
}

interface ResolvedProvider {
  providerType: 'gemini' | 'openai-compatible';
  apiKey: string;
  baseUrl?: string;
  modelId?: string;
  modelCandidates?: string[];
  headers?: Record<string, string>;
}

interface InlineImage {
  mimeType: string;
  base64: string;
}

function parseDataImageUrl(dataUrl?: string): InlineImage | null {
  if (!dataUrl) return null;
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) return null;
  return {
    mimeType: m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase(),
    base64: m[2].replace(/\s+/g, ''),
  };
}

function stripScultaCodeFences(raw: string): string {
  const fenced = raw.match(/```(?:sculta|python|dsl|pipe|text)?\s*\n([\s\S]*?)```/i);
  const body = (fenced ? fenced[1]! : raw).trim();
  return body.replace(/^```[a-z0-9_-]*\s*/i, '').replace(/```\s*$/i, '').trim();
}

function extractTitleFromScript(script: string, fallback = 'AI Sculpted Booth'): string {
  const m = script.match(/#\s*@assembly[^\n]*\btitle\s*=\s*([^|\r\n]+)/i);
  if (m && m[1]?.trim()) return m[1].trim().slice(0, 80);
  const c = script.match(/^#\s*(?!@)([^\r\n]{4,64})/m);
  if (c && c[1]?.trim()) return c[1].trim().slice(0, 80);
  return fallback;
}

function resolveBoothProvider(fromBrowser: RequestProvider | null): ResolvedProvider | null {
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
    // Stateless serverless host without .data registry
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

async function callGeminiTextOnce(
  apiKey: string,
  baseUrl: string,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  images: InlineImage[],
  withThinking: boolean,
  thinkingBudget: number,
  timeoutMs = 35_000,
): Promise<{ ok: boolean; status: number; text?: string; errorText?: string }> {
  const parts: Record<string, unknown>[] = [{ text: userPrompt }];
  for (const img of images) {
    parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });
  }

  const generationConfig: Record<string, unknown> = {
    temperature: 0.2,
    maxOutputTokens: 8192,
  };
  if (withThinking && /gemini-2\.5|gemini-3/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget };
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
    signal: AbortSignal.timeout(timeoutMs),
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

async function callAiForScultaScript(
  resolved: ResolvedProvider,
  systemPrompt: string,
  userPrompt: string,
  images: InlineImage[],
  opts: { thinkingBudget?: number; timeoutMs?: number; preferredModel?: string | null } = {},
): Promise<{ script: string | null; modelUsed: string | null; error?: string }> {
  const timeoutMs = opts.timeoutMs ?? 35_000;
  const thinkingBudget = opts.thinkingBudget ?? 1024;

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
        temperature: 0.2,
        max_tokens: 6144,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { script: null, modelUsed: model, error: `OpenAI-compatible error (${res.status}): ${txt.slice(0, 200)}` };
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = data.choices?.[0]?.message?.content?.trim();
    const cleaned = raw ? stripScultaCodeFences(raw) : '';
    return cleaned && VALID_SCULTA_CALL_RE.test(cleaned)
      ? { script: cleaned, modelUsed: model }
      : { script: null, modelUsed: model, error: 'AI returned non-Sculta output.' };
  }

  const geminiBase = resolved.baseUrl || DEFAULT_GEMINI_BASE;
  const rawCandidates = [
    ...(opts.preferredModel ? [opts.preferredModel] : []),
    'gemini-2.5-flash',
    ...(resolved.modelId && !/^auto(matic)?$/i.test(resolved.modelId) ? [resolved.modelId] : []),
    ...(resolved.modelCandidates ?? []).filter((m) => m && !/^auto(matic)?$/i.test(m)),
    'gemini-2.0-flash',
  ];
  const candidates = rawCandidates.filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

  let lastErr = '';
  for (const model of candidates) {
    try {
      let resp = await callGeminiTextOnce(
        resolved.apiKey,
        geminiBase,
        model,
        systemPrompt,
        userPrompt,
        images,
        true,
        thinkingBudget,
        timeoutMs,
      );
      if (!resp.ok && resp.status === 400 && /thinking/i.test(resp.errorText ?? '')) {
        resp = await callGeminiTextOnce(
          resolved.apiKey,
          geminiBase,
          model,
          systemPrompt,
          userPrompt,
          images,
          false,
          0,
          timeoutMs,
        );
      }
      if (resp.ok && resp.text) {
        const cleaned = stripScultaCodeFences(resp.text);
        if (cleaned && VALID_SCULTA_CALL_RE.test(cleaned)) {
          return { script: cleaned, modelUsed: model };
        }
        lastErr = `${model}: returned non-Sculta response`;
      } else {
        lastErr = `${model}: ${resp.errorText || `HTTP ${resp.status}`}`;
        console.warn('[Free Sculta Booth] Gemini candidate failed:', lastErr);
        if (resp.status === 401 || resp.status === 403) break;
      }
    } catch (err) {
      lastErr = `${model}: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[Free Sculta Booth] Gemini candidate error:', lastErr);
    }
  }

  return { script: null, modelUsed: null, error: lastErr || 'All AI model candidates failed.' };
}

async function compileLiveScultaScript(
  script: string,
  name: string,
): Promise<{
  ok: boolean;
  result?: ScultaCompiledAssemblyResult & { workerError?: string };
  error?: string;
}> {
  if (!script.trim() || script.length > 65_000) {
    return { ok: false, error: 'Script is empty or exceeds 65,000 characters.' };
  }
  const compiled = await compileScultaServerRequest({
    assemblyId: `booth_${Date.now().toString(36)}`,
    name,
    category: 'booth',
    script,
    includeStep: true,
    includeSvg: true,
    includePng: true,
    pngView: 'quad',
    pngSize: 512,
  }).catch((err: unknown) => {
    if (err instanceof ScultaScriptRejected) return err;
    throw err;
  });
  if (compiled instanceof ScultaScriptRejected) return { ok: false, error: compiled.message };

  if (compiled.engine !== 'sculta-worker' || !compiled.ok || !compiled.glbBase64 || compiled.manifest.parts.length === 0) {
    return {
      ok: false,
      error: compiled.workerError || 'Sculta worker failed to evaluate the script.',
    };
  }
  return { ok: true, result: compiled };
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();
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
    const refImg = parseDataImageUrl(parsedReq.data.referenceImageDataUrl);
    const currentScript = parsedReq.data.currentScript?.trim() || '';
    const currentPreviewPng = parsedReq.data.currentPreviewPngBase64?.trim() || '';

    if (!prompt && !refImg && !currentScript) {
      return NextResponse.json(
        { ok: false, error: 'Upload a reference photo or describe the booth / structure to build.' },
        { status: 400 },
      );
    }

    const fromBrowser = readRequestProvider(req);
    const resolved = resolveBoothProvider(fromBrowser);
    if (!resolved) {
      return NextResponse.json(
        {
          ok: false,
          error: 'No AI API key configured. Open AI Studio (top right) and add your Gemini or OpenAI API key.',
        },
        { status: 400 },
      );
    }

    const anchor = parsedReq.data.sceneAnchor;
    const contextLines: string[] = [];
    if (anchor?.selectedWallLengthMm) {
      contextLines.push(
        `HOST ANCHOR: Anchored flush against an existing wall (${Math.round(anchor.selectedWallLengthMm)} mm wide × ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)} mm high). Keep W <= ${Math.round(anchor.selectedWallLengthMm)} mm and H <= ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)} mm.`,
      );
    } else if (anchor?.mode === 'picked-point') {
      contextLines.push(
        'HOST ANCHOR: Freestanding pinned spot on an open site/exhibition floor. Build ALL walls, sculpted surfaces, hanging structures, and joinery at true proportional architectural scale (e.g. 2800..3800 mm for single-story pavilions, or 4500..6000 mm if double-height hanging signage rings/gantries appear in the photo).',
      );
    } else if (anchor?.availableFloorMm) {
      contextLines.push(
        `HOST ANCHOR: Open space (${Math.round(anchor.availableFloorMm[0])} × ${Math.round(anchor.availableFloorMm[1])} mm). Size proportionally to the photo.`,
      );
    }
    if (anchor?.paletteHints?.length) {
      contextLines.push(`EXISTING SITE PALETTE: ${anchor.paletteHints.join(', ')}`);
    }

    const round1Prompt = [
      refImg
        ? 'REFERENCE PHOTO ATTACHED: Carefully study EVERY architectural form in the photo — roof/overhead openness or organic curved shell, clay/sculpted walls or slim metal frames, hanging rings/banners, lighting/emissive strips, counters, product shelves, glass vitrines, 3D brand lettering, floor mat/plinth, and sampled sRGB colors. Write a rich, expressive, clash-free Sculta-Pipe v0.4.6 CAD script recreating the full booth faithfully.'
        : '',
      prompt
        ? `USER INSTRUCTIONS: ${prompt}`
        : 'USER INSTRUCTIONS: Faithfully sculpt and build the complete booth/installation shown in the attached photo in native Sculta-Pipe v0.4.6.',
      ...contextLines,
      currentScript
        ? `CURRENT_SCULTA_SCRIPT (modify this script in place according to USER INSTRUCTIONS while preserving unaffected parts):\n${currentScript}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const round1Images: InlineImage[] = [];
    if (refImg) round1Images.push(refImg);
    if (currentScript && currentPreviewPng) {
      round1Images.push({ mimeType: 'image/png', base64: currentPreviewPng });
    }

    // ---- Round 1: Free Sculta-Pipe CAD generation ----
    const gen1 = await callAiForScultaScript(resolved, FREE_SCULTA_SYSTEM_PROMPT, round1Prompt, round1Images, {
      thinkingBudget: 1280,
      timeoutMs: 36_000,
    });
    if (!gen1.script) {
      return NextResponse.json(
        {
          ok: false,
          error: gen1.error || 'AI could not generate Sculta CAD geometry. Please check your AI Studio key.',
        },
        { status: 502 },
      );
    }

    let bestScript = gen1.script;
    let modelUsed = gen1.modelUsed;
    let title = extractTitleFromScript(bestScript);
    let repairsUsed = 0;

    let compileAttempt = await compileLiveScultaScript(bestScript, title);

    // ---- Automatic Compile-Repair Loop (up to 2 repairs if Sculta rejects syntax/geometry) ----
    while (!compileAttempt.ok && repairsUsed < 2 && Date.now() - startedAt < 46_000) {
      repairsUsed++;
      console.warn(
        `[Free Sculta Booth] Repair ${repairsUsed}/2 for "${title}": ${(compileAttempt.error ?? '').slice(0, 180)}`,
      );
      const repairPrompt = [
        `SCULTA v0.4.6 COMPILER ERROR:\n${compileAttempt.error ?? 'Evaluation failed.'}`,
        `FAILING SCRIPT:\n${bestScript}`,
        'Fix the error completely while preserving all architectural parts and proportions from the reference photo.',
      ].join('\n\n');
      const repaired = await callAiForScultaScript(
        resolved,
        FREE_SCULTA_REPAIR_PROMPT,
        repairPrompt,
        refImg ? [refImg] : [],
        { thinkingBudget: 512, timeoutMs: 22_000, preferredModel: modelUsed },
      );
      if (!repaired.script) break;
      bestScript = repaired.script;
      title = extractTitleFromScript(bestScript, title);
      compileAttempt = await compileLiveScultaScript(bestScript, title);
    }

    if (!compileAttempt.ok || !compileAttempt.result) {
      return NextResponse.json(
        {
          ok: false,
          error: `Sculta CAD could not compile the generated geometry after ${repairsUsed} repair attempt(s): ${compileAttempt.error || 'unknown error'}`,
        },
        { status: 422 },
      );
    }

    let bestCompiled = compileAttempt.result;
    let visualCritiqueApplied = false;

    // ---- Optional Closed-Loop Visual Critique & Lint Polish (1 pass when time budget allows) ----
    const shouldCritique =
      parsedReq.data.enableVisualCritique !== false &&
      Boolean(refImg) &&
      Boolean(bestCompiled.previewPngBase64) &&
      !currentScript && // Skip extra critique on targeted user Refine so edits stay snappy
      Date.now() - startedAt < 32_000;

    if (shouldCritique && refImg && bestCompiled.previewPngBase64) {
      const lintSummary = bestCompiled.lintFindings?.length
        ? bestCompiled.lintFindings
            .slice(0, 10)
            .map((f) => `- ${f.code} (${f.part}): ${f.message}`)
            .join('\n')
        : 'None (0 clashes).';
      const critiquePrompt = [
        `CURRENT MODEL STATS: ${bestCompiled.manifest.parts.length} parts, overall ${bestCompiled.manifest.overallMm.join('×')} mm, ${bestCompiled.manifest.clashCount} clashes.`,
        `SCULTA LINT FINDINGS:\n${lintSummary}`,
        `CURRENT SCULTA SCRIPT:\n${bestScript}`,
        'Compare IMAGE 1 (reference photo) vs IMAGE 2 (your 4-view 3D Sculta render). Fix any clashes/missing elements/silhouette differences and output ONLY the upgraded complete Sculta-Pipe v0.4.6 script.',
      ].join('\n\n');

      const crit = await callAiForScultaScript(
        resolved,
        FREE_SCULTA_VISUAL_CRITIQUE_PROMPT,
        critiquePrompt,
        [refImg, { mimeType: 'image/png', base64: bestCompiled.previewPngBase64 }],
        { thinkingBudget: 768, timeoutMs: 24_000, preferredModel: modelUsed },
      );

      if (crit.script && crit.script !== bestScript) {
        const critTitle = extractTitleFromScript(crit.script, title);
        const critCompile = await compileLiveScultaScript(crit.script, critTitle);
        // Monotonic safety gate: accept ONLY if live Sculta compiles cleanly & doesn't degrade clashes
        if (
          critCompile.ok &&
          critCompile.result &&
          critCompile.result.manifest.parts.length > 0 &&
          (critCompile.result.manifest.clashCount <= bestCompiled.manifest.clashCount ||
            (bestCompiled.manifest.clashCount === 0 && critCompile.result.manifest.clashCount === 0))
        ) {
          bestCompiled = critCompile.result;
          bestScript = crit.script;
          title = critTitle;
          visualCritiqueApplied = true;
        }
      }
    }

    const warnings: string[] = [];
    if (bestCompiled.manifest.clashCount > 0) {
      warnings.push(
        `Sculta lint reported ${bestCompiled.manifest.clashCount} minor part contact/overlap warning(s) — click Refine to polish further.`,
      );
    }

    console.info(
      `[Free Sculta Booth] ${modelUsed} -> "${title}" (${bestCompiled.manifest.overallMm.join('x')}mm, ${bestCompiled.manifest.parts.length} parts, ${bestCompiled.manifest.clashCount} clashes, repairs=${repairsUsed}, visualCritique=${visualCritiqueApplied}, ${Date.now() - startedAt}ms)`,
    );

    return NextResponse.json({
      ok: true,
      engine: 'free-sculta',
      modelUsed,
      title,
      repairsUsed,
      visualCritiqueApplied,
      compiled: bestCompiled,
      warnings,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Booth generation failed.' },
      { status: 500 },
    );
  }
}

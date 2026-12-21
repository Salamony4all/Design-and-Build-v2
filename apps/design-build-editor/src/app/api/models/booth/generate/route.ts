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
  synthesizeBoothSpecFromBrief,
  type BoothSpec,
} from '../../../../../features/sculta/booth-spec';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const SceneAnchorContextSchema = z
  .object({
    ceilingHeightMm: z.number().finite().min(2400).max(5500).optional(),
    selectedWallLengthMm: z.number().finite().min(1500).max(30000).optional(),
    selectedWallHeightMm: z.number().finite().min(2200).max(5500).optional(),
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
  /** Strictly for deterministic automated tests; the interactive UI always calls real AI. */
  preferDeterministic: z.boolean().optional(),
});

const BOOTH_VISION_SYSTEM_PROMPT = `You are a principal exhibition architect and bespoke joinery CAD engineer.
Carefully inspect the attached reference photograph/sketch (if provided), the user's design brief, and the live building scale context.
Translate what you ACTUALLY SEE in the reference image into ONE single valid JSON object matching the BoothSpec v1 schema below (NO markdown fences, NO explanations, NO boilerplate copying).

VISUAL ANALYSIS CHECKLIST (inspect the photo before choosing every field):
1. OVERALL TYPOLOGY & FOOTPRINT:
   - Estimate booth openness from the photo: "inline-1-open" (3 walls), "corner-2-open" (2 walls L-shape), "peninsula-3-open" (1 back wall), or "island-4-open" (freestanding open all 4 sides with central spine/core).
   - Estimate realistic exhibition dimensions in millimeters (width, depth, height) proportional to human/furniture scale in the photo and fitting inside the live host wall/floor context.
2. OVERHEAD ARCHITECTURE & PRIMARY SCULTA STRUCTURE ("structure-addon"):
   - Open wooden/metal curved fins, slats, or ribbed ceiling canopy -> structureKind="canopy":
     * If ribs sweep continuously from the floor/back wall up into an overhead arch (no separate boxy posts/rails) -> SWEEPING_RIBS=1.
     * If ribs sit on horizontal beam rails supported by corner posts -> SWEEPING_RIBS=0.
     * Count approximate visible ribs -> RIBS (6..28), estimate rib thickness T (35..85 mm), crest wave amplitude WAVE (180..850 mm), peak horizontal position PEAK (15..85%), and warm soffit strips LED (1 or 0).
   - Smooth, sculpted, monolithic curved white/ivory/plaster/corian shell or tunnel arch -> structureKind="shell":
     * Set T (160..320 mm), WAVE (200..750 mm), PEAK (20..80%), shoulder curve RADIUS (320..650 mm), cove LED (1 or 0).
     * If a circular skylight/cutout/ring light is visible in the roof -> OCULUS (300..650 mm) and RING_LED=1; otherwise OCULUS=0, RING_LED=0.
3. RAISED BOOTH PLATFORM / PLINTH:
   - If the booth sits on a raised floor deck / illuminated toe-kick plinth -> set platform.heightMm (80..150 mm) and platform.toeKickLed (true/false), and mirror PLATFORM_H / PLATFORM_LED ONLY on the primary structure-addon (0 on any secondary structure).
   - If flat on hall floor -> platform.heightMm=0, toeKickLed=false.
4. BESPOKE JOINERY & FEATURE WALLS ("floor-unit" & "wall-feature"):
   - Reception counter / information desk / curved or fluted kiosk -> add a "floor-unit" with module kind="counter-unit" (set fluted, glassShowcase, ledToeKick, and sample actual sRGB [0..1] bodyColorRgb & topColorRgb from the photo!).
   - Freestanding backlit display tower / product shelving monolith -> add a "floor-unit" with module kind="backdrop-tower" (set shelfCount, lightboxPanel, sampled colorRgb).
   - Hanging overhead signage halo/ring -> add a "floor-unit" with module kind="canopy-ring" (outerRadiusMm, innerRadiusMm, zBottomMm, ledUnderside).
   - Sculpted fluted/tulip feature column -> add a "floor-unit" with module kind="sculpted-column".
   - Side or back decorative wall with fluted wood panels, circular backlit medallion/logo frame, recessed shelving niches, or stepped plaster relief -> add a "wall-feature" targeting the appropriate wall ("left", "right", "back", or "spine") with sampled sRGB [0..1] colors.
5. BACK-OF-HOUSE STORAGE & FURNITURE:
   - Include pascal.storageRoom ONLY if a closed storage/utility room is visible in the photo or requested in the brief (otherwise null).
   - Place matching seating/meeting/display furniture ("reception-desk", "meeting-table", "coffee-table", "lounge-chair", "office-chair", "sofa", "display-pedestal") at realistic (xMm, yMm) coordinates inside the open booth floor, clear of storageRoom and walls.

EXACT JSON SCHEMA:
{
  "version": 1,
  "title": "Descriptive title reflecting the analyzed design",
  "footprintMm": { "width": 6000, "depth": 4000, "height": 3000 },
  "boothType": "inline-1-open" | "corner-2-open" | "peninsula-3-open" | "island-4-open",
  "platform": { "heightMm": 0, "toeKickLed": false },
  "pascal": {
    "storageRoom": null | { "corner": "back-left" | "back-right" | "center-back", "widthMm": 1600, "depthMm": 1300, "doorSide": "south" | "east" | "west" },
    "furniture": [
      { "kind": "meeting-table" | "coffee-table" | "lounge-chair" | "office-chair" | "sofa" | "display-pedestal" | "reception-desk", "label": "...", "xMm": 2600, "yMm": 2800, "rotationDeg": 0 }
    ]
  },
  "sculta": [
    // Include 1 to 4 Sculta assemblies that faithfully match the photo/brief:
    // (A) structure-addon:
    {
      "kind": "structure-addon",
      "label": "...",
      "hostWall": "back" | "left" | "right" | "spine",
      "side": "front",
      "structureKind": "canopy" | "shell",
      "offsetXmm": 0,
      "params": { "W": 4800, "D": 2200, "H": 3000, "T": 56, "RIBS": 14, "SWEEPING_RIBS": 1, "WAVE": 480, "PEAK": 50, "RADIUS": 450, "LED": 1, "OCULUS": 0, "RING_LED": 0, "PLATFORM_H": 0, "PLATFORM_LED": 0 }
    },
    // (B) floor-unit (counter-unit | backdrop-tower | canopy-ring | sculpted-column | arch-pavilion):
    {
      "kind": "floor-unit",
      "label": "...",
      "xMm": 4500, "yMm": 3100, "rotationDeg": 0,
      "spec": {
        "kind": "floor-installation",
        "title": "...",
        "widthMm": 1800, "depthMm": 680, "heightMm": 1050,
        "modules": [
          { "kind": "counter-unit", "label": "...", "widthMm": 1800, "depthMm": 680, "heightMm": 1050, "fluted": true, "ledToeKick": true, "bodyColorRgb": [0.55, 0.39, 0.25], "topColorRgb": [0.92, 0.90, 0.86] }
        ]
      }
    },
    // (C) wall-feature (recessed-shelf-niche | fluted-niche | focal-frame | stepped-relief | wall-sconce):
    {
      "kind": "wall-feature",
      "label": "...",
      "hostWall": "left" | "right" | "back" | "spine",
      "side": "front",
      "spec": {
        "kind": "wall-elevation",
        "title": "...",
        "backingColorRgb": [0.92, 0.90, 0.87],
        "coveTopLed": true,
        "elements": [
          { "kind": "fluted-niche", "u0": 0.08, "u1": 0.42, "v0": 0.08, "v1": 0.92, "slatCount": 12, "recessed": true, "ledPerimeter": true },
          { "kind": "focal-frame", "u0": 0.52, "u1": 0.86, "v0": 0.25, "v1": 0.82, "shape": "circle", "surface": "artwork", "ledHalo": true }
        ]
      }
    }
  ]
}

CRITICAL RULES:
- Coordinate system: (0,0) = back-left corner; +X = right [0..width]; +Y = forward toward visitor aisle [0..depth].
- Leave pascal.walls omitted so the compiler builds canonical inward-facing walls from boothType.
- If a reception counter is already modeled as a Sculta "floor-unit" ("counter-unit"), do NOT duplicate it with a Pascal "reception-desk" at the same coordinates.
- When CURRENT_BOOTH_JSON is provided, preserve unaffected fields and apply ONLY the user's requested edits.`;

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
    temperature: 0.1,
    maxOutputTokens: 4096,
    responseMimeType: 'application/json',
  };
  if (withThinking && /gemini-2\.5|gemini-3/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 512 };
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

    // Explicit deterministic mode strictly for unit/offline tests (never silently used for real UI calls)
    if (parsedReq.data.preferDeterministic === true) {
      const spec = synthesizeBoothSpecFromBrief(prompt || '6x4m exhibition booth', currentSpec);
      const { extraction, normalizationNotes } = compileBoothSpecToPascalExtraction(spec);
      return NextResponse.json({
        ok: true,
        engine: 'deterministic-brief',
        modelUsed: null,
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
    }

    const anchor = parsedReq.data.sceneAnchor;
    const contextLines: string[] = [];
    if (anchor?.selectedWallLengthMm) {
      contextLines.push(
        `HOST CONTEXT: Mounting inside an existing 3D building anchored to a selected wall (${Math.round(anchor.selectedWallLengthMm)} mm long × ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)} mm tall). Fit booth width <= ${Math.round(anchor.selectedWallLengthMm)} mm and height <= ${Math.round(anchor.selectedWallHeightMm ?? anchor.ceilingHeightMm ?? 3000)} mm.`,
      );
    } else if (anchor?.availableFloorMm || anchor?.ceilingHeightMm) {
      const [fw, fd] = anchor.availableFloorMm ?? [10000, 8000];
      contextLines.push(
        `HOST CONTEXT: Placing inside an existing 3D building hall (${Math.round(fw)} × ${Math.round(fd)} mm floor, ${Math.round(anchor.ceilingHeightMm ?? 3000)} mm ceiling). Size booth cleanly inside the hall.`,
      );
    }
    if (anchor?.paletteHints?.length) {
      contextLines.push(`EXISTING BUILDING FINISH PALETTE: ${anchor.paletteHints.join(', ')}`);
    }

    const userMessage = [
      img
        ? 'REFERENCE PHOTO ATTACHED: Carefully analyze the photo architecture, overhead canopy/shell structure, rib/fin count, skylight/oculus, raised plinth/LEDs, reception counters, display walls, colors, and seating layout.'
        : '',
      prompt
        ? `USER BRIEF: ${prompt}`
        : 'USER BRIEF: Faithfully reconstruct the exhibition booth shown in the attached reference photo for fabrication in Pascal + Sculta CAD.',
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

    console.info(
      `[Booth Generate] ${aiRes.modelUsed} -> "${spec.title}" (${spec.footprintMm.width}x${spec.footprintMm.depth}x${spec.footprintMm.height}mm, ${spec.boothType}, ${spec.sculta.length} Sculta assemblies)`,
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

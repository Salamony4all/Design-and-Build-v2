// apps/design-build-editor/src/app/api/models/booth/generate/route.ts
// Thin, Vercel-safe AI endpoint that generates or iteratively edits a strict,
// Zod-validated `BoothSpec` JSON describing BOTH the Pascal 3D room layout
// (slab, walls, storage room, doors, furniture) and Sculta v0.4.6 parametric
// assemblies (sweeping/ribbed canopies, monolithic shells + oculus, platforms,
// reception counters, and feature walls).

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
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

const RequestBodySchema = z.object({
  prompt: z.string().max(4000).optional(),
  referenceImageDataUrl: z
    .string()
    .max(3_800_000)
    .regex(/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i)
    .optional(),
  currentSpec: z.unknown().optional(),
  preferDeterministic: z.boolean().optional(),
});

const BOOTH_SPEC_SYSTEM_PROMPT = `You are a senior exhibition booth & architectural joinery CAD planner.
Output ONLY a single valid JSON object (no markdown fences, no commentary) matching this exact BoothSpec v1 schema:

{
  "version": 1,
  "title": "Short Booth Title (e.g. 6x4m Sweeping Canopy Corner Booth)",
  "footprintMm": { "width": 6000, "depth": 4000, "height": 3000 },
  "boothType": "inline-1-open" | "corner-2-open" | "peninsula-3-open" | "island-4-open",
  "platform": { "heightMm": 100, "toeKickLed": true },
  "pascal": {
    "storageRoom": null | { "corner": "back-left" | "back-right" | "center-back", "widthMm": 1600, "depthMm": 1300, "doorSide": "south" | "east" | "west" },
    "furniture": [
      { "kind": "reception-desk" | "meeting-table" | "coffee-table" | "lounge-chair" | "office-chair" | "sofa" | "display-pedestal", "label": "...", "xMm": 2400, "yMm": 2800, "rotationDeg": 0 }
    ]
  },
  "sculta": [
    {
      "kind": "structure-addon",
      "label": "Sweeping Timber Canopy",
      "hostWall": "back" | "left" | "right" | "spine",
      "side": "front",
      "structureKind": "canopy" | "shell",
      "offsetXmm": 0,
      "params": {
        "W": 4200, "D": 2100, "H": 3000, "T": 56,
        "RIBS": 13, "SWEEPING_RIBS": 1, "WAVE": 500, "PEAK": 48,
        "LED": 1, "OCULUS": 0, "RING_LED": 0, "PLATFORM_H": 100, "PLATFORM_LED": 1
      }
    },
    {
      "kind": "floor-unit",
      "label": "Fluted Reception Counter",
      "xMm": 4600, "yMm": 3100, "rotationDeg": 0,
      "spec": {
        "kind": "floor-installation",
        "title": "Fluted Reception Counter",
        "widthMm": 1800, "depthMm": 680, "heightMm": 1050,
        "modules": [
          { "kind": "counter-unit", "label": "Reception Counter", "widthMm": 1800, "depthMm": 680, "heightMm": 1050, "fluted": true, "ledToeKick": true }
        ]
      }
    },
    {
      "kind": "wall-feature",
      "label": "Feature Wall",
      "hostWall": "left",
      "side": "front",
      "spec": {
        "kind": "wall-elevation",
        "title": "Feature Wall",
        "coveTopLed": true,
        "elements": [
          { "kind": "fluted-niche", "u0": 0.08, "u1": 0.42, "v0": 0.08, "v1": 0.92, "slatCount": 12, "recessed": true, "ledPerimeter": true },
          { "kind": "focal-frame", "u0": 0.52, "u1": 0.88, "v0": 0.24, "v1": 0.84, "shape": "circle", "surface": "artwork", "ledHalo": true }
        ]
      }
    }
  ]
}

RULES:
- Coordinate origin (0,0) is back-left corner; +X goes right [0..width]; +Y goes forward toward the front aisle [0..depth].
- Keep pascal.walls omitted unless custom angled walls are explicitly required (the compiler generates canonical clockwise perimeter walls from boothType so front faces point inward).
- For canopy structures: set SWEEPING_RIBS=1 for continuous floor-to-arch fins or SWEEPING_RIBS=0 for posts+rails; set PLATFORM_H (0..200) + PLATFORM_LED (0|1) for raised booth decks.
- For monolithic shell structures: set structureKind="shell", T=200..260, RADIUS=420..560, OCULUS=320..480 (or 0), RING_LED=1 when OCULUS>0, LED=1 for cove lighting.
- Keep all furniture and floor-unit (xMm, yMm) strictly inside the open booth floor clear of storageRoom and walls.
- Keep sculta array concise (1 to 3 high-impact architectural pieces) so compilation stays fast and clash-free.
- When a CURRENT_BOOTH_JSON is provided, preserve untouched fields and apply ONLY the user's requested modifications.`;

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

async function callAiForBoothJson(
  provider: RequestProvider | null,
  userPrompt: string,
  img: { mimeType: string; base64: string } | null,
): Promise<{ raw: string; modelUsed: string } | null> {
  if (provider?.providerType === 'openai-compatible' && provider.baseUrl && provider.apiKey) {
    const model = provider.modelId || 'gpt-4o-mini';
    const content: unknown[] = [{ type: 'text', text: userPrompt }];
    if (img) {
      content.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } });
    }
    const res = await fetch(`${provider.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
        ...(provider.headers ?? {}),
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: BOOTH_SPEC_SYSTEM_PROMPT },
          { role: 'user', content },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content?.trim();
    return text ? { raw: text, modelUsed: model } : null;
  }

  const apiKey =
    (provider?.providerType === 'gemini' ? provider.apiKey : undefined) ||
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  if (!apiKey) return null;

  const model = (provider?.providerType === 'gemini' && provider.modelId) || 'gemini-2.5-flash';
  const parts: Record<string, unknown>[] = [{ text: userPrompt }];
  if (img) parts.push({ inline_data: { mime_type: img.mimeType, data: img.base64 } });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: BOOTH_SPEC_SYSTEM_PROMPT }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 4096,
        responseMimeType: 'application/json',
      },
    }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('').trim();
  return text ? { raw: text, modelUsed: model } : null;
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
        { ok: false, error: 'Provide a booth description, reference image, or currentSpec.' },
        { status: 400 },
      );
    }

    const provider = readRequestProvider(req);
    const warnings: string[] = [];
    let spec: BoothSpec | null = null;
    let engine: 'ai-json' | 'deterministic-brief' = 'deterministic-brief';
    let modelUsed: string | null = null;

    if (!parsedReq.data.preferDeterministic) {
      try {
        const userMessage = [
          prompt ? `USER BRIEF: ${prompt}` : 'USER BRIEF: Design a fabrication-ready exhibition booth matching the attached reference image.',
          currentSpec ? `CURRENT_BOOTH_JSON (apply requested edits while preserving unaffected fields):\n${JSON.stringify(currentSpec)}` : '',
        ]
          .filter(Boolean)
          .join('\n\n');

        const aiResult = await callAiForBoothJson(provider, userMessage, img);
        if (aiResult) {
          const obj = extractJsonObject(aiResult.raw);
          if (obj) {
            spec = parseAndNormalizeBoothSpec(obj);
            engine = 'ai-json';
            modelUsed = aiResult.modelUsed;
          } else {
            warnings.push('AI returned non-JSON text; fell back to deterministic booth synthesizer.');
          }
        }
      } catch (aiErr) {
        warnings.push(
          `AI provider unavailable (${aiErr instanceof Error ? aiErr.message : 'error'}); used deterministic booth synthesizer.`,
        );
      }
    }

    if (!spec) {
      spec = synthesizeBoothSpecFromBrief(prompt || '6x4m sweeping timber canopy corner booth', currentSpec);
      engine = 'deterministic-brief';
    }

    const { extraction } = compileBoothSpecToPascalExtraction(spec);

    return NextResponse.json({
      ok: true,
      engine,
      modelUsed,
      spec,
      summary: {
        footprintMm: spec.footprintMm,
        boothType: spec.boothType,
        wallCount: extraction.walls.length,
        doorCount: extraction.doors.length,
        furnitureCount: extraction.furniture.length,
        scultaCount: spec.sculta.length,
      },
      warnings,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Booth JSON generation failed.' },
      { status: 500 },
    );
  }
}

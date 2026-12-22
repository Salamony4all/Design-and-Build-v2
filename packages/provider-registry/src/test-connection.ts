// packages/provider-registry/src/test-connection.ts
// §7 / §11 — provider connectivity + model discovery. For Google Gemini,
// models.list is used during Test Connection / model refresh. For
// OpenAI-compatible providers, use the provider's /models endpoint when
// available, or fall back to manual model entry. Model discovery does NOT
// block migration when the user already supplied an explicit working model.
// NEVER force Google models.list on a custom OpenAI-compatible provider.

import { GoogleGenAI } from '@google/genai';

export interface TestConnectionResult {
  ok: boolean;
  error?: string;
  /** Discovered generateContent-capable models (Gemini) or available models (OpenAI). */
  models?: string[];
}

function rankDiscoveredGeminiModel(name: string): number {
  const lower = name.toLowerCase();
  const verMatch = lower.match(/gemini-(\d+(?:\.\d+)?)/);
  const ver = verMatch ? Number(verMatch[1]) : 0;
  const heliumBonus = /helium|hydrogen|neon|carbon/i.test(lower) ? 10 : 0;
  const tierBonus = /\bpro\b/i.test(lower) ? 3 : /\bflash\b/i.test(lower) ? 2 : 1;
  const retiredPenalty = /^gemini-(?:1\.|2\.0-flash)/i.test(lower) ? -50 : 0;
  return ver * 10 + heliumBonus + tierBonus + retiredPenalty;
}

export async function testGeminiConnection(apiKey: string): Promise<TestConnectionResult> {
  try {
    const ai = new GoogleGenAI({ apiKey });
    const pager = await ai.models.list({ config: { pageSize: 100 } });
    const all: any[] = [];
    for await (const m of pager) all.push(m);
    const byName = new Map<string, any>();
    for (const m of all) {
      const name = String(m?.name ?? '').replace(/^models\//, '').trim();
      if (name) byName.set(name, m);
    }
    const list = Array.from(byName.entries())
      .filter(([name, m]) => {
        // Keep all generateContent-capable models (including new families like helium, gemini-3/4, pro, preview)
        const actions: string[] = m?.supportedActions ?? m?.supportedGenerationMethods ?? [];
        if (actions.length) {
          if (!actions.includes('generateContent')) return false;
        } else if (!/(gemini|helium|hydrogen|neon|carbon|learnlm|gemma)/i.test(name)) {
          return false;
        }
        // Exclude pure non-text utility models (embeddings, audio/TTS/veo/imagen/aqa)
        return !/(embedding|aqa|tts|native-audio|transcribe|veo-|imagen-|robotics)/i.test(name);
      })
      .map(([name]) => name)
      .sort((a, b) => rankDiscoveredGeminiModel(b) - rankDiscoveredGeminiModel(a) || a.localeCompare(b));
    return { ok: true, models: list };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 300) };
  }
}

/**
 * Anthropic's own API. Its chat endpoint takes the OpenAI form (Bearer key), but its model
 * list is the native one: the key goes as x-api-key with a version header, and a Bearer
 * key alone gets 400.
 */
export function isAnthropicApi(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.anthropic.com';
  } catch {
    return false;
  }
}

export async function testOpenAiCompatibleConnection(
  baseUrl: string,
  apiKey: string,
  headers?: Record<string, string>,
): Promise<TestConnectionResult> {
  try {
    const base = baseUrl.replace(/\/$/, '');
    const anthropic = isAnthropicApi(base);
    const res = await fetch(anthropic ? `${base}/models?limit=100` : `${base}/models`, {
      headers: anthropic
        ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', ...(headers ?? {}) }
        : { Authorization: `Bearer ${apiKey}`, ...(headers ?? {}) },
    });
    if (!res.ok) {
      // Many OpenAI-compatible servers don't implement /models — that's fine;
      // the user can enter a model manually.
      return { ok: false, error: `models endpoint returned ${res.status} (manual model entry still allowed)` };
    }
    const data = await res.json();
    const models = (data.data ?? []).map((m: any) => m.id);
    return { ok: true, models };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 300) + ' (manual model entry still allowed)' };
  }
}

/**
 * Development defaults for the work done by each AI model. Explicit selections
 * remain pinned; these preferences are used only when a model is automatic.
 */
export type AutoModelTask = 'plan-extraction' | 'furniture-check' | 'scale-recognition' | 'chat' | 'boq-matching';
export type AutoProviderType = 'gemini' | 'openai-compatible';

export interface AutoModelProvider {
  id: string;
  kind: 'chat' | 'extraction' | 'render';
  providerType: AutoProviderType;
  enabled: boolean;
  hasApiKey: boolean;
  customModels?: string[];
  verificationStatus?: 'UNTESTED' | 'VERIFIED' | 'TEST_FAILED';
}

export interface AutomaticModelChoice {
  providerId: string;
  modelId: string;
  candidates: string[];
}

const GEMINI_DEFAULTS: Record<AutoModelTask, string[]> = {
  'plan-extraction': ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  'furniture-check': ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  'scale-recognition': ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  chat: ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.1-flash-lite'],
  'boq-matching': ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-3.1-flash-lite'],
};

const UNSUITABLE_GEMINI = /(image|embedding|tts|audio|live|transcribe|veo|imagen|robotics|deep-research|pro(?:-preview)?)/i;

/** Auto-routing is deliberately limited to local development and testing. */
export function automaticModelRoutingEnabled(): boolean {
  return process.env.NODE_ENV !== 'production';
}

function cleanModelId(value: string): string {
  return value.trim().replace(/^models\//i, '');
}

function isEligibleGeminiModel(modelId: string): boolean {
  const id = cleanModelId(modelId);
  const lower = id.toLowerCase();
  if (!/^gemini-/i.test(id) || UNSUITABLE_GEMINI.test(lower)) return false;
  // These legacy endpoints have been retired; a free-tier automatic route must
  // not silently fall back to the weaker model Google now maps them onto.
  if (/^gemini-2\.5-(?:flash|pro)(?:-|$)/i.test(id)) return false;
  return true;
}

/** Rank supported listed models; use current Gemini defaults when no supported text model is listed. */
export function rankAutomaticModels(
  models: string[] | undefined,
  providerType: AutoProviderType,
  task: AutoModelTask,
): string[] {
  const available = Array.from(new Set((models ?? []).map(cleanModelId).filter(Boolean)));
  if (providerType === 'gemini') {
    const eligible = available.filter(isEligibleGeminiModel);
    // A known catalog containing only image/audio/embedding models is not an
    // empty catalog: do not guess a text model the key may not be allowed to use.
    if (available.length && eligible.length === 0 && !available.some((m) => /^gemini-/i.test(m) && !UNSUITABLE_GEMINI.test(m))) {
      return [];
    }
    const pool = eligible.length ? eligible : GEMINI_DEFAULTS[task];
    const preference = GEMINI_DEFAULTS[task];
    const preferred = preference.flatMap((id) => pool.filter((m) => m.toLowerCase() === id));
    const remaining = pool
      .filter((m) => !preferred.includes(m))
      .filter((m) => !/(?:preview|experimental|exp-)/i.test(m))
      .sort((a, b) => {
        const version = (id: string) => Number(id.match(/^gemini-(\d+(?:\.\d+)?)/i)?.[1] ?? 0);
        return version(b) - version(a) || a.localeCompare(b);
      });
    return Array.from(new Set([...preferred, ...remaining])).slice(0, 3);
  }

  const usable = available.filter((m) => !/(embedding|image|audio|tts|transcribe)/i.test(m));
  const preference = task === 'boq-matching'
    ? [/(?:haiku|mini|flash|fast)/i, /(?:sonnet|gpt-4o)/i]
    : [/(?:sonnet|opus|gpt-4o)/i, /(?:haiku|mini|flash)/i];
  return Array.from(new Set([
    ...preference.flatMap((pattern) => usable.filter((m) => pattern.test(m))),
    ...usable,
  ])).slice(0, 3);
}

/** Pick a usable development provider and a task-appropriate model without persisting it. */
export function chooseAutomaticModel(
  providers: AutoModelProvider[],
  kind: 'chat' | 'extraction',
  task: AutoModelTask,
): AutomaticModelChoice | null {
  if (!automaticModelRoutingEnabled()) return null;
  const candidates = providers
    .map((provider, index) => ({ provider, index }))
    .filter(({ provider }) => provider.kind === kind && provider.enabled && provider.hasApiKey && provider.verificationStatus !== 'TEST_FAILED')
    .sort((a, b) => {
      const gemini = Number(b.provider.providerType === 'gemini') - Number(a.provider.providerType === 'gemini');
      if (gemini) return gemini;
      const verified = Number(b.provider.verificationStatus === 'VERIFIED') - Number(a.provider.verificationStatus === 'VERIFIED');
      return verified || a.index - b.index;
    });

  for (const { provider } of candidates) {
    const ranked = rankAutomaticModels(provider.customModels, provider.providerType, task);
    if (ranked.length) return { providerId: provider.id, modelId: ranked[0], candidates: ranked };
  }
  return null;
}

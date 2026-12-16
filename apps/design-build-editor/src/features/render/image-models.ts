import type { RenderTierId } from './render-presets';

export interface ImageModel {
  id: string;
  label: string;
}

export const OUTPUT_SIZES = ['1K', '2K', '4K', '8K'] as const;
export type OutputSize = typeof OUTPUT_SIZES[number];
interface ModelProfile {
  name?: string;
  tier: RenderTierId;
  sizes: readonly OutputSize[];
  prices?: Partial<Record<OutputSize, number>>;
}

// Google standard USD image-output estimates, Dec 2026. Input, thinking and
// retries are separate. These profiles never add a model to the provider list.
// https://ai.google.dev/gemini-api/docs/pricing
const standardSizes = OUTPUT_SIZES.slice(0, 3);
const nextPrices = { '1K': 0.0336, '2K': 0.0504, '4K': 0.113 };
export function modelProfile(id: string): ModelProfile {
  const family = id.toLowerCase().replace(/^gemini-nano-/, 'nano-').replace(/-(preview|exp)(-\d+)*$|-\d{3}$/, '');
  switch (family) {
    case 'nano-banana-3':
      return { name: 'Nano Banana 3', tier: 'pro', sizes: OUTPUT_SIZES, prices: { ...nextPrices, '8K': 0.3402 } };
    case 'nano-banana-2.1':
      return { name: 'Nano Banana 2.1', tier: 'balanced', sizes: standardSizes, prices: nextPrices };
    case 'gemini-3.1-flash-lite-image':
    case 'nano-banana-2-lite':
      return { name: 'Nano Banana 2 Lite', tier: 'fast', sizes: ['1K'], prices: { '1K': 0.0336 } };
    case 'gemini-3.1-flash-image':
    case 'nano-banana-2':
      return { name: 'Nano Banana 2', tier: 'balanced', sizes: standardSizes, prices: { '1K': 0.067, '2K': 0.101, '4K': 0.151 } };
    case 'gemini-3-pro-image':
    case 'nano-banana-pro':
      return { name: 'Nano Banana Pro', tier: 'pro', sizes: standardSizes, prices: { '1K': 0.134, '2K': 0.134, '4K': 0.24 } };
    case 'gemini-2.5-flash-image':
      return { name: 'Nano Banana', tier: 'fast', sizes: ['1K'], prices: { '1K': 0.039 } };
    default:
      // Unknown editors use the provider default until sizes and rates are published.
      return { tier: /lite/i.test(id) ? 'fast' : 'balanced', sizes: [] };
  }
}

export function outputSizeFor(id: string, preferred?: OutputSize): OutputSize | undefined {
  const { sizes } = modelProfile(id);
  return preferred && sizes.includes(preferred) ? preferred : sizes[0];
}

export function qualityLabel(model: ImageModel): string {
  const name = modelProfile(model.id).name;
  if (!name) return model.label;
  return name + (/preview|exp/i.test(model.id) ? ' (preview)' : '');
}

interface ListedModel {
  name?: string;
  displayName?: string;
  supportedGenerationMethods?: string[];
  supportedOutputModalities?: string[];
  supportedInputModalities?: string[];
}

/** Gemini's catalogue has method metadata but does not advertise output modalities.
 * Image-editing Gemini models use the image suffix. Imagen's predict-only entries
 * and text models that merely accept images cannot edit the scene capture.
 */
export function imageEditingModels(models: readonly ListedModel[]): ImageModel[] {
  const found = new Map<string, ImageModel>();
  for (const model of models) {
    const id = model.name?.replace(/^models\//, '');
    if (!id || !/^[\w.-]{1,120}$/.test(id)) continue;
    if (!model.supportedGenerationMethods?.includes('generateContent')) continue;
    const image = (value: string) => value.toUpperCase() === 'IMAGE';
    if (model.supportedInputModalities && !model.supportedInputModalities.some(image)) continue;
    if (model.supportedOutputModalities
      ? !model.supportedOutputModalities.some(image)
      : !/^(?:gemini-[\w.-]+-image(?:-[\w.-]+)?|(?:gemini-)?nano-banana(?:-[\w.-]+)?)$/i.test(id)) continue;
    found.set(id, { id, label: model.displayName || id });
  }
  const version = (id: string) => {
    const match = /^(?:(?:gemini-)?nano-banana-|gemini-)(\d+)(?:\.(\d+))?/.exec(id);
    return match ? +match[1] * 100 + +(match[2] ?? 0) : 0;
  };
  return [...found.values()].sort(
    (a, b) =>
      Number(/lite/i.test(a.id)) - Number(/lite/i.test(b.id)) ||
      Number(/nano-banana-\d/.test(b.id)) - Number(/nano-banana-\d/.test(a.id)) ||
      version(b.id) - version(a.id) ||
      Number(/-pro\b/i.test(b.id)) - Number(/-pro\b/i.test(a.id)) ||
      Number(/preview|exp/i.test(a.id)) - Number(/preview|exp/i.test(b.id)) ||
      a.id.localeCompare(b.id),
  );
}

export async function discoverImageModels(
  baseUrl: string,
  apiKey: string,
  signal: AbortSignal,
): Promise<ImageModel[]> {
  const all: ListedModel[] = [];
  let pageToken = '';
  for (let page = 0; page < 12; page++) {
    const params = new URLSearchParams({ pageSize: '100' });
    if (pageToken) params.set('pageToken', pageToken);
    const res = await fetch(`${baseUrl.replace(/\/v1beta\/?$/, '')}/v1beta/models?${params}`, {
      headers: { 'x-goog-api-key': apiKey },
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    if (!res.ok)
      throw new Error(`Model discovery failed (${res.status}). Check your render provider in AI Studio.`);
    const json = (await res.json()) as { models?: ListedModel[]; nextPageToken?: string };
    all.push(...(Array.isArray(json.models) ? json.models : []));
    if (!json.nextPageToken || json.nextPageToken === pageToken) break;
    pageToken = json.nextPageToken;
  }
  return imageEditingModels(all);
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reg = vi.hoisted(() => ({
  testGeminiConnection: vi.fn(async () => ({ ok: true, models: ['gemini-2.5-flash'] })),
  testOpenAiCompatibleConnection: vi.fn(async () => ({ ok: true, models: ['m'] })),
  loadRegistry: vi.fn(() => ({})),
  getApiKey: vi.fn((): string | undefined => undefined),
  getProvider: vi.fn((): { providerType: string; baseUrl?: string } | undefined => undefined),
}));
vi.mock('design-build-provider-registry', () => reg);
// the app's "@/" path, which the tests do not map: the real module
vi.mock('@/features/providers/request-provider', () => import('../../../../features/providers/request-provider'));

import { POST } from './route';

const ask = (body: unknown) =>
  POST(new Request('http://localhost/api/providers/test', { method: 'POST', body: JSON.stringify(body) }) as any);

describe('provider key check route', () => {
  beforeEach(() => {
    vi.stubEnv('GEMINI_API_KEY', 'server-gemini-key');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    reg.getApiKey.mockReturnValue(undefined);
    reg.getProvider.mockReturnValue(undefined);
  });

  it('never sends the server’s Gemini key to an address the request names', async () => {
    await ask({ providerType: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKey: '' });
    expect(reg.testOpenAiCompatibleConnection).toHaveBeenCalledWith('https://example.com/v1', '', undefined);
  });

  it('still checks Gemini with the server’s key when none is given', async () => {
    await ask({ providerType: 'gemini', apiKey: '' });
    expect(reg.testGeminiConnection).toHaveBeenCalledWith('server-gemini-key');
  });

  it('sends a saved key only where that provider points', async () => {
    reg.getApiKey.mockReturnValue('saved-key');
    reg.getProvider.mockReturnValue({ providerType: 'openai-compatible', baseUrl: 'https://api.anthropic.com/v1/' });
    await ask({ providerType: 'openai-compatible', baseUrl: 'https://example.com/v1', apiKey: '', providerId: 'p1' });
    expect(reg.testOpenAiCompatibleConnection).toHaveBeenLastCalledWith('https://example.com/v1', '', undefined);
    await ask({ providerType: 'openai-compatible', baseUrl: 'https://api.anthropic.com/v1', apiKey: '', providerId: 'p1' });
    expect(reg.testOpenAiCompatibleConnection).toHaveBeenLastCalledWith('https://api.anthropic.com/v1', 'saved-key', undefined);
  });

  it('uses the key typed in the form first', async () => {
    await ask({ providerType: 'openai-compatible', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'typed' });
    expect(reg.testOpenAiCompatibleConnection).toHaveBeenCalledWith('https://api.anthropic.com/v1', 'typed', undefined);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAnthropicApi, testOpenAiCompatibleConnection } from '../src/test-connection';

const seen: { url: string; headers: Record<string, string> }[] = [];

function fakeFetch(status: number, body: unknown) {
  return vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
    seen.push({ url, headers: init?.headers ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  seen.length = 0;
});

describe('provider key check', () => {
  it('knows Anthropic’s own API', () => {
    expect(isAnthropicApi('https://api.anthropic.com/v1')).toBe(true);
    expect(isAnthropicApi('https://API.anthropic.com/v1/')).toBe(true);
    expect(isAnthropicApi('https://openrouter.ai/api/v1')).toBe(false);
    expect(isAnthropicApi('not a url')).toBe(false);
  });

  it('lists Claude models with the key as x-api-key and a version header', async () => {
    vi.stubGlobal('fetch', fakeFetch(200, { data: [{ id: 'claude-sonnet-5-5', type: 'model' }, { id: 'claude-haiku-5-5', type: 'model' }], has_more: false }));
    const res = await testOpenAiCompatibleConnection('https://api.anthropic.com/v1/', 'sk-ant-test');
    expect(res).toEqual({ ok: true, models: ['claude-sonnet-5-5', 'claude-haiku-5-5'] });
    expect(seen[0].url).toBe('https://api.anthropic.com/v1/models?limit=100');
    expect(seen[0].headers).toMatchObject({ 'x-api-key': 'sk-ant-test', 'anthropic-version': '2023-06-01' });
    expect(seen[0].headers.Authorization).toBeUndefined();
  });

  it('asks other providers with a Bearer key, as before', async () => {
    vi.stubGlobal('fetch', fakeFetch(200, { data: [{ id: 'gpt-4o' }] }));
    const res = await testOpenAiCompatibleConnection('https://api.openai.com/v1', 'sk-test');
    expect(res).toEqual({ ok: true, models: ['gpt-4o'] });
    expect(seen[0].url).toBe('https://api.openai.com/v1/models');
    expect(seen[0].headers).toMatchObject({ Authorization: 'Bearer sk-test' });
    expect(seen[0].headers['x-api-key']).toBeUndefined();
  });

  it('still allows a typed model when the list is refused', async () => {
    vi.stubGlobal('fetch', fakeFetch(401, { type: 'error', error: { type: 'authentication_error' } }));
    const res = await testOpenAiCompatibleConnection('https://api.anthropic.com/v1', 'bad');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/401 \(manual model entry still allowed\)/);
  });
});

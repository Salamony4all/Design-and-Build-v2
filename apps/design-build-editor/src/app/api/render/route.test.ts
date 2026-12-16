import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/features/providers/request-provider', () => import('../../../features/providers/request-provider'));
vi.mock('@/features/render/render-presets', () => import('../../../features/render/render-presets'));
vi.mock('@/features/render/image-models', () => import('../../../features/render/image-models'));

import { GET, POST } from './route';

const models = ['gemini-3.1-flash-image', 'gemini-3-pro-image-preview'];
const catalogue = () =>
  Response.json({
    models: models.map((id) => ({ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] })),
  });
const key = 'test-provider-credential';
const headers = {
  'x-db-provider': Buffer.from(
    JSON.stringify({ providerType: 'gemini', apiKey: key, label: 'Test API' }),
  ).toString('base64'),
};
const image = 'data:image/png;base64,AAAA';
const ask = (model: string, extra = {}) =>
  POST(
    new Request('http://localhost/api/render', {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, image, aspectRatio: '1:1', ...extra }),
    }) as Parameters<typeof POST>[0],
  );

afterEach(() => vi.restoreAllMocks());

it('lists image models without disclosing the key, then renders with the requested available model', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    expect(new Headers(options?.headers).get('x-goog-api-key')).toBe(key);
    if (String(url).endsWith(':generateContent')) {
      expect(url).toContain(models[1]);
      const parts = JSON.parse(String(options?.body)).contents[0].parts;
      expect(parts.filter((p: { inlineData?: unknown }) => p.inlineData)).toHaveLength(3);
      expect(parts.at(-1).text).toContain('SCENE LOCK');
      expect(parts.at(-1).text).not.toMatch(/recessed lights|close the rooms|furnish each room/);
      return Response.json({
        candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }] } }],
      });
    }
    return catalogue();
  });
  const status = await GET(new Request('http://localhost/api/render', { headers }) as Parameters<typeof GET>[0]);
  const statusText = await status.text();
  expect(statusText).not.toContain(key);
  expect(JSON.parse(statusText).models.map((m: { id: string }) => m.id)).toEqual(models);

  const result = await ask(models[1], {
    edgeGuide: image,
    depthGuide: image,
    plan: image,
    furnish: true,
    ceiling: true,
    viewKind: 'interior',
  });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ model: models[1], providerLabel: 'Test API' });
  expect(upstream).toHaveBeenCalledTimes(3);
});

it('rejects a stale selection before generation', async () => {
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => catalogue());
  const result = await ask('gemini-retired-image');
  expect(result.status).toBe(422);
  expect((await result.json()).code).toBe('RENDER_MODEL_UNAVAILABLE');
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('discovers each key separately and transmits the exact selected model, size and interior finish', async () => {
  const lite = 'gemini-3.1-flash-lite-image';
  const newest = 'gemini-nano-banana-3';
  const otherHeaders = { 'x-db-provider': Buffer.from(JSON.stringify({ providerType: 'gemini', apiKey: 'other-test' })).toString('base64') };
  const calls: string[] = [];
  const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const id = new Headers(options?.headers).get('x-goog-api-key') === key ? newest : lite;
    if (!String(url).endsWith(':generateContent')) {
      return Response.json({ models: [{ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] }] });
    }
    calls.push(String(url));
    const body = JSON.parse(String(options?.body));
    expect(body.generationConfig.imageConfig.imageSize).toBe('4K');
    expect(body.contents[0].parts.at(-1).text).toMatch(/acoustic plaster[\s\S]*limestone/);
    return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }] } }] });
  });
  for (const [h, id] of [[headers, newest], [otherHeaders, lite]] as const) {
    const res = await GET(new Request('http://localhost/api/render', { headers: h }) as Parameters<typeof GET>[0]);
    expect((await res.json()).models.map((m: { id: string }) => m.id)).toEqual([id]);
  }
  const invalid = await POST(new Request('http://localhost/api/render', {
    method: 'POST', headers: otherHeaders, body: JSON.stringify({ model: lite, imageSize: '2K', image, aspectRatio: '21:9' }),
  }) as Parameters<typeof POST>[0]);
  expect(invalid.status).toBe(422);
  expect(calls).toHaveLength(0);
  const rendered = await ask(newest, { imageSize: '4K', viewKind: 'interior', ceilingInView: true,
    architectural: { slabFinishes: [{ label: 'limestone', description: 'Honed', colourHex: '#e1ddc3' }] } });
  expect(await rendered.json()).toMatchObject({ ok: true, model: newest, imageSize: '4K', modelLabel: 'Nano Banana 3' });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('/gemini-nano-banana-3:generateContent');
  expect(upstream).toHaveBeenCalledTimes(5);
});

it('keeps both guides and the chosen look on retry without sending extra product photos to the model', async () => {
  const calls: { inlineData?: { data: string }; text?: string }[][] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    if (!String(url).endsWith(':generateContent')) return catalogue();
    calls.push(JSON.parse(String(options?.body)).contents[0].parts);
    return Response.json({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }] } }],
    });
  });
  for (const strict of [false, true]) {
    const result = await ask(models[0], {
      viewKind: 'interior', lensMm: 12, strict, attempt: strict ? 2 : 1, tier: 'fast',
      edgeGuide: image, depthGuide: image, looks: [image.replace('AAAA', 'BBBB')],
      furniture: { standIns: 38, products: [{
        count: 38, kinds: ['seat'], colour: 'grey', label: 'Task chair', image: image.replace('AAAA', 'CCCC'),
        finishes: [{ role: 'Fabric', name: 'Graphite', hex: '#444444' }],
      }] },
    });
    expect(result.status).toBe(200);
  }
  const images = calls.map(parts => parts.flatMap(p => p.inlineData ? [p.inlineData.data] : []));
  expect(images).toEqual([['AAAA','AAAA','AAAA','CCCC','BBBB'], ['AAAA','AAAA','AAAA','BBBB']]);
  const prompt = calls[1].at(-1)?.text;
  expect(prompt).toContain('12 mm');
  expect(prompt).toContain('Graphite');
  expect(prompt).toContain('Image 3 shows depth');
  expect(prompt).toContain('image 4');
  expect(prompt).not.toMatch(/image 5|38 ×|finish reference in image/i);
});

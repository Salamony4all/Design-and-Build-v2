import { afterEach, describe, expect, it, vi } from 'vitest';

const calls: any[] = [];
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContent: async (args: any) => {
        calls.push(args);
        return { text: '{"items":[]}' };
      },
    };
  },
}));

import { createModelRuntime, requestImages } from '../src/model-runtime';
import { parseAIResponse, withoutNulls } from '../src/parser';

afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
});

describe('model runtime: several images in one request', () => {
  it('keeps the single-image request exactly as before', async () => {
    const rt = createModelRuntime({ providerId: 'p', providerType: 'gemini', apiKey: 'k' });
    await rt.generate({ prompt: 'P', imageBase64: 'AAA', imageMimeType: 'image/png', modelId: 'gemini-x' });
    expect(calls[0]).toEqual({ model: 'gemini-x', contents: ['P', { inlineData: { data: 'AAA', mimeType: 'image/png' } }] });
  });

  it('sends each image after its label, and asks Gemini for JSON', async () => {
    const rt = createModelRuntime({ providerId: 'p', providerType: 'gemini', apiKey: 'k' });
    await rt.generate({
      prompt: 'P',
      images: [
        { base64: 'A1', mimeType: 'image/png', label: 'c1:' },
        { base64: 'A2', mimeType: 'image/png', label: 'c2:' },
      ],
      modelId: 'gemini-x',
      json: true,
    });
    expect(calls[0].contents).toEqual([
      'P',
      'c1:',
      { inlineData: { data: 'A1', mimeType: 'image/png' } },
      'c2:',
      { inlineData: { data: 'A2', mimeType: 'image/png' } },
    ]);
    expect(calls[0].config).toEqual({ responseMimeType: 'application/json' });
  });

  it('sends labels and images to an OpenAI-compatible endpoint', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{}' } }] }) };
    });
    const rt = createModelRuntime({ providerId: 'p', providerType: 'openai-compatible', baseUrl: 'https://x.example/v1', apiKey: 'k' });
    await rt.generate({ prompt: 'P', images: [{ base64: 'A1', mimeType: 'image/png', label: 'c1:' }], modelId: 'm' });
    expect(bodies[0].messages[0].content).toEqual([
      { type: 'text', text: 'P' },
      { type: 'text', text: 'c1:' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,A1' } },
    ]);
    await rt.generate({ prompt: 'P', imageBase64: 'B', imageMimeType: 'image/jpeg', modelId: 'm' });
    expect(bodies[1].messages[0].content).toEqual([
      { type: 'text', text: 'P' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,B' } },
    ]);
  });

  it('lists the images of a request', () => {
    expect(requestImages({ prompt: '', modelId: 'm', imageBase64: 'A', imageMimeType: 'image/png' })).toEqual([{ base64: 'A', mimeType: 'image/png' }]);
    expect(requestImages({ prompt: '', modelId: 'm' })).toEqual([]);
  });
});

describe('AI response parser: nulls for missing values', () => {
  it('takes a shell answer with null names as absent fields', () => {
    const text = JSON.stringify({
      projectInfo: { name: null, estimatedArea: null },
      drawingCalibration: { orientation: 'landscape', rotationDeg: 0 },
      zones: [{ name: 'Bedroom', boundary: [[0, 0], [1, 0], [1, 1]], color: null }],
    });
    const parsed = parseAIResponse(text);
    expect(parsed.projectInfo).toEqual({});
    expect(parsed.zones[0].name).toBe('Bedroom');
    expect(parsed.zones[0].color).toBeUndefined();
  });

  it('still refuses a required value that is null', () => {
    expect(() => parseAIResponse(JSON.stringify({ zones: [{ name: null, boundary: [] }] }))).toThrow(/structural schema/);
  });

  it('drops nulls deep in objects and arrays', () => {
    expect(withoutNulls({ a: null, b: [1, null, { c: null, d: 2 }] })).toEqual({ b: [1, { d: 2 }] });
  });
});

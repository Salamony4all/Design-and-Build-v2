// Claude in the pure AI reader: its own Messages API (streamed, long answers, a time limit that
// keeps what was written), the OpenAI-compatible fallback to 4096, cut-off answers closed after
// their last complete piece, and the multipass passing the length and time to every pass.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnthropicRequestAdapter,
  OpenAiCompatibleRequestAdapter,
  createModelRuntime,
  isAnthropicApi,
  type AiModelRuntime,
  type ModelRequest,
} from '../src/model-runtime';
import { closeTruncatedJson } from '../src/parser';
import { parsePassAnswer, runMultipass, FIRST_PHASE_SHARE } from '../src/multipass-controller';

const CLAUDE = { providerId: 'p', providerType: 'openai-compatible' as const, baseUrl: 'https://api.anthropic.com/v1', apiKey: 'test-key' };

/** Claude's streamed answer, sent in small chunks; `hang` leaves the stream open (it errors on abort). */
function claudeStream(texts: string[], { stopReason = 'end_turn', hang = false } = {}) {
  const events = [
    { type: 'message_start', message: { model: 'claude-x', usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...texts.map((t) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })),
    ...(hang ? [] : [
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 20 } },
      { type: 'message_stop' },
    ]),
  ];
  const bytes = new TextEncoder().encode(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
  return (signal?: AbortSignal) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 9) controller.enqueue(bytes.subarray(i, i + 9));
      if (hang) signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
      else controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function claudeError(status: number, message: string) {
  return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }), { status });
}

afterEach(() => vi.unstubAllGlobals());

describe("Claude's own API", () => {
  it('is used for api.anthropic.com, the OpenAI-compatible adapter elsewhere', () => {
    expect(isAnthropicApi('https://api.anthropic.com/v1')).toBe(true);
    expect(isAnthropicApi(' https://api.anthropic.com ')).toBe(true);
    expect(isAnthropicApi('https://openrouter.ai/api/v1')).toBe(false);
    expect(createModelRuntime(CLAUDE)).toBeInstanceOf(AnthropicRequestAdapter);
    expect(createModelRuntime({ ...CLAUDE, baseUrl: 'https://openrouter.ai/api/v1' })).toBeInstanceOf(OpenAiCompatibleRequestAdapter);
  });

  it('sends the key, the version, a long answer limit and the pictures after their labels, streamed', async () => {
    const calls: { url: string; init: any }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: any) => {
      calls.push({ url, init });
      return claudeStream(['{"a":', '1}'])(init.signal);
    });
    const res = await createModelRuntime(CLAUDE).generate({
      prompt: 'P', images: [{ base64: 'A1', mimeType: 'image/png', label: 'c1:' }], modelId: 'claude-x', maxTokens: 32000, json: true,
    });
    expect(res).toEqual({ text: '{"a":1}' });
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].init.headers['x-api-key']).toBe('test-key');
    expect(calls[0].init.headers['anthropic-version']).toBe('2023-06-01');
    expect(calls[0].init.headers.Authorization).toBeUndefined();
    const body = JSON.parse(calls[0].init.body);
    expect(body).toMatchObject({ model: 'claude-x', max_tokens: 32000, stream: true });
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'P' },
      { type: 'text', text: 'c1:' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A1' } },
    ]);
  });

  it('keeps the legacy 4096 when no longer answer is asked for', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: any) => { bodies.push(JSON.parse(init.body)); return claudeStream(['{}'])(init.signal); });
    await createModelRuntime(CLAUDE).generate({ prompt: 'P', imageBase64: 'B', imageMimeType: 'image/jpeg', modelId: 'claude-x' });
    expect(bodies[0].max_tokens).toBe(4096);
    expect(bodies[0].messages[0].content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'B' } });
  });

  it('says when the answer stopped at the length limit', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: any) => claudeStream(['{"walls":[{"id":"w1"'], { stopReason: 'max_tokens' })(init.signal));
    const res = await createModelRuntime(CLAUDE).generate({ prompt: 'P', modelId: 'claude-x', maxTokens: 100 });
    expect(res).toEqual({ text: '{"walls":[{"id":"w1"', truncated: 'length' });
  });

  it('keeps what was written when the time limit comes first', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: any) => claudeStream(['{"walls":[{"id":"w1","start":[0,0],"end":[1,0]},', '{"id":"w2"'], { hang: true })(init.signal));
    const res = await createModelRuntime(CLAUDE).generate({ prompt: 'P', modelId: 'claude-x', timeoutMs: 60 });
    expect(res.truncated).toBe('time');
    expect(res.text).toBe('{"walls":[{"id":"w1","start":[0,0],"end":[1,0]},{"id":"w2"');
  });

  it('gives up with a clear message when nothing came in time', async () => {
    vi.stubGlobal('fetch', async (_url: string, init: any) => claudeStream([], { hang: true })(init.signal));
    await expect(createModelRuntime(CLAUDE).generate({ prompt: 'P', modelId: 'claude-x', timeoutMs: 1000 })).rejects.toThrow(/did not answer within 1 s/);
  });

  it("passes Claude's refusal on (no credit), so the reason can be told", async () => {
    vi.stubGlobal('fetch', async () => claudeError(400, 'Your credit balance is too low to access the Anthropic API.'));
    await expect(createModelRuntime(CLAUDE).generate({ prompt: 'P', modelId: 'claude-x', maxTokens: 32000 }))
      .rejects.toThrow(/Claude API error \(400\): Your credit balance is too low/);
  });

  it('asks an older model with a shorter answer limit again within it', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return bodies.length === 1
        ? claudeError(400, 'max_tokens: 32000 > 8192, which is the maximum allowed number of output tokens for claude-old')
        : claudeStream(['{}'])(init.signal);
    });
    const res = await createModelRuntime(CLAUDE).generate({ prompt: 'P', modelId: 'claude-old', maxTokens: 32000 });
    expect(res.text).toBe('{}');
    expect(bodies.map((b) => b.max_tokens)).toEqual([32000, 8192]);
  });

  it('refuses a picture type Claude does not read', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('should not be called'); });
    await expect(createModelRuntime(CLAUDE).generate({ prompt: 'P', imageBase64: 'X', imageMimeType: 'application/pdf', modelId: 'claude-x' }))
      .rejects.toThrow(/PNG, JPEG, GIF or WebP/);
  });

  it('reads a whole (not streamed) message too', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ content: [{ type: 'text', text: '{"x":1}' }], stop_reason: 'end_turn' }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    expect(await createModelRuntime(CLAUDE).generate({ prompt: 'P', modelId: 'claude-x' })).toEqual({ text: '{"x":1}' });
  });
});

describe('OpenAI-compatible endpoints asked for a longer answer', () => {
  const OPENAI = { providerId: 'p', providerType: 'openai-compatible' as const, baseUrl: 'https://x.example/v1', apiKey: 'k' };

  it('ask for at most 16384, and again with 4096 when the endpoint refuses', async () => {
    const bodies: any[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body));
      return bodies.length === 1
        ? { ok: false, status: 400, text: async () => 'max_tokens is too large' }
        : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{}' }, finish_reason: 'length' }] }) };
    });
    const res = await createModelRuntime(OPENAI).generate({ prompt: 'P', modelId: 'm', maxTokens: 32000 });
    expect(bodies.map((b) => b.max_tokens)).toEqual([16384, 4096]);
    expect(res).toEqual({ text: '{}', truncated: 'length' });
  });
});

describe('a cut-off answer closed after its last complete piece', () => {
  it('keeps the complete walls and drops the half-written one', () => {
    const cut = '{"walls":[{"id":"w1","start":[0,0],"end":[4,0]},{"id":"w2","start":[4,0],"end":[4';
    expect(JSON.parse(closeTruncatedJson(cut)!)).toEqual({ walls: [{ id: 'w1', start: [0, 0], end: [4, 0] }] });
  });

  it('keeps complete fields and lists before the cut, and never a half outline', () => {
    const cut = '```json\n{"walls":[{"id":"w1","start":[0,0],"end":[4,0]}],"zones":[{"name":"Lobby","boundary":[[0,0],[4,0],[4,';
    expect(JSON.parse(closeTruncatedJson(cut)!)).toEqual({ walls: [{ id: 'w1', start: [0, 0], end: [4, 0] }] });
    const later = '{"walls":[],"zones":[{"name":"Lobby","boundary":[[0,0],[4,0],[4,4]]},{"name":"Office","boundary":[[4,';
    expect(JSON.parse(closeTruncatedJson(later)!).zones).toEqual([{ name: 'Lobby', boundary: [[0, 0], [4, 0], [4, 4]] }]);
  });

  it('is null for an answer that closes, or with nothing complete', () => {
    expect(closeTruncatedJson('{"walls":[]}')).toBeNull();
    expect(closeTruncatedJson('{"walls":[{"id":"w1","start":[0,')).toBeNull();
    expect(closeTruncatedJson('no json')).toBeNull();
  });

  it('is not fooled by brackets inside text', () => {
    const cut = '{"zones":[{"name":"Room [A] {x}","boundary":[[0,0],[1,0],[1,1]]},{"name":"B';
    expect(JSON.parse(closeTruncatedJson(cut)!).zones).toEqual([{ name: 'Room [A] {x}', boundary: [[0, 0], [1, 0], [1, 1]] }]);
  });

  it('parses a pass answer and says when it was cut off', () => {
    const whole = parsePassAnswer('{"walls":[{"start":[0,0],"end":[1,0]}]}');
    expect(whole.cutOff).toBeUndefined();
    expect(whole.parsed.walls).toHaveLength(1);
    const cut = parsePassAnswer('{"walls":[{"start":[0,0],"end":[1,0]},{"start":[1,', 'time');
    expect(cut.cutOff).toBe('time');
    expect(cut.parsed.walls).toHaveLength(1);
    expect(() => parsePassAnswer('{"walls":[{"start":[0,', 'length')).toThrow(/cut off at the length limit/);
  });
});

describe('multipass: long answers and a time budget for every pass', () => {
  const CORE = 'Extract ONLY the Walls';

  function fakeRuntime(seen: ModelRequest[]): AiModelRuntime {
    return {
      providerType: 'openai-compatible',
      async generate(req) {
        seen.push(req);
        if (req.prompt.includes(CORE)) {
          return { text: '{"walls":[{"id":"w1","start":[0,0],"end":[4,0]},{"id":"w2","start":[4,0],"end":[4', truncated: 'length' };
        }
        return { text: '{}' };
      },
    };
  }

  it('keeps the walls written before the cut, says so, and gives each phase its share of the time', async () => {
    const seen: ModelRequest[] = [];
    const t0 = Date.now();
    const res = await runMultipass(fakeRuntime(seen), {
      runId: 'r1', imageBase64: 'A', imageMimeType: 'image/png', modelId: 'claude-x', maxTokens: 32000, deadlineAt: t0 + 100_000,
    });
    expect(res.phases.core?.walls).toHaveLength(1);
    const core = res.passes.find((p) => p.passId === 'core')!;
    expect(core.status).toBe('completed');
    expect(core.cutOff).toBe('length');
    expect(seen).toHaveLength(4);
    expect(seen.every((r) => r.maxTokens === 32000)).toBe(true);
    const coreReq = seen.find((r) => r.prompt.includes(CORE))!;
    expect(coreReq.timeoutMs!).toBeLessThanOrEqual(100_000 * FIRST_PHASE_SHARE);
    expect(coreReq.timeoutMs!).toBeGreaterThan(100_000 * FIRST_PHASE_SHARE - 5_000);
    const ffeReq = seen.find((r) => r.prompt.includes('Interior AI Architect'))!;
    expect(ffeReq.timeoutMs!).toBeGreaterThan(100_000 * FIRST_PHASE_SHARE);
  });

  it('sends no length or time when the request sets none (legacy)', async () => {
    const seen: ModelRequest[] = [];
    await runMultipass(fakeRuntime(seen), { runId: 'r2', imageBase64: 'A', imageMimeType: 'image/png', modelId: 'm' });
    expect(seen.every((r) => !('maxTokens' in r) && !('timeoutMs' in r))).toBe(true);
  });
});

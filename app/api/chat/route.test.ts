import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readChatEvents, type ChatEvent } from '@/lib/chat-events';

// The OpenAI client is replaced wholesale: these tests never reach the network.
const { create, retrieve } = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn() }));

vi.mock('openai', () => {
  class APIConnectionError extends Error {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  return {
    default: class FakeOpenAI {
      responses = { create };
      models = { retrieve };
    },
    APIConnectionError,
    APIConnectionTimeoutError,
  };
});

import { APIConnectionError, APIConnectionTimeoutError } from 'openai';
import { resetBackend } from '@/lib/backend';
import { CHAT_RATE_RULES } from '@/lib/rate-limit';
import { POST } from './route';

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request('http://localhost/api/chat', {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  );

/** An error shaped like the openai SDK's APIError. */
const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

const textReply = (id: string) =>
  streamOf(
    { type: 'response.output_text.delta', delta: 'Hello.' },
    { type: 'response.completed', response: { id } }
  );

async function eventsOf(response: Response) {
  const events: ChatEvent[] = [];
  for await (const event of readChatEvents(response.body!)) {
    events.push(event);
  }
  return events;
}

const streamOf = (...events: object[]) =>
  (async function* play() {
    yield* events;
  })();

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  vi.stubEnv('OPENAI_MODEL', '');
  vi.stubEnv('CHAT_DAILY_BUDGET', '');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('KV_REST_API_URL', '');
  resetBackend();
  retrieve.mockResolvedValue({ id: 'gpt-6-luna' });
});

afterEach(() => {
  vi.unstubAllEnvs();
  create.mockReset();
  retrieve.mockReset();
});

describe('POST /api/chat', () => {
  it.each([
    ['a body that is not JSON', 'nope'],
    ['a missing message', {}],
    ['a blank message', { message: '   ' }],
    ['an oversized message', { message: 'x'.repeat(1001) }],
    ['a non-string previousResponseId', { message: 'hi', previousResponseId: 42 }],
  ])('rejects %s with 400 and does not call the API', async (_, body) => {
    const response = await post(body);

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects an oversized body with 413 before parsing it', async () => {
    const response = await post(JSON.stringify({ message: 'hi', padding: 'x'.repeat(9000) }));

    expect(response.status).toBe(413);
    expect(create).not.toHaveBeenCalled();
  });

  it('answers 503 "unavailable" when the API key is missing, without calling the API', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');

    const response = await post({ message: 'hi' });

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: 'The live model is unavailable.',
      code: 'unavailable',
      reason: 'not_configured',
    });
    expect(retrieve).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('answers 503 when the health probe says the credential is rejected', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    retrieve.mockRejectedValue(apiError(401, 'Incorrect API key provided: sk-secret'));

    const response = await post({ message: 'hi' });
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(body)).toMatchObject({ code: 'unavailable', reason: 'credential_rejected' });
    expect(body).not.toContain('sk-secret');
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('sk-secret');
    expect(create).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('probes once, not once per message', async () => {
    create.mockImplementation(async () => textReply('resp_1'));

    await eventsOf(await post({ message: 'one' }));
    await eventsOf(await post({ message: 'two' }));

    expect(retrieve).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('caps output tokens on every request to the model', async () => {
    create.mockImplementation(async () => textReply('resp_1'));

    await eventsOf(await post({ message: 'hi' }));

    expect(create.mock.calls[0][0].max_output_tokens).toBe(1024);
  });

  it('rate limits per visitor address with 429 and Retry-After', async () => {
    create.mockImplementation(async () => textReply('resp_1'));
    const burst = CHAT_RATE_RULES[0].limit;
    const visitor = { 'x-forwarded-for': '203.0.113.7' };

    for (let i = 0; i < burst; i += 1) {
      expect((await post({ message: 'hi' }, visitor)).status).toBe(200);
    }
    const limited = await post({ message: 'hi' }, visitor);

    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ code: 'rate_limited' });
    expect(create).toHaveBeenCalledTimes(burst);

    // Someone else is not affected.
    expect((await post({ message: 'hi' }, { 'x-forwarded-for': '198.51.100.9' })).status).toBe(200);
  });

  it('stops calling the model once the daily budget is spent', async () => {
    vi.stubEnv('CHAT_DAILY_BUDGET', '2');
    create.mockImplementation(async () => textReply('resp_1'));
    const from = (n: number) => ({ 'x-forwarded-for': `203.0.113.${n}` });

    expect((await post({ message: 'hi' }, from(1))).status).toBe(200);
    expect((await post({ message: 'hi' }, from(2))).status).toBe(200);
    const spent = await post({ message: 'hi' }, from(3));

    expect(spent.status).toBe(503);
    expect(await spent.json()).toMatchObject({ code: 'unavailable', reason: 'budget_exhausted' });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('treats CHAT_DAILY_BUDGET=0 as an off switch', async () => {
    vi.stubEnv('CHAT_DAILY_BUDGET', '0');

    const response = await post({ message: 'hi' });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ reason: 'budget_exhausted' });
    expect(retrieve).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('streams text, map actions and the response id as NDJSON', async () => {
    create
      .mockResolvedValueOnce(
        streamOf(
          {
            type: 'response.output_item.done',
            item: {
              type: 'function_call',
              call_id: 'call_a',
              name: 'update_map',
              arguments: '{"longitude":-0.1276,"latitude":51.5072,"zoom":10}',
            },
          },
          { type: 'response.completed', response: { id: 'resp_tools' } }
        )
      )
      .mockResolvedValueOnce(
        streamOf(
          { type: 'response.output_text.delta', delta: 'London it is.' },
          { type: 'response.completed', response: { id: 'resp_final' } }
        )
      );

    const response = await post({ message: 'London please', previousResponseId: 'resp_prev' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/x-ndjson');
    expect(await eventsOf(response)).toEqual([
      {
        type: 'map',
        action: {
          type: 'update_map',
          center: { longitude: -0.1276, latitude: 51.5072, zoom: 10 },
        },
      },
      { type: 'text', delta: 'London it is.' },
      { type: 'done', responseId: 'resp_final' },
    ]);

    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0][0]).toMatchObject({
      model: 'gpt-6-luna',
      stream: true,
      previous_response_id: 'resp_prev',
      input: [{ role: 'user', content: 'London please' }],
    });
    expect(create.mock.calls[1][0]).toMatchObject({ previous_response_id: 'resp_tools' });
  });

  it('uses OPENAI_MODEL when set', async () => {
    vi.stubEnv('OPENAI_MODEL', 'my-model');
    create.mockResolvedValueOnce(
      streamOf({ type: 'response.completed', response: { id: 'resp_1' } })
    );

    await eventsOf(await post({ message: 'hi' }));

    expect(create.mock.calls[0][0].model).toBe('my-model');
  });

  it('ends the stream with a generic error event when one request goes wrong', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    create.mockRejectedValueOnce(apiError(400, 'Previous response not found: sk-secret'));
    create.mockImplementation(async () => textReply('resp_ok'));

    const response = await post({ message: 'hi', previousResponseId: 'resp_gone' });
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toBe(
      `${JSON.stringify({ type: 'error', message: 'Something went wrong talking to the model.' })}\n`
    );
    expect(body).not.toContain('sk-secret');
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();

    // A 400 is about that request. It must not take the backend offline for everyone.
    expect((await post({ message: 'hi' })).status).toBe(200);
  });

  it.each([
    ['a 401', () => apiError(401, 'upstream detail: sk-secret'), 'credential_rejected'],
    ['a 429', () => apiError(429, 'upstream detail: sk-secret'), 'rate_limited'],
    ['a 503', () => apiError(503, 'upstream detail: sk-secret'), 'upstream_error'],
    ['a timeout', () => new APIConnectionTimeoutError(), 'timeout'],
    ['a dropped connection', () => new APIConnectionError({}), 'upstream_error'],
  ])(
    'marks the backend unavailable when a turn fails with %s, and stops sending to it',
    async (_, makeError, reason) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      create.mockRejectedValueOnce(makeError());

      const first = await post({ message: 'hi' });
      const body = await first.text();

      expect(body).toBe(
        `${JSON.stringify({
          type: 'error',
          message: 'Something went wrong talking to the model.',
          code: 'unavailable',
        })}\n`
      );

      const second = await post({ message: 'hi again' });

      expect(second.status).toBe(503);
      expect(await second.json()).toMatchObject({ code: 'unavailable', reason });
      expect(create).toHaveBeenCalledTimes(1);
      consoleError.mockRestore();
    }
  );
});

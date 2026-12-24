import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readChatEvents, type ChatEvent } from '@/lib/chat-events';

// The OpenAI client is replaced wholesale: these tests never reach the network.
const create = vi.hoisted(() => vi.fn());

vi.mock('openai', () => ({
  default: class FakeOpenAI {
    responses = { create };
  },
}));

import { POST } from './route';

const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/chat', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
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
});

afterEach(() => {
  vi.unstubAllEnvs();
  create.mockReset();
});

describe('POST /api/chat', () => {
  it.each([
    ['a body that is not JSON', 'nope'],
    ['a missing message', {}],
    ['a blank message', { message: '   ' }],
    ['an oversized message', { message: 'x'.repeat(2001) }],
    ['a non-string previousResponseId', { message: 'hi', previousResponseId: 42 }],
  ])('rejects %s with 400 and does not call the API', async (_, body) => {
    const response = await post(body);

    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('says so when the API key is missing', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');

    const response = await post({ message: 'hi' });

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'OPENAI_API_KEY is not set on the server' });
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

  it('ends the stream with a generic error event when the API call fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    create.mockRejectedValueOnce(new Error('401 Incorrect API key provided: sk-secret'));

    const response = await post({ message: 'hi' });
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toBe(
      `${JSON.stringify({ type: 'error', message: 'Something went wrong talking to the model.' })}\n`
    );
    expect(body).not.toContain('sk-secret');
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

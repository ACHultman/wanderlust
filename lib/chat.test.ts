import { describe, expect, it } from 'vitest';
import type {
  ResponseCreateParamsStreaming,
  ResponseStreamEvent,
} from 'openai/resources/responses/responses';
import type { ChatEvent } from './chat-events';
import { MAX_TOOL_ROUNDS, openaiTools, runChatTurn, type CreateResponseStream } from './chat';

// The fakes below follow the Responses API streaming event shapes as typed by the
// openai SDK, trimmed to the fields runChatTurn reads. Nothing here calls the network.
const fake = (event: object) => event as ResponseStreamEvent;

const textDelta = (delta: string) => fake({ type: 'response.output_text.delta', delta });

const functionCall = (call_id: string, name: string, args: unknown) =>
  fake({
    type: 'response.output_item.done',
    item: {
      type: 'function_call',
      id: `fc_${call_id}`,
      call_id,
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args),
      status: 'completed',
    },
  });

const messageDone = () =>
  fake({ type: 'response.output_item.done', item: { type: 'message', id: 'msg_1' } });

const completed = (id: string) => fake({ type: 'response.completed', response: { id } });

/** A fake `responses.create` that plays back one scripted stream per call. */
function scripted(...rounds: ResponseStreamEvent[][]) {
  const requests: ResponseCreateParamsStreaming[] = [];
  const createStream: CreateResponseStream = async (params) => {
    requests.push(structuredClone(params));
    const events = rounds[requests.length - 1];
    if (!events) {
      throw new Error(`Unexpected request #${requests.length}`);
    }
    return (async function* play() {
      yield* events;
    })();
  };
  return { createStream, requests };
}

async function run(
  createStream: CreateResponseStream,
  options: { message?: string; previousResponseId?: string | null; model?: string } = {}
) {
  const events: ChatEvent[] = [];
  const responseId = await runChatTurn({
    createStream,
    message: 'Take me to Paris',
    ...options,
    emit: (event) => events.push(event),
  });
  return { events, responseId };
}

describe('openaiTools', () => {
  it('declares the map tools as strict function tools', () => {
    expect(openaiTools.map((tool) => [tool.type, tool.name, tool.strict])).toEqual([
      ['function', 'update_map', true],
      ['function', 'add_marker', true],
    ]);
  });
});

describe('runChatTurn', () => {
  it('applies each tool call as it arrives, before the response has finished', async () => {
    const seenAtCompletion: number[] = [];
    const events: ChatEvent[] = [];
    const createStream: CreateResponseStream = async (params) =>
      (async function* play() {
        if (params.previous_response_id) {
          yield completed('resp_2');
          return;
        }
        yield functionCall('call_a', 'add_marker', { longitude: 1, latitude: 2, label: 'A' });
        seenAtCompletion.push(events.length);
        yield functionCall('call_b', 'add_marker', { longitude: 3, latitude: 4, label: 'B' });
        seenAtCompletion.push(events.length);
        yield completed('resp_1');
      })();

    await runChatTurn({ createStream, message: 'hi', emit: (event) => events.push(event) });

    expect(seenAtCompletion).toEqual([1, 2]);
  });

  it('streams a plain text reply and returns the response id', async () => {
    const { createStream, requests } = scripted([
      textDelta('Hello'),
      textDelta(' there'),
      messageDone(),
      completed('resp_1'),
    ]);

    const { events, responseId } = await run(createStream, { model: 'some-model' });

    expect(events).toEqual([
      { type: 'text', delta: 'Hello' },
      { type: 'text', delta: ' there' },
    ]);
    expect(responseId).toBe('resp_1');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: 'some-model',
      stream: true,
      input: [{ role: 'user', content: 'Take me to Paris' }],
      previous_response_id: null,
      tool_choice: 'auto',
      tools: openaiTools,
    });
    expect(requests[0].instructions).toContain('update_map');
  });

  it('continues an existing conversation from previousResponseId', async () => {
    const { createStream, requests } = scripted([textDelta('Sure'), completed('resp_2')]);

    await run(createStream, { previousResponseId: 'resp_1' });

    expect(requests[0].previous_response_id).toBe('resp_1');
  });

  it('runs tool calls, emits map actions, and sends outputs back chained to the response', async () => {
    const { createStream, requests } = scripted(
      [
        functionCall('call_a', 'update_map', { longitude: 2.35, latitude: 48.85, zoom: 11 }),
        functionCall('call_b', 'add_marker', {
          longitude: 2.2945,
          latitude: 48.8584,
          label: 'Eiffel Tower',
        }),
        completed('resp_tools'),
      ],
      [textDelta('Welcome to Paris.'), completed('resp_final')]
    );

    const { events, responseId } = await run(createStream, { previousResponseId: 'resp_0' });

    expect(events).toEqual([
      {
        type: 'map',
        action: { type: 'update_map', center: { longitude: 2.35, latitude: 48.85, zoom: 11 } },
      },
      {
        type: 'map',
        action: {
          type: 'add_marker',
          marker: { location: { lat: 48.8584, lng: 2.2945 }, label: 'Eiffel Tower' },
        },
      },
      { type: 'text', delta: 'Welcome to Paris.' },
    ]);
    expect(responseId).toBe('resp_final');

    expect(requests).toHaveLength(2);
    expect(requests[0].previous_response_id).toBe('resp_0');
    expect(requests[1].previous_response_id).toBe('resp_tools');
    expect(requests[1].input).toEqual([
      {
        type: 'function_call_output',
        call_id: 'call_a',
        output: 'Map updated to center: 2.35, 48.85 with zoom 11',
      },
      {
        type: 'function_call_output',
        call_id: 'call_b',
        output: 'Marker added at 2.2945, 48.8584 with label "Eiffel Tower"',
      },
    ]);
  });

  it('separates text written before and after a tool round', async () => {
    const { createStream } = scripted(
      [
        textDelta('Let me show you.'),
        functionCall('call_a', 'update_map', { longitude: 0, latitude: 0, zoom: 2 }),
        completed('resp_1'),
      ],
      [textDelta('Here'), textDelta(' it is.'), completed('resp_2')]
    );

    const { events } = await run(createStream);
    const text = events.flatMap((event) => (event.type === 'text' ? [event.delta] : [])).join('');

    expect(text).toBe('Let me show you.\n\nHere it is.');
  });

  it('reports bad tool calls to the model instead of touching the map', async () => {
    const { createStream, requests } = scripted(
      [
        functionCall('call_a', 'update_map', { longitude: 2.35, latitude: 148.85, zoom: 11 }),
        functionCall('call_b', 'add_marker', '{"longitude": 2.29, "lat'),
        functionCall('call_c', 'launch_rocket', {}),
        completed('resp_1'),
      ],
      [textDelta('Sorry about that.'), completed('resp_2')]
    );

    const { events, responseId } = await run(createStream);

    expect(events).toEqual([{ type: 'text', delta: 'Sorry about that.' }]);
    expect(responseId).toBe('resp_2');
    expect(requests[1].input).toEqual([
      {
        type: 'function_call_output',
        call_id: 'call_a',
        output: expect.stringMatching(/^Invalid arguments/),
      },
      {
        type: 'function_call_output',
        call_id: 'call_b',
        output: expect.stringMatching(/^Invalid arguments/),
      },
      { type: 'function_call_output', call_id: 'call_c', output: 'Unknown tool: launch_rocket' },
    ]);
  });

  it('forces a text answer on the last round so every tool call gets an output', async () => {
    const toolRound = (n: number) => [
      functionCall(`call_${n}`, 'add_marker', { longitude: n, latitude: n, label: `Stop ${n}` }),
      completed(`resp_${n}`),
    ];
    const rounds = Array.from({ length: MAX_TOOL_ROUNDS }, (_, n) => toolRound(n));
    const { createStream, requests } = scripted(...rounds, [
      textDelta('Done.'),
      completed('resp_final'),
    ]);

    const { events, responseId } = await run(createStream);

    expect(requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
    expect(requests.map((request) => request.tool_choice)).toEqual([
      ...Array(MAX_TOOL_ROUNDS).fill('auto'),
      'none',
    ]);
    expect(events.filter((event) => event.type === 'map')).toHaveLength(MAX_TOOL_ROUNDS);
    expect(responseId).toBe('resp_final');
  });

  it('streams refusals as text', async () => {
    const { createStream } = scripted([
      fake({ type: 'response.refusal.delta', delta: "I can't help with that." }),
      completed('resp_1'),
    ]);

    expect((await run(createStream)).events).toEqual([
      { type: 'text', delta: "I can't help with that." },
    ]);
  });

  it('keeps what already streamed, and the previous id, when a response is cut off', async () => {
    const { createStream, requests } = scripted([
      textDelta('Paris is'),
      functionCall('call_a', 'update_map', { longitude: 2.35, latitude: 48.85, zoom: 11 }),
      fake({ type: 'response.incomplete', response: { id: 'resp_cut' } }),
    ]);

    const { events, responseId } = await run(createStream, { previousResponseId: 'resp_0' });

    // A call that arrived whole before the cut-off has already moved the map. It is
    // not sent back: the cut-off response is abandoned and the turn ends there.
    expect(events).toEqual([
      { type: 'text', delta: 'Paris is' },
      {
        type: 'map',
        action: { type: 'update_map', center: { longitude: 2.35, latitude: 48.85, zoom: 11 } },
      },
    ]);
    expect(responseId).toBe('resp_0');
    expect(requests).toHaveLength(1);
  });

  it('throws on a failed response', async () => {
    const { createStream } = scripted([
      fake({
        type: 'response.failed',
        response: { id: 'resp_1', error: { code: 'server_error', message: 'boom' } },
      }),
    ]);

    await expect(run(createStream)).rejects.toThrow('Response failed: boom');
  });

  it('throws on a stream error event', async () => {
    const { createStream } = scripted([
      textDelta('Hel'),
      fake({ type: 'error', code: 'rate_limit_exceeded', message: 'slow down', param: null }),
    ]);

    await expect(run(createStream)).rejects.toThrow('Stream error: slow down');
  });

  it('throws if the stream ends without completing', async () => {
    const { createStream } = scripted([textDelta('Hel')]);

    await expect(run(createStream)).rejects.toThrow('without a response.completed event');
  });

  it('passes the abort signal through to the API call', async () => {
    const controller = new AbortController();
    let received: AbortSignal | undefined;
    const createStream: CreateResponseStream = async (_, options) => {
      received = options?.signal;
      return (async function* play() {
        yield completed('resp_1');
      })();
    };

    await runChatTurn({ createStream, message: 'hi', signal: controller.signal, emit: () => {} });

    expect(received).toBe(controller.signal);
  });
});

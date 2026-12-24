import type { ResponseStreamEvent } from 'openai/resources/responses/responses';
import { runChatTurn, type CreateResponseStream } from './chat';
import type { ChatEvent } from './chat-events';
import type { Recording } from './recordings';

/**
 * Plays a recording back as if it were a live reply.
 *
 * A recording is turned into the Responses API stream events a model would have sent
 * (function calls, then text deltas) and handed to `runChatTurn`, the same loop the
 * server runs against the real API. So the tool calls are parsed, validated and
 * executed by the same handlers, and what comes out is the same `ChatEvent` stream
 * the browser reads from /api/chat. Only the source of the events differs.
 */

export type ReplayPacing = {
  /** Pause before the first event of each round, standing in for the model thinking. */
  roundDelayMs: number;
  /** Pause between tool calls. */
  callDelayMs: number;
  /** Pause between words of text. */
  wordDelayMs: number;
};

export const DEFAULT_PACING: ReplayPacing = {
  roundDelayMs: 500,
  callDelayMs: 280,
  wordDelayMs: 28,
};

export const NO_PACING: ReplayPacing = { roundDelayMs: 0, callDelayMs: 0, wordDelayMs: 0 };

export type ReplayOptions = {
  pacing?: ReplayPacing;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Text split so that joining the pieces gives the text back exactly. */
export function splitIntoDeltas(text: string): string[] {
  return text.match(/\s*\S+\s*/g) ?? (text ? [text] : []);
}

// Trimmed to the fields `runChatTurn` reads, like the fakes in lib/chat.test.ts.
const streamEvent = (event: object) => event as ResponseStreamEvent;

/**
 * A stand-in for `client.responses.create({ stream: true })` that answers the nth
 * request of a turn with the nth round of the recording.
 */
export function recordingStream(
  recording: Recording,
  { pacing = DEFAULT_PACING, signal, sleep = defaultSleep }: ReplayOptions = {}
): CreateResponseStream {
  let request = 0;

  return async () => {
    const index = request;
    request += 1;
    const round = recording.rounds[index];

    if (!round) {
      throw new Error(`Recording "${recording.id}" has no round ${index + 1}`);
    }

    return (async function* play(): AsyncGenerator<ResponseStreamEvent> {
      await sleep(pacing.roundDelayMs, signal);

      for (const [n, call] of (round.calls ?? []).entries()) {
        if (n > 0) {
          await sleep(pacing.callDelayMs, signal);
        }
        const callId = `call_${recording.id}_${index}_${n}`;
        yield streamEvent({
          type: 'response.output_item.done',
          item: {
            type: 'function_call',
            id: `fc_${callId}`,
            call_id: callId,
            name: call.name,
            arguments: JSON.stringify(call.arguments),
            status: 'completed',
          },
        });
      }

      for (const delta of splitIntoDeltas(round.text ?? '')) {
        await sleep(pacing.wordDelayMs, signal);
        yield streamEvent({ type: 'response.output_text.delta', delta });
      }

      yield streamEvent({
        type: 'response.completed',
        response: { id: `replay_${recording.id}_${index}` },
      });
    })();
  };
}

/**
 * The chat events for one replayed turn, ending with `done`. The response id in `done`
 * is always null: a recording is not a conversation the live model can continue.
 */
export async function* replayEvents(
  recording: Recording,
  options: ReplayOptions = {}
): AsyncGenerator<ChatEvent> {
  const queue: ChatEvent[] = [];
  let wake: (() => void) | null = null;
  let finished = false;
  let failure: unknown = null;

  const turn = runChatTurn({
    createStream: recordingStream(recording, options),
    message: recording.prompt,
    signal: options.signal,
    emit: (event) => {
      queue.push(event);
      wake?.();
    },
  })
    .catch((error) => {
      failure = error;
    })
    .finally(() => {
      finished = true;
      wake?.();
    });

  for (;;) {
    while (queue.length > 0) {
      yield queue.shift()!;
    }
    if (finished) {
      break;
    }
    await new Promise<void>((resolve) => {
      wake = resolve;
    });
    wake = null;
  }

  await turn;
  if (failure) {
    throw failure;
  }
  yield { type: 'done', responseId: null };
}

/** Plain text delivered as a streamed reply, for the app's own messages while replaying. */
export async function* textEvents(
  text: string,
  { pacing = DEFAULT_PACING, signal, sleep = defaultSleep }: ReplayOptions = {}
): AsyncGenerator<ChatEvent> {
  for (const delta of splitIntoDeltas(text)) {
    await sleep(pacing.wordDelayMs, signal);
    yield { type: 'text', delta };
  }
  yield { type: 'done', responseId: null };
}

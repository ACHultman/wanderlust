import { z } from 'zod';
import { mapActionSchema } from './map-tools';

/**
 * What /api/chat streams to the browser: one JSON object per line (NDJSON).
 */
export const chatEventSchema = z.discriminatedUnion('type', [
  /** A piece of the assistant's reply. */
  z.object({ type: z.literal('text'), delta: z.string() }),
  /** The model called a map tool; apply this to the map. */
  z.object({ type: z.literal('map'), action: mapActionSchema }),
  /** The turn is over. Send `responseId` back with the next message to continue. */
  z.object({ type: z.literal('done'), responseId: z.string().nullable() }),
  /**
   * The turn failed. `code: 'unavailable'` means the model backend itself is down (as
   * opposed to this one request going wrong), so the browser should stop sending to it.
   */
  z.object({
    type: z.literal('error'),
    message: z.string(),
    code: z.literal('unavailable').optional(),
  }),
]);

export type ChatEvent = z.infer<typeof chatEventSchema>;

export function encodeChatEvent(event: ChatEvent): string {
  return `${JSON.stringify(event)}\n`;
}

/**
 * Reads a streamed NDJSON body and yields the chat events in it. Lines can be split
 * across chunks anywhere, including inside a multi-byte character. Lines that are not
 * valid chat events are skipped.
 */
export async function* readChatEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  function* drain(final: boolean): Generator<ChatEvent> {
    const lines = buffer.split('\n');
    buffer = final ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      const event = parseChatEvent(line);
      if (event) {
        yield event;
      }
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      yield* drain(false);
    }
    buffer += decoder.decode();
    yield* drain(true);
  } finally {
    reader.releaseLock();
  }
}

function parseChatEvent(line: string): ChatEvent | null {
  if (!line.trim()) {
    return null;
  }
  try {
    const parsed = chatEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

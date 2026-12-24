import { describe, expect, it } from 'vitest';
import { encodeChatEvent, readChatEvents, type ChatEvent } from './chat-events';

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(chunk));
      controller.close();
    },
  });
}

async function collect(chunks: Uint8Array[]) {
  const events: ChatEvent[] = [];
  for await (const event of readChatEvents(streamOf(chunks))) {
    events.push(event);
  }
  return events;
}

const events: ChatEvent[] = [
  { type: 'text', delta: 'Bienvenue à Paris 🗼' },
  {
    type: 'map',
    action: { type: 'update_map', center: { longitude: 2.35, latitude: 48.85, zoom: 11 } },
  },
  { type: 'text', delta: 'line one\nline two' },
  { type: 'done', responseId: 'resp_123' },
];

const bytes = new TextEncoder().encode(events.map(encodeChatEvent).join(''));

describe('readChatEvents', () => {
  it('reads events from a single chunk', async () => {
    expect(await collect([bytes])).toEqual(events);
  });

  it('reads the same events however the bytes are split', async () => {
    // One byte per chunk splits every line and every multi-byte character.
    const oneByteChunks = Array.from(bytes, (byte) => Uint8Array.of(byte));
    expect(await collect(oneByteChunks)).toEqual(events);

    for (const size of [2, 3, 7, 64]) {
      const chunks: Uint8Array[] = [];
      for (let i = 0; i < bytes.length; i += size) {
        chunks.push(bytes.slice(i, i + size));
      }
      expect(await collect(chunks)).toEqual(events);
    }
  });

  it('reads a final line that has no trailing newline', async () => {
    const text = JSON.stringify({ type: 'done', responseId: null });
    expect(await collect([new TextEncoder().encode(text)])).toEqual([
      { type: 'done', responseId: null },
    ]);
  });

  it('skips blank lines, invalid JSON and unknown events', async () => {
    const text = [
      '',
      'not json',
      JSON.stringify({ type: 'mystery' }),
      JSON.stringify({ type: 'map', action: { type: 'add_marker', marker: { label: 'x' } } }),
      JSON.stringify({ type: 'text', delta: 'ok' }),
    ].join('\n');

    expect(await collect([new TextEncoder().encode(text)])).toEqual([
      { type: 'text', delta: 'ok' },
    ]);
  });
});

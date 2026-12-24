import { describe, expect, it } from 'vitest';
import type { ChatEvent } from './chat-events';
import { chatEventSchema } from './chat-events';
import { MAX_TOOL_ROUNDS } from './chat';
import { INITIAL_MAP_STATE, applyMapAction, isMapToolName, mapTools } from './map-tools';
import {
  matchRecording,
  recordingById,
  RECORDINGS,
  SUGGESTED_PROMPTS,
  type Recording,
} from './recordings';
import { NO_PACING, recordingStream, replayEvents, splitIntoDeltas, textEvents } from './replay';

async function collect(events: AsyncIterable<ChatEvent>) {
  const all: ChatEvent[] = [];
  for await (const event of events) {
    all.push(event);
  }
  return all;
}

const fast = { pacing: NO_PACING };

const textOf = (events: ChatEvent[]) =>
  events.map((event) => (event.type === 'text' ? event.delta : '')).join('');

describe('the recordings', () => {
  it('has a handful, with unique ids, labels and prompts', () => {
    expect(RECORDINGS.length).toBeGreaterThanOrEqual(3);
    for (const field of ['id', 'label', 'prompt'] as const) {
      expect(new Set(RECORDINGS.map((r) => r[field])).size).toBe(RECORDINGS.length);
    }
  });

  it.each(RECORDINGS.map((recording) => [recording.id, recording] as const))(
    '%s: every tool call names a real tool and passes its schema',
    (_, recording) => {
      const calls = recording.rounds.flatMap((round) => round.calls ?? []);

      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(isMapToolName(call.name)).toBe(true);
        // The same strict check a live model's arguments go through.
        const parsed = mapTools[call.name].inputSchema.strict().safeParse(call.arguments);
        expect(parsed.error?.message).toBeUndefined();
      }
    }
  );

  it.each(RECORDINGS.map((recording) => [recording.id, recording] as const))(
    '%s: moves the map, drops markers, ends in text, and fits the round limit',
    (_, recording) => {
      const calls = recording.rounds.flatMap((round) => round.calls ?? []);

      expect(calls.filter((call) => call.name === 'update_map')).toHaveLength(1);
      expect(calls.filter((call) => call.name === 'add_marker').length).toBeGreaterThanOrEqual(3);
      expect(recording.rounds.length).toBeLessThanOrEqual(MAX_TOOL_ROUNDS + 1);
      expect(recording.rounds.at(-1)?.calls).toBeUndefined();
      expect(recording.rounds.at(-1)?.text?.length).toBeGreaterThan(50);
    }
  );

  it.each(RECORDINGS.map((recording) => [recording.id, recording] as const))(
    '%s: reads like the app says replies should (plain text, no em dashes)',
    (_, recording) => {
      const text = recording.rounds.map((round) => round.text ?? '').join('');

      expect(text).not.toMatch(/[*_#`]|—/);
    }
  );

  it('offers each one as a suggested prompt', () => {
    expect(SUGGESTED_PROMPTS.map((prompt) => prompt.id)).toEqual(RECORDINGS.map((r) => r.id));
  });
});

describe('matchRecording', () => {
  it('finds a recording by its exact prompt, ignoring case and spaces', () => {
    for (const recording of RECORDINGS) {
      expect(matchRecording(`  ${recording.prompt.toUpperCase()} `)?.id).toBe(recording.id);
    }
  });

  it.each([
    ['What should I do in Lisbon?', 'lisbon-day'],
    ['best ramen in tokyo', 'tokyo-food'],
    ['Driving from Vancouver up to Whistler', 'sea-to-sky'],
    ['aurora trip', 'northern-lights'],
  ])('routes "%s" to %s by keyword', (message, id) => {
    expect(matchRecording(message)?.id).toBe(id);
  });

  it('returns nothing rather than guessing', () => {
    expect(matchRecording('Take me to Paris')).toBeUndefined();
    expect(matchRecording('   ')).toBeUndefined();
  });

  it('looks recordings up by id', () => {
    expect(recordingById('tokyo-food')?.label).toBe('Tokyo food crawl');
    expect(recordingById('nope')).toBeUndefined();
  });
});

describe('splitIntoDeltas', () => {
  it('loses nothing: the pieces join back into the text', () => {
    for (const text of ['One two  three.\n\nFour?', ' leading', 'trailing ', 'word', '']) {
      expect(splitIntoDeltas(text).join('')).toBe(text);
    }
    expect(splitIntoDeltas('One two three').length).toBe(3);
  });
});

describe('replayEvents', () => {
  it.each(RECORDINGS.map((recording) => [recording.id, recording] as const))(
    '%s: plays every call as a map action, then the text, then done',
    async (_, recording) => {
      const events = await collect(replayEvents(recording, fast));
      const calls = recording.rounds.flatMap((round) => round.calls ?? []);
      const maps = events.filter((event) => event.type === 'map');

      // Every event is one the browser already knows how to read from /api/chat.
      for (const event of events) {
        expect(chatEventSchema.safeParse(event).success).toBe(true);
      }

      expect(maps).toHaveLength(calls.length);
      expect(textOf(events)).toBe(recording.rounds.map((round) => round.text ?? '').join(''));
      expect(events.at(-1)).toEqual({ type: 'done', responseId: null });
      expect(events.some((event) => event.type === 'error')).toBe(false);

      // Tool calls come before the text, as they would from the model.
      const firstText = events.findIndex((event) => event.type === 'text');
      const lastMap = events.findLastIndex((event) => event.type === 'map');
      expect(lastMap).toBeLessThan(firstText);
    }
  );

  it('produces the map the recording describes, through the shared reducer', async () => {
    const recording = recordingById('lisbon-day')!;
    const events = await collect(replayEvents(recording, fast));

    const state = events.reduce(
      (map, event) => (event.type === 'map' ? applyMapAction(map, event.action) : map),
      INITIAL_MAP_STATE
    );

    expect(state.center).toEqual({ longitude: -9.165, latitude: 38.7075, zoom: 12 });
    expect(state.markers.map((marker) => marker.label)).toEqual([
      'Belém Tower',
      'Jerónimos Monastery',
      'Time Out Market',
      'Praça do Comércio',
      'São Jorge Castle',
      'Miradouro da Senhora do Monte',
    ]);
    expect(state.markers[0].location).toEqual({ lat: 38.6916, lng: -9.2159 });
  });

  it('runs calls through the real tool validation: a bad call never reaches the map', async () => {
    const broken: Recording = {
      id: 'broken',
      label: 'Broken',
      prompt: 'Broken',
      keywords: [],
      rounds: [
        {
          calls: [
            { name: 'update_map', arguments: { longitude: 500, latitude: 0, zoom: 3 } },
            { name: 'add_marker', arguments: { longitude: 1, latitude: 2, label: 'Fine' } },
          ],
        },
        { text: 'Done.' },
      ],
    };

    const events = await collect(replayEvents(broken, fast));

    expect(events.filter((event) => event.type === 'map')).toEqual([
      {
        type: 'map',
        action: { type: 'add_marker', marker: { location: { lat: 2, lng: 1 }, label: 'Fine' } },
      },
    ]);
  });

  it('separates text from different rounds with a blank line, like a live turn', async () => {
    const recording: Recording = {
      id: 'two-texts',
      label: 'Two',
      prompt: 'Two',
      keywords: [],
      rounds: [
        {
          text: 'Looking.',
          calls: [{ name: 'update_map', arguments: { longitude: 0, latitude: 0, zoom: 1 } }],
        },
        { text: 'Found it.' },
      ],
    };

    expect(textOf(await collect(replayEvents(recording, fast)))).toBe('Looking.\n\nFound it.');
  });

  it('paces itself with the given delays', async () => {
    const slept: number[] = [];
    const recording = recordingById('tokyo-food')!;

    await collect(
      replayEvents(recording, {
        pacing: { roundDelayMs: 300, callDelayMs: 20, wordDelayMs: 1 },
        sleep: async (ms) => {
          slept.push(ms);
        },
      })
    );

    const calls = recording.rounds[0].calls!.length;
    expect(slept.filter((ms) => ms === 300)).toHaveLength(recording.rounds.length);
    expect(slept.filter((ms) => ms === 20)).toHaveLength(calls - 1);
    expect(slept.filter((ms) => ms === 1).length).toBeGreaterThan(20);
  });

  it('stops when aborted', async () => {
    const controller = new AbortController();
    const seen: ChatEvent[] = [];

    const run = (async () => {
      for await (const event of replayEvents(recordingById('lisbon-day')!, {
        pacing: { roundDelayMs: 0, callDelayMs: 5, wordDelayMs: 5 },
        signal: controller.signal,
      })) {
        seen.push(event);
        if (seen.length === 2) {
          controller.abort();
        }
      }
    })();

    await expect(run).rejects.toBeDefined();
    expect(seen).toHaveLength(2);
    expect(seen.some((event) => event.type === 'done')).toBe(false);
  });
});

describe('recordingStream', () => {
  it('fails loudly if the turn loop asks for a round the recording does not have', async () => {
    const createStream = recordingStream(
      { id: 'short', label: 's', prompt: 's', keywords: [], rounds: [] },
      fast
    );

    await expect(createStream({} as never)).rejects.toThrow('has no round 1');
  });
});

describe('textEvents', () => {
  it('streams plain text and ends with done', async () => {
    const events = await collect(textEvents('Pick one below.', fast));

    expect(textOf(events)).toBe('Pick one below.');
    expect(events.at(-1)).toEqual({ type: 'done', responseId: null });
  });
});

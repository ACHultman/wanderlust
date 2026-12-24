import type { MapToolName } from './map-tools';

/**
 * Recorded conversations for replay mode.
 *
 * These were written by hand. They are not captured model output, and the app never
 * presents them as live. Each one is a prompt plus the tool calls and text a turn
 * consists of, in the order the Responses API would deliver them: a round of
 * function calls, then a round of text. `lib/replay.ts` turns a recording back into
 * stream events and runs it through the same turn loop and the same tool handlers as
 * a live reply, so a recording with a bad argument fails the same validation a model
 * would. A test checks every call here against the tool schemas.
 *
 * Coordinates were checked against OpenStreetMap in December 2026.
 */

export type RecordedCall = { name: MapToolName; arguments: Record<string, unknown> };

/** One request/response round trip with the model: tool calls, text, or both. */
export type RecordedRound = { calls?: RecordedCall[]; text?: string };

export type Recording = {
  id: string;
  /** Short label for the button. */
  label: string;
  /** The message this recording answers. Also what a live model is sent for the same button. */
  prompt: string;
  /** Lowercase words that route a typed message to this recording while replaying. */
  keywords: string[];
  rounds: RecordedRound[];
};

const center = (latitude: number, longitude: number, zoom: number): RecordedCall => ({
  name: 'update_map',
  arguments: { longitude, latitude, zoom },
});

const marker = (latitude: number, longitude: number, label: string): RecordedCall => ({
  name: 'add_marker',
  arguments: { longitude, latitude, label },
});

export const RECORDINGS: Recording[] = [
  {
    id: 'lisbon-day',
    label: 'A day in Lisbon',
    prompt: 'Plan me a day in Lisbon.',
    keywords: ['lisbon', 'lisboa', 'portugal', 'city tour'],
    rounds: [
      {
        calls: [
          center(38.7075, -9.165, 12),
          marker(38.6916, -9.2159, 'Belém Tower'),
          marker(38.6979, -9.2067, 'Jerónimos Monastery'),
          marker(38.7071, -9.1459, 'Time Out Market'),
          marker(38.7077, -9.1365, 'Praça do Comércio'),
          marker(38.7139, -9.1335, 'São Jorge Castle'),
          marker(38.7191, -9.1329, 'Miradouro da Senhora do Monte'),
        ],
      },
      {
        text: 'Here is a day that runs west to east along the river. Start in Belém while it is quiet: the tower first, then the monastery next door. Take the tram or train back toward the centre for lunch at Time Out Market, walk it off across Praça do Comércio, and climb through Alfama to the castle in the afternoon. Finish at Miradouro da Senhora do Monte, which has the widest sunset view in the city.\n\nWould you rather keep it on foot and by tram, or should I add a stop across the river?',
      },
    ],
  },
  {
    id: 'tokyo-food',
    label: 'Tokyo food crawl',
    prompt: 'Take me on a food crawl through Tokyo.',
    keywords: ['tokyo', 'japan', 'food', 'eat', 'ramen', 'sushi', 'restaurant'],
    rounds: [
      {
        calls: [
          center(35.681, 139.74, 11),
          marker(35.6654, 139.7705, 'Tsukiji Outer Market: breakfast'),
          marker(35.6804, 139.7679, 'Tokyo Ramen Street: lunch'),
          marker(35.71, 139.7745, 'Ameyoko: street snacks'),
          marker(35.6916, 139.7046, 'Isetan food hall: sweets'),
          marker(35.6931, 139.6995, 'Omoide Yokocho: yakitori'),
          marker(35.6482, 139.7107, 'Ebisu Yokocho: late night'),
        ],
      },
      {
        text: 'Six stops, morning to midnight. Breakfast is grilled seafood and tamagoyaki at Tsukiji Outer Market. Lunch is under Tokyo Station, where Ramen Street lines up eight shops in one corridor. Graze through Ameyoko in the afternoon, then cross town to the Isetan basement food hall in Shinjuku. Dinner is yakitori shoulder to shoulder in Omoide Yokocho, and Ebisu Yokocho is where the night ends.\n\nIs there anything you do not eat, and do you want me to swap a stop for a sit-down sushi counter?',
      },
    ],
  },
  {
    id: 'sea-to-sky',
    label: 'Sea to Sky road trip',
    prompt: 'Plan a road trip from Vancouver to Whistler.',
    keywords: ['whistler', 'vancouver', 'squamish', 'sea to sky', 'road trip', 'drive', 'roadtrip'],
    rounds: [
      {
        calls: [
          center(49.72, -123.1, 8),
          marker(49.3021, -123.1413, 'Start: Stanley Park'),
          marker(49.3744, -123.2739, 'Horseshoe Bay'),
          marker(49.5561, -123.2389, 'Porteau Cove'),
          marker(49.6751, -123.157, 'Sea to Sky Gondola'),
          marker(49.6776, -123.1543, 'Stawamus Chief'),
          marker(50.0364, -123.1197, 'Brandywine Falls'),
          marker(50.1147, -122.956, 'Finish: Whistler Village'),
        ],
      },
      {
        text: 'This is Highway 99, about 120 km and two hours without stops, so plan on four or five. Leave over the Lions Gate Bridge and pick up the coast at Horseshoe Bay. Porteau Cove is the first good place to stand on the edge of Howe Sound. In Squamish, the gondola gives you the view without the climb, and the Chief gives you the climb. Brandywine Falls is a flat ten-minute walk from the car park to a 70 m drop, and then it is twenty minutes to Whistler Village.\n\nAre you driving up and back in a day, or staying the night in Whistler?',
      },
    ],
  },
  {
    id: 'northern-lights',
    label: 'Northern lights',
    prompt: 'Where in Europe can I see the northern lights?',
    keywords: ['northern lights', 'aurora', 'arctic', 'norway', 'iceland', 'lapland'],
    rounds: [
      {
        calls: [
          center(66.5, 2, 2),
          marker(69.6516, 18.9559, 'Tromsø, Norway'),
          marker(68.2342, 14.5683, 'Svolvær, Lofoten'),
          marker(68.3502, 18.83, 'Abisko, Sweden'),
          marker(66.5026, 25.7304, 'Rovaniemi, Finland'),
          marker(64.146, -21.9422, 'Reykjavík, Iceland'),
        ],
      },
      {
        text: 'The aurora sits in a ring around the magnetic pole, so the reliable places are all between about 64 and 70 degrees north. Tromsø is the easy one: a real city with flights and tours. Lofoten trades reliability for scenery, with the lights over fishing villages and sea. Abisko has the clearest skies in Scandinavia because the mountains hold the cloud back. Rovaniemi and Reykjavík are good bases if you want other things to do on cloudy nights.\n\nThe season runs from September to March. Do you want the best odds, or the best trip around it?',
      },
    ],
  },
];

/** The buttons shown under the welcome message, live or replaying. */
export const SUGGESTED_PROMPTS = RECORDINGS.map(({ id, label, prompt }) => ({ id, label, prompt }));

export function recordingById(id: string): Recording | undefined {
  return RECORDINGS.find((recording) => recording.id === id);
}

/**
 * Finds the recording a typed message is about, if any. Exact prompt first, then the
 * recording with the most keyword hits.
 */
export function matchRecording(message: string): Recording | undefined {
  const text = message.trim().toLowerCase();
  if (!text) {
    return undefined;
  }

  const exact = RECORDINGS.find((recording) => recording.prompt.toLowerCase() === text);
  if (exact) {
    return exact;
  }

  let best: { recording: Recording; hits: number } | undefined;
  for (const recording of RECORDINGS) {
    const hits = recording.keywords.filter((keyword) => text.includes(keyword)).length;
    if (hits > 0 && (!best || hits > best.hits)) {
      best = { recording, hits };
    }
  }
  return best?.recording;
}

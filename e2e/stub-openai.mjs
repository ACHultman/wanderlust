// A stand-in for api.openai.com, for the end-to-end tests.
//
// The app under test runs as a real production build with the real openai SDK; only
// OPENAI_BASE_URL points here. So the SDK still does the HTTP, the retries and the SSE
// parsing, and this file only has to speak enough of the Responses API to be believed.
//
// How it behaves depends on the API key the caller sends, so one stub can serve
// several app instances in different states:
//
//   sk-e2e-good    model lookup works, chat works
//   sk-e2e-bad     everything answers 401 (a revoked or mistyped key)
//   sk-e2e-quota   model lookup works, chat answers 429 (out of quota: the case a
//                  cheap health check cannot see)
//
// GET /__requests returns what was received, for assertions.

import { createServer } from 'node:http';

const PORT = Number(process.env.STUB_PORT ?? 4010);
const received = [];

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const apiError = (res, status, code, message) =>
  json(res, status, { error: { message, type: 'invalid_request_error', param: null, code } });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const functionCall = (callId, name, args) => ({
  type: 'response.output_item.done',
  item: {
    type: 'function_call',
    id: `fc_${callId}`,
    call_id: callId,
    name,
    arguments: JSON.stringify(args),
    status: 'completed',
  },
});

// What the stub "model" does for any message: go to Paris, mark two places, say so.
const TOOL_ROUND = [
  functionCall('call_1', 'update_map', { longitude: 2.316, latitude: 48.8595, zoom: 12 }),
  functionCall('call_2', 'add_marker', {
    longitude: 2.2945,
    latitude: 48.8584,
    label: 'Eiffel Tower',
  }),
  functionCall('call_3', 'add_marker', { longitude: 2.3376, latitude: 48.8606, label: 'Louvre' }),
];
const TEXT_ROUND = [
  'Paris ',
  'it ',
  'is. ',
  'I ',
  'marked ',
  'two ',
  'places ',
  'to ',
  'start ',
  'with.',
];

let responseCount = 0;

async function streamResponse(res, body) {
  responseCount += 1;
  const id = `resp_stub_${responseCount}`;
  const isToolResult =
    Array.isArray(body.input) && body.input.some((item) => item.type === 'function_call_output');

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

  send({ type: 'response.created', response: { id, status: 'in_progress' } });
  if (isToolResult) {
    for (const delta of TEXT_ROUND) {
      await sleep(40);
      send({ type: 'response.output_text.delta', delta });
    }
  } else {
    for (const event of TOOL_ROUND) {
      await sleep(120);
      send(event);
    }
  }
  send({ type: 'response.completed', response: { id, status: 'completed' } });
  res.end();
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://stub');

  if (url.pathname === '/__requests') {
    return json(res, 200, received);
  }

  const key = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
  }
  const body = raw ? JSON.parse(raw) : null;
  received.push({ method: req.method, path: url.pathname, key, body });

  if (key !== 'sk-e2e-good' && key !== 'sk-e2e-quota') {
    return apiError(res, 401, 'invalid_api_key', `Incorrect API key provided: ${key}`);
  }

  if (req.method === 'GET' && url.pathname.startsWith('/v1/models/')) {
    const id = decodeURIComponent(url.pathname.slice('/v1/models/'.length));
    return json(res, 200, { id, object: 'model', created: 0, owned_by: 'stub' });
  }

  if (req.method === 'POST' && url.pathname === '/v1/responses') {
    if (key === 'sk-e2e-quota') {
      return apiError(res, 429, 'insufficient_quota', 'You exceeded your current quota.');
    }
    return streamResponse(res, body);
  }

  return apiError(res, 404, 'not_found', `No stub for ${req.method} ${url.pathname}`);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`OpenAI stub listening on http://127.0.0.1:${PORT}`);
});

# Wanderlust

[![Production check](https://github.com/ACHultman/wanderlust/actions/workflows/monitor.yml/badge.svg)](https://github.com/ACHultman/wanderlust/actions/workflows/monitor.yml)
[![CI](https://github.com/ACHultman/wanderlust/actions/workflows/ci.yml/badge.svg)](https://github.com/ACHultman/wanderlust/actions/workflows/ci.yml)

A chat next to a map. Ask about a place and the assistant moves the map there and drops markers on the things it mentions.

Live at [wanderlust.hultman.dev](https://wanderlust.hultman.dev).

**Status:** the first badge is the answer. It is a daily end-to-end check of the live site, including one real chat message. Green means a visitor gets live replies from the model. Red means the live model is down and the site is playing recordings instead; the [open `production-monitor` issue](https://github.com/ACHultman/wanderlust/issues?q=is%3Aissue+is%3Aopen+label%3Aproduction-monitor) says which step failed.

## Where this came from

At DevDay in November 2023, OpenAI demoed a travel app called Wanderlust to show off the then-new Assistants API. I rebuilt it that week on the same API. This repo is that recreation. It is not OpenAI's code and has no affiliation with OpenAI; the idea and the name are theirs.

## It broke for four months, so now it tells me

OpenAI shut the Assistants API down on August 26, 2026 ([deprecations page](https://developers.openai.com/api/docs/deprecations#2025-08-20-assistants-api)). This app was built entirely on it. From that day every chat request on the live site returned a 500, and I did not find out until December. The page loaded. The map loaded. Anything that only checked "is the site up" would have said yes. The one thing a visitor comes to do was the one thing that did not work.

I rebuilt the backend on the Responses API, deployed it, and the chat still failed, because the API key in production had gone stale too. So the fix is no longer "make it work". It is "assume it will break again, and decide now what happens when it does". Three things came out of that.

### 1. When the model is down, the demo still demonstrates

The app asks its own server whether the model backend is usable (`GET /api/health`) and the chat route reports the same thing when a message fails. If the backend is missing its key, has its key rejected, is rate limited, is erroring, times out, or has spent its daily budget, the page switches to **replay mode**:

- A notice above the chat says the live model is offline and replies are recordings. It stays there for as long as that is true.
- The suggested prompts become "play a recording" buttons. Each plays a short conversation: the map flies somewhere, markers drop, the reply types out.
- Every replayed reply carries a "Recording, not live AI" label.
- Typing still works. If the message is about a place a recording covers ("best ramen in Tokyo"), that recording plays. If it is not, the app says it can only answer that with the live model. It does not fake an answer.

The recordings are in `lib/recordings.ts`. I wrote them by hand. They are not captured model output and nothing in the UI suggests they are. What they are is valid input to the real machinery: each recording is a list of tool calls and text in the shape the Responses API streams them, and `lib/replay.ts` feeds it to `runChatTurn`, the same loop the server runs against OpenAI. The calls are validated by the same Zod schemas and executed by the same `update_map` and `add_marker` handlers, and the browser reads the result through the same event stream as a live reply. A recording with a bad coordinate fails the same way a model's bad tool call would. A test checks every call in every recording against the tool schemas.

When the backend is healthy none of this is visible, except that the same four prompts are offered as suggestions and go to the model.

### 2. A daily check that does what a visitor does

`.github/workflows/monitor.yml` runs every day and checks production in four steps (`scripts/monitor/checks.mjs`):

1. The page loads and is this app.
2. `/api/health` answers with a health report.
3. The report says the model backend is healthy.
4. One real message ("Show me Paris on the map.") comes back with at least one tool call and a clean finish.

Step 4 only runs when step 3 passes, so a backend that is known to be down is never sent a paid request. When it does run it costs about 1,500 input and 300 output tokens. At the default model's list price in December 2026 ($0.10 and $0.50 per million) that is about $0.0003 a day, or ten cents a year.

If a step fails twice in a row within a run, the workflow opens a GitHub issue labelled `production-monitor`, titled with the failing step (for example "Production check failing: model backend (credential_rejected)") and containing what to do about it. While the failure continues it edits that one issue instead of opening more. When the check passes again it comments and closes the issue. The run itself fails too, which is what turns the badge red and gets me an email from GitHub.

It uses the workflow's own token and nothing else. You can run the same check from a laptop:

```sh
npm run monitor                                  # checks production, reports only
SITE_URL=http://localhost:3000 npm run monitor   # checks a local build
```

`/api/health` is cheap to hit. Behind it is a cached lookup of the model by id, which proves the key and the model exist without generating anything. It returns a status and one of a fixed list of reason codes. It never returns the upstream error or anything about the key.

Known gaps, so nobody mistakes this for more than it is:

- It runs once a day. The demo can be down for up to 24 hours before the issue opens. Visitors get replay mode in the meantime, without waiting for the check.
- GitHub turns scheduled workflows off after 60 days without repository activity. The workflow re-enables itself through the API on every run, which is the documented workaround, but I have not waited 60 days to watch it work.
- The lookup behind `/api/health` cannot see an account that is out of credit. That case is caught one step later: the first real message fails, the server remembers that for ten minutes and reports it, and the browser falls back to a recording for that message.

### 3. It costs money, so it has limits

Every live message spends my OpenAI credit, and the endpoint is public. `/api/chat` now has:

| Guard | Value | Where |
| --- | --- | --- |
| Message length | 1,000 characters | `lib/limits.ts` |
| Request body | 8 KB | `lib/limits.ts` |
| Output tokens per model request | 1,024 | `lib/chat.ts` |
| Model requests per message | 6 | `lib/chat.ts` |
| Per visitor | 6 messages a minute, 40 a day | `lib/rate-limit.ts` |
| Everyone together | 300 messages a day (`CHAT_DAILY_BUDGET`) | `lib/rate-limit.ts` |

A visitor who hits their limit is moved to replay mode with a note saying when to come back. When the daily budget runs out, everyone is, until midnight UTC. `CHAT_DAILY_BUDGET=0` turns the live model off entirely.

How strong this is depends on where the counters live, and I would rather say so than imply otherwise:

- **By default they live in memory.** On Vercel that means per function instance. Instances are reused, so this does stop a stuck browser tab or a simple loop, but a new instance starts from zero and two instances do not share counts. Treat it as a speed bump.
- **With Upstash Redis they are shared and the limits hold.** Add the [Upstash integration](https://vercel.com/marketplace/upstash) to the Vercel project (the free tier is plenty) or set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` yourself. The code picks it up when both are present. Visitor addresses are hashed before they are used as keys, and IPv6 is counted per /64. If Redis is unreachable the app falls back to the in-memory counters rather than dropping the limit. I have tested this against a stubbed Upstash API, not a real database.
- **The hard ceiling is not in this repo.** Set a monthly budget on the OpenAI project. That is the only limit that cannot be argued with, and it is what bounds the worst case: at the default model's price, a full day of 300 worst-case messages comes to roughly two dollars, and a normal day to a few cents.

For rate limiting before a request reaches the function at all, Vercel's firewall can do it per IP with one rule:

```sh
vercel firewall rules add "Rate limit chat" \
  --condition '{"type":"path","op":"eq","value":"/api/chat"}' \
  --action rate_limit --rate-limit-window 60 --rate-limit-requests 10 \
  --rate-limit-keys ip --rate-limit-action deny --yes
```

There is deliberately no "paste your own API key" box. A public page that collects visitors' credentials is not something I want under my name.

## How it works

- **Responses API.** `app/api/chat/route.ts` streams the reply, runs the model's tool calls as they arrive, sends the results back, and repeats until the model answers in text (`lib/chat.ts`). Conversation state is `previous_response_id`, held by the browser.
- **Tools are defined once.** `update_map` and `add_marker` each have one Zod schema and one handler in `lib/map-tools.ts`. The chat route turns them into strict function tools, the replay engine runs recordings through them, and an MCP server exposes the same two (below).
- **Marker labels are text, never HTML.** They come from model output.
- **The map adjusts to the screen.** The model picks a center and zoom without knowing how big the map is. If markers it just placed would be off screen (usually on a phone), the map widens the view to hold them.

## Run it

You need Node 22.12 or newer and a [Mapbox access token](https://account.mapbox.com/access-tokens/). An [OpenAI API key](https://platform.openai.com/api-keys) is optional: without one the app runs in replay mode, which is a reasonable way to look around.

```sh
cp .env.example .env.local   # then fill in what you have
npm install
npm run dev
```

Open http://localhost:3000.

| Variable | Required | What it is |
| --- | --- | --- |
| `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` | yes | Public Mapbox token. Without it the chat works but the map stays blank. In production, restrict it to the site's URL. |
| `OPENAI_API_KEY` | for live replies | Server-side key for the Responses API. Missing or rejected means replay mode, not an error page. |
| `OPENAI_MODEL` | no | Model to use. Defaults to `gpt-6-luna` (see `lib/chat.ts`). `/api/health` checks that this model exists for the key. |
| `CHAT_DAILY_BUDGET` | no | Live messages allowed per UTC day across all visitors. Default 300. `0` means recordings only. |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | no | Shared counters for the rate limit and budget. `KV_REST_API_URL` and `KV_REST_API_TOKEN` are accepted too. Without them the counters are per instance. |

Changing a variable in Vercel does nothing until the next deployment. After replacing a key, redeploy, then run the "Production check" workflow by hand from the Actions tab to see it go green and close its issue.

## Tests

```sh
npm test                          # Prettier, ESLint, typecheck, unit tests
npx playwright install chromium   # once
npm run e2e                       # production build + Playwright, desktop and phone sizes
```

Neither needs an API key or a Mapbox token. Once the browser is installed, neither needs the network. The unit tests cover the tool handlers, the streaming loop, the replay engine and every recording, the health logic, the limiter, the routes, and the monitor script including its issue handling.

The end-to-end tests start the production build four times against a local stand-in for the OpenAI API (`e2e/stub-openai.mjs`): once healthy, once with a rejected key, once with no key, and once where the health check passes but every message fails. The real `openai` SDK does the HTTP and stream parsing in all four. Mapbox is stubbed with an empty style, so the tests prove the map moves and the markers land, not that tiles draw.

## The same tools over MCP

`npm run mcp` starts a [Model Context Protocol](https://modelcontextprotocol.io) server on stdio with the same `update_map` and `add_marker` tools the chat gives its model: same schemas, same handlers, imported from the same file.

The one difference is where the map lives. In the app, a tool call moves the map in your browser. An MCP client has no browser attached, and pairing a remote client to a browser tab would mean sessions and a message broker, which is more than this demo needs. So the MCP server keeps the map state in its own process and returns, with every tool result, a link that opens the app with the map in that state.

To try it from Claude Code:

```sh
claude mcp add wanderlust -- npm --prefix /path/to/wanderlust run -s mcp
```

Or in any client that takes a JSON config:

```json
{
  "mcpServers": {
    "wanderlust": {
      "command": "npm",
      "args": ["--prefix", "/path/to/wanderlust", "run", "-s", "mcp"],
      "env": { "WANDERLUST_URL": "http://localhost:3000" }
    }
  }
}
```

`WANDERLUST_URL` is the app the links point at. It defaults to the hosted site.

## Layout

```
app/api/chat/route.ts     POST endpoint: limits, health gate, NDJSON stream
app/api/health/route.ts   GET endpoint: is the model backend usable
lib/chat.ts               the Responses API loop: stream, run tool calls, repeat
lib/map-tools.ts          the tool schemas and handlers, shared by chat, replay and MCP
lib/recordings.ts         the hand-written conversations for replay mode
lib/replay.ts             plays a recording through lib/chat.ts
lib/health.ts             health states, failure classification, the cached monitor
lib/rate-limit.ts         per-visitor limits, daily budget, counter stores
lib/chat-events.ts        the event format between the route and the browser
lib/map-link.ts           map state encoded into a ?map= link
hooks/useChat.ts          client-side chat state: live or replay, one consumer
components/, pages/       the UI (Mantine, react-map-gl)
mcp/                      the MCP server
scripts/monitor/          the production check and its issue handling
e2e/                      Playwright tests and the OpenAI stand-in
```

## Licence

MIT. The project started from the [Mantine Next.js template](https://github.com/mantinedev/next-pages-template), whose license is in `LICENCE`.

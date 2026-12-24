# Wanderlust

A chat next to a map. Ask about a place and the assistant moves the map there and drops markers on the things it mentions.

Live at [wanderlust.hultman.dev](https://wanderlust.hultman.dev).

## Where this came from

At DevDay in November 2023, OpenAI demoed a travel app called Wanderlust to show off the then-new Assistants API. I rebuilt it that week on the same API. This repo is that recreation. It is not OpenAI's code and has no affiliation with OpenAI; the idea and the name are theirs.

## What changed in 2026

OpenAI deprecated the Assistants API in August 2025 and shut it down on August 26, 2026 ([deprecations page](https://developers.openai.com/api/docs/deprecations#2025-08-20-assistants-api)). This app was built entirely on it, and by December 2026 every chat request on the live site was failing with a 500. So I rebuilt the backend on what replaced it, the Responses API, following OpenAI's [migration guide](https://developers.openai.com/api/docs/assistants/migration) and [function calling guide](https://developers.openai.com/api/docs/guides/function-calling):

- **No Assistant, no threads.** The instructions and tool definitions used to live in an Assistant object configured in OpenAI's dashboard. They now live in this repo (`lib/instructions.ts`, `lib/map-tools.ts`) and are sent with each request. Conversation state is carried by `previous_response_id`, the lighter of the two options OpenAI documents (the other is the Conversations API). Setup went from "create an assistant, paste in these JSON blobs, copy its id" to "set an API key".
- **One streaming route.** `app/api/chat/route.ts` streams the reply, runs the model's tool calls, sends the results back, and repeats until the model answers in text. The four `/api/openai/*` routes are gone, and so is the Vercel AI SDK dependency that wrapped the Assistants stream.
- **Tools are defined once.** `update_map` and `add_marker` each have one Zod schema and one handler. The chat route turns them into strict function tools; an MCP server exposes the same two tools (below).
- **Dependencies are current.** Next.js 14 to 16, React 18 to 19, Mantine 7 to 9, and so on. `npm audit` went from 45 advisories to 0.
- **Marker labels are no longer rendered as HTML.** They come from model output, so they are now inserted as text.
- **Tests and CI.** The tool handlers, the streaming loop, the route, and the MCP server have unit tests that run against scripted API responses, and GitHub Actions runs them with lint, typecheck, and a production build.

## Run it

You need Node 22.12 or newer, an [OpenAI API key](https://platform.openai.com/api-keys), and a [Mapbox access token](https://account.mapbox.com/access-tokens/).

```sh
cp .env.example .env.local   # then fill in the two keys
npm install
npm run dev
```

Open http://localhost:3000.

| Variable | Required | What it is |
| --- | --- | --- |
| `OPENAI_API_KEY` | yes | Server-side key for the Responses API. |
| `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN` | yes | Public Mapbox token. Without it the chat works but the map stays blank. |
| `OPENAI_MODEL` | no | Model to use. Defaults to `gpt-6-luna` (see `lib/chat.ts`). |

`npm test` runs Prettier, ESLint, the typecheck, and the unit tests. None of it needs API keys or network access.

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
app/api/chat/route.ts   POST endpoint, streams NDJSON events to the browser
lib/chat.ts             the Responses API loop: stream, run tool calls, repeat
lib/map-tools.ts        the tool schemas and handlers, shared by chat and MCP
lib/chat-events.ts      the event format between the route and the browser
lib/map-link.ts         map state encoded into a ?map= link
mcp/                    the MCP server
hooks/useChat.ts        client-side chat state
components/, pages/     the UI (Mantine, react-map-gl)
```

## License

MIT. The project started from the [Mantine Next.js template](https://github.com/mantinedev/next-pages-template), whose license is in `LICENCE`.

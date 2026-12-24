import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { mapLink } from '../lib/map-link';
import {
  applyMapAction,
  INITIAL_MAP_STATE,
  mapStateSchema,
  mapToolNames,
  mapTools,
  runMapTool,
  type MapState,
} from '../lib/map-tools';

export const DEFAULT_APP_URL = 'https://wanderlust.hultman.dev';

/**
 * An MCP server exposing the same map tools the in-app chat gives its model.
 *
 * In the app, a tool call moves the map in the user's browser. An MCP client has no
 * browser attached, so this server keeps the map state itself (one server process per
 * client over stdio, so no session bookkeeping) and every result carries a link that
 * opens the app with the map in that state.
 */
export function createMapServer({ appUrl = DEFAULT_APP_URL }: { appUrl?: string } = {}) {
  const server = new McpServer({ name: 'wanderlust', version: '3.0.0' });
  let state: MapState = INITIAL_MAP_STATE;

  for (const name of mapToolNames) {
    server.registerTool(
      name,
      {
        description: `${mapTools[name].description}. Returns the map state and a link that opens it.`,
        inputSchema: mapTools[name].inputSchema,
        outputSchema: { map: mapStateSchema, url: z.string() },
      },
      (args: unknown) => {
        const result = runMapTool(name, args);

        if (!result.ok) {
          return { isError: true, content: [{ type: 'text' as const, text: result.output }] };
        }

        state = applyMapAction(state, result.action);
        const url = mapLink(appUrl, state);

        return {
          content: [{ type: 'text' as const, text: `${result.output}\nView the map: ${url}` }],
          structuredContent: { map: state, url },
        };
      }
    );
  }

  return server;
}

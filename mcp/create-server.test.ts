import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openaiTools } from '../lib/chat';
import { decodeMapState, MAP_LINK_PARAM } from '../lib/map-link';
import { DEFAULT_CENTER } from '../lib/map-tools';
import { createMapServer } from './create-server';

// A real MCP client talking to the real server over an in-memory transport.
const open: Client[] = [];

async function connect(appUrl = 'http://localhost:3000') {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await createMapServer({ appUrl }).connect(serverTransport);
  await client.connect(clientTransport);
  open.push(client);
  return client;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((client) => client.close()));
});

const textOf = (result: Awaited<ReturnType<Client['callTool']>>) =>
  (result.content as { type: string; text: string }[]).map((part) => part.text).join('\n');

describe('Wanderlust MCP server', () => {
  it('lists the same tools, with the same argument schemas, that the chat gives the model', async () => {
    const client = await connect();
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name)).toEqual(openaiTools.map((tool) => tool.name));

    for (const tool of tools) {
      const chatTool = openaiTools.find((candidate) => candidate.name === tool.name)!;
      expect(tool.inputSchema.properties).toEqual(chatTool.parameters!.properties);
      expect(tool.inputSchema.required).toEqual(chatTool.parameters!.required);
    }
  });

  it('builds up a map across calls and returns a link that opens it', async () => {
    const client = await connect();

    const moved = await client.callTool({
      name: 'update_map',
      arguments: { longitude: 2.35, latitude: 48.85, zoom: 11 },
    });
    expect(moved.isError).toBeFalsy();
    expect(textOf(moved)).toContain('Map updated to center: 2.35, 48.85 with zoom 11');

    const marked = await client.callTool({
      name: 'add_marker',
      arguments: { longitude: 2.2945, latitude: 48.8584, label: 'Eiffel Tower' },
    });

    const expected = {
      center: { longitude: 2.35, latitude: 48.85, zoom: 11 },
      markers: [{ location: { lat: 48.8584, lng: 2.2945 }, label: 'Eiffel Tower' }],
    };
    const { map, url } = marked.structuredContent as { map: unknown; url: string };

    expect(map).toEqual(expected);
    expect(textOf(marked)).toContain(url);
    expect(new URL(url).origin).toBe('http://localhost:3000');
    expect(decodeMapState(new URL(url).searchParams.get(MAP_LINK_PARAM)!)).toEqual(expected);
  });

  it('rejects invalid arguments without changing the map', async () => {
    const client = await connect();

    const bad = await client.callTool({
      name: 'add_marker',
      arguments: { longitude: 2.29, latitude: 948, label: 'Nowhere' },
    });
    expect(bad.isError).toBe(true);

    const good = await client.callTool({
      name: 'add_marker',
      arguments: { longitude: 2.29, latitude: 48.85, label: 'Somewhere' },
    });
    expect((good.structuredContent as { map: unknown }).map).toEqual({
      center: DEFAULT_CENTER,
      markers: [{ location: { lat: 48.85, lng: 2.29 }, label: 'Somewhere' }],
    });
  });

  it('keeps each server instance on its own map', async () => {
    const first = await connect();
    const second = await connect();

    await first.callTool({
      name: 'add_marker',
      arguments: { longitude: 1, latitude: 1, label: 'Only on the first map' },
    });
    const result = await second.callTool({
      name: 'update_map',
      arguments: { longitude: 5, latitude: 5, zoom: 5 },
    });

    expect((result.structuredContent as { map: { markers: unknown[] } }).map.markers).toEqual([]);
  });
});

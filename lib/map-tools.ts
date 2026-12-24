import { z } from 'zod';

/**
 * The map tools, defined once.
 *
 * The chat route (app/api/chat/route.ts) hands these to the model as Responses API
 * function tools, and mcp/server.ts registers the same definitions on an MCP server.
 * Both go through `runMapTool`, so there is one schema and one handler per tool.
 */

export const MAX_MARKERS = 50;

const longitude = z.number().min(-180).max(180);
const latitude = z.number().min(-90).max(90);

export const mapCenterSchema = z.object({
  longitude,
  latitude,
  zoom: z.number().min(0).max(22),
});

export const mapMarkerSchema = z.object({
  location: z.object({ lat: latitude, lng: longitude }),
  label: z.string().min(1).max(120),
});

export const mapStateSchema = z.object({
  center: mapCenterSchema,
  markers: z.array(mapMarkerSchema).max(MAX_MARKERS),
});

export type MapCenter = z.infer<typeof mapCenterSchema>;
export type MapMarker = z.infer<typeof mapMarkerSchema>;
export type MapState = z.infer<typeof mapStateSchema>;

export const DEFAULT_CENTER: MapCenter = {
  latitude: 49.316666,
  longitude: -123.066666,
  zoom: 10,
};

export const INITIAL_MAP_STATE: MapState = { center: DEFAULT_CENTER, markers: [] };

/** What a tool call does to the map. This is what the server streams to the browser. */
export type MapAction =
  { type: 'update_map'; center: MapCenter } | { type: 'add_marker'; marker: MapMarker };

export const mapActionSchema: z.ZodType<MapAction> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('update_map'), center: mapCenterSchema }),
  z.object({ type: z.literal('add_marker'), marker: mapMarkerSchema }),
]);

export function applyMapAction(state: MapState, action: MapAction): MapState {
  switch (action.type) {
    case 'update_map':
      return { ...state, center: action.center };
    case 'add_marker':
      // Oldest markers fall off once the cap is reached.
      return { ...state, markers: [...state.markers, action.marker].slice(-MAX_MARKERS) };
    default:
      return state;
  }
}

export type MapToolResult =
  { ok: true; action: MapAction; output: string } | { ok: false; output: string };

function defineTool<Shape extends z.ZodRawShape>(tool: {
  description: string;
  inputSchema: z.ZodObject<Shape>;
  run: (args: z.infer<z.ZodObject<Shape>>) => { action: MapAction; output: string };
}) {
  return {
    description: tool.description,
    inputSchema: tool.inputSchema,
    /** Validates `args` against the schema, then runs the tool. */
    execute(args: unknown): MapToolResult {
      const parsed = tool.inputSchema.safeParse(args);
      return parsed.success
        ? { ok: true, ...tool.run(parsed.data) }
        : { ok: false, output: `Invalid arguments: ${z.prettifyError(parsed.error)}` };
    },
  };
}

export const mapTools = {
  update_map: defineTool({
    description: 'Update map to center on a particular location',
    inputSchema: z.object({
      longitude: longitude.describe('Longitude of the location to center the map on'),
      latitude: latitude.describe('Latitude of the location to center the map on'),
      zoom: z
        .number()
        .int()
        .min(0)
        .max(22)
        .describe('Zoom level of the map. 0 is the whole world, 10 a city, 15 a few streets'),
    }),
    run: (center) => ({
      action: { type: 'update_map', center },
      output: `Map updated to center: ${center.longitude}, ${center.latitude} with zoom ${center.zoom}`,
    }),
  }),
  add_marker: defineTool({
    description: 'Add marker to the map',
    inputSchema: z.object({
      longitude: longitude.describe('Longitude of the location to the marker'),
      latitude: latitude.describe('Latitude of the location to the marker'),
      label: z.string().min(1).max(120).describe('Text to display on the marker'),
    }),
    run: ({ longitude: lng, latitude: lat, label }) => ({
      action: { type: 'add_marker', marker: { location: { lat, lng }, label } },
      output: `Marker added at ${lng}, ${lat} with label "${label}"`,
    }),
  }),
};

export type MapToolName = keyof typeof mapTools;

export const mapToolNames = Object.keys(mapTools) as MapToolName[];

export function isMapToolName(name: string): name is MapToolName {
  return Object.hasOwn(mapTools, name);
}

/**
 * Runs a tool by name with unvalidated arguments. Never throws: a bad call comes back
 * as `ok: false` with a message the model can read and correct.
 */
export function runMapTool(name: string, args: unknown): MapToolResult {
  return isMapToolName(name)
    ? mapTools[name].execute(args)
    : { ok: false, output: `Unknown tool: ${name}` };
}

/** JSON Schema for a tool's arguments, without the `$schema` marker. */
export function toolParameters(name: MapToolName): Record<string, unknown> {
  const schema: Record<string, unknown> = z.toJSONSchema(mapTools[name].inputSchema);
  delete schema.$schema;
  return schema;
}

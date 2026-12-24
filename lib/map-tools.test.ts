import { describe, expect, it } from 'vitest';
import {
  applyMapAction,
  INITIAL_MAP_STATE,
  MAX_MARKERS,
  mapToolNames,
  runMapTool,
  toolParameters,
  type MapAction,
} from './map-tools';

describe('runMapTool', () => {
  it('update_map returns a center action and a readable output', () => {
    const result = runMapTool('update_map', { longitude: 2.35, latitude: 48.85, zoom: 11 });

    expect(result).toEqual({
      ok: true,
      action: { type: 'update_map', center: { longitude: 2.35, latitude: 48.85, zoom: 11 } },
      output: 'Map updated to center: 2.35, 48.85 with zoom 11',
    });
  });

  it('add_marker returns a marker action', () => {
    const result = runMapTool('add_marker', {
      longitude: 2.2945,
      latitude: 48.8584,
      label: 'Eiffel Tower',
    });

    expect(result).toEqual({
      ok: true,
      action: {
        type: 'add_marker',
        marker: { location: { lat: 48.8584, lng: 2.2945 }, label: 'Eiffel Tower' },
      },
      output: 'Marker added at 2.2945, 48.8584 with label "Eiffel Tower"',
    });
  });

  it.each([
    ['out-of-range latitude', 'update_map', { longitude: 0, latitude: 91, zoom: 3 }],
    ['missing zoom', 'update_map', { longitude: 0, latitude: 0 }],
    ['string coordinates', 'add_marker', { longitude: '2', latitude: '48', label: 'x' }],
    ['empty label', 'add_marker', { longitude: 2, latitude: 48, label: '' }],
    ['arguments that failed to parse', 'add_marker', undefined],
  ])('rejects %s without throwing', (_, name, args) => {
    const result = runMapTool(name, args);

    expect(result.ok).toBe(false);
    expect(result.output).toMatch(/^Invalid arguments/);
  });

  it('rejects unknown tools, including names inherited from Object', () => {
    expect(runMapTool('drop_table', {})).toEqual({ ok: false, output: 'Unknown tool: drop_table' });
    expect(runMapTool('constructor', {}).ok).toBe(false);
  });
});

describe('toolParameters', () => {
  // The Responses API rejects strict function tools unless every object sets
  // additionalProperties: false and lists every property as required.
  it.each(mapToolNames)('%s meets the strict-mode schema rules', (name) => {
    const schema = toolParameters(name);
    const properties = schema.properties as Record<string, { description?: string }>;

    expect(schema.type).toBe('object');
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(Object.keys(properties));
    expect(schema).not.toHaveProperty('$schema');
    for (const property of Object.values(properties)) {
      expect(property.description).toBeTruthy();
    }
  });
});

describe('applyMapAction', () => {
  const marker = (label: string): MapAction => ({
    type: 'add_marker',
    marker: { location: { lat: 1, lng: 2 }, label },
  });

  it('moves the center and leaves markers alone', () => {
    const withMarker = applyMapAction(INITIAL_MAP_STATE, marker('a'));
    const center = { longitude: 139.69, latitude: 35.68, zoom: 10 };

    expect(applyMapAction(withMarker, { type: 'update_map', center })).toEqual({
      center,
      markers: withMarker.markers,
    });
  });

  it('appends markers without mutating the previous state', () => {
    const next = applyMapAction(INITIAL_MAP_STATE, marker('a'));

    expect(next.markers.map((m) => m.label)).toEqual(['a']);
    expect(INITIAL_MAP_STATE.markers).toEqual([]);
  });

  it('drops the oldest marker past the cap', () => {
    let state = INITIAL_MAP_STATE;
    for (let i = 0; i <= MAX_MARKERS; i += 1) {
      state = applyMapAction(state, marker(`m${i}`));
    }

    expect(state.markers).toHaveLength(MAX_MARKERS);
    expect(state.markers[0].label).toBe('m1');
    expect(state.markers.at(-1)?.label).toBe(`m${MAX_MARKERS}`);
  });
});

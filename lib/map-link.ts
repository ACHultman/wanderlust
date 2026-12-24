import { mapStateSchema, type MapState } from './map-tools';

/**
 * A map state packed into a URL query value, so a map can be opened from a link.
 * The MCP server has no browser to push to, so this is how its results get seen.
 */

export const MAP_LINK_PARAM = 'map';

export function encodeMapState(state: MapState): string {
  const bytes = new TextEncoder().encode(JSON.stringify(state));
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Returns null for anything that is not a valid encoded map state. */
export function decodeMapState(encoded: string): MapState | null {
  try {
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed = mapStateSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function mapLink(baseUrl: string, state: MapState): string {
  const url = new URL(baseUrl);
  url.searchParams.set(MAP_LINK_PARAM, encodeMapState(state));
  return url.toString();
}

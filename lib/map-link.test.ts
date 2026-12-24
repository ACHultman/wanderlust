import { describe, expect, it } from 'vitest';
import { decodeMapState, encodeMapState, MAP_LINK_PARAM, mapLink } from './map-link';
import type { MapState } from './map-tools';

const state: MapState = {
  center: { longitude: 139.6917, latitude: 35.6895, zoom: 11 },
  markers: [
    { location: { lat: 35.7148, lng: 139.7967 }, label: 'Sensō-ji 浅草寺' },
    { location: { lat: 35.6586, lng: 139.7454 }, label: '<img src=x onerror=alert(1)>' },
  ],
};

describe('map links', () => {
  it('round-trips a state, including non-ASCII labels', () => {
    expect(decodeMapState(encodeMapState(state))).toEqual(state);
  });

  it('produces a URL-safe value', () => {
    expect(encodeMapState(state)).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('builds a link the app can read back', () => {
    const url = new URL(mapLink('http://localhost:3000', state));

    expect(url.origin).toBe('http://localhost:3000');
    expect(decodeMapState(url.searchParams.get(MAP_LINK_PARAM)!)).toEqual(state);
  });

  it.each([
    ['garbage', '!!!not base64!!!'],
    ['valid base64, not JSON', btoa('hello')],
    ['JSON of the wrong shape', btoa(JSON.stringify({ center: 'nowhere', markers: [] }))],
    [
      'out-of-range coordinates',
      btoa(JSON.stringify({ center: { longitude: 999, latitude: 0, zoom: 1 }, markers: [] })),
    ],
    ['empty string', ''],
  ])('returns null for %s', (_, encoded) => {
    expect(decodeMapState(encoded)).toBeNull();
  });
});

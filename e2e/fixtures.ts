import { test as base, expect, type Page } from '@playwright/test';
import { STUB_URL } from '../playwright.config';

let visitor = 0;

/** A blank but valid style, so the map loads fully without talking to Mapbox. */
const EMPTY_STYLE = {
  version: 8,
  name: 'e2e',
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#dfe7ea' } }],
};

export const test = base.extend<{ chatRequests: string[] }>({
  page: async ({ page }, provide) => {
    // Each test is its own visitor, so the per-address rate limit does not leak
    // between tests that share a server.
    visitor += 1;
    const address = `198.51.100.${visitor}`;
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      (route) =>
        route.continue({ headers: { ...route.request().headers(), 'x-forwarded-for': address } })
    );

    await page.route(/https:\/\/[a-z.]*mapbox\.com\//, (route) => {
      const url = route.request().url();
      if (url.includes('/styles/v1/')) {
        return route.fulfill({ json: EMPTY_STYLE });
      }
      return route.fulfill({ status: 204, body: '' });
    });

    await provide(page);
  },

  /** Bodies of every POST the page makes to /api/chat. */
  chatRequests: async ({ page }, provide) => {
    const bodies: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/chat') {
        bodies.push(request.postData() ?? '');
      }
    });
    await provide(bodies);
  },
});

export { expect };

export const chat = (page: Page) => page.getByRole('region', { name: 'Chat' });
export const notice = (page: Page) => page.getByTestId('backend-notice');
export const input = (page: Page) => page.getByRole('textbox', { name: 'Message' });
export const replies = (page: Page) => page.locator('[data-role="assistant"]');

export async function waitForMode(page: Page, mode: 'live' | 'replay') {
  await expect(chat(page)).toHaveAttribute('data-chat-mode', mode);
}

/** Waits until the reply has finished streaming. */
export async function waitForReply(page: Page) {
  await expect(page.getByRole('log')).toHaveAttribute('aria-busy', 'false');
}

export type StoredMap = {
  center: { latitude: number; longitude: number; zoom: number } | null;
  markers: Array<{ label: string; location: { lat: number; lng: number } }>;
};

/** The map state as the app persists it, which is what a tool call ends up changing. */
export function storedMap(page: Page): Promise<StoredMap> {
  return page.evaluate(() => ({
    center: JSON.parse(localStorage.getItem('mapCenter') ?? 'null'),
    markers: JSON.parse(localStorage.getItem('mapMarkers') ?? '[]'),
  }));
}

export async function expectCenter(
  page: Page,
  expected: { latitude: number; longitude: number; zoom: number }
) {
  await expect
    .poll(async () => (await storedMap(page)).center, { timeout: 15_000 })
    .toEqual({
      latitude: expect.closeTo(expected.latitude, 3),
      longitude: expect.closeTo(expected.longitude, 3),
      zoom: expect.closeTo(expected.zoom, 2),
    });
}

/** Every marker pin sits inside the map box, clear of its edges. */
export async function expectMarkersOnScreen(page: Page, count: number) {
  await expect(page.locator('.mapboxgl-marker')).toHaveCount(count);
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const box = document.querySelector('[data-testid="map"]')!.getBoundingClientRect();
          return [...document.querySelectorAll('.mapboxgl-marker')].filter((marker) => {
            const pin = marker.getBoundingClientRect();
            return (
              pin.left < box.left ||
              pin.right > box.right ||
              pin.top < box.top ||
              pin.bottom > box.bottom
            );
          }).length;
        }),
      { timeout: 15_000, message: 'markers outside the visible map' }
    )
    .toBe(0);
}

type StubRequest = { method: string; path: string; key: string; body: unknown };

export async function stubRequests(key: string): Promise<StubRequest[]> {
  const all: StubRequest[] = await (await fetch(`${STUB_URL}/__requests`)).json();
  return all.filter((request) => request.key === key);
}

/** Saves a full-page screenshot under e2e/.results/screens, named for the project. */
export async function snap(page: Page, name: string, project: string) {
  await page.screenshot({ path: `e2e/.results/screens/${project}-${name}.png` });
}

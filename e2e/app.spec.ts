import { appUrl } from '../playwright.config';
import { RECORDINGS } from '../lib/recordings';
import {
  chat,
  expect,
  expectCenter,
  expectMarkersOnScreen,
  input,
  notice,
  replies,
  snap,
  storedMap,
  stubRequests,
  test,
  waitForMode,
  waitForReply,
} from './fixtures';

const lisbon = RECORDINGS.find((recording) => recording.id === 'lisbon-day')!;
const lisbonLabels = lisbon.rounds[0].calls!.slice(1).map((call) => call.arguments.label);

test.describe('healthy backend', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(appUrl('healthy'));
    await waitForMode(page, 'live');
  });

  test('reports healthy and shows no offline notice', async ({ page, request }, testInfo) => {
    const health = await request.get(`${appUrl('healthy')}/api/health`);

    expect(health.status()).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', chat: 'live' });
    await expect(notice(page)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Wanderlust', level: 1 })).toBeVisible();
    await expect(page.getByText('Try one of these, or type your own:')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Ask: / })).toHaveCount(RECORDINGS.length);
    await expect(page.locator('.mapboxgl-canvas')).toBeVisible();
    await snap(page, 'healthy-empty', testInfo.project.name);
  });

  test('a typed message goes to the model, streams back, and drives the map', async ({
    page,
    chatRequests,
  }, testInfo) => {
    await input(page).fill('Take me to Paris');
    await input(page).press('Enter');
    await waitForReply(page);

    const reply = replies(page).last();
    await expect(reply).toHaveAttribute('data-source', 'live');
    await expect(reply).toContainText('Paris it is. I marked two places to start with.');
    await expect(reply).not.toContainText('Recording');

    // Both markers fit at the view the model asked for, so the map goes exactly there.
    await expectCenter(page, { latitude: 48.8595, longitude: 2.316, zoom: 12 });
    expect((await storedMap(page)).markers.map((marker) => marker.label)).toEqual([
      'Eiffel Tower',
      'Louvre',
    ]);
    await expectMarkersOnScreen(page, 2);
    expect(JSON.parse(chatRequests[0])).toEqual({
      message: 'Take me to Paris',
      previousResponseId: null,
    });
    await snap(page, 'healthy-reply', testInfo.project.name);

    // The next message continues the same conversation.
    await input(page).fill('And then?');
    await input(page).press('Enter');
    await waitForReply(page);
    expect(JSON.parse(chatRequests[1]).previousResponseId).toMatch(/^resp_stub_\d+$/);
  });

  test('a suggested prompt is sent to the live model, not replayed', async ({
    page,
    chatRequests,
  }) => {
    await page.getByRole('button', { name: `Ask: ${lisbon.prompt}` }).click();
    await waitForReply(page);

    expect(JSON.parse(chatRequests[0]).message).toBe(lisbon.prompt);
    await expect(replies(page).last()).toHaveAttribute('data-source', 'live');
    // Suggestions are for the empty state. They step aside once a live chat is going.
    await expect(page.getByRole('button', { name: /^Ask: / })).toHaveCount(0);
  });

  test('markers are named, reachable by keyboard, and open a popup', async ({ page }) => {
    await input(page).fill('Take me to Paris');
    await input(page).press('Enter');
    await waitForReply(page);

    const marker = page.getByLabel('Map marker: Eiffel Tower');
    await expect(marker).toHaveAttribute('tabindex', '0');
    await marker.focus();
    await page.keyboard.press('Enter');

    const popup = page.locator('.mapboxgl-popup');
    await expect(popup).toContainText('Eiffel Tower');
    await expect(popup.getByRole('button', { name: /close/i })).toBeVisible();
  });

  test('clearing the conversation also clears the markers', async ({ page }) => {
    await input(page).fill('Take me to Paris');
    await input(page).press('Enter');
    await waitForReply(page);
    await expect(page.locator('.mapboxgl-marker')).toHaveCount(2);

    await page.getByRole('button', { name: 'Clear conversation and markers' }).click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();

    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.locator('.mapboxgl-marker')).toHaveCount(0);
    await expect(page.getByText('Try one of these, or type your own:')).toBeVisible();
  });

  test('the per-visitor limit turns into recordings, not an error', async ({ page }, testInfo) => {
    // The limit is 6 a minute in fixed windows. If the clock ticks over mid-test the
    // count starts again, so keep going until it bites: 13 messages cannot fit under
    // the limit however two windows fall.
    let sent = 0;
    while (sent < 13 && (await chat(page).getAttribute('data-chat-mode')) === 'live') {
      await input(page).fill(sent % 2 ? 'And then?' : 'What is there to do in Lisbon?');
      await input(page).press('Enter');
      await waitForReply(page);
      sent += 1;
    }
    expect(sent).toBeGreaterThanOrEqual(7);

    await waitForMode(page, 'replay');
    await expect(notice(page)).toContainText('You have reached the live demo limit');
    // The message that hit the limit was answered anyway, from a recording or by the
    // app itself, and never with an error.
    await expect(replies(page).last()).toHaveAttribute('data-source', /recording|app/);
    await expect(replies(page).last()).not.toContainText('something went wrong');
    await snap(page, 'healthy-rate-limited', testInfo.project.name);
  });

  test('works in dark mode', async ({ page }, testInfo) => {
    await page.getByRole('button', { name: 'Switch to dark mode' }).click();

    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
    await expect(page.getByRole('button', { name: 'Switch to light mode' })).toBeVisible();
    await snap(page, 'healthy-dark', testInfo.project.name);
  });
});

for (const [state, reason, key] of [
  ['rejected', 'credential_rejected', 'sk-e2e-bad'],
  ['unconfigured', 'not_configured', ''],
] as const) {
  test.describe(`backend down: ${state}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(appUrl(state));
      await waitForMode(page, 'replay');
    });

    test('health says degraded, with a reason and nothing else', async ({ request }) => {
      const health = await request.get(`${appUrl(state)}/api/health`);
      const text = await health.text();

      expect(health.status()).toBe(200);
      expect(JSON.parse(text)).toMatchObject({ status: 'degraded', chat: 'replay', reason });
      expect(text).not.toContain('sk-');
      expect(text).not.toContain('Incorrect');
    });

    test('/api/chat answers 503 without calling the model', async ({ request }) => {
      const before = (await stubRequests(key)).filter((r) => r.path === '/v1/responses').length;

      const response = await request.post(`${appUrl(state)}/api/chat`, {
        data: { message: 'Take me to Paris' },
      });

      expect(response.status()).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'unavailable', reason });
      const after = (await stubRequests(key)).filter((r) => r.path === '/v1/responses').length;
      expect(after).toBe(before);
    });

    test('says plainly that the model is offline and replies are recordings', async ({
      page,
    }, testInfo) => {
      await expect(notice(page)).toContainText(
        'The live model is offline. Replies are recordings.'
      );
      await expect(page.getByText('Play a recorded conversation:')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Play recording: / })).toHaveCount(
        RECORDINGS.length
      );
      await snap(page, `${state}-empty`, testInfo.project.name);

      await page.getByRole('button', { name: 'Details', exact: true }).click();
      await expect(notice(page)).toContainText('conversations I wrote by hand');
      await expect(notice(page)).toContainText('Nothing in a recording is generated live.');
      await snap(page, `${state}-notice-open`, testInfo.project.name);

      // Asking again does not pretend: it is still down.
      await page.getByRole('button', { name: 'Check for the live model again' }).click();
      await expect(
        page.getByRole('button', { name: 'Check for the live model again' })
      ).toBeEnabled();
      await waitForMode(page, 'replay');
    });

    test('a recording plays through the map tools and is labelled', async ({
      page,
      chatRequests,
    }, testInfo) => {
      await page.getByRole('button', { name: `Play recording: ${lisbon.label}` }).click();

      // While it plays: the prompt shows as the visitor's message.
      await expect(page.locator('[data-role="user"]').last()).toContainText(lisbon.prompt);
      await waitForReply(page);

      const reply = replies(page).last();
      await expect(reply).toHaveAttribute('data-source', 'recording');
      await expect(reply).toContainText('Recording, not live AI');
      await expect(reply).toContainText('Start in Belém while it is quiet');

      expect((await storedMap(page)).markers.map((marker) => marker.label)).toEqual(lisbonLabels);
      // On a wide map the recording's own view holds every marker. On a phone it does
      // not, and the map widens the view until it does.
      if (testInfo.project.name === 'desktop') {
        await expectCenter(page, { latitude: 38.7075, longitude: -9.165, zoom: 12 });
      } else {
        await expect.poll(async () => (await storedMap(page)).center?.zoom).toBeLessThan(12);
      }
      await expectMarkersOnScreen(page, lisbonLabels.length);

      // Nothing was sent anywhere: a recording never touches /api/chat.
      expect(chatRequests).toEqual([]);
      // With a long reply on screen the notice is still whole, link included.
      await expect(notice(page)).toContainText('Replies are recordings.');
      await expect(page.getByRole('button', { name: 'Details', exact: true })).toBeInViewport({
        ratio: 1,
      });
      // The recordings stay on offer below the conversation.
      await expect(page.getByRole('button', { name: /^Play recording: / })).toHaveCount(
        RECORDINGS.length
      );
      await expect(
        page.getByRole('button', { name: /^Play recording: / }).first()
      ).toBeInViewport();
      await snap(page, `${state}-recording`, testInfo.project.name);
    });

    test('typing a place a recording covers plays that recording', async ({ page }) => {
      await input(page).fill('best ramen in Tokyo?');
      await input(page).press('Enter');
      await waitForReply(page);

      await expect(replies(page).last()).toHaveAttribute('data-source', 'recording');
      await expect(replies(page).last()).toContainText('Tsukiji Outer Market');
      expect((await storedMap(page)).markers).toHaveLength(6);
    });

    test('typing anything else gets an honest answer, not a fake one', async ({
      page,
      chatRequests,
    }, testInfo) => {
      await input(page).fill('Take me to Paris');
      await input(page).press('Enter');
      await waitForReply(page);

      const reply = replies(page).last();
      await expect(reply).toHaveAttribute('data-source', 'app');
      await expect(reply).toContainText('I can only answer that with the live model');
      await expect(reply).not.toContainText('Recording, not live AI');
      expect((await storedMap(page)).markers).toEqual([]);
      expect(chatRequests).toEqual([]);
      await snap(page, `${state}-no-recording`, testInfo.project.name);
    });
  });
}

test.describe('backend fails only on a real turn (out of quota)', () => {
  test('the first message falls back to a recording and the app stops sending', async ({
    page,
    chatRequests,
    request,
  }, testInfo) => {
    await page.goto(appUrl('quota'));

    // The health check cannot see quota, so the page may start out live. (After the
    // first failure in this server's lifetime it starts in replay; both are right.)
    await expect(chat(page)).toHaveAttribute('data-chat-mode', /live|replay/);

    await page.locator(`[data-prompt-id="${lisbon.id}"]`).click();
    await waitForReply(page);

    await waitForMode(page, 'replay');
    const reply = replies(page).last();
    await expect(reply).toHaveAttribute('data-source', 'recording');
    await expect(reply).toContainText('Start in Belém while it is quiet');
    await expect(reply).not.toContainText('something went wrong');
    await expect(notice(page)).toContainText('The live model is offline');
    expect((await storedMap(page)).markers).toHaveLength(lisbonLabels.length);
    await snap(page, 'quota-fallback', testInfo.project.name);

    // The server learned from the failure, without the visitor being told why.
    const health = await (await request.get(`${appUrl('quota')}/api/health`)).json();
    expect(health).toMatchObject({ status: 'degraded', chat: 'replay', reason: 'rate_limited' });

    // Later messages are replayed locally. At most one request ever went out.
    const sent = chatRequests.length;
    expect(sent).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: /Play recording: Tokyo/ }).click();
    await waitForReply(page);
    expect(chatRequests.length).toBe(sent);
  });
});

test.describe('page basics', () => {
  test('has the metadata a link preview needs', async ({ page }) => {
    await page.goto(appUrl('rejected'));

    await expect(page).toHaveTitle('Wanderlust: a chat that drives a map');
    const meta = (selector: string) => page.locator(selector).getAttribute('content');
    expect(await meta('meta[property="og:title"]')).toContain('Wanderlust');
    expect(await meta('meta[property="og:image"]')).toBe(
      'https://wanderlust.hultman.dev/og-image.png'
    );
    expect(await meta('meta[name="description"]')).toContain('moves the map');
    expect(await meta('meta[name="viewport"]')).not.toContain('user-scalable');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });

  test('every control has a name and the page can be used from the keyboard', async ({ page }) => {
    await page.goto(appUrl('rejected'));
    await waitForMode(page, 'replay');

    await expect(page.getByRole('link', { name: /Source code on GitHub/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
    // mapbox-gl names its own canvas.
    await expect(page.getByRole('region', { name: 'Map' })).toBeVisible();
    await expect(page.getByRole('log', { name: 'Conversation' })).toBeVisible();
    for (const button of await page.getByRole('button').all()) {
      expect((await button.getAttribute('aria-label')) || (await button.innerText())).not.toBe('');
    }

    // Tab from the top reaches a recording button; Enter plays it.
    const first = page.getByRole('button', { name: /^Play recording: / }).first();
    for (
      let i = 0;
      i < 12 && !(await first.evaluate((el) => el === document.activeElement));
      i += 1
    ) {
      await page.keyboard.press('Tab');
    }
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await waitForReply(page);
    await expect(replies(page).last()).toHaveAttribute('data-source', 'recording');
  });

  test('nothing overflows the viewport', async ({ page }) => {
    await page.goto(appUrl('rejected'));
    await waitForMode(page, 'replay');
    await page.getByRole('button', { name: `Play recording: ${lisbon.label}` }).click();
    await waitForReply(page);

    const size = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    expect(size.scrollWidth).toBeLessThanOrEqual(size.width);
    expect(size.scrollHeight).toBeLessThanOrEqual(size.height);
    await expect(input(page)).toBeInViewport();
    await expect(page.getByTestId('map')).toBeInViewport();
  });
});

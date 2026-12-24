import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a production build (`npm run e2e` builds first).
 *
 * The same build is started four times, each with a different model backend, so every
 * state a visitor can meet is exercised for real. `e2e/stub-openai.mjs` plays OpenAI.
 * Nothing here needs an API key, a Mapbox token, or the network.
 */

// Override when something else on the machine already has these ports.
const BASE = Number(process.env.E2E_PORT_BASE ?? 43100);
const STUB_PORT = BASE;
const STUB = `http://127.0.0.1:${STUB_PORT}/v1`;

export const APPS = {
  /** Valid key, working model. */
  healthy: { port: BASE + 1, env: { OPENAI_API_KEY: 'sk-e2e-good', OPENAI_BASE_URL: STUB } },
  /** The key is rejected. This is production as of December 2026. */
  rejected: { port: BASE + 2, env: { OPENAI_API_KEY: 'sk-e2e-bad', OPENAI_BASE_URL: STUB } },
  /** No key at all. */
  unconfigured: { port: BASE + 3, env: { OPENAI_API_KEY: '', OPENAI_BASE_URL: STUB } },
  /** The health check passes but every chat turn fails (out of quota). */
  quota: { port: BASE + 4, env: { OPENAI_API_KEY: 'sk-e2e-quota', OPENAI_BASE_URL: STUB } },
} as const;

export const STUB_URL = `http://127.0.0.1:${STUB_PORT}`;
export const appUrl = (name: keyof typeof APPS) => `http://127.0.0.1:${APPS[name].port}`;

export default defineConfig({
  testDir: './e2e',
  outputDir: './e2e/.results',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    trace: 'retain-on-failure',
    // Headless Chromium has no GPU; mapbox-gl needs WebGL, so use the software one.
    launchOptions: {
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: 'node e2e/stub-openai.mjs',
      url: `${STUB_URL}/__requests`,
      env: { STUB_PORT: String(STUB_PORT) },
      reuseExistingServer: false,
    },
    ...Object.values(APPS).map((app) => ({
      command: `npx next start -H 127.0.0.1 -p ${app.port}`,
      url: `http://127.0.0.1:${app.port}/api/health`,
      env: { ...app.env, OPENAI_MODEL: '', CHAT_DAILY_BUDGET: '' },
      reuseExistingServer: false,
      timeout: 60_000,
    })),
  ],
});

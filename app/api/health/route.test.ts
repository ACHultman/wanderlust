import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const retrieve = vi.hoisted(() => vi.fn());

vi.mock('openai', () => {
  class APIConnectionError extends Error {}
  class APIConnectionTimeoutError extends APIConnectionError {}
  return {
    default: class FakeOpenAI {
      models = { retrieve };
    },
    APIConnectionError,
    APIConnectionTimeoutError,
  };
});

import { APIConnectionTimeoutError } from 'openai';
import { backend, resetBackend } from '@/lib/backend';
import { GET } from './route';

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', 'sk-test');
  vi.stubEnv('OPENAI_MODEL', '');
  vi.stubEnv('CHAT_DAILY_BUDGET', '');
  resetBackend();
});

afterEach(() => {
  vi.unstubAllEnvs();
  retrieve.mockReset();
});

describe('GET /api/health', () => {
  it('reports ok and live when the model lookup succeeds', async () => {
    retrieve.mockResolvedValue({ id: 'gpt-6-luna' });

    const response = await GET();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: 'ok', chat: 'live' });
    expect(body).not.toHaveProperty('reason');
    expect(Number.isNaN(Date.parse(body.checkedAt))).toBe(false);
    expect(retrieve).toHaveBeenCalledWith('gpt-6-luna');
  });

  it('checks the model named by OPENAI_MODEL', async () => {
    vi.stubEnv('OPENAI_MODEL', 'my-model');
    retrieve.mockResolvedValue({ id: 'my-model' });

    await GET();

    expect(retrieve).toHaveBeenCalledWith('my-model');
  });

  it('reports not_configured without calling upstream when there is no key', async () => {
    vi.stubEnv('OPENAI_API_KEY', '');

    const body = await (await GET()).json();

    expect(body).toMatchObject({ status: 'degraded', chat: 'replay', reason: 'not_configured' });
    expect(retrieve).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'credential_rejected'],
    [403, 'credential_rejected'],
    [404, 'model_unavailable'],
    [429, 'rate_limited'],
    [500, 'upstream_error'],
  ])('maps an upstream %i to "%s" and still answers 200', async (status, reason) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    retrieve.mockRejectedValue(
      Object.assign(new Error('Incorrect API key provided: sk-proj-abc123'), { status })
    );

    const response = await GET();
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ status: 'degraded', chat: 'replay', reason });
    // Nothing from the upstream error reaches the visitor or the log line.
    expect(text).not.toContain('sk-proj');
    expect(text).not.toContain('Incorrect');
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(['chat', 'checkedAt', 'reason', 'status']);
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('sk-proj');
    consoleError.mockRestore();
  });

  it('reports a timeout as a timeout', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    retrieve.mockRejectedValue(new APIConnectionTimeoutError());

    expect(await (await GET()).json()).toMatchObject({ status: 'degraded', reason: 'timeout' });
    consoleError.mockRestore();
  });

  it('caches the upstream check between requests', async () => {
    retrieve.mockResolvedValue({ id: 'gpt-6-luna' });

    await GET();
    await GET();
    await GET();

    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it('reflects a failure seen by a real chat turn even though the lookup passes', async () => {
    retrieve.mockResolvedValue({ id: 'gpt-6-luna' });
    await GET();

    backend().health.reportFailure('rate_limited');

    expect(await (await GET()).json()).toMatchObject({
      status: 'degraded',
      reason: 'rate_limited',
    });
  });

  it('is cacheable by the CDN for a short time only', async () => {
    retrieve.mockResolvedValue({ id: 'gpt-6-luna' });

    expect((await GET()).headers.get('cache-control')).toContain('s-maxage=30');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { CHAT_PROBE_MESSAGE, runChecks, runChecksWithRetry, STEP_NAMES } from './checks.mjs';
import {
  failureName,
  hintFor,
  issueBody,
  issueTitle,
  LABEL,
  planIssue,
  readState,
  syncIssue,
} from './issue.mjs';

const BASE = 'https://example.test';
const PAGE = '<html><title>Wanderlust</title><script id="__NEXT_DATA__"></script></html>';
const now = () => new Date('2026-12-24T13:17:00Z');

const ndjson = (...events: object[]) => events.map((event) => JSON.stringify(event)).join('\n');
const GOOD_TURN = ndjson(
  { type: 'map', action: { type: 'update_map', center: { longitude: 2, latitude: 48, zoom: 11 } } },
  { type: 'text', delta: 'Paris.' },
  { type: 'done', responseId: 'resp_1' }
);

type Route = { status?: number; body?: string | object; throws?: Error };

/** A fake site: answers each path from a table and records what was asked. */
function site(routes: { page?: Route; health?: Route; chat?: Route }) {
  const calls: Array<{ method: string; path: string; body?: string }> = [];
  const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    calls.push({ method: init?.method ?? 'GET', path, body: init?.body as string | undefined });
    const route = path === '/' ? routes.page : path === '/api/health' ? routes.health : routes.chat;
    if (!route) {
      return new Response('not found', { status: 404 });
    }
    if (route.throws) {
      throw route.throws;
    }
    const body = typeof route.body === 'string' ? route.body : JSON.stringify(route.body ?? {});
    return new Response(body, { status: route.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const healthy = { page: { body: PAGE }, health: { body: { status: 'ok', chat: 'live' } } };
const check = (routes: Parameters<typeof site>[0]) => {
  const { fetchImpl, calls } = site(routes);
  return runChecks({ baseUrl: BASE, fetch: fetchImpl, now }).then((result) => ({ result, calls }));
};

describe('runChecks', () => {
  it('passes when the page loads, the backend is healthy and a real turn calls a tool', async () => {
    const { result, calls } = await check({ ...healthy, chat: { body: GOOD_TURN } });

    expect(result).toMatchObject({
      ok: true,
      failedStep: null,
      checkedAt: '2026-12-24T13:17:00.000Z',
    });
    expect(result.steps.map((step) => [step.name, step.ok, step.skipped ?? false])).toEqual(
      STEP_NAMES.map((name) => [name, true, false])
    );
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /',
      'GET /api/health',
      'POST /api/chat',
    ]);
    expect(JSON.parse(calls[2].body!)).toEqual({ message: CHAT_PROBE_MESSAGE });
  });

  it.each([
    ['the page answers 500', { page: { status: 500, body: 'oops' } }, 'GET / answered 500'],
    ['the page is not the app', { page: { body: '<html>parked domain</html>' } }, 'not the app'],
    [
      'the page cannot be reached',
      { page: { throws: Object.assign(new Error('x'), { name: 'TimeoutError' }) } },
      'timed out',
    ],
  ])('fails at "page" when %s, and asks nothing else', async (_, routes, detail) => {
    const { result, calls } = await check(routes);

    expect(result).toMatchObject({ ok: false, failedStep: 'page' });
    expect(result.steps[0].detail).toContain(detail);
    expect(result.steps.slice(1).every((step) => step.skipped)).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['is missing (the state before this was deployed)', undefined, 'answered 404'],
    ['is not a health report', { body: { hello: 'world' } }, 'not a health report'],
    ['answers 500', { status: 500, body: 'x' }, 'answered 500'],
  ])('fails at "health endpoint" when it %s', async (_, health, detail) => {
    const { result } = await check({ page: { body: PAGE }, health });

    expect(result.failedStep).toBe('health endpoint');
    expect(result.steps[1].detail).toContain(detail);
  });

  it('fails at "model backend" with the reason, and does not spend a chat turn', async () => {
    const { result, calls } = await check({
      page: { body: PAGE },
      health: { body: { status: 'degraded', chat: 'replay', reason: 'credential_rejected' } },
      chat: { body: GOOD_TURN },
    });

    expect(result.failedStep).toBe('model backend');
    expect(result.steps[2].detail).toBe('reported degraded: credential_rejected');
    expect(result.steps[3]).toMatchObject({ skipped: true });
    expect(calls.some((call) => call.path === '/api/chat')).toBe(false);
  });

  it('does not repeat a reason it does not recognise as a code', async () => {
    const { result } = await check({
      page: { body: PAGE },
      health: { body: { status: 'degraded', chat: 'replay', reason: 'Incorrect API key sk-abc' } },
    });

    expect(result.steps[2].detail).toBe('reported degraded: unknown');
  });

  it.each([
    ['answers 503', { status: 503, body: { code: 'unavailable' } }, 'answered 503'],
    ['answers 429', { status: 429, body: {} }, 'answered 429'],
    [
      'ends in an error event',
      { body: ndjson({ type: 'error', message: 'Something went wrong talking to the model.' }) },
      'error event',
    ],
    ['never finishes', { body: ndjson({ type: 'text', delta: 'Paris' }) }, 'without a done event'],
    [
      'replies in text only, with no tool call',
      {
        body: ndjson({ type: 'text', delta: 'Paris is nice.' }, { type: 'done', responseId: 'r' }),
      },
      'no tool call',
    ],
  ])('fails at "chat turn" when the turn %s', async (_, chat, detail) => {
    const { result } = await check({ ...healthy, chat });

    expect(result.failedStep).toBe('chat turn');
    expect(result.steps[3].detail).toContain(detail);
  });

  it('never copies a response body into a result', async () => {
    const secret = 'sk-proj-SECRET';
    const results = await Promise.all([
      check({ page: { status: 500, body: secret } }),
      check({ page: { body: PAGE }, health: { status: 500, body: secret } }),
      check({ ...healthy, chat: { status: 500, body: secret } }),
      check({ ...healthy, chat: { body: ndjson({ type: 'error', message: secret }) } }),
    ]);

    expect(JSON.stringify(results.map(({ result }) => result))).not.toContain(secret);
  });
});

describe('runChecksWithRetry', () => {
  it('does not retry a pass', async () => {
    const { fetchImpl } = site({ ...healthy, chat: { body: GOOD_TURN } });
    const sleep = vi.fn(async () => {});

    const result = await runChecksWithRetry({ baseUrl: BASE, fetch: fetchImpl, sleep });

    expect(result.ok).toBe(true);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries a failure once, and reports the second result', async () => {
    let attempt = 0;
    const flaky = vi.fn(async (input: string | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/') {
        attempt += 1;
        return attempt === 1 ? new Response('x', { status: 502 }) : new Response(PAGE);
      }
      return path === '/api/health'
        ? Response.json({ status: 'ok', chat: 'live' })
        : new Response(GOOD_TURN);
    }) as unknown as typeof fetch;
    const sleep = vi.fn(async () => {});

    const result = await runChecksWithRetry({
      baseUrl: BASE,
      fetch: flaky,
      sleep,
      retryDelayMs: 5,
    });

    expect(result.ok).toBe(true);
    expect(sleep).toHaveBeenCalledWith(5);
  });
});

async function failing(reason = 'credential_rejected') {
  return (
    await check({
      page: { body: PAGE },
      health: { body: { status: 'degraded', chat: 'replay', reason } },
    })
  ).result;
}
const passing = async () => (await check({ ...healthy, chat: { body: GOOD_TURN } })).result;

describe('issue text', () => {
  it('names the failing step, with the reason for a backend failure', async () => {
    const result = await failing();

    expect(failureName(result)).toBe('model backend (credential_rejected)');
    expect(issueTitle(result)).toBe(
      'Production check failing: model backend (credential_rejected)'
    );
    expect(hintFor(result)).toContain('replace `OPENAI_API_KEY`');
  });

  it('writes a body that says what failed, what to do, and since when', async () => {
    const body = issueBody(await failing(), {
      since: '2026-12-20T13:17:00.000Z',
      runs: 5,
      runUrl: 'https://github.com/o/r/actions/runs/1',
    });

    expect(body).toContain('failing at **model backend (credential_rejected)**');
    expect(body).toContain('| model backend | **FAIL** | reported degraded: credential_rejected |');
    expect(body).toContain('| chat turn | skipped |');
    expect(body).toContain('Failing since: 2026-12-20T13:17:00.000Z');
    expect(body).toContain('5 failed runs in a row');
    expect(body).toContain('https://github.com/o/r/actions/runs/1');
    expect(body).not.toContain('—');
    expect(readState(body)).toEqual({
      step: 'model backend (credential_rejected)',
      since: '2026-12-20T13:17:00.000Z',
      runs: 5,
    });
  });

  it('has advice for every step and every backend reason', async () => {
    for (const reason of [
      'not_configured',
      'credential_rejected',
      'model_unavailable',
      'rate_limited',
      'upstream_error',
      'timeout',
      'budget_exhausted',
    ]) {
      expect(hintFor(await failing(reason)).length).toBeGreaterThan(30);
    }
    expect(hintFor((await check({})).result).length).toBeGreaterThan(30);
    expect(hintFor((await check({ page: { body: PAGE } })).result).length).toBeGreaterThan(30);
    expect(
      hintFor((await check({ ...healthy, chat: { status: 500 } })).result).length
    ).toBeGreaterThan(30);
  });
});

/** The plan as a loose record, so a test can read a field without narrowing the union. */
const plan_ = (...args: Parameters<typeof planIssue>) =>
  planIssue(...args) as {
    action: string;
    number?: number;
    title?: string;
    body: string;
    comment: string | null;
  };

describe('planIssue', () => {
  it('does nothing when the check passes and no issue is open', async () => {
    expect(planIssue(await passing(), null)).toEqual({ action: 'none' });
  });

  it('opens an issue on the first failure', async () => {
    const plan = plan_(await failing(), null);

    expect(plan).toMatchObject({
      action: 'open',
      title: 'Production check failing: model backend (credential_rejected)',
    });
    expect(readState(plan.body)).toMatchObject({ since: '2026-12-24T13:17:00.000Z', runs: 1 });
  });

  it('updates the same issue while it keeps failing, without a comment', async () => {
    const first = plan_(await failing(), null);
    const plan = plan_(await failing(), { number: 12, body: first.body });

    expect(plan).toMatchObject({ action: 'update', number: 12, comment: null });
    expect(readState(plan.body)).toMatchObject({ since: '2026-12-24T13:17:00.000Z', runs: 2 });
  });

  it('comments when the failure moves to a different step', async () => {
    const first = plan_(await failing(), null);
    const plan = plan_(await failing('rate_limited'), { number: 12, body: first.body });

    expect(plan).toMatchObject({
      action: 'update',
      title: 'Production check failing: model backend (rate_limited)',
      comment:
        'Still failing, but now at **model backend (rate_limited)** (was model backend (credential_rejected)).',
    });
  });

  it('closes the issue on recovery, saying how long it was broken', async () => {
    const first = plan_(await failing(), null);
    const plan = plan_(await passing(), { number: 12, body: first.body });

    expect(plan).toMatchObject({ action: 'close', number: 12 });
    expect(plan.comment).toContain('Recovered.');
    expect(plan.comment).toContain('failing since 2026-12-24T13:17:00.000Z');
  });

  it('copes with an issue body someone edited by hand', async () => {
    const plan = plan_(await failing(), { number: 12, body: 'I rewrote this.' });

    expect(plan).toMatchObject({ action: 'update', comment: null });
    expect(readState(plan.body)).toMatchObject({ runs: 1 });
  });
});

describe('syncIssue', () => {
  function github(openIssues: object[], overrides: Record<string, number> = {}) {
    const calls: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const path = String(input).replace('https://api.github.com/repos/o/r', '');
      const method = init?.method ?? 'GET';
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tok');
      const status = overrides[`${method} ${path.split('?')[0]}`];
      if (status) {
        return Response.json({ message: 'no' }, { status });
      }
      if (method === 'GET') {
        return Response.json(openIssues);
      }
      return Response.json(
        { number: 7, html_url: 'https://github.com/o/r/issues/7' },
        { status: 201 }
      );
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }
  const options = (fetchImpl: typeof fetch) => ({ repo: 'o/r', token: 'tok', fetch: fetchImpl });

  it('creates the label and one issue on a first failure', async () => {
    const { fetchImpl, calls } = github([]);

    const outcome = await syncIssue(await failing(), options(fetchImpl));

    expect(outcome).toMatchObject({ action: 'open', number: 7 });
    expect(calls.map((call) => `${call.method} ${call.path.split('?')[0]}`)).toEqual([
      'GET /issues',
      'POST /labels',
      'POST /issues',
    ]);
    expect(calls[0].path).toContain(`labels=${LABEL}`);
    expect(calls[0].path).toContain('state=open');
    expect(calls[2].body).toMatchObject({ labels: [LABEL] });
  });

  it('is fine with the label already existing', async () => {
    const { fetchImpl } = github([], { 'POST /labels': 422 });

    await expect(syncIssue(await failing(), options(fetchImpl))).resolves.toMatchObject({
      action: 'open',
    });
  });

  it('edits the open issue instead of opening a second one', async () => {
    const existing = { number: 3, body: '', html_url: 'https://github.com/o/r/issues/3' };
    const { fetchImpl, calls } = github([{ number: 99, pull_request: {} }, existing]);

    const outcome = await syncIssue(await failing(), options(fetchImpl));

    expect(outcome).toMatchObject({ action: 'update', number: 3 });
    expect(calls.map((call) => `${call.method} ${call.path.split('?')[0]}`)).toEqual([
      'GET /issues',
      'PATCH /issues/3',
    ]);
  });

  it('comments and closes on recovery', async () => {
    const { fetchImpl, calls } = github([{ number: 3, body: '', html_url: 'u' }]);

    await syncIssue(await passing(), options(fetchImpl));

    expect(calls.map((call) => `${call.method} ${call.path.split('?')[0]}`)).toEqual([
      'GET /issues',
      'POST /issues/3/comments',
      'PATCH /issues/3',
    ]);
    expect(calls[2].body).toEqual({ state: 'closed', state_reason: 'completed' });
  });

  it('touches nothing when all is well', async () => {
    const { fetchImpl, calls } = github([]);

    expect(await syncIssue(await passing(), options(fetchImpl))).toEqual({ action: 'none' });
    expect(calls).toHaveLength(1);
  });

  it('throws when GitHub refuses, so the run fails loudly', async () => {
    const { fetchImpl } = github([], { 'POST /issues': 403 });

    await expect(syncIssue(await failing(), options(fetchImpl))).rejects.toThrow(
      'GitHub POST /issues answered 403'
    );
  });
});

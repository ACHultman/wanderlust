// The production check: what "the demo works" means, as a sequence of steps.
//
// Plain Node with no dependencies, so the workflow can run it without installing
// anything. Nothing in a result ever contains a response body: step details are
// status codes and this app's own coarse reason codes, because they end up in a
// public GitHub issue.

/** @typedef {{ name: string, ok: boolean, detail: string, skipped?: boolean }} Step */
/** @typedef {{ ok: boolean, failedStep: string | null, steps: Step[], checkedAt: string, baseUrl: string }} CheckResult */

export const STEP_NAMES = ['page', 'health endpoint', 'model backend', 'chat turn'];

/** One short message, so the daily real turn costs next to nothing. */
export const CHAT_PROBE_MESSAGE = 'Show me Paris on the map.';

const pass = (name, detail) => ({ name, ok: true, detail });
const fail = (name, detail) => ({ name, ok: false, detail });
const skip = (name, detail) => ({ name, ok: true, skipped: true, detail });

const describeError = (error) =>
  error?.name === 'TimeoutError' || error?.name === 'AbortError'
    ? 'timed out'
    : `request failed (${error?.cause?.code ?? error?.name ?? 'unknown error'})`;

async function checkPage(baseUrl, fetchImpl) {
  const name = 'page';
  try {
    const response = await fetchImpl(baseUrl, {
      headers: { Accept: 'text/html' },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status !== 200) {
      return fail(name, `GET / answered ${response.status}`);
    }
    const html = await response.text();
    if (!html.includes('Wanderlust') || !html.includes('__NEXT_DATA__')) {
      return fail(name, 'GET / answered 200 but the page is not the app');
    }
    return pass(name, 'GET / answered 200 with the app');
  } catch (error) {
    return fail(name, `GET / ${describeError(error)}`);
  }
}

/** Returns the step for the endpoint itself, plus the report when it is well-formed. */
async function checkHealthEndpoint(baseUrl, fetchImpl) {
  const name = 'health endpoint';
  try {
    const response = await fetchImpl(new URL('/api/health', baseUrl), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status !== 200) {
      return { step: fail(name, `GET /api/health answered ${response.status}`) };
    }
    const report = await response.json().catch(() => null);
    const wellFormed =
      report &&
      (report.status === 'ok' || report.status === 'degraded') &&
      (report.chat === 'live' || report.chat === 'replay');
    if (!wellFormed) {
      return { step: fail(name, 'GET /api/health answered 200 but not a health report') };
    }
    return { step: pass(name, 'GET /api/health answered a health report'), report };
  } catch (error) {
    return { step: fail(name, `GET /api/health ${describeError(error)}`) };
  }
}

function checkBackend(report) {
  const name = 'model backend';
  if (report.status === 'ok' && report.chat === 'live') {
    return pass(name, 'reported ok');
  }
  // Only ever one of the app's own codes; anything else is not repeated.
  const reason = /^[a-z_]{1,40}$/.test(report.reason ?? '') ? report.reason : 'unknown';
  return fail(name, `reported degraded: ${reason}`);
}

async function checkChatTurn(baseUrl, fetchImpl) {
  const name = 'chat turn';
  try {
    const response = await fetchImpl(new URL('/api/chat', baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: CHAT_PROBE_MESSAGE }),
      signal: AbortSignal.timeout(75_000),
    });
    if (response.status !== 200) {
      return fail(name, `POST /api/chat answered ${response.status}`);
    }

    const events = (await response.text())
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      });
    const count = (type) => events.filter((event) => event?.type === type).length;

    if (count('error') > 0) {
      return fail(name, 'the reply stream ended with an error event');
    }
    if (count('done') === 0) {
      return fail(name, 'the reply stream ended without a done event');
    }
    if (count('map') === 0) {
      return fail(name, 'the model replied but made no tool call (no map event)');
    }
    return pass(
      name,
      `${count('map')} tool ${count('map') === 1 ? 'call' : 'calls'}, ${count('text')} text chunks`
    );
  } catch (error) {
    return fail(name, `POST /api/chat ${describeError(error)}`);
  }
}

/**
 * Runs the steps in order and stops at the first failure. Later steps are reported as
 * skipped: a chat turn is only attempted when the backend says it is healthy, so a
 * known-bad backend is never sent a paid request.
 *
 * @param {{ baseUrl: string, fetch?: typeof fetch, now?: () => Date }} options
 * @returns {Promise<CheckResult>}
 */
export async function runChecks({ baseUrl, fetch: fetchImpl = fetch, now = () => new Date() }) {
  /** @type {Step[]} */
  const steps = [];
  const done = () => {
    const failed = steps.find((step) => !step.ok);
    for (const name of STEP_NAMES.slice(steps.length)) {
      steps.push(skip(name, 'not run: an earlier step failed'));
    }
    return {
      ok: !failed,
      failedStep: failed?.name ?? null,
      steps,
      checkedAt: now().toISOString(),
      baseUrl,
    };
  };

  steps.push(await checkPage(baseUrl, fetchImpl));
  if (!steps.at(-1).ok) {
    return done();
  }

  const { step, report } = await checkHealthEndpoint(baseUrl, fetchImpl);
  steps.push(step);
  if (!step.ok) {
    return done();
  }

  steps.push(checkBackend(report));
  if (!steps.at(-1).ok) {
    return done();
  }

  steps.push(await checkChatTurn(baseUrl, fetchImpl));
  return done();
}

/**
 * Runs the checks, and once more after a pause if they fail, so one dropped request
 * does not open an issue.
 */
export async function runChecksWithRetry({ retryDelayMs = 30_000, sleep, ...options }) {
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const first = await runChecks(options);
  if (first.ok) {
    return first;
  }
  await wait(retryDelayMs);
  return runChecks(options);
}

/**
 * Whether the model backend can be used right now, and why not when it cannot.
 *
 * This file has no dependency on the OpenAI SDK, so the browser can share the types
 * and the tests can drive the logic with a fake probe and a fake clock.
 */

/**
 * Coarse, public reasons. These are categories, never upstream messages: the raw
 * error stays in the server log.
 */
export const HEALTH_REASONS = [
  'not_configured',
  'credential_rejected',
  'model_unavailable',
  'rate_limited',
  'upstream_error',
  'timeout',
  'budget_exhausted',
] as const;

export type HealthReason = (typeof HEALTH_REASONS)[number];

export type BackendHealth = { status: 'ok' } | { status: 'degraded'; reason: HealthReason };

/** The body of GET /api/health. */
export type HealthReport = {
  status: 'ok' | 'degraded';
  /** What the chat will do with a message right now. */
  chat: 'live' | 'replay';
  reason?: HealthReason;
  checkedAt: string;
};

export const OK: BackendHealth = { status: 'ok' };
export const degraded = (reason: HealthReason): BackendHealth => ({ status: 'degraded', reason });

export function toHealthReport(health: BackendHealth, checkedAt: number): HealthReport {
  return {
    status: health.status,
    chat: health.status === 'ok' ? 'live' : 'replay',
    ...(health.status === 'degraded' ? { reason: health.reason } : {}),
    checkedAt: new Date(checkedAt).toISOString(),
  };
}

/**
 * Maps an error from the OpenAI SDK (or from fetch) to a health reason.
 *
 * Returns null for errors that say nothing about the backend as a whole: a 400 for one
 * odd request must not take the demo offline for everyone, otherwise any visitor could
 * flip the site into replay mode by sending a bad `previousResponseId`.
 */
export function classifyFailure(error: unknown): HealthReason | null {
  if (typeof error !== 'object' || error === null) {
    return null;
  }

  const { status, name } = error as { status?: unknown; name?: unknown };

  if (typeof status === 'number') {
    if (status === 401 || status === 403) {
      return 'credential_rejected';
    }
    if (status === 429) {
      return 'rate_limited';
    }
    if (status === 408) {
      return 'timeout';
    }
    if (status >= 500) {
      return 'upstream_error';
    }
    return null;
  }

  if (typeof name === 'string') {
    if (name === 'APIConnectionTimeoutError' || name === 'TimeoutError') {
      return 'timeout';
    }
    if (name === 'APIConnectionError') {
      return 'upstream_error';
    }
  }

  return null;
}

export type HealthMonitorOptions = {
  /** The cheap upstream check. Must not throw; must not spend tokens. */
  probe: () => Promise<BackendHealth>;
  now?: () => number;
  /** How long a healthy probe result is trusted. */
  okTtlMs?: number;
  /** How long an unhealthy probe result is trusted before probing again. */
  degradedTtlMs?: number;
  /** How long a failure seen on a real chat turn overrides the probe. */
  failureHoldMs?: number;
};

export type HealthSnapshot = { health: BackendHealth; checkedAt: number };

/**
 * Caches the probe and folds in what real chat turns observe.
 *
 * The probe (a model lookup) proves the credential and the model exist, but it cannot
 * see everything: an account that has run out of quota still passes it. So a failure
 * on a real turn is held for `failureHoldMs` and wins over a passing probe, and a
 * successful turn clears it.
 *
 * State lives in this process. On a serverless platform that means per instance, so
 * two instances can disagree for a few minutes. The browser does not rely on this
 * alone: a failed turn falls back to replay on its own.
 */
export function createHealthMonitor({
  probe,
  now = Date.now,
  okTtlMs = 5 * 60_000,
  degradedTtlMs = 60_000,
  failureHoldMs = 10 * 60_000,
}: HealthMonitorOptions) {
  let probed: HealthSnapshot | null = null;
  let observed: { reason: HealthReason; at: number } | null = null;
  let inFlight: Promise<HealthSnapshot> | null = null;

  const fresh = (snapshot: HealthSnapshot) =>
    now() - snapshot.checkedAt < (snapshot.health.status === 'ok' ? okTtlMs : degradedTtlMs);

  async function runProbe(): Promise<HealthSnapshot> {
    let health: BackendHealth;
    try {
      health = await probe();
    } catch {
      health = degraded('upstream_error');
    }
    probed = { health, checkedAt: now() };
    return probed;
  }

  return {
    async check(): Promise<HealthSnapshot> {
      if (observed && now() - observed.at < failureHoldMs) {
        return { health: degraded(observed.reason), checkedAt: observed.at };
      }
      observed = null;

      if (probed && fresh(probed)) {
        return probed;
      }

      // Concurrent callers share one upstream request.
      inFlight ??= runProbe().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },

    /** A real chat turn failed in a way that says the backend is down. */
    reportFailure(reason: HealthReason) {
      observed = { reason, at: now() };
    },

    /** A real chat turn worked. */
    reportSuccess() {
      observed = null;
      probed = { health: OK, checkedAt: now() };
    },

    reset() {
      probed = null;
      observed = null;
      inFlight = null;
    },
  };
}

export type HealthMonitor = ReturnType<typeof createHealthMonitor>;

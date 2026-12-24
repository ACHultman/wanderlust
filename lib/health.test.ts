import { describe, expect, it, vi } from 'vitest';
import {
  classifyFailure,
  createHealthMonitor,
  degraded,
  OK,
  toHealthReport,
  type BackendHealth,
} from './health';

describe('classifyFailure', () => {
  it.each([
    [{ status: 401 }, 'credential_rejected'],
    [{ status: 403 }, 'credential_rejected'],
    [{ status: 429 }, 'rate_limited'],
    [{ status: 408 }, 'timeout'],
    [{ status: 500 }, 'upstream_error'],
    [{ status: 503 }, 'upstream_error'],
    [{ name: 'APIConnectionTimeoutError' }, 'timeout'],
    [{ name: 'TimeoutError' }, 'timeout'],
    [{ name: 'APIConnectionError' }, 'upstream_error'],
  ])('%j is "%s"', (error, reason) => {
    expect(classifyFailure(error)).toBe(reason);
  });

  it.each([
    [{ status: 400 }],
    [{ status: 404 }],
    [{ status: 422 }],
    [new Error('Stream ended without a response.completed event')],
    ['a string'],
    [null],
    [undefined],
  ])('%j says nothing about the backend', (error) => {
    expect(classifyFailure(error)).toBeNull();
  });
});

describe('toHealthReport', () => {
  it('reports ok as live, with no reason', () => {
    expect(toHealthReport(OK, 0)).toEqual({
      status: 'ok',
      chat: 'live',
      checkedAt: '1970-01-01T00:00:00.000Z',
    });
  });

  it('reports degraded as replay, with the reason', () => {
    expect(toHealthReport(degraded('timeout'), 1000)).toEqual({
      status: 'degraded',
      chat: 'replay',
      reason: 'timeout',
      checkedAt: '1970-01-01T00:00:01.000Z',
    });
  });
});

function setup(results: Array<BackendHealth | Error>) {
  let time = 0;
  const probe = vi.fn(async () => {
    const next = results.length > 1 ? results.shift()! : results[0];
    if (next instanceof Error) {
      throw next;
    }
    return next;
  });
  const monitor = createHealthMonitor({
    probe,
    now: () => time,
    okTtlMs: 300,
    degradedTtlMs: 60,
    failureHoldMs: 600,
  });
  return {
    monitor,
    probe,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('createHealthMonitor', () => {
  it('probes on first use and caches a healthy result for okTtlMs', async () => {
    const { monitor, probe, advance } = setup([OK]);

    expect((await monitor.check()).health).toEqual(OK);
    advance(299);
    await monitor.check();
    expect(probe).toHaveBeenCalledTimes(1);

    advance(1);
    await monitor.check();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('rechecks an unhealthy result sooner, so recovery shows up quickly', async () => {
    const { monitor, probe, advance } = setup([degraded('credential_rejected'), OK]);

    expect((await monitor.check()).health).toEqual(degraded('credential_rejected'));
    advance(59);
    expect((await monitor.check()).health.status).toBe('degraded');
    expect(probe).toHaveBeenCalledTimes(1);

    advance(1);
    expect((await monitor.check()).health).toEqual(OK);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('shares one probe between concurrent callers', async () => {
    const { monitor, probe } = setup([OK]);

    await Promise.all([monitor.check(), monitor.check(), monitor.check()]);

    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('treats a probe that throws as an upstream error', async () => {
    const { monitor } = setup([new Error('boom')]);

    expect((await monitor.check()).health).toEqual(degraded('upstream_error'));
  });

  it('lets a failure from a real turn override a passing probe, for failureHoldMs', async () => {
    const { monitor, probe, advance } = setup([OK]);
    await monitor.check();

    monitor.reportFailure('rate_limited');

    expect((await monitor.check()).health).toEqual(degraded('rate_limited'));
    advance(599);
    expect((await monitor.check()).health).toEqual(degraded('rate_limited'));
    expect(probe).toHaveBeenCalledTimes(1);

    advance(1);
    expect((await monitor.check()).health).toEqual(OK);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('clears a held failure as soon as a real turn succeeds', async () => {
    const { monitor, probe } = setup([degraded('upstream_error')]);
    await monitor.check();
    monitor.reportFailure('upstream_error');

    monitor.reportSuccess();

    expect((await monitor.check()).health).toEqual(OK);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('reports when the state was established, not when it was asked for', async () => {
    const { monitor, advance } = setup([OK]);
    advance(1000);
    await monitor.check();
    advance(100);

    expect((await monitor.check()).checkedAt).toBe(1000);
  });
});

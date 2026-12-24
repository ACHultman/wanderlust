import { describe, expect, it } from 'vitest';
import { describeCause, modeFromHealth, readRejection } from './chat-client';

describe('modeFromHealth', () => {
  it('goes live only on an explicit, well-formed "live"', () => {
    expect(modeFromHealth(200, { status: 'ok', chat: 'live', checkedAt: 'x' })).toEqual({
      kind: 'live',
    });
  });

  it('replays, with the reason, when the backend is degraded', () => {
    expect(
      modeFromHealth(200, { status: 'degraded', chat: 'replay', reason: 'credential_rejected' })
    ).toEqual({ kind: 'replay', cause: { kind: 'offline', reason: 'credential_rejected' } });
  });

  it.each([
    ['a 404 (the route is not deployed)', 404, null],
    ['a 500', 500, { status: 'ok', chat: 'live' }],
    ['a body that is not a health report', 200, { hello: 'world' }],
    ['an HTML error page', 200, null],
    ['a network failure', 0, null],
  ])('replays on %s', (_, status, body) => {
    expect(modeFromHealth(status, body)).toEqual({
      kind: 'replay',
      cause: { kind: 'offline', reason: 'unreachable' },
    });
  });
});

describe('readRejection', () => {
  it('switches to recordings on 503 unavailable, keeping the reason', () => {
    expect(readRejection(503, { code: 'unavailable', reason: 'budget_exhausted' })).toEqual({
      kind: 'replay',
      cause: { kind: 'offline', reason: 'budget_exhausted' },
    });
  });

  it('switches to recordings on a visitor rate limit, with the wait', () => {
    expect(readRejection(429, { code: 'rate_limited', retryAfterSeconds: 42 })).toEqual({
      kind: 'replay',
      cause: { kind: 'rate_limited', retryAfterSeconds: 42 },
    });
    expect(readRejection(429, null)).toMatchObject({ cause: { retryAfterSeconds: 60 } });
  });

  it('treats 400 and 413 as this request being wrong, not the backend', () => {
    expect(readRejection(400, { code: 'invalid' })).toEqual({ kind: 'error' });
    expect(readRejection(413, { code: 'invalid' })).toEqual({ kind: 'error' });
  });

  it('switches to recordings on anything else, including the old 500', () => {
    for (const status of [500, 502, 504, 404]) {
      expect(readRejection(status, '<html>')).toEqual({
        kind: 'replay',
        cause: { kind: 'offline', reason: 'unreachable' },
      });
    }
  });
});

describe('describeCause', () => {
  it('always says the recordings are hand-written and not live', () => {
    const causes = [
      { kind: 'offline', reason: 'credential_rejected' },
      { kind: 'offline', reason: 'budget_exhausted' },
      { kind: 'offline', reason: 'unreachable' },
      { kind: 'rate_limited', retryAfterSeconds: 90 },
    ] as const;

    for (const cause of causes) {
      const { title, detail } = describeCause(cause);
      expect(title.length).toBeGreaterThan(10);
      expect(detail).toContain('wrote by hand');
      expect(detail).toContain('Nothing in a recording is generated live');
      // The reason code is for the operator. Visitors get plain words.
      expect(title + detail).not.toMatch(/credential|rejected|_/);
    }
  });

  it('tells a rate-limited visitor how long to wait', () => {
    expect(describeCause({ kind: 'rate_limited', retryAfterSeconds: 90 }).detail).toContain(
      'about 2 minutes'
    );
    expect(describeCause({ kind: 'rate_limited', retryAfterSeconds: 30 }).detail).toContain(
      'about 1 minute.'
    );
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  addressBucket,
  checkRateLimit,
  clientAddress,
  clientKey,
  dailyBudgetFromEnv,
  DEFAULT_DAILY_BUDGET,
  memoryStore,
  spendDailyBudget,
  storeFromEnv,
  upstashStore,
  withFallback,
  type RateRule,
} from './rate-limit';

const headers = (init: Record<string, string>) => new Headers(init);

describe('clientAddress', () => {
  it('prefers the platform headers, in order', () => {
    expect(
      clientAddress(
        headers({
          'x-vercel-forwarded-for': '203.0.113.1',
          'x-real-ip': '203.0.113.2',
          'x-forwarded-for': '203.0.113.3',
        })
      )
    ).toBe('203.0.113.1');
    expect(
      clientAddress(headers({ 'x-real-ip': '203.0.113.2', 'x-forwarded-for': '203.0.113.3' }))
    ).toBe('203.0.113.2');
  });

  it('takes the first hop of x-forwarded-for', () => {
    expect(clientAddress(headers({ 'x-forwarded-for': ' 203.0.113.3 , 10.0.0.1' }))).toBe(
      '203.0.113.3'
    );
  });

  it('puts requests with no address in one shared bucket rather than letting them through', () => {
    expect(clientAddress(headers({}))).toBe('unknown');
  });
});

describe('addressBucket', () => {
  it('keeps an IPv4 address whole', () => {
    expect(addressBucket('203.0.113.7')).toBe('203.0.113.7');
  });

  it('counts IPv6 per /64', () => {
    const a = addressBucket('2001:db8:abcd:12:1111:2222:3333:4444');
    const b = addressBucket('2001:0db8:abcd:0012:ffff:ffff:ffff:ffff');
    const other = addressBucket('2001:db8:abcd:13::1');

    expect(a).toBe('2001:db8:abcd:12::/64');
    expect(b).toBe(a);
    expect(other).not.toBe(a);
  });

  it('expands "::" before taking the prefix', () => {
    expect(addressBucket('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(addressBucket('::1')).toBe('0:0:0:0::/64');
  });
});

describe('clientKey', () => {
  it('is stable per bucket and does not contain the address', () => {
    const a = clientKey(headers({ 'x-forwarded-for': '203.0.113.7' }));
    const again = clientKey(headers({ 'x-forwarded-for': '203.0.113.7' }));
    const other = clientKey(headers({ 'x-forwarded-for': '203.0.113.8' }));

    expect(a).toBe(again);
    expect(a).not.toBe(other);
    expect(a).not.toContain('203');
    expect(a).toMatch(/^[0-9a-f]{24}$/);
  });
});

describe('memoryStore', () => {
  it('counts up within the lifetime and starts over after it', async () => {
    let time = 0;
    const store = memoryStore(() => time);

    expect(await store.incr('k', 10)).toBe(1);
    expect(await store.incr('k', 10)).toBe(2);
    time = 9_999;
    expect(await store.incr('k', 10)).toBe(3);
    time = 10_000;
    expect(await store.incr('k', 10)).toBe(1);
  });

  it('does not grow without bound', async () => {
    let time = 0;
    const store = memoryStore(() => time, 3);

    await store.incr('a', 1);
    await store.incr('b', 1);
    await store.incr('c', 100);
    time = 2_000;
    // "a" and "b" have expired and are pruned to make room.
    await store.incr('d', 100);
    expect(await store.incr('c', 100)).toBe(2);

    // All live: the oldest goes, the store still answers.
    await store.incr('e', 100);
    await store.incr('f', 100);
    expect(await store.incr('f', 100)).toBe(2);
  });
});

describe('checkRateLimit', () => {
  const rules: RateRule[] = [
    { name: 'burst', limit: 2, windowSeconds: 60 },
    { name: 'day', limit: 3, windowSeconds: 86_400 },
  ];

  it('allows up to the limit, then refuses with the time left in the window', async () => {
    const store = memoryStore(() => 0);
    const at = 60_000 * 10 + 15_000;

    expect(await checkRateLimit(store, 'v', rules, at)).toEqual({ ok: true });
    expect(await checkRateLimit(store, 'v', rules, at)).toEqual({ ok: true });
    expect(await checkRateLimit(store, 'v', rules, at)).toEqual({
      ok: false,
      rule: 'burst',
      retryAfterSeconds: 45,
    });
  });

  it('allows again in the next window, until the longer rule runs out', async () => {
    const store = memoryStore(() => 0);

    await checkRateLimit(store, 'v', rules, 0);
    await checkRateLimit(store, 'v', rules, 0);
    expect(await checkRateLimit(store, 'v', rules, 60_000)).toEqual({ ok: true });

    const refused = await checkRateLimit(store, 'v', rules, 120_000);
    expect(refused).toMatchObject({ ok: false, rule: 'day' });
  });

  it('counts each visitor separately', async () => {
    const store = memoryStore(() => 0);

    await checkRateLimit(store, 'a', rules, 0);
    await checkRateLimit(store, 'a', rules, 0);

    expect((await checkRateLimit(store, 'a', rules, 0)).ok).toBe(false);
    expect((await checkRateLimit(store, 'b', rules, 0)).ok).toBe(true);
  });
});

describe('daily budget', () => {
  it('reads CHAT_DAILY_BUDGET, falling back to the default on nonsense', () => {
    expect(dailyBudgetFromEnv({})).toBe(DEFAULT_DAILY_BUDGET);
    expect(dailyBudgetFromEnv({ CHAT_DAILY_BUDGET: '' })).toBe(DEFAULT_DAILY_BUDGET);
    expect(dailyBudgetFromEnv({ CHAT_DAILY_BUDGET: '50' })).toBe(50);
    expect(dailyBudgetFromEnv({ CHAT_DAILY_BUDGET: '0' })).toBe(0);
    expect(dailyBudgetFromEnv({ CHAT_DAILY_BUDGET: '-5' })).toBe(DEFAULT_DAILY_BUDGET);
    expect(dailyBudgetFromEnv({ CHAT_DAILY_BUDGET: 'lots' })).toBe(DEFAULT_DAILY_BUDGET);
  });

  it('allows `limit` turns per UTC day and resets the next day', async () => {
    const store = memoryStore(() => 0);
    const day1 = Date.parse('2026-12-24T23:59:00Z');
    const day2 = Date.parse('2026-12-25T00:00:00Z');

    expect(await spendDailyBudget(store, 2, day1)).toBe(true);
    expect(await spendDailyBudget(store, 2, day1)).toBe(true);
    expect(await spendDailyBudget(store, 2, day1)).toBe(false);
    expect(await spendDailyBudget(store, 2, day2)).toBe(true);
  });

  it('spends nothing when the budget is zero', async () => {
    const store = { incr: vi.fn(async () => 1) };

    expect(await spendDailyBudget(store, 0)).toBe(false);
    expect(store.incr).not.toHaveBeenCalled();
  });
});

describe('upstashStore', () => {
  const ok = (body: unknown) =>
    vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status: 200 }));

  it('sends INCR and EXPIRE NX as one pipeline and returns the count', async () => {
    const fetchImpl = ok([{ result: 4 }, { result: 0 }]);
    const store = upstashStore({ url: 'https://x.upstash.io/', token: 'tok', fetch: fetchImpl });

    expect(await store.incr('wl:rl:k', 60)).toBe(4);

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://x.upstash.io/pipeline');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tok');
    expect(JSON.parse(String(init?.body))).toEqual([
      ['INCR', 'wl:rl:k'],
      ['EXPIRE', 'wl:rl:k', '60', 'NX'],
    ]);
  });

  it('throws on an HTTP error or an unexpected body', async () => {
    const unauthorized = vi.fn<typeof fetch>(async () => new Response('nope', { status: 401 }));
    await expect(
      upstashStore({ url: 'https://x', token: 't', fetch: unauthorized }).incr('k', 1)
    ).rejects.toThrow('401');

    await expect(
      upstashStore({ url: 'https://x', token: 't', fetch: ok({ error: 'ERR' }) }).incr('k', 1)
    ).rejects.toThrow('unexpected shape');
  });
});

describe('withFallback', () => {
  it('keeps limiting from memory when the shared store is down', async () => {
    const onError = vi.fn();
    const broken = { incr: vi.fn(async () => Promise.reject(new Error('down'))) };
    const store = withFallback(
      broken,
      memoryStore(() => 0),
      onError
    );

    expect(await store.incr('k', 60)).toBe(1);
    expect(await store.incr('k', 60)).toBe(2);
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

describe('storeFromEnv', () => {
  it('uses memory unless both Upstash variables are set', () => {
    expect(storeFromEnv({}).kind).toBe('memory');
    expect(storeFromEnv({ UPSTASH_REDIS_REST_URL: 'https://x' }).kind).toBe('memory');
    expect(
      storeFromEnv({ UPSTASH_REDIS_REST_URL: 'https://x', UPSTASH_REDIS_REST_TOKEN: 't' }).kind
    ).toBe('upstash');
  });

  it('also accepts the names the Vercel integration sets', () => {
    expect(storeFromEnv({ KV_REST_API_URL: 'https://x', KV_REST_API_TOKEN: 't' }).kind).toBe(
      'upstash'
    );
  });
});

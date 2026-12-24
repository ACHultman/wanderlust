import { createHash } from 'node:crypto';

/**
 * Per-visitor rate limiting and a daily budget for /api/chat, which spends real money.
 *
 * Counters are fixed windows kept in a `CounterStore`. Two stores exist:
 *
 * - `memoryStore`: a Map in this process. On Vercel that is one function instance, so
 *   the limit is per instance and resets on every cold start. It stops a browser tab or
 *   a naive loop. It does not stop anyone determined.
 * - `upstashStore`: Upstash Redis over its REST API, shared by all instances. Used when
 *   the two env vars are present. This one actually holds.
 */

export interface CounterStore {
  /** Adds one to `key`, creating it with the given lifetime, and returns the new count. */
  incr(key: string, ttlSeconds: number): Promise<number>;
}

export function memoryStore(now: () => number = Date.now, maxKeys = 20_000): CounterStore {
  const counters = new Map<string, { count: number; expiresAt: number }>();

  return {
    async incr(key, ttlSeconds) {
      const time = now();
      const current = counters.get(key);

      if (current && current.expiresAt > time) {
        current.count += 1;
        return current.count;
      }

      if (counters.size >= maxKeys) {
        for (const [k, v] of counters) {
          if (v.expiresAt <= time) {
            counters.delete(k);
          }
        }
        // Still full of live keys: drop the oldest insertions rather than grow forever.
        for (const k of counters.keys()) {
          if (counters.size < maxKeys) {
            break;
          }
          counters.delete(k);
        }
      }

      counters.set(key, { count: 1, expiresAt: time + ttlSeconds * 1000 });
      return 1;
    },
  };
}

export function upstashStore({
  url,
  token,
  fetch: fetchImpl = fetch,
  timeoutMs = 1500,
}: {
  url: string;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): CounterStore {
  const endpoint = `${url.replace(/\/+$/, '')}/pipeline`;

  return {
    async incr(key, ttlSeconds) {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        // NX: only set the lifetime when the key has none, so the window does not slide.
        body: JSON.stringify([
          ['INCR', key],
          ['EXPIRE', key, String(ttlSeconds), 'NX'],
        ]),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Counter store answered ${response.status}`);
      }

      const results: unknown = await response.json();
      const count = Array.isArray(results) ? (results[0] as { result?: unknown })?.result : null;
      if (typeof count !== 'number') {
        throw new Error('Counter store answered in an unexpected shape');
      }
      return count;
    },
  };
}

/** Uses `primary`, and `fallback` whenever it throws. A broken store must not open the gate. */
export function withFallback(
  primary: CounterStore,
  fallback: CounterStore,
  onError: (error: unknown) => void = () => {}
): CounterStore {
  return {
    async incr(key, ttlSeconds) {
      try {
        return await primary.incr(key, ttlSeconds);
      } catch (error) {
        onError(error);
        return fallback.incr(key, ttlSeconds);
      }
    },
  };
}

/** Picks the shared store when it is configured, the in-memory one otherwise. */
export function storeFromEnv(env: Record<string, string | undefined> = process.env): {
  store: CounterStore;
  kind: 'upstash' | 'memory';
} {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  const memory = memoryStore();

  if (url && token) {
    return {
      kind: 'upstash',
      store: withFallback(upstashStore({ url, token }), memory, (error) =>
        console.error(
          'Counter store failed, using in-memory counters:',
          error instanceof Error ? error.message : error
        )
      ),
    };
  }

  return { kind: 'memory', store: memory };
}

/**
 * The visitor's address as the platform reports it.
 *
 * On Vercel, `x-forwarded-for` and `x-real-ip` are set by the edge and overwrite
 * whatever the client sent, so they cannot be spoofed there. Behind anything else
 * these headers are only as trustworthy as the proxy in front.
 */
export function clientAddress(headers: Headers): string {
  const candidate =
    headers.get('x-vercel-forwarded-for')?.split(',')[0] ||
    headers.get('x-real-ip') ||
    headers.get('x-forwarded-for')?.split(',')[0] ||
    '';
  return candidate.trim() || 'unknown';
}

/**
 * The bucket an address is counted in. IPv6 addresses are counted per /64, because one
 * home connection is handed a whole /64 and can otherwise rotate through it for free.
 */
export function addressBucket(address: string): string {
  const value = address.trim().toLowerCase();
  if (!value.includes(':')) {
    return value;
  }

  const zoneless = value.split('%')[0];
  const [head, tail] = zoneless.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = zoneless.includes('::')
    ? Math.max(0, 8 - headGroups.length - tailGroups.length)
    : 0;
  const groups = [...headGroups, ...Array<string>(missing).fill('0'), ...tailGroups];

  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}

/** Addresses are hashed before they are used as keys, so the store never holds one. */
export function clientKey(headers: Headers): string {
  return createHash('sha256')
    .update(addressBucket(clientAddress(headers)))
    .digest('hex')
    .slice(0, 24);
}

export type RateRule = { name: string; limit: number; windowSeconds: number };

/** Deliberately tight: a person exploring the demo, not a client of an API. */
export const CHAT_RATE_RULES: RateRule[] = [
  { name: 'burst', limit: 6, windowSeconds: 60 },
  { name: 'day', limit: 40, windowSeconds: 24 * 60 * 60 },
];

export type RateDecision = { ok: true } | { ok: false; rule: string; retryAfterSeconds: number };

export async function checkRateLimit(
  store: CounterStore,
  key: string,
  rules: RateRule[] = CHAT_RATE_RULES,
  now: number = Date.now()
): Promise<RateDecision> {
  for (const rule of rules) {
    const windowMs = rule.windowSeconds * 1000;
    const window = Math.floor(now / windowMs);
    const count = await store.incr(`wl:rl:${rule.name}:${key}:${window}`, rule.windowSeconds);

    if (count > rule.limit) {
      return {
        ok: false,
        rule: rule.name,
        retryAfterSeconds: Math.max(1, Math.ceil(((window + 1) * windowMs - now) / 1000)),
      };
    }
  }

  return { ok: true };
}

export const DEFAULT_DAILY_BUDGET = 300;

/** Turns allowed per UTC day across all visitors. `0` turns the live model off. */
export function dailyBudgetFromEnv(env: Record<string, string | undefined> = process.env): number {
  const raw = env.CHAT_DAILY_BUDGET;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_DAILY_BUDGET;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : DEFAULT_DAILY_BUDGET;
}

/** Counts this turn against today's budget. Returns false once the budget is spent. */
export async function spendDailyBudget(
  store: CounterStore,
  limit: number,
  now: number = Date.now()
): Promise<boolean> {
  if (limit <= 0) {
    return false;
  }
  const day = new Date(now).toISOString().slice(0, 10);
  const count = await store.incr(`wl:budget:${day}`, 2 * 24 * 60 * 60);
  return count <= limit;
}

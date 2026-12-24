import OpenAI, { APIConnectionError, APIConnectionTimeoutError } from 'openai';
import { DEFAULT_MODEL } from './chat';
import {
  classifyFailure,
  createHealthMonitor,
  degraded,
  OK,
  type BackendHealth,
  type HealthMonitor,
  type HealthReason,
} from './health';
import { dailyBudgetFromEnv, storeFromEnv, type CounterStore } from './rate-limit';

/** Server-side state shared by /api/chat and /api/health. Never import from the browser. */

export const chatModel = () => process.env.OPENAI_MODEL || DEFAULT_MODEL;

/**
 * `classifyFailure` plus the SDK's connection errors. Those carry no HTTP status, and
 * their class names do not survive bundling, so they are recognised by class here.
 */
export function classifyOpenAIFailure(error: unknown): HealthReason | null {
  if (error instanceof APIConnectionTimeoutError) {
    return 'timeout';
  }
  if (error instanceof APIConnectionError) {
    return 'upstream_error';
  }
  return classifyFailure(error);
}

/**
 * The cheap upstream check: look the model up by id. It needs a valid credential and
 * access to the model, generates nothing, and so costs no tokens.
 */
async function probe(): Promise<BackendHealth> {
  if (!process.env.OPENAI_API_KEY) {
    return degraded('not_configured');
  }
  // CHAT_DAILY_BUDGET=0 is the off switch: recordings only, nothing is spent.
  if (dailyBudgetFromEnv() === 0) {
    return degraded('budget_exhausted');
  }

  try {
    await new OpenAI({ timeout: 5000, maxRetries: 0 }).models.retrieve(chatModel());
    return OK;
  } catch (error) {
    const status = (error as { status?: unknown })?.status;
    const reason: HealthReason =
      status === 404 ? 'model_unavailable' : (classifyOpenAIFailure(error) ?? 'upstream_error');
    // Status and category only. The upstream message can quote part of the key.
    console.error('Health probe failed:', { status, reason });
    return degraded(reason);
  }
}

type Backend = { health: HealthMonitor; counters: CounterStore; counterKind: 'upstash' | 'memory' };

function create(): Backend {
  const { store, kind } = storeFromEnv();
  return { health: createHealthMonitor({ probe }), counters: store, counterKind: kind };
}

let current: Backend | null = null;

export function backend(): Backend {
  current ??= create();
  return current;
}

/** Forgets cached health and counters. For tests. */
export function resetBackend() {
  current = null;
}

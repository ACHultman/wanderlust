import { z } from 'zod';
import { HEALTH_REASONS, type HealthReason } from './health';

/**
 * How the browser reads the non-streaming answers of /api/chat and /api/health.
 * Kept out of the hook so it can be tested without a DOM.
 */

/** Why the chat is playing recordings instead of asking the model. */
export type ReplayCause =
  | { kind: 'offline'; reason: HealthReason | 'unreachable' }
  /** This visitor hit the per-visitor limit. The backend itself is fine. */
  | { kind: 'rate_limited'; retryAfterSeconds: number };

export type ChatMode =
  { kind: 'checking' } | { kind: 'live' } | { kind: 'replay'; cause: ReplayCause };

const healthReportSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  chat: z.enum(['live', 'replay']),
  reason: z.enum(HEALTH_REASONS).optional(),
});

/** Anything that is not a clear "live" counts as offline: the safe default is recordings. */
export function modeFromHealth(status: number, body: unknown): ChatMode {
  const report = status === 200 ? healthReportSchema.safeParse(body) : null;
  if (report?.success && report.data.chat === 'live') {
    return { kind: 'live' };
  }
  return {
    kind: 'replay',
    cause: {
      kind: 'offline',
      reason: (report?.success && report.data.reason) || 'unreachable',
    },
  };
}

const rejectionSchema = z.object({
  code: z.enum(['unavailable', 'rate_limited', 'invalid']).optional(),
  reason: z.enum(HEALTH_REASONS).optional(),
  retryAfterSeconds: z.number().positive().optional(),
});

export type Rejection =
  /** Switch to recordings. */
  | { kind: 'replay'; cause: ReplayCause }
  /** This request was at fault; the backend may be fine. */
  | { kind: 'error' };

/** Reads a non-2xx answer from /api/chat. */
export function readRejection(status: number, body: unknown): Rejection {
  const parsed = rejectionSchema.safeParse(body);
  const data = parsed.success ? parsed.data : {};

  if (status === 429 || data.code === 'rate_limited') {
    return {
      kind: 'replay',
      cause: { kind: 'rate_limited', retryAfterSeconds: data.retryAfterSeconds ?? 60 },
    };
  }
  if (status === 400 || status === 413) {
    return { kind: 'error' };
  }
  // 503 from the route, or anything else going wrong on the way to it (5xx, 404
  // from a misrouted deploy): the live model is not reachable from here.
  return { kind: 'replay', cause: { kind: 'offline', reason: data.reason ?? 'unreachable' } };
}

export function describeCause(cause: ReplayCause): { title: string; detail: string } {
  if (cause.kind === 'rate_limited') {
    const minutes = Math.max(1, Math.ceil(cause.retryAfterSeconds / 60));
    return {
      title: 'You have reached the live demo limit',
      detail: `Live replies cost me money, so each visitor gets a limited number. You can try again in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}. Until then the prompts below play recordings: conversations I wrote by hand, run through the same map tools the model uses. Nothing in a recording is generated live.`,
    };
  }
  if (cause.reason === 'budget_exhausted') {
    return {
      title: 'Live replies are used up for today',
      detail:
        'This demo has a daily budget for model calls and it has been spent. Until it resets (midnight UTC) the prompts below play recordings: conversations I wrote by hand, run through the same map tools the model uses. Nothing in a recording is generated live.',
    };
  }
  return {
    title: 'The live model is offline',
    detail:
      'Normally your message goes to an OpenAI model that moves the map by calling tools. That backend is not answering right now, so the prompts below play recordings instead: conversations I wrote by hand, run through the same map tools the model uses. Nothing in a recording is generated live.',
  };
}

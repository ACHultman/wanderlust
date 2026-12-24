import OpenAI from 'openai';
import { z } from 'zod';
import { backend, chatModel, classifyOpenAIFailure } from '@/lib/backend';
import { runChatTurn } from '@/lib/chat';
import { encodeChatEvent, type ChatEvent } from '@/lib/chat-events';
import type { HealthReason } from '@/lib/health';
import { MAX_BODY_BYTES, MAX_MESSAGE_CHARS } from '@/lib/limits';
import { checkRateLimit, clientKey, dailyBudgetFromEnv, spendDailyBudget } from '@/lib/rate-limit';

export const maxDuration = 60;

const requestSchema = z.object({
  message: z.string().trim().min(1).max(MAX_MESSAGE_CHARS),
  previousResponseId: z.string().min(1).max(200).nullish(),
});

const noStore = { 'Cache-Control': 'no-store' };

/** The live model cannot be used; the browser switches to recordings. */
function unavailable(reason: HealthReason) {
  return Response.json(
    { error: 'The live model is unavailable.', code: 'unavailable', reason },
    { status: 503, headers: noStore }
  );
}

async function readBody(request: Request): Promise<unknown | 'too_large'> {
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    return 'too_large';
  }
  const text = await request.text().catch(() => '');
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return 'too_large';
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const raw = await readBody(request);

  if (raw === 'too_large') {
    return Response.json(
      { error: 'Request body too large', code: 'invalid' },
      { status: 413, headers: noStore }
    );
  }

  const body = requestSchema.safeParse(raw);

  if (!body.success) {
    return Response.json(
      {
        error: `Expected { message: string (1-${MAX_MESSAGE_CHARS} chars), previousResponseId?: string }`,
        code: 'invalid',
      },
      { status: 400, headers: noStore }
    );
  }

  const { health, counters } = backend();

  // Known-bad backend: answer straight away instead of spending a request on it.
  const { health: state } = await health.check();
  if (state.status === 'degraded') {
    return unavailable(state.reason);
  }

  const limit = await checkRateLimit(counters, clientKey(request.headers));
  if (!limit.ok) {
    return Response.json(
      {
        error: 'Too many messages. This demo is rate limited per visitor.',
        code: 'rate_limited',
        retryAfterSeconds: limit.retryAfterSeconds,
      },
      { status: 429, headers: { ...noStore, 'Retry-After': String(limit.retryAfterSeconds) } }
    );
  }

  if (!(await spendDailyBudget(counters, dailyBudgetFromEnv()))) {
    health.reportFailure('budget_exhausted');
    return unavailable('budget_exhausted');
  }

  const client = new OpenAI({ timeout: 45_000, maxRetries: 1 });
  const { message, previousResponseId } = body.data;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: ChatEvent) => controller.enqueue(encoder.encode(encodeChatEvent(event)));

      try {
        const responseId = await runChatTurn({
          createStream: (params, options) => client.responses.create(params, options),
          message,
          previousResponseId,
          model: chatModel(),
          signal: request.signal,
          emit,
        });
        health.reportSuccess();
        emit({ type: 'done', responseId });
      } catch (error) {
        if (!request.signal.aborted) {
          console.error('Chat turn failed:', error);
          const reason = classifyOpenAIFailure(error);
          if (reason) {
            health.reportFailure(reason);
          }
          emit({
            type: 'error',
            message: 'Something went wrong talking to the model.',
            ...(reason ? { code: 'unavailable' as const } : {}),
          });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // The client went away and the stream is already closed.
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}

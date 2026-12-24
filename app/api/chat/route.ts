import OpenAI from 'openai';
import { z } from 'zod';
import { DEFAULT_MODEL, runChatTurn } from '@/lib/chat';
import { encodeChatEvent, type ChatEvent } from '@/lib/chat-events';

export const maxDuration = 60;

const requestSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  previousResponseId: z.string().min(1).max(200).nullish(),
});

export async function POST(request: Request) {
  const body = requestSchema.safeParse(await request.json().catch(() => null));

  if (!body.success) {
    return Response.json(
      { error: 'Expected { message: string (1-2000 chars), previousResponseId?: string }' },
      { status: 400 }
    );
  }

  if (!process.env.OPENAI_API_KEY) {
    return Response.json({ error: 'OPENAI_API_KEY is not set on the server' }, { status: 500 });
  }

  const client = new OpenAI();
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
          model: process.env.OPENAI_MODEL || DEFAULT_MODEL,
          signal: request.signal,
          emit,
        });
        emit({ type: 'done', responseId });
      } catch (error) {
        if (!request.signal.aborted) {
          console.error('Chat turn failed:', error);
          emit({ type: 'error', message: 'Something went wrong talking to the model.' });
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

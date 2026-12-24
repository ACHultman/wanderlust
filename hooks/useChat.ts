import { useCallback, useEffect, useRef, useState } from 'react';
import { readChatEvents, type ChatEvent } from '@/lib/chat-events';
import { modeFromHealth, readRejection, type ChatMode, type ReplayCause } from '@/lib/chat-client';
import { matchRecording } from '@/lib/recordings';
import { replayEvents, textEvents } from '@/lib/replay';
import { useMap } from '@/context/Map';

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /**
   * Where an assistant message came from. `recording` is a hand-written replay and
   * `app` is the app speaking for itself; only `live` is model output.
   */
  source?: 'live' | 'recording' | 'app';
};

const ERROR_TEXT = 'Sorry, something went wrong. Please try again.';

export const NO_RECORDING_TEXT =
  'I can only answer that with the live model, and it is not available right now. I do have a few recorded conversations that show how this works. Pick one below.';

let nextId = 0;
const newId = () => {
  nextId += 1;
  return `m${nextId}`;
};

async function fetchMode(signal?: AbortSignal): Promise<ChatMode> {
  try {
    const response = await fetch('/api/health', { cache: 'no-store', signal });
    return modeFromHealth(response.status, await response.json().catch(() => null));
  } catch {
    return modeFromHealth(0, null);
  }
}

/**
 * Chat state for the page.
 *
 * A reply is a stream of chat events, and `consume` is the only thing that reads one:
 * it appends text to the reply and applies map actions. Live, the events come from
 * /api/chat. When the model backend is unavailable they come from a recording
 * (lib/replay.ts) instead, through the same `consume`.
 */
export default function useChat() {
  const { applyAction, clearMarkers } = useMap();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [mode, setModeState] = useState<ChatMode>({ kind: 'checking' });
  const modeRef = useRef<ChatMode>(mode);
  const responseId = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const setMode = useCallback((next: ChatMode) => {
    modeRef.current = next;
    setModeState(next);
  }, []);

  const checkBackend = useCallback(
    async (signal?: AbortSignal) => {
      const next = await fetchMode(signal);
      if (!signal?.aborted) {
        setMode(next);
      }
      return next;
    },
    [setMode]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchMode(controller.signal).then((next) => {
      if (!controller.signal.aborted) {
        setMode(next);
      }
    });
    return () => controller.abort();
  }, [setMode]);

  const send = useCallback(
    async (text: string) => {
      const controller = new AbortController();
      const { signal } = controller;
      abort.current?.abort();
      abort.current = controller;

      const replyId = newId();
      const updateReply = (change: (reply: ChatMessage) => ChatMessage) =>
        setMessages((current) => current.map((m) => (m.id === replyId ? change(m) : m)));
      const appendToReply = (delta: string) =>
        updateReply((reply) => ({ ...reply, content: reply.content + delta }));

      setMessages((current) => [
        ...current,
        { id: newId(), role: 'user', content: text },
        { id: replyId, role: 'assistant', content: '' },
      ]);
      setIsRunning(true);

      /** Reads one reply. Returns what the stream said about how it ended. */
      const consume = async (events: AsyncIterable<ChatEvent>) => {
        const outcome = { wroteText: false, failed: false, unavailable: false };
        let lastResponseId: string | null | undefined;

        for await (const event of events) {
          switch (event.type) {
            case 'text':
              appendToReply(event.delta);
              outcome.wroteText = true;
              break;
            case 'map':
              applyAction(event.action);
              break;
            case 'done':
              lastResponseId = event.responseId;
              break;
            case 'error':
              outcome.failed = true;
              outcome.unavailable = event.code === 'unavailable';
              break;
            default:
              break;
          }
        }
        return { ...outcome, responseId: lastResponseId };
      };

      const replay = async (cause?: ReplayCause) => {
        if (cause) {
          setMode({ kind: 'replay', cause });
        }
        const recording = matchRecording(text);
        updateReply((reply) => ({ ...reply, source: recording ? 'recording' : 'app' }));
        await consume(
          recording
            ? replayEvents(recording, { signal })
            : textEvents(NO_RECORDING_TEXT, { signal })
        );
      };

      const live = async () => {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, previousResponseId: responseId.current }),
          signal,
        });

        if (!response.ok || !response.body) {
          const rejection = readRejection(response.status, await response.json().catch(() => null));
          if (rejection.kind === 'replay') {
            await replay(rejection.cause);
          } else {
            updateReply((reply) => ({ ...reply, source: 'app', content: ERROR_TEXT }));
          }
          return;
        }

        updateReply((reply) => ({ ...reply, source: 'live' }));
        const result = await consume(readChatEvents(response.body));

        if (!result.failed) {
          if (result.responseId !== undefined) {
            responseId.current = result.responseId;
          }
          return;
        }

        // Do not chain the next message onto a turn that broke.
        responseId.current = null;

        if (result.unavailable && !result.wroteText) {
          // The backend went down under us and nothing was shown yet: play a recording.
          await replay({ kind: 'offline', reason: 'unreachable' });
          checkBackend(signal);
          return;
        }

        appendToReply(`\n\n${ERROR_TEXT}`.trimStart());
        if (result.unavailable) {
          checkBackend(signal);
        }
      };

      try {
        if (modeRef.current.kind === 'replay') {
          await replay();
        } else {
          await live();
        }
      } catch (error) {
        if (!signal.aborted) {
          console.error(error);
          appendToReply(`\n\n${ERROR_TEXT}`.trimStart());
          // A network failure looks the same as a dead backend from here. Ask.
          checkBackend();
        }
      } finally {
        if (abort.current === controller) {
          abort.current = null;
          setIsRunning(false);
        }
      }
    },
    [applyAction, checkBackend, setMode]
  );

  const reset = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    responseId.current = null;
    setMessages([]);
    setIsRunning(false);
    clearMarkers();
  }, [clearMarkers]);

  return { messages, isRunning, mode, send, reset, checkBackend };
}

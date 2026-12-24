import { useCallback, useRef, useState } from 'react';
import { readChatEvents } from '@/lib/chat-events';
import { useMap } from '@/context/Map';

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
};

const ERROR_TEXT = 'Sorry, something went wrong. Please try again.';

let nextId = 0;
const newId = () => {
  nextId += 1;
  return `m${nextId}`;
};

/**
 * Chat state for the page. Posts each message to /api/chat, appends the streamed
 * reply to the last assistant message, and applies map actions as they arrive.
 */
export default function useChat() {
  const { applyAction } = useMap();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const responseId = useRef<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  const send = useCallback(
    async (text: string) => {
      const controller = new AbortController();
      abort.current?.abort();
      abort.current = controller;

      const replyId = newId();
      const appendToReply = (delta: string) =>
        setMessages((current) =>
          current.map((m) => (m.id === replyId ? { ...m, content: m.content + delta } : m))
        );

      setMessages((current) => [
        ...current,
        { id: newId(), role: 'user', content: text },
        { id: replyId, role: 'assistant', content: '' },
      ]);
      setIsRunning(true);

      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, previousResponseId: responseId.current }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          throw new Error(`Chat request failed with status ${response.status}`);
        }

        for await (const event of readChatEvents(response.body)) {
          switch (event.type) {
            case 'text':
              appendToReply(event.delta);
              break;
            case 'map':
              applyAction(event.action);
              break;
            case 'done':
              responseId.current = event.responseId;
              break;
            case 'error':
              appendToReply(`\n\n${ERROR_TEXT}`.trimStart());
              break;
            default:
              break;
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error(error);
          appendToReply(ERROR_TEXT);
        }
      } finally {
        if (abort.current === controller) {
          abort.current = null;
          setIsRunning(false);
        }
      }
    },
    [applyAction]
  );

  const reset = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    responseId.current = null;
    setMessages([]);
    setIsRunning(false);
  }, []);

  return { messages, isRunning, send, reset };
}

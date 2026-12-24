import { useEffect, useRef } from 'react';
import Message from './Message';
import SuggestedPrompts from '../SuggestedPrompts';
import type { ChatMessage } from '@/hooks/useChat';
import classes from '../Chat.module.css';

type Props = {
  messages: ChatMessage[];
  isRunning: boolean;
  replaying: boolean;
  onPickPrompt: (prompt: string) => void;
};

const WELCOME: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Hi there! Where would you like to go? Ask about a place and I will take the map there and mark what is worth seeing.',
};

export default function MessageList({ messages, isRunning, replaying, onPickPrompt }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const last = messages.at(-1);

  // Keep the newest text in view while it streams.
  useEffect(() => {
    const element = scroller.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, isRunning]);

  return (
    <div
      ref={scroller}
      className={classes.messages}
      // A log is announced politely as it grows. `aria-busy` holds the announcement
      // until the reply has finished, instead of reading it out word by word.
      role="log"
      aria-label="Conversation"
      aria-busy={isRunning}
      tabIndex={0}
    >
      <Message message={WELCOME} />
      {messages.map((message) => (
        <Message
          key={message.id}
          message={message}
          pending={isRunning && message === last && message.content === ''}
        />
      ))}
      {messages.length === 0 && (
        <SuggestedPrompts replaying={replaying} disabled={isRunning} onPick={onPickPrompt} />
      )}
    </div>
  );
}

import { Stack } from '@mantine/core';
import classes from './MessageList.module.css';
import Message from './Message';
import type { ChatMessage } from '@/hooks/useChat';

type Props = {
  messages: ChatMessage[];
};

const WELCOME: ChatMessage = {
  id: 'welcome',
  role: 'assistant',
  content: 'Hi there! Where would you like to go?',
};

export default function MessageList({ messages }: Props) {
  return (
    <Stack className={classes.scrollable} h="100%" gap="64px" style={{ overflow: 'auto' }}>
      {[WELCOME, ...messages].map((message) => (
        <Message key={message.id} message={message} />
      ))}
    </Stack>
  );
}

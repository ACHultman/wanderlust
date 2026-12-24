import useChat from '@/hooks/useChat';
import BackendNotice from './BackendNotice';
import MessageInput from './MessageInput';
import MessageList from './MessageList';
import SuggestedPrompts from './SuggestedPrompts';
import classes from './Chat.module.css';

const Chat = () => {
  const { messages, isRunning, mode, send, reset, checkBackend } = useChat();
  const replaying = mode.kind === 'replay';

  return (
    <section className={classes.chat} aria-label="Chat" data-chat-mode={mode.kind}>
      {mode.kind === 'replay' && (
        <BackendNotice cause={mode.cause} onRetry={() => checkBackend()} />
      )}
      <MessageList
        messages={messages}
        isRunning={isRunning}
        replaying={replaying}
        onPickPrompt={send}
      />
      {/* While only recordings can answer, keep them one tap away below the conversation. */}
      {replaying && messages.length > 0 && (
        <SuggestedPrompts compact replaying disabled={isRunning} onPick={send} />
      )}
      <MessageInput
        submitMessage={send}
        isRunning={isRunning}
        replaying={replaying}
        hasConversation={messages.length > 0}
        resetThread={reset}
      />
    </section>
  );
};

export default Chat;

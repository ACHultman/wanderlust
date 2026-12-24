import { memo } from 'react';
import { Loader, VisuallyHidden } from '@mantine/core';
import { IconCompass, IconPlayerPlay } from '@tabler/icons-react';
import type { ChatMessage } from '@/hooks/useChat';
import classes from '../Chat.module.css';

type Props = {
  message: ChatMessage;
  /** The reply is on its way and nothing has arrived yet. */
  pending?: boolean;
};

const Message = memo(({ message, pending = false }: Props) => {
  if (message.role === 'user') {
    return (
      <div className={`${classes.message} ${classes.user}`} data-role="user">
        <p className={classes.text}>
          <VisuallyHidden>You said: </VisuallyHidden>
          {message.content}
        </p>
      </div>
    );
  }

  return (
    <div className={classes.message} data-role="assistant" data-source={message.source}>
      <IconCompass size={28} className={classes.avatar} aria-hidden />
      <div className={classes.body}>
        {message.source === 'recording' && (
          <span className={classes.source}>
            <IconPlayerPlay size={11} aria-hidden />
            Recording, not live AI
          </span>
        )}
        {pending ? (
          <span className={classes.typing}>
            <Loader type="dots" size="sm" color="gray" aria-hidden />
            <VisuallyHidden>Wanderlust is replying</VisuallyHidden>
          </span>
        ) : (
          <p className={classes.text}>
            <VisuallyHidden>Wanderlust said: </VisuallyHidden>
            {message.content}
          </p>
        )}
      </div>
    </div>
  );
});

Message.displayName = 'Message';

export default Message;

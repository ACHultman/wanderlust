import { useId, useState } from 'react';
import { UnstyledButton } from '@mantine/core';
import { IconPlayerPlay } from '@tabler/icons-react';
import { describeCause, type ReplayCause } from '@/lib/chat-client';
import classes from './Chat.module.css';

type Props = {
  cause: ReplayCause;
  /** Asks the server again whether the live model is back. */
  onRetry: () => Promise<unknown>;
};

/**
 * Says, plainly and for as long as it is true, that replies are recordings. Stays on
 * screen above the conversation; the explanation is one click away so it does not
 * eat the chat on a phone.
 */
export default function BackendNotice({ cause, onRetry }: Props) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const detailId = useId();
  const { title, detail } = describeCause(cause);

  async function retry() {
    setChecking(true);
    try {
      await onRetry();
    } finally {
      setChecking(false);
    }
  }

  return (
    <aside className={classes.notice} role="status" data-testid="backend-notice">
      <div className={classes.noticeRow}>
        <p className={classes.noticeTitle}>
          <IconPlayerPlay size={16} aria-hidden />
          <span>{title}. Replies are recordings.</span>
        </p>
        <UnstyledButton
          className={classes.linkButton}
          aria-expanded={open}
          aria-controls={detailId}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Hide details' : 'Details'}
        </UnstyledButton>
      </div>
      {open && (
        <div id={detailId}>
          <p className={classes.noticeDetail}>{detail}</p>
          <UnstyledButton className={classes.linkButton} onClick={retry} disabled={checking}>
            {checking ? 'Checking...' : 'Check for the live model again'}
          </UnstyledButton>
        </div>
      )}
    </aside>
  );
}

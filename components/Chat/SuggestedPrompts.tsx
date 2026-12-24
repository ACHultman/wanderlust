import { UnstyledButton } from '@mantine/core';
import { IconPlayerPlay, IconSparkles } from '@tabler/icons-react';
import { SUGGESTED_PROMPTS } from '@/lib/recordings';
import classes from './Chat.module.css';

type Props = {
  /** True while replies are recordings: the buttons then say so. */
  replaying: boolean;
  disabled: boolean;
  /** One scrolling row instead of a grid, for when a conversation is already on screen. */
  compact?: boolean;
  onPick: (prompt: string) => void;
};

/**
 * The same four prompts either way. Live, a button sends its prompt to the model.
 * Replaying, it plays the recording written for that prompt.
 */
export default function SuggestedPrompts({ replaying, disabled, compact = false, onPick }: Props) {
  const Icon = replaying ? IconPlayerPlay : IconSparkles;

  return (
    <div className={compact ? classes.promptsCompact : classes.prompts}>
      <p className={classes.promptsLabel} id="suggested-prompts-label">
        {replaying ? 'Play a recorded conversation:' : 'Try one of these, or type your own:'}
      </p>
      <ul
        className={compact ? classes.promptRow : classes.promptGrid}
        aria-labelledby="suggested-prompts-label"
      >
        {SUGGESTED_PROMPTS.map(({ id, label, prompt }) => (
          <li key={id}>
            <UnstyledButton
              className={classes.prompt}
              disabled={disabled}
              onClick={() => onPick(prompt)}
              aria-label={replaying ? `Play recording: ${label}` : `Ask: ${prompt}`}
              data-prompt-id={id}
            >
              <Icon size={16} className={classes.promptIcon} aria-hidden />
              <span>{label}</span>
            </UnstyledButton>
          </li>
        ))}
      </ul>
    </div>
  );
}

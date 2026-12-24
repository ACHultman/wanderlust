import { useState } from 'react';
import { IconArrowUp, IconTrash } from '@tabler/icons-react';
import { TextInput, Button, Stack, Text, Group, ActionIcon, Popover } from '@mantine/core';
import { useForm } from '@mantine/form';
import { MAX_MESSAGE_CHARS } from '@/lib/limits';
import classes from './MessageInput.module.css';

type FormValues = {
  message: string;
};

type Props = {
  submitMessage: (text: string) => Promise<void>;
  isRunning: boolean;
  replaying: boolean;
  hasConversation: boolean;
  resetThread: () => void;
};

export default function MessageInput({
  isRunning,
  replaying,
  hasConversation,
  submitMessage,
  resetThread,
}: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const form = useForm<FormValues>({
    initialValues: {
      message: '',
    },
  });

  function handleSubmit(values: FormValues) {
    const text = values.message.trim();
    if (!text || isRunning) {
      return;
    }

    form.reset();
    submitMessage(text);
  }

  function handleConfirmReset() {
    resetThread();
    setConfirmOpen(false);
  }

  return (
    <form onSubmit={form.onSubmit(handleSubmit)} className={classes.form}>
      <Group
        gap="xs"
        justify="space-between"
        wrap="nowrap"
        className={isRunning ? classes.gradient : ''}
      >
        <TextInput
          style={{ flexGrow: 1 }}
          size="lg"
          radius="xl"
          aria-label="Message"
          placeholder={replaying ? 'Try "Lisbon" or "Tokyo food"' : 'Where to?'}
          maxLength={MAX_MESSAGE_CHARS}
          autoComplete="off"
          enterKeyHint="send"
          {...form.getInputProps('message')}
          // Read-only, not disabled, while a reply streams: the field keeps focus, so
          // a keyboard user can type the next message as soon as it ends.
          readOnly={isRunning}
        />

        <ActionIcon
          type="submit"
          disabled={isRunning}
          size={48}
          aria-label="Send message"
          variant="gradient"
          gradient={{ from: 'indigo', to: 'cyan', deg: 200 }}
          radius="xl"
          style={{ flex: 'none' }}
        >
          <IconArrowUp aria-hidden />
        </ActionIcon>

        <Popover
          width={248}
          position="top-end"
          withArrow
          trapFocus
          returnFocus
          opened={confirmOpen}
          onChange={setConfirmOpen}
        >
          <Popover.Target>
            <ActionIcon
              variant="default"
              size={48}
              radius="xl"
              aria-label="Clear conversation and markers"
              disabled={!hasConversation && !confirmOpen}
              style={{ flex: 'none' }}
              onClick={() => setConfirmOpen((o) => !o)}
            >
              <IconTrash aria-hidden />
            </ActionIcon>
          </Popover.Target>
          <Popover.Dropdown>
            <Stack align="center" gap="sm">
              <Text size="sm">Clear the conversation and the markers?</Text>
              <Group justify="space-between" w="100%">
                <Button variant="default" onClick={() => setConfirmOpen(false)}>
                  Cancel
                </Button>
                <Button color="red" onClick={() => handleConfirmReset()}>
                  Clear
                </Button>
              </Group>
            </Stack>
          </Popover.Dropdown>
        </Popover>
      </Group>
    </form>
  );
}

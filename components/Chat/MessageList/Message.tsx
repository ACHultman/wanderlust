import { memo } from 'react';
import { Text, Group, Box } from '@mantine/core';
import { IconCompass } from '@tabler/icons-react';
import type { ChatMessage } from '@/hooks/useChat';

type Props = {
  message: ChatMessage;
};

const Message = memo(({ message }: Props) => (
  <Group wrap="nowrap" align="flex-start">
    <Box>
      <IconCompass
        size={32}
        style={{ maxWidth: '32px' }}
        visibility={message.role === 'assistant' ? 'visible' : 'hidden'}
      />
    </Box>
    <Text size="xl" style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap' }}>
      {message.content}
    </Text>
  </Group>
));

Message.displayName = 'Message';

export default Message;

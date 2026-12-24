import { ActionIcon, AppShell, Group, Title } from '@mantine/core';
import { IconBrandGithub, IconCompass } from '@tabler/icons-react';
import ColorSchemeToggle from '../ColorSchemeToggle/ColorSchemeToggle';

export default function Shell({ children }: { children: React.ReactNode }) {
  return (
    <AppShell header={{ height: 56 }} padding="0">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group wrap="nowrap" gap="xs">
            <IconCompass size={30} aria-hidden />
            <Title order={1} size="h3">
              Wanderlust
            </Title>
          </Group>
          <Group gap="xs" wrap="nowrap">
            <ActionIcon
              component="a"
              href="https://github.com/ACHultman/wanderlust"
              rel="noreferrer noopener"
              target="_blank"
              aria-label="Source code on GitHub (opens in a new tab)"
              variant="default"
              size="lg"
              radius="md"
            >
              <IconBrandGithub aria-hidden />
            </ActionIcon>
            <ColorSchemeToggle />
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Main>{children}</AppShell.Main>
    </AppShell>
  );
}

import '@mantine/core/styles.css';
import type { AppProps } from 'next/app';
import Head from 'next/head';
import { MantineProvider } from '@mantine/core';
import { Analytics } from '@vercel/analytics/react';
import { theme } from '../theme';
import { MapProvider } from '@/context/Map';
import Shell from '@/components/AppShell';

export default function App({ Component, pageProps }: AppProps) {
  return (
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <Head>
        <title>Wanderlust: a chat that drives a map</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
      </Head>
      <MapProvider>
        <Shell>
          <Component {...pageProps} />
        </Shell>
      </MapProvider>
      <Analytics />
    </MantineProvider>
  );
}

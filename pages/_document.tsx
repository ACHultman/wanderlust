import { Html, Head, Main, NextScript } from 'next/document';
import { ColorSchemeScript } from '@mantine/core';

const SITE = 'https://wanderlust.hultman.dev';
const TITLE = 'Wanderlust: a chat that drives a map';
const DESCRIPTION =
  'Ask about a place and the assistant moves the map there and marks what it mentions. A recreation of the travel demo from OpenAI DevDay 2023.';
const IMAGE = `${SITE}/og-image.png`;

export default function Document() {
  return (
    <Html lang="en">
      <Head>
        <ColorSchemeScript defaultColorScheme="auto" />
        <meta name="description" content={DESCRIPTION} />

        {/* Open Graph wants `property`, and crawlers want absolute URLs. */}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Wanderlust" />
        <meta property="og:locale" content="en_US" />
        <meta property="og:url" content={SITE} />
        <meta property="og:title" content={TITLE} />
        <meta property="og:description" content={DESCRIPTION} />
        <meta property="og:image" content={IMAGE} />
        <meta property="og:image:width" content="1024" />
        <meta property="og:image:height" content="1024" />
        <meta
          property="og:image:alt"
          content="Illustration of a robot placing a pin on a map, surrounded by landmarks"
        />

        {/* The image is square, so the small card; the large one would crop it. */}
        <meta name="twitter:card" content="summary" />
        <meta name="twitter:title" content={TITLE} />
        <meta name="twitter:description" content={DESCRIPTION} />
        <meta name="twitter:image" content={IMAGE} />
        <meta name="twitter:creator" content="@ACHultman" />

        <link rel="canonical" href={SITE} />

        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
        <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
        <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png" />
        <link rel="manifest" href="/site.webmanifest" />
        <meta name="msapplication-TileColor" content="#2b5797" />
        <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content="#242424" media="(prefers-color-scheme: dark)" />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}

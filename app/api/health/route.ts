import { backend } from '@/lib/backend';
import { toHealthReport } from '@/lib/health';

export const dynamic = 'force-dynamic';

/**
 * Reports whether the chat can reach its model. Spends no tokens: the check behind it
 * is a cached model lookup. The answer is a status and a coarse reason, nothing from
 * the upstream error and nothing about the credential.
 *
 * Always 200 when this app itself is up. A degraded backend is a normal state the page
 * handles (it plays recordings), so it is reported in the body, not as an HTTP error.
 */
export async function GET() {
  const { health, checkedAt } = await backend().health.check();

  return Response.json(toHealthReport(health, checkedAt), {
    headers: {
      // Let the CDN absorb bursts. Short enough that a fixed backend shows up quickly.
      'Cache-Control': 'public, max-age=0, s-maxage=30, stale-while-revalidate=30',
    },
  });
}

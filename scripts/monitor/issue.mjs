// Keeps exactly one GitHub issue in step with the production check: opened on the
// first failure, edited (not duplicated) while it keeps failing, closed on recovery.
// Uses the REST API with the workflow's own token; no other secret is involved.

export const LABEL = 'production-monitor';
const MARKER = /<!-- monitor: (\{.*?\}) -->/;

const HINTS = {
  page: 'The site itself is not serving the app. Check the latest deployment in Vercel and the domain.',
  'health endpoint':
    '`/api/health` is missing or broken. Check that the latest deployment includes it and that the function is not crashing (Vercel function logs).',
  'chat turn':
    'The backend says it is healthy but a real message failed. Look at the Vercel function log for `/api/chat` (`Chat turn failed: ...`). Likely causes: the OpenAI account is out of quota, the model rejected the request, or the model stopped calling tools.',
};

const BACKEND_HINTS = {
  not_configured:
    '`OPENAI_API_KEY` is not set for Production in the Vercel project. Add it and redeploy.',
  credential_rejected:
    'OpenAI rejected the API key. Create a new key, replace `OPENAI_API_KEY` in the Vercel project settings (Production), and redeploy.',
  model_unavailable:
    'The key works but the model does not exist for it. Check `OPENAI_MODEL` (or the default in `lib/chat.ts`) against the models the project can use.',
  rate_limited:
    'OpenAI is answering 429. Usually the account is out of credit or over its rate limit. Check billing and limits in the OpenAI dashboard.',
  upstream_error:
    'OpenAI is answering with server errors. Check status.openai.com; this may pass on its own.',
  timeout: 'OpenAI is not answering in time. Check status.openai.com; this may pass on its own.',
  budget_exhausted:
    'The demo spent its daily budget of live turns (`CHAT_DAILY_BUDGET`). It resets at midnight UTC. If this keeps happening, someone is using it a lot: look at the traffic before raising the number.',
};

export function hintFor(result) {
  const failed = result.steps.find((step) => !step.ok);
  if (!failed) {
    return '';
  }
  if (failed.name === 'model backend') {
    const reason = failed.detail.split(': ')[1];
    return BACKEND_HINTS[reason] ?? 'The backend reported a problem this script has no advice for.';
  }
  return HINTS[failed.name] ?? '';
}

/** The failing step with its reason, e.g. "model backend (credential_rejected)". */
export function failureName(result) {
  const failed = result.steps.find((step) => !step.ok);
  if (!failed) {
    return null;
  }
  const reason = failed.name === 'model backend' ? failed.detail.split(': ')[1] : null;
  return reason ? `${failed.name} (${reason})` : failed.name;
}

export const issueTitle = (result) => `Production check failing: ${failureName(result)}`;

const icon = (step) => (step.skipped ? 'skipped' : step.ok ? 'pass' : '**FAIL**');

export function stepsTable(result) {
  return [
    '| Step | Result | Detail |',
    '| --- | --- | --- |',
    ...result.steps.map((step) => `| ${step.name} | ${icon(step)} | ${step.detail} |`),
  ].join('\n');
}

export function issueBody(result, { since, runs, runUrl }) {
  const state = { step: failureName(result), since, runs };
  return [
    `The scheduled check of ${result.baseUrl} is failing at **${failureName(result)}**.`,
    '',
    'While this is open, visitors are not stuck: the site detects the same condition and plays labelled recordings instead of live replies.',
    '',
    stepsTable(result),
    '',
    `**What to do:** ${hintFor(result)}`,
    '',
    `- Failing since: ${since}`,
    `- Last checked: ${result.checkedAt} (${runs} failed ${runs === 1 ? 'run' : 'runs'} in a row)`,
    runUrl ? `- Last run: ${runUrl}` : null,
    '',
    'This issue is maintained by `.github/workflows/monitor.yml`. It is updated in place while the check fails and closed automatically when it passes. To recheck now, run the workflow by hand from the Actions tab.',
    '',
    `<!-- monitor: ${JSON.stringify(state)} -->`,
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function readState(body) {
  try {
    return JSON.parse(MARKER.exec(body ?? '')?.[1] ?? 'null');
  } catch {
    return null;
  }
}

/**
 * Decides what to do with the issue. Pure, so it can be tested without GitHub.
 *
 * @returns {{ action: 'none' } | { action: 'open', title: string, body: string }
 *   | { action: 'update', number: number, title: string, body: string, comment: string | null }
 *   | { action: 'close', number: number, comment: string }}
 */
export function planIssue(result, openIssue, { runUrl } = {}) {
  if (result.ok) {
    if (!openIssue) {
      return { action: 'none' };
    }
    const since = readState(openIssue.body)?.since;
    return {
      action: 'close',
      number: openIssue.number,
      comment: [
        `Recovered. Every step passed at ${result.checkedAt}${since ? ` (it had been failing since ${since})` : ''}.`,
        '',
        stepsTable(result),
        runUrl ? `\nRun: ${runUrl}` : '',
      ].join('\n'),
    };
  }

  const title = issueTitle(result);

  if (!openIssue) {
    return {
      action: 'open',
      title,
      body: issueBody(result, { since: result.checkedAt, runs: 1, runUrl }),
    };
  }

  const previous = readState(openIssue.body);
  const step = failureName(result);
  const changed = previous?.step && previous.step !== step;

  return {
    action: 'update',
    number: openIssue.number,
    title,
    body: issueBody(result, {
      since: previous?.since ?? result.checkedAt,
      runs: (previous?.runs ?? 0) + 1,
      runUrl,
    }),
    // One comment when the failure moves, none for "still broken": the issue is the
    // record, and GitHub already mails about each failed run.
    comment: changed ? `Still failing, but now at **${step}** (was ${previous.step}).` : null,
  };
}

/**
 * Carries the plan out against the GitHub REST API.
 *
 * @param {import('./checks.mjs').CheckResult} result
 * @param {{ repo: string, token: string, runUrl?: string, fetch?: typeof fetch }} options
 */
export async function syncIssue(result, { repo, token, runUrl, fetch: fetchImpl = fetch }) {
  const api = async (method, path, body) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'wanderlust-production-monitor',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const must = async (method, path, body) => {
    const answer = await api(method, path, body);
    if (answer.status >= 300) {
      throw new Error(`GitHub ${method} ${path} answered ${answer.status}`);
    }
    return answer.data;
  };

  const open = await must(
    'GET',
    `/issues?state=open&labels=${LABEL}&per_page=10&sort=created&direction=asc`
  );
  // The issues endpoint also lists pull requests.
  const openIssue = (open ?? []).find((issue) => !issue.pull_request) ?? null;
  const plan = planIssue(result, openIssue, { runUrl });

  switch (plan.action) {
    case 'open': {
      // 422 means the label is already there.
      const label = await api('POST', '/labels', {
        name: LABEL,
        color: 'b60205',
        description: 'Opened and closed by the production check workflow',
      });
      if (label.status >= 300 && label.status !== 422) {
        throw new Error(`GitHub POST /labels answered ${label.status}`);
      }
      const created = await must('POST', '/issues', {
        title: plan.title,
        body: plan.body,
        labels: [LABEL],
      });
      return { ...plan, number: created.number, url: created.html_url };
    }
    case 'update':
      await must('PATCH', `/issues/${plan.number}`, { title: plan.title, body: plan.body });
      if (plan.comment) {
        await must('POST', `/issues/${plan.number}/comments`, { body: plan.comment });
      }
      return { ...plan, url: openIssue.html_url };
    case 'close':
      await must('POST', `/issues/${plan.number}/comments`, { body: plan.comment });
      await must('PATCH', `/issues/${plan.number}`, { state: 'closed', state_reason: 'completed' });
      return { ...plan, url: openIssue.html_url };
    default:
      return plan;
  }
}

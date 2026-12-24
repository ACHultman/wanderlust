#!/usr/bin/env node
// Checks the deployed site end to end and keeps a GitHub issue in step with the result.
//
//   node scripts/check-production.mjs                 check https://wanderlust.hultman.dev
//   SITE_URL=http://localhost:3000 npm run monitor    check somewhere else
//
// With GITHUB_TOKEN and GITHUB_REPOSITORY set (as in Actions), a failure opens or
// updates the monitoring issue and a pass closes it. Without them it only reports.
// Exits 1 when the check fails, so the workflow run and its badge go red.

import { appendFileSync } from 'node:fs';
import { runChecksWithRetry } from './monitor/checks.mjs';
import { failureName, hintFor, stepsTable, syncIssue } from './monitor/issue.mjs';

const baseUrl = process.env.SITE_URL || 'https://wanderlust.hultman.dev';
const { GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID, GITHUB_STEP_SUMMARY } =
  process.env;
const runUrl =
  GITHUB_REPOSITORY && GITHUB_RUN_ID
    ? `${GITHUB_SERVER_URL ?? 'https://github.com'}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
    : undefined;

const result = await runChecksWithRetry({
  baseUrl,
  retryDelayMs: Number(process.env.MONITOR_RETRY_DELAY_MS ?? 30_000),
});

const headline = result.ok
  ? `Production check passed for ${baseUrl}`
  : `Production check FAILED for ${baseUrl} at: ${failureName(result)}`;

console.log(headline);
for (const step of result.steps) {
  console.log(
    `  ${step.skipped ? 'skip' : step.ok ? 'pass' : 'FAIL'}  ${step.name}: ${step.detail}`
  );
}
if (!result.ok) {
  console.log(`\n${hintFor(result)}`);
}

let syncFailed = false;
if (GITHUB_TOKEN && GITHUB_REPOSITORY && process.env.MONITOR_DRY_RUN !== '1') {
  try {
    const outcome = await syncIssue(result, {
      repo: GITHUB_REPOSITORY,
      token: GITHUB_TOKEN,
      runUrl,
    });
    console.log(
      outcome.action === 'none'
        ? '\nNo monitoring issue is open; nothing to do.'
        : `\nMonitoring issue: ${outcome.action} ${outcome.url ?? ''}`
    );
  } catch (error) {
    syncFailed = true;
    console.error(`\nCould not update the monitoring issue: ${error.message}`);
  }
} else {
  console.log('\nIssue sync skipped (no GITHUB_TOKEN and GITHUB_REPOSITORY, or dry run).');
}

if (GITHUB_STEP_SUMMARY) {
  appendFileSync(
    GITHUB_STEP_SUMMARY,
    `### ${headline}\n\n${stepsTable(result)}\n\n${result.ok ? '' : hintFor(result)}\n`
  );
}

process.exit(result.ok && !syncFailed ? 0 : 1);

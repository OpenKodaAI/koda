import type { Check } from '@/domain';

export interface CheckSummary {
  passed: number;
  failed: number;
  running: number;
  other: number;
}

/** Counts checks or jobs by outcome for "9 passed · 1 failed" lines. */
export function summarizeChecks(checks: Pick<Check, 'status'>[]): CheckSummary {
  const summary: CheckSummary = { passed: 0, failed: 0, running: 0, other: 0 };
  for (const check of checks) {
    if (check.status === 'success') summary.passed++;
    else if (check.status === 'failure') summary.failed++;
    else if (check.status === 'running' || check.status === 'queued') summary.running++;
    else summary.other++;
  }
  return summary;
}

import type { Check, PullRequest } from '@/domain';

/** The five states of the merge box, plus closed. */
export type MergeState =
  'merged' | 'closed' | 'changes-requested' | 'failing' | 'pending' | 'ready';

export interface ChecksSummary {
  total: number;
  passed: number;
  failed: number;
  running: number;
  skipped: number;
}

const RUNNING: ReadonlySet<Check['status']> = new Set(['running', 'queued']);
const FAILED: ReadonlySet<Check['status']> = new Set(['failure', 'cancelled']);

export function summarizeChecks(checks: Check[]): ChecksSummary {
  return {
    total: checks.length,
    passed: checks.filter((check) => check.status === 'success').length,
    failed: checks.filter((check) => FAILED.has(check.status)).length,
    running: checks.filter((check) => RUNNING.has(check.status)).length,
    skipped: checks.filter((check) => check.status === 'skipped').length,
  };
}

/** Overall check status for a glyph: failing beats running beats passing. */
export function overallChecks(checks: Check[]): 'success' | 'failure' | 'running' | 'none' {
  if (checks.length === 0) return 'none';
  const summary = summarizeChecks(checks);
  if (summary.failed > 0) return 'failure';
  if (summary.running > 0) return 'running';
  return 'success';
}

export interface MergeInput {
  state: PullRequest['state'];
  reviewDecision: PullRequest['reviewDecision'];
  checks: Check[];
}

/**
 * Which merge box to show. A human decision (changes requested) is the most actionable blocker,
 * so it outranks failing checks, which outrank checks still running.
 */
export function mergeState(pr: MergeInput): MergeState {
  if (pr.state === 'merged') return 'merged';
  if (pr.state === 'closed') return 'closed';
  if (pr.reviewDecision === 'changes-requested') return 'changes-requested';
  const summary = summarizeChecks(pr.checks);
  if (summary.failed > 0) return 'failing';
  if (summary.running > 0 || pr.state === 'draft') return 'pending';
  if (pr.reviewDecision === 'review-required') return 'pending';
  return 'ready';
}

/** Orders checks for display: failing first, then running, then the rest by name. */
export function sortChecks(checks: Check[]): Check[] {
  const rank = (check: Check) => (FAILED.has(check.status) ? 0 : RUNNING.has(check.status) ? 1 : 2);
  return [...checks].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

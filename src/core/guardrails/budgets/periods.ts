import type { BudgetScope } from '@koda/contracts/entities/guardrails';

/**
 * Budget periods (L09 §2.3 `budget_state.period_key`, §5.13): the root run id for `run`, the
 * local date `YYYY-MM-DD` for `agent-day` (with `:<agentId>` appended for the default row, which
 * every agent shares), the local month `YYYY-MM` for `workspace-month`, in the workspace zone.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** The local date `YYYY-MM-DD` of `at` in `zone` (UTC when the zone is unknown). */
export function localDay(at: number, zone: string): string {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = formatterFor(zone);
  } catch {
    formatter = formatterFor('UTC');
  }
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(at))) parts[part.type] = part.value;
  return `${parts.year ?? ''}-${parts.month ?? ''}-${parts.day ?? ''}`;
}

export const localMonth = (at: number, zone: string) => localDay(at, zone).slice(0, 7);

export interface PeriodSubject {
  rootRunId: string;
  agentId: string;
}

/** The `period_key` of one budget row for a run. */
export function periodKey(
  budget: { scope: BudgetScope; agentId: string | null },
  subject: PeriodSubject,
  at: number,
  zone: string,
): string {
  switch (budget.scope) {
    case 'run':
      return subject.rootRunId;
    case 'agent-day': {
      const day = localDay(at, zone);
      return budget.agentId === null ? `${day}:${subject.agentId}` : day;
    }
    case 'workspace-month':
      return localMonth(at, zone);
  }
}

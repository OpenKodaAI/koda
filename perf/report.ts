import { partOf } from './budgets.ts';
import { met, type Run } from './result.ts';
import type { Alarm } from './trend.ts';

/** A computer that L27 §5.1 names. Its result is the verdict for M18, and any other only a sign. */
const isReference = (runner: string) => runner.startsWith('ref-');

/** The table for the summary of the job and for the checklist of a release (M18). */
export function table(run: Run): string {
  const reference = isReference(run.runner);
  const rows = run.rows.map((row) => {
    const part = partOf(row.id);
    const limit = `${part?.atLeast ? '≥' : '≤'} ${String(part?.limit)} ${row.unit}`;
    // A counter does not depend on the computer, so it is met or missed everywhere.
    const verdict =
      reference || row.kind === 'counter'
        ? met(row)
          ? 'met'
          : '**missed**'
        : met(row)
          ? 'indicative: within'
          : 'indicative: **over**';
    return `| ${row.id} | ${part?.what ?? ''} | ${String(row.value)} | ${limit} | ${row.kind} | ${String(row.n)} | ${verdict} |`;
  });
  const where = reference
    ? `Measured on ${run.runner}, a reference machine of L27 §5.1: ${run.machine}.`
    : `Indicative: measured on ${run.runner} (${run.machine}), which is not a reference machine of L27 §5.1.`;
  return [
    where,
    '',
    `### Speed on ${run.runner}, ${run.commit.slice(0, 12)}`,
    '',
    `Load before the run: ${run.load === null ? 'unknown' : String(run.load)}.`,
    '',
    '| Id | Metric | Value | Budget | Kind | Runs | Result |',
    '| --- | --- | ---: | --- | --- | ---: | --- |',
    ...rows,
    '',
    ...run.others.map(
      ({ name, value, unit, budget }) =>
        `- ${name}: ${value.toFixed(1)} ${unit}${budget === null ? '' : ` (budget ${String(budget)})`}`,
    ),
    '',
  ].join('\n');
}

/** A warning on the page of the job. It fails nothing. */
export const annotation = ({ id, before, now, by }: Alarm): string =>
  `::warning title=perf-trend ${id}::${id} is ${String(Math.round(by * 100))} % worse: median ${String(now)} after ${String(before)}`;

export interface IssuePlan {
  alarm: Alarm;
  title: string;
  /** The open issue of this metric. Undefined: there is none yet. */
  number?: number;
}

/** One issue for each metric: the open one, or a new one. */
export const planIssues = (
  found: readonly Alarm[],
  open: readonly { number: number; title: string }[],
): IssuePlan[] =>
  found.map((alarm) => {
    const title = `perf-trend: ${alarm.id}`;
    const issue = open.find((row) => row.title === title);
    return { alarm, title, ...(issue ? { number: issue.number } : {}) };
  });

export const issueText = ({ id, before, now, by }: Alarm, run: string): string =>
  [
    `${id} (${partOf(id)?.what ?? 'unknown metric'}) is ${String(Math.round(by * 100))} % worse.`,
    '',
    `Median of the ten runs before: ${String(before)}. Median of the last ten: ${String(now)}.`,
    `Run: ${run}.`,
  ].join('\n');

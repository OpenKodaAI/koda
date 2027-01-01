import type { Job } from './budgets.ts';
import { partOf } from './budgets.ts';
import { met, missing, type Baseline, type Run } from './result.ts';

/**
 * What fails the job (L27 §5.4): a missing id, a counter over its budget and a counter over its
 * baseline. A timing or a memory value never does.
 */
export interface Verdict {
  failures: string[];
  /** Budgets of time and memory that the run missed. They are reported. */
  misses: string[];
}

export function judge(run: Run, baseline: Baseline | null, jobs: readonly Job[]): Verdict {
  const failures = missing(run.rows, jobs).map((id) => `${id}: no result`);
  const misses: string[] = [];
  for (const row of run.rows) {
    if (met(row)) continue;
    const text = `${row.id}: ${String(row.value)} ${row.unit}, budget ${String(partOf(row.id)?.limit)}`;
    (row.kind === 'counter' ? failures : misses).push(text);
  }
  if (baseline) failures.push(...overBaseline(run.counters, baseline.counters));
  return { failures, misses };
}

/** A counter that is new or gone needs a reviewed baseline too: else nothing would guard it. */
function overBaseline(now: Run['counters'], before: Baseline['counters']): string[] {
  const names = [...new Set([...Object.keys(now), ...Object.keys(before)])].sort();
  return names.flatMap((name) => {
    const [value, limit] = [now[name], before[name]];
    if (value === undefined) return [`${name}: not counted, and the baseline has it`];
    if (limit === undefined) return [`${name}: ${String(value)}, not in the baseline`];
    return value > limit ? [`${name}: ${String(value)}, baseline ${String(limit)}`] : [];
  });
}

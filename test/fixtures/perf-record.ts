import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

/** What a measurement gives. `perf/run.ts` turns it into a row of the result (L27 §5.4). */
export type PerfFact = Record<string, number | string>;

function write(line: object): void {
  const dir = process.env['KODA_PERF_OUT'];
  if (dir) appendFileSync(join(dir, 'rows.jsonl'), `${JSON.stringify(line)}\n`);
}

/** The value of one budget id of `perf/budgets.ts`. Outside a run of `pnpm perf` it only prints. */
export function record(id: string, value: number, n: number, facts?: PerfFact): void {
  console.warn(`[perf] ${id} ${value.toFixed(2)} (n ${String(n)})`, JSON.stringify(facts ?? {}));
  write({ row: { id, value, n, facts } });
}

/** A counter whose budget is the committed baseline. */
export function recordCounter(name: string, value: number): void {
  write({ counter: { name, value } });
}

/** A measurement with a budget in another document, as `search.query` of L25 §8. */
export function recordOther(
  name: string,
  value: number,
  unit: string,
  budget: number | null,
): void {
  console.warn(
    `[perf] ${name} ${value.toFixed(2)} ${unit}, budget ${budget === null ? 'none' : String(budget)}`,
  );
  write({ other: { name, value, unit, budget } });
}

/** The value below which this part of the samples is. */
export function percentile(samples: readonly number[], part: number): number {
  const sorted = samples.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * part) - 1)] ?? Number.NaN;
}

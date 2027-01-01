import * as z from 'zod';
import { BUDGETS, partOf, type Job } from './budgets.ts';

/** One JSON file for each run (L27 §5.4). Every reader parses it. */

export const RowSchema = z.strictObject({
  id: z.string(),
  kind: z.enum(['counter', 'timing', 'memory']),
  value: z.number().nonnegative(),
  unit: z.string(),
  /** How many measurements the value stands for. */
  n: z.int().positive(),
  /** More about the value: the first run, the median, the longest. */
  facts: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
});
export type Row = z.infer<typeof RowSchema>;

export const RunSchema = z.strictObject({
  runner: z.string().min(1),
  /** The computer: its system, processor and memory. */
  machine: z.string().default('unknown machine'),
  commit: z.string(),
  at: z.iso.datetime(),
  /** The load of the machine before the run, where the system tells one. */
  load: z.number().nullable(),
  rows: z.array(RowSchema),
  /** Counters without a fixed number (L27 §5.2): their budget is the baseline. */
  counters: z.record(z.string(), z.int().nonnegative()),
  /** Measurements whose budget is in another document, and memory that no budget counts. */
  others: z
    .array(
      z.strictObject({
        name: z.string(),
        value: z.number().nonnegative(),
        unit: z.string(),
        budget: z.number().nullable(),
      }),
    )
    .default([]),
});
export type Run = z.infer<typeof RunSchema>;

/** One line of the file that the measurements write (`test/fixtures/perf-record.ts`). */
export const LineSchema = z.union([
  z.strictObject({
    row: z.strictObject({
      id: z.string(),
      value: z.number().nonnegative(),
      n: z.int().positive(),
      facts: RowSchema.shape.facts,
    }),
  }),
  z.strictObject({
    counter: z.strictObject({ name: z.string(), value: z.int().nonnegative() }),
  }),
  z.strictObject({ other: RunSchema.shape.others.unwrap().element }),
]);

export const BaselineSchema = z.strictObject({
  runner: z.string(),
  counters: z.record(z.string(), z.int().nonnegative()),
});
export type Baseline = z.infer<typeof BaselineSchema>;

/** A row of a known id. A value without a budget has no place in the result. */
export function row(id: string, value: number, n: number, facts?: Row['facts']): Row {
  const part = partOf(id);
  if (!part) throw new Error(`no budget ${id}`);
  return {
    ...{ id, kind: part.kind, unit: part.unit, n },
    value: Math.round(value * 1_000) / 1_000,
    ...(facts ? { facts } : {}),
  };
}

/** The parts of a run, from the lines that its measurements wrote. */
export function collect(lines: readonly string[]): Pick<Run, 'rows' | 'counters' | 'others'> {
  const found: Pick<Run, 'rows' | 'counters' | 'others'> = { rows: [], counters: {}, others: [] };
  for (const text of lines) {
    const line = LineSchema.parse(JSON.parse(text));
    if ('row' in line) {
      const { id, value, n, facts } = line.row;
      found.rows.push(row(id, value, n, facts));
    } else if ('counter' in line) found.counters[line.counter.name] = line.counter.value;
    else found.others.push(line.other);
  }
  return found;
}

/** The ids that these jobs owe and the run does not have. */
export function missing(rows: readonly Pick<Row, 'id'>[], jobs: readonly Job[]): string[] {
  const has = new Set(rows.map((one) => one.id));
  return BUDGETS.filter((part) => jobs.includes(part.job) && !has.has(part.id)).map((p) => p.id);
}

export function met({ id, value }: Pick<Row, 'id' | 'value'>): boolean {
  const part = partOf(id);
  if (!part) return false;
  return part.atLeast ? value >= part.limit : value <= part.limit;
}

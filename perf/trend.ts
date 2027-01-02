import * as z from 'zod';
import type { Run } from './result.ts';

/** The last results of every timing and memory value, one file for each runner class (L27 §2). */
export const HISTORY_MAX = 30;
/** The last ten runs against the ten before them. */
const WINDOW = 10;
const WORSE = 1.3;

export const HistorySchema = z.strictObject({
  runner: z.string(),
  metrics: z.record(z.string(), z.array(z.number())),
});
export type History = z.infer<typeof HistorySchema>;

export interface Alarm {
  id: string;
  before: number;
  now: number;
  /** How much worse, as a part of one. */
  by: number;
}

export function addRun(history: History, run: Run): History {
  const metrics = { ...history.metrics };
  for (const { id, kind, value } of run.rows)
    if (kind !== 'counter') metrics[id] = [...(metrics[id] ?? []), value].slice(-HISTORY_MAX);
  return { ...history, metrics };
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length / 2;
  return ((sorted[Math.floor(half - 0.5)] ?? 0) + (sorted[Math.floor(half)] ?? 0)) / 2;
};

/** `higherIsBetter` names the ids where a smaller number is the worse one. */
export function alarms(history: History, higherIsBetter: ReadonlySet<string> = new Set()): Alarm[] {
  return Object.entries(history.metrics).flatMap(([id, values]) => {
    if (values.length < 2 * WINDOW) return [];
    const now = median(values.slice(-WINDOW));
    const before = median(values.slice(-2 * WINDOW, -WINDOW));
    // Nothing is so many times worse than zero.
    if (before === 0 || now === 0) return [];
    const ratio = higherIsBetter.has(id) ? before / now : now / before;
    return ratio > WORSE ? [{ id, before, now, by: ratio - 1 }] : [];
  });
}

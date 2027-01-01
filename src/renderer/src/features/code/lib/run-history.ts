import type { PipelineView } from '@/services/code';

export type RunMark = Pick<PipelineView, 'id' | 'status' | 'durationSeconds'> & {
  /** Bar height, 0.35 to 1, against the longest run shown. A run without a duration is a stub. */
  height: number;
};
export interface RunHistory {
  /** Oldest first, so time reads left to right. */
  marks: RunMark[];
  passed: number;
  /** Runs with a verdict: cancelled, skipped and unfinished ones have none. */
  judged: number;
}

const FLOOR = 0.35;

/** The latest runs as a small timeline. `runs` comes newest first, as the Core lists them. */
export function runHistory(runs: readonly PipelineView[], limit: number): RunHistory {
  const shown = runs.slice(0, limit).reverse();
  const longest = Math.max(0, ...shown.map((run) => run.durationSeconds ?? 0));
  return {
    marks: shown.map(({ id, status, durationSeconds }) => ({
      id,
      status,
      durationSeconds,
      height:
        durationSeconds && longest ? FLOOR + (1 - FLOOR) * (durationSeconds / longest) : FLOOR,
    })),
    passed: shown.filter((run) => run.status === 'success').length,
    judged: shown.filter((run) => run.status === 'success' || run.status === 'failure').length,
  };
}

import type { StatusSnapshotEntity } from '@/services';

type Job = StatusSnapshotEntity['syncDetail']['jobs'][number];

export interface SyncGroup {
  kind: string;
  jobs: number;
  /** The state that matters most in the group: running, then failing, then waiting. */
  state: 'running' | 'failing' | 'idle';
  failing: number;
  /** The oldest last success; `null` when a job of the kind never succeeded. */
  lastSuccessAt: string | null;
}

const FAILED = new Set(['failing', 'failed', 'error']);

/** One line for each kind of job, in the order the Core lists them (L22 §5.6). */
export function groupJobs(jobs: readonly Job[]): SyncGroup[] {
  const kinds = [...new Set(jobs.map((job) => job.kind))];
  return kinds.map((kind) => {
    const own = jobs.filter((job) => job.kind === kind);
    const failing = own.filter((job) => FAILED.has(job.state)).length;
    const times = own.map((job) => job.lastSuccessAt);
    return {
      kind,
      jobs: own.length,
      failing,
      state: own.some((job) => job.state === 'running') ? 'running' : failing ? 'failing' : 'idle',
      lastSuccessAt: times.includes(null) ? null : ((times as string[]).sort()[0] ?? null),
    };
  });
}

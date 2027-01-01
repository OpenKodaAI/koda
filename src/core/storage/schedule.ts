import type { Clock } from '../kernel';
import type { Jobs } from './ports';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Recurring maintenance (L02 §5.6, §5.7, §5.8): each kind is one durable job, deduplicated by its
 * kind, that re-enqueues itself when it finishes. `firstDelayMs` is the delay after boot.
 */
export const RECURRING = {
  'feed.prune': { everyMs: 10 * MINUTE, firstDelayMs: 10 * MINUTE },
  'storage.dailyRecount': { everyMs: DAY, firstDelayMs: DAY },
  /** Free space of the data volume (§5.12). */
  'storage.disk': { everyMs: 10 * MINUTE, firstDelayMs: MINUTE },
  'storage.retention': { everyMs: DAY, firstDelayMs: 15 * MINUTE },
  /** Temporary folders of runs that ended a day ago, and unused package caches (§5.7). */
  'storage.runFolders': { everyMs: HOUR, firstDelayMs: 2 * MINUTE },
  'blobs.gc': { everyMs: 6 * HOUR, firstDelayMs: 10 * MINUTE },
  'blobs.reconcile': { everyMs: 7 * DAY, firstDelayMs: DAY },
  /** The whole file and a sample of the blobs (§5.9). */
  'storage.weeklyCheck': { everyMs: 7 * DAY, firstDelayMs: DAY },
  /** Hourly check; backs up when the newest daily backup is older than 24 h (§5.8). */
  'storage.dailyBackup': { everyMs: HOUR, firstDelayMs: 0 },
} as const;

export type RecurringKind = keyof typeof RECURRING;

export function isRecurring(kind: string): kind is RecurringKind {
  return Object.hasOwn(RECURRING, kind);
}

/** Enqueues each recurring job that has no non-terminal row (boot). */
export function scheduleRecurring(jobs: Jobs, clock: Clock): void {
  for (const [kind, spec] of Object.entries(RECURRING)) {
    jobs.enqueue({ kind, dedupKey: kind, runAt: clock.now() + spec.firstDelayMs, priority: -1 });
  }
}

/** Completes the running job `id` and enqueues the next run of its kind. */
export function scheduleNext(jobs: Jobs, clock: Clock, kind: RecurringKind, id: string): void {
  jobs.complete(id);
  jobs.enqueue({
    kind,
    dedupKey: kind,
    runAt: clock.now() + RECURRING[kind].everyMs,
    priority: -1,
  });
}

/**
 * A recurring job that ends `failed` or `dead` would end its chain until the next boot (only a
 * success re-enqueues it, `scheduleNext`): when one does, its next run is enqueued from here.
 * A retryable failure keeps its row (`queued`, backing off) and changes nothing.
 */
export function keepRecurringChains(jobs: Jobs, clock: Clock): () => void {
  return jobs.onChange((id) => {
    const job = jobs.get(id);
    if (!job || !isRecurring(job.kind)) return;
    if (job.status !== 'failed' && job.status !== 'dead') return;
    jobs.enqueue({
      kind: job.kind,
      dedupKey: job.kind,
      runAt: clock.now() + RECURRING[job.kind].everyMs,
      priority: -1,
    });
  });
}

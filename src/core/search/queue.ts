import { slice, type Clock } from '../kernel';
import type { Db, WriteTx } from '../db';

/**
 * The writes of the index in short transactions (R5505). A commit of an owner is followed at once,
 * so a small change is in the index when its command returns. What does not fit in one slice of time
 * goes on in the next turns of the loop, behind the work of others.
 */

export type Step = (tx: WriteTx) => void;
/** One change of the index. `background`: a search waits for nothing until it is done. */
export interface Job {
  steps: Generator<Step, void, void>;
  background?: true;
}

export interface WriteQueue {
  add(job: Job): void;
  /** Writes for one slice of time, unless a later turn does that already. */
  run(): void;
  /**
   * Resolves when the changes that a search has to see are written, or everything is. Who waits for
   * everything learns that a step failed.
   */
  settled(everything?: boolean): Promise<void>;
  /** Drops what is not written. `next` takes its place, and who waits for everything waits for it. */
  clear(next?: Job): void;
}

export function createWriteQueue(deps: {
  db: Pick<Db, 'write'>;
  clock: Pick<Clock, 'monotonic'>;
  /** A step failed. Its job is gone and the ones behind it too. */
  failed(error: unknown): void;
}): WriteQueue {
  let jobs: Job[] = [];
  let later: NodeJS.Immediate | undefined;
  let waiting: { everything: boolean; resolve: () => void; reject: (error: unknown) => void }[] =
    [];
  /** Why the last jobs are not written, until there are new ones. */
  let lost: { error: unknown } | undefined;

  function wake() {
    const free = jobs.length === 0 || jobs.some((job) => job.background);
    const still = waiting;
    waiting = [];
    for (const one of still)
      if (one.everything && lost) one.reject(lost.error);
      else if (one.everything ? jobs.length === 0 : free) one.resolve();
      else waiting.push(one);
  }

  function write() {
    while (jobs.length > 0) {
      const over = slice(deps.clock);
      deps.db.write((tx) => {
        for (let job = jobs[0]; job; job = jobs[0]) {
          const next = job.steps.next();
          if (next.done) jobs.shift();
          else next.value(tx);
          if (over()) return;
        }
      });
      if (jobs.length === 0 || !over()) continue;
      later = setImmediate(() => {
        later = undefined;
        attempt();
      });
      return;
    }
  }

  function attempt() {
    try {
      write();
    } catch (error) {
      jobs = [];
      lost = { error };
      deps.failed(error);
    }
    wake();
  }

  return {
    add(job) {
      lost = undefined;
      jobs.push(job);
    },
    run() {
      if (!later) attempt();
    },
    settled: (everything = false) =>
      new Promise((resolve, reject) => {
        waiting.push({ everything, resolve, reject });
        wake();
      }),
    clear(next) {
      if (later) clearImmediate(later);
      later = undefined;
      lost = undefined;
      jobs = next ? [next] : [];
      wake();
    },
  };
}

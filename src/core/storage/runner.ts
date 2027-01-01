import { KodaError, asKodaError, type CancelTimer, type Clock, type Logger } from '../kernel';
import type { JobHandler, JobRunner, Jobs } from './ports';

/** How often an idle runner looks for jobs whose `run_at` has come (backoff, schedules). */
export const RUNNER_POLL_MS = 60_000;

/**
 * Runs due jobs one at a time on the Core thread (L02 §2.2). A job whose kind has no handler fails
 * `core.internal` (not retryable). Jobs that throw a retryable `KodaError` back off (`Jobs.fail`).
 */
export function createJobRunner(deps: { jobs: Jobs; clock: Clock; logger: Logger }): JobRunner {
  const { jobs, clock, logger } = deps;
  const handlers = new Map<string, JobHandler>();
  const gates = new Map<string, () => boolean>();
  let running: Promise<number> | undefined;
  let timer: CancelTimer | undefined;
  let started = false;
  let stopped = false;
  let polling = true;

  async function runOnce(): Promise<number> {
    let count = 0;
    for (;;) {
      if (stopped) return count;
      const held = [...gates].filter(([, ready]) => !ready()).map(([kind]) => kind);
      const job = jobs.leaseNext(held);
      if (!job) return count;
      count++;
      const handler = handlers.get(job.kind);
      try {
        if (!handler) {
          throw new KodaError('core.internal', {
            detail: `no handler for job kind ${job.kind}`,
            retryable: false,
          });
        }
        await handler(job, { setProgress: (p) => jobs.setProgress(job.id, p) });
        // Stopped while the handler ran: the database may be closed; the lease is recovered at
        // the next boot (`recoverLeased`).
        if (stopped) return count;
        if (jobs.get(job.id)?.status === 'leased') jobs.complete(job.id);
      } catch (error) {
        if (stopped) return count;
        const koda = asKodaError(error);
        logger.warn('job failed', { kind: job.kind, code: koda.code });
        jobs.fail(job.id, koda);
      }
    }
  }

  function drain(): Promise<number> {
    // Serialise: a second drain waits for the first, then looks again.
    const previous = running ?? Promise.resolve(0);
    const next = previous.then(runOnce, runOnce);
    running = next.finally(() => {
      if (running === next) running = undefined;
    });
    return next;
  }

  function schedule(ms: number): void {
    if (!started) return;
    timer?.();
    timer = clock.setTimer(ms, () => {
      timer = undefined;
      void drain()
        .catch((error: unknown) => logger.error('job runner failed', { error }))
        .finally(() => {
          if (polling) schedule(RUNNER_POLL_MS);
        });
    });
  }

  return {
    register(kind, handler, ready) {
      if (ready) gates.set(kind, ready);
      else gates.delete(kind);
      handlers.set(kind, handler);
    },
    drain,
    poke: () => schedule(0),
    start(options = {}) {
      started = true;
      stopped = false;
      polling = options.poll ?? true;
      if (polling) schedule(0);
    },
    async stop() {
      started = false;
      stopped = true;
      timer?.();
      timer = undefined;
      await running?.catch(() => undefined);
    },
  };
}

import type { HostJobProgress } from '@koda/contracts/entities/hosts';
import { asKodaError, eventBuffer, KodaError, type Clock, type IdGenerator } from '../kernel';

/** The jobs on hosts that a person can watch (`hosts.job`, L24b §3.1): one of a kind for each host. */

export type HostJobKind = 'core' | 'node' | 'uv';
export type OnStep = (step: string, pct: number | null) => void;

interface Job {
  id: `job_${string}`;
  hostId: string;
  kind: HostJobKind;
  running: boolean;
  buffer: ReturnType<typeof eventBuffer<HostJobProgress>>;
  over: AbortController;
  done: Promise<void>;
}

/** What a job is at before it says anything. */
const FIRST = 'connect';
/** Jobs that are over stay for those who ask late. */
const KEPT = 100;

export function createHostJobs({ clock, ids }: { clock: Clock; ids: IdGenerator }) {
  const jobs = new Map<string, Job>();
  const running = (hostId: string, kind: HostJobKind): Job | undefined =>
    [...jobs.values()].find((job) => job.running && job.hostId === hostId && job.kind === kind);

  return {
    running,

    begin(
      hostId: string,
      kind: HostJobKind,
      work: (onStep: OnStep, signal: AbortSignal) => Promise<void>,
    ): Job {
      const over = new AbortController();
      const buffer = eventBuffer<HostJobProgress>(clock);
      const last: { step: string; pct: number | null } = {
        step: FIRST,
        pct: null,
      };
      const onStep: OnStep = (step, pct) => {
        if (step === last.step && pct === last.pct) return;
        Object.assign(last, { step, pct });
        buffer.push({ step, pct, done: false });
      };
      const id = ids.next('job');
      buffer.push({ step: FIRST, pct: null, done: false });
      const job: Job = {
        ...{ id, hostId, kind, buffer, over },
        running: true,
        done: Promise.resolve(),
      };
      jobs.set(id, job);
      job.done = work(onStep, over.signal)
        .then(
          () => buffer.push({ step: last.step, pct: 100, done: true }),
          (error: unknown) => {
            const { code, messageRef } = over.signal.aborted
              ? new KodaError('rpc.cancelled')
              : asKodaError(error);
            const { params } = messageRef;
            const reason = { code, ...(params ? { params } : {}) };
            buffer.push({ ...last, done: true, error: reason });
          },
        )
        .finally(() => {
          job.running = false;
          buffer.close();
          for (const [other, { running: at }] of jobs) {
            if (jobs.size <= KEPT) break;
            if (!at) jobs.delete(other);
          }
        });
      return job;
    },

    watch(jobId: string, cursor: number | undefined, signal: AbortSignal | undefined) {
      const job = jobs.get(jobId);
      if (!job) throw new KodaError('rpc.not_found', { detail: 'job' });
      return job.buffer.read(cursor ?? 0, signal);
    },

    /** Ends what works on a host, and returns when it has ended. */
    async cancel(hostId?: string): Promise<void> {
      const mine = [...jobs.values()].filter(
        (job) => job.running && (hostId === undefined || job.hostId === hostId),
      );
      for (const { over } of mine) over.abort();
      await Promise.all(mine.map(({ done }) => done));
    },
  };
}
export type HostJobs = ReturnType<typeof createHostJobs>;

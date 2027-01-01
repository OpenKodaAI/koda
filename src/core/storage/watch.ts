import { JOB_TERMINAL_STATUSES, type JobSnapshot } from '@koda/contracts/entities/storage';
import { KodaError } from '../kernel';
import type { Jobs, StorageJobFrame } from './ports';

const isTerminal = (s: JobSnapshot) =>
  (JOB_TERMINAL_STATUSES as readonly string[]).includes(s.status);

/**
 * `jobs.watch` (L02 §3): a `snapshot` frame now and after every change of the job, then `end`
 * (`completed`) once it is terminal. The cursor counts snapshots. Fails `rpc.not_found` for an
 * unknown job. Ends quietly when `signal` aborts.
 */
export async function* watchJob(
  jobs: Jobs,
  jobId: string,
  signal: AbortSignal | undefined,
): AsyncGenerator<StorageJobFrame> {
  const first = jobs.snapshot(jobId);
  if (!first) throw new KodaError('rpc.not_found', { detail: 'job' });
  let pending = false;
  let wake: (() => void) | undefined;
  const off = jobs.onChange((id) => {
    if (id !== jobId) return;
    pending = true;
    wake?.();
  });
  const onAbort = () => wake?.();
  signal?.addEventListener('abort', onAbort);
  try {
    let cursor = 0;
    let snapshot: JobSnapshot | undefined = first;
    for (;;) {
      if (!snapshot) return;
      yield { type: 'snapshot', value: snapshot, cursor: ++cursor };
      if (isTerminal(snapshot)) {
        yield { type: 'end', reason: 'completed' };
        return;
      }
      if (!pending) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
      if (signal?.aborted) return;
      pending = false;
      snapshot = jobs.snapshot(jobId);
    }
  } finally {
    off();
    signal?.removeEventListener('abort', onAbort);
  }
}

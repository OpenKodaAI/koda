import * as z from 'zod';
import type { Db } from '../../db';
import { KodaError, type Clock } from '../../kernel';
import type { HostlinkServices } from '../link';
import type { HostHomeDeps, WorkerEnd } from './ports';

/** What a worker found, for the call that waits for it (L24b §5.32, §4.9). */

const EndSchema: z.ZodType<WorkerEnd> = z.object({
  output: z.unknown(),
  untrusted: z.boolean().default(true),
  failed: z.boolean(),
});

export function createWorkerEnds(
  deps: Pick<HostHomeDeps, 'workerHere'> & { db: Db; clock: Clock },
) {
  const { db, clock } = deps;
  const waiting = new Set<() => void>();
  const stored = db.conn
    .prepare('select result_json from worker_results where call_id = ? and worker_run_id = ?')
    .pluck();
  const wake = () => {
    for (const look of [...waiting]) look();
  };

  function endOf(callId: string, workerRunId: string, where: 'host' | 'desktop') {
    if (where === 'host') {
      const here = deps.workerHere(workerRunId);
      if (here) return here;
    }
    // Also for a worker that never got here.
    const result = stored.get(callId, workerRunId) as string | undefined;
    return result === undefined ? undefined : EndSchema.parse(JSON.parse(result));
  }

  const result: NonNullable<HostlinkServices['workers']>['result'] = ({
    callId,
    workerRunId,
    result: end,
  }) => {
    const parsed = EndSchema.safeParse(end);
    if (!parsed.success) throw new KodaError('rpc.invalid_input', { detail: 'result' });
    db.write((tx) =>
      tx.conn
        .prepare(
          `insert or ignore into worker_results (call_id, worker_run_id, result_json, at)
           values (?, ?, ?, ?)`,
        )
        .run(callId, workerRunId, JSON.stringify(parsed.data), clock.now()),
    );
    wake();
    return { ok: true };
  };

  return {
    result,
    /** A run of this host is over. */
    wake,
    ended: (callId: string, workerRunId: string, where: 'host' | 'desktop', signal: AbortSignal) =>
      new Promise<WorkerEnd>((resolve, reject) => {
        const over = () => {
          waiting.delete(look);
          signal.removeEventListener('abort', stop);
        };
        const stop = () => {
          over();
          reject(new KodaError('context.cancelled'));
        };
        const look = () => {
          const end = endOf(callId, workerRunId, where);
          if (!end) return;
          over();
          resolve(end);
        };
        waiting.add(look);
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) stop();
        else look();
      }),
  };
}

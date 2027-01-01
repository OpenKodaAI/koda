import type { RunState } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { readRun, type RunRow } from '../runs/rows';
import type { Deliveries } from '../queue/ports';
import type { WorkerRow } from './ports';
import { finalMessage } from './worker-rows';
import type { WorkerStates } from './worker-state';

/** A worker follows its run (L19 §4.1), inside the transaction of the run's transition. */

export interface Poster {
  post(tx: WriteTx, worker: WorkerRow, content: Parameters<Deliveries['post']>[1]['content']): void;
}

export function advance(
  ctx: EngineCtx,
  states: WorkerStates,
  poster: Poster,
  tx: WriteTx,
  worker: WorkerRow,
  run: RunRow,
  to: RunState,
): void {
  const started = run.started_at !== null;
  switch (to) {
    case 'running':
      if (worker.state !== 'running')
        states.set(tx, worker, {
          state: 'running',
          card: worker.started_at === null ? 'started' : 'update',
        });
      return;
    case 'queued':
    case 'held':
    case 'paused':
    case 'waiting_approval':
    case 'waiting_input':
      // Until its run started once, a worker is in the queue, whatever the queue waits for.
      if (!started) {
        if (worker.state !== 'queued') states.set(tx, worker, { state: 'queued', card: 'update' });
      } else if (worker.state !== 'waiting')
        states.set(tx, worker, { state: 'waiting', card: 'update' });
      return;
    case 'interrupted':
      states.set(tx, worker, { state: 'stopped', card: 'stopped' });
      return;
    case 'completed': {
      const answer = finalMessage(tx, run.id);
      states.set(tx, worker, {
        state: 'finished',
        card: 'finished',
        summary: answer?.text ?? '',
      });
      // A direct answer is in the conversation already, and a delegated one goes to its caller.
      if (answer && worker.origin === 'channel_assign')
        poster.post(tx, worker, { fromMessageId: answer.id });
      return;
    }
    case 'failed':
      states.set(tx, worker, {
        state: 'failed',
        card: 'failed',
        summary: readRun(tx, run.id)?.error_code ?? 'core.internal',
      });
      return;
    case 'cancelled':
      states.set(tx, worker, { state: 'cancelled', card: 'cancelled' });
  }
}

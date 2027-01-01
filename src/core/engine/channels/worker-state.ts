import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { WORKER_LIMITS, type WorkerState } from '@koda/contracts/entities/workers';
import type { WriteTx } from '../../db';
import { isKodaError, toIso } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import type { WorkerRow } from './ports';
import { cut, isFinal } from './worker-rows';

/** Writing a worker's state together with its card and its event (L19 §4.1, §5.6). */

type WorkerBlock = Extract<MessageBlockEntity, { type: 'worker' }>;
export type CardEvent = WorkerBlock['event'];

const SLUG = (modelId: string) => modelId.slice(modelId.indexOf(':') + 1);

export function workerBlock(worker: WorkerRow, event: CardEvent, at: number): WorkerBlock {
  return {
    type: 'worker',
    event,
    workerId: worker.worker_id,
    ...(worker.worker_conversation_id
      ? {
          workerConversationId: worker.worker_conversation_id,
          conversationId: worker.worker_conversation_id,
        }
      : {}),
    ...(worker.detached === 1 ? { detached: true } : {}),
    name: worker.name,
    providerId: worker.provider_id,
    model: SLUG(worker.model_id),
    at: toIso(at),
    ...(worker.summary ? { summary: worker.summary } : {}),
  };
}

export interface Change {
  state: WorkerState;
  /** The event the card shows; absent leaves the card alone. */
  card?: CardEvent;
  summary?: string | undefined;
}

export interface WorkerStates {
  set(tx: WriteTx, worker: WorkerRow, change: Change): WorkerRow;
  card(tx: WriteTx, worker: WorkerRow, event: CardEvent): void;
  /** Its caller went on without it. Whoever waits for its end hears of it as a detached one. */
  detach(tx: WriteTx, worker: WorkerRow): void;
  /** Resolves after the commit that made the worker final. */
  ended(workerId: string): Promise<void>;
}

export function createWorkerStates(
  ctx: EngineCtx,
  updateIn: (
    tx: WriteTx,
    messageId: string,
    index: number,
    block: MessageBlockEntity,
    by: string,
  ) => void,
  redact: (text: string) => string,
): WorkerStates {
  const waiting = new Map<string, Set<() => void>>();

  const card = (tx: WriteTx, worker: WorkerRow, event: CardEvent) => {
    if (worker.block_message_id === null || worker.block_index === null) return;
    try {
      updateIn(
        tx,
        worker.block_message_id,
        worker.block_index,
        workerBlock(worker, event, ctx.clock.now()),
        'worker',
      );
    } catch (error) {
      // The user deleted or rewound the message that held the card. The work goes on.
      if (!isKodaError(error) || error.code !== 'message.not_found') throw error;
    }
  };

  const record = (tx: WriteTx, worker: WorkerRow, first: boolean) => {
    // A direct answer (depth 0) is an ordinary run: its events are those of the run.
    if (worker.depth < 1) return;
    const name = isFinal(worker)
      ? (`worker.${worker.state}` as 'worker.finished' | 'worker.failed' | 'worker.cancelled')
      : first
        ? 'worker.started'
        : null;
    if (!name) return;
    ctx.record(
      tx,
      name,
      {
        workerId: worker.worker_id,
        runId: worker.run_id,
        rootRunId: worker.root_run_id,
        depth: worker.depth,
        ...(worker.agent_id ? { agentId: worker.agent_id } : {}),
        ...(worker.detached === 1 ? { detached: true } : {}),
      },
      'system',
      { kind: 'worker', id: worker.worker_id },
    );
  };

  return {
    card,
    set(tx, worker, change) {
      const now = ctx.clock.now();
      const first = change.state === 'running' && worker.started_at === null;
      const summary =
        change.summary === undefined
          ? worker.summary
          : cut(redact(change.summary).trim(), WORKER_LIMITS.summaryMax) || null;
      const next: WorkerRow = {
        ...worker,
        state: change.state,
        summary,
        started_at: first ? now : worker.started_at,
        ended_at: isFinal(change) ? now : null,
      };
      tx.conn
        .prepare(
          `update workers set state = @state, summary = @summary, started_at = @started_at,
             ended_at = @ended_at where run_id = @run_id`,
        )
        .run({
          state: next.state,
          summary: next.summary,
          started_at: next.started_at,
          ended_at: next.ended_at,
          run_id: next.run_id,
        });
      if (change.card) card(tx, next, change.card);
      record(tx, next, first);
      ctx.touch(tx, worker.conversation_id);
      if (isFinal(next))
        tx.afterCommit(() => {
          const done = waiting.get(worker.worker_id);
          waiting.delete(worker.worker_id);
          for (const resolve of done ?? []) resolve();
        });
      return next;
    },
    detach(tx, worker) {
      if (worker.detached === 1 || worker.state === 'cancelled') return;
      tx.conn.prepare('update workers set detached = 1 where run_id = ?').run(worker.run_id);
      // Its first event said that a caller has the result.
      if (worker.state === 'finished') record(tx, { ...worker, detached: 1 }, false);
      ctx.touch(tx, worker.conversation_id);
    },
    ended(workerId) {
      return new Promise((resolve) => {
        const set = waiting.get(workerId) ?? new Set();
        set.add(resolve);
        waiting.set(workerId, set);
      });
    },
  };
}

import type { HostlinkServices } from '../link';
import { KodaError } from '../../kernel';
import type { Gate } from './gate';
import type { HostHomeDeps, Reply } from './ports';
import { sendWrite, serviceOf } from './procedure';
import type { Deferred, DeferredCalls } from './store';

/**
 * `hostlink.deferred.flush` (L24b §5.19, §5.28 step 6). The desktop asks, and the writes go to it
 * through the same procedures as always, one after the other, with what was true when they were
 * made. An answer and what follows from it are one transaction here.
 */

const replayOf = (row: Deferred) => ({
  ...{ seq: row.seq, recordedAt: row.recorded_at, taint: row.taint_state },
  ...{ sources: row.taint_sources_json, instructionSource: row.instruction_source },
  ...{ unattended: row.unattended, mode: row.mode, chainDepth: row.chain_depth },
});

/** The desktop could not say. It is asked again with the next page. */
const AGAIN: ReadonlySet<string> = new Set(['core.internal', 'rpc.timeout', 'host.busy']);

export function createFlush(
  deps: Pick<HostHomeDeps, 'db' | 'deliver' | 'poke'>,
  gate: Gate,
  store: DeferredCalls,
): NonNullable<NonNullable<HostlinkServices['deferred']>['flush']> {
  const { db } = deps;

  async function send(home: Parameters<typeof sendWrite>[0], row: Deferred): Promise<Reply> {
    try {
      return await sendWrite(home, {
        ...{ rootRunId: row.root_run_id, runId: row.run_id, callId: row.call_id },
        ...{ tool: row.service, input: row.input_json, replay: replayOf(row) },
      });
    } catch (error) {
      if (!(error instanceof KodaError) || error.retryable || AGAIN.has(error.code)) throw error;
      return { status: 'failed', code: error.code };
    }
  }

  let turn: Promise<unknown> = Promise.resolve();
  async function page({ limit, ackedSeq }: { limit: number; ackedSeq: number }) {
    const link = gate.reads();
    if (!link) throw new KodaError('host.home_unreachable');
    db.write((tx) => store.forget(tx, ackedSeq));
    const failed: { callId: string; code: string }[] = [];
    let replayed = 0;
    for (const row of store.after(0, limit)) {
      const { call_id: callId, run_id: runId, service: tool } = row;
      let result: Reply;
      try {
        result = await send(link.home, row);
      } catch (error) {
        if (gate.reads() !== link) throw error;
        // What comes after it must not overtake it.
        break;
      }
      db.write((tx) => {
        store.answer(tx, callId, result);
        deps.deliver(tx, { runId, callId, tool, service: serviceOf(tool) }, result);
        tx.afterCommit(() => deps.poke());
      });
      replayed += 1;
      if (result.status === 'failed') failed.push({ callId, code: result.code });
    }
    const remaining = store.pending();
    if (remaining === 0) gate.drained();
    return { replayed, failed, remaining, storedThrough: store.storedThrough() };
  }

  return (input) => {
    const mine = turn.then(() => page(input));
    turn = mine.catch(() => undefined);
    return mine as never;
  };
}

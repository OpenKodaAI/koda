import type { Principal } from '@koda/contracts/principal';
import type { ToolCtx, WorkTool } from '../../tools';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { readRun, requireRun, type RunRow } from '../runs/rows';
import type { Controls } from './controls';
import { lenderOf } from './lender';
import { resultOf, startDelegate, type DelegateWorkDeps } from './delegate-work';
import type { WorkerPlace, WorkerRow } from './ports';
import { instructionText } from './start';
import { callerOf } from './tool-context';
import { isFinal, requireWorker } from './worker-rows';
import type { WorkerStates } from './worker-state';

/**
 * `delegate` (L19 §3.3, §5.4): starts a worker and waits for it. The worker is in the database, so
 * a caller that is started again finds the one it already asked for.
 */

type Input = Parameters<WorkTool<'delegate'>['execute']>[0];

export interface DelegateDeps extends DelegateWorkDeps {
  states: WorkerStates;
  controls: Controls;
}

export function createDelegateTool(d: DelegateDeps): WorkTool<'delegate'> {
  const { ctx } = d;

  /** The worker of an identical call that was cut off before it could return the result (§6). */
  function orphan(tx: WriteTx, run: RunRow, input: Input): WorkerRow | undefined {
    const row = tx.conn
      .prepare(
        `select w.* from workers w
           join runs p on p.id = w.parent_run_id
           join runs f on f.id = w.worker_id
           join tool_calls t on f.start_key = 'delegate:' || t.step_id
          where p.session_id = @session and w.origin = 'delegate' and w.detached = 0
            and w.agent_id is @agent and w.instruction = @instruction and w.state <> 'cancelled'
            and t.status in ('failed', 'cancelled', 'unknown') and t.resolution is null
            and not exists (select 1 from tool_calls later
                             where later.run_id in (select id from runs where session_id = @session)
                               and later.tool_name = 'delegate' and later.status = 'done'
                               and later.requested_at > t.requested_at)
          order by p.rowid desc, t.requested_at desc limit 1`,
      )
      .get({
        session: run.session_id,
        agent: input.agent_id ?? null,
        instruction: instructionText(input.instruction),
      }) as WorkerRow | undefined;
    if (!row) return undefined;
    // From here on this run waits for it, stops it and lends to it.
    tx.conn
      .prepare('update workers set parent_run_id = ? where run_id = ?')
      .run(run.id, row.run_id);
    tx.conn
      .prepare('update runs set parent_run_id = ?, lender_run_id = ? where id = ?')
      .run(run.id, lenderOf(tx, run, requireRun(tx, row.run_id).agent_id), row.run_id);
    return { ...row, parent_run_id: run.id };
  }

  function start(input: Input, call: ToolCtx, place?: WorkerPlace): WorkerRow {
    return ctx.db.write((tx) => {
      const run = callerOf(tx, call);
      if (run.instruction_source === 'external') throw new KodaError('tool.unavailable');
      const known = orphan(tx, run, input);
      if (known) return known;
      return startDelegate(d, tx, run, input, { stepId: call.stepId, place });
    });
  }

  /** A reassigned worker goes on as another one, and the caller waits for that one. */
  const heir = (workerId: string): string | undefined =>
    ctx.db.conn
      .prepare('select id from runs where start_key = ?')
      .pluck()
      .get(`reassign:${workerId}`) as string | undefined;

  const aborted = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener('abort', () => resolve(), { once: true });
    });

  return {
    available: (c) => !c.runId || readRun(ctx.db, c.runId)?.instruction_source !== 'external',
    async execute(input, call) {
      const { agent_id: named } = input;
      // Only on a host is there something to wait for. Anywhere else the worker exists at once.
      const place = named === undefined ? undefined : d.deps.installed?.(call.runId, named);
      let worker = start(input, call, place && (await place));
      const stop = aborted(call.signal);
      for (;;) {
        const ended = d.states.ended(worker.worker_id);
        worker = requireWorker(ctx.db, worker.worker_id);
        if (isFinal(worker)) {
          const next = worker.state === 'cancelled' ? heir(worker.worker_id) : undefined;
          if (!next) return resultOf(d, worker, call.sessionId);
          worker = requireWorker(ctx.db, next);
          continue;
        }
        await Promise.race([ended, stop]);
        if (!call.signal.aborted) continue;
        // The wait is over for good only when it took too long. Otherwise the caller goes on later.
        if (call.signal.reason === 'timeout') {
          const caller = readRun(ctx.db, call.runId);
          ctx.db.write((tx) => {
            const current = requireWorker(tx, worker.worker_id);
            if (!isFinal(current))
              d.controls.cancelTree(tx, current, `agent:${caller?.agent_id ?? ''}` as Principal);
          });
        }
        throw new KodaError('context.cancelled');
      }
    },
  };
}

import { PermissionModeSchema, type PermissionMode } from '@koda/contracts/entities/common';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { minMode } from '../../guardrails';
import { KodaError } from '../../kernel';
import type { ToolResult } from '../../tools';
import type { EngineCtx } from '../runs/context';
import { readRun, requireRun, type RunRow } from '../runs/rows';
import type { ChannelToolName, ChannelWork, InputOf } from './channel-work';
import { resultOf, startDelegate, type DelegateWorkDeps } from './delegate-work';
import type { WorkerRow } from './ports';
import { isFinal, requireWorker } from './worker-rows';
import type { WorkerStates } from './worker-state';

/**
 * Calls of `delegate` and `channel_*` that a run made in another place and that are decided here
 * (L19 §5.4 "Callers on a host"). The rules are those of a local call. The authority is that of the
 * run when it asked, and never more than what it has now.
 */

export interface AskedCall {
  runId: string;
  callId: string;
  /** The run is on a host: its name as a source of taint, and whether the worker goes there too. */
  host?: { source: string; stays: boolean };
  /** Absent for a run that is asking right now. */
  recorded?: {
    mode: PermissionMode;
    chainDepth: number;
    unattended: boolean;
    external: boolean;
  };
}

export type HowItRuns =
  /** The caller waits, and the end of the caller is the end of the worker. */
  | 'waits'
  /** Nobody waits. It still counts for the tree of its caller. */
  | 'alone'
  /** This person started it now, as its own tree. */
  | { own: Principal };

export interface AskedWorker {
  workerRunId: string;
  sessionId: string;
}

export function createAskedCalls(
  d: DelegateWorkDeps & { ctx: EngineCtx; states: Pick<WorkerStates, 'detach'> },
  channel: ChannelWork,
) {
  const { ctx } = d;

  function caller(tx: WriteTx, { runId, recorded }: AskedCall): RunRow {
    const run = requireRun(tx, runId);
    if (!recorded) return run;
    return {
      ...run,
      permission_mode: minMode(PermissionModeSchema.parse(run.permission_mode), recorded.mode),
      chain_depth: Math.max(run.chain_depth, recorded.chainDepth),
      unattended: run.unattended === 1 || recorded.unattended ? 1 : 0,
      instruction_source: recorded.external ? 'external' : run.instruction_source,
    };
  }

  /** The id comes from outside. It must not name the work of another run. */
  function requireOwn(tx: WriteTx, run: RunRow, kind: 'delegate' | 'assign', callId: string) {
    const parent = tx.conn
      .prepare('select parent_run_id from runs where start_key = ?')
      .pluck()
      .get(`${kind}:${callId}`);
    if (parent !== undefined && parent !== run.id) throw new KodaError('rpc.forbidden');
  }

  return {
    delegate(
      tx: WriteTx,
      call: AskedCall,
      input: InputOf<'delegate'>,
      how: HowItRuns,
    ): AskedWorker {
      const run = caller(tx, call);
      if (run.instruction_source === 'external') throw new KodaError('tool.unavailable');
      requireOwn(tx, run, 'delegate', call.callId);
      const { callId } = call;
      const alone = how === 'waits' ? undefined : { callId, ...(how === 'alone' ? {} : how) };
      const worker = startDelegate(d, tx, run, input, {
        stepId: callId,
        ...(alone ? { alone } : {}),
        ...(call.host ? { host: call.host } : {}),
      });
      return { workerRunId: worker.run_id, sessionId: worker.session_id };
    },
    /** The caller did not hear of its worker and went on (§5.4). */
    detach: (tx: WriteTx, workerRunId: string) =>
      d.states.detach(tx, requireWorker(tx, workerRunId)),
    /** Also the worker of an assignment, for whoever has to place it. */
    channel<N extends ChannelToolName>(tx: WriteTx, call: AskedCall, name: N, input: InputOf<N>) {
      const run = caller(tx, call);
      if (name === 'channel_assign') requireOwn(tx, run, 'assign', call.callId);
      const output = channel[name](tx, run, input, {
        stepId: call.callId,
        ...(call.recorded ? { late: true as const } : {}),
        ...(call.host ? { host: call.host } : {}),
      });
      return output;
    },
    /** The answer for the caller of a worker; undefined while it goes on. */
    result(workerRunId: string): ToolResult | undefined {
      const worker: WorkerRow = requireWorker(ctx.db, workerRunId);
      const caller = worker.parent_run_id ? readRun(ctx.db, worker.parent_run_id) : undefined;
      if (!isFinal(worker) || !caller) return undefined;
      return resultOf(d, worker, caller.session_id);
    },
  };
}

export type AskedCalls = ReturnType<typeof createAskedCalls>;

import type { Db } from '../../db';
import { KodaError, type Clock } from '../../kernel';
import type { ToolCallRequest, ToolScope, ToolScopes } from '../ports';
import type { ToolCtx } from '../registry/spec';
import type { ExecOutcome } from './execute';
import { prepareCall, type PreparedCall } from './prepare';
import type { ReplayStore } from './replay';

/** The calls that a run on a host was held for (L06 row 31b, L08 §5.10). */

export interface HeldRun {
  runId: string;
  sessionId: string;
  agentId: string;
}
export type HeldCalls = (run: HeldRun, signal: AbortSignal) => Promise<boolean>;

export function createHeldCalls(
  deps: Omit<Parameters<typeof prepareCall>[0], 'db'> & {
    db: Db;
    clock: Clock;
    scopes: ToolScopes;
    replay: Pick<ReplayStore, 'read'>;
    heldArgs?: ((stepId: string) => unknown) | undefined;
    ctxFor(call: ToolCallRequest, scope: ToolScope, signal: AbortSignal): ToolCtx;
    execute(
      call: ToolCallRequest,
      prepared: PreparedCall,
      scope: ToolScope,
      signal: AbortSignal,
    ): Promise<ExecOutcome>;
    conclude(
      call: ToolCallRequest,
      prepared: PreparedCall,
      scope: ToolScope,
      outcome: ExecOutcome,
    ): Promise<unknown>;
  },
): HeldCalls {
  const held = deps.db.conn.prepare(
    `select step_id as stepId, tool_name as toolName, provider_call_id as providerCallId
       from tool_calls where run_id = ? and status = 'running' and executor = 'koda'
       order by requested_at`,
  );
  type Row = Pick<ToolCallRequest, 'stepId' | 'toolName' | 'providerCallId'>;

  /** What it asked for. After a start of the Core only its owner still has a long text. */
  function argsOf(stepId: string): unknown {
    const kept = deps.replay.read(stepId);
    return kept.kind === 'ok' ? kept.args : deps.heldArgs?.(stepId);
  }

  return async ({ runId, sessionId, agentId }, signal) => {
    for (const row of held.all(runId) as Row[]) {
      const call = { ...row, runId, sessionId, agentId, args: argsOf(row.stepId) };
      const scope = await deps.scopes.forRun(runId, sessionId, agentId, signal);
      const prepared = await prepareCall(deps, call, deps.ctxFor(call, scope, signal));
      if (prepared.kind === 'rejected')
        throw new KodaError('core.internal', { detail: 'a held call cannot go on' });
      const outcome = await deps.execute(call, prepared, scope, signal);
      if (outcome.kind === 'result' && outcome.result.held) return false;
      await deps.conclude(call, prepared, scope, outcome);
    }
    return true;
  };
}

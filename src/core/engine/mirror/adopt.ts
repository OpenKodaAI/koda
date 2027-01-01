import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { requireRun } from '../runs/rows';

export interface ChildRun {
  runId: string;
  parentRunId: string;
  createdAt: number;
}

/**
 * A run that the agent of a host began inside another one (L24b §4.6 rule 5). It has the agent, the
 * conversation and the limits of its caller here, whatever the host says about them. Its events
 * move it from there.
 */
export function adoptChild(ctx: EngineCtx, tx: WriteTx, child: ChildRun): void {
  const parent = requireRun(tx, child.parentRunId);
  tx.conn
    .prepare(
      `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
         initiating_principal, instruction_source, unattended, queue_ord, runtime, model_id,
         provider_connection_id, effort, permission_mode, mode_cap, mode_cap_from, parent_run_id,
         root_run_id, depth, chain_depth, purpose, queued_at, updated_at, host_id)
       select @runId, p.session_id, p.conversation_id, p.agent_id, 'queued', 'delegate',
         p.initiating_principal, 'agent', p.unattended,
         (select coalesce(max(queue_ord), -1) + 1 from runs where session_id = p.session_id),
         p.runtime, p.model_id, p.provider_connection_id, p.effort, p.permission_mode, p.mode_cap,
         p.mode_cap_from, p.id, p.root_run_id, p.depth + 1, p.chain_depth + 1, p.purpose,
         @createdAt, @createdAt, p.host_id
         from runs p where p.id = @parentRunId`,
    )
    .run(child);
  ctx.touch(tx, parent.conversation_id, parent.agent_id);
}

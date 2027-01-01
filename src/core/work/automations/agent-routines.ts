import type { Routine } from '@koda/contracts/entities/automations';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { accept, assertRunnable } from './accept';
import type { AutomationsCtx } from './context';
import type { DraftInput, PatchInput } from './draft';
import { calledRef } from './identity';
import type { AgentAuthor, RoutineCaller } from './ports';
import { readAutomation, type AutomationRow } from './rows';
import { assertReviewed } from './run-commands';
import { routineView } from './view';
import { edit, insert } from './write';

/** What an agent may do to its own routines (L18 §5.15). The tools decide whether it may. */
export interface AgentRoutines {
  list(agentId: string): Routine[];
  /** An app's event or a webhook starts paused, and a webhook gets no address yet. */
  create(
    tx: WriteTx,
    draft: Pick<DraftInput, 'name' | 'prompt' | 'trigger'>,
    by: Writer,
  ): AutomationRow;
  update(
    tx: WriteTx,
    id: string,
    patch: Pick<PatchInput, 'name' | 'prompt' | 'trigger'>,
    by: Writer,
  ): AutomationRow;
  remove(tx: WriteTx, id: string, agentId: string): void;
  /** Queues the run in this transaction, with the caller's mode, taint and depth. */
  runNow(tx: WriteTx, id: string, by: RoutineCaller & { agentId: string }): string;
}

type Writer = AgentAuthor & { agentId: string };

const principalOf = (agentId: string): Principal => `agent:${agentId}`;

export function createAgentRoutines(
  ctx: AutomationsCtx,
  definitions: { remove(tx: WriteTx, id: string, principal: Principal): void },
): AgentRoutines {
  /** Also for what does not exist, so an id tells nothing about another agent. */
  function own(tx: WriteTx, id: string, agentId: string): AutomationRow {
    const row = readAutomation(tx.conn, id);
    if (row?.owner_kind !== 'agent' || row.agent_id !== agentId)
      throw new KodaError('guardrail.denied', { params: { reason: 'routine_owner' } });
    return row;
  }

  return {
    list: (agentId) =>
      ctx.db.conn
        .prepare<[string], AutomationRow>(
          "select * from automations where owner_kind = 'agent' and agent_id = ? order by created_at, rowid",
        )
        .all(agentId)
        .map((row) => routineView(ctx, row)),
    create: (tx, draft, by) =>
      insert(
        ctx,
        tx,
        'agent',
        { ...draft, agentId: by.agentId },
        {
          id: ctx.ids.next('rtn'),
          principal: principalOf(by.agentId),
          agent: by,
        },
      ),
    update(tx, id, patch, by) {
      own(tx, id, by.agentId);
      edit(ctx, tx, id, patch, { principal: principalOf(by.agentId), agent: by });
      return own(tx, id, by.agentId);
    },
    remove(tx, id, agentId) {
      own(tx, id, agentId);
      definitions.remove(tx, id, principalOf(agentId));
    },
    runNow(tx, id, { agentId, ...caller }) {
      const routine = own(tx, id, agentId);
      assertReviewed(routine);
      // It runs in this transaction or not at all, and only this computer can promise that.
      if (ctx.elsewhere?.fires(id))
        throw new KodaError('guardrail.denied', { params: { reason: 'routine_on_host' } });
      assertRunnable(ctx, tx.conn, routine, 'manual');
      const runId = ctx.ids.next('arn');
      const result = accept(ctx, tx, routine, {
        cause: 'manual',
        id: runId,
        ref: calledRef(runId, caller),
        chainDepth: Math.max(routine.chain_depth, caller.chainDepth + 1),
      });
      if (result.status !== 'queued')
        throw new KodaError('core.internal', { detail: 'run was not queued' });
      return runId;
    },
  };
}

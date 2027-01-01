import * as z from 'zod';
import { TriggerInputSchema } from '@koda/contracts/entities/automation-trigger';
import type { WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import type { AutomationsCtx } from './context';
import { columnsOf } from './draft';
import { announce } from './write';
import { insertRow, requireAutomation } from './rows';

/**
 * Routines that came with an imported agent (L18 §5.15, R4120). They were kept as a paused list,
 * because a migration can neither read a schedule nor take an id. Each becomes a paused `rtn_` row
 * once; one whose trigger this version cannot read stays in the list.
 */

const RoutineSchema = z.object({
  name: z.string().trim().min(1).max(80),
  instruction: z.string().min(1).max(20_000),
  trigger: z.unknown(),
});

export interface ImportedRoutines {
  /** The lists of agents that exist. */
  lists(tx: WriteTx): { id: string; agentId: string; routines: readonly unknown[] }[];
  /** Keeps only what was not adopted. An empty list is removed. */
  keep(tx: WriteTx, id: string, routines: readonly unknown[]): void;
}

export function adoptImported(ctx: AutomationsCtx, imports: ImportedRoutines, tx: WriteTx): number {
  function adopt(tx: WriteTx, agentId: string, raw: unknown): boolean {
    const routine = RoutineSchema.safeParse(raw);
    const trigger = TriggerInputSchema.safeParse(routine.data?.trigger);
    if (!routine.success || !trigger.success) return false;
    const { name, instruction: prompt } = routine.data;
    try {
      const now = ctx.clock.now();
      const id = ctx.ids.next('rtn');
      const columns = columnsOf(ctx, 'agent', { name, prompt, trigger: trigger.data });
      insertRow(tx.conn, 'automations', {
        id,
        owner_kind: 'agent',
        agent_id: agentId,
        ...columns,
        // Its secret stays with the sender of the package. Rotating it makes a new one.
        webhook_token: trigger.data.kind === 'webhook' ? ctx.token() : null,
        enabled: 0,
        paused_reason: 'import',
        last_scheduled_at: now,
        created_at: now,
        updated_at: now,
      });
      announce(ctx, tx, requireAutomation(tx.conn, id), 'automation.created', {
        principal: 'system',
      });
      return true;
    } catch (error) {
      if (isKodaError(error) && error.code.startsWith('automation.')) return false;
      throw error;
    }
  }

  let adopted = 0;
  for (const { id, agentId, routines } of imports.lists(tx)) {
    const left = routines.filter((routine) => !adopt(tx, agentId, routine));
    if (left.length === routines.length) continue;
    adopted += routines.length - left.length;
    imports.keep(tx, id, left);
  }
  return adopted;
}

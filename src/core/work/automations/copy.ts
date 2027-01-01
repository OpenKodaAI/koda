import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import type { AutomationsCtx } from './context';
import type { Definition } from './draft';
import { unconfirmed } from './enable';
import { insertRow, requireAutomation, type AutomationRow } from './rows';
import { announce, assertRoom } from './write';

/** Copies of a definition. A copy starts off and without the history of its source (L18 §1.1). */

export function insertCopy(
  ctx: AutomationsCtx,
  tx: WriteTx,
  row: AutomationRow,
  columns: Definition & { id: string },
  principal: Principal,
): void {
  const now = ctx.clock.now();
  insertRow(tx.conn, 'automations', {
    ...row,
    enabled: 0,
    // What came with an import still has to be reviewed on this computer.
    paused_reason: row.paused_reason === 'import' ? 'import' : 'user',
    paused_on: null,
    runs_on_host: 0,
    rev: 1,
    run_conversation_id: null,
    handoff_after: null,
    consecutive_failures: 0,
    last_scheduled_at: now,
    next_run_at: null,
    last_fingerprint: null,
    created_at: now,
    updated_at: now,
    ...columns,
  });
  announce(ctx, tx, requireAutomation(tx.conn, columns.id), 'automation.created', { principal });
}

/**
 * The routines of an agent for its duplicate, in the transaction that creates it. Who wrote each
 * text stays known, so a copy is no way around the confirmation of §5.15. The vault writes on its
 * own, so a webhook gets its secret when the person rotates it, as an imported one does.
 */
export function copyRoutines(
  ctx: AutomationsCtx,
  tx: WriteTx,
  from: string,
  to: string,
  principal: Principal,
): void {
  const rows = tx.conn
    .prepare<[string], AutomationRow>(
      "select * from automations where owner_kind = 'agent' and agent_id = ? order by created_at, id",
    )
    .all(from);
  for (const row of rows) {
    assertRoom(tx, 'agent', to);
    const listens = row.trigger_kind === 'webhook' && !unconfirmed(row);
    insertCopy(
      ctx,
      tx,
      row,
      {
        id: ctx.ids.next('rtn'),
        agent_id: to,
        webhook_token: listens ? ctx.token() : null,
        webhook_secret_ref: null,
      },
      principal,
    );
  }
}

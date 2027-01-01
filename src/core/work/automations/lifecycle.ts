import type { StoredEvent, WorkEvents, WriteTx } from '../../db';
import type { AutomationsCtx } from './context';
import type { Definitions } from './definitions';
import { enable } from './enable';
import { announce } from './write';
import { readAutomation, type AutomationRow } from './rows';
import type { Watcher } from './watch';

/** What happens to agents, accounts and L06 runs, and what automations do about it (§3.4, §4.1). */

const RUN_EVENTS = [
  'run.started',
  'run.held',
  'run.waiting',
  'run.resumed',
  'run.paused',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.interrupted',
] as const;
const AGENT_EVENTS = ['agent.deleted', 'agent.archived', 'agent.unarchived'] as const;

export function createLifecycle(
  ctx: AutomationsCtx,
  { definitions, watcher }: { definitions: Pick<Definitions, 'remove'>; watcher: Watcher },
) {
  const select = (tx: WriteTx, where: string, ...values: string[]) =>
    tx.conn
      .prepare<string[], AutomationRow>(`select * from automations where ${where}`)
      .all(...values);

  /** The agent is gone, so its column is empty already. */
  function orphans(tx: WriteTx): void {
    for (const row of select(tx, "agent_id is null and owner_kind = 'agent'"))
      definitions.remove(tx, row.id, 'system');
    for (const row of select(tx, 'agent_id is null and enabled = 1'))
      ctx.pause(tx, row, 'agent-missing');
  }

  function archived(tx: WriteTx, agentId: string): void {
    for (const row of select(tx, 'agent_id = ? and enabled = 1', agentId))
      ctx.pause(tx, row, 'agent-archived');
  }

  function unarchived(tx: WriteTx, agentId: string): void {
    for (const row of select(tx, "agent_id = ? and paused_reason = 'agent-archived'", agentId)) {
      if (enable(ctx, tx, row, 'system')) continue;
      const on = readAutomation(tx.conn, row.id);
      if (on) announce(ctx, tx, on, 'automation.updated', { principal: 'system' });
    }
  }

  function disconnected(tx: WriteTx): void {
    const rows = select(
      tx,
      "trigger_kind = 'event' and event_account_id is not null and enabled = 1",
    );
    for (const row of rows)
      if (row.event_account_id !== null && !ctx.accounts.connected(row.event_account_id))
        ctx.pause(tx, row, 'integration');
  }

  function onAgent(event: StoredEvent<(typeof AGENT_EVENTS)[number]>, tx: WriteTx): void {
    const { agentId } = event.payload;
    if (event.name === 'agent.deleted') orphans(tx);
    else if (event.name === 'agent.archived') archived(tx, agentId);
    else unarchived(tx, agentId);
  }

  return {
    watch(events: WorkEvents): void {
      events.consume({ name: 'automation-agents', events: AGENT_EVENTS, handle: onAgent });
      events.consume({
        name: 'automation-accounts',
        events: ['integration.account_expired', 'integration.account_error'],
        handle: (_event, tx) => disconnected(tx),
      });
      events.consume({
        name: 'automation-runs',
        events: RUN_EVENTS,
        // The end of a run is read from the run. If the Core stops here, the boot step reads it.
        handle: ({ name, payload }, tx) =>
          tx.afterCommit(() => {
            watcher.changed(payload.runId);
            if (name === 'run.cancelled') ctx.engine.sweep();
          }),
      });
    },
    /** In the transaction that removes the account, before its id leaves the rows (R4110). */
    accountRemoving(tx: WriteTx, accountId: string): void {
      const rows = select(tx, "trigger_kind = 'event' and event_account_id = ?", accountId);
      for (const row of rows) if (row.enabled === 1) ctx.pause(tx, row, 'integration');
    },
    /** The loss of an account is only a hint (R4110), so its state is compared here and at boot. */
    reconcile(): void {
      ctx.db.write((tx) => {
        orphans(tx);
        disconnected(tx);
      });
    },
  };
}

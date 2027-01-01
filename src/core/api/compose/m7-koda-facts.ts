import type { EventIntakeDeps, KodaEvent, KodaFacts } from '../../work/intake';
import type { eventRuns } from './m7-event-ports';
import type { Kernel } from './types';

interface TaskRow {
  id: string;
  title: string;
  status: string;
  agent: string | null;
  origin_run_id: string | null;
}

/** What a trigger can ask of Koda's own events, and which run they come from (§5.12). */
export function kodaFacts(
  { db }: Pick<Kernel, 'db'>,
  runs: ReturnType<typeof eventRuns>,
): EventIntakeDeps['koda'] {
  const task = db.conn.prepare<[string], TaskRow>(
    `select t.id, t.title, t.status, t.origin_run_id, a.name as agent
       from tasks t left join agents a on a.id = t.assignee_agent_id where t.id = ?`,
  );
  const lastRun = db.conn
    .prepare('select id from runs where task_id = ? order by queued_at desc limit 1')
    .pluck();
  const caller = db.conn.prepare('select run_id from events where id = ?').pluck();
  const state = db.conn.prepare('select name from workflow_states where id = ?').pluck();
  const automation = db.conn.prepare<[string], { name: string; chain_depth: number }>(
    `select a.name, r.chain_depth from automation_runs r
       join automations a on a.id = r.automation_id where r.id = ?`,
  );
  const account = db.conn.prepare<[string], { name: string }>(
    'select name from integration_accounts where id = ?',
  );

  function causeOf(runId: string | null | undefined): KodaFacts['cause'] {
    const run = runId ? runs.get(runId) : undefined;
    return run ? { automationId: run.automationId, chainDepth: run.chainDepth + 1 } : null;
  }

  /** A person who moves a task starts a new chain. An agent or a rule goes on with the old one. */
  function taskCause(event: Extract<KodaEvent, { name: `task.${string}` }>, row: TaskRow) {
    const { actor } = event.payload;
    if (actor.kind === 'user' || actor.kind === 'external') return null;
    // The run that made the call may work on another task, or on none, as an automation does.
    const by = caller.get(event.id) as string | null | undefined;
    if (by) return causeOf(by);
    const latest = lastRun.get(row.id) as string | undefined;
    return causeOf(
      event.name === 'task.created' ? row.origin_run_id : (latest ?? row.origin_run_id),
    );
  }

  return {
    describe(event) {
      switch (event.name) {
        case 'task.created':
        case 'task.status_changed':
        case 'task.assigned': {
          const row = task.get(event.payload.taskId);
          if (!row) return null;
          const from =
            event.name === 'task.status_changed' ? state.get(event.payload.fromStateId) : undefined;
          return {
            item: { kind: 'task', id: row.id },
            title: row.title,
            fields: {
              status: row.status,
              agent: row.agent,
              ...(typeof from === 'string' ? { from } : {}),
            },
            cause: taskCause(event, row),
          };
        }
        case 'run.failed': {
          const row = runs.row(event.payload.runId);
          if (!row) return null;
          return {
            item: { kind: 'run', id: row.id },
            fields: { agent: row.agent },
            cause: causeOf(row.id),
          };
        }
        case 'automation.run_failed': {
          const { automationId, automationRunId, code } = event.payload;
          const row = automation.get(automationRunId);
          if (!row) return null;
          return {
            item: { kind: 'automation-run', id: automationRunId },
            title: row.name,
            fields: { automation: row.name, code },
            cause: { automationId, chainDepth: row.chain_depth + 1 },
          };
        }
        case 'integration.account_expired': {
          const { accountId, integrationId } = event.payload;
          const row = account.get(accountId);
          if (!row) return null;
          return {
            item: { kind: 'account', id: accountId },
            title: row.name,
            fields: { integration: integrationId, account: row.name },
            cause: null,
          };
        }
      }
    },
  };
}

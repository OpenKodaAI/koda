import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { RunState } from '@koda/contracts/entities/session';
import type { WriteTx } from '../../db';
import { handoffOf, type ConversationsModule, type EngineRuns } from '../../engine';
import type { GuardrailsPolicy } from '../../guardrails';
import type { EngineRun, TaskAgents, TaskEngine } from '../../work/task-runs';
import type { Kernel } from './types';

/** The engine and the team as task runs use them (L17 §5.3, L06 §5.3 rule 9). */

interface Row {
  id: string;
  task_id: string | null;
  parent_run_id: string | null;
  agent_id: string;
  conversation_id: string;
  session_id: string;
  status: RunState;
  purpose: string;
  initiating_principal: Principal;
  unattended: number;
  updated_at: number;
}

const RUN = `select id, task_id, parent_run_id, agent_id, conversation_id, session_id, status, purpose,
  initiating_principal, unattended, updated_at from runs`;
/** The work on a task and the question to the lead; what a worker does belongs to its caller. */
const OF_TASK = `task_id = ? and parent_run_id is null`;
const LIVE = `status not in ('completed', 'failed', 'cancelled')`;
const TITLE_MAX = 200;

const toRun = (row: Row): EngineRun => ({
  id: row.id,
  taskId: row.task_id,
  parentRunId: row.parent_run_id,
  agentId: row.agent_id,
  conversationId: row.conversation_id,
  sessionId: row.session_id,
  status: row.status,
  purpose: row.purpose,
  principal: row.initiating_principal,
  unattended: row.unattended === 1,
  at: row.updated_at,
});

export function taskEngine(
  k: Kernel,
  deps: {
    conversations: ConversationsModule['service'];
    runs: EngineRuns;
    taint: GuardrailsPolicy['taint'];
  },
): TaskEngine {
  const { conn } = k.db;
  const { runs, conversations } = deps;
  const byId = conn.prepare(`${RUN} where id = ?`);
  const live = conn.prepare(`${RUN} where ${OF_TASK} and ${LIVE} order by queued_at, rowid`);
  const routing = conn.prepare(
    `${RUN} where ${OF_TASK} and purpose = 'routing' order by queued_at desc, rowid desc limit 1`,
  );
  const started = conn
    .prepare(
      `select count(*) from runs where instruction_source = 'agent' and parent_run_id is null
          and task_id in (select value from json_each(?))`,
    )
    .pluck();
  const target = conn.prepare('select host_id from tasks where id = ?').pluck();
  const usable = conn.prepare(
    "select 1 from conversations where id = ? and deleted_at is null and status <> 'archived'",
  );
  const said = conn
    .prepare(
      `select text from messages where run_id = ? and author_kind = 'agent' and status = 'complete'
          and trim(text) <> '' order by ord desc limit 1`,
    )
    .pluck();
  return {
    start: (tx, input) => runs.work.start(tx, input),
    stop: (tx: WriteTx, runId, principal) => void runs.stopIn(tx, runId, principal),
    open: (tx, { taskId, agentId, title }) =>
      conversations.create(
        {
          kind: 'dm',
          agentIds: [agentId],
          title: title.slice(0, TITLE_MAX),
          taskId: taskId as Id<'tsk'>,
          hostId: target.get(taskId) as string | null | undefined,
          origin: 'task',
        },
        tx,
      ).id,
    usable: (id) => usable.get(id) !== undefined,
    run(id) {
      const row = byId.get(id) as Row | undefined;
      return row && toRun(row);
    },
    live: (taskId) => (live.all(taskId) as Row[]).map(toRun),
    lastRouting(taskId) {
      const row = routing.get(taskId) as Row | undefined;
      return row && toRun(row);
    },
    systemStarts: (taskIds) => started.get(JSON.stringify(taskIds)) as number,
    handoff: (sessionId) => handoffOf(k.db, sessionId),
    tainted: (sessionId) => deps.taint.state(sessionId) !== 'clean',
    said: (runId) => (said.get(runId) as string | undefined)?.trim().split('\n')[0]?.trim() ?? '',
  };
}

export function taskAgents(k: Kernel, leadId: () => string | null): TaskAgents {
  const works = "state in ('active', 'paused')";
  const team = k.db.conn.prepare(
    `select id, name, role from agents where ${works} order by sort_key, id`,
  );
  const one = k.db.conn.prepare(`select 1 from agents where id = ? and ${works}`);
  return {
    team: () => team.all() as { id: string; name: string; role: string }[],
    works: (id) => one.get(id) !== undefined,
    leadId,
  };
}

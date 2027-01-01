import type { WriteTx } from '../../src/core/db';
import type { Kernel } from '../../src/core/api/compose/types';

/** The copy of a run of a host and of its session (L24b §5.28 step 4), as far as others read it. */

export interface Mirror {
  runId: string;
  sessionId: string;
  conversationId: string;
  agentId: string;
  status: string;
  automationId: string | null;
  text: string;
  at: number;
  parentRunId?: string;
  rootRunId?: string;
  mode?: 'plan' | 'ask' | 'auto-edit' | 'full-access';
}

export function mirrorRun(k: Kernel, tx: WriteTx, run: Mirror): void {
  const add = (sql: string, ...values: unknown[]) => tx.conn.prepare(sql).run(...values);
  const { runId, sessionId, conversationId, agentId, status, at } = run;
  if (tx.conn.prepare('select 1 from runs where id = ?').get(runId)) return;
  add(
    `insert into conversations
       (id, kind, title, lead_agent_id, automation_id, hidden, created_at, updated_at)
     values (?, 'session', 'x', ?, ?, 1, ?, ?) on conflict do nothing`,
    conversationId,
    agentId,
    run.automationId,
    at,
    at,
  );
  const ended = ['completed', 'failed', 'cancelled'].includes(status);
  const active = ended ? 'closed' : 'active';
  add(
    `insert into sessions (id, conversation_id, opened_reason, seed, status, host_id, mirror_of,
       created_at)
     values (?, ?, 'new', 'empty', ?, 'hst_01KDVDNA0047C4FEZDQK8YZGKW', ?, ?)`,
    sessionId,
    conversationId,
    active,
    sessionId,
    at,
  );
  add(
    `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
       initiating_principal, unattended, queue_ord, runtime, model_id, provider_connection_id,
       effort, permission_mode, host_id, parent_run_id, root_run_id, depth, queued_at, started_at,
       ended_at, updated_at)
     select ?, ?, ?, a.id, ?, ?, 'system', 1, 1, 'native', a.model_id, coalesce(a.provider_id, 'p'),
       'low', ?, 'hst_01KDVDNA0047C4FEZDQK8YZGKW', ?, ?, ?, ?, ?, ?, ?
       from agents a where a.id = ?`,
    runId,
    sessionId,
    conversationId,
    status,
    run.parentRunId ? 'delegate' : 'automation',
    run.mode ?? 'auto-edit',
    run.parentRunId ?? null,
    run.rootRunId ?? runId,
    run.parentRunId ? 1 : 0,
    at,
    at,
    ended ? at : null,
    at,
    agentId,
  );
  add(
    `insert into messages (id, conversation_id, session_id, ord, run_id, author_kind,
       author_agent_id, status, blocks, text, first_seq, last_seq, created_at, updated_at)
     values (?, ?, ?, (select count(*) from messages where conversation_id = ?), ?, 'agent', ?, ?, ?,
       ?, 0, 0, ?, ?)`,
    k.ids.next('msg'),
    conversationId,
    sessionId,
    conversationId,
    runId,
    agentId,
    ended ? 'complete' : 'streaming',
    JSON.stringify(run.text ? [{ type: 'text', markdown: run.text }] : []),
    run.text,
    at,
    at,
  );
}

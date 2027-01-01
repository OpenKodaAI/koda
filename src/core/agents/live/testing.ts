import type { RunLiveFacts } from '@koda/contracts/entities/session';
import type { Db } from '../../db';
import type { AgentContextUsage, FinishedTools, RunFactsSource } from './ports';

/**
 * Test-only fakes and seeders of the live-facts module: S's `LiveFacts` as a table of run facts
 * the test edits, and the rows the activity consumer reads. Reached only from `*.test.ts`.
 */

export const tid = (prefix: string, n: number): string =>
  `${prefix}_${String(n).padStart(26, '0')}`;
export const AGENT = tid('agt', 1) as `agt_${string}`;
export const AGENT_2 = tid('agt', 2) as `agt_${string}`;
export const CONVERSATION = tid('cnv', 1);
export const SESSION = tid('ses', 1);

/** Agents `agt_1` (and `agt_2` when asked), conversation `cnv_1` titled "Plan", session `ses_1`. */
export function seedBase(db: Db, agents: 1 | 2 = 1): void {
  db.write((tx) => {
    const insert = tx.conn.prepare(
      `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
       values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', ?, 0, 0)`,
    );
    insert.run(AGENT, 'Ada', 'ada', 1);
    if (agents === 2) insert.run(AGENT_2, 'Bo', 'bo', 2);
    tx.conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values (?, 'dm', 'Plan', ?, 0, 0)`,
      )
      .run(CONVERSATION, AGENT);
    tx.conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values (?, ?, 'new', 'empty', 0)`,
      )
      .run(SESSION, CONVERSATION);
  });
}

let ord = 0;

/** A `runs` row (the facts a test serves are separate: see `fakeFacts`). */
export function seedRun(
  db: Db,
  runId: string,
  over: { agentId?: string; status?: string; startedAt?: number | null } = {},
): void {
  ord += 1;
  db.write((tx) => {
    tx.conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, status, trigger,
           initiating_principal, queue_ord, runtime, model_id, provider_connection_id, effort,
           permission_mode, root_run_id, started_at, queued_at, updated_at)
         values (?, ?, ?, ?, ?, 'user', 'local-desktop', ?, 'native', 'prv_1:m', 'prv_1', 'medium',
           'ask', ?, ?, 0, 0)`,
      )
      .run(
        runId,
        SESSION,
        CONVERSATION,
        over.agentId ?? AGENT,
        over.status ?? 'running',
        ord,
        runId,
        over.startedAt ?? null,
      );
  });
}

export function fact(over: Partial<RunLiveFacts> & { runId: string }): RunLiveFacts {
  return {
    conversationId: CONVERSATION as RunLiveFacts['conversationId'],
    state: 'running',
    openStep: null,
    streamingText: false,
    hasUnknownStep: false,
    request: null,
    activity: null,
    endedAt: null,
    ...over,
  } as RunLiveFacts;
}

/** S's `LiveFacts` over a map the test edits. */
export function fakeFacts() {
  const byAgent = new Map<string, RunLiveFacts[]>();
  const port: RunFactsSource & { set(agentId: string, facts: RunLiveFacts[]): void } = {
    set: (agentId, facts) => void byAgent.set(agentId, facts),
    forAgent: (agentId) => byAgent.get(agentId) ?? [],
  };
  return port;
}

export function fakeContext(): AgentContextUsage {
  return { forAgent: () => null };
}

/** L06's `SessionEventsRead` over a map of finished calls per run. */
export function fakeTools() {
  const byRun = new Map<string, ReturnType<FinishedTools['toolFinished']>>();
  const port: FinishedTools & {
    set(runId: string, calls: ReturnType<FinishedTools['toolFinished']>): void;
  } = {
    set: (runId, calls) => void byRun.set(runId, calls),
    toolFinished: (runId) => byRun.get(runId) ?? [],
  };
  return port;
}

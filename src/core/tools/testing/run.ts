import { SESSION_EVENT_PAYLOADS } from '@koda/contracts/entities/session-events';
import type { ChangeFeed, Db } from '../../db';
import type { FakeClock, IdGenerator } from '../../kernel';
import type { ToolSessionLog } from '../ports';

/** Test-only (imported by `*.test.ts` and the harness): the seeded run and the fake session log. */

export interface TestDb {
  db: Db;
  feed: ChangeFeed;
  clock: FakeClock;
  ids: IdGenerator;
  dir: string;
}

export interface Seeded {
  agentId: string;
  conversationId: string;
  sessionId: string;
  runId: string;
}

/** An agent, a DM, a session and a running run (the FKs every tool call needs). */
export function seedRun(t: TestDb): Seeded {
  const agentId = t.ids.next('agt');
  const conversationId = t.ids.next('cnv');
  const sessionId = t.ids.next('ses');
  const runId = t.ids.next('run');
  t.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at)
         values (?, 'Ada', ?, 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run(agentId, `ada-${agentId}`);
    conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values (?, 'dm', 'Ada', ?, 0, 0)`,
      )
      .run(conversationId, agentId);
    conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values (?, ?, 'new', 'empty', 0)`,
      )
      .run(sessionId, conversationId);
    conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal,
           queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode,
           root_run_id, status, queued_at, updated_at)
         values (?, ?, ?, ?, 'user', 'local-desktop', 1, 'native', 'prv_1:m', 'prv_1', 'medium',
           'ask', ?, 'running', 0, 0)`,
      )
      .run(runId, sessionId, conversationId, agentId, runId);
  });
  return { agentId, conversationId, sessionId, runId };
}

export interface LoggedEvent {
  sessionId: string;
  type: string;
  stepId: string | null;
  payload: Record<string, unknown>;
}

/** S: writes `steps` and `session_events` rows; payloads must match the contract catalogue. */
export function fakeSessionLog(t: TestDb) {
  const outputs: { stepId: string; text: string }[] = [];
  const log: ToolSessionLog = {
    openToolStep(tx, step) {
      const ord = Number(
        tx.conn
          .prepare('select coalesce(max(ord) + 1, 0) from steps where run_id = ?')
          .pluck()
          .get(step.runId),
      );
      tx.conn
        .prepare(
          `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
           values (?, ?, ?, ?, 'tool', 'pending', ?)`,
        )
        .run(step.stepId, step.runId, step.sessionId, ord, t.clock.now());
    },
    setStepStatus(tx, stepId, status, endedAt) {
      tx.conn
        .prepare('update steps set status = ?, ended_at = ? where id = ?')
        .run(status, endedAt, stepId);
    },
    append(tx, e) {
      const payload = SESSION_EVENT_PAYLOADS[e.type].parse(e.payload);
      const seq = Number(
        tx.conn
          .prepare('select coalesce(max(seq), 0) + 1 from session_events where session_id = ?')
          .pluck()
          .get(e.sessionId),
      );
      tx.conn
        .prepare(
          `insert into session_events (session_id, seq, type, v, at, principal, run_id, step_id,
             payload) values (?, ?, ?, 1, ?, 'agent', ?, ?, ?)`,
        )
        .run(e.sessionId, seq, e.type, t.clock.now(), e.runId, e.stepId, JSON.stringify(payload));
    },
    publishOutput(_sessionId, stepId, text) {
      outputs.push({ stepId, text });
    },
  };
  const events = (sessionId: string): LoggedEvent[] =>
    (
      t.db.conn
        .prepare(
          'select session_id, type, step_id, payload from session_events where session_id = ? order by seq',
        )
        .all(sessionId) as {
        session_id: string;
        type: string;
        step_id: string | null;
        payload: string;
      }[]
    ).map((r) => ({
      sessionId: r.session_id,
      type: r.type,
      stepId: r.step_id,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
    }));
  return { log, outputs, events };
}

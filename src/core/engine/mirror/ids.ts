import type { MirroredEvent } from '@koda/contracts/link/hostlink-runs';
import type { WriteTx } from '../../db';
import { cardsOf, computersOf } from './cards';
import type { MirrorPage } from './ports';
import { Refused } from './refused';

/**
 * Every id that an event of a host writes under or names (L24b §5.27). A host that lies could send
 * a valid event with the id of a row of this desktop, so an id is new here or already of a mirror
 * of that host. The ids of blobs are the digests of their bytes and need no check.
 */

/** The run of the row with that id. An empty text is a row without a run, so this desktop's. */
const RUN_OF: Readonly<Record<string, string>> = {
  stepId: 'select run_id from steps where id = ?',
  idempotencyKey: 'select run_id from steps where id = ?',
  approvalId: "select coalesce(run_id, '') from approvals where id = ?",
  checkpointId: 'select run_id from checkpoints where id = ?',
  compactionId: "select coalesce(run_id, '') from compactions where id = ?",
  computerSessionId: 'select run_id from computer_sessions where id = ?',
  usageEventId: "select coalesce(run_id, '') from usage_events where id = ?",
  requestId: `select run_id from agent_inputs where id = @id union all
    select coalesce(run_id, '') from mcp_elicitations where id = @id union all
    select coalesce(run_id, '') from secure_forms where id = @id`,
};

export function createIdCheck(tx: WriteTx, page: MirrorPage) {
  const { sessionId, hostId } = page;
  const own = tx.conn.prepare(
    `select 1 from runs r join sessions s on s.id = r.session_id
      where r.id = ? and s.host_id = ? and s.sync_state is not null`,
  );
  const message = tx.conn.prepare(
    `select m.session_id, s.host_id = ? and s.sync_state is not null as here
       from messages m join sessions s on s.id = m.session_id where m.id = ?`,
  );
  const artifact = tx.conn.prepare('select host_id, agent_id from artifacts where id = ?');
  const agentOf = tx.conn.prepare('select agent_id from runs where id = ?').pluck();
  const place = tx.conn.prepare('select 1 from messages where id = ? and conversation_id = ?');
  const conversationId = tx.conn
    .prepare('select conversation_id from sessions where id = ?')
    .pluck()
    .get(sessionId) as string;
  const known = new Set<string>();

  const run = (id: string) => {
    if (known.has(id)) return;
    if (!own.get(id, hostId)) throw new Refused('foreign_id', id);
    known.add(id);
  };

  /** A message that the event changes is in this session. */
  const held = (id: string) => {
    const found = message.get(hostId, id) as { session_id: string; here: number } | undefined;
    if (found && found.here !== 1) throw new Refused('foreign_id', id);
    if (found?.session_id !== sessionId) throw new Refused('invalid_page', id);
  };

  const named = (id: string) => {
    const found = message.get(hostId, id) as { here: number } | undefined;
    if (found && found.here !== 1) throw new Refused('foreign_id', id);
  };

  const fresh = (id: string) => {
    const found = message.get(hostId, id) as { here: number } | undefined;
    if (found) throw new Refused(found.here === 1 ? 'invalid_page' : 'foreign_id', id);
  };

  const row = (field: string, id: string) => {
    const sql = RUN_OF[field];
    if (!sql) return;
    const statement = tx.conn.prepare(sql).pluck();
    const owner = (sql.includes('@id') ? statement.get({ id }) : statement.get(id)) as
      string | undefined;
    if (owner !== undefined && !own.get(owner, hostId)) throw new Refused('foreign_id', id);
  };

  /** An agent of the host shows its own files, from any session that it had there (R4909). */
  const card = (id: string, agentId: string, runId: string | null) => {
    if (runId === null || agentOf.get(runId) !== agentId) throw new Refused('foreign_id', agentId);
    const found = artifact.get(id) as { host_id: string | null; agent_id: string } | undefined;
    if (found && (found.host_id !== hostId || found.agent_id !== agentId))
      throw new Refused('foreign_id', id);
  };

  return {
    /** Whether a reference to a message has a place in this conversation. */
    inConversation: (id: string) => place.get(id, conversationId) !== undefined,
    check(event: MirroredEvent, payload: Record<string, unknown>) {
      if (event.runId) run(event.runId);
      const delivered = payload['deliveredBy'] as { runId: string } | undefined;
      if (delivered) run(delivered.runId);
      for (const [field, value] of Object.entries(payload)) {
        if (typeof value !== 'string') continue;
        if (field === 'runId' || field === 'afterRunId') run(value);
        else if (field === 'inputMessageId') named(value);
        else row(field, value);
      }
      const { messageId, byMessageId } = payload;
      if (typeof messageId === 'string') {
        if (event.type === 'message.created') fresh(messageId);
        else held(messageId);
      }
      if (typeof byMessageId === 'string') held(byMessageId);
      for (const { artifactId, agentId } of cardsOf(payload))
        card(artifactId, agentId, event.runId);
      for (const { computerSessionId, agentId } of computersOf(payload)) {
        if (event.runId === null || agentOf.get(event.runId) !== agentId)
          throw new Refused('foreign_id', agentId);
        row('computerSessionId', computerSessionId);
      }
    },
  };
}

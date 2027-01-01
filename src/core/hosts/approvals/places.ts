import type { Approval } from '@koda/contracts/entities/approval';
import type { Db } from '../../db';
import type { ApprovalCards } from './ports';

/**
 * Where an approval of a host belongs (L24b §5.27 rule 3). A host that lies could send one with the
 * name of an approval or a run of this desktop. The conversation and the agent are read here.
 */
type Place = Parameters<ApprovalCards['create']>[2];

export function createPlaces(db: Db) {
  const owner = db.conn.prepare(
    `select h.host_id, h.run_id from approvals a left join host_approvals h on h.approval_id = a.id
      where a.id = ?`,
  );
  const run = db.conn.prepare(
    `select h.host_id as hostId from runs r left join host_runs h on h.run_id = r.id where r.id = ?`,
  );
  const place = db.conn.prepare(
    `select h.host_id as hostId, r.id as runId, r.session_id as sessionId,
       r.conversation_id as conversationId, r.agent_id as agentId
       from host_runs h join runs r on r.id = h.run_id join sessions s on s.id = r.session_id
      where h.run_id = ? and h.host_id = ? and h.state in ('accepted', 'ended') and s.sync_state <> 'detached'`,
  );
  const device = db.conn.prepare('select 1 from remote_devices where id = ? and host_id = ?');
  const message = db.conn.prepare('select 1 from messages where id = ? and session_id = ?');
  const call = db.conn.prepare('select 1 from tool_calls where step_id = ? and run_id = ?');

  return {
    /** One that a person paired with this host. It knows the names of other ones too (R5324). */
    isDevice: (hostId: string, id: string) => device.get(id, hostId) !== undefined,
    /**
     * False for one that names a row of this desktop or of another host. A run that is unknown
     * everywhere is left over from a conversation that is gone, and its approval is left out.
     */
    allowed(hostId: string, { id, runId }: Approval): boolean {
      if (runId === null) return false;
      const there = owner.get(id) as { host_id: string | null; run_id: string | null } | undefined;
      if (there && (there.host_id !== hostId || there.run_id !== runId)) return false;
      const found = run.get(runId) as { hostId: string | null } | undefined;
      return !found || found.hostId === hostId;
    },
    of(hostId: string, { runId, messageId, stepId }: Approval): Place | undefined {
      const found = place.get(runId, hostId) as Omit<Place, 'messageId' | 'stepId'> | undefined;
      if (!found) return undefined;
      const { sessionId } = found;
      return {
        ...found,
        messageId: messageId && message.get(messageId, sessionId) ? messageId : null,
        stepId: stepId && call.get(stepId, found.runId) ? stepId : null,
      };
    },
  };
}

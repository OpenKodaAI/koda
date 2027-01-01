import type { WriteTx } from '../../db';

export function activeCodingSession(
  db: Pick<WriteTx, 'conn'>,
  worktreeId: string,
  agentId: string | null = null,
) {
  return db.conn
    .prepare(
      `select c.id as id, c.lead_agent_id as agentId from conversations c join sessions s on c.active_session_id=s.id
      join agents a on a.id=c.lead_agent_id and a.state='active'
      where s.conversation_id=c.id and c.worktree_id=? and (? is null or c.lead_agent_id=?) and c.kind='session' and s.status='active'
        and c.status='active' and c.hidden=0 and c.deleted_at is null and c.external_thread_key is null
        and c.origin<>'import' order by s.created_at desc,s.id desc limit 1`,
    )
    .get(worktreeId, agentId, agentId) as { id: string; agentId: string } | undefined;
}

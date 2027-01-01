import type { Db } from '../../db';

/**
 * When an agent wrote each of its messages since then (L10 §5.6.3). Its replies and what it wrote into
 * other chats count. A copy in a fork and an imported history are not new messages of the agent.
 */
export const writtenBy = ({ conn }: Pick<Db, 'conn'>, agentId: string, since: number): number[] =>
  conn
    .prepare<[string, number], number>(
      `select created_at from messages
        where author_agent_id = ? and created_at >= ? and copied_from_id is null
          and status in ('complete', 'stopped', 'failed')`,
    )
    .pluck()
    .all(agentId, since);

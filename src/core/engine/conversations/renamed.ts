import type { WriteTx } from '../../db';
import type { ConversationsContext } from './context';
import { CONVERSATION_COLUMNS, type ConversationRow } from './rows';
import { applyChange, type Column, type Value } from './update';

/**
 * The DM of an agent has the name of the agent as its title (L06 §2.1), so it gets the new one with
 * it. A title that a person wrote stays, and so does the one of a fork or of the DM of a task.
 */
export function agentRenamed(
  ctx: ConversationsContext,
  tx: WriteTx,
  agent: { id: string; from: string; to: string },
): void {
  const rows = tx.conn
    .prepare<[string, string], ConversationRow>(
      `select ${CONVERSATION_COLUMNS} from conversations
        where kind = 'dm' and lead_agent_id = ? and title_source = 'derived' and title = ?
          and task_id is null and deleted_at is null`,
    )
    .all(agent.id, agent.from);
  for (const row of rows)
    applyChange(ctx, tx, row, new Map<Column, Value>([['title', agent.to]]), ['title']);
}

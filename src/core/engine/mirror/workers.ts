import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { WORKER_LIMITS } from '@koda/contracts/entities/workers';
import type { WriteTx } from '../../db';
import { cut } from '../channels/worker-rows';

/**
 * The cards of workers in the log of a host (L24b §5.32). A card opens a conversation and stops a
 * run of this desktop, so both come from the rows here. The host only says what the card shows.
 */

interface Known {
  conversation: string | null;
  /** Nobody here knew what it was asked for. */
  unnamed: 0 | 1;
}

export function ownWorkers(
  tx: WriteTx,
  { hostId, sessionId }: { hostId: string; sessionId: string },
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const row = tx.conn.prepare(
    `select w.worker_conversation_id as conversation,
       w.agent_id is null and w.instruction = '' as unnamed
       from workers w join runs p on p.id = w.parent_run_id join host_runs h on h.run_id = w.run_id
      where w.worker_id = ? and h.host_id = ? and p.session_id = ?`,
  );
  const own = (block: MessageBlockEntity): MessageBlockEntity => {
    if (block.type !== 'worker') return block;
    const { workerId, workerConversationId: _theirs, conversationId: _also, ...shown } = block;
    const known = workerId
      ? (row.get(workerId, hostId, sessionId) as Known | undefined)
      : undefined;
    if (!workerId || !known?.conversation) return shown;
    const { conversation } = known;
    const name = cut(shown.name.trim(), WORKER_LIMITS.nameMax);
    if (known.unnamed && name) {
      tx.conn.prepare('update workers set name = ? where worker_id = ?').run(name, workerId);
      tx.conn.prepare('update conversations set title = ? where id = ?').run(name, conversation);
    }
    return { ...shown, workerId, workerConversationId: conversation, conversationId: conversation };
  };
  const { blocks, block } = payload as {
    blocks?: MessageBlockEntity[];
    block?: MessageBlockEntity;
  };
  return {
    ...payload,
    ...(blocks ? { blocks: blocks.map(own) } : {}),
    ...(block ? { block: own(block) } : {}),
  };
}

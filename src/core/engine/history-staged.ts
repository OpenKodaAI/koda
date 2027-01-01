import { isId } from '@koda/contracts/ids';
import type { WriteTx } from '../db';
import { invalidHistory } from './history-data';
import type { HistoryFile, HistoryIndex } from './history-index';
import type { StagedHistory } from './history-ports';
import {
  closeSession,
  insertConversation,
  mapped,
  openSession,
  parentOf,
  writeMessage,
  type Session,
  type Taint,
} from './history-rows';
import type { EngineCtx } from './runs/context';

/** An import that never came to its end: hidden since the moment it was made, and of no agent. */
const UNPUBLISHED = `origin='import' and lead_agent_id is null and deleted_at=created_at`;

/**
 * A long history in short transactions (R5503). A step continues after the last message that is
 * committed. After an error the import is over, so the place in it is never behind the rows.
 */
export function stagedImport(
  ctx: EngineCtx,
  taint: Taint,
  agentId: string,
  index: HistoryIndex,
  files: HistoryFile,
  copied: ReadonlySet<string>,
): StagedHistory {
  if (!isId('agt', agentId)) invalidHistory();
  const author = agentId;
  const written: string[] = [];
  let at = 0;
  let sessions: Session[] | undefined;
  let after: number | undefined;

  function step(tx: WriteTx, over: () => boolean) {
    const conversation = index.conversations[at];
    if (!conversation) return;
    const id = mapped(index, 'cnv', conversation.id);
    if (!sessions) {
      insertConversation(ctx, tx, index, null, conversation);
      written.push(id);
      sessions = [...index.sessions(conversation)];
    }
    const left = sessions;
    files(at, (read) => {
      for (let session = left[0]; session; session = left[0]) {
        if (after === undefined) openSession(ctx, tx, index, id, session);
        after ??= 0;
        for (const { row, message } of index.messages(
          conversation,
          session.id,
          read,
          copied,
          after,
        )) {
          writeMessage(ctx, tx, index, author, message);
          after = row;
          if (over()) return;
        }
        closeSession(ctx, tx, index, taint, session);
        after = undefined;
        left.shift();
        if (over()) return;
      }
    });
    if (left.length) return;
    sessions = undefined;
    at += 1;
  }

  return {
    write(tx, over) {
      do step(tx, over);
      while (at < index.conversations.length && !over());
      return at < index.conversations.length;
    },
    publish(tx) {
      if (at < index.conversations.length) invalidHistory();
      const show = tx.conn.prepare(
        `update conversations set lead_agent_id=?,parent_conversation_id=?,deleted_at=null,updated_at=?
       where id=? and ${UNPUBLISHED}`,
      );
      for (const conversation of index.conversations) {
        const id = mapped(index, 'cnv', conversation.id);
        const parent = parentOf(index, conversation, id) ?? null;
        if (show.run(agentId, parent, ctx.clock.now(), id).changes !== 1) invalidHistory();
        ctx.record(tx, 'conversation.created', { conversationId: id, kind: 'session' }, 'system', {
          kind: 'conversation',
          id,
        });
        ctx.touch(tx, id, agentId);
      }
    },
    discard: () => remove(ctx, written),
  };
}

function remove(ctx: EngineCtx, ids: readonly string[]) {
  const { conn } = ctx.db;
  const messages = conn
    .prepare(
      `select id from messages where conversation_id=(select id from conversations where id=? and ${UNPUBLISHED})`,
    )
    .pluck();
  const gone = conn.prepare(`delete from conversations where id=? and ${UNPUBLISHED}`);
  for (const id of ids)
    ctx.db.write((tx) => {
      // The files go first: they are found by rows that end with the conversation.
      for (const it of messages.all(id)) ctx.attachments?.release?.(tx, String(it));
      gone.run(id);
    });
}

/** At the start, when no import can be running. */
export function discardUnpublished(ctx: EngineCtx): number {
  const ids = ctx.db.conn
    .prepare(`select id from conversations where ${UNPUBLISHED}`)
    .pluck()
    .all() as string[];
  remove(ctx, ids);
  return ids.length;
}

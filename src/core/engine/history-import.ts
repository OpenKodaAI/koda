import { isId } from '@koda/contracts/ids';
import type { WriteTx } from '../db';
import type { EngineCtx } from './runs/context';
import type { HistoryImport, HistoryTransfer } from './history-ports';
import { prepareHistory, invalidHistory, type PreparedHistory } from './history-data';
import { createHistoryIndex } from './history-index';
import {
  closeSession,
  insertConversation,
  mapped,
  openSession,
  parentOf,
  writeMessage,
  type Remap,
  type Row,
  type Taint,
} from './history-rows';
import { discardUnpublished, stagedImport } from './history-staged';

function allocate(
  ctx: EngineCtx,
  histories: readonly PreparedHistory[],
  preallocated?: ReadonlyMap<string, string>,
) {
  const map = new Map(preallocated);
  const seen = new Set<string>();
  function assign(prefix: 'cnv' | 'ses' | 'msg', old: string) {
    if (seen.has(old)) invalidHistory();
    seen.add(old);
    const id = map.get(old) ?? ctx.ids.next(prefix);
    if (!isId(prefix, id) || old === id) invalidHistory();
    map.set(old, id);
  }
  for (const history of histories) {
    assign('cnv', history.conversation.id);
    for (const { id } of history.sessions) assign('ses', id);
    for (const { id } of history.messages) assign('msg', id);
  }
  return map;
}

function bySession(messages: Row[]) {
  const rows = new Map<string, Row[]>();
  for (const message of messages) {
    const group = rows.get(message.sessionId) ?? [];
    group.push(message);
    rows.set(message.sessionId, group);
  }
  return rows;
}

function replay(
  ctx: EngineCtx,
  tx: WriteTx,
  ids: Remap,
  taint: Taint,
  agentId: string,
  h: PreparedHistory,
) {
  if (!isId('agt', agentId)) invalidHistory();
  const conversationId = mapped(ids, 'cnv', h.conversation.id);
  const parent = parentOf(ids, h.conversation, conversationId);
  if (parent)
    tx.conn
      .prepare('update conversations set parent_conversation_id=? where id=?')
      .run(parent, conversationId);
  const rows = bySession(h.messages);
  for (const session of h.sessions) {
    openSession(ctx, tx, ids, conversationId, session);
    for (const message of rows.get(session.id) ?? []) writeMessage(ctx, tx, ids, agentId, message);
    closeSession(ctx, tx, ids, taint, session);
  }
  ctx.touch(tx, conversationId, agentId);
  return { conversationId };
}

export function createHistoryImporter(ctx: EngineCtx, taint: Taint): HistoryTransfer {
  function batch(
    tx: WriteTx,
    agentId: string,
    source: readonly unknown[],
    copiedBlobs: ReadonlySet<string>,
    preallocated?: HistoryImport['ids'],
  ) {
    const histories = source.map((raw) => prepareHistory(raw));
    for (const history of histories) {
      if (history.blobIds.some((id) => !copiedBlobs.has(id))) invalidHistory();
      // A conversation archived before its first turn must still have a closed read cursor.
      if (!history.sessions.length) history.sessions.push({ id: ctx.ids.next('ses') });
    }
    const ids = allocate(ctx, histories, preallocated);
    for (const history of histories)
      insertConversation(ctx, tx, ids, agentId, history.conversation);
    return histories.map((h) => replay(ctx, tx, ids, taint, agentId, h));
  }
  return {
    prepareHistory,
    index: () => createHistoryIndex(ctx.ids),
    importStaged: (agentId, index, files, copied) =>
      stagedImport(ctx, taint, agentId, index, files, copied),
    discardUnpublished: () => discardUnpublished(ctx),
    importHistory(tx, input) {
      return batch(tx, input.agentId, [input], input.copiedBlobs, input.ids)[0] ?? invalidHistory();
    },
    importBatch(tx, agentId, histories, copiedBlobs) {
      batch(tx, agentId, histories, copiedBlobs);
    },
  };
}

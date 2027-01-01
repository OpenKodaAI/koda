import { ReactionSchema } from '@koda/contracts/entities/message';
import type { Principal } from '@koda/contracts/principal';
import { principalKind } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { deleteOnHost } from '../mirror/commands';
import { requireConversation } from '../sessions/maintenance';
import { reactionsOf, requireMessage } from './rows';

/**
 * Message features of L06 §5.16: reactions (one per `(message, emoji, actor)`, ≤ 20 distinct
 * emoji) and deletion with the log scrub of §5.16.1. In-conversation search is `search.ts`.
 */

export const MAX_EMOJI = 20;

/** The reaction actor of a principal: a person is `user`, an agent its `agt_` id. */
export function actorOf(principal: Principal): string {
  return principalKind(principal) === 'agent' ? principal.slice('agent:'.length) : 'user';
}

export function react(
  ctx: EngineCtx,
  input: { messageId: string; emoji: string; on: boolean },
  actor: string,
) {
  return ctx.db.write((tx) => {
    const row = requireMessage(tx, input.messageId);
    if (requireConversation(tx, row.conversation_id).origin === 'import')
      throw new KodaError('conversation.read_only');
    if (row.status === 'deleted') {
      throw new KodaError('message.not_found', { params: { id: input.messageId } });
    }
    const exists =
      tx.conn
        .prepare('select 1 from message_reactions where message_id = ? and emoji = ? and actor = ?')
        .get(input.messageId, input.emoji, actor) !== undefined;
    if (exists !== input.on) {
      if (input.on) {
        const distinct = tx.conn
          .prepare(
            `select count(distinct emoji) from message_reactions
              where message_id = ? and emoji <> ?`,
          )
          .pluck()
          .get(input.messageId, input.emoji) as number;
        if (distinct >= MAX_EMOJI) {
          throw new KodaError('rpc.invalid_input', { params: { field: 'emoji', max: MAX_EMOJI } });
        }
      }
      ctx.log.append(tx, row.session_id, {
        type: 'reaction.set',
        principal: actor === 'user' ? 'local-desktop' : `agent:${actor}`,
        messageId: input.messageId,
        payload: { messageId: input.messageId, emoji: input.emoji, actor, on: input.on },
      });
    }
    const value = (reactionsOf(tx, [input.messageId]).get(input.messageId) ?? []).map((r) =>
      ReactionSchema.parse(r),
    );
    return { value, changeSeq: ctx.touch(tx, row.conversation_id) };
  });
}

/** §5.16.1: scrub the log, release refs, append `message.deleted`; a queued run of it is cancelled. */
export function deleteMessage(
  ctx: EngineCtx,
  messageId: string,
  principal: Principal,
  cancelQueuedRun: (
    runId: string,
    tx: Parameters<Parameters<EngineCtx['db']['write']>[0]>[0],
  ) => void,
) {
  const there = deleteOnHost(ctx, messageId, principal);
  if (there) return there;
  return ctx.db.write((tx) => {
    const row = requireMessage(tx, messageId);
    if (ctx.maintenance.has(row.conversation_id)) throw new KodaError('conversation.busy');
    if (requireConversation(tx, row.conversation_id).origin === 'import')
      throw new KodaError('conversation.read_only');
    if (row.status === 'streaming' || row.author_kind === 'system' || row.status === 'deleted') {
      throw new KodaError('message.not_deletable', { params: { id: messageId } });
    }
    if (row.author_kind === 'user') {
      const queued = tx.conn
        .prepare("select id from runs where input_message_id = ? and status = 'queued'")
        .pluck()
        .all(messageId) as string[];
      for (const runId of queued) cancelQueuedRun(runId, tx);
    }
    ctx.log.scrubMessage(tx, messageId);
    ctx.attachments?.release?.(tx, messageId);
    tx.conn
      .prepare("delete from blob_refs where owner_kind = 'message' and owner_id = ?")
      .run(messageId);
    ctx.log.append(tx, row.session_id, {
      type: 'message.deleted',
      principal,
      messageId,
      payload: { messageId },
    });
    ctx.record(
      tx,
      'message.deleted',
      { messageId, conversationId: row.conversation_id },
      principal,
      { kind: 'message', id: messageId },
    );
    tx.conn.prepare('update conversations set rev = rev + 1 where id = ?').run(row.conversation_id);
    return { value: { ok: true as const }, changeSeq: ctx.touch(tx, row.conversation_id) };
  });
}

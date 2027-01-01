import { MessageSchema, type MessageEntity } from '@koda/contracts/entities/message';
import {
  SessionPendingItemSchema,
  type SessionStreamItem,
} from '@koda/contracts/entities/session-events';
import type { WriteTx } from '../../db';
import { blobUrl } from '@koda/contracts/entities/storage';
import { toIso } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { activeSession, readSession } from '../sessions/sessions';
import { transcriptSessions } from '../sessions/transcript';
import type { PendingInput } from './ports';
import { readMirror } from './rows';

/** The most that one item names. More than that never waits: a session holds 20 runs. */
const SHOWN = 100;
const HIDDEN = 1_000;

function toMessage(input: PendingInput, conversationId: string, sessionId: string): MessageEntity {
  const { messageId, author, blocks, attachments, replyToId } = input.input;
  return MessageSchema.parse({
    id: messageId,
    conversationId,
    sessionId,
    author: { kind: author },
    createdAt: toIso(input.sentAt),
    blocks,
    ...(attachments.length
      ? {
          attachments: attachments.map(({ waveform: _peaks, ...file }) => ({
            ...file,
            url: blobUrl(file.blobId, file.mime.startsWith('image/') ? 'display-image' : undefined),
          })),
        }
      : {}),
    ...(replyToId ? { replyToId } : {}),
    status: 'complete',
    branch: 'current',
    pending: {
      state: input.state,
      hostId: input.hostId,
      runId: input.runId,
      ...(input.code ? { code: input.code } : {}),
    },
  });
}

/**
 * The messages that only this desktop has so far (L24b §5.25). What a host never took is in the
 * session that it was written for, so the ones before are read too (§4.5).
 */
export function pendingMessages(ctx: EngineCtx, sessionId: string): MessageEntity[] {
  const session = readSession(ctx.db, sessionId);
  const { hosts } = ctx;
  if (!session || !hosts) return [];
  const chain =
    session.status === 'active'
      ? transcriptSessions(ctx.db, session.conversation_id)
      : [session.id as string];
  const once = new Map<string, MessageEntity>();
  for (const id of chain) {
    if (!readMirror(ctx.db, id)) continue;
    for (const input of hosts.pendingInputs(id))
      if (id === sessionId || input.state === 'failed')
        once.set(input.input.messageId, toMessage(input, session.conversation_id, id));
  }
  return [...once.values()].slice(-SHOWN);
}

/** Messages that wait for their deletion there. They are out of the transcript already. */
export function hiddenMessages(ctx: EngineCtx, sessionIds: readonly string[]): string[] {
  return ctx.hosts ? sessionIds.flatMap((id) => ctx.hosts?.deleting(id) ?? []) : [];
}

export function pendingItem(
  ctx: EngineCtx,
  sessionId: string,
): Extract<SessionStreamItem, { kind: 'session.pending' }> {
  return SessionPendingItemSchema.parse({
    kind: 'session.pending',
    sessionId,
    messages: pendingMessages(ctx, sessionId),
    hidden: hiddenMessages(ctx, [sessionId]).slice(-HIDDEN),
  });
}

/** Tells the open chats what waits now, after the commit. */
export function publishPending(ctx: EngineCtx, tx: WriteTx, sessionId: string): void {
  tx.afterCommit(() => {
    const conversationId = readMirror(ctx.db, sessionId)?.conversation_id;
    if (!conversationId || !ctx.hub.needsDelivery(conversationId)) return;
    const shown = activeSession(ctx.db, conversationId)?.id ?? sessionId;
    ctx.hub.publish(conversationId, pendingItem(ctx, shown));
  });
}

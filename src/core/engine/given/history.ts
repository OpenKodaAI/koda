import type { Id } from '@koda/contracts/ids';
import type { HistoryMessageSchema } from '@koda/contracts/link/history';
import type { Principal } from '@koda/contracts/principal';
import type * as z from 'zod';
import type { WriteTx } from '../../db';
import { appendMessage } from '../messages/append';
import type { MirrorFiles } from '../mirror/ports';
import type { EngineCtx } from '../runs/context';
import { closeSession, openSession } from '../sessions/sessions';

export type HistoryMessage = z.infer<typeof HistoryMessageSchema>;

/**
 * What was said before the first run of a session here (L24b §5.15). It gets a session of its own,
 * closed at once, and the run goes on from its end. The desktop has these messages and never reads
 * that session. A conversation can come back after its mirror was given up, so every copy has a name
 * of its own.
 */
export function seedHistory(
  ctx: EngineCtx,
  tx: WriteTx,
  given: { conversationId: string; messages: readonly HistoryMessage[]; principal: Principal },
  files?: Pick<MirrorFiles, 'bind'>,
): { sessionId: Id<'ses'>; seq: number } {
  const { conversationId, principal } = given;
  const sessionId = openSession(ctx, tx, {
    ...{ conversationId, principal },
    ...{ reason: 'import', seed: 'empty' },
  });
  const names = new Map(given.messages.map(({ id }) => [id, ctx.ids.next('msg')]));
  let seq = 0;
  for (const { id, ord, author, blocks, replyToId, notice, files: attached } of given.messages) {
    const messageId = names.get(id) ?? ctx.ids.next('msg');
    const answers = replyToId && names.get(replyToId);
    seq = appendMessage(
      ctx.log,
      tx,
      sessionId,
      {
        ...{ messageId, ord, author, blocks },
        ...(answers ? { replyToId: answers } : {}),
        ...(notice ? { notice } : {}),
      },
      principal,
    );
    if (attached?.length) files?.bind(tx, messageId, attached);
  }
  closeSession(ctx, tx, sessionId, principal);
  return { sessionId, seq };
}

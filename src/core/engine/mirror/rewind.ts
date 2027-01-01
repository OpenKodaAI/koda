import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { isIdle, requireIdle } from '../sessions/maintenance';
import type { WriteTx } from '../../db';
import type { MessageRow } from '../messages/rows';
import {
  inheritChain,
  markRewound,
  seqBefore,
  validateRewind,
  type RewindInput,
} from '../sessions/rewind';
import { activeSession, openSession } from '../sessions/sessions';
import { activeMirror, hostFor, requireLive } from './open';
import type { MirrorRewound } from './ports';
import { readMirror, type Mirror } from './rows';

interface Back {
  mirror: Pick<Mirror, 'id' | 'conversation_id'>;
  target: MessageRow;
  chain: readonly string[];
  principal: Principal;
  /** What the host did. Undefined when it had no session yet. */
  done: Pick<MirrorRewound, 'hostSessionId'> | undefined;
}

/** The session that goes on from just before a message. */
function openAt(ctx: EngineCtx, tx: WriteTx, { mirror, target, chain, principal, done }: Back) {
  for (const id of chain) {
    const state = readMirror(tx, id)?.sync_state;
    if (state === undefined || state === 'detached') markRewound(ctx, tx, id, target, principal);
  }
  const sessionId = openSession(ctx, tx, {
    conversationId: mirror.conversation_id,
    reason: 'rewind',
    seed: 'inherit',
    principal,
    parentSessionId: target.session_id,
    parentSeq: seqBefore(tx, target),
    taintFrom: mirror.id,
    ...(done ? { mirrorOf: done.hostSessionId } : {}),
  });
  ctx.hosts?.rewound(tx, mirror.id);
  return sessionId;
}

/**
 * The host went back and its answer was lost, so nobody waits for this any more (R5321). Its old
 * log has said which messages are gone. False when the conversation has gone on in another way.
 */
export function wentBack(
  ctx: EngineCtx,
  tx: WriteTx,
  back: { sessionId: string; toMessageId: string; hostSessionId: string; principal: Principal },
): boolean {
  const { sessionId, toMessageId, principal, ...done } = back;
  const mirror = readMirror(tx, sessionId);
  const target = tx.conn.prepare('select * from messages where id = ?').get(toMessageId) as
    MessageRow | undefined;
  if (!mirror || !target || activeSession(tx, mirror.conversation_id)?.id !== sessionId)
    return false;
  const chain = inheritChain(tx, mirror.conversation_id);
  if (!chain.includes(target.session_id) || !isIdle(tx, sessionId)) return false;
  openAt(ctx, tx, { mirror, target, chain, principal, done });
  ctx.touch(tx, mirror.conversation_id);
  return true;
}

/**
 * `sessions.rewind` on a mirror (L24b §5.24). The files are on the host, so the host goes back
 * first and opens its next session. The mirror of that session goes on here from the same message.
 * What was folded in the old session comes with the log of the host. A session of this Core in the
 * history is folded here.
 */
export function rewindOnHost(ctx: EngineCtx, input: RewindInput, principal: Principal) {
  const mirror = activeMirror(ctx, input.conversationId);
  if (!mirror) return;
  return (async () => {
    requireLive(mirror, 'rewind');
    const { target, chain } = validateRewind(ctx.db, input);
    requireIdle(ctx.db, mirror.id);
    const runs = hostFor(ctx, mirror.host_id, 'rewind', 'up');
    if (ctx.maintenance.has(input.conversationId)) throw new KodaError('conversation.busy');
    ctx.maintenance.add(input.conversationId);
    try {
      const { toMessageId, files, force, expectedConflictDigest } = input;
      const back = { toMessageId, files, force, expectedConflictDigest };
      const done = await runs.rewind(mirror.id, back, principal);
      if (!done && files === 'restore')
        throw new KodaError('rewind.no_checkpoint', { params: { messageId: target.id } });
      return ctx.db.write((tx) => {
        requireIdle(tx, mirror.id);
        const sessionId = openAt(ctx, tx, { mirror, target, chain, principal, done });
        const value = {
          sessionId,
          restoredPaths: done?.restoredPaths ?? [],
          skippedPaths: done?.skippedPaths ?? [],
          composerText: target.text,
        };
        return { value, changeSeq: ctx.touch(tx, input.conversationId) };
      });
    } finally {
      ctx.maintenance.delete(input.conversationId);
    }
  })();
}

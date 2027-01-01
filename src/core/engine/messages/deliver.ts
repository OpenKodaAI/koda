import { isId } from '@koda/contracts/ids';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { isKodaError, KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { Deliveries, DeliveryResult, JoinConversation, RunDelivery } from '../queue/ports';
import { livesOnHost } from '../mirror/open';
import type { EngineCtx } from '../runs/context';
import { ensureActive } from '../sessions/sessions';
import { appendMessage, nextOrd } from './append';
import { blocksOf } from './conversation-projection';
import { readMessage } from './rows';

/**
 * Delivered messages (L06 §5.10): what a run says in another conversation than its own. It starts
 * no run. Everything this file can refuse is decided before the first write.
 */

/** A card that waits for an answer, or shows a live tool, belongs to the run that made it. */
const COPIED: ReadonlySet<MessageBlockEntity['type']> = new Set(['text', 'artifact']);

function contentOf(tx: WriteTx, { content, runId }: RunDelivery): MessageBlockEntity[] {
  let source = 'blocks' in content ? content.blocks : [];
  if ('fromMessageId' in content) {
    const row = readMessage(tx, content.fromMessageId);
    if (row?.run_id === runId && row.status === 'complete') source = blocksOf(row.blocks);
  }
  const blocks = source.filter((block) => COPIED.has(block.type));
  if (blocks.length === 0) throw new KodaError('message.not_found');
  return blocks;
}

function requirePlace(ctx: EngineCtx, tx: WriteTx, id: string): void {
  const row = tx.conn
    .prepare('select origin, deleted_at from conversations where id = ?')
    .get(id) as { origin: string; deleted_at: number | null } | undefined;
  if (!row || row.deleted_at !== null) throw new KodaError('conversation.not_found');
  if (row.origin === 'import') throw new KodaError('conversation.read_only');
  if (ctx.maintenance.has(id)) throw new KodaError('conversation.busy');
  // Its log is the host's. Nothing is written into it from here (L06 §5.17).
  if (livesOnHost(ctx, id)) throw new KodaError('host.unsupported_operation');
}

function prepare(
  ctx: EngineCtx,
  tx: WriteTx,
  input: RunDelivery,
  join: JoinConversation | undefined,
): () => DeliveryResult {
  const { agentId, conversationId, runId, taint } = input;
  if (!isId('agt', agentId) || !ctx.agents.get(agentId)) throw new KodaError('agent.not_found');
  requirePlace(ctx, tx, conversationId);
  const blocks = contentOf(tx, input);
  if (taint !== 'clean' && !ctx.taint.raise) throw new KodaError('guardrail.denied');

  return () => {
    const principal = `agent:${agentId}` as const;
    const sessionId = ensureActive(ctx, tx, conversationId, 'system').id;
    // The session answers for the text before anyone can read it.
    if (taint !== 'clean') ctx.taint.raise?.(sessionId, taint, `delivered:${runId}`, tx);
    const messageId = ctx.ids.next('msg');
    appendMessage(
      ctx.log,
      tx,
      sessionId,
      {
        messageId,
        ord: nextOrd(tx, conversationId),
        author: { kind: 'agent', agentId },
        blocks,
        deliveredBy: { runId, taint },
      },
      principal,
    );
    ctx.log.append(tx, sessionId, {
      type: 'message.completed',
      principal,
      messageId,
      payload: { messageId, status: 'complete' },
    });
    join?.(ctx, tx, {
      conversationId,
      sessionId,
      agentId,
      via: 'destination',
      principal: 'system',
    });
    ctx.touch(tx, conversationId);
    return { status: 'posted', messageId, sessionId };
  };
}

export function createDeliveries(ctx: EngineCtx, join?: JoinConversation): Deliveries {
  return {
    post(tx, input) {
      let write: () => DeliveryResult;
      try {
        write = prepare(ctx, tx, input, join);
      } catch (error) {
        if (!isKodaError(error) || error.code === 'core.internal') throw error;
        return { status: 'refused', code: error.code };
      }
      // From here a failure is thrown: the message is written, so the caller has to roll back.
      return write();
    },
  };
}

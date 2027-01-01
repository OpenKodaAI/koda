import type { Id } from '@koda/contracts/ids';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { checkRun, type EnqueueInput } from '../queue/check-run';
import type { NewPlace } from '../queue/work-run';
import type { StartedRun, WorkRunStart } from '../queue/ports';
import type { EngineCtx } from '../runs/context';
import type { RunAgent } from '../runs/ports';
import { requireIdle } from '../sessions/maintenance';
import { activeMirror, closeChain, mirrorFor, requireLive } from './open';
import { queueOnHost } from './send';

/** A task's or an automation's work, or a delivery, in a conversation on a host (L06 §5.3, §5.17). */
export function prepareHostRun(
  ctx: EngineCtx,
  tx: WriteTx,
  input: WorkRunStart,
  agent: RunAgent,
  place: NewPlace,
): () => StartedRun {
  const current = activeMirror(ctx, input.conversationId);
  const fresh = input.session === 'fresh';
  if (current && fresh) requireIdle(tx, current.id);
  else if (current) requireLive(current, 'enqueue');
  const sessionId = current && !fresh ? (current.id as Id<'ses'>) : ctx.ids.next('ses');
  const messageId = ctx.ids.next('msg');
  const run: EnqueueInput = {
    sessionId,
    conversationId: input.conversationId,
    agent,
    provenance: input,
    tainted: input.taint.length > 0,
    opensSession: sessionId !== current?.id,
    inputMessageId: messageId,
    mirror: {},
    ...(input.idempotencyKey === null ? {} : { startKey: input.idempotencyKey }),
    ...(place.delivery ? { delivery: place.delivery } : {}),
  };
  const checks = checkRun(ctx, tx, run);

  return () => {
    place.create?.();
    if (current && fresh) closeChain(ctx, tx, current.id);
    const mirror = mirrorFor(ctx, tx, input.conversationId, input.principal, {
      fresh,
      id: sessionId,
    });
    if (!mirror) throw new KodaError('host.unsupported_operation');
    for (const source of input.taint) ctx.taint.raise?.(sessionId, 'tainted', source, tx);
    const [runId] = queueOnHost(ctx, tx, {
      mirror,
      messageId,
      author: input.message.author.kind === 'user' ? 'user' : 'system',
      blocks: input.message.blocks,
      runs: [{ input: run, checks }],
      files: () => [],
    });
    if (!runId) throw new KodaError('core.internal', { detail: 'work queued no run' });
    return { runId, conversationId: input.conversationId as Id<'cnv'>, sessionId, messageId };
  };
}

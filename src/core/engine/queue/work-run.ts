import type { Id } from '@koda/contracts/ids';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { isKodaError, KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { appendMessage, nextOrd } from '../messages/append';
import { livesOnHost } from '../mirror/open';
import { prepareHostRun } from '../mirror/work';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL } from '../runs/rows';
import { activeSession, openSession } from '../sessions/sessions';
import { checkRun, type EnqueueInput } from './check-run';
import { insertRun } from './enqueue';
import type { StartedRun, WorkRunResult, WorkRuns, WorkRunStart } from './ports';

/**
 * Starting work from a new input (L06 §5.3 rule 9). Everything that can refuse the run is decided
 * first, so a refusal leaves the caller's transaction as it was. Then the session, the message, the
 * taint and the run are written together: no run of a tainted source is ever visible without it.
 */

/** A conversation that the run itself creates, once nothing can refuse it any more. */
export interface NewPlace {
  create?(): void;
  delivery?: EnqueueInput['delivery'];
}

const textOf = (blocks: readonly MessageBlockEntity[]) =>
  blocks.flatMap((block) => (block.type === 'text' ? [block.markdown] : [])).join('\n');

function requireAgent(ctx: EngineCtx, id: string) {
  const agent = ctx.agents.get(id);
  if (!agent) throw new KodaError('agent.not_found', { params: { id } });
  if (agent.state === 'archived') throw new KodaError('agent.archived', { params: { id } });
  return agent;
}

function requireOpen(tx: WriteTx, conversationId: string): void {
  const row = tx.conn
    .prepare('select origin, deleted_at from conversations where id = ?')
    .get(conversationId) as { origin: string; deleted_at: number | null } | undefined;
  if (!row || row.deleted_at !== null)
    throw new KodaError('conversation.not_found', { params: { id: conversationId } });
  if (row.origin === 'import') throw new KodaError('conversation.read_only');
}

/** The session the run joins, and whether it still has to be opened. */
function placeSession(ctx: EngineCtx, tx: WriteTx, input: WorkRunStart) {
  const current = activeSession(tx, input.conversationId);
  if (!current || input.session === 'fresh') {
    const live =
      current &&
      tx.conn
        .prepare(
          `select 1 from runs where session_id = ? and status in ${NON_TERMINAL_SQL} limit 1`,
        )
        .get(current.id);
    if (live) throw new KodaError('conversation.busy');
    return { sessionId: ctx.ids.next('ses'), open: true };
  }
  return { sessionId: current.id, open: false };
}

/** Decides every refusal and returns the writes, for the same transaction. */
export function prepareWorkRun(
  ctx: EngineCtx,
  tx: WriteTx,
  input: WorkRunStart,
  place: NewPlace = {},
): () => StartedRun {
  const agent = requireAgent(ctx, input.agentId);
  if (!place.create) requireOpen(tx, input.conversationId);
  ctx.messageFits?.(textOf(input.message.blocks), agent);
  if (input.taint.length > 0 && !ctx.taint.raise)
    throw new KodaError('guardrail.denied', { params: { reason: 'taint_unavailable' } });
  const { hostId } = place.delivery ?? {};
  const away = place.create
    ? !!hostId && ctx.hosts?.mirrors(hostId) === true
    : livesOnHost(ctx, input.conversationId);
  if (away) return prepareHostRun(ctx, tx, input, agent, place);
  const { sessionId, open } = placeSession(ctx, tx, input);
  const messageId = ctx.ids.next('msg');
  const run: EnqueueInput = {
    sessionId,
    conversationId: input.conversationId,
    agent,
    provenance: input,
    tainted: input.taint.length > 0,
    opensSession: open,
    inputMessageId: messageId,
    ...(input.idempotencyKey === null ? {} : { startKey: input.idempotencyKey }),
    ...(place.delivery ? { delivery: place.delivery } : {}),
  };
  const checks = checkRun(ctx, tx, run);

  return () => {
    place.create?.();
    if (open)
      openSession(ctx, tx, {
        id: sessionId,
        conversationId: input.conversationId,
        reason: 'new',
        seed: 'empty',
        principal: input.principal,
      });
    const message = { messageId, ord: nextOrd(tx, input.conversationId), ...input.message };
    appendMessage(ctx.log, tx, sessionId, message, input.principal);
    for (const source of input.taint) ctx.taint.raise?.(sessionId, 'tainted', source, tx);
    const runId = insertRun(ctx, tx, run, checks);
    return { runId, conversationId: input.conversationId as Id<'cnv'>, sessionId, messageId };
  };
}

function started(tx: WriteTx, key: string): StartedRun | undefined {
  return tx.conn
    .prepare(
      `select id as runId, conversation_id as conversationId, session_id as sessionId,
              input_message_id as messageId from runs where start_key = ?`,
    )
    .get(key) as StartedRun | undefined;
}

export function createWorkRuns(ctx: EngineCtx): WorkRuns {
  return {
    start(tx, input): WorkRunResult {
      const first = input.idempotencyKey === null ? undefined : started(tx, input.idempotencyKey);
      if (first) return { status: 'duplicate', ...first };
      let write: () => StartedRun;
      try {
        write = prepareWorkRun(ctx, tx, input);
      } catch (error) {
        if (!isKodaError(error) || error.code === 'core.internal') throw error;
        const { params } = error.messageRef;
        return { status: 'refused', code: error.code, ...(params ? { params } : {}) };
      }
      // Past the checks a failure is a fault, and the caller's transaction has to roll back.
      return { status: 'queued', ...write() };
    },
  };
}

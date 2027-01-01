import type { Id } from '@koda/contracts/ids';
import type { LinkInput } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { appendMessage, nextOrd } from '../messages/append';
import type { MirrorFiles } from '../mirror/ports';
import { checkRun, type EnqueueInput } from '../queue/check-run';
import { fallbackBlocked } from '../runner/model-notice';
import { insertRun } from '../queue/enqueue';
import type { RunProvenance } from '../queue/ports';
import type { EngineCtx } from '../runs/context';
import { activeSession, openSession } from '../sessions/sessions';
import { callerHere, showWorker, type GivenWorker } from './worker';

/**
 * A run that a desktop asks this host for (L24b §5.15). The desktop has named the run and its
 * message already, and both keep their names here. From then on it is a run of this Core: the same
 * queue, the same commands in the text of a person, the same log.
 */
export interface GivenRun extends RunProvenance {
  runId: Id<'run'>;
  conversationId: string;
  agentId: string;
  /** The session it joins; null opens one. */
  sessionId: string | null;
  /** The history of a new session: a closed session of the same conversation. */
  continues?: { sessionId: string; seq: number };
  input: LinkInput;
  /** The first free place in the conversation, as the desktop counts. */
  nextOrd: number;
  taint: readonly { source: string; state: 'exposed' | 'tainted' }[];
  /** It works for another run of this host. */
  worker?: GivenWorker;
  /** Models of its chain that this host cannot reach. */
  unreachable?: readonly string[];
}

function sessionFor(ctx: EngineCtx, tx: WriteTx, input: GivenRun) {
  const { conversationId, principal, continues } = input;
  const active = activeSession(tx, conversationId);
  if (input.sessionId === null)
    return openSession(ctx, tx, {
      conversationId,
      principal,
      ...(continues
        ? {
            reason: 'handoff' as const,
            seed: 'inherit' as const,
            parentSessionId: continues.sessionId,
            parentSeq: continues.seq,
          }
        : { reason: 'new' as const, seed: 'empty' as const }),
    });
  if (active?.id !== input.sessionId)
    throw new KodaError('session.not_found', { params: { id: input.sessionId } });
  return active.id;
}

/** Writes a message under the name that the desktop gave it. */
export function appendGiven(
  ctx: EngineCtx,
  tx: WriteTx,
  given: Pick<GivenRun, 'conversationId' | 'principal' | 'input' | 'nextOrd'> & {
    sessionId: string;
    /** The run at work that hears it. */
    joins?: string;
  },
  files?: Pick<MirrorFiles, 'bind'>,
): void {
  const { messageId, author, blocks, attachments, replyToId } = given.input;
  appendMessage(
    ctx.log,
    tx,
    given.sessionId,
    {
      messageId,
      ord: Math.max(given.nextOrd, nextOrd(tx, given.conversationId)),
      author: { kind: author },
      blocks,
      ...(replyToId ? { replyToId } : {}),
      ...(given.joins ? { runId: given.joins } : {}),
    },
    given.principal,
  );
  if (!attachments.length) return;
  files?.bind(tx, messageId, attachments);
  for (const block of ctx.attachments?.audio?.(messageId) ?? []) ctx.appendIn(tx, messageId, block);
}

export function startGivenRun(
  ctx: EngineCtx,
  tx: WriteTx,
  input: GivenRun,
  files?: Pick<MirrorFiles, 'bind'>,
): { sessionId: Id<'ses'> } {
  const { conversationId } = input;
  const agent = ctx.agents.get(input.agentId);
  if (!agent) throw new KodaError('agent.not_found', { params: { id: input.agentId } });
  const { worker } = input;
  const from = worker && callerHere(tx, worker, agent.id);
  const sessionId = sessionFor(ctx, tx, input);
  const paused = tx.conn
    .prepare("select 1 from conversations where id = ? and queue_state = 'paused_after_failure'")
    .get(conversationId);
  if (paused)
    ctx.log.append(tx, sessionId, { type: 'queue.continued', principal: 'system', payload: {} });
  appendGiven(ctx, tx, { ...input, sessionId }, files);
  for (const { source, state } of input.taint) ctx.taint.raise?.(sessionId, state, source, tx);
  const run: EnqueueInput = {
    sessionId,
    conversationId,
    agent,
    provenance: from ? { ...input, lenderRunId: from.lenderRunId } : input,
    tainted: input.taint.some(({ state }) => state === 'tainted'),
    inputMessageId: input.input.messageId,
    inputOrigin: input.trigger === 'retry' ? 'rewind' : 'send',
    runId: input.runId,
  };
  insertRun(ctx, tx, run, checkRun(ctx, tx, run));
  if (worker && from) showWorker(ctx, tx, input.runId, from, worker);
  for (const to of input.unreachable ?? [])
    fallbackBlocked(ctx, tx, { runId: input.runId, sessionId, conversationId }, to, 'unreachable');
  return { sessionId };
}

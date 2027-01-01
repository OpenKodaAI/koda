import { ReactionSchema, type MessageEntity } from '@koda/contracts/entities/message';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { reactionsOf, requireMessage, type MessageRow } from '../messages/rows';
import type { RunProvenance } from '../queue/ports';
import { moveAhead } from '../queue/order';
import type { EngineCtx } from '../runs/context';
import { openRetryOf, requireRun, TERMINAL, toRunView, type RunRow } from '../runs/rows';
import { activeMirror, hostFor, mirrorFor, requireLive } from './open';
import { mirrorOfRun, readMirror, type Mirror } from './rows';
import { rewindOnHost } from './rewind';
import { sendOnHost } from './send';
import { moveMirrored } from './state';
import { publishPending } from './view';

/**
 * What a user does to a session of a host (L24b §5.24). Each function answers undefined for a run
 * or a message of this Core, whose own path then goes on.
 */

type Reaction = NonNullable<MessageEntity['reactions']>[number];

interface Ended {
  errorCode?: string;
  principal: Principal;
}

/** The host never saw the run, so it ends here. */
function endHere(ctx: EngineCtx, tx: WriteTx, runId: string, { errorCode, principal }: Ended) {
  moveMirrored(ctx, tx, requireRun(tx, runId), {
    to: 'cancelled',
    errorCode,
    at: ctx.clock.now(),
    principal,
  });
}

/** A stop: the run ends here, or the host is asked and its log says when the run has ended. */
export function stopOnHost(ctx: EngineCtx, tx: WriteTx, runId: string, by: Ended): boolean {
  const mirror = mirrorOfRun(tx, runId);
  if (!mirror || !ctx.hosts) return false;
  const outcome = ctx.hosts.stop(tx, runId);
  if (outcome === 'cancelled') endHere(ctx, tx, runId, by);
  else ctx.touch(tx, mirror.conversation_id, requireRun(tx, runId).agent_id);
  publishPending(ctx, tx, mirror.id);
  return true;
}

/** A run that the kill switch paused before the host had it waits here, and goes on from here. */
function release(ctx: EngineCtx, runId: string, principal: Principal): boolean {
  return ctx.db.write((tx) => {
    if (!ctx.hosts?.release(tx, runId)) return false;
    // While the switch is on nothing becomes `queued` (L06 §4.1, R90).
    if (ctx.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
    const at = ctx.clock.now();
    return moveMirrored(ctx, tx, requireRun(tx, runId), { to: 'queued', at, principal });
  });
}

export function controlOnHost(
  ctx: EngineCtx,
  runId: string,
  action: 'pause' | 'resume' | 'promote',
  principal: Principal,
) {
  const mirror = mirrorOfRun(ctx.db, runId);
  if (!mirror) return;
  return (async () => {
    requireLive(mirror, action);
    const { status } = requireRun(ctx.db, runId);
    if (TERMINAL.has(status) || (action === 'promote' && status !== 'queued'))
      throw new KodaError('run.invalid_transition', { params: { state: status, event: action } });
    const here = action === 'resume' && status === 'paused' && release(ctx, runId, principal);
    if (!here) await hostFor(ctx, mirror.host_id, action, 'up').control(runId, action);
    return ctx.db.write((tx) => {
      const row = requireRun(tx, runId);
      // The order of the queue is not in the log. A run that joined the one before it ends there.
      if (action === 'promote' && row.status === 'queued')
        moveAhead(ctx, tx, { id: runId, sessionId: row.session_id }, 'second');
      const changeSeq = ctx.touch(tx, row.conversation_id, row.agent_id);
      return { value: toRunView(tx, requireRun(tx, runId)), changeSeq };
    });
  })();
}

export function continueOnHost(ctx: EngineCtx, conversationId: string) {
  const mirror = activeMirror(ctx, conversationId);
  if (!mirror) return;
  return (async () => {
    requireLive(mirror, 'continue');
    await hostFor(ctx, mirror.host_id, 'continue', 'up').continueQueue(mirror.id);
    return { value: { ok: true as const }, changeSeq: ctx.feed.head() };
  })();
}

/** The mirror where a message waits that the log of the host has not shown. */
function waitsIn(ctx: EngineCtx, messageId: string): Mirror | undefined {
  const sessionId = ctx.db.conn
    .prepare('select session_id from runs where input_message_id = ? limit 1')
    .pluck()
    .get(messageId);
  return typeof sessionId === 'string' ? readMirror(ctx.db, sessionId) : undefined;
}

/** `messages.delete`: gone here at once, and owed to the host while its log still has it. */
export function deleteOnHost(ctx: EngineCtx, messageId: string, principal: Principal) {
  const found = ctx.db.conn
    .prepare('select session_id from messages where id = ?')
    .pluck()
    .get(messageId);
  const mirror = typeof found === 'string' ? readMirror(ctx.db, found) : waitsIn(ctx, messageId);
  // The log of a session that was cut is this Core's. What never got into it is not.
  if (!mirror || (mirror.sync_state === 'detached' && typeof found === 'string')) return;
  const runs = hostFor(ctx, mirror.host_id, 'delete');
  return ctx.db.write((tx) => {
    if (typeof found === 'string') {
      const row = requireMessage(tx, messageId);
      if (['streaming', 'deleted'].includes(row.status) || row.author_kind === 'system')
        throw new KodaError('message.not_deletable', { params: { id: messageId } });
    }
    for (const runId of runs.delete(tx, mirror.id, messageId))
      endHere(ctx, tx, runId, { principal });
    publishPending(ctx, tx, mirror.id);
    return { value: { ok: true as const }, changeSeq: ctx.touch(tx, mirror.conversation_id) };
  });
}

/** The reactions as they will be once the log of the host has the change. */
function withReaction(
  now: readonly Reaction[],
  { emoji, on }: { emoji: string; on: boolean },
): Reaction[] {
  const others = now.filter((reaction) => reaction.emoji !== emoji);
  const same = now.find((reaction) => reaction.emoji === emoji);
  const count = (same?.count ?? 0) - (same?.mine ? 1 : 0) + (on ? 1 : 0);
  return count > 0 ? [...others, ReactionSchema.parse({ emoji, count, mine: on })] : others;
}

export function reactOnHost(
  ctx: EngineCtx,
  input: { messageId: string; emoji: string; on: boolean },
  actor: string,
) {
  const row = requireMessage(ctx.db, input.messageId);
  const mirror = readMirror(ctx.db, row.session_id);
  if (!mirror || mirror.sync_state === 'detached') return;
  return (async () => {
    if (row.status === 'deleted')
      throw new KodaError('message.not_found', { params: { id: input.messageId } });
    const runs = hostFor(ctx, mirror.host_id, 'react', 'up');
    const { emoji, on } = input;
    await runs.react(mirror.id, input.messageId, { emoji, on, actor });
    const stored = reactionsOf(ctx.db, [input.messageId]).get(input.messageId) ?? [];
    const value = withReaction(
      stored.map((reaction) => ReactionSchema.parse(reaction)),
      input,
    );
    return { value, changeSeq: ctx.feed.head() };
  })();
}

const textOf = (blocks: readonly MessageBlockEntity[]) =>
  blocks.flatMap((block) => (block.type === 'text' ? [block.markdown] : [])).join('');

interface RetryDeps {
  provenance(run: RunRow, principal: Principal): RunProvenance;
}

/** Sends the words of a run once more. The host gives them a new message and a new run. */
function again(
  ctx: EngineCtx,
  run: RunRow,
  said: Pick<Parameters<typeof sendOnHost>[2], 'blocks' | 'files'>,
  provenance: RunProvenance,
  replaced?: string,
) {
  // Words that no host ever took open the next mirror after a cut, as `hosts.reattachMirror` does.
  const open = { again: replaced !== undefined };
  return ctx.db.write((tx) => {
    const mirror = mirrorFor(ctx, tx, run.conversation_id, provenance.principal, open);
    const agent = ctx.agents.get(run.agent_id);
    if (!agent) throw new KodaError('agent.not_found', { params: { id: run.agent_id } });
    if (!mirror) throw new KodaError('host.unsupported_operation');
    const conversationId = run.conversation_id as Id<'cnv'>;
    const input = { conversationId, text: textOf(said.blocks), uploadIds: [] };
    const sent = sendOnHost(ctx, tx, {
      mirror,
      input,
      principal: provenance.principal,
      provenance,
      agents: [agent],
      origin: 'rewind',
      ...said,
    });
    if (replaced) ctx.hosts?.delete(tx, run.session_id, replaced);
    return { runId: sent.runId, changeSeq: ctx.touch(tx, run.conversation_id) };
  });
}

/** `runs.retry` of a run that the host refused: there is no answer to it, so it goes by its run. */
export function retryRefused(ctx: EngineCtx, runId: string, principal: Principal, deps: RetryDeps) {
  const mirror = mirrorOfRun(ctx.db, runId);
  const waiting = mirror && ctx.hosts?.pendingInputs(mirror.id).find((p) => p.runId === runId);
  if (!mirror || !waiting) return;
  if (waiting.state !== 'failed')
    throw new KodaError('message.not_retryable', { params: { runId } });
  const run = requireRun(ctx.db, runId);
  const { blocks, attachments, messageId } = waiting.input;
  const said = { blocks, files: attachments };
  const { changeSeq, ...value } = again(ctx, run, said, deps.provenance(run, principal), messageId);
  return { value: { ...value, rewound: false }, changeSeq };
}

/** The same for an answer: the last one is asked again, an earlier one after a rewind there. */
export async function retryOnHost(
  ctx: EngineCtx,
  message: MessageRow,
  run: RunRow,
  last: boolean,
  principal: Principal,
  deps: RetryDeps,
) {
  const open = last ? openRetryOf(ctx.db, run.id) : undefined;
  if (open) return { value: { runId: open, rewound: false }, changeSeq: ctx.feed.head() };
  const asked = run.input_message_id ? requireMessage(ctx.db, run.input_message_id) : undefined;
  if (!asked || asked.status === 'deleted')
    throw new KodaError('message.not_retryable', { params: { messageId: message.id } });
  // The player of a recording is made again from its file.
  const blocks = (JSON.parse(asked.blocks) as MessageBlockEntity[]).filter(
    (block) => block.type !== 'audio',
  );
  const said = { blocks, files: ctx.mirrorFiles?.of(asked.id) ?? [] };
  if (!last)
    await rewindOnHost(
      ctx,
      { conversationId: run.conversation_id, toMessageId: asked.id, files: 'keep' },
      principal,
    );
  const { changeSeq, ...value } = again(ctx, run, said, deps.provenance(run, principal));
  return { value: { ...value, rewound: !last }, changeSeq };
}

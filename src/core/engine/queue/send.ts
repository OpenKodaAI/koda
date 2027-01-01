import type { Id } from '@koda/contracts/ids';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Principal } from '@koda/contracts/principal';
import type { SendInput } from '@koda/contracts/rpc/sessions';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import { appendMessage, nextOrd } from '../messages/append';
import { mirrorFor } from '../mirror/open';
import { sendOnHost } from '../mirror/send';
import type { EngineCtx } from '../runs/context';
import type { RunAgent, RunTransitions } from '../runs/ports';
import { hasUnknownStep } from '../runs/rows';
import { ensureActive } from '../sessions/sessions';
import { directive, resolveDirective } from './directive';
import { attendedRun, capForPrincipal } from './check-run';
import { enqueueRun, headRun } from './enqueue';

/**
 * `sessions.send` (L06 §3.2, §5.3, §5.5): persists the user message, then queues a run per
 * addressed agent or steers the head. Sending into a `finished`/`archived` conversation reopens it
 * (§5.10); a send continues a queue paused after a failure (§5.3 rule 4).
 */

export type SendDisposition = 'started' | 'queued' | 'steered' | 'queued_no_steer';

export interface SendResult {
  messageId: Id<'msg'>;
  runId: Id<'run'>;
  disposition: SendDisposition;
  changeSeq: number;
}

interface ConversationLite {
  id: string;
  origin: string;
  status: string;
  queue_state: string;
  external_thread_key: string | null;
  deleted_at: number | null;
}

function userBlocks(input: SendInput): MessageBlockEntity[] {
  if (input.text.trim()) return [{ type: 'text', markdown: input.text }];
  if (input.uploadIds.length) return [];
  throw new KodaError('message.empty');
}

function attachSend(
  ctx: EngineCtx,
  tx: WriteTx,
  input: SendInput,
  principal: Principal,
  messageId: string,
  runId: string,
) {
  if (!input.uploadIds.length) return;
  const { attachments } = ctx;
  if (!attachments?.attach) throw new KodaError('upload.not_found');
  const peaks = new Map(input.waveforms?.map(({ uploadId, waveform }) => [uploadId, waveform]));
  const files = input.uploadIds.map((uploadId) => ({ uploadId, waveform: peaks.get(uploadId) }));
  const choices = new Map(
    (input.transcriptions ?? []).map(({ uploadId, modelId }) => [
      input.uploadIds.indexOf(uploadId),
      modelId,
    ]),
  );
  attachments.attach(tx, principal, messageId, files, choices, runId);
  for (const block of attachments.audio?.(messageId) ?? []) ctx.appendIn(tx, messageId, block);
}

function reopen(ctx: EngineCtx, tx: WriteTx, conv: ConversationLite) {
  if (conv.status === 'active') return;
  tx.conn
    .prepare(
      `update conversations set status = 'active', finished_at = null, archived_at = null,
         rev = rev + 1, updated_at = ? where id = ?`,
    )
    .run(ctx.clock.now(), conv.id);
}

function trySteer(
  ctx: EngineCtx,
  agents: RunAgent[],
  tx: WriteTx,
  transitions: RunTransitions,
  sessionId: string,
  input: SendInput,
  principal: Principal,
): { disposition: SendDisposition; runId?: Id<'run'> } {
  const head = headRun(tx, sessionId);
  const steering =
    input.delivery === 'steer' &&
    head !== undefined &&
    ['running', 'waiting_approval', 'waiting_input'].includes(head.status);

  if (!steering || !head) return { disposition: 'queued' };
  // A message for somebody else is not a word to the agent at work (L19 §5.1).
  if (agents.length !== 1 || agents[0]?.id !== head.agent_id)
    return { disposition: 'queued_no_steer' };
  if (head.runtime !== 'native' && !ctx.cli?.canSteer(head.id))
    return { disposition: 'queued_no_steer' };
  const command = directive(input.text, principal);
  if (command && agents.some((a) => resolveDirective(ctx, command, a.id)))
    return { disposition: 'queued_no_steer' };
  // Row 16b: a device steer joins only a head at or below `auto-edit` (L09 §5.1).
  const mayJoin =
    !principal.startsWith('device:') ||
    capForPrincipal(head.permission_mode as PermissionMode, principal) === head.permission_mode;
  const moved = transitions.apply(
    head.id,
    'steer',
    principal,
    { steerMayJoin: mayJoin, unknownPending: hasUnknownStep(tx, head.id) },
    tx,
  );
  return moved.row === '16b'
    ? { disposition: 'queued_no_steer' }
    : { runId: head.id, disposition: 'steered' };
}

export function send(
  ctx: EngineCtx,
  transitions: RunTransitions,
  pass: () => string[],
  input: SendInput,
  principal: Principal,
): SendResult {
  const result = ctx.db.write((tx) => sendIn(ctx, transitions, tx, input, principal, 'send'));
  return afterSend(ctx, pass, result);
}

/** A queued send dispatches at once when it can (`started`). */
export function afterSend(ctx: EngineCtx, pass: () => string[], result: SendResult): SendResult {
  if (result.disposition === 'queued') {
    pass();
    const status = ctx.db.conn
      .prepare('select status from runs where id = ?')
      .pluck()
      .get(result.runId);
    if (status === 'running') return { ...result, disposition: 'started' };
  }
  return result;
}

/** The writes of `sessions.send` inside the caller's transaction (retry's rewind + send, §5.7). */
export function sendIn(
  ctx: EngineCtx,
  transitions: RunTransitions,
  tx: WriteTx,
  input: SendInput,
  principal: Principal,
  inputOrigin: 'send' | 'rewind',
): SendResult {
  const conv = tx.conn
    .prepare(
      `select id, origin, status, queue_state, deleted_at, external_thread_key
         from conversations where id = ?`,
    )
    .get(input.conversationId) as ConversationLite | undefined;
  if (!conv || conv.deleted_at !== null) {
    throw new KodaError('conversation.not_found', { params: { id: input.conversationId } });
  }
  if (conv.external_thread_key !== null) throw new KodaError('run.external_session_required');
  if (conv.origin === 'import') throw new KodaError('conversation.read_only');
  // A rewind is rolling the tree back (adv-m3 engine #9): nothing may start a run meanwhile.
  if (ctx.maintenance.has(conv.id)) throw new KodaError('conversation.busy');
  if (ctx.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
  const blocks = userBlocks(input);
  const channels = ctx.channels();
  if (!channels) throw new KodaError('core.internal', { detail: 'channels not wired' });
  const routed = channels.route(tx, conv.id, input);
  const { agents } = routed;
  // L07 AC 26: the hard size check runs before anything is written.
  if (ctx.messageFits && input.text.length > 0) {
    for (const agent of agents) ctx.messageFits(input.text, agent);
  }
  const mirror = mirrorFor(ctx, tx, conv.id, principal);
  if (mirror) {
    reopen(ctx, tx, conv);
    const sent = sendOnHost(ctx, tx, {
      mirror,
      input,
      principal,
      agents,
      blocks,
      origin: inputOrigin,
    });
    const disposition = input.delivery === 'steer' ? 'queued_no_steer' : 'queued';
    return { ...sent, disposition, changeSeq: ctx.touch(tx, conv.id) };
  }
  const session = ensureActive(ctx, tx, conv.id, principal);
  reopen(ctx, tx, conv);
  if (conv.queue_state === 'paused_after_failure')
    ctx.log.append(tx, session.id, { type: 'queue.continued', principal: 'system', payload: {} });
  const messageId = ctx.ids.next('msg');
  const delivery = trySteer(ctx, agents, tx, transitions, session.id, input, principal);
  const { disposition } = delivery;
  let runId = delivery.runId;
  appendMessage(
    ctx.log,
    tx,
    session.id,
    {
      messageId,
      ord: nextOrd(tx, conv.id),
      author: { kind: 'user' },
      blocks,
      ...(input.replyToId ? { replyToId: input.replyToId } : {}),
      ...(runId ? { runId } : {}),
    },
    principal,
  );
  channels.join(tx, session.id, routed, input, principal);
  if (runId) {
    ctx.log.append(tx, session.id, {
      type: 'run.steered',
      principal,
      runId,
      messageId,
      payload: { runId, messageId },
    });
  } else {
    const runIds: string[] = [];
    for (const agent of agents) {
      const id = enqueueRun(ctx, tx, {
        sessionId: session.id,
        conversationId: conv.id,
        agent,
        provenance: attendedRun(routed.mode === null ? 'user' : 'channel', principal),
        inputMessageId: messageId,
        inputOrigin,
        ...(routed.listening ? { listening: true } : {}),
      });
      runIds.push(id);
      runId ??= id;
    }
    channels.accepted(tx, messageId, routed, runIds, principal);
  }
  if (!runId) throw new KodaError('core.internal', { detail: 'send queued no run' });
  attachSend(ctx, tx, input, principal, messageId, runId);
  return { messageId, runId, disposition, changeSeq: ctx.touch(tx, conv.id) };
}

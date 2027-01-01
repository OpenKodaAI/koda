import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Principal } from '@koda/contracts/principal';
import type { SendInput } from '@koda/contracts/rpc/sessions';
import { asKodaError, KodaError } from '../../kernel';
import { capForPrincipal } from '../queue/check-run';
import { directive, resolveDirective } from '../queue/directive';
import { headRun } from '../queue/enqueue';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL, type RunRow } from '../runs/rows';
import { activeMirror, hostFor, requireLive } from './open';
import type { Mirror } from './rows';
import { linkInput, uploadsOf } from './send';

const STEERABLE: ReadonlySet<string> = new Set(['running', 'waiting_approval', 'waiting_input']);

/** The host may have done what it was asked. */
const UNKNOWN: ReadonlySet<string> = new Set(['host.offline', 'rpc.timeout', 'rpc.cancelled']);

interface Unanswered {
  said: string;
  messageId: `msg_${string}`;
  runId: string;
}
/**
 * The last word to each session whose answer was lost. The composer still has it, so it can come
 * again: the host then gets it under the same name, and says it to its run only once (R5323).
 */
const words = new WeakMap<EngineCtx, Map<string, Unanswered>>();

function unanswered(ctx: EngineCtx): Map<string, Unanswered> {
  const known = words.get(ctx) ?? new Map<string, Unanswered>();
  words.set(ctx, known);
  return known;
}

/** Its log shows the message, so the run has it. */
const arrived = (ctx: EngineCtx, mirror: Mirror, messageId: string) =>
  ctx.db.conn
    .prepare('select 1 from messages where id = ? and session_id = ?')
    .get(messageId, mirror.id) !== undefined;

const stillOpen = (ctx: EngineCtx, runId: string) =>
  ctx.db.conn
    .prepare(`select * from runs where id = ? and status in ${NON_TERMINAL_SQL}`)
    .get(runId) as RunRow | undefined;

/**
 * A word to the run at work on a host. The host decides whether the run can take it; undefined when
 * it goes to the queue as any other message. No row is written: its log shows the message.
 */
export async function steerOnHost(ctx: EngineCtx, input: SendInput, principal: Principal) {
  const mirror = activeMirror(ctx, input.conversationId);
  if (!mirror || input.delivery !== 'steer') return;
  requireLive(mirror, 'steer');
  const open = unanswered(ctx);
  const said = JSON.stringify([input.text, input.replyToId ?? null, input.uploadIds]);
  const before = open.get(mirror.id);
  const again = before?.said === said ? before : undefined;
  const steered = (messageId: Unanswered['messageId'], runId: string, changeSeq: number) => {
    open.delete(mirror.id);
    return {
      messageId,
      runId: runId as `run_${string}`,
      disposition: 'steered' as const,
      changeSeq,
    };
  };
  if (again && arrived(ctx, mirror, again.messageId))
    return steered(again.messageId, again.runId, ctx.feed.head());
  // A log that is behind may show its run as one that takes no word, and the word not at all. The
  // host knows what it made of that name, so the same run gets it again (R5335).
  const sameRun = again && stillOpen(ctx, again.runId);
  const head = sameRun ?? headRun(ctx.db, mirror.id);
  if (!head || (!sameRun && !STEERABLE.has(head.status))) return;
  const mode = head.permission_mode as PermissionMode;
  if (capForPrincipal(mode, principal) !== mode) return;
  if (resolveDirective(ctx, directive(input.text, principal), head.agent_id)) return;
  if (ctx.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
  const runs = hostFor(ctx, mirror.host_id, 'steer', 'up');
  const files = ctx.mirrorFiles;
  const uploads = uploadsOf(input);
  if (uploads.length && !files) throw new KodaError('upload.not_found');
  const message = {
    messageId: again?.messageId ?? ctx.ids.next('msg'),
    author: 'user' as const,
    blocks: input.text.trim() ? [{ type: 'text' as const, markdown: input.text }] : [],
    replyToId: input.replyToId,
  };
  const attachments = uploads.length ? (files?.describe(principal, uploads) ?? []) : [];
  const { messageId } = message;
  let taken;
  try {
    taken = await runs.steer(head.id, linkInput(message, attachments));
  } catch (error) {
    if (UNKNOWN.has(asKodaError(error).code))
      open.set(mirror.id, { said, messageId, runId: head.id });
    else open.delete(mirror.id);
    throw error;
  }
  if (!taken) {
    open.delete(mirror.id);
    return;
  }
  const changeSeq = ctx.db.write((tx) => {
    // The host has the bytes now. Here they stay with the run until its log names the message.
    if (uploads.length) files?.hold(tx, principal, [head.id], uploads);
    return ctx.touch(tx, input.conversationId);
  });
  return steered(messageId, head.id, changeSeq);
}

import { PermissionModeSchema } from '@koda/contracts/entities/common';
import { InstructionSourceSchema } from '@koda/contracts/entities/session';
import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import { requireMessage, type MessageRow } from '../messages/rows';
import { attendedRun } from '../queue/check-run';
import { enqueueRun } from '../queue/enqueue';
import { moveAhead } from '../queue/order';
import { retryOnHost, retryRefused } from '../mirror/commands';
import { activeMirror } from '../mirror/open';
import type { RunProvenance } from '../queue/ports';
import type { SendResult } from '../queue/send';
import type { WriteTx } from '../../db';
import { commitRewind } from '../sessions/rewind';
import { requireConversation } from '../sessions/maintenance';
import { activeSession } from '../sessions/sessions';
import type { EngineCtx } from './context';
import { openRetryOf, requireRun, TERMINAL, type RunRow } from './rows';

/**
 * `runs.retry` (L06 §5.7). On the session's last agent message: a run with `trigger = 'retry'` and
 * the same input; its first agent message supersedes the old one (`version_of`). On an earlier
 * agent message: a rewind with `files: 'keep'` to the user message that started it, then that
 * message is sent again (`rewound: true`).
 */

const RETRYABLE = new Set(['complete', 'failed', 'stopped', 'steered']);

/** `sessions.send`'s writes inside a transaction, and what follows its commit (§5.7). */
export interface RetrySend {
  inTx(tx: WriteTx, conversationId: string, text: string, principal: Principal): SendResult;
  after(result: SendResult): SendResult;
}

function agentMessageOf(
  ctx: EngineCtx,
  input: { messageId: string } | { runId: string },
): MessageRow {
  if ('messageId' in input) return requireMessage(ctx.db, input.messageId);
  requireRun(ctx.db, input.runId);
  // Its last one also when a retry took its place: what stands before a steer is no answer.
  const row = ctx.db.conn
    .prepare(
      `select * from messages where run_id = ? and author_kind = 'agent'
        order by ord desc limit 1`,
    )
    .get(input.runId) as MessageRow | undefined;
  if (!row) throw new KodaError('message.not_retryable', { params: { runId: input.runId } });
  return row;
}

/**
 * A retry answers for the same work: whoever clicks it, an instruction an agent wrote stays one and
 * the mode stays under the cap it started with (L09 §5.1). It is a new root, watched by its user.
 */
function retryProvenance(run: RunRow, principal: Principal): RunProvenance {
  return {
    ...attendedRun('retry', principal),
    instructionSource: InstructionSourceSchema.parse(run.instruction_source),
    modeCap:
      run.mode_cap === null || run.mode_cap_from === null
        ? null
        : { mode: PermissionModeSchema.parse(run.mode_cap), from: run.mode_cap_from },
    chainDepth: run.chain_depth,
    retryOfRunId: run.id,
    taskId: run.task_id,
  };
}

const queueIsPaused = (tx: WriteTx, conversationId: string): boolean =>
  tx.conn
    .prepare("select 1 from conversations where id = ? and queue_state = 'paused_after_failure'")
    .get(conversationId) !== undefined;

type RetryResult = { value: { runId: Id<'run'>; rewound: boolean }; changeSeq: number };

export function retry(
  ctx: EngineCtx,
  input: { messageId: string } | { runId: string },
  principal: Principal,
  send: RetrySend,
): Promise<RetryResult> {
  // A refusal is a rejection, as from the command's other async paths.
  return Promise.resolve().then(() => retryNow(ctx, input, principal, send));
}

function retryNow(
  ctx: EngineCtx,
  input: { messageId: string } | { runId: string },
  principal: Principal,
  send: RetrySend,
): RetryResult | Promise<RetryResult> {
  const refused =
    'runId' in input && retryRefused(ctx, input.runId, principal, { provenance: retryProvenance });
  if (refused) return refused;
  const message = agentMessageOf(ctx, input);
  if (message.author_kind !== 'agent' || !RETRYABLE.has(message.status) || !message.run_id) {
    throw new KodaError('message.not_retryable', { params: { messageId: message.id } });
  }
  const run = requireRun(ctx.db, message.run_id);
  // A run still going (a `steered` message's run, for one) is not retried beside itself.
  if (!TERMINAL.has(run.status)) {
    throw new KodaError('message.not_retryable', { params: { messageId: message.id } });
  }
  const active = activeSession(ctx.db, message.conversation_id);
  const later = ctx.db.conn
    .prepare(
      `select 1 from messages where conversation_id = ? and ord > ? and author_kind = 'agent'
         and branch = 'current' and status <> 'superseded' limit 1`,
    )
    .get(message.conversation_id, message.ord);
  const last = !later && active?.id === message.session_id;
  if (activeMirror(ctx, message.conversation_id))
    return retryOnHost(ctx, message, run, last, principal, { provenance: retryProvenance });
  if (last) {
    return ctx.db.write((tx) => {
      // The old answer stays the last one until the retry writes. Another press, here or in another
      // window, finds that retry and pays for no second one (R5760).
      const open = openRetryOf(tx, run.id);
      if (open) return { value: { runId: open, rewound: false }, changeSeq: ctx.feed.head() };
      const agent = ctx.agents.get(run.agent_id);
      if (!agent) throw new KodaError('agent.not_found', { params: { id: run.agent_id } });
      const runId = enqueueRun(ctx, tx, {
        sessionId: message.session_id,
        conversationId: message.conversation_id,
        agent,
        provenance: retryProvenance(run, principal),
        ...(run.input_message_id ? { inputMessageId: run.input_message_id } : {}),
      });
      ctx.channels()?.retried(tx, run.id, runId);
      // What waited behind the failure was written for its answer (§5.3 rule 4).
      if (queueIsPaused(tx, message.conversation_id)) {
        moveAhead(ctx, tx, { id: runId, sessionId: message.session_id }, 'first');
        const event = { type: 'queue.continued', principal, payload: {} } as const;
        ctx.log.append(tx, message.session_id, event);
      }
      return {
        value: { runId, rewound: false },
        changeSeq: ctx.touch(tx, message.conversation_id),
      };
    });
  }
  if (!run.input_message_id) {
    throw new KodaError('message.not_retryable', { params: { messageId: message.id } });
  }
  const conv = requireConversation(ctx.db, message.conversation_id);
  if (conv.origin === 'import') throw new KodaError('conversation.read_only');
  if (ctx.maintenance.has(message.conversation_id)) throw new KodaError('conversation.busy');
  // The rewind (files kept) and the send commit together (adv-m3 engine #18): a send that is
  // refused (kill switch, size check, agent) leaves the conversation as it was.
  const inputMessageId = run.input_message_id;
  const sent = send.after(
    ctx.db.write((tx) => {
      const back = commitRewind(
        ctx,
        tx,
        { conversationId: message.conversation_id, toMessageId: inputMessageId, files: 'keep' },
        principal,
      );
      return send.inTx(tx, message.conversation_id, back.composerText, principal);
    }),
  );
  return { value: { runId: sent.runId, rewound: true }, changeSeq: sent.changeSeq };
}

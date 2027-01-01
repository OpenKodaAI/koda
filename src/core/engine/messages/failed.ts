import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { MessageRefSchema } from '@koda/contracts/schemas/error';
import type { WriteTx } from '../../db';
import type { EngineCtx, RunError } from '../runs/context';
import type { RunRow } from '../runs/rows';
import { appendMessage, nextOrd } from './append';
import { authorOf, type MessageRow } from './rows';

/**
 * The `error` block of a run that fails (L06 §5.11, §6.3; R5730). It is written with the end of the
 * run, in the same transaction: a run is never `failed` with an answer that says nothing about it.
 * It is no text of the agent, so no model, search or bridge reads it.
 */

/** A second try can only fail in the same way: the file of the database cannot be written. */
const FINAL: ReadonlySet<string> = new Set(['db.write_failed']);

export function errorBlock({ code, params }: RunError): MessageBlockEntity {
  const message = MessageRefSchema.safeParse({ key: code, ...(params ? { params } : {}) });
  return {
    type: 'error',
    title: '',
    detail: '',
    retryable: !FINAL.has(code),
    code,
    message: message.success ? message.data : { key: code },
  };
}

/** The answer of a retry takes the place of the one that it tries again (L06 §5.7). */
export function supersedeRetried(
  ctx: Pick<EngineCtx, 'log'>,
  tx: WriteTx,
  run: Pick<RunRow, 'id' | 'session_id' | 'retry_of_run_id'>,
  messageId: string,
): void {
  if (!run.retry_of_run_id) return;
  const answers = tx.conn
    .prepare("select count(*) from messages where run_id = ? and author_kind = 'agent'")
    .pluck()
    .get(run.id) as number;
  if (answers !== 1) return;
  const old = tx.conn
    .prepare(
      `select id from messages where run_id = ? and author_kind = 'agent'
         and branch = 'current' and status <> 'superseded' order by ord desc limit 1`,
    )
    .pluck()
    .get(run.retry_of_run_id) as string | undefined;
  if (!old) return;
  ctx.log.append(tx, run.session_id, {
    type: 'message.superseded',
    principal: 'system',
    runId: run.id,
    messageId: old,
    payload: { messageId: old, byMessageId: messageId },
  });
}

/**
 * The last answer of the run, when nothing that was said to the run comes after it. A steer ends an
 * answer, so a failure behind it belongs to the next one.
 */
function lastAnswer(tx: WriteTx, run: RunRow): string | undefined {
  return tx.conn
    .prepare(
      `select m.id from messages m where m.run_id = @run and m.author_kind = 'agent'
          and m.branch = 'current' and m.status not in ('deleted', 'superseded')
          and m.session_id = @session
          and m.first_seq > coalesce((select max(seq) from session_events
            where session_id = @session and run_id = @run and type = 'run.steered'), 0)
        order by m.ord desc limit 1`,
    )
    .pluck()
    .get({ run: run.id, session: run.session_id }) as string | undefined;
}

export function createFailedAnswer(
  ctx: EngineCtx,
  completeRun: (runId: string, status: 'failed' | 'steered', tx: WriteTx) => void,
) {
  return (tx: WriteTx, run: RunRow, error: RunError): void => {
    const there = tx.conn
      .prepare('select 1 from conversations where id = ? and deleted_at is null')
      .get(run.conversation_id);
    const answer = lastAnswer(tx, run);
    if (there && answer) ctx.appendIn(tx, answer, errorBlock(error));
    // What still streams without being the last answer was ended by a steer.
    completeRun(run.id, answer ? 'failed' : 'steered', tx);
    if (there && !answer) openWith(tx, run, errorBlock(error));
  };

  /** A run can fail before it has an answer: its program does not start, for one. */
  function openWith(tx: WriteTx, run: RunRow, block: MessageBlockEntity): void {
    const messageId = ctx.ids.next('msg');
    appendMessage(
      ctx.log,
      tx,
      run.session_id,
      {
        messageId,
        ord: nextOrd(tx, run.conversation_id),
        author: authorOf({
          author_kind: 'agent',
          author_agent_id: run.agent_id as MessageRow['author_agent_id'],
        }),
        blocks: [block],
        runId: run.id,
      },
      'system',
    );
    supersedeRetried(ctx, tx, run, messageId);
    ctx.log.append(tx, run.session_id, {
      type: 'message.completed',
      principal: 'system',
      runId: run.id,
      messageId,
      payload: { messageId, status: 'failed' },
    });
  }
}

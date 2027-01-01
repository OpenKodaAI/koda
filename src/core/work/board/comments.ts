import { TASK_LIMITS, type TaskEvent } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { feedTask, publish } from './announce';
import { applyChange, writeRow } from './change';
import { invalid, isUser, requireRunHooks, type BoardCtx } from './context';
import { toEvent, writeEvent } from './history';
import { mentionedAgents } from './mentions';
import type { Writer } from './ports';
import { provenanceAfter } from './provenance';
import { factsOf, requireTask } from './rows';
import { firstOf, isClosed } from './states';

/**
 * Writes a comment (L17 §5.11). Only a person's comment names agents or starts work: what an agent
 * writes is text. The version stays, because no field of the task changed.
 */
export function addComment(
  ctx: BoardCtx,
  tx: WriteTx,
  input: { taskId: string; text: string; reopenAndStart?: boolean | undefined },
  writer: Writer,
): TaskEvent {
  if (input.text.length > TASK_LIMITS.commentMax) throw new KodaError('tasks.comment_too_long');
  if (!input.text.trim()) throw invalid('text');
  let row = requireTask(tx, input.taskId);
  let reopened = false;
  if (input.reopenAndStart) {
    if (row.assignee_agent_id === null) throw new KodaError('tasks.no_assignee');
    requireRunHooks(ctx);
    if (isClosed(row.status)) {
      const state = firstOf(tx, 'planned');
      // The comment starts the run, so the move alone must not.
      row = applyChange(ctx, tx, row, { move: { state, cause: 'reopen' } }, writer);
      reopened = true;
    }
  }
  const mentions = isUser(writer) ? mentionedAgents(input.text, ctx.agents.all()) : [];
  const event = writeEvent(ctx, tx, row.id, writer, {
    code: '::comment',
    text: input.text,
    mentions,
  });
  const { origin_tainted } = provenanceAfter(row, writer, { kind: 'text' });
  writeRow(tx, row.id, { updated_at: ctx.clock.now(), origin_tainted });
  feedTask(ctx, tx, row.id);
  publish(ctx, tx, 'task.commented', writer, { taskId: row.id, eventId: event.id, mentions });
  ctx.syncHooks?.commented({ task: row, eventId: event.id, text: input.text, by: writer }, tx);
  ctx.runHooks?.commented(
    { task: factsOf(row), by: writer, eventId: event.id, mentions, reopened },
    tx,
  );
  return toEvent(event);
}

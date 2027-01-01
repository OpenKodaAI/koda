import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import { systemWriter } from '../board';
import { announceResolved, type SyncCtx } from './context';
import type { LinkRow } from './links';
import type { OutboxRow } from './outbox';
import type { UpstreamIssue } from './ports';

/** Comments of an issue as history of its task (L17 §5.10.4 step 4). */

const AUTHOR = 80;

export function mergeComments(
  ctx: SyncCtx,
  tx: WriteTx,
  link: LinkRow | null,
  taskId: string,
  issue: Pick<UpstreamIssue, 'comments'>,
): void {
  const stored = ctx.board.reads.external.comments(taskId);
  const known = new Set(stored.map((comment) => comment.external_id));
  // An import takes the newest ones. What is older was left out then and stays out.
  const from = Math.min(...stored.map(({ at }) => at));
  for (const { id, author, text, at, marker } of issue.comments) {
    if (known.has(id)) continue;
    const row = link && marker !== undefined ? ctx.outbox.byMarker(marker, link.id) : undefined;
    if (row) {
      commentSent(ctx, tx, row, id);
      continue;
    }
    if (!text.trim() || (stored.length > 0 && at < from)) continue;
    ctx.board.writes.log(
      tx,
      taskId,
      {
        code: '::comment',
        text: text.slice(0, TASK_LIMITS.commentMax),
        external: { author: author.slice(0, AUTHOR), id, at },
      },
      systemWriter(),
    );
  }
}

/** The comment is there: whoever finds it first ends its row. */
export function commentSent(ctx: SyncCtx, tx: WriteTx, row: OutboxRow, remoteId: string): void {
  const { eventId } = row.value;
  if (row.state === 'awaiting-user') announceResolved(ctx, tx, row, 'replaced');
  ctx.outbox.change(tx, row.id, {
    state: 'sent',
    remote_id: remoteId,
    last_error: null,
    sent_at: ctx.clock.now(),
  });
  if (eventId === undefined) return;
  ctx.outbox.dropHold(tx, row.task_id, eventId);
  ctx.board.writes.external.event(tx, eventId, { pushState: 'sent', externalId: remoteId });
}

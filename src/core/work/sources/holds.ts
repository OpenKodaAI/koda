import type { TaskHoldReason } from '@koda/contracts/entities/task-sync';
import type { WriteTx } from '../../db';
import type { TaskRow, Writer } from '../board';
import { announceHeld, type SyncCtx } from './context';
import type { LinkRow } from './links';
import type { Hold, OutboxRow } from './outbox';
import type { IssueField } from './ports';

/** Why a value waits for the user before it leaves (L17 §5.10.5). */

const TEXTS = new Set<string>(['title', 'description']);
export const isText = (field: string): field is 'title' | 'description' => TEXTS.has(field);

/** Without a link nothing may leave, so everything that could be held is. */
type Allows = Pick<LinkRow, 'push_agent_text' | 'push_agent_comments'>;
const NOTHING: Allows = { push_agent_text: false, push_agent_comments: false };

const isForeign = (by: Writer, task: TaskRow) =>
  by.run !== undefined && by.run.worksOnTaskId !== task.id && by.run.routesTaskId !== task.id;

function reasonOf(
  link: Allows,
  field: IssueField | 'comment',
  { foreign = false, tainted, agent }: { foreign?: boolean; tainted: boolean; agent: boolean },
): TaskHoldReason | undefined {
  if (foreign) return 'other_issue';
  if ((field === 'comment' || isText(field)) && tainted && !link.push_agent_text)
    return 'held_text';
  if (field === 'comment' && agent && !link.push_agent_comments) return 'agent_comment';
  return undefined;
}

/** `key` is the field, or the history entry of a comment. */
export function holdOf(
  ctx: SyncCtx,
  link: Allows | undefined,
  task: TaskRow,
  field: IssueField | 'comment',
  by: Writer,
  key: string = field,
): Hold | undefined {
  const reason = reasonOf(link ?? NOTHING, field, {
    foreign: isForeign(by, task),
    tainted: by.run?.tainted === true,
    agent: by.actor.kind === 'agent',
  });
  return reason === undefined
    ? undefined
    : { field: key, reason, sources: [...(by.run?.taintSources ?? [])], since: ctx.clock.now() };
}

export const isAgent = ({ author }: Pick<OutboxRow, 'author'>): boolean =>
  author.startsWith('agent:');

/** A comment that had no room in the outbox, written when agents could still send theirs. */
export function lateHold(
  ctx: SyncCtx,
  link: LinkRow,
  comment: { eventId: string; author: string },
): Hold | undefined {
  const reason = reasonOf(link, 'comment', { tainted: false, agent: isAgent(comment) });
  return reason && { field: comment.eventId, reason, sources: [], since: ctx.clock.now() };
}

/** The user took back what agents may send, so what still waits asks again (R4703). */
export function holdWaiting(ctx: SyncCtx, tx: WriteTx, link: LinkRow): void {
  for (const row of ctx.outbox.ofLink(link.id)) {
    if (row.state !== 'pending') continue;
    const reason = reasonOf(link, row.field, { tainted: row.tainted === 1, agent: isAgent(row) });
    if (reason === undefined) continue;
    const { eventId } = row.value;
    const hold = { field: eventId ?? row.field, reason, sources: [], since: ctx.clock.now() };
    ctx.outbox.putHold(tx, row.task_id, hold, row.value_hash);
    ctx.outbox.change(tx, row.id, { state: 'awaiting-user', hold_reason: reason });
    if (eventId !== undefined)
      ctx.board.writes.external.event(tx, eventId, { pushState: 'awaiting-user' });
    announceHeld(ctx, tx, row, reason);
    ctx.board.writes.external.touched(tx, row.task_id);
  }
}

/** The tracker took a value. A newer one that waits for the user keeps its hold (§4.6). */
export function releaseHold(ctx: SyncCtx, tx: WriteTx, task: TaskRow, field: IssueField): void {
  const waits = ctx.outbox.waiting(task.id, field)?.hold_reason ?? null;
  if (waits !== null) return;
  const hold = ctx.outbox.hold(task.id, field);
  // A newer value had no room in the outbox. It is still to come, with its hold.
  if (hold && ctx.board.reads.external.unsentFields(task.id).includes(field)) return;
  ctx.outbox.dropHold(tx, task.id, field);
}

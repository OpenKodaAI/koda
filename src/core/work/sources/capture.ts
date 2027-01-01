import { createHash } from 'node:crypto';
import type { WriteTx } from '../../db';
import type { LocalEdit, TaskRow, TaskSyncHooks, UnsentComment, Writer } from '../board';
import { announceHeld, endRow, linkChanged, type SyncCtx } from './context';
import { dayOf } from './due';
import { agreedOf, fieldHash, hashOf, labelsForm, type Agreed } from './fields';
import { holdOf, isText, lateHold } from './holds';
import type { LinkRow } from './links';
import type { Hold, OutboxRow, PushValue } from './outbox';
import type { IssueField, UpstreamSelf } from './ports';
import { labelsOf, selfOf } from './self';

/** Puts what changed in Koda into the outbox, in the transaction of the change (L17 §5.10.5). */

export const COMMENT_MAX = 10_000;

/** The value of a field as the tracker would get it. Undefined: Koda keeps it for itself. */
export function pushValue(
  ctx: SyncCtx,
  link: LinkRow,
  task: TaskRow,
  field: IssueField,
  agreed: Agreed,
  self: UpstreamSelf | undefined = selfOf(ctx, link.account_id),
): PushValue | undefined {
  switch (field) {
    case 'title':
      return { to: task.title };
    case 'description':
      return { to: task.description };
    case 'priority':
      return { to: task.priority };
    case 'due':
      return { to: task.due_at === null ? '' : dayOf(task.due_at, ctx.zone()) };
    case 'state': {
      const to = link.state_map.out[task.state_id as keyof typeof link.state_map.out];
      return to ? { to, shown: task.state_id } : undefined;
    }
    case 'labels': {
      // A task has room for fewer labels than an issue. One it never showed was not taken off.
      const { names: base = [], kept = [] } = agreed;
      const now = ctx.board.reads.external.labels(task.id);
      const hidden = base.filter((name) => !kept.includes(name));
      return { to: labelsForm([...hidden, ...now]), base };
    }
    case 'assignee':
      if (!link.assign_upstream || task.assignee_agent_id === null || !self) return undefined;
      return { to: self.id, shown: self.name };
  }
}

const authorOf = ({ actor }: Pick<Writer, 'actor'>) =>
  actor.kind === 'agent' ? `agent:${actor.agentId}` : actor.kind;

/** An id the tracker takes from us, the same for every attempt: a UUID v5 of the row's id. */
export function uuidOf(id: string): string {
  const namespace = Buffer.from('6ba7b8119dad11d180b400c04fd430c8', 'hex');
  const bytes = createHash('sha1').update(namespace).update(id).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

export function linkOf(ctx: SyncCtx, task: TaskRow): LinkRow | undefined {
  return task.external_link_id === null ? undefined : ctx.links.get(task.external_link_id);
}

/** Remembers that a field changed while there was no room for its row. */
function noRoom(
  ctx: SyncCtx,
  tx: WriteTx,
  task: TaskRow,
  field: IssueField | 'comment',
  at: number,
) {
  // The change may be one of several in this transaction, so the row is read again.
  const agreed = agreedOf(ctx.board.reads.find(task.id)?.external_hashes ?? null);
  const unsent = { ...agreed.unsent, [field]: at };
  ctx.board.writes.external.remember(tx, task.id, {
    external_hashes: JSON.stringify({ ...agreed, unsent }),
  });
}

/** Queues the value a field has now. */
export function queueField(
  ctx: SyncCtx,
  tx: WriteTx,
  input: {
    link: LinkRow;
    task: TaskRow;
    field: IssueField;
    author: string;
    tainted: boolean;
    at: number;
    /** A new hold of this write. */
    hold?: Hold | undefined;
  },
): void {
  const { link, task, field, at } = input;
  const agreed = agreedOf(task.external_hashes);
  const value = pushValue(ctx, link, task, field, agreed);
  const before = ctx.outbox.waiting(task.id, field);
  if (!value) {
    // What waits says something that the task no longer says.
    if (before) endRow(ctx, tx, before, 'dropped', 'replaced');
    return;
  }
  const hash = fieldHash(link.source, field, value.to);
  const base = agreed[field] ?? null;
  const sending = ctx.outbox
    .ofTask(task.id)
    .some((row) => row.field === field && row.state === 'sending');
  if (hash === base && !sending) {
    // Both sides have it, so there is nothing to send and nothing left to ask about.
    if (before) endRow(ctx, tx, before, 'dropped', 'replaced');
    ctx.outbox.dropHold(tx, task.id, field);
    return;
  }
  const held = ctx.outbox.hold(task.id, field);
  // The user has just chosen this very value.
  if (before?.state === 'pending' && before.value_hash === hash && !held && !input.hold) return;
  const hold: Hold | undefined =
    held && input.hold
      ? { ...held, sources: [...new Set([...held.sources, ...input.hold.sources])] }
      : (held ?? input.hold);
  if (hold) ctx.outbox.putHold(tx, task.id, hold, hash);
  if (!before && ctx.outbox.isFull(link.id)) {
    noRoom(ctx, tx, task, field, at);
    return;
  }
  if (before) endRow(ctx, tx, before, 'dropped', 'replaced');
  const inherits = before?.state === 'conflict' && !hold;
  const row: OutboxRow = {
    id: ctx.ids.next('tso'),
    task_id: task.id,
    link_id: link.id,
    field,
    value,
    value_hash: hash,
    base_hash: base,
    author: input.author,
    tainted: Number(input.tainted),
    hold_reason: hold?.reason ?? null,
    koda_at: at,
    marker: null,
    remote_id: null,
    state: hold ? 'awaiting-user' : inherits ? 'conflict' : 'pending',
    conflict_since: inherits ? before.conflict_since : null,
    attempts: 0,
    last_error: null,
    created_at: at,
  };
  ctx.outbox.insert(tx, row);
  if (hold) announceHeld(ctx, tx, row, hold.reason);
}

/** Queues a comment. It never replaces another one. */
export function queueComment(
  ctx: SyncCtx,
  tx: WriteTx,
  input: {
    link: LinkRow;
    task: TaskRow;
    eventId: string;
    text: string;
    author: string;
    tainted: boolean;
    at: number;
    hold?: Hold | undefined;
  },
): void {
  const { link, task, eventId, author, hold, at } = input;
  const agent = author.startsWith('agent:') ? ctx.agents.get(author.slice(6))?.name : undefined;
  const to = agent === undefined ? input.text : `[${agent}] ${input.text}`;
  const pushState = hold ? 'awaiting-user' : 'pending';
  ctx.board.writes.external.event(tx, eventId, { pushState });
  if (hold) ctx.outbox.putHold(tx, task.id, hold, hashOf(to));
  if (ctx.outbox.isFull(link.id)) {
    noRoom(ctx, tx, task, 'comment', at);
    return;
  }
  const id = ctx.ids.next('tso');
  const row: OutboxRow = {
    id,
    task_id: task.id,
    link_id: link.id,
    field: 'comment',
    value: { to, eventId },
    value_hash: hashOf(to),
    base_hash: null,
    author,
    tainted: Number(input.tainted),
    hold_reason: hold?.reason ?? null,
    koda_at: at,
    marker: link.source === 'linear' ? uuidOf(id) : id,
    remote_id: null,
    state: pushState,
    conflict_since: null,
    attempts: 0,
    last_error: null,
    created_at: at,
  };
  ctx.outbox.insert(tx, row);
  if (hold) announceHeld(ctx, tx, row, hold.reason);
}

/** Tries again what found no room (§2.2). A hold made then still counts. */
export function queueUnsent(ctx: SyncCtx, tx: WriteTx, link: LinkRow, task: TaskRow): void {
  const agreed = agreedOf(task.external_hashes);
  const { unsent, ...rest } = agreed;
  if (!unsent) return;
  const row = { ...task, external_hashes: JSON.stringify(rest) };
  ctx.board.writes.external.remember(tx, task.id, { external_hashes: row.external_hashes });
  const { comment, ...fields } = unsent;
  for (const [field, at] of Object.entries(fields) as [IssueField, number][])
    queueField(ctx, tx, { link, task: row, field, author: 'system', tainted: false, at });
  if (comment === undefined) return;
  const author = (event: UnsentComment) =>
    event.actor_kind === 'agent' && event.actor_agent_id !== null
      ? `agent:${event.actor_agent_id}`
      : event.actor_kind;
  for (const event of ctx.board.reads.external.unsentComments(task.id)) {
    const hold =
      ctx.outbox.hold(task.id, event.id) ??
      lateHold(ctx, link, { eventId: event.id, author: author(event) });
    queueComment(ctx, tx, {
      link,
      task: row,
      eventId: event.id,
      text: event.text,
      author: author(event),
      tainted: hold?.reason === 'held_text',
      at: event.at,
      hold,
    });
  }
}

/** Remembers whose words are in a text that does not leave now. */
function keepHold(
  ctx: SyncCtx,
  tx: WriteTx,
  link: LinkRow | undefined,
  task: TaskRow,
  field: 'title' | 'description',
  by: Writer,
): void {
  const source = task.source === 'jira' ? 'jira' : 'linear';
  const hash = fieldHash(source, field, task[field]);
  if (hash === agreedOf(task.external_hashes)[field]) {
    ctx.outbox.dropHold(tx, task.id, field);
    return;
  }
  const hold = holdOf(ctx, link, task, field, by) ?? ctx.outbox.hold(task.id, field);
  if (hold) ctx.outbox.putHold(tx, task.id, hold, hash);
}

export function syncHooks(ctx: SyncCtx): TaskSyncHooks {
  const wake = (tx: WriteTx, link: LinkRow) => {
    linkChanged(ctx, tx, link);
    tx.afterCommit(() => ctx.wake(link.account_id));
  };
  return {
    edited({ task, fields, by }: LocalEdit, tx) {
      const link = linkOf(ctx, task);
      if (!link?.two_way) {
        // The link may write later, and a word of an agent is then still in the text (R4702).
        for (const field of task.external_account_id === null ? [] : fields.filter(isText))
          keepHold(ctx, tx, link, task, field, by);
        return;
      }
      if (fields.includes('labels')) adoptKnown(ctx, tx, link, task);
      for (const field of fields)
        queueField(ctx, tx, {
          link,
          task: ctx.board.reads.find(task.id) ?? task,
          field,
          author: authorOf(by),
          tainted: by.run?.tainted ?? false,
          at: ctx.clock.now(),
          hold: holdOf(ctx, link, task, field, by),
        });
      wake(tx, link);
    },
    commented({ task, eventId, text, by }, tx) {
      const link = linkOf(ctx, task);
      if (!link?.two_way) return;
      queueComment(ctx, tx, {
        link,
        task,
        eventId,
        text,
        author: authorOf(by),
        tainted: by.run?.tainted ?? false,
        at: ctx.clock.now(),
        hold: holdOf(ctx, link, task, 'comment', by, eventId),
      });
      wake(tx, link);
    },
  };
}

/**
 * A label somebody adds here goes to the tracker only when it is known to exist there. Koda never
 * makes one, so no text of an agent leaves as the name of a label (R4283).
 */
function adoptKnown(ctx: SyncCtx, tx: WriteTx, link: LinkRow, task: TaskRow): void {
  const { ownLabels, knownLabels } = ctx.board.reads.external;
  const own = ownLabels(task.id);
  if (own.length === 0) return;
  const known = new Set([
    ...(agreedOf(task.external_hashes).names ?? []),
    ...knownLabels(link.account_id),
    ...labelsOf(ctx, link.id),
  ]);
  ctx.board.writes.external.adoptLabels(
    tx,
    task.id,
    own.filter((name) => known.has(name)),
  );
}

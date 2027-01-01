import type { KodaErrorCode } from '@koda/contracts/errors';
import type { WriteTx } from '../../db';
import type { TaskRow } from '../board';
import { canonicalMarkdown } from './adf-read';
import { commentSent } from './comments';
import { announceConflict, announceHeld, endRow, type SyncCtx } from './context';
import { ATTEMPTS, failureOf, waitAfter, type Failure } from './failures';
import { agreedOf, hashesOf, valuesOf } from './fields';
import type { LinkRow } from './links';
import { keepPushed, mergeIssue } from './merge';
import type { OutboxRow } from './outbox';
import type { IssueField, SourceWrites, UpstreamIssue, UpstreamValue } from './ports';
import { issueIdOf } from './read';
import { trackerLabels } from '../board';

/** Sends one row of the outbox (L17 §4.6, §5.10.5). */

export type Pushed =
  | { kind: 'done' }
  /** The row waits. The next one of its task waits behind it. */
  | { kind: 'wait'; until: number; failure: Failure }
  /** Nothing of the link can be sent now. */
  | { kind: 'stop'; failure?: Failure };
const DONE: Pushed = { kind: 'done' };

const CLIPPED = 'tasks.description_clipped';
const SCOPE = 'tasks.issue_moved';

interface Push {
  ctx: SyncCtx;
  link: LinkRow;
  row: OutboxRow;
  task: TaskRow;
  write: SourceWrites;
  signal: AbortSignal;
}

function refuse(
  { ctx }: Pick<Push, 'ctx'>,
  tx: WriteTx,
  row: OutboxRow,
  code: KodaErrorCode,
): void {
  const { field, value } = row;
  if (field === 'comment') {
    ctx.outbox.change(tx, row.id, { state: 'awaiting-user', last_error: code });
    if (value.eventId !== undefined)
      ctx.board.writes.external.event(tx, value.eventId, { pushState: 'awaiting-user' });
    announceHeld(ctx, tx, row, 'send_failed');
    return;
  }
  if (row.state === 'sending' && ctx.outbox.waiting(row.task_id, field)) {
    // A newer value waits behind it and is decided for itself.
    endRow(ctx, tx, row, 'dropped', 'replaced');
    return;
  }
  ctx.outbox.change(tx, row.id, {
    state: 'conflict',
    conflict_since: ctx.clock.now(),
    last_error: code,
  });
  announceConflict(ctx, tx, row, 'koda');
  ctx.board.writes.external.touched(tx, row.task_id);
}

const values = (names: string) => names.split(',').filter(Boolean);

function changeOf({ field, value }: OutboxRow, names: readonly string[]): UpstreamValue {
  switch (field) {
    case 'priority':
      return { field, value: value.to as Extract<UpstreamValue, { field: 'priority' }>['value'] };
    case 'due':
      return { field, value: value.to || null };
    case 'labels': {
      const to = values(value.to);
      return {
        field,
        add: to.filter((name) => !names.includes(name)),
        remove: names.filter((name) => !to.includes(name)),
      };
    }
    case 'comment':
      return { field: 'title', value: value.to };
    default:
      return { field, value: value.to };
  }
}

/** Whether the issue already has the value, so that an answer that got lost was a yes. */
function arrived({ row, link }: Push, field: IssueField, issue: UpstreamIssue): boolean {
  const up = hashesOf(link.source, valuesOf(issue, trackerLabels))[field];
  return (
    row.value.accepted === true ||
    up === row.value_hash ||
    (field === 'description' &&
      canonicalMarkdown(row.value.to) === canonicalMarkdown(issue.description))
  );
}

/** What a row that was on its way when the Core stopped has become. True when it is over. */
function recover(push: Push, tx: WriteTx, issue: UpstreamIssue): boolean {
  const { ctx, link, row, task } = push;
  if (row.field === 'comment') {
    ctx.outbox.change(tx, row.id, { state: 'pending' });
    return false;
  }
  if (arrived(push, row.field, issue)) {
    mergeIssue(ctx, tx, { link, task, issue, pushed: row });
    return true;
  }
  if (ctx.outbox.waiting(task.id, row.field)) {
    endRow(ctx, tx, row, 'dropped', 'replaced');
    return true;
  }
  ctx.outbox.change(tx, row.id, { state: 'pending' });
  return false;
}

/** Still the same task of the same link, which may write. */
function mayStill({ ctx, link, row, signal }: Push): boolean {
  const now = ctx.links.get(link.id);
  return (
    !signal.aborted &&
    !ctx.stopped() &&
    now?.state === 'active' &&
    now.two_way &&
    ctx.board.reads.find(row.task_id)?.external_link_id === link.id
  );
}

/** Looks once more at the whole issue, then takes the row (§5.10.5). Null: nothing to send. */
function take(push: Push, issue: UpstreamIssue): OutboxRow | null | 'stop' {
  const { ctx, link, row, task } = push;
  return ctx.db.write((tx) => {
    if (!mayStill(push)) return 'stop';
    if (row.state === 'sending' && recover(push, tx, issue)) return null;
    const before = ctx.outbox.get(row.id);
    if (before?.state !== 'pending') return null;
    if (issue.scopeId !== link.scope_id || issue.ref !== task.external_ref) {
      refuse(push, tx, before, SCOPE);
      return null;
    }
    const current = ctx.board.reads.find(task.id) ?? task;
    mergeIssue(ctx, tx, { link, task: current, issue });
    const next = ctx.outbox.get(row.id);
    if (next?.state !== 'pending') return null;
    if (issue.gone) {
      refuse(push, tx, next, 'tasks.external_not_found');
      return null;
    }
    const { clipped } = agreedOf(ctx.board.reads.find(task.id)?.external_hashes ?? null);
    if (next.field === 'description' && clipped === true && next.value.whole !== true) {
      refuse(push, tx, next, CLIPPED);
      return null;
    }
    ctx.outbox.change(tx, row.id, { state: 'sending', attempts: next.attempts + 1 });
    if (next.value.eventId !== undefined)
      ctx.board.writes.external.event(tx, next.value.eventId, { pushState: 'sending' });
    return { ...next, state: 'sending', attempts: next.attempts + 1 };
  });
}

/** The tracker or the way to it failed while the row was on its way. */
function failed(push: Push, row: OutboxRow, error: unknown): Pushed {
  const { ctx, signal } = push;
  // Whether it arrived is found out after the next start.
  if (signal.aborted) return { kind: 'stop' };
  const failure = failureOf(error);
  return ctx.db.write((tx): Pushed => {
    const now = ctx.outbox.get(row.id);
    if (now?.state !== 'sending') return DONE;
    if (failure.kind === 'permanent') {
      refuse(push, tx, now, failure.code);
      return DONE;
    }
    if (failure.kind === 'transient' && now.attempts >= ATTEMPTS) {
      refuse(push, tx, now, failure.code);
      return DONE;
    }
    const newer = row.field !== 'comment' && ctx.outbox.waiting(row.task_id, row.field);
    ctx.outbox.change(tx, row.id, {
      last_error: failure.code,
      ...(newer ? {} : { state: 'pending' as const }),
      ...(failure.kind === 'account' ? { attempts: Math.max(0, now.attempts - 1) } : {}),
    });
    if (row.value.eventId !== undefined)
      ctx.board.writes.external.event(tx, row.value.eventId, { pushState: 'pending' });
    if (failure.kind === 'account') return { kind: 'stop', failure };
    const until = ctx.clock.now() + waitAfter(now.attempts, failure.waitMs);
    return { kind: 'wait', until, failure };
  });
}

async function sendComment(push: Push, row: OutboxRow): Promise<Pushed> {
  const { ctx, link, task, write, signal } = push;
  const { marker } = row;
  if (marker === null) {
    ctx.db.write((tx) => refuse(push, tx, row, 'tasks.external_not_found'));
    return DONE;
  }
  try {
    const target = { issueId: issueIdOf(task), ref: task.external_ref ?? '', marker };
    // An earlier try can have arrived although no answer did.
    const found =
      row.attempts > 1
        ? await write.findComment(link.account_id, { ...target, since: row.created_at }, signal)
        : null;
    const id =
      found ?? (await write.comment(link.account_id, { ...target, text: row.value.to }, signal));
    ctx.db.write((tx) => {
      const now = ctx.outbox.get(row.id);
      if (now && now.state !== 'sent') commentSent(ctx, tx, now, id);
    });
    return DONE;
  } catch (error) {
    return failed(push, row, error);
  }
}

async function sendField(push: Push, row: OutboxRow, issue: UpstreamIssue, readBack: ReadIssue) {
  const { ctx, link, task, write, signal } = push;
  try {
    const target = { id: issue.id, ref: issue.ref, scopeId: issue.scopeId };
    const change = changeOf(row, trackerLabels(issue.labels));
    const refused = await write.change(link.account_id, target, change, signal);
    if (refused !== null) {
      ctx.db.write((tx) => {
        const now = ctx.outbox.get(row.id);
        if (now?.state === 'sending') refuse(push, tx, now, refused);
      });
      return DONE;
    }
  } catch (error) {
    return failed(push, row, error);
  }
  const accepted = { ...row, value: { ...row.value, accepted: true } };
  ctx.db.write((tx) => ctx.outbox.change(tx, row.id, { value: accepted.value }));
  return confirm({ ...push, row: accepted, task }, readBack);
}

/** Reads what the tracker made of a change that it took. Until then the row stays on its way. */
async function confirm(push: Push, readBack: ReadIssue): Promise<Pushed> {
  const { ctx, link, row, signal } = push;
  try {
    const issue = await readBack(signal);
    ctx.db.write((tx) => {
      const now = ctx.outbox.get(row.id);
      const task = ctx.board.reads.find(row.task_id);
      if (now?.state !== 'sending' || !task) return;
      if (issue && !issue.gone) mergeIssue(ctx, tx, { link, task, issue, pushed: now });
      else keepPushed(ctx, tx, task, now);
    });
    return DONE;
  } catch (error) {
    if (signal.aborted) return { kind: 'stop' };
    const failure = failureOf(error);
    return { kind: 'wait', until: ctx.clock.now() + waitAfter(1), failure };
  }
}

export type ReadIssue = (signal: AbortSignal) => Promise<UpstreamIssue | null>;

/** `read` throws what stops the whole link. */
export async function pushRow(
  ctx: SyncCtx,
  link: LinkRow,
  rowId: string,
  read: (task: TaskRow, signal: AbortSignal) => Promise<UpstreamIssue | null>,
  signal: AbortSignal,
): Promise<Pushed> {
  const row = ctx.outbox.get(rowId);
  const task = row && ctx.board.reads.find(row.task_id);
  const { write } = ctx.directories[link.source].api;
  if (!task || !write || (row.state !== 'pending' && row.state !== 'sending')) return DONE;
  const push: Push = { ctx, link, row, task, write, signal };
  if (!mayStill(push)) return { kind: 'stop' };
  const { scope } = agreedOf(task.external_hashes);
  if (row.link_id !== task.external_link_id || (scope !== undefined && scope !== link.scope_id)) {
    ctx.db.write((tx) => refuse(push, tx, row, SCOPE));
    return DONE;
  }
  const issue = await read(task, signal);
  if (!issue) {
    ctx.db.write((tx) => {
      const now = ctx.outbox.get(rowId);
      if (now?.state === 'pending' || now?.state === 'sending')
        refuse(push, tx, now, 'tasks.external_not_found');
    });
    return DONE;
  }
  const taken = take(push, issue);
  if (taken === 'stop') return { kind: 'stop' };
  if (taken === null) return DONE;
  return taken.field === 'comment'
    ? sendComment(push, taken)
    : sendField(push, taken, issue, (again) => read(task, again));
}

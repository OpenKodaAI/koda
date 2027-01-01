import type { TaskPriority } from '@koda/contracts/entities/tasks';
import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { requireState, writerOf, type TaskChange, type TaskRow } from '../board';
import { announceResolved, type SyncCtx } from './context';
import { startOfDay } from './due';
import { agreedOf, fieldHash, hashOf, titleOf } from './fields';
import { isText } from './holds';
import { dropRow } from './lifecycle';
import type { NoteStore } from './notes';
import type { OutboxRow } from './outbox';
import type { IssueField, LinkedSource } from './ports';
import { issueIdOf } from './read';

/** What the user decides about values that wait (L17 §4.6, §5.10.5, §5.10.6). */

type ResolvePush = KodaInputs['tasks']['resolvePush'];
type ResolveConflict = KodaInputs['tasks']['resolveConflict'];

const invalid = (detail: string) => new KodaError('rpc.invalid_input', { detail });

function requireTask(ctx: SyncCtx, id: string): TaskRow {
  const task = ctx.board.reads.find(id);
  if (!task) throw new KodaError('tasks.not_found');
  return task;
}

/** The change that puts a value of the outbox into the task. */
function changeFor(ctx: SyncCtx, tx: WriteTx, row: Pick<OutboxRow, 'field' | 'value'>): TaskChange {
  const { to, shown } = row.value;
  switch (row.field) {
    case 'title':
      return { title: to };
    case 'description':
      return { description: to };
    case 'priority':
      return { priority: to as TaskPriority };
    case 'due':
      return { dueAt: to === '' ? null : startOfDay(to, ctx.zone()) };
    case 'state':
      return shown === undefined
        ? {}
        : { move: { state: requireState(tx, shown), cause: 'external' as const } };
    default:
      return {};
  }
}

function editedText({ field, value }: NonNullable<ResolvePush['edited']>): string {
  if (field === 'title') {
    if (!titleOf(value) || value.length > TASK_LIMITS.titleMax) throw invalid('edited.value');
    return titleOf(value);
  }
  if (field === 'comment') {
    if (!value.trim() || value.length > TASK_LIMITS.commentMax) throw invalid('edited.value');
    return value;
  }
  // Every other value is chosen from a list, at the task itself.
  if (field !== 'description') throw invalid('edited.field');
  return value;
}

const hashIn = (source: LinkedSource, task: TaskRow, field: 'title' | 'description') =>
  fieldHash(source, field, task[field]);

export function resolver(ctx: SyncCtx, notes: NoteStore) {
  function send(
    tx: WriteTx,
    row: OutboxRow,
    edited: string | undefined,
    task: TaskRow,
    principal: Principal,
  ): void {
    const { field } = row;
    const { eventId } = row.value;
    const agent = row.author.startsWith('agent:')
      ? ctx.agents.get(row.author.slice(6))?.name
      : undefined;
    const to =
      edited !== undefined && field === 'comment' && agent !== undefined
        ? `[${agent}] ${edited}`
        : (edited ?? row.value.to);
    const source = ctx.links.require(row.link_id).source;
    ctx.outbox.dropHold(tx, task.id, eventId ?? field);
    ctx.outbox.change(tx, row.id, {
      state: 'pending',
      hold_reason: null,
      last_error: null,
      // Whether an earlier try arrived is still looked up first.
      attempts: Math.min(1, row.attempts),
      ...(edited === undefined
        ? {}
        : {
            value: { ...row.value, to },
            value_hash: field === 'comment' ? hashOf(to) : fieldHash(source, field, to),
            author: 'user',
            tainted: 0,
            koda_at: ctx.clock.now(),
          }),
    });
    announceResolved(ctx, tx, row, 'pushed', false, principal);
    if (eventId !== undefined)
      ctx.board.writes.external.event(tx, eventId, {
        pushState: 'pending',
        ...(edited === undefined ? {} : { text: edited }),
      });
    else if (edited !== undefined)
      ctx.board.writes.edit(
        tx,
        task.id,
        changeFor(ctx, tx, { field, value: { to } }),
        writerOf(principal),
      );
    ctx.board.writes.external.touched(tx, task.id);
  }

  return {
    push(tx: WriteTx, input: ResolvePush, principal: Principal): void {
      const { outboxIds, action, edited } = input;
      const task = requireTask(ctx, input.id);
      const held = ctx.outbox.held(task.id);
      const rows =
        outboxIds === undefined
          ? held
          : [...new Set(outboxIds)].map((id) => {
              const row = held.find((candidate) => candidate.id === id);
              if (!row) throw new KodaError('tasks.push_not_found');
              return row;
            });
      if (rows.length === 0) throw new KodaError('tasks.push_not_found');
      const text = edited && editedText(edited);
      const changed = edited ? rows.filter(({ field }) => field === edited.field) : [];
      if (edited && changed.length !== 1) throw invalid('edited.field');
      for (const row of rows)
        if (action === 'discard') dropRow(ctx, tx, row, { pushState: 'discarded', principal });
        else send(tx, row, changed.includes(row) ? text : undefined, task, principal);
      const accounts = new Set(rows.map((row) => ctx.links.get(row.link_id)?.account_id));
      tx.afterCommit(() => {
        for (const id of accounts) if (id !== undefined) ctx.wake(id);
      });
    },

    conflict(tx: WriteTx, { id, field, keep }: ResolveConflict, principal: Principal): void {
      const task = requireTask(ctx, id);
      const row = ctx.outbox.waiting(id, field);
      if (row?.state !== 'conflict') throw new KodaError('tasks.no_conflict');
      const link = ctx.links.require(row.link_id);
      const agreed = agreedOf(task.external_hashes);
      ctx.outbox.dropHold(tx, id, field);
      if (keep === 'koda') {
        ctx.outbox.change(tx, row.id, {
          state: 'pending',
          conflict_since: null,
          base_hash: agreed[field] ?? null,
          hold_reason: null,
          last_error: null,
          attempts: 0,
          koda_at: ctx.clock.now(),
          value: { ...row.value, whole: true },
        });
        // The task shows what the tracker had. Both sides have the user's choice from now on.
        ctx.board.writes.edit(tx, id, changeFor(ctx, tx, row), writerOf(principal));
      } else {
        ctx.outbox.change(tx, row.id, { state: 'dropped' });
        // A value that was refused, or that was written after the conflict, is still in the task,
        // so the tracker's is read again.
        const same = isText(field) && hashIn(link.source, task, field) === agreed[field];
        if (row.last_error !== null || !same)
          this.readAgain(tx, task, link.account_id, link.scope_id, field);
      }
      ctx.board.writes.external.touched(tx, id);
      tx.afterCommit(() => ctx.wake(link.account_id));
    },

    readAgain(
      tx: WriteTx,
      task: TaskRow,
      accountId: string,
      scope: string,
      field: IssueField,
    ): void {
      const { [field]: _hash, placed, ...agreed } = agreedOf(task.external_hashes);
      const source = task.source === 'jira' ? 'jira' : 'linear';
      ctx.board.writes.external.remember(tx, task.id, {
        external_hashes: JSON.stringify({
          ...agreed,
          // The user gave this text up, so it is not one to keep in the history.
          ...(isText(field) ? { [field]: hashIn(source, task, field) } : {}),
          ...(field === 'state' || placed === undefined ? {} : { placed }),
        }),
      });
      notes.issue(tx, accountId, { id: issueIdOf(task), scope, created: null });
    },
  };
}
export type Resolver = ReturnType<typeof resolver>;

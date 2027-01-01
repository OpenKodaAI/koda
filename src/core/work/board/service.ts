import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { Task } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { applyChange } from './change';
import { addComment } from './comments';
import {
  command,
  notFound,
  requireRunHooks,
  systemWriter,
  writerOf,
  type BoardCtx,
} from './context';
import { createTask } from './create';
import { findEvent, listEvents, UNDO_MS, undoableEvent } from './history';
import {
  addLink,
  answerSuggestion,
  editSubtasks,
  newSubtask,
  removeLink,
  subtaskAt,
  type SubtaskRow,
} from './parts';
import type { Writer } from './ports';
import { countTasks, listTasks, taskDetail, tasksByKey } from './queries';
import { requireTask, type TaskRow } from './rows';
import { namedState, requireState } from './states';

export type TaskServices = NonNullable<WorkServices['tasks']>;

/** Checks an agent before it is assigned; a value that stays is not checked again (§4.3). */
export function assignable(ctx: BoardCtx, id: string | null, current: string | null = null) {
  if (id === null || id === current) return id;
  const agent = ctx.agents.get(id);
  if (!agent) throw new KodaError('tasks.agent_not_found');
  if (agent.archived) throw new KodaError('agent.archived');
  return id;
}

/** An agent, or the lead, who first has to decide (§5.3). */
function assignment(
  ctx: BoardCtx,
  value: string | null | undefined,
  current: string | null = null,
): { assignee?: string | null; lead?: boolean } {
  if (value === undefined) return {};
  if (value !== 'lead') return { assignee: assignable(ctx, value, current) };
  if (ctx.agents.leadId() === null) throw new KodaError('agent.no_lead');
  requireRunHooks(ctx);
  return { lead: true };
}

function requireRepo(ctx: BoardCtx, repoId: string | undefined): void {
  if (repoId !== undefined && !ctx.repoExists(repoId)) throw new KodaError('code.repo_not_found');
}

const time = (iso: string): number => Date.parse(iso);

/** Puts a task back where a rule took it from (§5.7). It is no new entry and starts no run. */
function undoMove(ctx: BoardCtx, tx: WriteTx, eventId: string): TaskRow {
  const event = findEvent(tx, eventId);
  if (!event) throw notFound('event');
  if (event.via !== null && event.undone_at === null && ctx.clock.now() - event.at > UNDO_MS)
    throw new KodaError('tasks.undo_expired');
  if (undoableEvent(ctx, tx, event.task_id)?.id !== event.id || event.from_state_id === null)
    throw new KodaError('tasks.undo_stale');
  tx.conn
    .prepare('update task_events set undone_at = ? where id = ?')
    .run(ctx.clock.now(), event.id);
  const state = requireState(tx, event.from_state_id);
  const row = requireTask(tx, event.task_id);
  return applyChange(ctx, tx, row, { move: { state, cause: 'undo' } }, systemWriter());
}

/** `tasks.*` without the procedures that start a run or talk to a vendor (L17 §3.1, §3.2). */
export function taskServices(ctx: BoardCtx): TaskServices {
  /** One transaction that answers the whole task. */
  const change = (fn: (tx: WriteTx) => { id: string }) =>
    command<Task>(ctx, (tx) => taskDetail(ctx, fn(tx).id));
  const onSubtask = (
    input: { id: string; subtaskId: string },
    writer: Writer,
    edit: (row: SubtaskRow, rows: SubtaskRow[], at: number) => void,
  ) =>
    change((tx) =>
      editSubtasks(ctx, tx, input.id, writer, (rows) => {
        const at = subtaskAt(rows, input.subtaskId);
        const row = rows[at];
        if (row) edit(row, rows, at);
        return rows;
      }),
    );

  return {
    list: (input) => listTasks(ctx, input),
    get: ({ id }) => taskDetail(ctx, id),
    events(input) {
      requireTask(ctx.db, input.taskId);
      return listEvents(ctx, input.taskId, input);
    },
    counts: () => countTasks(ctx.db),
    byKey: ({ keys }) => tasksByKey(ctx, keys),

    create: (input, caller) =>
      change((tx) => {
        const writer = writerOf(caller.principal);
        const { assigneeAgentId, dueAt, start, ...fields } = input;
        requireRepo(ctx, input.repoId);
        const who = assignment(ctx, assigneeAgentId);
        if (start) {
          if (!who.assignee && !who.lead) throw new KodaError('tasks.no_assignee');
          requireRunHooks(ctx);
        }
        return createTask(
          ctx,
          tx,
          { ...fields, ...who, start: start ?? false, ...(dueAt ? { dueAt: time(dueAt) } : {}) },
          writer,
        );
      }),
    update: (input, caller) =>
      change((tx) => {
        const row = requireTask(tx, input.id);
        if (input.expectedVersion !== undefined && input.expectedVersion !== row.version)
          throw new KodaError('db.conflict');
        const { assigneeAgentId, dueAt, stateId, status, ...fields } = input.patch;
        requireRepo(ctx, fields.repoId);
        const state = namedState(tx, {
          stateId,
          status: status === row.status ? undefined : status,
        });
        return applyChange(
          ctx,
          tx,
          row,
          {
            ...fields,
            ...assignment(ctx, assigneeAgentId, row.assignee_agent_id),
            ...(dueAt === undefined ? {} : { dueAt: dueAt === null ? null : time(dueAt) }),
            ...(state ? { move: { state, cause: 'move' as const } } : {}),
          },
          writerOf(caller.principal),
        );
      }),
    move: (input, caller) =>
      change((tx) =>
        applyChange(
          ctx,
          tx,
          requireTask(tx, input.id),
          {
            move: { state: requireState(tx, input.stateId), place: input.beforeId, cause: 'move' },
          },
          writerOf(caller.principal),
        ),
      ),
    comment: (input, caller) =>
      command(ctx, (tx) =>
        addComment(ctx, tx, { ...input, taskId: input.id }, writerOf(caller.principal)),
      ),

    addSubtask: (input, caller) =>
      change((tx) =>
        editSubtasks(ctx, tx, input.id, writerOf(caller.principal), (rows) => [
          ...rows,
          newSubtask(ctx, input.title),
        ]),
      ),
    renameSubtask: (input, caller) =>
      onSubtask(input, writerOf(caller.principal), (row) => {
        row.title = input.title;
      }),
    toggleSubtask: (input, caller) =>
      onSubtask(input, writerOf(caller.principal), (row) => {
        row.done = 1 - row.done;
      }),
    removeSubtask: (input, caller) =>
      onSubtask(input, writerOf(caller.principal), (_row, rows, at) => {
        rows.splice(at, 1);
      }),
    reorderSubtask: (input, caller) =>
      onSubtask(input, writerOf(caller.principal), (row, rows, at) => {
        if (input.beforeId === input.subtaskId) return;
        rows.splice(at, 1);
        const to = input.beforeId === null ? rows.length : subtaskAt(rows, input.beforeId);
        rows.splice(to, 0, row);
      }),

    addLink: ({ id, kind, label, href }, caller) =>
      change((tx) => addLink(ctx, tx, id, { kind, label, href }, writerOf(caller.principal))),
    removeLink: (input, caller) =>
      change((tx) => removeLink(ctx, tx, input.id, input.linkId, writerOf(caller.principal))),
    acceptLinkSuggestion: (input, caller) =>
      change((tx) =>
        answerSuggestion(
          ctx,
          tx,
          { ...input, taskId: input.id, accept: true },
          writerOf(caller.principal),
        ),
      ),
    dismissLinkSuggestion: (input, caller) =>
      change((tx) =>
        answerSuggestion(
          ctx,
          tx,
          { ...input, taskId: input.id, accept: false },
          writerOf(caller.principal),
        ),
      ),
    undoTransition: ({ eventId }) => change((tx) => undoMove(ctx, tx, eventId)),
  };
}

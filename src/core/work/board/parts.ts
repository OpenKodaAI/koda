import { TASK_LIMITS, type TaskLink } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { applyChange } from './change';
import { isUser, notFound, type BoardCtx } from './context';
import type { Writer } from './ports';
import { requireTask, type TaskRow } from './rows';

/** Subtasks and links of a task (L17 §2.2). Their edits leave no history entry (§5.7). */

export interface SubtaskRow {
  id: string;
  title: string;
  done: number;
}

const subtasksOf = (tx: WriteTx, taskId: string) =>
  tx.conn
    .prepare('select id, title, done from task_subtasks where task_id = ? order by position, id')
    .all(taskId) as SubtaskRow[];

function writeSubtasks(ctx: BoardCtx, tx: WriteTx, taskId: string, rows: readonly SubtaskRow[]) {
  if (rows.length > TASK_LIMITS.subtasks) throw new KodaError('tasks.subtask_limit');
  tx.conn
    .prepare(
      'delete from task_subtasks where task_id = ? and id not in (select value from json_each(?))',
    )
    .run(taskId, JSON.stringify(rows.map((row) => row.id)));
  const put = tx.conn.prepare(
    `insert into task_subtasks (id, task_id, title, done, position, created_at)
     values (?, ?, ?, ?, ?, ?)
     on conflict (id) do update set title = excluded.title, done = excluded.done,
       position = excluded.position`,
  );
  rows.forEach((row, at) => put.run(row.id, taskId, row.title, row.done, at, ctx.clock.now()));
}

/** Changes the list in place; `edit` answers the new list. */
export function editSubtasks(
  ctx: BoardCtx,
  tx: WriteTx,
  taskId: string,
  writer: Writer,
  edit: (rows: SubtaskRow[]) => SubtaskRow[],
): TaskRow {
  const task = requireTask(tx, taskId);
  const before = subtasksOf(tx, taskId);
  const after = edit(before.map((row) => ({ ...row })));
  if (JSON.stringify(after) === JSON.stringify(before)) return task;
  writeSubtasks(ctx, tx, taskId, after);
  return applyChange(ctx, tx, task, { touched: isUser(writer) ? 'parts' : 'text' }, writer);
}

/** The position of a subtask in the list, or `rpc.not_found`. */
export function subtaskAt(rows: readonly SubtaskRow[], id: string): number {
  const at = rows.findIndex((row) => row.id === id);
  if (at < 0) throw notFound('subtask');
  return at;
}

export const newSubtask = (ctx: BoardCtx, title: string, done = false): SubtaskRow => ({
  id: ctx.ids.next('sub'),
  title,
  done: done ? 1 : 0,
});

/** The whole list as an agent sends it; an entry without an id is new. */
export function replaceSubtasks(
  ctx: BoardCtx,
  rows: readonly SubtaskRow[],
  list: readonly { id?: string | undefined; title: string; done: boolean }[],
): SubtaskRow[] {
  const next = list.map(({ id, title, done }) => {
    if (id === undefined) return newSubtask(ctx, title, done);
    subtaskAt(rows, id);
    return { id, title, done: done ? 1 : 0 };
  });
  return next.filter((row, at) => next.findIndex((other) => other.id === row.id) === at);
}

/**
 * Only web addresses and in-app routes (L17 §7). A route starts with one slash: `//host` and
 * `/\host` would leave the app. A control character could hide a scheme from the check.
 */
export function requireHref(href: string): string {
  if ([...href].some((char) => char <= ' ' || char === '\u007f'))
    throw new KodaError('tasks.bad_link');
  if (/^\/(?![/\\])/.test(href)) return href;
  const url = URL.canParse(href) ? new URL(href) : undefined;
  if (!url || !/^https?:\/\//i.test(href) || !['https:', 'http:'].includes(url.protocol))
    throw new KodaError('tasks.bad_link');
  return href;
}

export function addLink(
  ctx: BoardCtx,
  tx: WriteTx,
  taskId: string,
  link: Omit<TaskLink, 'id'>,
  writer: Writer,
): TaskRow {
  const task = requireTask(tx, taskId);
  const href = requireHref(link.href);
  const count = tx.conn
    .prepare('select count(*), coalesce(max(position), -1) from task_links where task_id = ?')
    .raw()
    .get(taskId) as [number, number];
  const known = tx.conn
    .prepare('select id from task_links where task_id = ? and href = ?')
    .pluck()
    .get(taskId, href) as string | undefined;
  if (known === undefined && count[0] >= TASK_LIMITS.links) throw new KodaError('tasks.link_limit');
  tx.conn
    .prepare(
      `insert into task_links (id, task_id, kind, label, href, position) values (?, ?, ?, ?, ?, ?)
       on conflict (task_id, href) do update set kind = excluded.kind, label = excluded.label`,
    )
    .run(ctx.ids.ulid(), taskId, link.kind, link.label, href, count[1] + 1);
  return applyChange(ctx, tx, task, { touched: 'parts' }, writer);
}

export function removeLink(
  ctx: BoardCtx,
  tx: WriteTx,
  taskId: string,
  linkId: string,
  writer: Writer,
): TaskRow {
  const task = requireTask(tx, taskId);
  const gone = tx.conn
    .prepare('delete from task_links where task_id = ? and id = ?')
    .run(taskId, linkId);
  if (gone.changes === 0) throw notFound('link');
  return applyChange(ctx, tx, task, { touched: 'parts' }, writer);
}

/** Answers a suggested branch or pull request (L17 §5.5). Linking it belongs to the run hooks. */
export function answerSuggestion(
  ctx: BoardCtx,
  tx: WriteTx,
  input: { taskId: string; suggestionId: string; accept: boolean },
  writer: Writer,
): TaskRow {
  const task = requireTask(tx, input.taskId);
  const row = tx.conn
    .prepare(
      `update task_link_suggestions set state = ? where id = ? and task_id = ?
         and state = 'pending' returning repo_id as repoId, kind, ref`,
    )
    .get(input.accept ? 'accepted' : 'dismissed', input.suggestionId, task.id) as
    { repoId: string; kind: 'branch' | 'pull-request'; ref: string } | undefined;
  if (!row) throw new KodaError('tasks.suggestion_not_found');
  if (input.accept) ctx.runHooks?.linkAccepted({ taskId: task.id, ...row }, tx);
  return applyChange(ctx, tx, requireTask(tx, task.id), { touched: 'parts' }, writer);
}

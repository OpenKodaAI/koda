import * as z from 'zod';
import {
  TASK_LIMITS,
  type Task,
  type TaskCounts,
  type TaskLinkSuggestion,
  type TaskRef,
} from '@koda/contracts/entities/tasks';
import type { TaskStatus } from '@koda/contracts/entities/workflow';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { Db, WriteTx } from '../../db';
import { toIso } from '../../kernel';
import { invalid, type BoardCtx } from './context';
import { decodeCursor, encodeCursor, fitting } from './cursor';
import { listEvents } from './history';
import { findTask, keyOf, requireTask, TASK_COLUMNS, toTasks, type TaskRow } from './rows';
import { isClosed, statesInOrder } from './states';

type ListInput = KodaInputs['tasks']['list'];

/** "Show closed" goes back this far; a search or a picked state goes back to the start (§5.8). */
const CLOSED_WINDOW_MS = 90 * 24 * 3_600_000;
const LIST_DEFAULT = 200;

const RankCursor = z.tuple([z.literal('r'), z.string(), z.string(), z.string()]);
const TimeCursor = z.tuple([z.literal('u'), z.number().int(), z.string()]);

/** One task with its newest history, as `tasks.get` and every command answer it. */
export function taskDetail(ctx: BoardCtx, taskId: string): Task {
  const [task] = toTasks(ctx, [requireTask(ctx.db, taskId)], true);
  if (!task) throw invalid('taskId');
  const suggestions = ctx.db.conn
    .prepare(
      `select id, repo_id as repoId, kind, ref, found_in as foundIn, created_at as createdAt
         from task_link_suggestions where task_id = ? and state = 'pending'
        order by created_at desc, id desc limit ?`,
    )
    .all(taskId, TASK_LIMITS.pendingSuggestions) as (Omit<TaskLinkSuggestion, 'createdAt'> & {
    createdAt: number;
  })[];
  return {
    ...task,
    events: listEvents(ctx, taskId).items,
    ...(suggestions.length === 0
      ? {}
      : {
          linkSuggestions: suggestions.map((row) => ({ ...row, createdAt: toIso(row.createdAt) })),
        }),
  };
}

interface Where {
  sql: string[];
  params: (string | number)[];
}
interface Filter extends Where {
  /** The part SQLite cannot decide: it folds only ASCII letters. */
  matches(row: TaskRow): boolean;
}

/** The filter of the board (`filterTasks`): every key has to match, any value of a key does. */
function filterOf(ctx: BoardCtx, input: ListInput): Filter {
  const { filters = {} } = input;
  const sql: string[] = [];
  const params: (string | number)[] = [];
  const oneOf = (expression: string, values: readonly string[] | undefined) => {
    if (!values?.length) return;
    sql.push(`${expression} in (select value from json_each(?))`);
    params.push(JSON.stringify(values));
  };
  oneOf("coalesce(t.assignee_agent_id, 'unassigned')", filters.assignees);
  oneOf('t.priority', filters.priorities);
  oneOf('t.source', filters.sources);
  if (filters.labels?.length) {
    sql.push(
      `exists (select 1 from task_labels l where l.task_id = t.id
         and l.name in (select value from json_each(?)))`,
    );
    params.push(JSON.stringify(filters.labels));
  }
  const words = (input.query ?? '').trim().toLowerCase();
  if (!words) {
    // A closed state the user picked by name shows everything it holds.
    sql.push(
      `(t.closed_at is null or t.closed_at >= ? or t.state_id in (select value from json_each(?)))`,
    );
    params.push(ctx.clock.now() - CLOSED_WINDOW_MS, JSON.stringify(filters.states ?? []));
    return { sql, params, matches: () => true };
  }
  const names = ctx.db.conn.prepare('select distinct name from task_labels').pluck();
  const hits = (names.all() as string[]).filter((name) => name.toLowerCase().includes(words));
  const labelled = new Set(
    ctx.db.conn
      .prepare('select task_id from task_labels where name in (select value from json_each(?))')
      .pluck()
      .all(JSON.stringify(hits)) as string[],
  );
  return {
    sql,
    params,
    matches: (row) =>
      row.title.toLowerCase().includes(words) ||
      keyOf(row.key_n).toLowerCase().includes(words) ||
      labelled.has(row.id),
  };
}

/** Up to `limit` matching rows of an ordered query, reading no further than it has to. */
function take(ctx: BoardCtx, filter: Filter, order: string, extra: Where, limit: number) {
  const where = [...extra.sql, ...filter.sql].join(' and ');
  const rows = ctx.db.conn
    .prepare(`select ${TASK_COLUMNS} from tasks t where ${where} order by ${order}`)
    .iterate(...extra.params, ...filter.params) as IterableIterator<TaskRow>;
  const found: TaskRow[] = [];
  for (const row of rows) {
    if (!filter.matches(row)) continue;
    found.push(row);
    if (found.length === limit) break;
  }
  return found;
}

/** Board order: state by state, each by rank (§5.8). */
function byRank(ctx: BoardCtx, filter: Filter, states: string[], input: ListInput, limit: number) {
  let from: { stateId: string; rank: string; id: string } | undefined;
  if (input.cursor !== undefined) {
    const [, stateId, rank, id] = decodeCursor(RankCursor, input.cursor);
    if (!statesInOrder(ctx.db).some((state) => state.id === stateId)) throw invalid('cursor');
    // Its state may have been spread out since; the task then still marks the place.
    const now = findTask(ctx.db, id);
    from = { stateId, rank: now?.state_id === stateId ? now.rank : rank, id };
  }
  const rows: TaskRow[] = [];
  for (const stateId of from ? states.slice(states.indexOf(from.stateId)) : states) {
    const after = from?.stateId === stateId ? from : undefined;
    const extra = {
      sql: ['t.state_id = ?', ...(after ? ['(t.rank, t.id) > (?, ?)'] : [])],
      params: [stateId, ...(after ? [after.rank, after.id] : [])],
    };
    rows.push(...take(ctx, filter, 't.rank, t.id', extra, limit - rows.length));
    if (rows.length === limit) break;
  }
  return rows;
}

/** `tasks.list` (§5.8): the set `filterTasks` picks, in board order or newest change first. */
export function listTasks(ctx: BoardCtx, input: ListInput) {
  const limit = input.limit ?? LIST_DEFAULT;
  const picked = input.filters?.states ?? [];
  const states = statesInOrder(ctx.db)
    .filter((state) => picked.length === 0 || picked.includes(state.id))
    .filter((state) => input.showClosed || picked.includes(state.id) || !isClosed(state.category))
    .map((state) => state.id);
  const filter = filterOf(ctx, input);
  let rows: TaskRow[];
  if (input.sort === 'updated') {
    const after = input.cursor === undefined ? undefined : decodeCursor(TimeCursor, input.cursor);
    const extra = {
      sql: [
        't.state_id in (select value from json_each(?))',
        ...(after ? ['(t.updated_at, t.id) < (?, ?)'] : []),
      ],
      params: [JSON.stringify(states), ...(after ? [after[1], after[2]] : [])],
    };
    rows = take(ctx, filter, 't.updated_at desc, t.id desc', extra, limit + 1);
  } else rows = byRank(ctx, filter, states, input, limit + 1);
  const items = fitting(toTasks(ctx, rows.slice(0, limit), false));
  const last = rows[items.length - 1];
  const more = rows.length > items.length && last !== undefined;
  const cursor = (row: TaskRow) =>
    input.sort === 'updated'
      ? encodeCursor(['u', row.updated_at, row.id])
      : encodeCursor(['r', row.state_id, row.rank, row.id]);
  return { items, nextCursor: more ? cursor(last) : null };
}

/** `tasks.counts` (§3.1). `byLabel` counts every task that carries the label. */
export function countTasks({ conn }: Pick<Db | WriteTx, 'conn'>): TaskCounts {
  const states = conn
    .prepare('select state_id, status, count(*) as n from tasks group by state_id, status')
    .all() as { state_id: string; status: TaskStatus; n: number }[];
  const labels = conn.prepare('select name, count(*) from task_labels group by name').raw();
  const agents = conn
    .prepare(
      `select assignee_agent_id, count(*) from tasks
        where assignee_agent_id is not null and status not in ('done','cancelled')
        group by assignee_agent_id`,
    )
    .raw();
  const sum = (match: (status: TaskStatus) => boolean) =>
    states.reduce((total, row) => total + (match(row.status) ? row.n : 0), 0);
  return {
    byState: Object.fromEntries(states.map((row) => [row.state_id, row.n])),
    byLabel: Object.fromEntries(labels.all() as [string, number][]),
    openByAgent: Object.fromEntries(agents.all() as [string, number][]),
    needsYou: sum((status) => status === 'needs-you'),
    open: sum((status) => !isClosed(status)),
  };
}

export function tasksByKey(ctx: BoardCtx, keys: readonly string[]): Record<string, TaskRef> {
  const rows = ctx.db.conn
    .prepare(
      `select key_n, id, title, status, state_id as stateId from tasks
        where key_n in (select value from json_each(?))`,
    )
    .all(JSON.stringify(keys.map((key) => Number(key.slice('KODA-'.length))))) as (TaskRef & {
    key_n: number;
  })[];
  return Object.fromEntries(rows.map(({ key_n, ...task }) => [keyOf(key_n), task]));
}

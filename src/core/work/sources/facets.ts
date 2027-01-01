import type { Task } from '@koda/contracts/entities/tasks';
import type { TaskPush, TaskSyncState } from '@koda/contracts/entities/task-sync';
import type { Db } from '../../db';
import { toIso } from '../../kernel';
import type { TaskRow } from '../board';
import type { SyncCtx } from './context';
import { agreedOf } from './fields';
import type { Outbox, OutboxRow } from './outbox';

/** What a task shows of its tracker (L17 §9), and what waits for the user. */

type External = NonNullable<Task['external']>;
const LINKED = new Set<string>(['linear', 'jira']);

function stateOf(
  { accounts, links }: Pick<SyncCtx, 'accounts' | 'links'>,
  task: TaskRow,
  rows: readonly OutboxRow[],
): TaskSyncState {
  const account = task.external_account_id && accounts.get(task.external_account_id);
  const link = task.external_link_id === null ? undefined : links.get(task.external_link_id);
  if (!account || account.status !== 'connected' || link?.state === 'disconnected')
    return 'disconnected';
  if (rows.some(({ state }) => state === 'conflict')) return 'conflict';
  if (rows.some(({ state }) => state === 'awaiting-user')) return 'held';
  const unsent = agreedOf(task.external_hashes).unsent;
  return rows.length > 0 || (unsent && Object.keys(unsent).length > 0) ? 'pending' : 'synced';
}

function pushOf(outbox: Outbox, row: OutboxRow): TaskPush {
  const { state, field, value, hold_reason: reason } = row;
  const hold = outbox.hold(row.task_id, value.eventId ?? field);
  return {
    id: row.id as TaskPush['id'],
    field,
    value: value.shown ?? value.to,
    ...(value.eventId === undefined ? {} : { eventId: value.eventId as `tev_${string}` }),
    state: state as TaskPush['state'],
    ...(hold || (reason && state === 'awaiting-user' && row.last_error === null)
      ? { reason: hold?.reason ?? reason ?? undefined }
      : {}),
    ...(hold && hold.sources.length > 0
      ? { sources: hold.sources.map((source) => source.slice(0, 512)) }
      : {}),
    ...(row.last_error === null ? {} : { errorCode: row.last_error }),
    since: toIso(row.conflict_since ?? row.created_at),
  };
}

export function externalFacets(ctx: Pick<SyncCtx, 'accounts' | 'links' | 'outbox' | 'board'>) {
  return {
    of(
      taskIds: readonly string[],
      detail: boolean,
    ): ReadonlyMap<string, Pick<Task, 'external' | 'pushes'>> {
      const found = new Map<string, Pick<Task, 'external' | 'pushes'>>();
      for (const id of taskIds) {
        const task = ctx.board.reads.find(id);
        if (!task || !LINKED.has(task.source)) continue;
        const { external_key: key, external_url: url } = task;
        if (key === null || url === null) continue;
        const rows = ctx.outbox.ofTask(id);
        const assignee = task.external_assignee
          ? (JSON.parse(task.external_assignee) as External['assignee'])
          : undefined;
        const external: External = {
          key,
          url,
          ...(task.external_link_id === null
            ? {}
            : { linkId: task.external_link_id as NonNullable<External['linkId']> }),
          sync: stateOf(ctx, task, rows),
          ...(assignee ? { assignee } : {}),
        };
        found.set(id, {
          external,
          ...(detail && rows.length > 0
            ? { pushes: rows.map((row) => pushOf(ctx.outbox, row)) }
            : {}),
        });
      }
      return found;
    },
  };
}

/** Tasks with values that wait for the user, for the needs-you list (L25 §5.13). */
export function heldPushes({ conn }: Pick<Db, 'conn'>) {
  const select = (where: string) =>
    conn.prepare(
      `select task_id as taskId, link_id as linkId, count(*) as count, min(created_at) as oldestAt
         from task_sync_outbox where state = 'awaiting-user' ${where} group by task_id`,
    );
  type Held = { taskId: string; linkId: string; count: number; oldestAt: number };
  const all = select('');
  const one = select('and task_id = ?');
  return {
    list: () => all.all() as Held[],
    forTask: (taskId: string) => one.get(taskId) as Held | undefined,
  };
}

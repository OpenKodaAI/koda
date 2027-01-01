import type { KodaErrorCode } from '@koda/contracts/errors';
import * as z from 'zod';
import type { TaskHoldReason, TaskPush, TaskSyncField } from '@koda/contracts/entities/task-sync';
import type { Db, WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { IssueField } from './ports';

/** `task_sync_outbox` and `task_field_holds` (L17 §4.6): what waits to be sent to a tracker. */

/** `task_sync_outbox.value`. */
const ValueSchema = z.object({
  /** As the tracker takes it: a text, a state id, a day, a user id, or labels joined by commas. */
  to: z.string(),
  /** What the drawer shows when `to` says nothing to a person: a state of the board, a name. */
  shown: z.string().optional(),
  /** Labels: what the tracker had when the change was made here. */
  base: z.array(z.string()).optional(),
  /** Comments: the history entry. */
  eventId: z.string().optional(),
  /** The tracker took it, but nothing was read back yet. */
  accepted: z.boolean().optional(),
  /** The user chose it over a text that the task cannot hold whole. */
  whole: z.boolean().optional(),
});
export type PushValue = z.infer<typeof ValueSchema>;
export type RowState = TaskPush['state'] | 'sent' | 'dropped';

export interface OutboxRow {
  id: string;
  task_id: string;
  link_id: string;
  field: TaskSyncField;
  value: PushValue;
  value_hash: string;
  base_hash: string | null;
  author: string;
  tainted: number;
  hold_reason: TaskHoldReason | null;
  koda_at: number;
  marker: string | null;
  remote_id: string | null;
  state: RowState;
  conflict_since: number | null;
  attempts: number;
  last_error: KodaErrorCode | null;
  created_at: number;
}

export interface Hold {
  field: string;
  reason: TaskHoldReason;
  sources: string[];
  since: number;
}

const OPEN = "('awaiting-user', 'pending', 'sending', 'conflict')";
const WAITING = "('awaiting-user', 'pending', 'conflict')";
const ORDER = 'order by created_at, id';
export const FULL = 1_000;

type Raw = Omit<OutboxRow, 'value'> & { value: string };
const toRow = (raw: Raw): OutboxRow => ({
  ...raw,
  value: ValueSchema.parse(JSON.parse(raw.value)),
});
const toHold = ({ sources, ...hold }: Omit<Hold, 'sources'> & { sources: string }): Hold => ({
  ...hold,
  sources: z.array(z.string()).parse(JSON.parse(sources)),
});

export function outboxStore({ conn }: Db) {
  const select = (where: string) => {
    const statement = conn.prepare(`select * from task_sync_outbox where ${where}`);
    return {
      all: (...args: unknown[]) => (statement.all(...args) as Raw[]).map(toRow),
      get(...args: unknown[]) {
        const raw = statement.get(...args) as Raw | undefined;
        return raw && toRow(raw);
      },
    };
  };
  const byId = select('id = ?');
  const ofTask = select(`task_id = ? and state in ${OPEN} ${ORDER}`);
  const ofLink = select(`link_id = ? and state in ${OPEN} ${ORDER}`);
  const waiting = select(`task_id = ? and field = ? and state in ${WAITING}`);
  const queue = conn.prepare(
    `select id, task_id from task_sync_outbox
      where link_id = ? and state in ('pending', 'sending') ${ORDER}`,
  );
  const ofEvent = select(
    "task_id = ? and field = 'comment' and json_extract(value, '$.eventId') = ?",
  );
  const byMarker = select('marker = ? and link_id = ?');
  const held = select(`task_id = ? and state = 'awaiting-user' ${ORDER}`);
  const count = conn
    .prepare(`select count(*) from task_sync_outbox where link_id = ? and state in ${OPEN}`)
    .pluck();
  const stale = select(
    `(state = 'awaiting-user' and created_at <= @before)
       or (state = 'conflict' and conflict_since <= @before)`,
  );
  const oldest = conn
    .prepare(
      `select min(case state when 'conflict' then conflict_since else created_at end)
         from task_sync_outbox where state in ('awaiting-user', 'conflict')`,
    )
    .pluck();
  const holds = conn.prepare(
    'select field, reason, sources, since from task_field_holds where task_id = ?',
  );
  const hold = conn.prepare(
    'select field, reason, sources, since from task_field_holds where task_id = ? and field = ?',
  );

  return {
    get: (id: string) => byId.get(id),
    ofTask: (taskId: string) => ofTask.all(taskId),
    ofLink: (linkId: string) => ofLink.all(linkId),
    waiting: (taskId: string, field: IssueField) => waiting.get(taskId, field),
    /** What the worker has to do for a link, oldest first. */
    queue: (linkId: string) => queue.all(linkId) as { id: string; task_id: string }[],
    ofEvent: (taskId: string, eventId: string) => ofEvent.all(taskId, eventId),
    byMarker: (marker: string, linkId: string) => byMarker.get(marker, linkId),
    held: (taskId: string) => held.all(taskId),
    isFull: (linkId: string) => Number(count.get(linkId)) >= FULL,
    stale: (before: number) => stale.all({ before }),
    oldestAnswer: () => oldest.get() as number | null,
    hold(taskId: string, field: string): Hold | undefined {
      const row = hold.get(taskId, field) as Parameters<typeof toHold>[0] | undefined;
      return row && toHold(row);
    },
    holds: (taskId: string) =>
      (holds.all(taskId) as Parameters<typeof toHold>[0][]).map((row) => toHold(row)),

    insert(tx: WriteTx, row: Omit<OutboxRow, 'attempts' | 'last_error' | 'remote_id'>): void {
      tx.conn
        .prepare(
          `insert into task_sync_outbox (id, task_id, link_id, field, value, value_hash, base_hash,
             author, tainted, hold_reason, koda_at, marker, state, conflict_since, created_at)
           values (@id, @task_id, @link_id, @field, @value, @value_hash, @base_hash, @author,
             @tainted, @hold_reason, @koda_at, @marker, @state, @conflict_since, @created_at)`,
        )
        .run({ ...row, value: JSON.stringify(row.value) });
    },
    change(
      tx: WriteTx,
      id: string,
      { value, ...columns }: Partial<OutboxRow> & { sent_at?: number },
    ): void {
      const sets = {
        ...columns,
        ...(value === undefined ? {} : { value: JSON.stringify(value) }),
      };
      const names = Object.keys(sets);
      if (names.length === 0) throw new KodaError('core.internal', { detail: 'empty push write' });
      tx.conn
        .prepare(
          `update task_sync_outbox set ${names.map((name) => `${name} = ?`).join(', ')} where id = ?`,
        )
        .run(...Object.values(sets), id);
    },
    putHold(
      tx: WriteTx,
      taskId: string,
      { field, reason, sources, since }: Hold,
      valueHash: string,
    ): void {
      tx.conn
        .prepare(
          `insert into task_field_holds (task_id, field, value_hash, reason, sources, since)
           values (?, ?, ?, ?, ?, ?) on conflict (task_id, field) do update set
             value_hash = excluded.value_hash, reason = excluded.reason, sources = excluded.sources`,
        )
        .run(taskId, field, valueHash, reason, JSON.stringify(sources.slice(0, 20)), since);
    },
    dropHold(tx: WriteTx, taskId: string, field: string): void {
      tx.conn
        .prepare('delete from task_field_holds where task_id = ? and field = ?')
        .run(taskId, field);
    },
  };
}
export type Outbox = ReturnType<typeof outboxStore>;

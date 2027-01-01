import * as z from 'zod';
import type { TaskActor, TaskEvent } from '@koda/contracts/entities/tasks';
import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { Db, WriteTx } from '../../db';
import { toIso } from '../../kernel';
import type { BoardCtx } from './context';
import { decodeCursor, encodeCursor, fitting } from './cursor';
import type { MoveVia, Writer } from './ports';

/** How long a move that a rule made can be taken back (L17 §5.7). */
export const UNDO_MS = 10 * 60_000;

export interface EventRow {
  id: string;
  task_id: string;
  at: number;
  actor_kind: TaskActor['kind'];
  actor_agent_id: string | null;
  external_author: string | null;
  code: string;
  text: string | null;
  via: TaskEvent['via'] | null;
  from_state_id: string | null;
  undone_at: number | null;
}

const COLUMNS = `id, task_id, at, actor_kind, actor_agent_id, external_author, code, text, via,
  from_state_id, undone_at`;

export interface NewEvent {
  code: string;
  text?: string;
  mentions?: readonly string[];
  fromStateId?: string;
  /** The rule that made the move, with the key that keeps it from moving twice. */
  via?: { trigger: MoveVia; dedupKey: string; seq?: number };
  /** Somebody outside Koda wrote it. The writer is then only who stored it (§5.10.3). */
  external?: { author: string; id: string; at: number };
}

export function writeEvent(
  ctx: BoardCtx,
  tx: WriteTx,
  taskId: string,
  writer: Writer,
  event: NewEvent,
): EventRow {
  const { actor } = writer;
  const { external } = event;
  const id = ctx.ids.next('tev');
  tx.conn
    .prepare(
      `insert into task_events (id, task_id, at, actor_kind, actor_agent_id, external_author,
         external_id, code, text, mentions, via, dedup_key, cause_event_seq, from_state_id)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      taskId,
      external?.at ?? ctx.clock.now(),
      external ? 'external' : actor.kind,
      !external && actor.kind === 'agent' ? actor.agentId : null,
      external?.author ?? null,
      external?.id ?? null,
      event.code,
      event.text ?? null,
      JSON.stringify(event.mentions ?? []),
      event.via?.trigger ?? null,
      event.via?.dedupKey ?? null,
      event.via?.seq ?? null,
      event.fromStateId ?? null,
    );
  return findEvent(tx, id) as EventRow;
}

export function findEvent({ conn }: Pick<Db | WriteTx, 'conn'>, id: string): EventRow | undefined {
  return conn.prepare(`select ${COLUMNS} from task_events where id = ?`).get(id) as
    EventRow | undefined;
}

export const statusCode = (stateId: string): string => `::status:${stateId}`;

/**
 * The one move of the task that `tasks.undoTransition` still accepts: its newest move, made by a
 * rule at most ten minutes ago, with the task still where the rule put it (L17 §5.7).
 */
export function undoableEvent(
  ctx: BoardCtx,
  db: Pick<Db | WriteTx, 'conn'>,
  taskId: string,
): EventRow | undefined {
  const row = db.conn
    .prepare(
      `select ${COLUMNS} from task_events
        where task_id = ? and from_state_id is not null and undone_at is null
        order by at desc, id desc limit 1`,
    )
    .get(taskId) as EventRow | undefined;
  if (!row || row.via === null || ctx.clock.now() - row.at > UNDO_MS) return undefined;
  const stateId = db.conn
    .prepare(
      `select state_id from tasks where id = ?
          and exists (select 1 from workflow_states where id = ?)`,
    )
    .pluck()
    .get(taskId, row.from_state_id);
  return typeof stateId === 'string' && row.code === statusCode(stateId) ? row : undefined;
}

function actorOf(row: EventRow): TaskActor {
  if (row.actor_kind === 'agent' && row.actor_agent_id !== null)
    return { kind: 'agent', agentId: row.actor_agent_id as `agt_${string}` };
  if (row.actor_kind === 'external' && row.external_author)
    return { kind: 'external', name: row.external_author };
  return { kind: row.actor_kind === 'user' ? 'user' : 'system' };
}

export function toEvent(row: EventRow, undoableId?: string): TaskEvent {
  return {
    id: row.id as TaskEvent['id'],
    at: toIso(row.at),
    actor: actorOf(row),
    code: row.code,
    text: row.text ?? '',
    ...(row.via === null ? {} : { via: row.via }),
    ...(row.id === undoableId ? { undoable: true } : {}),
  };
}

/** The newest comments, oldest of them first. They are what a run reads (§5.3). */
export function newestComments({ conn }: Pick<Db, 'conn'>, taskId: string, limit: number) {
  const rows = conn
    .prepare(
      `select ${COLUMNS} from task_events where task_id = ? and code = '::comment'
        order by at desc, id desc limit ?`,
    )
    .all(taskId, limit) as EventRow[];
  return rows.reverse().map((row) => toEvent(row));
}

/** Ids of the comments that were copied from the tracker. */
export const externalComments = ({ conn }: Pick<Db, 'conn'>, taskId: string) =>
  conn
    .prepare(
      `select external_id from task_events
        where task_id = ? and code = '::comment' and external_id is not null`,
    )
    .pluck()
    .all(taskId) as string[];

/** Whether the tracker last said that the issue is closed. An import starts as open. */
export function upstreamState({ conn }: Pick<Db, 'conn'>, taskId: string): 'open' | 'closed' {
  const code = conn
    .prepare(
      `select code from task_events where task_id = ?
          and code in ('::external:closed', '::external:reopened')
        order by at desc, rowid desc limit 1`,
    )
    .pluck()
    .get(taskId);
  return code === '::external:closed' ? 'closed' : 'open';
}

const Cursor = z.tuple([z.number().int(), z.string()]);

/** Newest first. A move that was taken back leaves the history, as on the board (R4147). */
export function listEvents(
  ctx: BoardCtx,
  taskId: string,
  options: { cursor?: string | undefined; limit?: number | undefined } = {},
): { items: TaskEvent[]; nextCursor: string | null } {
  const limit = options.limit ?? TASK_LIMITS.eventsInDetail;
  const after = options.cursor === undefined ? undefined : decodeCursor(Cursor, options.cursor);
  const rows = ctx.db.conn
    .prepare(
      `select ${COLUMNS} from task_events where task_id = ? and undone_at is null
          ${after ? 'and (at, id) < (?, ?)' : ''} order by at desc, id desc limit ?`,
    )
    .all(taskId, ...(after ?? []), limit + 1) as EventRow[];
  const undoable = undoableEvent(ctx, ctx.db, taskId)?.id;
  const items = fitting(rows.slice(0, limit).map((row) => toEvent(row, undoable)));
  const last = rows[items.length - 1];
  return {
    items,
    nextCursor: rows.length > items.length && last ? encodeCursor([last.at, last.id]) : null,
  };
}

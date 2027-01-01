import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { rankBetween, spread } from './rank';

/** `undefined` puts the task first in the state, null last, an id right before that task. */
export type Place = string | null | undefined;

interface Neighbours {
  before: string | null;
  after: string | null;
}

function neighbours(tx: WriteTx, stateId: string, taskId: string, place: Place): Neighbours {
  const edge = (order: 'asc' | 'desc') =>
    (tx.conn
      .prepare(
        `select rank from tasks where state_id = ? and id <> ? order by rank ${order}, id ${order} limit 1`,
      )
      .pluck()
      .get(stateId, taskId) as string | undefined) ?? null;
  if (place === undefined) return { before: null, after: edge('asc') };
  const target =
    place === null
      ? undefined
      : (tx.conn
          .prepare('select rank from tasks where id = ? and state_id = ? and id <> ?')
          .pluck()
          .get(place, stateId, taskId) as string | undefined);
  // A task that has just left the state is no neighbour, so the end is the safe answer.
  if (target === undefined) return { before: edge('desc'), after: null };
  const before = tx.conn
    .prepare('select max(rank) from tasks where state_id = ? and id <> ? and rank < ?')
    .pluck()
    .get(stateId, taskId, target) as string | null;
  return { before, after: target };
}

function spreadState(tx: WriteTx, stateId: string): void {
  const ids = tx.conn
    .prepare('select id from tasks where state_id = ? order by rank, id')
    .pluck()
    .all(stateId) as string[];
  const update = tx.conn.prepare('update tasks set rank = ? where id = ?');
  spread(ids.length).forEach((rank, index) => update.run(rank, ids[index]));
}

/**
 * The rank of a task at `place`. It runs in the transaction that writes the rank, on the only
 * writer, so two tasks never get the same one. A state without room is spread out first: the order
 * stays, so no client has to hear about it.
 */
export function rankAt(tx: WriteTx, stateId: string, taskId: string, place: Place): string {
  const find = () => {
    const { before, after } = neighbours(tx, stateId, taskId, place);
    return rankBetween(before, after);
  };
  const rank = find();
  if (rank !== undefined) return rank;
  spreadState(tx, stateId);
  const second = find();
  if (second === undefined) throw new KodaError('core.internal', { detail: 'no rank left' });
  return second;
}

/** Whether the task already stands there, so a drop on its own place changes nothing. */
export function standsAt(tx: WriteTx, stateId: string, taskId: string, place: Place): boolean {
  const own = tx.conn.prepare('select rank from tasks where id = ?').pluck().get(taskId) as string;
  const { before, after } = neighbours(tx, stateId, taskId, place);
  return (before === null || before < own) && (after === null || own < after);
}

/** The next `KODA-<n>`. A lost counter row starts again after the newest task (L17 §6). */
export function nextKey(tx: WriteTx): number {
  const next = tx.conn
    .prepare('update task_key_counter set last_n = last_n + 1 where id = 1 returning last_n')
    .pluck();
  const value = next.get() as number | undefined;
  if (value !== undefined) return value;
  tx.conn
    .prepare(
      'insert into task_key_counter (id, last_n) select 1, coalesce(max(key_n), 0) from tasks',
    )
    .run();
  return next.get() as number;
}

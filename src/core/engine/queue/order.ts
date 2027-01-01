import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL, type RunRow } from '../runs/rows';

type Place = Pick<RunRow, 'id' | 'queue_ord'>;

const waitingIn = (tx: WriteTx, sessionId: string) =>
  tx.conn
    .prepare(
      `select id, queue_ord from runs where session_id = ? and status in ${NON_TERMINAL_SQL}
        order by queue_ord`,
    )
    .all(sessionId) as Place[];

/**
 * Moves a run of a session before the ones that wait: behind the head for `runs.promote`
 * (L06 §5.3 rule 7), or before all of them for a retry (rule 4).
 */
export function moveAhead(
  ctx: EngineCtx,
  tx: WriteTx,
  run: { id: string; sessionId: string },
  place: 'first' | 'second',
): void {
  const queue = waitingIn(tx, run.sessionId);
  const behind = place === 'first' ? queue : queue.slice(1);
  if (behind.length === 0 || queue[0]?.id === run.id || behind[0]?.id === run.id) return;
  renumber(ctx, tx, queue, [run.id, ...behind.flatMap((row) => (row.id === run.id ? [] : row.id))]);
}

/** Moves runs of a session right behind another one of it, in the order given (L19 §5.1.1). */
export function moveBehind(
  ctx: EngineCtx,
  tx: WriteTx,
  run: { id: string; session_id: string },
  ids: readonly string[],
): void {
  if (ids.length === 0) return;
  const queue = waitingIn(tx, run.session_id);
  const at = queue.findIndex((row) => row.id === run.id);
  const behind = queue.slice(at + 1).flatMap((row) => (ids.includes(row.id) ? [] : row.id));
  if (at < 0 || behind.length === 0) return;
  renumber(ctx, tx, queue, [...ids, ...behind]);
}

/** The last runs of the queue share their places again, in the order of `ids`. */
function renumber(ctx: EngineCtx, tx: WriteTx, queue: Place[], ids: readonly string[]): void {
  const places = queue.slice(-ids.length).map((row) => row.queue_ord);
  // Shift them past every stored ord first so the renumbering never collides.
  const top = (places.at(-1) ?? 0) + ids.length + 1;
  const set = tx.conn.prepare('update runs set queue_ord = ?, updated_at = ? where id = ?');
  ids.forEach((id, i) => set.run(top + i, ctx.clock.now(), id));
  ids.forEach((id, i) => set.run(places[i], ctx.clock.now(), id));
}

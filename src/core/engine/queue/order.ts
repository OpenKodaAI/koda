import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL, type RunRow } from '../runs/rows';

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
  const queue = tx.conn
    .prepare(
      `select id, queue_ord from runs where session_id = ? and status in ${NON_TERMINAL_SQL}
        order by queue_ord`,
    )
    .all(run.sessionId) as Pick<RunRow, 'id' | 'queue_ord'>[];
  const behind = place === 'first' ? queue : queue.slice(1);
  const base = behind[0]?.queue_ord;
  if (base === undefined || queue[0]?.id === run.id || behind[0]?.id === run.id) return;
  const order = [run.id, ...behind.filter((row) => row.id !== run.id).map((row) => row.id)];
  // Shift them past every stored ord first so the renumbering never collides.
  const top = (queue.at(-1)?.queue_ord ?? 0) + order.length + 1;
  const set = tx.conn.prepare('update runs set queue_ord = ?, updated_at = ? where id = ?');
  order.forEach((id, i) => set.run(top + i, ctx.clock.now(), id));
  order.forEach((id, i) => set.run(base + i, ctx.clock.now(), id));
}

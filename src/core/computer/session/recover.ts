import type { SessionDeps } from './ports';
import { sessionRows, toView, type StoredSession } from './rows';

/**
 * L23 §6: the Core died while these sessions lived. Nothing of them comes back: the driver and the
 * browser are gone, and the call that ran is "outcome unknown" (L06). `settle` lets go of the run
 * in the same transaction.
 */
export function recoverSessions(
  deps: Pick<SessionDeps, 'db' | 'clock' | 'records' | 'feed'> & {
    settle(tx: Parameters<SessionDeps['records']['log']>[0], session: StoredSession): void;
  },
): number {
  const rows = sessionRows(deps.db);
  const open = rows.live();
  for (const row of open)
    deps.db.write((tx) => {
      const actor = { runId: row.run_id, sessionId: row.session_id };
      const reason = 'failed' as const;
      rows.move(tx, row.id, {
        state: 'ended',
        pause_cause: null,
        takeover: null,
        end_reason: reason,
        ended_at: deps.clock.now(),
      });
      deps.records.log(tx, actor, 'computer.ended', 'system', {
        computerSessionId: row.id,
        reason,
      });
      deps.records.publish(
        tx,
        'computer.session_ended',
        'system',
        { computerSessionId: row.id, runId: row.run_id, kind: row.kind, reason },
        row.run_id,
      );
      const ended = rows.get(row.id);
      if (ended) deps.records.show(tx, toView(ended));
      deps.settle(tx, row);
      deps.feed.append(tx, [{ topic: 'computer', entityId: row.id, op: 'upsert' }]);
    });
  return open.length;
}

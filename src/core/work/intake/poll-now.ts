import type { EventIntakeDeps } from './ports';
import type { Interests } from './interest';
import type { PollRow } from './rows';

/**
 * "Sync now" for the events of connected apps (L22 §5.6, R4413): makes the polls of these accounts
 * due. The wait that a vendor asked for and the slowest pace of its source still hold.
 */
export function createPollNow(
  deps: Pick<EventIntakeDeps, 'db' | 'clock'> & {
    interests: Interests;
    /** The rows that can be read at all. */
    rows(): PollRow[];
    busy(poll: PollRow): boolean;
    /** Starts what is due. */
    arm(): void;
  },
) {
  const { db, clock } = deps;
  const started = (accountId: string) =>
    db.conn
      .prepare("select last_started_at from sync_jobs where id = 'integration-events:' || ?")
      .pluck()
      .get(accountId) as number | null | undefined;

  function waits(poll: PollRow, now: number): boolean {
    if (poll.last_error === 'rpc.rate_limited' && poll.next_poll_at > now) return true;
    const least = deps.interests.sourceOf(poll.source)?.minPollSeconds ?? 0;
    return (started(poll.account_id) ?? 0) + least * 1_000 > now;
  }

  return (jobIds?: readonly string[]): { started: number } => {
    const now = clock.now();
    const asked = deps
      .rows()
      .filter(
        (poll) =>
          (jobIds?.includes(`integration-events:${poll.account_id}`) ?? true) &&
          (deps.busy(poll) || !waits(poll, now)),
      );
    const due = asked.filter((poll) => !deps.busy(poll));
    if (due.length > 0)
      db.write((tx) => {
        const statement = tx.conn.prepare(
          `update event_polls set next_poll_at = ?
            where source = ? and account_id = ? and resource = ?`,
        );
        for (const poll of due) statement.run(now, poll.source, poll.account_id, poll.resource);
      });
    deps.arm();
    // A job is one account, whatever it reads.
    return { started: new Set(asked.map((poll) => poll.account_id)).size };
  };
}

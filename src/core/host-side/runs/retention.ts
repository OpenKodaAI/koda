import type { Clock, Logger } from '../../kernel';
import type { Db } from '../../db';
import type { HostEngine } from './ports';
import type { LinkState } from '../link';

/**
 * What a host lets go of after a time (L24b §5.23). A session goes only when its desktop has read
 * all of it and closed it, or deleted it there. An open one stays whatever its age.
 */

const DAY = 86_400_000;
/** A host without work exits after hours, so it does not wait a day for the first look. */
const FIRST_MS = 10 * 60_000;
const KEPT_MS = 30 * DAY;
/** The share of a month is counted over these runs, and a month can have 31 days (§5.33.7). */
const AUTONOMOUS_MS = 32 * DAY;

/** Nothing may still work in it, wait for it or read its history. */
const OVER = `select l.session_id from link_sessions l join sessions s on s.id = l.session_id
  where l.closed_at is not null
    and (l.delete_it = 1 or (l.acked_seq >= s.last_seq and l.closed_at <= @closedBefore))
    and not exists (select 1 from runs r where r.session_id = s.id
      and r.status not in ('completed', 'failed', 'cancelled'))
    and not exists (select 1 from sessions c where c.parent_session_id = s.id and c.seed = 'inherit')
    and not exists (select 1 from deferred_home_calls d join runs r on r.id = d.run_id
      where r.session_id = s.id and d.state = 'pending')
  order by s.rowid desc limit 100`;

/** The newest one stays: the desktop counts from the highest number (§5.16). */
const RUNS = `delete from link_runs
  where run_seq < (select max(run_seq) from link_runs)
    and created_at < @before
    and (kind <> 'autonomous' or created_at < @longBefore)
    and run_id not in (select id from runs)`;

export function createLinkRetention(deps: {
  db: Db;
  clock: Clock;
  logger: Pick<Logger, 'warn'>;
  engine: Pick<HostEngine, 'given'>;
  state: Pick<LinkState, 'get'>;
}) {
  const { db, clock, engine, state } = deps;
  const over = db.conn.prepare<[{ closedBefore: number }]>(OVER).pluck();

  function prune(): void {
    const now = clock.now();
    // A desktop that never said hello has no session here.
    const kept = state.get('closedSessionRetentionMs') ?? KEPT_MS;
    for (;;) {
      const gone = over.all({ closedBefore: now - kept }) as string[];
      if (gone.length === 0) break;
      db.write((tx) => {
        for (const id of gone) engine.given.forget(tx, id);
      });
    }
    db.write(({ conn }) => {
      conn.prepare(RUNS).run({ before: now - KEPT_MS, longBefore: now - AUTONOMOUS_MS });
      conn.prepare('delete from link_tombstones where at < ?').run(now - KEPT_MS);
    });
  }
  function daily(): void {
    cancel = clock.setTimer(DAY, daily);
    try {
      prune();
    } catch (error) {
      deps.logger.warn('what this host no longer needs could not be deleted', { error });
    }
  }
  let cancel = clock.setTimer(FIRST_MS, daily);
  return { prune, stop: () => cancel() };
}

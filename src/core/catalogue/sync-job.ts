import { publishEvent, type EventPublisher, type Db, type WriteTx } from '../db';
import { isOffline, type Clock, type KodaError } from '../kernel';

/** The `sync_jobs` row of the models.dev refresh (L04 §5.3, L22 §2.1, R4414). */

export const CATALOGUE_JOB = 'catalogue:models.dev';

export interface CatalogueJob {
  started(): void;
  succeeded(tx: WriteTx): void;
  failed(tx: WriteTx, error: KodaError): void;
  /** When the timer of the scheduler fires next. */
  due(at: number): void;
  /** The user turned the network refresh off, so there is nothing to sync. */
  remove(): void;
  exists(): boolean;
}

export function createCatalogueJob(deps: EventPublisher & { db: Db; clock: Clock }): CatalogueJob {
  const { db, clock } = deps;
  const { conn } = db;
  const start = conn.prepare(
    `insert into sync_jobs (id, kind, target_id, state, last_started_at, next_due_at)
     values (@id, 'catalogue', 'models.dev', 'running', @at, @due)
     on conflict (id) do update set state = 'running', last_started_at = excluded.last_started_at`,
  );
  const succeed = conn.prepare(
    `update sync_jobs set state = 'idle', last_success_at = @at, last_error = null,
       network_error = 0 where id = @id`,
  );
  const fail = conn.prepare(
    `update sync_jobs set state = 'failing', last_error = @code, network_error = @network
      where id = @id`,
  );
  const plan = conn.prepare('update sync_jobs set next_due_at = @due where id = @id');
  const drop = conn.prepare('delete from sync_jobs where id = ?');
  const found = conn.prepare('select 1 from sync_jobs where id = ?').pluck();
  // A Core that stopped in the middle of a refresh is not refreshing any more.
  const settle = conn.prepare(
    `update sync_jobs set state = iif(last_error is null, 'idle', 'failing')
      where id = ? and state = 'running'`,
  );
  let nextDue: number | null = null;

  const changed = (tx: WriteTx) =>
    publishEvent(deps, tx, 'sync_job.changed', 'system', { id: CATALOGUE_JOB });

  db.write((tx) => {
    if (settle.run(CATALOGUE_JOB).changes > 0) changed(tx);
  });

  return {
    started: () =>
      db.write((tx) => {
        start.run({ id: CATALOGUE_JOB, at: clock.now(), due: nextDue });
        changed(tx);
      }),
    succeeded(tx) {
      succeed.run({ id: CATALOGUE_JOB, at: clock.now() });
      changed(tx);
    },
    failed(tx, error) {
      fail.run({ id: CATALOGUE_JOB, code: error.code, network: isOffline(error) ? 1 : 0 });
      changed(tx);
    },
    due(at) {
      nextDue = at;
      db.write((tx) => {
        if (plan.run({ id: CATALOGUE_JOB, due: at }).changes > 0) changed(tx);
      });
    },
    remove: () =>
      db.write((tx) => {
        if (drop.run(CATALOGUE_JOB).changes > 0) changed(tx);
      }),
    exists: () => found.get(CATALOGUE_JOB) !== undefined,
  };
}

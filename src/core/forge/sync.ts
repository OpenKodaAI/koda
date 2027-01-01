import { publishEvent, type WriteTx } from '../db';
import { KodaError } from '../kernel';

import type { Client } from './client';
import type { ForgeDeps } from './ports';

type Refresh = { pending: number; failure?: { code: string; network: boolean } };

function intervalFor(c: Client, resource: string) {
  if (c.pool.low(c.t)) return 300000;
  if (resource === 'checks' || resource.startsWith('pipeline:')) return 10000;
  return resource.startsWith('pull:') ? 30000 : 60000;
}

function updateJob(c: Client, tx: WriteTx, batch: Refresh, now: number, id: string) {
  const repoId = c.t.repoId;
  const { failure } = batch;
  tx.conn
    .prepare(
      `update sync_jobs set state=?,last_error=?,network_error=?,last_success_at=coalesce(?,last_success_at),next_due_at=(select min(next_poll_at) from forge_sync where repo_id=?) where id=?`,
    )
    .run(
      failure ? 'failing' : 'idle',
      failure?.code ?? null,
      failure?.network ? 1 : 0,
      failure ? null : now,
      repoId,
      id,
    );
  publishEvent(c.d, tx, 'sync_job.changed', 'system', { id });
}

function failureFor(c: Client, thrown: string | undefined, until: number) {
  const code = thrown ?? c.stale ?? (until ? 'rpc.rate_limited' : null);
  if (!code) return;
  return {
    code,
    network: code === 'net.unreachable' || (code === 'net.timeout' && c.connectTimedOut),
  };
}

function backoffFor(error: string | null, until: number, previous: unknown) {
  if (!error || until) return 0;
  return Math.min(900000, Math.max(30000, Number(previous ?? 0) * 2));
}

/**
 * What a project can be read with: nothing when it was removed (R4667) or has no account, and no
 * poll starts for an account that waits for a new sign-in (R4731).
 */
function access(d: ForgeDeps, repoId: string): 'none' | 'lost' | 'ok' {
  if (!d.db.conn.prepare('select 1 from repos where id=?').get(repoId)) return 'none';
  try {
    const target = d.resolve(repoId);
    if (!target) return 'none';
    return target.lost ? 'lost' : 'ok';
  } catch {
    // An account that cannot be read now is a failure of the job, not its end.
    return 'ok';
  }
}

function dropJob(d: ForgeDeps, tx: WriteTx, id: string) {
  const { changes } = tx.conn.prepare('delete from sync_jobs where id=?').run(id);
  if (changes > 0) publishEvent(d, tx, 'sync_job.changed', 'system', { id });
}

/**
 * A project without a usable account gets no poll, so none would correct or remove its job (R4731).
 * The next poll after a new sign-in writes the job again.
 */
export function dropUnusable(d: ForgeDeps) {
  const jobs = d.db.conn
    .prepare("select id, target_id as repoId from sync_jobs where kind='forge'")
    .all() as { id: string; repoId: string }[];
  const lost = jobs.filter(({ repoId }) => access(d, repoId) !== 'ok');
  if (lost.length === 0) return;
  d.db.write((tx) => {
    for (const { id } of lost) dropJob(d, tx, id);
  });
}

/**
 * A Core that stopped in the middle of a request is not reading any more, and polls start only on
 * demand, so no later poll would correct its rows (R4668).
 */
export function settleJobs(d: ForgeDeps) {
  dropUnusable(d);
  d.db.write((tx) => {
    const settled = tx.conn
      .prepare(
        `update sync_jobs set state=iif(last_error is null,'idle','failing')
          where kind='forge' and state='running' returning id`,
      )
      .pluck()
      .all() as string[];
    for (const id of settled) publishEvent(d, tx, 'sync_job.changed', 'system', { id });
  });
}

export class Sync {
  private active = new Map<string, Refresh>();
  private begin(c: Client, id: string) {
    const active = this.active.get(id);
    if (active) {
      active.pending++;
      return active;
    }
    const batch: Refresh = { pending: 1 };
    this.active.set(id, batch);
    const { db, clock } = c.d;
    const repoId = c.t.repoId;
    const start = clock.now();
    if (access(c.d, repoId) !== 'ok') return batch;
    try {
      db.write((tx) => {
        tx.conn
          .prepare(
            `insert into sync_jobs(id,kind,target_id,state,last_started_at) values(?,'forge',?,'running',?) on conflict(id) do update set state='running',last_started_at=excluded.last_started_at`,
          )
          .run(id, repoId, start);
        publishEvent(c.d, tx, 'sync_job.changed', 'system', { id });
      });
      return batch;
    } catch (error) {
      this.active.delete(id);
      throw error;
    }
  }

  async poll<T>(c: Client, resource: string, run: () => Promise<T>): Promise<T> {
    const { repoId, accountId } = c.t;
    const { db, clock } = c.d;
    const id = 'forge:' + repoId;
    const prev = db.conn
      .prepare('select backoff_ms from forge_sync where repo_id=? and resource=? and account_id=?')
      .pluck()
      .get(repoId, resource, accountId);
    const batch = this.begin(c, id);
    c.beginPoll();
    let thrown: string | undefined;
    try {
      const result = await run();
      c.check();
      return result;
    } catch (e) {
      thrown = e instanceof KodaError ? e.code : 'forge.unavailable';
      throw e;
    } finally {
      const count = --batch.pending;
      if (!count) this.active.delete(id);
      const now = clock.now(),
        until = c.pool.until(c.t);
      const failure = failureFor(c, thrown, until);
      const error = failure?.code ?? null;
      const backoff = backoffFor(error, until, prev);
      const interval = intervalFor(c, resource);
      // Only the repository job combines outcomes. Each resource keeps its own retry delay.
      if (failure) batch.failure = failure;
      const left = access(c.d, repoId);
      db.write((tx) => {
        if (left !== 'ok') dropJob(c.d, tx, id);
        if (left === 'none') return;
        tx.conn
          .prepare(
            `insert or replace into forge_sync(repo_id,resource,account_id,next_poll_at,interval_ms,backoff_ms,last_error,rate_reset_at,last_status,rate_remaining) values(?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            repoId,
            resource,
            accountId,
            until || now + (backoff || interval),
            interval,
            backoff,
            error,
            until || null,
            c.lastStatus,
            c.remaining,
          );
        if (!count && left === 'ok') updateJob(c, tx, batch, now, id);
      });
    }
  }
}

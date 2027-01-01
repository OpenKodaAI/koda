import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError, seededRandom } from '../kernel';
import { backoffMs, createJobs, JOB_RETENTION } from './jobs';
import type { Jobs } from './ports';
import { createJobRunner } from './runner';
import { keepRecurringChains, RECURRING } from './schedule';

let t: MigratedTestDb;
let jobs: Jobs;
beforeEach(() => {
  t = migratedTestDb();
  jobs = createJobs({ db: t.db, clock: t.clock, ids: t.ids, random: seededRandom(7) });
});
afterEach(() => t.close());

describe('jobs queue (L02 §2.2)', () => {
  it('leases the due job with the highest priority first', () => {
    const low = jobs.enqueue({ kind: 'a' }).id;
    const high = jobs.enqueue({ kind: 'b', priority: 5 }).id;
    jobs.enqueue({ kind: 'later', runAt: t.clock.now() + 1_000, priority: 9 });
    expect(jobs.leaseNext()?.id).toBe(high);
    expect(jobs.leaseNext()?.id).toBe(low);
    expect(jobs.leaseNext()).toBeUndefined();
    t.clock.advance(1_000);
    expect(jobs.leaseNext()?.kind).toBe('later');
  });

  it('keeps one non-terminal job per dedup key', () => {
    const first = jobs.enqueue({ kind: 'k', dedupKey: 'x' });
    expect(jobs.enqueue({ kind: 'k', dedupKey: 'x' })).toEqual({ id: first.id, deduped: true });
    jobs.leaseNext();
    jobs.complete(first.id);
    expect(jobs.enqueue({ kind: 'k', dedupKey: 'x' }).deduped).toBe(false);
  });

  it('backs off retryable failures and ends dead after max_attempts', () => {
    const { id } = jobs.enqueue({ kind: 'k', maxAttempts: 2 });
    jobs.leaseNext();
    jobs.fail(id, new KodaError('db.busy'));
    const retried = jobs.get(id);
    expect(retried?.status).toBe('queued');
    expect(retried?.attempts).toBe(1);
    const wait = (retried?.runAt ?? 0) - t.clock.now();
    expect(wait).toBeGreaterThanOrEqual(1_600);
    expect(wait).toBeLessThanOrEqual(2_400);
    t.clock.advance(wait);
    jobs.leaseNext();
    jobs.fail(id, new KodaError('db.busy'));
    expect(jobs.get(id)?.status).toBe('dead');
    expect(jobs.snapshot(id)?.error?.code).toBe('db.busy');
  });

  it('fails a non-retryable error at once', () => {
    const { id } = jobs.enqueue({ kind: 'k' });
    jobs.leaseNext();
    jobs.fail(id, new KodaError('db.corrupt'));
    expect(jobs.get(id)?.status).toBe('failed');
  });

  it('caps the backoff at one hour with ±20 % jitter', () => {
    const r = seededRandom(1);
    for (let i = 0; i < 50; i++) {
      const ms = backoffMs(30, r);
      expect(ms).toBeGreaterThanOrEqual(0.8 * 3_600_000);
      expect(ms).toBeLessThanOrEqual(1.2 * 3_600_000);
    }
  });

  it('L02 AC 25: at boot a leased job returns to queued with attempts + 1', () => {
    const { id } = jobs.enqueue({ kind: 'k' });
    jobs.leaseNext();
    expect(jobs.recoverLeased()).toBe(1);
    expect(jobs.get(id)).toMatchObject({ status: 'queued', attempts: 1 });
  });

  it('L02 AC 25: a job that keeps killing the process goes dead at max_attempts, not round again', () => {
    const { id } = jobs.enqueue({ kind: 'k', maxAttempts: 2 });
    jobs.leaseNext();
    jobs.recoverLeased(); // boot 1: attempts 1
    jobs.leaseNext();
    t.clock.advance(5);
    expect(jobs.recoverLeased()).toBe(1); // boot 2: attempts 2 = max_attempts
    expect(jobs.get(id)).toMatchObject({ status: 'dead', attempts: 2, finishedAt: t.clock.now() });
    expect(jobs.leaseNext()).toBeUndefined();
  });

  it('L02 AC 10: prunes done/cancelled jobs after 7 days and failed/dead after 30', () => {
    const done = jobs.enqueue({ kind: 'k' }).id;
    const failed = jobs.enqueue({ kind: 'k' }).id;
    const queued = jobs.enqueue({ kind: 'k' }).id;
    jobs.complete(done);
    jobs.fail(failed, new KodaError('db.corrupt'));
    t.clock.advance(JOB_RETENTION.doneMs + 1);
    expect(jobs.prune()).toBe(1);
    expect(jobs.get(done)).toBeUndefined();
    t.clock.advance(JOB_RETENTION.failedMs);
    expect(jobs.prune()).toBe(1);
    expect(jobs.get(failed)).toBeUndefined();
    expect(jobs.get(queued)?.status).toBe('queued');
  });
});

describe('job runner', () => {
  it('leases eligible kinds by priority while blocked work keeps its retries and cancellation', async () => {
    const runner = createJobRunner({ jobs, clock: t.clock, logger: t.logger });
    let ready = false;
    const seen: string[] = [];
    const held = jobs.enqueue({ kind: 'held', priority: 5, maxAttempts: 3 }).id;
    expect(jobs.leaseNext()?.id).toBe(held);
    jobs.fail(held, new KodaError('db.busy'));
    const queued = jobs.get(held);
    const removed = jobs.enqueue({ kind: 'held', priority: 4 }).id;
    const low = jobs.enqueue({ kind: 'other' }).id;
    const high = jobs.enqueue({ kind: 'other', priority: 2 }).id;
    runner.register(
      'held',
      (job) => {
        seen.push(job.id);
      },
      () => {
        expect(t.db.conn.inTransaction).toBe(false);
        return ready;
      },
    );
    runner.register('other', (job) => {
      seen.push(job.id);
    });
    runner.start({ poll: false });
    try {
      t.clock.advance(120000);
      expect(await runner.drain()).toBe(2);
      expect(seen).toEqual([high, low]);
      expect(jobs.get(held)).toEqual(queued);
      jobs.cancel(removed);
      ready = true;
      t.clock.advance(120000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(jobs.get(held)).toEqual(queued);
      expect(await runner.drain()).toBe(1);
      expect(seen).toEqual([high, low, held]);
      expect(jobs.get(held)?.attempts).toBe(1);
      expect(jobs.get(removed)?.status).toBe('cancelled');
    } finally {
      await runner.stop();
    }
  });

  it('runs handlers, records progress and completes', async () => {
    const runner = createJobRunner({ jobs, clock: t.clock, logger: t.logger });
    const seen: string[] = [];
    runner.register('k', (job, ctx) => {
      ctx.setProgress({ done: 1, total: 1, phase: 'x' });
      seen.push(job.id);
    });
    const { id } = jobs.enqueue({ kind: 'k' });
    const missing = jobs.enqueue({ kind: 'unknown' }).id;
    expect(await runner.drain()).toBe(2);
    expect(seen).toEqual([id]);
    expect(jobs.snapshot(id)).toEqual({
      status: 'done',
      progress: { done: 1, total: 1, phase: 'x' },
    });
    expect(jobs.get(missing)?.status).toBe('failed');
  });

  it('L02 §5.7: a recurring job that fails for good still schedules its next run (review M1 #15)', async () => {
    const runner = createJobRunner({ jobs, clock: t.clock, logger: t.logger });
    keepRecurringChains(jobs, t.clock);
    let calls = 0;
    runner.register('feed.prune', () => {
      calls += 1;
      throw new KodaError(calls === 1 ? 'db.corrupt' : 'db.busy');
    });
    const first = jobs.enqueue({ kind: 'feed.prune', dedupKey: 'feed.prune', priority: -1 }).id;
    await runner.drain();
    expect(jobs.get(first)?.status).toBe('failed');
    const next = t.db.conn
      .prepare("select id, run_at from jobs where kind = 'feed.prune' and status = 'queued'")
      .get() as { id: string; run_at: number } | undefined;
    expect(next?.run_at).toBe(t.clock.now() + RECURRING['feed.prune'].everyMs);
    // A retryable failure backs off on the same row: no second chain starts.
    t.clock.advance(RECURRING['feed.prune'].everyMs);
    await runner.drain();
    expect(jobs.get(next?.id ?? '')).toMatchObject({ status: 'queued', attempts: 1 });
    const queued = t.db.conn
      .prepare("select count(*) from jobs where kind = 'feed.prune' and status = 'queued'")
      .pluck()
      .get();
    expect(queued).toBe(1);
  });

  it('notifies listeners after commit', () => {
    const ids: string[] = [];
    jobs.onChange((id) => ids.push(id));
    const { id } = jobs.enqueue({ kind: 'k' });
    jobs.cancel(id);
    expect(ids).toEqual([id, id]);
  });
});

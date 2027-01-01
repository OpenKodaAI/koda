import * as z from 'zod';
import { JobProgressSchema, type JobSnapshot } from '@koda/contracts/entities/storage';
import { KodaErrorSchema } from '@koda/contracts/schemas/error';
import type { Db, JsonValue, WriteTx } from '../db';
import type { Clock, IdGenerator, KodaError, RandomSource } from '../kernel';
import type { EnqueueInput, JobRow, Jobs } from './ports';

const SECOND = 1_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** L02 §5.7 retention of finished jobs. */
export const JOB_RETENTION = { doneMs: 7 * DAY, failedMs: 30 * DAY } as const;

interface Raw {
  id: string;
  kind: string;
  payload: string;
  status: JobRow['status'];
  priority: number;
  run_at: number;
  attempts: number;
  max_attempts: number;
  progress: string | null;
  dedup_key: string | null;
  portable: number;
  last_error: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

const PayloadSchema = z.record(z.string(), z.json());

function parseJson<T>(schema: z.ZodType<T>, raw: string | null): T | null {
  if (raw === null) return null;
  const parsed = schema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : null;
}

function toRow(raw: Raw): JobRow {
  return {
    id: raw.id,
    kind: raw.kind,
    payload: (parseJson(PayloadSchema, raw.payload) ?? {}) as Record<string, JsonValue>,
    status: raw.status,
    priority: raw.priority,
    runAt: raw.run_at,
    attempts: raw.attempts,
    maxAttempts: raw.max_attempts,
    progress: parseJson(JobProgressSchema, raw.progress),
    dedupKey: raw.dedup_key,
    portable: raw.portable === 1,
    lastError: parseJson(KodaErrorSchema, raw.last_error),
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    finishedAt: raw.finished_at,
  };
}

/** `min(2^attempts × 1 s, 1 h)` with ± 20 % jitter (L02 §2.2). */
export function backoffMs(attempts: number, random: RandomSource): number {
  const base = Math.min(2 ** attempts * SECOND, HOUR);
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** The durable `jobs` queue (L02 §2.2): no lease timeouts; `leased` = taken by this process. */
export function createJobs(deps: {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  random: RandomSource;
}): Jobs {
  const { db, clock, ids, random } = deps;
  const listeners = new Set<(id: string) => void>();
  const c = db.conn;
  const getStmt = c.prepare('select * from jobs where id = ?');
  const byDedup = c.prepare(
    "select id from jobs where dedup_key = ? and status in ('queued', 'leased')",
  );
  const insert = c.prepare(
    `insert into jobs (id, kind, payload, priority, run_at, max_attempts, dedup_key, portable,
       created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const nextDue = c.prepare(
    `select * from jobs where status = 'queued' and run_at <= ?
     and kind not in (select value from json_each(?))
     order by priority desc, run_at, created_at limit 1`,
  );
  const setStatus = c.prepare(
    'update jobs set status = ?, updated_at = ?, finished_at = ? where id = ?',
  );

  const notify = (tx: WriteTx, id: string) =>
    tx.afterCommit(() => {
      for (const listener of [...listeners]) listener(id);
    });
  const inTx = <T>(tx: WriteTx | undefined, fn: (tx: WriteTx) => T): T =>
    tx ? fn(tx) : db.write(fn);

  function get(id: string): JobRow | undefined {
    const raw = getStmt.get(id) as Raw | undefined;
    return raw ? toRow(raw) : undefined;
  }

  function finish(id: string, status: 'done' | 'cancelled'): void {
    db.write((tx) => {
      const now = clock.now();
      setStatus.run(status, now, now, id);
      notify(tx, id);
    });
  }

  return {
    enqueue(input: EnqueueInput, tx?: WriteTx) {
      return inTx(tx, (t) => {
        if (input.dedupKey !== undefined) {
          const existing = byDedup.pluck().get(input.dedupKey) as string | undefined;
          if (existing) return { id: existing, deduped: true };
        }
        const id = ids.next('job');
        const now = clock.now();
        insert.run(
          id,
          input.kind,
          JSON.stringify(input.payload ?? {}),
          input.priority ?? 0,
          input.runAt ?? now,
          input.maxAttempts ?? 5,
          input.dedupKey ?? null,
          input.portable ? 1 : 0,
          now,
          now,
        );
        notify(t, id);
        return { id, deduped: false };
      });
    },
    get,
    snapshot(id): JobSnapshot | undefined {
      const job = get(id);
      if (!job) return undefined;
      return {
        status: job.status,
        progress: job.progress,
        ...(job.lastError ? { error: job.lastError } : {}),
      };
    },
    leaseNext(heldKinds = []) {
      return db.write((tx) => {
        const raw = nextDue.get(clock.now(), JSON.stringify(heldKinds)) as Raw | undefined;
        if (!raw) return undefined;
        setStatus.run('leased', clock.now(), null, raw.id);
        notify(tx, raw.id);
        return toRow({ ...raw, status: 'leased' });
      });
    },
    setProgress(id, progress) {
      db.write((tx) => {
        c.prepare('update jobs set progress = ?, updated_at = ? where id = ?').run(
          JSON.stringify(progress),
          clock.now(),
          id,
        );
        notify(tx, id);
      });
    },
    complete: (id) => finish(id, 'done'),
    cancel: (id) => finish(id, 'cancelled'),
    fail(id, error: KodaError) {
      db.write((tx) => {
        const job = get(id);
        if (!job) return;
        const now = clock.now();
        const attempts = job.attempts + 1;
        const lastError = JSON.stringify(error.toJSON());
        if (error.retryable && attempts < job.maxAttempts) {
          c.prepare(
            `update jobs set status = 'queued', attempts = ?, run_at = ?, last_error = ?,
             updated_at = ? where id = ?`,
          ).run(attempts, now + backoffMs(attempts, random), lastError, now, id);
        } else {
          c.prepare(
            `update jobs set status = ?, attempts = ?, last_error = ?, updated_at = ?,
             finished_at = ? where id = ?`,
          ).run(error.retryable ? 'dead' : 'failed', attempts, lastError, now, now, id);
        }
        notify(tx, id);
      });
    },
    recoverLeased() {
      // A lease left by a dead process counts as an attempt; at `max_attempts` it is `dead`, so a
      // job that kills the process does not run again at every boot (L02 §2.2).
      return db.write((tx) => {
        const now = clock.now();
        const ids = c.prepare("select id from jobs where status = 'leased'").pluck().all();
        const changes = c
          .prepare(
            `update jobs set attempts = attempts + 1, updated_at = @now,
               status = case when attempts + 1 >= max_attempts then 'dead' else 'queued' end,
               finished_at = case when attempts + 1 >= max_attempts then @now else null end
             where status = 'leased'`,
          )
          .run({ now }).changes;
        for (const id of ids) notify(tx, id as string);
        return changes;
      });
    },
    prune() {
      const now = clock.now();
      return db.write(
        () =>
          c
            .prepare(
              `delete from jobs where (status in ('done', 'cancelled') and finished_at < ?)
               or (status in ('failed', 'dead') and finished_at < ?)`,
            )
            .run(now - JOB_RETENTION.doneMs, now - JOB_RETENTION.failedMs).changes,
      );
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

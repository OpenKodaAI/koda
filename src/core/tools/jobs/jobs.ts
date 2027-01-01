import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ChangeFeed, Db, EventStore } from '../../db';
import { KodaError, type CancelTimer, type Clock, type IdGenerator } from '../../kernel';
import type { SecretRedactor } from '../../secrets';
import type { ProcessHandle, Workspace } from '../../workspace';
import { PERSIST_EVERY_BYTES, RingFile, ringPathOf } from './ring';
import { jobChange, readJobRow, type JobRow } from './rows';

/**
 * Background shell jobs (L08 §2.3, §4.2, §5.6): `shell_jobs` rows, a 4 MB ring file written
 * through the streaming redactor, 8 running per session and 32 in all, a lifetime timer, kill by
 * process group, and `lost` at boot. Jobs outlive their run; archiving the session kills them.
 */

export const MAX_JOBS_PER_SESSION = 8;
export const MAX_JOBS_TOTAL = 32;
export const JOB_LIFETIME_MS = 8 * 3_600_000;
export const MAX_JOB_LIFETIME_MS = 24 * 3_600_000;

export interface JobDeps {
  db: Db;
  feed: ChangeFeed;
  events: EventStore;
  clock: Clock;
  ids: IdGenerator;
  redactor: SecretRedactor;
  /** `<data dir>/jobs`. */
  dir: string;
}

export interface StartJob {
  sessionId: string;
  agentId: string;
  runId: string;
  stepId: string;
  workspace: Workspace;
  argv: readonly string[];
  /** Redacted command line, as stored and shown. */
  command: string;
  cwd: string;
  env: Readonly<Record<string, string>>;
  /** Names in `env` that a person or the call declared. */
  envKeys?: readonly string[];
  sandboxed: boolean;
  pty: boolean;
  untrusted: boolean;
  lifetimeMs: number;
}

interface LiveJob {
  id: string;
  sessionId: string;
  ring: RingFile;
  controller: AbortController;
  proc: ProcessHandle | null;
  cancelExpiry?: CancelTimer;
  exit: { exitCode: number | null; status: JobRow['status'] } | null;
  wake: Set<() => void>;
}

export interface JobManager {
  start(job: StartJob): Promise<string>;
  kill(jobId: string, sessionId?: string): number;
  killForSession(sessionId: string): number;
  killAll(): void;
  /** Before the end of the Core: ends every job and waits for that, but not for ever. */
  drain(budgetMs: number): Promise<void>;
  /** Boot: rows still `running` belong to a previous Core; their pids are gone (or reaped by V). */
  reconcileAtBoot(): number;
  get(jobId: string): JobRow;
  read(
    jobId: string,
    after: number,
    limit: number,
  ): { text: string; offset: number; nextOffset: number };
  live(jobId: string): LiveJob | undefined;
  /** Resolves on new output or exit; `false` when the job is not running in this Core. */
  waitForChange(jobId: string, signal: AbortSignal): Promise<boolean>;
}

export function createJobManager(deps: JobDeps): JobManager {
  const live = new Map<string, LiveJob>();
  const running = (sessionId?: string) =>
    [...live.values()].filter((j) => j.exit === null && (!sessionId || j.sessionId === sessionId))
      .length;

  /** The Core ends. A job that still goes on is `lost` at the next start. */
  let drained = false;

  const notify = (job: LiveJob) => {
    for (const w of job.wake) w();
    job.wake.clear();
  };

  function finish(job: LiveJob, exitCode: number | null, signal: string | null) {
    job.cancelExpiry?.();
    const { aborted, reason } = job.controller.signal;
    const status: JobRow['status'] = aborted ? 'killed' : 'exited';
    job.exit = { exitCode, status };
    if (drained) return;
    deps.db.write((tx) => {
      tx.conn
        .prepare(
          `update shell_jobs set status = ?, exit_code = ?, ended_at = ?, output_bytes = ?
           where id = ?`,
        )
        .run(status, exitCode, deps.clock.now(), job.ring.bytes, job.id);
      deps.events.append(tx, {
        name: 'shell_job.exited',
        principal: 'system',
        payload: {
          jobId: job.id,
          sessionId: job.sessionId,
          exitCode,
          signal: signal?.slice(0, 16) ?? null,
          reason: reason === 'timeout' ? 'timeout' : status,
        },
        entityKind: 'shell_job',
        entityId: job.id,
      });
      deps.feed.append(tx, [jobChange(job.sessionId)]);
    });
    notify(job);
  }

  function failJob(job: LiveJob) {
    if (job.exit) return;
    // A failed write can strand a running child after its output reader has stopped.
    if (job.proc) job.controller.abort('stop');
    finish(job, null, null);
  }

  async function pump(job: LiveJob, proc: ProcessHandle) {
    const stream = deps.redactor.stream(job.id);
    const decoder = new TextDecoder();
    let persisted = 0;
    const write = (text: string) => {
      if (text === '') return;
      job.ring.append(new TextEncoder().encode(text));
      // The byte count is kept on the row as the output grows, so a job lost with a Core still
      // pages its output after the next boot (adv-m3 tools #22).
      if (job.ring.bytes - persisted >= PERSIST_EVERY_BYTES) {
        persisted = job.ring.bytes;
        deps.db.write(({ conn }) =>
          conn
            .prepare('update shell_jobs set output_bytes = ? where id = ?')
            .run(persisted, job.id),
        );
      }
      notify(job);
    };
    for await (const chunk of proc.output)
      write(stream.push(decoder.decode(chunk, { stream: true })));
    write(stream.push(decoder.decode()) + stream.end());
    const result = await proc.exited;
    if (proc.egress?.connected() === true) {
      // P2: the job reached the network through the egress proxy; its pages stay untrusted.
      deps.db.write((tx) =>
        tx.conn.prepare('update shell_jobs set untrusted = 1 where id = ?').run(job.id),
      );
    }
    finish(job, result.exitCode, result.signal);
  }

  const manager: JobManager = {
    async start(s) {
      if (running(s.sessionId) >= MAX_JOBS_PER_SESSION || running() >= MAX_JOBS_TOTAL) {
        throw new KodaError('tool.unavailable', { params: { reason: 'job_limit' } });
      }
      const id = deps.ids.next('shj');
      const now = deps.clock.now();
      const job: LiveJob = {
        id,
        sessionId: s.sessionId,
        ring: new RingFile(ringPathOf(deps.dir, id) ?? join(deps.dir, 'invalid.log')),
        controller: new AbortController(),
        proc: null,
        exit: null,
        wake: new Set(),
      };
      deps.db.write((tx) => {
        tx.conn
          .prepare(
            `insert into shell_jobs (id, session_id, step_id, command, cwd, pty, untrusted, status,
               started_at, expires_at, output_path, host_id)
             values (?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
          )
          .run(
            id,
            s.sessionId,
            s.stepId,
            s.command.slice(0, 4096),
            s.cwd,
            s.pty ? 1 : 0,
            s.untrusted ? 1 : 0,
            now,
            now + s.lifetimeMs,
            job.ring.path,
            s.workspace.target.kind === 'host' ? s.workspace.target.hostId : null,
          );
        deps.events.append(tx, {
          name: 'shell_job.started',
          principal: `agent:${s.agentId}`,
          payload: { jobId: id, sessionId: s.sessionId, runId: s.runId },
          entityKind: 'shell_job',
          entityId: id,
        });
        deps.feed.append(tx, [jobChange(s.sessionId)]);
      });
      live.set(id, job);
      try {
        // Only the job owns this deadline. A workspace timeout would kill the child without
        // recording why, making a timed-out job indistinguishable from a natural exit.
        const left = Math.max(0, now + s.lifetimeMs - deps.clock.now());
        const cancelExpiry = deps.clock.setTimer(left, () => job.controller.abort('timeout'));
        job.cancelExpiry = cancelExpiry;
        const proc = await s.workspace.spawn(s.argv, {
          cwd: s.cwd,
          env: s.env,
          ...(s.envKeys ? { shellEnvKeys: s.envKeys } : {}),
          timeoutMs: 0,
          signal: job.controller.signal,
          sandboxed: s.sandboxed,
          background: true,
          owner: 'tool',
          runId: s.runId,
          stepId: s.stepId,
          ...(s.pty ? { pty: { cols: 120, rows: 40, term: 'xterm-256color' } } : {}),
        });
        job.proc = proc;
        // A completed child can still have unread output. Its exit wins over a later timeout.
        void proc.exited.then(cancelExpiry, cancelExpiry);
        deps.db.write(({ conn }) =>
          conn
            .prepare('update shell_jobs set pid = ?, pgid = ? where id = ?')
            .run(proc.pid, proc.pgid, id),
        );
        void pump(job, proc).catch(() => failJob(job));
      } catch (error) {
        failJob(job);
        throw error;
      }
      return id;
    },
    kill(jobId, sessionId) {
      const row = manager.get(jobId);
      if (sessionId && row.session_id !== sessionId) {
        throw new KodaError('tool.job_not_found', { params: { jobId } });
      }
      const job = live.get(jobId);
      if (!job || job.exit) return deps.feed.head();
      job.cancelExpiry?.();
      job.controller.abort('stop');
      return deps.db.write((tx) => {
        tx.conn.prepare(`update shell_jobs set status = 'killed' where id = ?`).run(jobId);
        return deps.feed.append(tx, [jobChange(job.sessionId)]);
      });
    },
    killForSession(sessionId) {
      const ids = [...live.values()].filter((j) => j.sessionId === sessionId && !j.exit);
      for (const j of ids) manager.kill(j.id);
      return ids.length;
    },
    killAll() {
      for (const j of live.values()) if (!j.exit) manager.kill(j.id);
    },
    async drain(budgetMs) {
      manager.killAll();
      const enough = new AbortController();
      const cancel = deps.clock.setTimer(Math.max(0, budgetMs), () => enough.abort());
      await Promise.all(
        [...live.keys()].map(async (id) => {
          while (await manager.waitForChange(id, enough.signal));
        }),
      );
      cancel();
      drained = true;
    },
    reconcileAtBoot() {
      return deps.db.write((tx) => {
        const rows = tx.conn
          .prepare(`select id, session_id from shell_jobs where status = 'running'`)
          .all() as { id: string; session_id: string }[];
        for (const r of rows) {
          if (live.has(r.id)) continue;
          tx.conn
            .prepare(`update shell_jobs set status = 'lost', ended_at = ? where id = ?`)
            .run(deps.clock.now(), r.id);
          deps.events.append(tx, {
            name: 'shell_job.exited',
            principal: 'system',
            payload: {
              jobId: r.id,
              sessionId: r.session_id,
              exitCode: null,
              signal: null,
              reason: 'core_restart',
            },
            entityKind: 'shell_job',
            entityId: r.id,
          });
        }
        return rows.length;
      });
    },
    get(jobId) {
      const row = readJobRow(deps.db, jobId);
      if (!row) throw new KodaError('tool.job_not_found', { params: { jobId } });
      return row;
    },
    read(jobId, after, limit) {
      const job = live.get(jobId);
      if (job) return job.ring.read(after, limit);
      const row = manager.get(jobId);
      // The file is the job's own under `<data>/jobs`, never the path stored in the row (a
      // tampered or imported row could name any file, adv-m3 tools #18); nothing is created.
      const path = ringPathOf(deps.dir, row.id);
      if (path === null || !existsSync(path)) return { text: '', offset: after, nextOffset: after };
      const total = Math.max(row.output_bytes, statSync(path).size);
      return new RingFile(path, total).read(after, limit);
    },
    live: (jobId) => live.get(jobId),
    waitForChange(jobId, signal) {
      const job = live.get(jobId);
      if (!job || job.exit) return Promise.resolve(false);
      return new Promise((resolve) => {
        const done = () => resolve(true);
        job.wake.add(done);
        signal.addEventListener(
          'abort',
          () => {
            job.wake.delete(done);
            resolve(false);
          },
          { once: true },
        );
      });
    },
  };
  return manager;
}

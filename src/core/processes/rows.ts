import { createHash } from 'node:crypto';
import type { ProcessOwner } from '@koda/contracts/entities/session';
import type { Db } from '../db';
import type { OpenProcessRow } from './ports';

/** The `processes` table (L06 §2.6): one row per child, closed when it exits or is reaped. */

export interface NewProcessRow {
  id: string;
  owner: ProcessOwner;
  runId: string | null;
  stepId: string | null;
  /** Null for this computer. */
  hostId: string | null;
  pid: number;
  pgid: number | null;
  /** Windows: `pid:<n>`, the process that holds the Job Object. Null: only `taskkill` ends the tree. */
  winJob?: string | null;
  procStartTime: number | null;
  commandHash: string;
  bootId: string;
  startedAt: number;
}

/** sha256 of the command and its arguments, NUL-separated: identifies, never reveals, argv. */
export function commandHash(command: string, args: readonly string[]): string {
  const hash = createHash('sha256');
  hash.update(command);
  for (const arg of args) hash.update('\0').update(arg);
  return hash.digest('hex');
}

export function createProcessRows(db: Db) {
  return {
    insert(row: NewProcessRow): void {
      db.write((tx) => {
        tx.conn
          .prepare(
            `INSERT INTO processes (id, owner, run_id, step_id, host_id, pid, pgid, win_job,
               proc_start_time, command_hash, boot_id, started_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            row.id,
            row.owner,
            row.runId,
            row.stepId,
            row.hostId,
            row.pid,
            row.pgid,
            row.winJob ?? null,
            row.procStartTime,
            row.commandHash,
            row.bootId,
            row.startedAt,
          );
      });
    },
    /** Closes an open row; a row already closed keeps its first end. */
    end(id: string, exitCode: number | null, at: number): void {
      db.write((tx) => {
        tx.conn
          .prepare(
            'UPDATE processes SET ended_at = ?, exit_code = ? WHERE id = ? AND ended_at IS NULL',
          )
          .run(at, exitCode, id);
      });
    },
    openFromOtherBoots(bootId: string): OpenProcessRow[] {
      const rows = db.conn
        .prepare(
          `SELECT id, pid, pgid, proc_start_time AS procStartTime FROM processes
           WHERE ended_at IS NULL AND boot_id <> ? AND host_id IS NULL ORDER BY started_at, id`,
        )
        .all(bootId) as OpenProcessRow[];
      return rows;
    },
    /** What was started on a host and did not end, by this boot or an earlier one. */
    openOnHost(hostId: string): { id: string; pgid: number; startTime: number }[] {
      return db.conn
        .prepare(
          `SELECT id, coalesce(pgid, pid) AS pgid, coalesce(proc_start_time, 0) AS startTime
             FROM processes WHERE host_id = ? AND ended_at IS NULL ORDER BY started_at, id`,
        )
        .all(hostId) as { id: string; pgid: number; startTime: number }[];
    },
    /** The children of this boot that have not ended, on this machine. */
    running(bootId: string): { pid: number; owner: ProcessOwner }[] {
      return db.conn
        .prepare(
          `SELECT pid, owner FROM processes
           WHERE ended_at IS NULL AND boot_id = ? AND host_id IS NULL`,
        )
        .all(bootId) as { pid: number; owner: ProcessOwner }[];
    },
  };
}

export type ProcessRows = ReturnType<typeof createProcessRows>;

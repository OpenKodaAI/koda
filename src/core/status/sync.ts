import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { Db } from '../db';
import { toIso, type Clock } from '../kernel';
import type { SyncJobKind, SyncOwner } from './ports';

/** What Koda synchronizes with the outside, from the rows of its owners (L22 §4.2, §5.6). */

/** A job that started this recently does not start again on request. */
export const SYNC_NOW_MS = 30_000;
const LISTED = 100;

interface JobRow {
  id: string;
  kind: SyncJobKind;
  state: 'idle' | 'running' | 'failing';
  last_started_at: number | null;
  last_success_at: number | null;
  network_error: 0 | 1;
}

export interface SyncStatus {
  view(): Pick<StatusSnapshotEntity, 'sync' | 'syncDetail'>;
  setOnline(online: boolean): boolean;
  now(kinds?: readonly SyncJobKind[]): { started: number };
}

const ORDER: Record<JobRow['state'], number> = { failing: 0, running: 1, idle: 2 };

export function createSyncStatus(deps: {
  db: Db;
  clock: Clock;
  owners: readonly SyncOwner[];
}): SyncStatus {
  const { clock, owners } = deps;
  const all = deps.db.conn.prepare(
    `select id, kind, state, last_started_at, last_success_at, network_error from sync_jobs
      order by kind, id`,
  );
  /** Null until main tells. Unknown is not offline (R4415). */
  let online: boolean | null = null;
  /** An owner can queue a job and write its row later. */
  const asked = new Map<string, number>();

  function state(rows: readonly JobRow[]): StatusSnapshotEntity['sync'] {
    if (rows.length === 0) return 'none';
    if (online === false || rows.every((row) => row.network_error === 1)) return 'offline';
    return rows.some((row) => row.state === 'running') ? 'syncing' : 'synced';
  }

  return {
    view() {
      const rows = all.all() as JobRow[];
      const successes = rows.map((row) => row.last_success_at);
      const known = successes.filter((at) => at !== null);
      return {
        sync: state(rows),
        syncDetail: {
          lastSuccessAt:
            known.length > 0 && known.length === rows.length
              ? toIso(known.reduce((oldest, at) => Math.min(oldest, at)))
              : null,
          failing: rows.filter((row) => row.state === 'failing' && row.network_error === 0).length,
          jobs: rows
            .toSorted((a, b) => ORDER[a.state] - ORDER[b.state])
            .slice(0, LISTED)
            .map((row) => ({
              kind: row.kind,
              state: row.state,
              lastSuccessAt: row.last_success_at === null ? null : toIso(row.last_success_at),
            })),
        },
      };
    },
    setOnline(next) {
      const changed = online !== next;
      online = next;
      return changed;
    },
    now(kinds) {
      const at = clock.now();
      const recent = (time: number | null | undefined) =>
        time !== null && time !== undefined && at - time < SYNC_NOW_MS;
      for (const [id, time] of asked) if (!recent(time)) asked.delete(id);
      const due = (all.all() as JobRow[]).filter(
        (row) => !recent(row.last_started_at) && !asked.has(row.id),
      );
      let started = 0;
      for (const owner of owners) {
        if (kinds && !kinds.includes(owner.kind)) continue;
        const ids = due.filter((row) => row.kind === owner.kind).map((row) => row.id);
        if (ids.length === 0) continue;
        const count = owner.runNow(ids).started;
        // An owner that starts nothing, as with a rate limit, can be asked again.
        if (count > 0) for (const id of ids) asked.set(id, at);
        started += count;
      }
      return { started };
    },
  };
}

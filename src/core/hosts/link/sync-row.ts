import * as z from 'zod';
import type { Db, WriteTx } from '../../db';

/**
 * How far this desktop has read each host, and what it owes to it (`host_sync`, L24b §2.2). Every
 * cursor names a place in one database of the host.
 */
const RowSchema = z.object({
  remote_data_dir_id: z.string().nullable(),
  remote_change_seq: z.int(),
  usage_cursor: z.string().nullable(),
  last_sync_at: z.int().nullable(),
  kill_switch_sent: z.enum(['engaged', 'off']).nullable(),
  kill_switch_seen: z.int(),
  automation_cursor: z.string().nullable(),
  runs_cursor: z.int(),
  reconciled_at: z.int().nullable(),
  deferred_acked_seq: z.int(),
});
export type SyncRow = z.infer<typeof RowSchema>;

const FRESH: SyncRow = {
  remote_data_dir_id: null,
  remote_change_seq: 0,
  usage_cursor: null,
  last_sync_at: null,
  kill_switch_sent: null,
  kill_switch_seen: 0,
  automation_cursor: null,
  runs_cursor: 0,
  reconciled_at: null,
  deferred_acked_seq: 0,
};

export interface SyncRows {
  get(hostId: string): SyncRow;
  set(tx: WriteTx, hostId: string, patch: Partial<SyncRow>): void;
  /** Everything that named a place in the old database is gone (L24b §5.28 step 1). */
  reset(tx: WriteTx, hostId: string, dataDirId: string | null): void;
}

export function createSyncRows(db: Db): SyncRows {
  const names = Object.keys(FRESH) as (keyof SyncRow)[];
  const set: SyncRows['set'] = (tx, hostId, patch) => {
    const given = names.filter((name) => patch[name] !== undefined);
    tx.conn
      .prepare('insert into host_sync (host_id) values (?) on conflict (host_id) do nothing')
      .run(hostId);
    if (given.length === 0) return;
    tx.conn
      .prepare(
        `update host_sync set ${given.map((name) => `${name} = ?`).join(', ')} where host_id = ?`,
      )
      .run(...given.map((name) => patch[name]), hostId);
  };
  return {
    get(hostId) {
      const row = db.conn
        .prepare(`select ${names.join(', ')} from host_sync where host_id = ?`)
        .get(hostId);
      return row === undefined ? FRESH : RowSchema.parse(row);
    },
    set,
    reset(tx, hostId, dataDirId) {
      set(tx, hostId, { ...FRESH, remote_data_dir_id: dataDirId });
      tx.conn
        .prepare(
          `update host_sync set pending_closes = '[]', pending_deletes = '[]', pending_rewinds = '[]',
             autonomy_sent = null
            where host_id = ?`,
        )
        .run(hostId);
    },
  };
}

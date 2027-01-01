import * as z from 'zod';
import { ForwardIdSchema, type ForwardViewSchema } from '@koda/contracts/entities/hosts';
import { HostIdSchema } from '@koda/contracts/entities/automation-runs';
import type { Db, WriteTx } from '../../db';
import { toIso } from '../../kernel';

/** Rows of `host_forwards` (L24b §2.2): the ports that a person opened. */

const RowSchema = z.object({
  id: ForwardIdSchema,
  host_id: HostIdSchema,
  remote_host: z.string(),
  remote_port: z.number(),
  local_port: z.number(),
  label: z.string().nullable(),
  state: z.enum(['open', 'closed', 'error']),
  created_at: z.number(),
});
export type ForwardRow = z.infer<typeof RowSchema>;
export type ForwardView = z.infer<typeof ForwardViewSchema>;

export const forwardView = (row: ForwardRow): ForwardView => ({
  id: row.id,
  hostId: row.host_id,
  remoteHost: row.remote_host,
  remotePort: row.remote_port,
  localPort: row.local_port,
  localUrl: `http://127.0.0.1:${row.local_port.toString()}`,
  ...(row.label === null ? {} : { label: row.label }),
  state: row.state,
  createdAt: toIso(row.created_at),
});

export function createForwardRows(db: Db) {
  const { conn } = db;
  const all = conn.prepare(`select id, host_id, remote_host, remote_port, local_port, label, state,
    created_at from host_forwards order by created_at, id`);
  const read = () => z.array(RowSchema).parse(all.all());
  return {
    all: read,
    of: (hostId: string) => read().filter((row) => row.host_id === hostId),
    insert(tx: WriteTx, row: ForwardRow, by: string): void {
      tx.conn
        .prepare(
          `insert into host_forwards
             (id, host_id, remote_host, remote_port, local_port, label, state, created_by, created_at)
           values (:id, :host_id, :remote_host, :remote_port, :local_port, :label, :state, :by,
             :created_at)`,
        )
        .run({ ...row, by });
    },
    change(tx: WriteTx, id: string, state: ForwardRow['state'], localPort: number): void {
      tx.conn
        .prepare('update host_forwards set state = ?, local_port = ? where id = ?')
        .run(state, localPort, id);
    },
    remove(tx: WriteTx, id: string): void {
      tx.conn.prepare('delete from host_forwards where id = ?').run(id);
    },
  };
}

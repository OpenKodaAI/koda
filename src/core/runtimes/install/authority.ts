import { createHash } from 'node:crypto';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { InstallDeps } from './ports';

const table = 'runtime_authorizations';
export const digest = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');
export function authorized(d: InstallDeps, id: string, hash: string) {
  const row = d.db.conn
    .prepare<[string], { id: string; digest: string }>(
      'select id,digest from runtime_authorizations where id=?',
    )
    .get(id);
  return !!row && row.digest === hash && d.rowMac.reader.effective(table, row)?.digest === hash;
}
export async function sign<T>(
  d: InstallDeps,
  id: string,
  hash: string | null,
  write: (tx: WriteTx) => T,
) {
  const op =
    hash === null
      ? 'delete'
      : d.db.conn.prepare('select 1 from runtime_authorizations where id=?').get(id)
        ? 'update'
        : 'insert';
  const ticket = await d.rowMac.prepareCovered([{ table, key: id, op }]);
  return d.db.write((tx) => {
    d.rowMac.applyCovered(tx, ticket);
    if (hash === null) tx.conn.prepare('delete from runtime_authorizations where id=?').run(id);
    else {
      const mac = d.rowMac.signRow(tx, ticket, table, { id, digest: hash });
      tx.conn
        .prepare(
          'insert into runtime_authorizations(id,digest,mac) values(?,?,?) on conflict(id) do update set digest=excluded.digest,mac=excluded.mac',
        )
        .run(id, hash, mac);
    }
    return write(tx);
  });
}
export function requireAuth(d: InstallDeps, id: string, hash: string) {
  if (!authorized(d, id, hash)) throw new KodaError('runtime.blocked_by_policy');
}
export function changed(d: InstallDeps, tx: WriteTx, entityId: string | null = null) {
  return d.feed.append(tx, [{ topic: 'providers', op: 'invalidate', entityId }]);
}

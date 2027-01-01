import * as z from 'zod';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { MemoryDeps } from './ports';
import type { Row } from './rows';

export const revisionKey = (id: string) => 'memory.revision.' + id;

const counterSchema = z.int().nonnegative();
function checked(value: unknown) {
  const counter = counterSchema.safeParse(value);
  if (!counter.success) throw new KodaError('db.conflict');
  return counter.data;
}

export function nextRevision(d: MemoryDeps, tx: WriteTx, row: Row) {
  const key = revisionKey(row.id);
  const known = d.meta.get(key);
  const retained = tx.conn
    .prepare('SELECT max(rev) FROM memory_revisions WHERE memory_id=?')
    .pluck()
    .get(row.id);
  // An empty legacy history may already have expired. Its last number cannot be recovered.
  const floor = known === undefined && retained === null ? Math.max(1, row.updated_at) : 0;
  const previous = Math.max(
    known === undefined ? floor : checked(known),
    retained === null ? 0 : checked(retained),
  );
  const next = checked(previous + 1);
  d.meta.set(tx, key, next);
  return next;
}

export function keepRevision(d: MemoryDeps, tx: WriteTx, id: string, last: number) {
  const key = revisionKey(id);
  const known = d.meta.get(key);
  if (known === undefined || last > checked(known)) d.meta.set(tx, key, checked(last));
}

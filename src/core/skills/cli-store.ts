import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { Context } from './records';

export interface Checkout {
  root: string;
  skillId: string;
  dir: string;
  treeHash: string;
  version: number;
  refs: number;
  proof: string | null;
}
const columns = '*,skill_id skillId,tree_hash treeHash,ref_count refs';

export function checkouts(ctx: Context, root?: string) {
  return ctx.db.conn
    .prepare('select ' + columns + ' from skill_materializations where ? is null or root=?')
    .all(root ?? null, root ?? null) as Checkout[];
}

export function drop(tx: WriteTx, item: Checkout) {
  return tx.conn
    .prepare<[string, string, string | null], { written_at: number }>(
      'delete from skill_materializations where root=? and skill_id=? and proof is ? returning written_at',
    )
    .get(item.root, item.skillId, item.proof)?.written_at;
}

const insert = `insert into skill_materializations(root,skill_id,dir,version,tree_hash,ref_count,written_at,proof)
   values(?,?,?,?,?,?,?,?)`;
const upsert =
  insert +
  ` on conflict(root,skill_id) do update set dir=excluded.dir,version=excluded.version,
   tree_hash=excluded.tree_hash,ref_count=excluded.ref_count,written_at=excluded.written_at,proof=excluded.proof`;

function write(tx: WriteTx, sql: string, record: Checkout, writtenAt: number) {
  tx.conn
    .prepare(sql)
    .run(
      record.root,
      record.skillId,
      record.dir,
      record.version,
      record.treeHash,
      record.refs,
      writtenAt,
      record.proof,
    );
}

// Restore an already authenticated receipt without replacing a newer checkout.
export function reinstate(ctx: Context, record: Checkout, writtenAt: number) {
  ctx.db.write((tx) => write(tx, insert, record, writtenAt));
}

export function update(ctx: Context, record: Checkout) {
  ctx.db.write((tx) => {
    const fresh = tx.conn
      .prepare("select 1 from skills where id=? and state='active' and current_version=?")
      .get(record.skillId, record.version);
    if (!fresh) throw new KodaError('db.conflict');
    write(tx, upsert, record, ctx.clock.now());
  });
}

export function retake(ctx: Context, prior: Checkout, refs: number) {
  if (prior.refs === refs) return;
  ctx.db.write((tx) =>
    tx.conn
      .prepare('update skill_materializations set ref_count=? where root=? and skill_id=?')
      .run(refs, prior.root, prior.skillId),
  );
}

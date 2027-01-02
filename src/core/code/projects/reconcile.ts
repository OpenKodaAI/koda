import { KodaError } from '../../kernel';
import { publishEvent, type WriteTx } from '../../db';
import type { Catalog } from './catalog';
import { slug, type listed } from './discovery';
import type { ProjectsDeps } from './ports';
import { pathsOf } from './shared';

export function limits(tx: WriteTx, id: string) {
  const rows = tx.conn.prepare('select repo_id from worktrees').pluck().all();
  if (rows.length >= 200 || rows.filter((v) => v === id).length >= 50)
    throw new KodaError('worktree.limit');
}
/** The rows of the checkouts follow what Git lists. */
export function reconcile(
  d: ProjectsDeps,
  c: Catalog,
  tx: WriteTx,
  id: string,
  actual: Awaited<ReturnType<typeof listed>>,
) {
  const r = c.row(id),
    now = d.clock.now();
  const known = c.trees(id);
  for (const t of known) {
    if (!actual.some((a) => a.path === t.path) && t.state === 'ready' && !c.busy(t.id)) {
      tx.conn
        .prepare("update worktrees set state='missing',updated_at=? where id=?")
        .run(now, t.id);
      c.feed(tx, id, t.id);
    }
  }
  for (const a of actual) {
    const existing = known.find((t) => t.path === a.path);
    if (existing) {
      if (
        existing.state === 'missing' ||
        existing.state === 'failed' ||
        existing.branch !== a.branch
      ) {
        tx.conn
          .prepare(
            "update worktrees set state=case when state in ('missing','failed') then 'ready' else state end,branch=?,updated_at=? where id=?",
          )
          .run(a.branch, now, existing.id);
        c.feed(tx, id, existing.id);
      }
      continue;
    }
    limits(tx, id);
    const primary = a.path === r.path;
    const tree = d.ids.next('wtr');
    const name = primary ? 'primary' : slug(pathsOf(d).basename(a.path)) || 'tree';
    const taken = tx.conn
      .prepare('select 1 from worktrees where repo_id=? and name=?')
      .get(id, name);
    tx.conn
      .prepare(
        "insert into worktrees(id,repo_id,name,path,branch,base_branch,is_primary,origin_kind,state,created_at,updated_at) values(?,?,?,?,?,?,?,?,'ready',?,?)",
      )
      .run(
        tree,
        id,
        taken ? tree.toLowerCase() : name,
        a.path,
        a.branch,
        r.default_branch,
        Number(primary),
        primary ? 'primary' : 'ref',
        now,
        now,
      );
    c.feed(tx, id, tree);
  }
}
/** The sync job of a project ends with what it read (L20 §4.4, R4667). */
export function endForgeJob(d: ProjectsDeps, tx: WriteTx, repoId: string) {
  const id = 'forge:' + repoId;
  const { changes } = tx.conn.prepare('delete from sync_jobs where id=?').run(id);
  if (changes > 0) publishEvent(d, tx, 'sync_job.changed', 'system', { id });
}

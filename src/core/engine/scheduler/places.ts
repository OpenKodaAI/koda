import type { WriteTx } from '../../db';

/**
 * Who writes where (L06 §5.4, ADR 0138). A checkout has one writer at a time. Two linked worktrees
 * share no file, so each has its own. A project without Git is different: it is every file below
 * its folder, so it shares them with a project that is inside of it or around it (ADR 0212).
 */
export function sharedPlaces(tx: Pick<WriteTx, 'conn'>) {
  const near = tx.conn
    .prepare<[string], string>(
      `select o.id from worktrees t join repos r on r.id = t.repo_id
         join repos p on p.host_id is r.host_id and p.id <> r.id and (p.git = 0 or r.git = 0)
         join worktrees o on o.repo_id = p.id
        where t.id = ? and (
          o.path = t.path
          or substr(o.path, 1, length(t.path)) = t.path
            and substr(o.path, length(t.path) + 1, 1) in ('/', '\\')
          or substr(t.path, 1, length(o.path)) = o.path
            and substr(t.path, length(o.path) + 1, 1) in ('/', '\\'))`,
    )
    .pluck();
  const known = new Map<string, string[]>();
  /** The checkout itself, and the others that hold some of its files. */
  return (tree: string): string[] => {
    const found = known.get(tree) ?? [tree, ...near.all(tree)];
    known.set(tree, found);
    return found;
  };
}

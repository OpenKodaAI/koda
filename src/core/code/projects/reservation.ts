import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../../kernel';
import type { Catalog, Repo } from './catalog';
import type { ProjectService } from '../ports';
import type { ProjectsDeps } from './ports';
import { limits } from './reconcile';
import type { base } from './start';

export function reserveCheckout(
  d: ProjectsDeps,
  c: Catalog,
  r: Repo,
  input: Parameters<ProjectService['createWorktree']>[0],
  plan: Awaited<ReturnType<typeof base>>,
  path: string,
) {
  const { repoId, from } = input;
  const { name, branch, sha, source } = plan;
  if ('missing' in from) {
    const id = idSchema('wtr').parse(from.missing);
    return d.db.write((tx) => {
      const prior = c.tree(id);
      if (
        prior.state !== 'missing' ||
        prior.is_primary ||
        prior.repo_id !== repoId ||
        prior.name !== name ||
        prior.branch !== branch ||
        prior.path !== path
      )
        throw new KodaError('code.path_denied');
      if (c.busy(id)) throw new KodaError('worktree.sessions_running');
      const now = d.clock.now();
      tx.conn
        .prepare(
          "update worktrees set state='creating',setup_state='none',cleanup_resumed_at=?,updated_at=? where id=?",
        )
        .run(now, now, id);
      c.feed(tx, repoId, id);
      return id;
    });
  }
  const id = d.ids.next('wtr'),
    now = d.clock.now();
  const kind =
    'pull' in from
      ? 'pull'
      : 'issue' in from
        ? 'issue'
        : 'checkpoint' in from
          ? 'checkpoint'
          : 'ref';
  d.db.write((tx) => {
    limits(tx, repoId);
    if (c.trees(repoId).some((t) => t.name === name || t.path === path))
      throw new KodaError('worktree.name_taken');
    tx.conn
      .prepare(
        "insert into worktrees(id,repo_id,name,path,branch,base_branch,base_sha,origin_kind,origin_issue_number,origin_pull_number,origin_pull_head,origin_checkpoint_ref,task_id,state,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,'creating',?,?)",
      )
      .run(
        id,
        repoId,
        name,
        path,
        branch,
        r.default_branch,
        sha,
        kind,
        'issue' in from ? from.issue : null,
        'pull' in from ? from.pull : null,
        source ?? null,
        'checkpoint' in from ? from.checkpoint : null,
        input.taskId ?? null,
        now,
        now,
      );
    c.feed(tx, repoId, id);
  });

  return id;
}

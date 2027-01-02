import { verifyLocal } from './membership';
import { assertBinding } from '../git';
import { activity } from './activity';
import { realpathSync } from 'node:fs';
import { RepoSchema, WorktreeSchema } from '@koda/contracts/entities/code';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { WorkingCopy } from '../ports';
import { nothingToReview, plainReview } from './plain';
import type { ProjectsDeps } from './ports';
import { grant, type Repo, type Tree } from './rows';
import { exclusive, pathsOf } from './shared';
export { grant, type Repo, type Tree } from './rows';
/** One set for all computers, since the rows are here. */
export const projectLocks = () => ({
  writers: exclusive(),
  index: exclusive(),
  panelStatus: exclusive(),
  projects: exclusive(),
});
export function catalog(
  d: ProjectsDeps,
  locks = projectLocks(),
  /** A list has the projects of all computers. */
  trustOf: (hostId: string | null) => Pick<ProjectsDeps['trust'], 'current'> = () => d.trust,
) {
  const { conn } = d.db;
  const { writers, index, panelStatus, projects } = locks;
  function row(id: string) {
    const row = conn.prepare('select * from repos where id=?').get(id) as Repo | undefined;
    if (!row) throw new KodaError('code.repo_not_found');
    return row;
  }
  function tree(id: string) {
    const t = conn.prepare('select * from worktrees where id=?').get(id) as Tree | undefined;
    if (!t) throw new KodaError('code.worktree_not_found');
    return t;
  }
  function trusted(r: Repo) {
    return (
      r.trust === 'trusted' &&
      !!r.git_config_hash &&
      grant(r) === trustOf(r.host_id).current(r.path)
    );
  }
  function busy(id: string) {
    return (
      writers.busy(id) ||
      index.busy(id) ||
      !!conn
        .prepare(
          "select 1 from terminals where worktree_id=? and kind='user' and state<>'exited' limit 1",
        )
        .get(id) ||
      !!conn
        .prepare(
          `select 1 from runs join conversations c on c.id=runs.conversation_id where c.worktree_id=? and runs.status in ('queued','running','waiting_approval','waiting_input','held','paused') limit 1`,
        )
        .get(id)
    );
  }
  function trees(repoId: string) {
    return conn
      .prepare('select * from worktrees where repo_id=? order by is_primary desc,created_at,id')
      .all(repoId) as Tree[];
  }
  function treeView(t: Tree, scope = d.forge.cacheScope(t.repo_id) ?? null) {
    return WorktreeSchema.parse({
      id: t.id,
      repoId: t.repo_id,
      name: t.name,
      displayPath:
        '…/' +
        d
          .redact(pathsOf(d).basename(t.path))
          .replace(/[\p{Cc}\p{Cf}]/gu, '')
          .slice(0, 1024),
      branch: t.branch,
      baseBranch: t.base_branch,
      primary: !!t.is_primary,
      keepAfterMerge: !!t.keep_after_merge,
      added: t.added,
      removed: t.removed,
      ...activity(d, t, scope),
      state: t.state,
      setupState: t.setup_state,
      ...(t.origin_pull_head ? { originPullHead: t.origin_pull_head } : {}),
    });
  }
  function repo(id: string) {
    const r = row(id);
    const scope = d.forge.cacheScope(id) ?? null;
    return RepoSchema.parse({
      id,
      name: r.name,
      owner: r.owner,
      host: r.forge,
      hostId: r.host_id ?? 'hst_local',
      defaultBranch: r.default_branch,
      remoteName: r.remote_name,
      objectFormat: r.object_format,
      worktrees: trees(id).map((t) => treeView(t, scope)),
      gitProfileId: r.git_profile_id ?? undefined,
      reviewerAgentId: r.reviewer_agent_id ?? undefined,
      ciAgentId: r.ci_agent_id ?? undefined,
      trust: trusted(r) ? 'trusted' : 'untrusted',
      ...(r.git ? {} : { git: false }),
    });
  }
  function resolve(id: string, script: boolean | 'copy' = false): WorkingCopy {
    const t = tree(id),
      r = row(t.repo_id);
    if (
      t.state !== 'ready' &&
      !(script === 'copy'
        ? t.state === 'copying'
        : script && ['setup', 'archiving'].includes(t.state))
    )
      throw new KodaError('code.worktree_not_found');
    assertBinding({ workspace: d.workspace, hostId: r.host_id ?? undefined });
    if (script && !trusted(r)) throw new KodaError('code.untrusted');
    for (const path of new Set([t.path, r.path])) {
      if (!d.allowed(path)) throw new KodaError('code.path_denied');
      if (d.workspace.target.kind === 'local')
        try {
          if (realpathSync.native(path) !== path) throw new KodaError('code.path_denied');
        } catch {
          throw new KodaError('code.path_denied');
        }
    }
    const is = { primary: !!t.is_primary, git: !!r.git };
    if (d.workspace.target.kind === 'local' && !verifyLocal(r.path, t.path, is))
      throw new KodaError('code.path_denied');
    return {
      repoId: r.id,
      root: t.path,
      mainRoot: r.path,
      git: is.git,
      hostId: r.host_id,
      worktreeId: id,
      format: r.object_format,
    };
  }
  /** A checkout for something that only Git can do. */
  function checkout(id: string) {
    const w = resolve(id);
    if (!w.git) throw new KodaError('git.not_a_repository');
    return w;
  }
  function primary(repoId: string) {
    const t = trees(repoId).find((t) => t.is_primary);
    if (!t) {
      row(repoId);
      throw new KodaError('code.worktree_not_found');
    }
    return resolve(t.id);
  }
  const mainCheckout = (repoId: string) => checkout(primary(repoId).worktreeId);
  async function reviewed(w: WorkingCopy, signal = new AbortController().signal) {
    const r = row(w.repoId);
    if (!trusted(r) || !r.git_config_hash) throw new KodaError('code.untrusted');
    const current = w.git
      ? await d.git.inspect(w.root, signal)
      : await plainReview(d, w.root, 'code.git_config_changed');
    const fresh = row(r.id);
    if (!trusted(fresh) || grant(fresh) !== grant(r)) throw new KodaError('code.untrusted');
    // A folder without a `.git` brings nothing that Git runs, so there is nothing to read again.
    if (w.git && current.gitConfigHash !== r.git_config_hash && !nothingToReview(r, current))
      throw new KodaError('code.git_config_changed');
    return current;
  }
  async function authority(w: WorkingCopy, signal?: AbortSignal) {
    return (await reviewed(w, signal)).gitConfigHash;
  }
  function feed(tx: WriteTx, repoId: string, worktreeId?: string, remove = false) {
    return d.feed.append(tx, [
      { topic: 'repos', entityId: repoId, op: remove && !worktreeId ? 'delete' : 'invalidate' },
      ...(worktreeId
        ? [
            {
              topic: 'worktrees',
              entityId: worktreeId,
              op: remove ? ('delete' as const) : ('invalidate' as const),
            },
          ]
        : []),
    ]);
  }
  return {
    row,
    tree,
    trees,
    treeView,
    repo,
    resolve,
    checkout,
    primary,
    mainCheckout,
    authority,
    reviewed,
    trusted,
    busy,
    feed,
    writers,
    index,
    panelStatus,
    projects,
  };
}
export type Catalog = ReturnType<typeof catalog>;

import { verifyLocal } from './membership';
import { assertBinding } from '../git';
import { activity } from './activity';
import { realpathSync } from 'node:fs';
import {
  RepoSchema,
  WorktreeSchema,
  type RepoView,
  type WorktreeView,
} from '@koda/contracts/entities/code';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { exclusive, hash, pathsOf } from './shared';
export type Repo = {
  id: RepoView['id'];
  path: string;
  host_id: string | null;
  name: string;
  owner: string;
  forge: RepoView['host'];
  forge_base_url: string | null;
  default_branch: string;
  remote_name: string;
  object_format: RepoView['objectFormat'];
  git_profile_id: string | null;
  reviewer_agent_id: string | null;
  ci_agent_id: string | null;
  trust: RepoView['trust'];
  git_config_hash: string | null;
  git_review: string | null;
  setup_script_hash_ok: string | null;
  archive_script_hash_ok: string | null;
};
export type Tree = {
  id: WorktreeView['id'];
  name: string;
  path: string;
  branch: string;
  repo_id: RepoView['id'];
  base_branch: string;
  is_primary: number;
  keep_after_merge: number;
  cleanup_resumed_at: number | null;
  added: number;
  removed: number;
  state: WorktreeView['state'];
  setup_state: WorktreeView['setupState'];
  origin_pull_number: number | null;
  origin_pull_head: WorktreeView['originPullHead'] | null;
  status_cache: WorktreeView['status'];
  created_at: number;
  updated_at: number;
};
export function grant(r: Repo) {
  return hash([
    'project',
    ...(r.host_id === null ? [] : ['host', r.host_id]),
    r.id,
    r.path,
    r.git_config_hash,
    r.setup_script_hash_ok,
    r.archive_script_hash_ok,
    ...(r.git_review === null ? [] : [r.git_review]),
  ]);
}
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
    if (d.workspace.target.kind === 'local' && !verifyLocal(r.path, t.path, !!t.is_primary))
      throw new KodaError('code.path_denied');
    return {
      repoId: r.id,
      root: t.path,
      mainRoot: r.path,
      hostId: r.host_id,
      worktreeId: id,
      format: r.object_format,
    };
  }
  function primary(repoId: string) {
    const t = trees(repoId).find((t) => t.is_primary);
    if (!t) {
      row(repoId);
      throw new KodaError('code.worktree_not_found');
    }
    return resolve(t.id);
  }
  async function reviewed(w: WorkingCopy, signal = new AbortController().signal) {
    const r = row(w.repoId);
    if (!trusted(r) || !r.git_config_hash) throw new KodaError('code.untrusted');
    const current = await d.git.inspect(w.root, signal);
    const fresh = row(r.id);
    if (!trusted(fresh) || grant(fresh) !== grant(r)) throw new KodaError('code.untrusted');
    if (current.gitConfigHash !== r.git_config_hash) throw new KodaError('code.git_config_changed');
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
    primary,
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

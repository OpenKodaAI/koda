import type { PlainFolder, RepoView, TrustPreview } from '@koda/contracts/entities/code';
import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { hashOf } from '../connections/config';
import { fail, result } from '../kernel';
import { paginate } from '../handlers/lists';
import { assigned, forgeStatus, profile } from './profiles';
import { cloneInfo, enrol } from './enrol';
import { addOnHost } from './on-host';
import { change, current, inUse, ok, safePath, trusted, type Handlers } from './shared';
import { forget } from './worktrees';

async function preview(ctx: MockContext, r: RepoView): Promise<TrustPreview> {
  const row = ctx.state.code.reviews.get(r.id) ?? fail('code.repo_not_found');
  const plain = r.git === false;
  const gitConfigHash = await hashOf(plain ? ['no repository'] : [r.id, r.remoteName]);
  const reviewHash = await hashOf([row.realpath, gitConfigHash, row.setup, row.archive]);
  async function script(kind: 'setup' | 'archive') {
    return { commands: row[kind], hash: await hashOf(row[kind]), approved: row.approved.has(kind) };
  }
  return {
    realpath: row.realpath,
    gitConfigHash,
    reviewHash,
    entries: plain ? [] : [{ kind: 'config', name: 'remote', display: r.remoteName }],
    ...(r.trust === 'trusted' ? { changedKeys: [] } : {}),
    ...(row.setup.length ? { setup: await script('setup') } : {}),
    ...(row.archive.length ? { archive: await script('archive') } : {}),
  };
}
type Confirmation =
  InputOf<'code.trustProject'> | InputOf<'code.confirmGitConfig'> | InputOf<'code.approveScripts'>;
async function confirm(ctx: MockContext, i: Confirmation) {
  const code = ctx.state.code;
  const r = code.repo(i.repoId);
  if (!('reviewHash' in i)) trusted(r);
  const hashes = await preview(ctx, r);
  const row = code.reviews.get(i.repoId) ?? fail('code.repo_not_found');
  if (ctx.state.vault.state !== 'unlocked') fail('vault.locked');
  if ('reviewHash' in i) {
    if (hashes.reviewHash !== i.reviewHash) fail('code.hash_stale');
    row.approved.clear();
    r.trust = 'trusted';
  } else if ('gitConfigHash' in i) {
    if (hashes.gitConfigHash !== i.gitConfigHash) fail('code.hash_stale');
  } else {
    if (
      (i.setupHash && i.setupHash !== hashes.setup?.hash) ||
      (i.archiveHash && i.archiveHash !== hashes.archive?.hash)
    )
      fail('code.hash_stale');
    if (i.setupHash) row.approved.add('setup');
    if (i.archiveHash) row.approved.add('archive');
  }
  ctx.kernel.change('vault', r.id);
  return result(current(ctx, r), change(ctx, r.id));
}
function add(i: InputOf<'code.addProject'>, ctx: MockContext) {
  if (i.hostId && i.hostId !== 'hst_local')
    return 'path' in i ? addOnHost(i.hostId, i.path, ctx) : fail('code.path_denied');
  const pick = ctx.state.files.take('path' in i ? i.path : i.into, ctx.clientId);
  if (!('files' in pick) || !pick.name || pick.name.length > 256 || /[/\\\p{Cc}]/u.test(pick.name))
    fail('code.path_denied');
  safePath(pick.name);
  const git = 'cloneUrl' in i || pick.files.some(({ name }) => name.startsWith('.git/'));
  const at = { realpath: '/mock/' + pick.name, folder: pick.name, files: pick.files, git };
  const named =
    'cloneUrl' in i
      ? cloneInfo(i.cloneUrl)
      : { name: pick.name, host: 'local' as const, owner: 'local' };
  return enrol(ctx, named, { hostId: 'hst_local', ...at });
}
/** What is around a folder without Git. */
function folder(ctx: MockContext, r: RepoView): PlainFolder | undefined {
  if (r.git !== false) return undefined;
  const { contains } = ctx.state.code.reviews.get(r.id) ?? fail('code.repo_not_found');
  return { contains, canStartGit: contains.length === 0 };
}
function startGit({ repoId }: InputOf<'code.startGit'>, ctx: MockContext) {
  const r = ctx.state.code.repo(repoId);
  if (r.git === false) {
    if (!folder(ctx, r)?.canStartGit) fail('code.path_denied');
    delete r.git;
    r.defaultBranch = 'main';
    for (const tree of r.worktrees) tree.branch = tree.baseBranch = 'main';
  }
  return result(current(ctx, r), change(ctx, r.id, r.worktrees[0]?.id));
}
function update(i: InputOf<'code.updateProject'>, ctx: MockContext) {
  const r = ctx.state.code.repo(i.repoId);
  for (const key of ['reviewerAgentId', 'ciAgentId'] as const) if (i[key]) ctx.state.agent(i[key]);
  if (i.remoteName && i.remoteName !== r.remoteName) fail('git.ref_not_found');
  if (i.gitProfileId) assigned(ctx, { ...r, gitProfileId: profile(ctx, i.gitProfileId).id });
  if (i.cleanup) {
    const tree = ctx.state.code.tree(i.cleanup.worktreeId);
    if (tree.repoId !== r.id) fail('code.worktree_not_found');
    tree.keepAfterMerge = i.cleanup.keep;
  }
  for (const key of ['reviewerAgentId', 'ciAgentId', 'gitProfileId'] as const) {
    const next = i[key];
    if (next === null) delete r[key];
    else if (next !== undefined) Object.assign(r, { [key]: next });
  }
  return result(current(ctx, r), change(ctx, r.id, i.cleanup?.worktreeId));
}
export const projectHandlers = {
  'code.listHosts': (_, ctx) => ctx.state.hosts.code(),
  'code.listRepos': (input, ctx) =>
    paginate(
      [...ctx.state.code.repos.values()].map((r) => current(ctx, r)),
      input,
      50,
      100,
    ),
  'code.getRepo': async (i, ctx) => {
    const r = ctx.state.code.repo(i.repoId);
    const around = folder(ctx, r);
    return {
      ...current(ctx, r),
      forgeStatus: forgeStatus(ctx, r),
      ...(around ? { folder: around } : {}),
      ...(i.preview ? { preview: await preview(ctx, r) } : {}),
    };
  },
  'code.addProject': add,
  'code.startGit': startGit,
  'code.updateProject': update,
  'code.trustProject': (i, ctx) => confirm(ctx, i),
  'code.confirmGitConfig': (i, ctx) => confirm(ctx, i),
  'code.approveScripts': (i, ctx) => confirm(ctx, i),
  'code.removeProject': ({ repoId }, ctx) => {
    const code = ctx.state.code;
    const r = code.repo(repoId);
    if (r.worktrees.some((t) => inUse(ctx, t))) fail('code.worktrees_active');
    for (const tree of [...r.worktrees]) forget(ctx, tree);
    for (const [key, p] of code.pulls)
      if (p.repoId === repoId) {
        code.pulls.delete(key);
        code.timeline.delete(key);
        code.files.delete(key);
      }
    for (const [key, n] of code.notes)
      if (n.scope.startsWith('pr:' + repoId + '#')) code.notes.delete(key);
    for (const table of [code.issues, code.pipelines, code.explanations])
      for (const [key, item] of table) if (item.repoId === repoId) table.delete(key);
    for (const key of code.assignments.keys())
      if (key.startsWith(repoId + '#')) code.assignments.delete(key);
    for (const key of code.pullAccounts.keys())
      if (key.startsWith('pr:' + repoId + '#')) code.pullAccounts.delete(key);
    code.reviews.delete(repoId);
    code.repos.delete(repoId);
    return result(ok, change(ctx, repoId, undefined, true));
  },
} satisfies Handlers;

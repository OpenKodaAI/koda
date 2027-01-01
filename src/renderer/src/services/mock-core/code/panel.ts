import type { SourceControlView, WorktreeView } from '@koda/contracts/entities/code';
import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { paginate } from '../handlers/lists';
import { hashOf } from '../connections/config';
import { change, ok, reveal, safePath, trusted, type Handlers } from './shared';
import { assigned, forgeStatus } from './profiles';

function state(ctx: MockContext, id: string): SourceControlView {
  const code = ctx.state.code;
  const t = code.active(id);
  const { changes, ahead, behind, pushed, commits } = code.panel(id);
  return {
    worktreeId: t.id,
    branch: t.branch,
    baseBranch: t.baseBranch,
    ahead,
    behind,
    pushed,
    changes: changes.slice(0, 10000),
    recentCommits: commits.slice(0, 3),
    notes: code.scoped(id),
    truncated: changes.length > 10000,
    polling: false,
  };
}
function changed(ctx: MockContext, t: WorktreeView) {
  const view = state(ctx, t.id);
  t.added = view.changes.reduce((n, c) => n + c.added, 0);
  t.removed = view.changes.reduce((n, c) => n + c.removed, 0);
  return result(view, change(ctx, t.repoId, t.id));
}
type Edit = 'stage' | 'unstage' | 'discard';
function selectedPaths(changes: SourceControlView['changes'], paths: string[], kind: Edit) {
  paths.forEach(safePath);
  const selected = new Set(paths);
  const known = new Set<string>();
  for (const file of changes) {
    if (kind === 'discard' && file.staged) continue;
    known.add(file.path);
    if (
      kind === 'unstage' &&
      file.staged &&
      file.status === 'renamed' &&
      file.previousPath &&
      selected.has(file.path)
    )
      known.add(file.previousPath);
  }
  if (paths.some((path) => !known.has(path))) fail('git.path_not_changed');
  return selected;
}
function edit(ctx: MockContext, { worktreeId, paths }: InputOf<'code.stage'>, kind: Edit) {
  const t = ctx.state.code.active(worktreeId);
  const panel = ctx.state.code.panel(t.id);
  const selected = selectedPaths(panel.changes, paths, kind);
  if (kind === 'discard')
    panel.changes = panel.changes.filter((c) => c.staged || !selected.has(c.path));
  else
    for (const c of panel.changes) {
      if (!selected.has(c.path)) continue;
      c.staged = kind === 'stage';
      if (c.staged && c.status === 'untracked') c.status = 'added';
    }
  return changed(ctx, t);
}
function destination(ctx: MockContext, t: WorktreeView, force = false) {
  const r = ctx.state.code.repo(t.repoId);
  trusted(r);
  assigned(ctx, r);
  if (t.originPullHead === 'fork') fail('git.pr_from_fork');
  if (force && r.defaultBranch === t.branch) fail('git.protected_branch');
  if (!force && ctx.state.code.panel(t.id).behind) fail('git.rejected_non_fast_forward');
  if (forgeStatus(ctx, r).state !== 'ok') fail('git.auth_failed');
  return r.remoteName + '/' + t.branch;
}
function pushed(ctx: MockContext, t: WorktreeView) {
  const panel = ctx.state.code.panel(t.id);
  panel.pushed = true;
  panel.ahead = 0;
  panel.behind = 0;
}
async function commit(i: InputOf<'code.commit'>, ctx: MockContext) {
  const { message, worktreeId } = i;
  if (!message.trim() || message.includes('\0')) fail('git.empty_message');
  const code = ctx.state.code;
  const t = code.active(worktreeId);
  const r = code.repo(t.repoId);
  trusted(r);
  const panel = code.panel(t.id);
  const sha = (await hashOf([worktreeId, ctx.kernel.newId('commit'), message])).slice(
    0,
    r.objectFormat === 'sha1' ? 40 : 64,
  );
  if (code.panel(t.id) !== panel) fail('code.worktree_not_found');
  if (!i.amend && !panel.changes.some((c) => c.staged)) fail('git.nothing_staged');
  if (i.push) destination(ctx, t);
  const p = assigned(ctx, r) ?? fail('git.identity_missing');
  panel.commits.splice(0, i.amend ? 1 : 0, {
    sha,
    message,
    author: p.authorName,
    at: ctx.kernel.iso(),
  });
  for (const c of panel.changes) if (c.staged) panel.committed.add(c.path);
  panel.changes = panel.changes.filter((c) => !c.staged);
  panel.pushed = false;
  if (!i.amend || panel.ahead === 0) panel.ahead++;
  if (i.push) pushed(ctx, t);
  const { value, changeSeq } = changed(ctx, t);
  return result({ sha, state: value }, changeSeq);
}
export const panelHandlers = {
  'code.sourceControl': ({ worktreeId }, ctx) => state(ctx, worktreeId),
  'code.diff': ({ worktreeId, path, staged }, ctx) => {
    const p = ctx.state.code.panel(worktreeId);
    safePath(path);
    if (!p.changes.some((c) => c.path === path && c.staged === staged))
      fail('git.path_not_changed');
    return p.diffs.find((d) => d.path === path) ?? fail('git.path_not_changed');
  },
  'code.log': (i, ctx) => paginate(ctx.state.code.panel(i.worktreeId).commits, i, 50, 100),
  'code.stage': (i, ctx) => edit(ctx, i, 'stage'),
  'code.unstage': (i, ctx) => edit(ctx, i, 'unstage'),
  'code.discard': (i, ctx) => edit(ctx, i, 'discard'),
  'code.commit': commit,
  'code.fetch': ({ repoId }, ctx) => {
    const r = ctx.state.code.repo(repoId);
    trusted(r);
    if (forgeStatus(ctx, r).state !== 'ok') fail('git.auth_failed');
    const t = r.worktrees.find((x) => x.primary) ?? fail('code.worktree_not_found');
    return result(ok, change(ctx, r.id, t.id));
  },
  'code.push': ({ worktreeId, forceWithLease }, ctx) => {
    const t = ctx.state.code.active(worktreeId);
    const upstream = destination(ctx, t, forceWithLease);
    pushed(ctx, t);
    return result({ ...ok, upstream }, change(ctx, t.repoId, t.id));
  },
  'code.stashList': ({ worktreeId }, ctx) =>
    ctx.state.code
      .panel(worktreeId)
      .stashes.slice(0, 100)
      .map(({ changes, at, message }, index) => ({ index, at, message, files: changes.length })),
  'code.stash': ({ worktreeId, message }, ctx) => {
    const t = ctx.state.code.active(worktreeId);
    const panel = ctx.state.code.panel(t.id);
    if (panel.changes.length)
      panel.stashes.unshift({
        message: message ?? 'WIP ' + t.branch,
        at: ctx.kernel.iso(),
        changes: panel.changes,
      });
    panel.changes = [];
    return changed(ctx, t);
  },
  'code.stashPop': ({ worktreeId, index }, ctx) => {
    const t = ctx.state.code.active(worktreeId);
    const panel = ctx.state.code.panel(t.id);
    const stash = panel.stashes[index] ?? fail('git.stash_not_found');
    if (stash.changes.some((c) => panel.changes.some((d) => d.path === c.path)))
      fail('git.stash_conflict');
    panel.changes.push(...stash.changes);
    panel.stashes.splice(index, 1);
    return changed(ctx, t);
  },
  'code.openInEditor': ({ worktreeId, path }, ctx) => {
    const t = ctx.state.code.active(worktreeId);
    if (ctx.state.code.repo(t.repoId).hostId !== 'hst_local') fail('code.path_denied');
    safePath(path);
    const file =
      ctx.state.code.panel(worktreeId).diffs.find((f) => f.path === path) ??
      fail('code.path_denied');
    return result({ ...ok, revealed: file.revealOnly ?? reveal(path) }, ctx.kernel.head);
  },
} satisfies Handlers;

import type { RepoView, WorktreeView } from '@koda/contracts/entities/code';
import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { change, inUse, issueKey, ok, prKey, slug, trusted, type Handlers } from './shared';
import { cleanPanel } from './state';
import { forgeStatus } from './profiles';

type Start = InputOf<'code.createWorktree'>;
function restore(ctx: MockContext, r: RepoView, id: string) {
  const tree = ctx.state.code.tree(id);
  if (tree.repoId !== r.id) fail('code.worktree_not_found');
  if (tree.primary) fail('worktree.primary');
  if (
    tree.state !== 'missing' ||
    r.worktrees.some((t) => t.id !== id && t.displayPath === tree.displayPath)
  )
    fail('worktree.name_taken');
  if (inUse(ctx, tree)) fail('worktree.sessions_running');
  if (tree.branch === 'HEAD') fail('git.ref_not_found');
  tree.state = 'ready';
  tree.setupState = 'none';
  return tree;
}
function source(ctx: MockContext, r: RepoView, i: Start) {
  const { from } = i;
  if ('ref' in from) {
    if (/(^-|[\s~^:?*\\[]|\.\.)/.test(from.ref)) fail('git.invalid_ref');
    if (![r.defaultBranch, 'HEAD', ...r.worktrees.map((t) => t.branch)].includes(from.ref))
      fail('git.ref_not_found');
    return i.name ?? slug(from.ref);
  }
  if ('checkpoint' in from) fail('git.ref_not_found');
  if (forgeStatus(ctx, r).state !== 'ok') fail('forge.unavailable');
  if ('pull' in from) {
    if (!ctx.state.code.pulls.has(prKey(r.id, from.pull))) fail('forge.not_found');
    return 'pr-' + from.pull;
  }
  if ('issue' in from) {
    const issue = ctx.state.code.issues.get(issueKey(r.id, from.issue)) ?? fail('forge.not_found');
    return slug(from.issue + '-' + issue.title);
  }
  fail('rpc.invalid_input');
}
export function runScript(ctx: MockContext, t: WorktreeView, kind: 'setup' | 'archive') {
  const code = ctx.state.code;
  trusted(code.repo(t.repoId));
  const row = code.reviews.get(t.repoId);
  if (!row?.approved.has(kind)) fail('code.script_not_approved');
  const term = code.terminals.start({
    kind,
    worktreeId: t.id,
    repoId: t.repoId,
    cwd: row.realpath,
    title: kind,
  });
  const failed = row[kind].some((line) => /^(?:false|exit [1-9]\d*)$/.test(line));
  code.terminals.exit(term.id, failed ? 1 : 0);
  if (kind === 'setup') t.setupState = failed ? 'failed' : 'done';
  return term.id;
}
function fresh(ctx: MockContext, r: RepoView, i: Start, setup: boolean): WorktreeView {
  const code = ctx.state.code;
  const original = source(ctx, r, i);
  const name = i.name ?? original;
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) fail('git.invalid_ref');
  if (r.worktrees.length >= 50 || ctx.state.worktrees.size >= 200) fail('worktree.limit');
  const branch = String(ctx.state.setting('git.branchPrefix') ?? 'koda/') + original;
  if (r.worktrees.some((t) => t.name === name || t.branch === branch)) fail('worktree.name_taken');
  const base = r.worktrees.find((t) => t.primary) ?? fail('code.worktree_not_found');
  const tree: WorktreeView = {
    repoId: r.id,
    id: ctx.kernel.newId('wtr'),
    name,
    branch,
    displayPath: '…/' + name,
    primary: false,
    baseBranch: r.defaultBranch,
    added: 0,
    removed: 0,
    sessionIds: [],
    state: 'ready',
    setupState: 'none',
    status: 'idle',
    keepAfterMerge: false,
    ...('pull' in i.from
      ? { pullRequestNumber: i.from.pull, originPullHead: 'same-repo' as const }
      : {}),
  };
  // An approved setup must be able to start before the new checkout becomes visible.
  if (setup) code.terminals.checkCapacity(tree.id);
  code.panels.set(tree.id, cleanPanel([...code.panel(base.id).commits]));
  ctx.state.worktrees.set(tree.id, tree.id);
  r.worktrees.push(tree);
  return tree;
}
export function createTree(ctx: MockContext, i: Start) {
  const r = ctx.state.code.repo(i.repoId);
  trusted(r);
  if (i.agentId) ctx.state.agent(i.agentId);
  const setup = ctx.state.code.reviews.get(r.id)?.approved.has('setup') ?? false;
  const tree = 'missing' in i.from ? restore(ctx, r, i.from.missing) : fresh(ctx, r, i, setup);
  if (setup) runScript(ctx, tree, 'setup');
  return result(tree, change(ctx, r.id, tree.id));
}
export function forget(ctx: MockContext, t: WorktreeView) {
  const code = ctx.state.code;
  const r = code.repo(t.repoId);
  r.worktrees.splice(r.worktrees.indexOf(t), 1);
  ctx.state.worktrees.delete(t.id);
  code.panels.delete(t.id);
  for (const note of code.scoped(t.id)) code.notes.delete(note.id);
  for (const term of code.terminals.list(t.id)) code.terminals.close(term.id);
  for (const c of ctx.state.conversations.values()) {
    if (c.worktreeId !== t.id) continue;
    delete c.worktreeId;
    ctx.state.putConversation(c);
  }
  return change(ctx, r.id, t.id, true);
}
export const treeHandlers = {
  'code.createWorktree': (i, ctx) => createTree(ctx, i),
  'code.removeWorktree': ({ worktreeId, force }, ctx) => {
    const code = ctx.state.code,
      t = code.tree(worktreeId);
    if (t.primary) fail('worktree.primary');
    if (inUse(ctx, t)) fail('worktree.sessions_running');
    if (t.state === 'ready' && !force && code.panel(t.id).changes.length) fail('worktree.dirty');
    if (t.state === 'ready' && code.reviews.get(t.repoId)?.approved.has('archive'))
      runScript(ctx, t, 'archive');
    return result(ok, forget(ctx, t));
  },
  'code.runWorktreeScript': ({ worktreeId, kind }, ctx) => {
    const t = ctx.state.code.active(worktreeId);
    return result({ terminalId: runScript(ctx, t, kind) }, change(ctx, t.repoId, t.id));
  },
} satisfies Handlers;

import type { PullRequestView } from '@koda/contracts/entities/forge';
import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { ok, change, issueKey, prKey, type Handlers } from '../code/shared';
import { createTree } from '../code/worktrees';
import { applyChange } from '../work/change';
import { importedIssue, importIssue } from '../work/issues';
import { access, issue, pull } from './lists';

export function changed(ctx: MockContext, p: PullRequestView) {
  const code = ctx.state.code;
  const comments = code.timeline.get(prKey(p.repoId, p.number)) ?? [];
  p.commentCount = comments.length;
  p.comments = comments.slice(0, 50);
  p.updatedAt = ctx.kernel.iso();
  const tree = code.repo(p.repoId).worktrees.find((t) => t.pullRequestNumber === p.number);
  return result(p, change(ctx, p.repoId, tree?.id));
}
function create(i: InputOf<'code.createPull'>, ctx: MockContext) {
  const code = ctx.state.code;
  const t =
    [...code.repos.values()]
      .flatMap((r) => r.worktrees)
      .find((t) => t.id === i.worktreeId && t.state === 'ready') ?? fail('forge.not_found');
  const { repo, account } = access(ctx, t.repoId);
  const panel = code.panel(t.id);
  if (!panel.pushed) fail('git.not_pushed');
  const headSha = panel.commits[0]?.sha ?? fail('git.ref_not_found');
  const existing = [...code.pulls.values()].filter((p) => p.repoId === t.repoId);
  const open = existing.filter((p) => !p.fork && ['open', 'draft'].includes(p.state));
  if (open.some((p) => p.sourceBranch === t.branch)) fail('forge.action_unsupported');
  const number = 1 + Math.max(0, ...existing.map((p) => p.number));
  const key = prKey(t.repoId, number);
  const diffs = panel.diffs.filter((file) => panel.committed.has(file.path));
  const p: PullRequestView = {
    repoId: repo.id,
    number,
    title: i.title,
    body: i.body,
    state: i.draft ? 'draft' : 'open',
    headSha,
    author: { kind: 'human', name: ctx.state.profile.name },
    sourceBranch: t.branch,
    targetBranch: i.base ?? repo.defaultBranch,
    added: diffs.reduce((n, d) => n + d.added, 0),
    removed: diffs.reduce((n, d) => n + d.removed, 0),
    filesChanged: diffs.length,
    commits: null,
    labels: [],
    reviewers: [],
    reviewDecision: 'review-required',
    mergeable: 'checking',
    checks: [],
    comments: [],
    createdAt: ctx.kernel.iso(),
    updatedAt: ctx.kernel.iso(),
  };
  t.pullRequestNumber = number;
  code.pulls.set(key, p);
  code.pullAccounts.set(key, account.id);
  code.timeline.set(key, []);
  code.files.set(key, structuredClone(diffs));
  return changed(ctx, p);
}
export const pullHandlers = {
  'code.createPull': create,
  'code.updatePull': (i, ctx) => {
    const p = pull(ctx, i);
    if (p.state === 'merged') fail('forge.action_unsupported');
    if (i.title !== undefined) p.title = i.title;
    if (i.body !== undefined) p.body = i.body;
    if (i.state) p.state = i.state;
    if (i.ready !== undefined && p.state !== 'closed') p.state = i.ready ? 'open' : 'draft';
    return changed(ctx, p);
  },
  'code.merge': (i, ctx) => {
    const p = pull(ctx, i);
    const r = ctx.state.code.repo(i.repoId);
    if (p.headSha !== i.expectedHeadSha || (r.host === 'bitbucket' && !i.acceptNonAtomicHead))
      fail('forge.head_changed');
    if (
      p.state !== 'open' ||
      p.mergeable !== 'clean' ||
      p.checks.some((c) => c.status === 'failure')
    )
      fail('forge.not_mergeable');
    p.state = 'merged';
    p.autoMerge = false;
    return changed(ctx, p);
  },
  'code.deleteMergedBranch': (input, ctx) => {
    const p = pull(ctx, input);
    if (p.state !== 'merged') fail('forge.not_mergeable');
    if (p.headSha !== input.expectedHeadSha || p.sourceBranch !== input.expectedSourceBranch)
      fail('forge.head_changed');
    const code = ctx.state.code;
    const repo = code.repo(p.repoId);
    if (p.fork || p.sourceBranch === p.targetBranch || p.sourceBranch === repo.defaultBranch)
      fail('forge.action_unsupported');
    const key = prKey(p.repoId, p.number);
    if (code.deletedSources.has(key)) fail('forge.not_found');
    const tree = repo.worktrees.find((t) => t.branch === p.sourceBranch);
    if (tree) {
      const panel = code.panel(tree.id);
      if (panel.pushed && panel.commits[0] && panel.commits[0].sha !== p.headSha)
        fail('forge.head_changed');
      panel.pushed = false;
    }
    code.deletedSources.add(key);
    return result(ok, change(ctx, p.repoId, tree?.id));
  },
  'code.setAutoMerge': (i, ctx) => {
    const p = pull(ctx, i);
    if (ctx.state.code.repo(i.repoId).host === 'bitbucket') fail('forge.auto_merge_unavailable');
    if (p.state !== 'open') fail('forge.not_mergeable');
    p.autoMerge = i.enabled;
    return changed(ctx, p);
  },
  'code.assignIssue': (i, ctx) => {
    const item = issue(ctx, i);
    const agent = ctx.state.agent(i.agentId);
    const code = ctx.state.code;
    const key = issueKey(i.repoId, i.number);
    const prior = code.assignments.get(key);
    const active = code
      .repo(i.repoId)
      .worktrees.find((t) => t.id === prior?.worktreeId && t.state === 'ready');
    const { work } = ctx.state;
    const known = importedIssue(work, i.repoId, i.number);
    const row = known ?? importIssue(ctx, item, agent.id);
    if (known) applyChange(work, known, { assignee: agent.id });
    const taskId = row.task.id;
    const tree =
      active ??
      createTree(ctx, { repoId: i.repoId, from: { issue: i.number }, agentId: agent.id, taskId })
        .value;
    const assignment = { taskId, worktreeId: tree.id };
    code.assignments.set(key, assignment);
    item.assigneeAgentId = agent.id;
    return result(assignment, change(ctx, i.repoId, tree.id));
  },
} satisfies Handlers;

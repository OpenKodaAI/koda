import type { ForgeCheckoutPlan } from '../code';
import type { IssueView, PipelineView, PullRequestView } from '@koda/contracts/entities/forge';
import { cachedThread, cachedPull, cachedIssue, cachedPipeline } from './cache';
import type { ForgeAction } from './agent-ports';
import type { Client } from './client';
import { present, rawPull } from './pulls';
import { issue } from './issues';
import { pipeline } from './pipelines';
import { digest, fail, id, oid, row } from './protocol';
import { reads } from './agent-access';

function pullIdentity(p: PullRequestView) {
  return {
    kind: 'pull' as const,
    number: p.number,
    head: p.headSha,
    source: p.sourceBranch,
    base: p.targetBranch,
    state: p.state,
    created: p.createdAt,
  };
}
function issueIdentity(p: IssueView & { at: string }) {
  return {
    kind: 'issue' as const,
    number: p.number,
    state: p.state,
    created: p.createdAt,
    updated: p.at,
  };
}
function runIdentity(p: PipelineView & { attempt: string }) {
  return {
    kind: 'pipeline' as const,
    id: p.id,
    head: p.commitSha,
    branch: p.branch,
    attempt: p.attempt,
    status: p.status,
  };
}
function branchSubject(w: ForgeCheckoutPlan, branch: string, base?: string) {
  if (!w.headSha || w.branch !== branch || branch === base) fail('forge.pr_head_mismatch');
  return { kind: 'branch' as const, branch, head: w.headSha };
}
function pipelineSubject(c: Client, pipelineId: string, cancel: boolean) {
  const p = cachedPipeline(c, pipelineId) ?? fail('forge.not_found');
  if (p.repoId !== c.t.repoId || p.id !== pipelineId) fail('forge.not_found');
  const active = p.status === 'running' || p.status === 'queued';
  if (cancel !== active) fail('forge.action_unsupported');
  return runIdentity(p);
}
function issueSubject(c: Client, n: number, close: boolean) {
  const p = cachedIssue(c, n) ?? fail('forge.not_found');
  if (p.repoId !== c.t.repoId || p.number !== n) fail('forge.not_found');
  if (close && p.state === 'closed') fail('forge.action_unsupported');
  return issueIdentity(p);
}
function replySubject(c: Client, threadId: string) {
  const p = cachedThread(c, threadId) ?? fail('forge.not_found');
  if (p.repoId !== c.t.repoId) fail('forge.not_found');
  const root = p.comments.find((m) => m.threadId === threadId)?.id ?? fail('forge.not_found');
  return { ...pullIdentity(p), root };
}
function pullSubject(
  c: Client,
  a: ForgeAction,
): ReturnType<typeof pullIdentity> & { root: string | undefined } {
  if (a.kind === 'pr_reply') return replySubject(c, a.thread_id);
  if (!('number' in a)) fail('forge.not_found');
  const p = cachedPull(c, a.number) ?? fail('forge.not_found');
  if (p.repoId !== c.t.repoId || p.number !== a.number) fail('forge.not_found');
  if (a.kind === 'pr_merge' && p.state !== 'open') fail('forge.not_mergeable');
  return { ...pullIdentity(p), root: undefined };
}
export function subject(c: Client, a: ForgeAction, w: ForgeCheckoutPlan) {
  if (reads(a.kind) || a.kind === 'issue_create') return;
  switch (a.kind) {
    case 'pr_create':
      return branchSubject(w, a.head, a.base);
    case 'ci_dispatch':
      return branchSubject(w, a.ref);
    case 'ci_cancel':
    case 'ci_rerun':
      return pipelineSubject(c, a.pipeline_id, a.kind === 'ci_cancel');
    case 'issue_comment':
    case 'issue_close':
      return issueSubject(c, a.number, a.kind === 'issue_close');
    default:
      return pullSubject(c, a);
  }
}
export type Subject = ReturnType<typeof subject>;

function identifier(a: ForgeAction) {
  if ('number' in a) return '#' + a.number;
  if ('pipeline_id' in a) return a.pipeline_id;
  return a.kind === 'ci_list' ? (a.ref ?? '') : '';
}
export function describe(a: ForgeAction, s: Subject) {
  switch (s?.kind) {
    case 'pull':
      return (
        '#' +
        s.number +
        ' → ' +
        s.base +
        ' @ ' +
        s.head +
        (a.kind === 'pr_merge' ? ' (' + a.method + ')' : '')
      );
    case 'pipeline':
      return s.id + ' @ ' + s.head + ' (' + s.attempt + ')';
    case 'branch':
      if (a.kind === 'pr_create') return a.head + ' → ' + a.base + ' @ ' + s.head;
      if (a.kind === 'ci_dispatch') return a.workflow + ' @ ' + a.ref + ' ' + s.head;
      return fail('forge.not_found');
    default:
      return identifier(a);
  }
}

async function branchHead(c: Client, branch: string) {
  const encoded = encodeURIComponent(branch);
  if (c.gh) {
    const path = branch.split('/').map(encodeURIComponent).join('/');
    const v = row(await c.get('/git/ref/heads/' + path));
    if (v.ref !== 'refs/heads/' + branch) fail('forge.head_changed');
    return oid(c.t, row(v.object).sha);
  }
  const v = row(await c.get((c.gl ? '/repository/branches/' : '/refs/branches/') + encoded));
  if (v.name !== branch) fail('forge.head_changed');
  return oid(c.t, c.gl ? id(row(v.commit).id) : row(v.target).hash);
}

function unchanged(
  expected: Subject,
  current: Subject,
  error: 'forge.head_changed' | 'code.hash_stale' = 'forge.head_changed',
) {
  if (digest(current) !== digest(expected)) fail(error);
}
export async function refresh(c: Client, s: Subject, continuingRetry: boolean) {
  if (!s) return;
  switch (s.kind) {
    case 'branch':
      if ((await branchHead(c, s.branch)) !== s.head) fail('forge.head_changed');
      return;
    case 'pull': {
      const latest = pullIdentity(present(c, await rawPull(c, s.number)));
      unchanged(s, { ...latest, root: s.root });
      return;
    }
    case 'issue':
      await issue(c, s.number);
      unchanged(s, issueIdentity(cachedIssue(c, s.number) ?? fail()), 'code.hash_stale');
      return;
    case 'pipeline': {
      await pipeline(c, s.id);
      const latest = runIdentity(cachedPipeline(c, s.id) ?? fail());
      // GitLab advances status and updated_at as soon as the first selected job is retried.
      unchanged(s, continuingRetry ? { ...latest, attempt: s.attempt, status: s.status } : latest);
    }
  }
}

import type { PipelineView, PullRequestView } from '@koda/contracts/entities/forge';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { forgeStatus } from '../code/profiles';
import { change, issueKey, ok, prKey, safePath, type Handlers } from '../code/shared';
import { hashOf } from '../connections/config';
import type { MockPipeline } from '../code/state';

type Subject = { repoId: string; number: number };
export function access(ctx: MockContext, repoId: string) {
  const repo = ctx.state.code.repo(repoId);
  if (repo.trust !== 'trusted') fail('forge.unavailable');
  const status = forgeStatus(ctx, repo);
  if (status.state === 'expired') fail('integrations.account_expired');
  if (status.state !== 'ok' || !status.account) fail('forge.unavailable');
  return { repo, account: status.account };
}
export function pull(ctx: MockContext, i: Subject) {
  access(ctx, i.repoId);
  return ctx.state.code.pulls.get(prKey(i.repoId, i.number)) ?? fail('forge.not_found');
}
export function pipeline(ctx: MockContext, i: { repoId: string; pipelineId: string }) {
  access(ctx, i.repoId);
  const value = ctx.state.code.pipelines.get(i.pipelineId);
  if (value?.repoId !== i.repoId) fail('forge.not_found');
  return value;
}
export function issue(ctx: MockContext, i: Subject) {
  access(ctx, i.repoId);
  return ctx.state.code.issues.get(issueKey(i.repoId, i.number)) ?? fail('forge.not_found');
}
export function files(ctx: MockContext, i: Subject) {
  pull(ctx, i);
  return ctx.state.code.files.get(prKey(i.repoId, i.number)) ?? [];
}
export function timeline(ctx: MockContext, i: Subject) {
  pull(ctx, i);
  return ctx.state.code.timeline.get(prKey(i.repoId, i.number)) ?? fail('forge.not_found');
}
async function page<T>(
  ctx: MockContext,
  i: { repoId: string; cursor?: string },
  resource: string,
  rows: T[],
  max: number,
) {
  const { repo, account } = access(ctx, i.repoId);
  if (!i.cursor && rows.length <= max) return { items: rows, nextCursor: null };
  const key = await hashOf([repo.id, account.id, resource, rows]);
  const cursorFor = async (offset: number) => offset + '.' + (await hashOf([key, offset]));
  const offset = i.cursor ? Number(i.cursor.split('.')[0]) : 0;
  if (
    i.cursor &&
    (!Number.isSafeInteger(offset) ||
      offset <= 0 ||
      offset >= rows.length ||
      i.cursor !== (await cursorFor(offset)))
  )
    fail('forge.unavailable');
  const next = offset + max;
  const nextCursor = next < rows.length ? await cursorFor(next) : null;
  if (access(ctx, i.repoId).account.id !== account.id) fail('forge.unavailable');
  return { items: rows.slice(offset, next), nextCursor };
}
function withoutLog<T extends { log?: string }>({ log: _, ...row }: T) {
  return row;
}
function pullSummary(p: PullRequestView) {
  return { ...p, comments: p.comments.slice(0, 3), checks: p.checks.map(withoutLog) };
}
async function pipelineView(ctx: MockContext, row: MockPipeline): Promise<PipelineView> {
  const { account } = access(ctx, row.repoId);
  const { attempt, summaries, ...p } = row;
  const attemptKey = await hashOf([p.repoId, account.id, p.id, attempt]);
  if (access(ctx, row.repoId).account.id !== account.id || row.attempt !== attempt)
    fail('forge.unavailable');
  const failureSummary = summaries.get(account.id);
  return { ...p, attemptKey, ...(failureSummary !== undefined ? { failureSummary } : {}) };
}
function pipelineSummary(p: PipelineView) {
  return { ...p, stages: p.stages.map((s) => ({ ...s, jobs: s.jobs.map(withoutLog) })) };
}
export const listHandlers = {
  'code.forgeStatus': ({ repoId }, ctx) => forgeStatus(ctx, ctx.state.code.repo(repoId)),
  'code.listPulls': (i, ctx) => {
    const { account } = access(ctx, i.repoId);
    const cache = 'cacheOnly' in i && i.cacheOnly === true;
    const code = ctx.state.code;
    const rows = [...code.pulls.values()]
      .filter((p) => {
        if (p.repoId !== i.repoId) return false;
        if (cache && code.pullAccounts.get(prKey(p.repoId, p.number)) !== account.id) return false;
        return p.state === i.state || (cache && i.state === 'all');
      })
      .sort((a, b) => b.number - a.number)
      .map(pullSummary);
    return page(ctx, i, 'pulls:' + i.state, rows, 30);
  },
  'code.getPull': (i, ctx) => {
    const p = pull(ctx, i);
    const agentId = ctx.state.code.repo(i.repoId).ciAgentId;
    return agentId ? { ...p, fixAgentId: agentId } : p;
  },
  'code.pullTimeline': (i, ctx) => page(ctx, i, 'comments:' + i.number, timeline(ctx, i), 50),
  'code.pullFiles': (i, ctx) =>
    page(
      ctx,
      i,
      'files:' + i.number,
      files(ctx, i).map(
        ({ language: _, hunks: __, binary: ___, truncated: ____, ...stat }) => stat,
      ),
      100,
    ),
  'code.pullDiff': (i, ctx) => {
    const rows = files(ctx, i);
    safePath(i.path);
    return rows.find((f) => f.path === i.path) ?? fail('forge.not_found');
  },
  'code.listIssues': (i, ctx) => {
    const items = [...ctx.state.code.issues.values()]
      .filter((v) => v.repoId === i.repoId && (!i.state || v.state === i.state))
      .map(({ comments: _, ...issue }) => issue);
    return page(ctx, i, 'issues:' + i.state, items, 100);
  },
  'code.getIssue': (i, ctx) => ({ ...issue(ctx, i), assignmentAvailable: true }),
  'code.listPipelines': async (i, ctx) => {
    const items = [...ctx.state.code.pipelines.values()]
      .filter((v) => v.repoId === i.repoId && (!i.branch || v.branch === i.branch))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map(async (row) => pipelineSummary(await pipelineView(ctx, row)));
    return page(ctx, i, 'pipelines:' + i.branch, await Promise.all(items), 100);
  },
  'code.getPipeline': (i, ctx) => pipelineView(ctx, pipeline(ctx, i)),
  'code.refreshForge': ({ repoId }, ctx) => {
    access(ctx, repoId);
    return result(ok, change(ctx, repoId));
  },
} satisfies Handlers;

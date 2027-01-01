import type { ExplanationEvent } from '@koda/contracts/entities/forge';
import type { InputOf } from '../../procedures';
import type { MockContext } from '../handlers/types';
import { fail, result } from '../kernel';
import { change, type Handlers } from '../code/shared';
import { Journal } from '../connections/stream';
import { access, pipeline } from './lists';
import { allJobs, jobs, tails } from './pipelines';

async function* readLog(
  { repoId, jobId, after = 0, streamId }: InputOf<'code.jobLog'>,
  ctx: MockContext,
) {
  const { account } = access(ctx, repoId);
  const job = allJobs(ctx, repoId).find((v) => v.job.id === jobId)?.job;
  if (!job?.log || job.status === 'queued' || job.status === 'running')
    fail('forge.log_unavailable');
  const subscription = ctx.feed.openJournal(ctx.clientId, streamId, ctx.signal);
  const raw = new TextEncoder().encode(job.log);
  try {
    if (subscription.signal.aborted) return;
    if (after > raw.length || ((raw[after] ?? 0) & 192) === 128) {
      yield { type: 'resync' as const, head: 0 };
      return;
    }
    if (after < raw.length) {
      const text = new TextDecoder().decode(raw.slice(after));
      yield { type: 'items' as const, items: [{ offset: after, text }], cursor: raw.length };
    }
    if (subscription.signal.aborted) return;
    if (access(ctx, repoId).account.id !== account.id) fail('forge.unavailable');
    yield { type: 'items' as const, items: [{ done: true as const }], cursor: raw.length };
    if (!subscription.signal.aborted) yield { type: 'end' as const, reason: 'completed' as const };
  } finally {
    subscription.close();
  }
}
function explain(i: InputOf<'code.explainFailure'>, ctx: MockContext) {
  const p = pipeline(ctx, i);
  const { repo, account } = access(ctx, i.repoId);
  if (!repo.ciAgentId) fail('code.no_agent');
  ctx.state.agent(repo.ciAgentId);
  const cache = ctx.state.code.explanations;
  const key = JSON.stringify([repo.id, account.id, p.id, p.attempt, i.jobId]);
  for (const value of cache.values())
    if (value.key === key) return result({ explanationId: value.id }, ctx.kernel.head);
  const failed = tails(jobs(p), i.jobId ? [i.jobId] : undefined);
  const id = ctx.kernel.newId('pxp');
  const summary =
    p.summaries.get(account.id) ??
    failed
      .map((v) => v.job + ' · ' + (v.log ?? '').trim().split('\n').at(-1))
      .join('\n')
      .slice(0, 65536);
  p.summaries.set(account.id, summary);
  cache.set(id, {
    id,
    key,
    accountId: account.id,
    repoId: repo.id,
    pipelineId: p.id,
    events: [{ state: 'running', summaryDelta: summary }, { state: 'done' }],
  });
  return result({ explanationId: id }, change(ctx, repo.id));
}
export const streamHandlers = {
  'code.jobLog': readLog,
  'code.explainFailure': explain,
  'code.explanation': ({ explanationId, streamId }, ctx) => {
    const row = ctx.state.code.explanations.get(explanationId) ?? fail('forge.not_found');
    if (access(ctx, row.repoId).account.id !== row.accountId) fail('forge.not_found');
    const journal = new Journal<ExplanationEvent>();
    journal.append(...row.events);
    journal.finish();
    return journal.read(ctx, streamId);
  },
} satisfies Handlers;

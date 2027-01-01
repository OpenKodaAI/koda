import type { PipelineView } from '@koda/contracts/entities/forge';
import type { MockContext } from '../handlers/types';
import type { InputOf } from '../../procedures';
import { send } from '../handlers/sessions';
import { newConversation } from '../seed';
import { fail, result } from '../kernel';
import { change, ok, type Handlers } from '../code/shared';
import { access, pipeline, pull } from './lists';

type Job = PipelineView['stages'][number]['jobs'][number];
export function jobs(p: PipelineView) {
  return p.stages.flatMap((s) => s.jobs);
}
export function allJobs(ctx: MockContext, repoId: string) {
  access(ctx, repoId);
  const code = ctx.state.code;
  const pulls = [...code.pulls.values()].filter((p) => p.repoId === repoId);
  const pipelines = [...code.pipelines.values()].filter((p) => p.repoId === repoId);
  return [
    ...pulls.flatMap((p) => p.checks.map((job) => ({ job, pipeline: undefined }))),
    ...pipelines.flatMap((pipeline) => jobs(pipeline).map((job) => ({ job, pipeline }))),
  ];
}
function retryTargets(i: InputOf<'code.rerunChecks'>, ctx: MockContext) {
  const available = allJobs(ctx, i.repoId);
  return [...new Set(i.ids)].flatMap((id) => {
    if (!id.startsWith('run:'))
      return [available.find(({ job }) => job.id === id) ?? fail('forge.not_found')];
    if (access(ctx, i.repoId).repo.host !== 'github') fail('forge.action_unsupported');
    const target = pipeline(ctx, { repoId: i.repoId, pipelineId: id.slice(4) });
    return jobs(target).map((job) => ({ job, pipeline: target }));
  });
}
const finished = new Set<Job['status']>(['success', 'failure', 'cancelled']);
function rerun(i: InputOf<'code.rerunChecks'>, ctx: MockContext) {
  const all = retryTargets(i, ctx);
  // GitLab retries only finished jobs, as in Core (R4073).
  const gitlab = access(ctx, i.repoId).repo.host === 'gitlab';
  const selected = gitlab ? all.filter(({ job }) => finished.has(job.status)) : all;
  if (!selected.length && !i.failedOnly) fail('forge.action_unsupported');
  const retried = new Set<string>();
  for (const { job, pipeline } of selected) {
    if (i.failedOnly && job.status !== 'failure') continue;
    job.status = 'queued';
    delete job.durationSeconds;
    delete job.log;
    delete job.steps;
    if (!pipeline || retried.has(pipeline.id)) continue;
    retried.add(pipeline.id);
    pipeline.attempt++;
    pipeline.status = 'queued';
    pipeline.startedAt = ctx.kernel.iso();
    pipeline.summaries.clear();
    delete pipeline.durationSeconds;
    for (const [key, ex] of ctx.state.code.explanations)
      if (ex.pipelineId === pipeline.id) ctx.state.code.explanations.delete(key);
  }
  return result(ok, change(ctx, i.repoId));
}
function dispatch(i: InputOf<'code.dispatchWorkflow'>, ctx: MockContext) {
  const { repo } = access(ctx, i.repoId);
  if (repo.host === 'gitlab' && !['.gitlab-ci.yml', 'default'].includes(i.workflow))
    fail('forge.action_unsupported');
  const code = ctx.state.code;
  const tree =
    repo.worktrees.find((t) => t.branch === i.ref) ??
    repo.worktrees.find((t) => t.primary && i.ref === repo.defaultBranch);
  const commit = tree && code.panel(tree.id).commits[0];
  if (!commit) fail('git.ref_not_found');
  const id = ctx.kernel.newId('pipeline');
  code.pipelines.set(id, {
    id,
    attempt: 1,
    summaries: new Map(),
    repoId: repo.id,
    name: i.workflow,
    commitSha: commit.sha,
    commitMessage: commit.message,
    branch: i.ref,
    trigger: 'manual',
    status: 'queued',
    startedAt: ctx.kernel.iso(),
    stages: [],
  });
  return result(ok, change(ctx, i.repoId));
}
export function tails(rows: Job[], ids?: string[]) {
  const failed = rows.filter((v) => v.status === 'failure' && (!ids || ids.includes(v.id)));
  if (!failed.length || (ids && new Set(ids).size !== failed.length)) fail('forge.not_found');
  const readable = (job: Job) => !/^(check|status):/.test(job.id);
  if (!failed.some(readable)) fail('forge.log_unavailable');
  const output = [];
  let budget = 65536;
  for (const job of failed) {
    if (!budget) break;
    if (!readable(job)) {
      output.push({ job: job.name, log: null });
      continue;
    }
    const bytes = new TextEncoder().encode(job.log ?? fail('forge.log_unavailable'));
    let offset = Math.max(0, bytes.length - Math.min(budget, 16384));
    while (((bytes[offset] ?? 0) & 192) === 128) offset++;
    output.push({ job: job.name, log: new TextDecoder().decode(bytes.slice(offset)) });
    budget -= bytes.length - offset;
  }
  return output;
}
function fix(i: InputOf<'code.fixChecks'>, ctx: MockContext) {
  const { repo } = access(ctx, i.repoId);
  const pr = i.number ? pull(ctx, { repoId: i.repoId, number: i.number }) : undefined;
  const p = i.pipelineId
    ? pipeline(ctx, { repoId: i.repoId, pipelineId: i.pipelineId })
    : undefined;
  if (pr && p && pr.headSha !== p.commitSha) fail('forge.head_changed');
  const logs = tails(p ? jobs(p) : (pr?.checks ?? []), i.checkIds);
  const tree = repo.worktrees.find((t) => t.branch === (pr?.sourceBranch ?? p?.branch));
  const agentId = i.agentId ?? pr?.author.agentId ?? repo.ciAgentId ?? fail('code.no_agent');
  const agent = ctx.state.agent(agentId);
  if (!agent.modelId) fail('agent.no_model');
  const id = ctx.kernel.newId('cnv');
  const row = newConversation(id, ctx.kernel.iso(), {
    kind: 'session',
    leadAgentId: agent.id,
    agentIds: [agent.id],
    ...(tree ? { worktreeId: tree.id } : {}),
  });
  ctx.state.putConversation(row, true);
  const {
    value: { runId },
  } = send({ conversationId: id, text: JSON.stringify(logs), delivery: 'queue' }, ctx);
  return result(
    { runId, sessionId: ctx.sim.sessions.log(id).sessionId },
    change(ctx, repo.id, tree?.id),
  );
}
export const pipelineHandlers = {
  'code.cancelPipeline': (i, ctx) => {
    const p = pipeline(ctx, i);
    if (p.status !== 'queued' && p.status !== 'running') fail('forge.action_unsupported');
    for (const job of jobs(p))
      if (job.status === 'running' || job.status === 'queued') job.status = 'cancelled';
    p.status = 'cancelled';
    return result(ok, change(ctx, i.repoId));
  },
  'code.rerunChecks': rerun,
  'code.dispatchWorkflow': dispatch,
  'code.fixChecks': fix,
} satisfies Handlers;

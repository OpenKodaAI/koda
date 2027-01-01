import type { PipelineView } from '@koda/contracts/entities/forge';
import type { ForgeAction, ForgeToolResult } from './agent-ports';
import type { Client } from './client';
import { logTail } from './logs';
import { pipeline, pipelines } from './pipelines';
import { cancel, dispatch } from './pipeline-actions';
import { retry } from './retries';
import { all } from './pages';
import { fail, id, oid, row, segment } from './protocol';

function card({ repoId, id }: PipelineView) {
  return { type: 'ci' as const, repoId, pipelineId: id };
}
async function logs(c: Client, a: Extract<ForgeAction, { kind: 'ci_logs' }>) {
  const p = await pipeline(c, a.pipeline_id);
  const jobs = p.stages
    .flatMap((stage) => stage.jobs)
    .filter((job) => a.job_id === undefined || job.id === a.job_id);
  if (!jobs.length) fail('forge.log_unavailable');
  const tails = [];
  const bytes = Math.max(256, Math.floor(24576 / jobs.length));
  for (const job of jobs.slice(0, 50)) {
    tails.push({
      id: job.id,
      name: job.name,
      log: await logTail(c, job.id, bytes, p.commitSha, p.id),
    });
  }
  return {
    output: {
      pipeline: p.id,
      sha: p.commitSha,
      jobs: tails,
      truncated: jobs.length > tails.length,
    },
    blocks: [card(p)],
  };
}
async function rerun(c: Client, a: Extract<ForgeAction, { kind: 'ci_rerun' }>) {
  if (c.gh) return retry(c, ['run:' + a.pipeline_id], a.failed_only);
  if (!c.gl) fail('forge.action_unsupported');
  return retryGitLab(c, await pipeline(c, a.pipeline_id), a.failed_only);
}
async function retryGitLab(c: Client, p: PipelineView, failedOnly: boolean) {
  const jobs = p.stages.flatMap((s) => s.jobs);
  // GitLab's pipeline retry includes cancelled jobs. Never widen a failed-only request.
  if (failedOnly && jobs.some((j) => j.status === 'cancelled')) {
    const failed = jobs.filter((j) => j.status === 'failure');
    if (!failed.length) fail('forge.action_unsupported');
    return retry(
      c,
      failed.map((j) => j.id),
      true,
      p,
    );
  }
  if (!failedOnly && jobs.some((j) => j.status !== 'failure' && j.status !== 'cancelled'))
    fail('forge.action_unsupported');
  if (!jobs.some((j) => j.status === 'failure' || j.status === 'cancelled'))
    fail('forge.action_unsupported');
  const path = '/pipelines/' + segment(p.id);
  const write = { path: path + '/retry', method: 'POST' };
  const repeated = await c.receipts.settle(
    write,
    async (first) => {
      const latest = await all(c, path + '/jobs');
      const again = latest.some((v) => v.created_at && first.includes(v.created_at));
      return again ? 'done' : 'absent';
    },
    'event',
  );
  if (repeated) return;
  const v = row(await c.write(write.path));
  if (id(v.id) !== p.id || oid(c.t, v.sha) !== p.commitSha) fail();
}
export async function ciAction(c: Client, a: ForgeAction): Promise<ForgeToolResult> {
  switch (a.kind) {
    case 'ci_list': {
      const { items, more } = await pipelines(c, a.ref);
      return { output: { items, more }, blocks: items.slice(0, 10).map(card) };
    }
    case 'ci_logs':
      return logs(c, a);
    case 'ci_rerun':
      await rerun(c, a);
      break;
    case 'ci_cancel':
      await cancel(c, a.pipeline_id);
      break;
    case 'ci_dispatch':
      await dispatch(c, a.workflow, a.ref, a.inputs);
      break;
    default:
      return fail('forge.action_unsupported');
  }
  return { output: { accepted: true } };
}

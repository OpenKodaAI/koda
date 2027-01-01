import type { PipelineView } from '@koda/contracts/entities/forge';
import { KodaError, isKodaError } from '../kernel';
import type { Client } from './client';
import { matchesGitLabPipeline, status } from './jobs';
import { all } from './pages';
import { active } from './pipeline-actions';
import { fail, id, num, oid, row, segment, text, type Row } from './protocol';

type RetryTarget = Pick<PipelineView, 'id' | 'commitSha'>;
async function stillFailed(c: Client, path: string, n: string, expected?: RetryTarget) {
  const job = row(await c.get(path));
  const failed = status(job) === 'failure';
  if (!expected) {
    if (id(job.id) !== n) fail();
    return failed && !(await replaced(c, path, job));
  }
  // The panel may skip resolved jobs. An agent must account for each approved effect.
  if (!failed || id(job.id) !== n || !matchesGitLabPipeline(job, expected.id, expected.commitSha))
    fail('forge.head_changed');
  return true;
}
/**
 * True when the provider already runs, or ran, this work again under another id. A retried job
 * keeps its old id and its old failure, so its own status cannot tell (R4070).
 */
async function replaced(c: Client, path: string, v: Row) {
  if (c.gl) {
    if (!v.pipeline) return false;
    const jobs = await all(c, '/pipelines/' + segment(row(v.pipeline).id) + '/jobs');
    return !jobs.some((job) => id(job.id) === id(v.id));
  }
  if (path.startsWith('/actions/')) {
    if (v.run_id === undefined || v.run_attempt === undefined) return false;
    const run = row(await c.get('/actions/runs/' + segment(v.run_id)));
    return num(run.run_attempt) > num(v.run_attempt);
  }
  if (v.head_sha === undefined) return false;
  const name = encodeURIComponent(text(v.name));
  const latest = await all(
    c,
    '/commits/' + oid(c.t, v.head_sha) + '/check-runs?filter=latest&check_name=' + name,
    'check_runs',
  );
  const app = (check: Row) => (check.app ? id(row(check.app).id) : undefined);
  const same = latest.filter((check) => check.name === v.name && app(check) === app(v));
  return same.length > 0 && !same.some((check) => id(check.id) === id(v.id));
}
/** Sends one retry, or accepts the earlier copy whose answer was lost. */
async function again(c: Client, { path, action }: Step) {
  const write = { path: path + action, method: 'POST' };
  const repeated = await c.receipts.settle(
    write,
    async (first) => {
      const v = row(await c.get(path));
      if (active(v)) return 'done';
      if (!path.startsWith('/actions/runs/'))
        return (await replaced(c, path, v)) ? 'done' : 'absent';
      const at = v.run_started_at;
      return at !== undefined && first.includes(at) ? 'done' : 'absent';
    },
    'event',
  );
  if (!repeated) await c.write(write.path);
}
interface Step {
  n: string;
  path: string;
  action: string;
}
/** Where one retry goes. Only `run:<id>` names a workflow run; a bare number is a job (R4049). */
function step(c: Client, raw: string, failedOnly: boolean): Step {
  const n = segment(raw.replace(/^(check|run):/, ''));
  if (!/^\d+$/.test(n) || (c.gl && n !== raw)) fail('forge.action_unsupported');
  if (c.gl) return { n, path: '/jobs/' + n, action: '/retry' };
  if (raw.startsWith('run:'))
    return { n, path: '/actions/runs/' + n, action: failedOnly ? '/rerun-failed-jobs' : '/rerun' };
  if (raw.startsWith('check:')) return { n, path: '/check-runs/' + n, action: '/rerequest' };
  return { n, path: '/actions/jobs/' + n, action: '/rerun' };
}
/**
 * The jobs of a GitLab request that GitLab can retry (R4073). It refuses skipped, manual and active
 * jobs with the same 403 as a missing scope, so read the pipeline before the first write.
 */
async function retryable(c: Client, steps: Step[], failedOnly: boolean) {
  const wanted = failedOnly ? ['failed'] : ['success', 'failed', 'canceled'];
  const latest = new Map<string, Row>();
  const seen = new Set<string>();
  const chosen: Step[] = [];
  for (const item of steps) {
    let job = latest.get(item.n);
    if (!job) {
      const own = row(await c.get(item.path));
      if (id(own.id) !== item.n) fail();
      const parent = segment(row(own.pipeline).id);
      if (!seen.has(parent)) {
        seen.add(parent);
        for (const v of await all(c, '/pipelines/' + parent + '/jobs')) latest.set(id(v.id), v);
      }
      job = latest.get(item.n);
    }
    // Absent: a newer attempt replaced this job.
    if (job && wanted.includes(text(job.status))) chosen.push(item);
  }
  if (!chosen.length && !failedOnly) fail('forge.action_unsupported');
  return chosen;
}
/** The cause of a stopped series says nothing about the retries that were already accepted. */
function partial(c: Client, error: unknown, done: number, total: number) {
  if (!done || c.signal.aborted) return error;
  return new KodaError(c.receipts.uncertain ? 'run.outcome_unknown' : 'forge.action_unsupported', {
    params: { context: 'partial', done, total },
    ...(isKodaError(error) ? { cause: error } : {}),
  });
}
export function partlyDone(error: unknown) {
  return isKodaError(error) && error.messageRef.params?.['context'] === 'partial';
}
export async function retry(c: Client, ids: string[], failedOnly = false, expected?: RetryTarget) {
  if (c.bb) fail('forge.action_unsupported');
  const requested = [...new Set(ids)].map((raw) => step(c, raw, failedOnly));
  // The panel decides for a whole GitLab pipeline. Otherwise each job is read right before its retry.
  const together = c.gl && !expected;
  const steps = together ? await retryable(c, requested, failedOnly) : requested;
  let done = 0;
  let skipped = 0;
  for (const item of steps) {
    try {
      const check = failedOnly && !together && !item.path.startsWith('/actions/runs/');
      if (check && !(await stillFailed(c, item.path, item.n, expected))) {
        skipped++;
        continue;
      }
      await again(c, item);
    } catch (error) {
      // An agent accounts for its receipts itself (R4021).
      throw expected ? error : partial(c, error, done, steps.length - skipped);
    }
    done++;
    if (!expected) c.receipts.confirm(item.path + item.action, 'POST', undefined);
  }
}

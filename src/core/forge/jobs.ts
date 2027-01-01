import { CheckSchema } from '@koda/contracts/entities/forge';
import { all } from './pages';
import { fail, id, parse, row, rows, stamp, text, type Row } from './protocol';
import type { Client } from './client';
export function matchesGitLabPipeline(job: Row, pipelineId: string, sha?: string) {
  if (!job.pipeline || !sha) return false;
  const parent = row(job.pipeline);
  return id(parent.id) === pipelineId && parent.sha === sha;
}
export function status(v: Row) {
  const state = typeof v.state === 'object' && v.state ? row(v.state) : null;
  const name = state
    ? state.result
      ? row(state.result).name
      : state.name
    : (v.conclusion ?? v.status ?? v.state);
  switch (text(name).toLowerCase()) {
    case 'success':
    case 'successful':
    case 'passed':
      return 'success';
    case 'in_progress':
    case 'running':
    case 'inprogress':
    case 'canceling':
      return 'running';
    case 'cancelled':
    case 'canceled':
    case 'stopped':
      return 'cancelled';
    case 'neutral':
    case 'skipped':
    case 'not_run':
      return 'skipped';
    case 'pending':
    case 'created':
    case 'queued':
    case 'waiting':
    case 'requested':
    case 'preparing':
    case 'scheduled':
    case 'manual':
    case 'waiting_for_resource':
    case 'paused':
      return 'queued';
    case 'failure':
    case 'failed':
    case 'error':
    case 'timed_out':
    case 'stale':
    case 'startup_failure':
    case 'action_required':
    case 'expired':
      return 'failure';
    default:
      return fail();
  }
}
export function duration(v: Row) {
  const start = v.started_at ?? v.started_on,
    end = v.completed_at ?? v.finished_at ?? v.completed_on;
  if (start && end)
    return { durationSeconds: (Date.parse(stamp(end)) - Date.parse(stamp(start))) / 1000 };
  const duration = v.duration ?? v.duration_in_seconds;
  return typeof duration === 'number' ? { durationSeconds: duration } : {};
}
export function job(v: Row, prefix = '') {
  return parse(CheckSchema, {
    id: prefix + id(v.id ?? v.uuid ?? v.key),
    name: v.name ?? v.context ?? v.key ?? v.uuid,
    status: status(v),
    ...duration(v),
    ...(v.steps === undefined
      ? {}
      : { steps: rows(v.steps).map((step) => ({ name: text(step.name), status: status(step) })) }),
  });
}
/**
 * The ID tells whether a log exists (R4077): a bare ID names a job of the forge. `check:` is a check
 * of another app and `status:` a commit status, whose logs live outside the forge.
 */
function check(c: Client, v: Row) {
  if (c.gl) return job(v);
  if (c.bb || v.context) return job(v, 'status:');
  const own = v.app ? row(v.app).slug === 'github-actions' : false;
  const root = 'https://' + c.t.host + '/' + c.t.path + '/actions/runs/';
  const href = typeof v.details_url === 'string' ? v.details_url : '';
  const target = own && href.startsWith(root) ? href.slice(root.length) : '';
  const id = /^\d+\/job\/(\d+)$/.exec(target)?.[1];
  return id ? job({ ...v, id }) : job(v, 'check:');
}
export function hasLog(id: string) {
  return !/^(check|status):/.test(id);
}
export async function checks(c: Client, p: Row, sha: string) {
  let list: Row[] = [];
  let pipelineId: string | undefined;
  if (c.gh) {
    const path = '/commits/' + sha;
    list = await all(c, path + '/check-runs', 'check_runs');
    const statuses = await all(c, path + '/statuses');
    const seen = new Set<string>();
    for (const s of statuses) {
      const key = text(s.context);
      if (!seen.has(key)) list.push(s);
      seen.add(key);
    }
  } else if (c.gl && p.head_pipeline) {
    const pipeline = row(p.head_pipeline);
    if (pipeline.sha !== sha) fail('forge.head_changed');
    pipelineId = id(pipeline.id);
    list = await all(c, '/pipelines/' + pipelineId + '/jobs');
  } else if (c.bb) list = await all(c, '/commit/' + sha + '/statuses');
  const times = list
    .map((v) => v.completed_at ?? v.finished_at ?? v.updated_at ?? v.updated_on)
    .filter(Boolean)
    .map(stamp)
    .sort();
  return {
    items: list.map((v) => check(c, v)),
    finished: times.at(-1),
    pipelineId,
  };
}

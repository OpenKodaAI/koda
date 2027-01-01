import { attemptKey, summary } from './explanations';
import { PipelineSchema, type PipelineView } from '@koda/contracts/entities/forge';
import * as z from 'zod';
import { all, recent, type Window } from './pages';
import { markPipelines, noteWindow } from './windows';
import { savePipeline } from './cache';
import { duration, job, status } from './jobs';
import { project } from './pulls';
import { enrich, workflowPath } from './workflow';
import { fail, id, oid, parse, row, segment, stamp, text, wrap, type Row } from './protocol';
import type { Client } from './client';

/** Commits one GitLab list may read. */
const commitReads = 20;

function trigger(value: unknown) {
  switch (value) {
    case 'pull_request':
    case 'pull_request_target':
    case 'merge_request_event':
    case 'PULL_REQUEST':
      return 'pull-request';
    case 'schedule':
    case 'SCHEDULE':
    case 'SCHEDULED':
      return 'schedule';
    case 'push':
    case 'PUSH':
      return 'push';
    case 'workflow_dispatch':
    case 'manual':
    case 'MANUAL':
    case 'web':
    case 'api':
    case 'trigger':
      return 'manual';
    default:
      return 'other';
  }
}
function grouped(c: Client, jobs: Row[], pipelineId: string) {
  const map = new Map<string, PipelineView['stages'][number]>();
  for (const v of jobs) {
    const name = c.gl ? text(v.stage) : c.bb && v.stage ? text(row(v.stage).name) : 'Jobs';
    const stage = map.get(name) ?? { name, jobs: [] };
    stage.jobs.push(job(v, c.bb ? pipelineId + ':' : ''));
    map.set(name, stage);
  }
  return [...map.values()];
}
export function runs(c: Client) {
  return c.gh ? '/actions/runs' : '/pipelines';
}
/** Commit messages for a GitLab list, which reports only object ids. A commit never changes. */
async function messages(c: Client, list: Row[]) {
  const shas = [...new Set(list.map((v) => oid(c.t, v.sha)))];
  const known = c.d.db.conn
    .prepare(
      `select distinct head_sha,json_extract(payload_json,'$.commitMessage') message from forge_objects
 where repo_id=? and kind='pipeline' and head_sha in (select value from json_each(?)) and message<>''`,
    )
    .all(c.t.repoId, JSON.stringify(shas));
  const found = new Map(
    parse(z.array(z.object({ head_sha: z.string(), message: z.string() })), known).map((v) => [
      v.head_sha,
      v.message,
    ]),
  );
  // The rest stays blank until a later refresh, so one list costs a bounded number of requests.
  for (const sha of shas.filter((v) => !found.has(v)).slice(0, commitReads))
    found.set(sha, wrap(row(await c.get('/repository/commits/' + sha)).message));
  return found;
}
/** One pipeline. `message` is known for a list entry. Without it, GitLab reads the commit. */
async function view(c: Client, v: Row, full: boolean, message?: string) {
  const pipelineId = id(v.id ?? v.uuid),
    target = c.bb ? row(v.target) : v;
  const sha = oid(c.t, c.bb ? row(target.commit).hash : (v.sha ?? v.head_sha));
  const commit =
    message !== undefined
      ? { message }
      : c.gl
        ? row(await c.get('/repository/commits/' + sha))
        : row(c.bb ? target.commit : v.head_commit);
  const path = runs(c) + '/' + segment(pipelineId);
  const list = full
    ? await all(c, path + (c.bb ? '/steps' : '/jobs'), c.gh ? 'jobs' : undefined)
    : [];
  const stages = grouped(c, list, pipelineId);
  const attempt = id(v.run_attempt ?? v.updated_at ?? v.completed_on ?? v.uuid);
  const at = stamp(v.run_started_at ?? v.started_at ?? v.created_at ?? v.created_on);
  const key = attemptKey(c, pipelineId, attempt);
  const p = parse(PipelineSchema, {
    attemptKey: key,
    repoId: c.t.repoId,
    id: pipelineId,
    name: v.name ?? (c.bb ? target.ref_name : undefined) ?? pipelineId,
    branch: target.ref_name ?? v.head_branch ?? v.ref,
    commitSha: sha,
    ...(c.gh && workflowPath(v.path)
      ? { workflowUrl: 'https://' + c.t.host + '/' + c.t.path + '/blob/' + sha + '/' + v.path }
      : {}),
    commitMessage: wrap(commit.message),
    startedAt: at,
    status: status(v),
    trigger: trigger(c.bb ? row(v.trigger).name : (v.event ?? v.source)),
    stages,
    ...duration(v),
  });
  const answer = summary(c, p.id, key);
  if (typeof answer === 'string') p.failureSummary = answer;
  if (!c.agent && c.gh && full && workflowPath(v.path) && stages.length)
    enrich(c, v.path, p, attempt);
  savePipeline(c, p, attempt);
  return p;
}
export async function pipeline(c: Client, n: string) {
  if (c.gl) await project(c);
  const v = row(await c.get(runs(c) + '/' + segment(n)));
  if (id(v.id ?? v.uuid) !== n) fail();
  return view(c, v, true);
}
/** The newest pipelines, of one branch when given. */
export async function pipelines(
  c: Client,
  branch?: string,
  want = 100,
): Promise<Window<PipelineView>> {
  if (c.gl) await project(c);
  const name = c.gh ? 'branch' : c.gl ? 'ref' : 'target.ref_name';
  const query = [
    // The other providers list the newest first by default.
    ...(c.bb ? ['sort=-created_on'] : []),
    ...(branch ? [name + '=' + encodeURIComponent(branch)] : []),
  ].join('&');
  const matches = (v: Row) =>
    !branch || branch === ((c.bb ? row(v.target).ref_name : null) ?? v.head_branch ?? v.ref);
  const list = await recent(
    c,
    runs(c) + (query ? '?' + query : ''),
    (values) => values.filter(matches).length >= want,
    c.gh ? 'workflow_runs' : undefined,
  );
  const titles = c.gl ? await messages(c, list.items) : undefined;
  const items: PipelineView[] = [];
  for (const v of list.items) {
    const p = await view(c, v, false, titles && (titles.get(oid(c.t, v.sha)) ?? ''));
    if (matches(v)) items.push(p);
  }
  if (branch || list.more) noteWindow(c, 'pipeline', true, true);
  return { items, more: list.more };
}
export async function refreshPipelines(c: Client) {
  markPipelines(c, (await pipelines(c, undefined, 1)).more);
}

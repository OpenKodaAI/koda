import { logDownload } from './downloads';
import { stripVTControlCharacters } from 'node:util';
import type { PipelineView } from '@koda/contracts/entities/forge';
import type { checkedPull } from './pulls';
import type { Client } from './client';
import { hasLog, matchesGitLabPipeline, status } from './jobs';
import { fail, id, row, segment, text, wait, type Row } from './protocol';
export function tail(value: string, max: number) {
  const b = Buffer.from(value);
  let index = Math.max(0, b.length - max);
  while (index < b.length && ((b[index] ?? 0) & 192) === 128) index++;
  return b.subarray(index).toString('utf8');
}
async function resolve(c: Client, value: string, sha?: string) {
  if (!c.gh) return hasLog(value) ? value : fail('forge.log_unavailable');
  if (/^\d+$/.test(value)) return value;
  if (!/^check:\d+$/.test(value)) fail('forge.log_unavailable');
  const n = value.slice(6);
  const check = row(await c.get('/check-runs/' + n));
  if (id(check.id) !== n || (sha && check.head_sha !== sha)) fail('forge.log_unavailable');
  const prefix = 'https://' + c.t.host + '/' + c.t.path + '/actions/runs/';
  const href = text(check.details_url);
  const suffix = href.slice(prefix.length);
  if (!href.startsWith(prefix) || !/^\d+\/job\/\d+$/.test(suffix)) fail('forge.log_unavailable');
  const [run, , job] = suffix.split('/');
  const record = row(await c.get('/actions/jobs/' + job));
  if (
    id(record.id) !== job ||
    id(record.run_id) !== run ||
    record.head_sha !== check.head_sha ||
    record.check_run_url !== c.root.origin + c.root.base + '/check-runs/' + n
  )
    fail('forge.log_unavailable');
  return job;
}
function checkParent(c: Client, value: Row, sha?: string, pipelineId?: string) {
  if (sha && value.head_sha !== undefined && value.head_sha !== sha) fail('forge.log_unavailable');
  if (c.gl && pipelineId && !matchesGitLabPipeline(value, pipelineId, sha))
    fail('forge.log_unavailable');
  if (pipelineId && value.run_id !== undefined && id(value.run_id) !== pipelineId)
    fail('forge.log_unavailable');
}
async function snapshot(c: Client, input: string, sha?: string, pipelineId?: string) {
  const jobId = await resolve(c, input, sha);
  const [first, second] = jobId.split(':');
  const path = c.bb
    ? '/pipelines/' + segment(first) + '/steps/' + segment(second)
    : (c.gh ? '/actions/jobs/' : '/jobs/') + segment(jobId);
  const value = row(await c.get(path));
  if (id(value.id ?? value.uuid) !== (c.bb ? second : jobId)) fail('forge.log_unavailable');
  checkParent(c, value, sha, pipelineId);
  const running = ['running', 'queued'].includes(status(value));
  if (c.gh && running) fail('forge.log_unavailable');
  const r = await c.request(path + (c.gh ? '/logs' : c.gl ? '/trace' : '/log'), {
    raw: true,
    location: c.gh || c.bb,
  });
  const data =
    r.status >= 300
      ? await logDownload(c, text(r.data))
      : r.status === 200 && Buffer.isBuffer(r.data)
        ? r.data
        : fail('forge.log_unavailable');
  return { running, data };
}
export async function logTail(
  c: Client,
  jobId: string,
  size: number,
  sha?: string,
  pipelineId?: string,
) {
  const { data } = await snapshot(c, jobId, sha, pipelineId);
  return tail(stripVTControlCharacters(data.toString('utf8')), size);
}
export async function* log(c: Client, jobId: string, after = 0) {
  let offset = after;
  let last: Buffer | undefined;
  for (;;) {
    const { running, data } = await snapshot(c, jobId);
    if (offset > data.length || (last && !data.subarray(0, last.length).equals(last))) {
      yield { type: 'resync' as const, head: 0 };
      return;
    }
    last = data;
    let end = data.length;
    if (running) {
      const esc = data.lastIndexOf(27);
      if (esc >= 0 && /^(?:\[[0-9;?]*)?$/.test(data.subarray(esc + 1).toString())) end = esc;
      while (
        end > offset &&
        data.subarray(offset, end).toString().endsWith('�') &&
        data.length - end < 3
      )
        end--;
    }
    while (offset < end) {
      let next = Math.min(end, offset + 65532);
      while (next > offset && next < end && ((data[next] ?? 0) & 192) === 128) next--;
      if (next === offset) fail('forge.log_unavailable');
      const text = stripVTControlCharacters(data.subarray(offset, next).toString());
      yield { type: 'items' as const, items: [{ offset, text }], cursor: next };
      offset = next;
    }
    if (!running) break;
    await wait(c.d.clock, 3000, c.signal);
  }
  yield { type: 'items' as const, items: [{ done: true as const }], cursor: offset };
  yield { type: 'end' as const, reason: 'completed' as const };
}

export async function tails(
  c: Client,
  source: PipelineView | Awaited<ReturnType<typeof checkedPull>>,
  ids: string[] | undefined,
  max: number,
) {
  const { jobs, sha, pipelineId } =
    'pull' in source
      ? { jobs: source.pull.checks, sha: source.pull.headSha, pipelineId: source.pipelineId }
      : {
          jobs: source.stages.flatMap((stage) => stage.jobs),
          sha: source.commitSha,
          pipelineId: source.id,
        };
  const failed = jobs.filter((j) => j.status === 'failure' && (!ids || ids.includes(j.id)));
  if (!failed.length || (ids && new Set(ids).size !== failed.length)) fail('forge.not_found');
  if (!failed.some((j) => hasLog(j.id))) fail('forge.log_unavailable');
  const parts = [];
  for (const j of failed) {
    if (max <= 0) break;
    if (!hasLog(j.id)) {
      parts.push({ name: j.name, log: null });
      continue;
    }
    const jobId = j.id;
    const log = await logTail(c, jobId, Math.min(max, 16384), sha, pipelineId);
    max -= Buffer.byteLength(log);
    parts.push({
      name: j.name,
      url:
        'https://' +
        c.t.host +
        '/' +
        c.t.path +
        (c.gl ? '/-/jobs/' : c.bb ? '/pipelines/results/' : '/actions/jobs/') +
        encodeURIComponent(jobId),
      log,
    });
  }
  return parts;
}

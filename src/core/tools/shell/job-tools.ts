import * as z from 'zod';
import type { ToolClass } from '@koda/contracts/entities/tool';
import { KodaError } from '../../kernel';
import type { Db } from '../../db';
import type { JobManager } from '../jobs/jobs';
import { readJobRows } from '../jobs/rows';
import { GROUP_TIMEOUTS, defineTool } from '../registry/spec';
import { stripAnsi } from '../truncate/truncate';

/** `job_output`, `job_kill`, `job_list` (L08 §5.10 "Shell"); jobs of the caller's session only. */

const JOB_PAGE = 32_000;

const base = {
  group: 'shell' as const,
  origin: 'native' as const,
  taints: false,
  timeout: GROUP_TIMEOUTS.files,
  maxResultTokens: 10_000,
  deferred: false,
  available: () => true,
};
const view = (labelKey: string) => ({
  kind: 'run' as const,
  labelKey,
  activityKey: 'tool.activity.running',
});
const JobId = z.string().regex(/^shj_[0-9A-Z]{26}$/);

function ownJob(jobs: JobManager, jobId: string, sessionId: string) {
  const row = jobs.get(jobId);
  if (row.session_id !== sessionId)
    throw new KodaError('tool.job_not_found', { params: { jobId } });
  return row;
}

export function jobTools(deps: { jobs: JobManager; db: Db }) {
  const output = defineTool<
    { job_id: string; since_offset?: number | undefined },
    { text: string; next_offset: number; running: boolean; exit_code?: number | null }
  >({
    ...base,
    name: 'job_output',
    description:
      'Read the output of a background job from since_offset (a byte offset; use the previous next_offset).',
    input: z.object({ job_id: JobId, since_offset: z.number().int().min(0).optional() }).strict(),
    classes: ['read'] as readonly ToolClass[],
    concurrency: 'parallel',
    view: { ...view('tool.label.ran'), target: (i) => i.job_id },
    execute(input, ctx) {
      const row = ownJob(deps.jobs, input.job_id, ctx.sessionId);
      const page = deps.jobs.read(input.job_id, input.since_offset ?? 0, JOB_PAGE);
      const liveJob = deps.jobs.live(input.job_id);
      const running = liveJob ? liveJob.exit === null : row.status === 'running';
      const exitCode = liveJob?.exit ? liveJob.exit.exitCode : row.exit_code;
      const out = {
        text: stripAnsi(page.text),
        next_offset: page.nextOffset,
        running,
        ...(running ? {} : { exit_code: exitCode }),
      };
      const skipped =
        page.offset > (input.since_offset ?? 0)
          ? `[${page.offset - (input.since_offset ?? 0)} earlier bytes dropped from the 4 MB ring]\n`
          : '';
      const status = running ? 'running' : `exited, exit code ${exitCode ?? 'none'}`;
      return Promise.resolve({
        output: out,
        text: `${skipped}${out.text}\n[next_offset: ${page.nextOffset}; ${status}]`,
        selfLimited: true,
        // P2: a sandboxed job whose group reached the network is untrusted from then on.
        ...(row.untrusted === 1 || liveJob?.proc?.egress?.connected() === true
          ? { untrusted: { source: 'shell', origin: null } }
          : {}),
      });
    },
  });
  const kill = defineTool<{ job_id: string }, { killed: boolean }>({
    ...base,
    name: 'job_kill',
    description: 'Stop a background job (its whole process group).',
    input: z.object({ job_id: JobId }).strict(),
    classes: ['execute'] as readonly ToolClass[],
    concurrency: 'serial',
    view: { ...view('tool.label.ran'), target: (i) => i.job_id },
    execute(input, ctx) {
      const row = ownJob(deps.jobs, input.job_id, ctx.sessionId);
      const wasRunning = row.status === 'running';
      deps.jobs.kill(input.job_id, ctx.sessionId);
      return Promise.resolve({ output: { killed: wasRunning } });
    },
  });
  const list = defineTool<
    Record<string, never>,
    { jobs: { job_id: string; command: string; running: boolean; started_at: number }[] }
  >({
    ...base,
    name: 'job_list',
    description: "List this session's background jobs.",
    input: z.object({}).strict() as unknown as z.ZodType<Record<string, never>>,
    classes: ['read'] as readonly ToolClass[],
    concurrency: 'parallel',
    view: view('tool.label.ran'),
    execute(_input, ctx) {
      const jobs = readJobRows(deps.db, ctx.sessionId).map((r) => ({
        job_id: r.id,
        command: r.command,
        running: r.status === 'running',
        started_at: r.started_at,
      }));
      return Promise.resolve({ output: { jobs } });
    },
  });
  return [output, kill, list];
}

import type { Check, Pipeline, PipelineJob } from '@/domain';

export function canRerun(host: string) {
  return host === 'github' || host === 'gitlab';
}

/** A check of another app (`check:`) and a commit status (`status:`) keep their logs elsewhere. */
export function hasLog(checkId: string) {
  return !/^(check|status):/.test(checkId);
}

export function rerunIds(host: string, id: string, jobs: Pick<PipelineJob, 'id'>[]) {
  if (!canRerun(host)) return [];
  return host === 'github' ? ['run:' + id] : jobs.map((job) => job.id);
}

/** Overall status of a set of jobs: running beats failure beats cancelled beats success; all skipped is skipped. */
export function rollUp(jobs: PipelineJob[]): Check['status'] {
  const has = (status: Check['status']) => jobs.some((job) => job.status === status);
  if (has('running')) return 'running';
  if (has('failure')) return 'failure';
  if (has('cancelled')) return 'cancelled';
  if (jobs.length > 0 && jobs.every((job) => job.status === 'queued')) return 'queued';
  if (has('queued')) return 'running';
  if (jobs.length > 0 && jobs.every((job) => job.status === 'skipped')) return 'skipped';
  return 'success';
}

/** The job to show first: the failing one, else the running one, else the last that ran. */
export function defaultJob(pipeline: Pick<Pipeline, 'stages'>): PipelineJob | undefined {
  const jobs = pipeline.stages.flatMap((stage) => stage.jobs);
  return (
    jobs.find((job) => job.status === 'failure') ??
    jobs.find((job) => job.status === 'running') ??
    [...jobs].reverse().find((job) => job.log) ??
    jobs[0]
  );
}

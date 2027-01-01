import { describe, expect, it } from 'vitest';
import type { Check, Pipeline, PipelineJob } from '@/domain';
import { classifyLogLine, firstErrorLine } from './log';
import { rerunIds, defaultJob, rollUp } from './pipeline';

const job = (id: string, status: Check['status'], log?: string): PipelineJob => ({
  id,
  name: id,
  status,
  log,
});

const pipeline = (jobs: PipelineJob[][]): Pipeline =>
  ({
    id: 'p',
    status: rollUp(jobs.flat()),
    stages: jobs.map((stageJobs, index) => ({ name: `s${index}`, jobs: stageJobs })),
  }) as Pipeline;

describe('rollUp', () => {
  it('prefers running, then failure, then cancelled', () => {
    expect(rollUp([job('a', 'failure'), job('b', 'running')])).toBe('running');
    expect(rollUp([job('a', 'failure'), job('b', 'cancelled')])).toBe('failure');
    expect(rollUp([job('a', 'success'), job('b', 'cancelled')])).toBe('cancelled');
  });

  it('distinguishes fully queued from partly queued', () => {
    expect(rollUp([job('a', 'queued'), job('b', 'queued')])).toBe('queued');
    expect(rollUp([job('a', 'success'), job('b', 'queued')])).toBe('running');
    expect(rollUp([job('a', 'success'), job('b', 'skipped')])).toBe('success');
    expect(rollUp([job('a', 'skipped')])).toBe('skipped');
  });
});

describe('L20 §5.11 retry targets', () => {
  const failed = [job('a', 'failure'), job('b', 'failure')];
  it('uses a GitHub run when retrying failures', () =>
    expect(rerunIds('github', '42', failed)).toEqual(['run:42']));
  it('uses individual GitLab jobs when retrying failures', () =>
    expect(rerunIds('gitlab', '42', failed)).toEqual(['a', 'b']));
});

describe('defaultJob', () => {
  it('selects the failing job first, then running, then the last with a log', () => {
    expect(defaultJob(pipeline([[job('a', 'success', 'ok')], [job('b', 'failure')]]))?.id).toBe(
      'b',
    );
    expect(defaultJob(pipeline([[job('a', 'success')], [job('b', 'running')]]))?.id).toBe('b');
    expect(
      defaultJob(
        pipeline([[job('a', 'success', 'x')], [job('b', 'success', 'y'), job('c', 'skipped')]]),
      )?.id,
    ).toBe('b');
  });
});

describe('log classification', () => {
  it('colors commands, errors, passes and warnings', () => {
    expect(classifyLogLine('$ pnpm test')).toBe('command');
    expect(classifyLogLine('✘ checkout › address form (4.1s)')).toBe('error');
    expect(classifyLogLine('Error: expected "Ship" to be visible')).toBe('error');
    expect(classifyLogLine('✓ 128 passed (12s)')).toBe('success');
    expect(classifyLogLine('warning: peer dependency')).toBe('warning');
    expect(classifyLogLine('    at Object.<anonymous>')).toBe('muted');
    expect(classifyLogLine('')).toBe('plain');
  });

  it('finds the first error line', () => {
    expect(firstErrorLine(['$ run', 'ok', 'FAIL e2e', 'Error: boom'])).toBe(2);
    expect(firstErrorLine(['fine'])).toBe(-1);
  });
});

it('L20 §5.7: does not construct an unsupported Bitbucket or local rerun target', () => {
  expect(rerunIds('bitbucket', '42', [{ id: 'one' }])).toEqual([]);
  expect(rerunIds('local', '42', [{ id: 'one' }])).toEqual([]);
});

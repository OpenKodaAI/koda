import { describe, expect, it } from 'vitest';
import type { Check } from '@/domain';
import {
  mergeState,
  overallChecks,
  sortChecks,
  summarizeChecks,
  type MergeInput,
} from './merge-state';

const check = (name: string, status: Check['status']): Check => ({ id: name, name, status });
const green = [check('lint', 'success'), check('unit', 'success')];

const pr = (overrides: Partial<MergeInput> = {}): MergeInput => ({
  state: 'open',
  reviewDecision: 'approved',
  checks: green,
  ...overrides,
});

describe('mergeState', () => {
  it('is ready when approved and green', () => {
    expect(mergeState(pr())).toBe('ready');
  });

  it('reports merged and closed before anything else', () => {
    expect(mergeState(pr({ state: 'merged', checks: [check('e2e', 'failure')] }))).toBe('merged');
    expect(mergeState(pr({ state: 'closed', reviewDecision: 'changes-requested' }))).toBe('closed');
  });

  it('ranks changes requested above failing checks', () => {
    expect(
      mergeState(pr({ reviewDecision: 'changes-requested', checks: [check('e2e', 'failure')] })),
    ).toBe('changes-requested');
  });

  it('treats failed and cancelled checks as failing', () => {
    expect(mergeState(pr({ checks: [...green, check('e2e', 'failure')] }))).toBe('failing');
    expect(mergeState(pr({ checks: [check('e2e', 'cancelled'), check('x', 'running')] }))).toBe(
      'failing',
    );
  });

  it('is pending while checks run or the PR is a draft', () => {
    expect(mergeState(pr({ checks: [...green, check('e2e', 'queued')] }))).toBe('pending');
    expect(mergeState(pr({ state: 'draft' }))).toBe('pending');
  });

  it('is ready with no checks and skipped checks', () => {
    expect(mergeState(pr({ checks: [] }))).toBe('ready');
    expect(mergeState(pr({ checks: [check('deploy', 'skipped')] }))).toBe('ready');
  });
});

describe('summarizeChecks and overallChecks', () => {
  const checks = [
    check('a', 'success'),
    check('b', 'failure'),
    check('c', 'running'),
    check('d', 'queued'),
    check('e', 'skipped'),
    check('f', 'cancelled'),
  ];

  it('counts each bucket', () => {
    expect(summarizeChecks(checks)).toEqual({
      total: 6,
      passed: 1,
      failed: 2,
      running: 2,
      skipped: 1,
    });
  });

  it('rolls up failing over running over passing', () => {
    expect(overallChecks(checks)).toBe('failure');
    expect(overallChecks([check('a', 'success'), check('b', 'running')])).toBe('running');
    expect(overallChecks(green)).toBe('success');
    expect(overallChecks([])).toBe('none');
  });
});

describe('sortChecks', () => {
  it('puts failures first, then running, then by name', () => {
    const sorted = sortChecks([
      check('preview', 'running'),
      check('lint', 'success'),
      check('e2e', 'failure'),
      check('build', 'success'),
    ]);
    expect(sorted.map((c) => c.name)).toEqual(['e2e', 'preview', 'build', 'lint']);
  });
});

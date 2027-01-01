import { describe, expect, it } from 'vitest';
import type { Task, TaskDevelopment, TaskWorkflow } from '@/domain';
import { nextAutomation, upcomingTriggers } from './development';

const workflow: Pick<TaskWorkflow, 'states' | 'rules'> = {
  states: [
    { id: 'planned', category: 'planned', hue: null },
    { id: 'in-progress', category: 'in-progress', hue: 85 },
    { id: 'in-review', category: 'in-review', hue: 245 },
    { id: 'staging', name: 'Staging', category: 'in-review', hue: 300 },
  ],
  rules: [
    { trigger: 'branch-created', stateId: 'in-progress' },
    { trigger: 'pr-opened', stateId: 'in-review' },
    { trigger: 'review-requested', stateId: 'in-review' },
    { trigger: 'pr-merged', stateId: 'staging' },
  ],
};

const pull = (
  stage: NonNullable<TaskDevelopment['pull']>['stage'],
): Pick<TaskDevelopment, 'pull'> => ({
  pull: {
    repo: 'acme/web',
    number: 412,
    title: 'Fix the pay button',
    stage,
    checks: 'passing',
    additions: 10,
    deletions: 2,
    href: '/code/acme-web/pulls/412',
  },
});

const base = { key: 'KODA-41', title: 'Pay button ignores first tap on Safari' };

describe('development helpers', () => {
  it('tells the next automatic move from where the work stands', () => {
    const planned = { status: 'planned' } as Task;
    expect(nextAutomation(planned, workflow)).toMatchObject({
      trigger: 'branch-created',
      state: { id: 'in-progress' },
    });
    const inReview = {
      ...base,
      status: 'in-review',
      development: pull('open'),
    } as Task;
    // Review requested would not move it (already in review), so the merge is next.
    expect(nextAutomation(inReview, workflow)).toMatchObject({
      trigger: 'pr-merged',
      state: { id: 'staging' },
    });
    const merged = {
      ...inReview,
      development: pull('merged'),
    } as Task;
    expect(nextAutomation(merged, workflow)).toBeNull();
  });

  it('lists approval before merging', () => {
    expect(upcomingTriggers(pull('approved'))).toEqual(['pr-merged']);
    expect(upcomingTriggers(pull('review-requested'))).toEqual(['pr-approved', 'pr-merged']);
  });
});

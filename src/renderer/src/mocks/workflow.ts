import type { TaskWorkflow } from '@/domain';

/**
 * Owned by features/tasks. The built-in states carry no `name` (the app translates them by id);
 * "Staging" and "Duplicate" are examples of states a team added.
 */
export const taskWorkflow: TaskWorkflow = {
  states: [
    { id: 'backlog', category: 'backlog', hue: null },
    { id: 'needs-you', category: 'needs-you', hue: 75 },
    { id: 'planned', category: 'planned', hue: null },
    { id: 'in-progress', category: 'in-progress', hue: 85 },
    { id: 'in-review', category: 'in-review', hue: 245 },
    {
      id: 'staging',
      name: 'Staging',
      category: 'in-review',
      hue: 300,
      description: 'Merged and waiting for a check on staging.',
    },
    { id: 'done', category: 'done', hue: 155 },
    { id: 'cancelled', category: 'cancelled', hue: null },
    {
      id: 'duplicate',
      name: 'Duplicate',
      category: 'cancelled',
      hue: null,
      description: 'Already tracked by another task.',
    },
  ],
  labels: [
    { id: 'lb-bug', name: 'bug', hue: 25, group: 'type', description: 'Something is broken.' },
    { id: 'lb-feature', name: 'feature', hue: 245, group: 'type' },
    { id: 'lb-chore', name: 'chore', hue: 190, group: 'type' },
    { id: 'lb-checkout', name: 'checkout', hue: 155, group: 'area' },
    { id: 'lb-pricing', name: 'pricing', hue: 85, group: 'area' },
    { id: 'lb-billing', name: 'billing', hue: 55, group: 'area' },
    { id: 'lb-ci', name: 'ci', hue: 275, group: 'area' },
    { id: 'lb-design', name: 'design', hue: 350 },
    { id: 'lb-docs', name: 'docs', hue: 190 },
    { id: 'lb-research', name: 'research', hue: 300 },
    { id: 'lb-launch', name: 'launch', hue: 25, description: 'Needed for Friday.' },
    { id: 'lb-eu-promo', name: 'eu-promo', hue: 245 },
  ],
  rules: [
    { trigger: 'agent-started', stateId: 'in-progress' },
    { trigger: 'agent-question', stateId: 'needs-you' },
    { trigger: 'agent-finished', stateId: 'in-review' },
    { trigger: 'agent-failed', stateId: 'needs-you' },
    { trigger: 'branch-created', stateId: 'in-progress' },
    { trigger: 'pr-draft', stateId: null },
    { trigger: 'pr-opened', stateId: 'in-review' },
    { trigger: 'review-requested', stateId: 'in-review' },
    { trigger: 'changes-requested', stateId: 'in-progress' },
    { trigger: 'pr-approved', stateId: null },
    { trigger: 'checks-failed', stateId: null },
    { trigger: 'pr-merged', stateId: 'staging' },
    { trigger: 'pr-closed', stateId: 'cancelled' },
  ],
};

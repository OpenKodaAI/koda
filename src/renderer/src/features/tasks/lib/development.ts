import type {
  PullStage,
  Task,
  TaskDevelopment,
  TaskWorkflow,
  WorkflowState,
  WorkflowTrigger,
} from '@/domain';
import { ruleTarget } from './workflow';

/** Pull request stages in the order they usually happen. */
export const pullStages: PullStage[] = [
  'draft',
  'open',
  'review-requested',
  'changes-requested',
  'approved',
  'merged',
  'closed',
];

/** Triggers that can still happen to a task, by where its implementation stands. */
export function upcomingTriggers(development: TaskDevelopment | undefined): WorkflowTrigger[] {
  const pull = development?.pull;
  if (!pull) {
    return development?.branch
      ? ['pr-opened', 'pr-draft']
      : ['branch-created', 'agent-started', 'pr-opened'];
  }
  switch (pull.stage) {
    case 'draft':
      return ['pr-opened', 'review-requested'];
    case 'open':
    case 'changes-requested':
      return ['review-requested', 'pr-approved', 'pr-merged'];
    case 'review-requested':
      return ['pr-approved', 'pr-merged'];
    case 'approved':
      return ['pr-merged'];
    default:
      return [];
  }
}

/**
 * The next automatic move the workflow will make for this task, e.g. "when the pull request is
 * merged → Staging". `null` when no rule will move it.
 */
export function nextAutomation(
  task: Pick<Task, 'status' | 'stateId' | 'development'>,
  workflow: Pick<TaskWorkflow, 'states' | 'rules'>,
): { trigger: WorkflowTrigger; state: WorkflowState } | null {
  for (const trigger of upcomingTriggers(task.development)) {
    const state = ruleTarget(workflow, trigger, task);
    if (state) return { trigger, state };
  }
  return null;
}

/** Colour role of each pull request stage (token text classes). */
export const stageTone: Record<PullStage, string> = {
  draft: 'text-fg-muted',
  open: 'text-success',
  'review-requested': 'text-success',
  'changes-requested': 'text-warning',
  approved: 'text-success',
  merged: 'text-ai',
  closed: 'text-danger',
};

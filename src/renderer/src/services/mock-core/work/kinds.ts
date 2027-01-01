import type { TaskStatus, WorkflowTrigger } from '@koda/contracts/entities/workflow';

/** Board order of the kinds (`TASK_STATUSES`); the contract file has Zod in it. */
export const KINDS: readonly TaskStatus[] = [
  'backlog',
  'needs-you',
  'planned',
  'in-progress',
  'in-review',
  'done',
  'cancelled',
];

export const TRIGGERS: readonly WorkflowTrigger[] = [
  'agent-started',
  'agent-question',
  'agent-finished',
  'agent-failed',
  'branch-created',
  'pr-draft',
  'pr-opened',
  'review-requested',
  'changes-requested',
  'pr-approved',
  'checks-failed',
  'pr-merged',
  'pr-closed',
];

/** What a built-in state is called on screen, so no other state takes the name (L17 §5.6). */
export const BUILT_IN_NAMES: Readonly<Record<TaskStatus, readonly string[]>> = {
  backlog: ['Backlog'],
  'needs-you': ['Needs you', 'Precisa de você'],
  planned: ['Planned', 'Planejadas'],
  'in-progress': ['In progress', 'Em andamento'],
  'in-review': ['In review', 'Em revisão'],
  done: ['Done', 'Concluídas'],
  cancelled: ['Cancelled', 'Canceladas'],
};

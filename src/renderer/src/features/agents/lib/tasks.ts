import type { Task, TaskStatus } from '@/domain';

export type TaskGroupId = 'needs-you' | 'in-progress' | 'planned' | 'closed';
export const taskGroups: TaskGroupId[] = ['needs-you', 'in-progress', 'planned', 'closed'];

const groupOf: Record<TaskStatus, TaskGroupId> = {
  backlog: 'planned',
  'needs-you': 'needs-you',
  'in-progress': 'in-progress',
  'in-review': 'in-progress',
  planned: 'planned',
  done: 'closed',
  cancelled: 'closed',
};

/** Splits an agent's tasks into the Home panel groups, in the order they came. */
export function groupTasks<T extends Pick<Task, 'status'>>(tasks: T[]): Record<TaskGroupId, T[]> {
  const groups: Record<TaskGroupId, T[]> = {
    'needs-you': [],
    'in-progress': [],
    planned: [],
    closed: [],
  };
  for (const task of tasks) groups[groupOf[task.status]].push(task);
  return groups;
}

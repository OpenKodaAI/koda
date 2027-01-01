import type { Task, TaskLabel, TaskPriority, TaskStatus, WorkflowState } from '@/domain';
import { categories, closedCategories, findLabel, stateOf } from './workflow';

/** Kinds that count as closed work (hidden unless "Show closed" is on). */
export const closedStatuses: ReadonlySet<TaskStatus> = closedCategories;

/**
 * One unnamed state per kind (`id` = kind). Used when the team's workflow has not loaded yet,
 * so a task that only carries its kind still resolves to a state.
 */
export const builtinStates: WorkflowState[] = categories.map((category) => ({
  id: category,
  category,
  hue: null,
}));

/** The team's states, or the built-in ones while the workflow is empty. */
export function statesOrBuiltin(states: WorkflowState[]): WorkflowState[] {
  return states.length > 0 ? states : builtinStates;
}

/** Id of the state a task sits in (its board column). */
export function stateIdOf(
  task: Pick<Task, 'status' | 'stateId'>,
  states: WorkflowState[] = builtinStates,
): string {
  return stateOf(task, statesOrBuiltin(states)).id;
}

export const priorities: TaskPriority[] = ['urgent', 'high', 'medium', 'low', 'none'];

export const priorityRank: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

export type TaskSource = NonNullable<Task['source']>;

export const sources: TaskSource[] = ['koda', 'github', 'gitlab', 'linear', 'jira'];

/**
 * Hue (OKLCH degrees) of a label: the colour the team gave it in the workflow, or a stable hue
 * from its name for labels that are not in the catalogue.
 */
export function labelHue(label: string, catalogue: TaskLabel[] = []): number {
  const known = findLabel(catalogue, label);
  if (known) return known.hue;
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const palette = [25, 55, 85, 155, 190, 245, 275, 300, 350];
  return palette[hash % palette.length]!;
}

/** Completed / total subtasks. */
export function subtaskProgress(task: Pick<Task, 'subtasks'>): { done: number; total: number } {
  return {
    done: task.subtasks.filter((subtask) => subtask.done).length,
    total: task.subtasks.length,
  };
}

/** The state an activity entry points at: a state id, or (older entries) a kind. */
export function eventState(id: string, states: WorkflowState[]): WorkflowState | undefined {
  const list = statesOrBuiltin(states);
  return (
    list.find((state) => state.id === id) ??
    (categories.includes(id as TaskStatus)
      ? stateOf({ status: id as TaskStatus }, list)
      : undefined)
  );
}

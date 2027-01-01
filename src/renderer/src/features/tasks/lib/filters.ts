import type { Task, TaskPriority, WorkflowState } from '@/domain';
import { builtinStates, priorities, stateIdOf, statesOrBuiltin, type TaskSource } from './meta';
import { orderedStates } from './workflow';

/** Sentinel used in the assignee filter for tasks with nobody on them. */
export const UNASSIGNED = 'unassigned';

export interface TaskFilters {
  /** Workflow state ids. */
  states: string[];
  assignees: string[];
  priorities: TaskPriority[];
  labels: string[];
  sources: TaskSource[];
}

export type FilterKey = keyof TaskFilters;

export const emptyFilters: TaskFilters = {
  states: [],
  assignees: [],
  priorities: [],
  labels: [],
  sources: [],
};

export function activeFilterCount(filters: TaskFilters): number {
  return (
    filters.states.length +
    filters.assignees.length +
    filters.priorities.length +
    filters.labels.length +
    filters.sources.length
  );
}

/** Adds the value when missing, removes it when present. */
export function toggleFilter<K extends FilterKey>(
  filters: TaskFilters,
  key: K,
  value: TaskFilters[K][number],
): TaskFilters {
  const list = filters[key] as string[];
  const next = list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
  return { ...filters, [key]: next };
}

export type GroupBy = 'status' | 'assignee' | 'priority';

export interface TaskGroup {
  /** A state id, a priority, an agent id or `unassigned`. */
  id: string;
  tasks: Task[];
}

/**
 * Groups for the list view in a fixed, meaningful order. Empty groups are dropped.
 * `agentOrder` decides the order of assignee groups (unassigned last).
 */
export function groupTasks(
  tasks: Task[],
  groupBy: GroupBy,
  agentOrder: string[] = [],
  states: WorkflowState[] = builtinStates,
): TaskGroup[] {
  let order: string[];
  let keyOf: (task: Task) => string;
  if (groupBy === 'status') {
    order = orderedStates(statesOrBuiltin(states)).map((state) => state.id);
    keyOf = (task) => stateIdOf(task, states);
  } else if (groupBy === 'priority') {
    order = priorities;
    keyOf = (task) => task.priority;
  } else {
    const seen = tasks.map((task) => task.assigneeAgentId ?? UNASSIGNED);
    order = [...new Set([...agentOrder, ...seen.filter((id) => id !== UNASSIGNED)]), UNASSIGNED];
    keyOf = (task) => task.assigneeAgentId ?? UNASSIGNED;
  }
  return order
    .map((id) => ({ id, tasks: tasks.filter((task) => keyOf(task) === id) }))
    .filter((group) => group.tasks.length > 0);
}

/** Tasks of one board column (a state), in board order. */
export function columnTasks(
  tasks: Task[],
  stateId: string,
  states: WorkflowState[] = builtinStates,
): Task[] {
  return tasks.filter((task) => stateIdOf(task, states) === stateId);
}

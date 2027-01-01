import type { Task } from '@koda/contracts/entities/tasks';
import type { InputOf } from '../../procedures';

type ListInput = InputOf<'tasks.list'>;
type Matched = Pick<
  Task,
  'title' | 'key' | 'labels' | 'stateId' | 'status' | 'priority' | 'assigneeAgentId' | 'source'
>;

const CLOSED: ReadonlySet<Task['status']> = new Set(['done', 'cancelled']);
export const isClosed = (status: Task['status']) => CLOSED.has(status);

function matchesQuery(task: Matched, query: string | undefined): boolean {
  const words = (query ?? '').trim().toLowerCase();
  if (!words) return true;
  return [task.title, task.key, ...task.labels].some((text) => text.toLowerCase().includes(words));
}

/**
 * The filter of `tasks.list` (L17 §5.8): every key has to match, any value of a key does. The Core
 * asks its database the same; `test/fixtures/m7-task-filter.test.ts` compares the two.
 */
export function matchesFilter(
  task: Matched,
  { filters = {}, query, showClosed }: Pick<ListInput, 'filters' | 'query' | 'showClosed'>,
): boolean {
  const oneOf = <T>(values: readonly T[] | undefined, value: T) =>
    !values?.length || values.includes(value);
  const picked = filters.states?.includes(task.stateId) ?? false;
  return (
    oneOf(filters.states, task.stateId) &&
    // A state picked in the filter shows its tasks also when they are closed.
    (showClosed === true || picked || !isClosed(task.status)) &&
    matchesQuery(task, query) &&
    oneOf(filters.assignees, task.assigneeAgentId ?? 'unassigned') &&
    oneOf(filters.priorities, task.priority) &&
    oneOf(filters.sources, task.source) &&
    (!filters.labels?.length || filters.labels.some((label) => task.labels.includes(label)))
  );
}

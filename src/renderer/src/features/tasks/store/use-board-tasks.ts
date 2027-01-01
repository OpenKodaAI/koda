import { useMemo, useState } from 'react';
import type { WorkflowState } from '@/domain';
import {
  coreAssignee,
  useTaskLists,
  type PagedPart,
  type TaskListInput,
  type TaskView,
} from '@/services';
import { UNASSIGNED, type TaskFilters } from '../lib/filters';
import { closedStatuses } from '../lib/meta';
import { applyPending, newestOnce, usePendingTasks } from './pending-store';

/** Cards read at a time per column. */
export const COLUMN_PAGE = 100;

export interface BoardQuery {
  filters: TaskFilters;
  query: string;
  showClosed: boolean;
}

/** One state's list: what is loaded of it and how to load the rest. */
export type StateList = PagedPart<TaskView>;

export interface BoardTasks {
  status: 'loading' | 'ready' | 'error' | 'unavailable';
  error: PagedPart<TaskView>['error'];
  /** Loaded tasks in workflow order, then board order, with the user's own changes applied. */
  tasks: TaskView[];
  /** By state id. A state that is not shown has no list. */
  lists: Map<string, StateList>;
  refetch: () => void;
}

/** The states whose tasks are shown: those picked in the filter, else the open ones. */
export function shownStates(states: WorkflowState[], query: BoardQuery): WorkflowState[] {
  if (query.filters.states.length > 0)
    return states.filter((state) => query.filters.states.includes(state.id));
  return query.showClosed ? states : states.filter((state) => !closedStatuses.has(state.category));
}

type Filters = NonNullable<TaskListInput['filters']>;

/** `tasks.list` of one state with the rest of the filters (L17 §5.8). */
export function listInput(stateId: string, { filters, query }: BoardQuery): TaskListInput {
  const text = query.trim();
  const { assignees, priorities, labels, sources } = filters;
  return {
    filters: {
      states: [stateId as TaskView['stateId']],
      ...(assignees.length
        ? {
            assignees: assignees.map((id) =>
              id === UNASSIGNED ? id : coreAssignee(id),
            ) as NonNullable<Filters['assignees']>,
          }
        : {}),
      ...(priorities.length ? { priorities } : {}),
      ...(labels.length ? { labels } : {}),
      ...(sources.length ? { sources } : {}),
    },
    ...(text ? { query: text.slice(0, 200) } : {}),
    limit: COLUMN_PAGE,
  };
}

function overall(parts: StateList[]): BoardTasks['status'] {
  if (parts.some((part) => part.status === 'unavailable')) return 'unavailable';
  if (parts.some((part) => part.status === 'error' && part.items.length === 0)) return 'error';
  return parts.some((part) => part.status === 'loading') ? 'loading' : 'ready';
}

/** Tasks of the board and the list: one paged `tasks.list` per state that is shown. */
export function useBoardTasks(states: WorkflowState[], query: BoardQuery): BoardTasks {
  const shown = useMemo(() => shownStates(states, query), [states, query]);
  const inputs = useMemo(() => shown.map((state) => listInput(state.id, query)), [shown, query]);
  const parts = useTaskLists(inputs);
  const changes = usePendingTasks((state) => state.changes);
  const status = overall(parts);
  const loaded = useMemo(
    () => ({
      items: newestOnce(parts.flatMap((part) => part.items)),
      lists: new Map(shown.map((state, index) => [state.id, parts[index]!] as const)),
    }),
    [parts, shown],
  );
  // A new search keeps the cards of the last one until its own arrive.
  const [kept, setKept] = useState(loaded);
  if (status === 'ready' && kept !== loaded) setKept(loaded);
  const current = status === 'ready' ? loaded : kept;
  const tasks = useMemo(() => {
    const ids = new Set(shown.map((state) => state.id));
    return applyPending(current.items, changes, states).filter((task) => ids.has(task.stateId));
  }, [current, changes, states, shown]);
  return {
    status: status === 'loading' && current.items.length > 0 ? 'ready' : status,
    error: parts.find((part) => part.error)?.error,
    tasks,
    lists: current.lists,
    refetch: () => parts.forEach((part) => void part.refetch()),
  };
}

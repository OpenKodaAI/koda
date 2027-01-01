import { useMemo } from 'react';
import type { WorkflowState } from '@/domain';
import { useTask, type TaskView } from '@/services';
import { applyPending, usePendingTasks } from './pending-store';

/** The task of the drawer, from `tasks.get`, with the user's own changes applied. */
export function useOpenTask(id: string | undefined, states: WorkflowState[]) {
  const query = useTask(id);
  const changes = usePendingTasks((state) => state.changes);
  const task = useMemo<TaskView | undefined>(
    () => (query.data ? applyPending([query.data], changes, states)[0] : undefined),
    [query.data, changes, states],
  );
  return { ...query, task };
}

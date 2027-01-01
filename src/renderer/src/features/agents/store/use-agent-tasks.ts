import { useEffect, useMemo } from 'react';
import {
  coreAssignee,
  useTaskCounts,
  useTaskLists,
  useWorkflow,
  type PagedPart,
  type TaskListInput,
  type TaskView,
} from '@/services';

type Filters = NonNullable<TaskListInput['filters']>;

export interface AgentTasks {
  status: 'loading' | 'ready' | 'error' | 'unavailable';
  /** Every task assigned to the agent that is neither done nor cancelled, newest first. */
  open: TaskView[];
  /** How many those are (`tasks.counts.openByAgent`), also before every page is read. */
  openCount?: number;
  /** Its closed tasks, newest first, read a page at a time. */
  closed: TaskView[];
  closedList?: PagedPart<TaskView>;
  refetch: () => void;
}

const isClosed = (kind: string) => kind === 'done' || kind === 'cancelled';

/** The tasks assigned to one agent (`tasks.list`, L17 §5.8). */
export function useAgentTasks(agentId: string): AgentTasks {
  const workflow = useWorkflow();
  const inputs = useMemo((): TaskListInput[] => {
    if (!workflow.data) return [];
    const assignees = [coreAssignee(agentId)] as NonNullable<Filters['assignees']>;
    // A list that names no state also holds what closed in the last 90 days (L17 §5.8).
    const idsOf = (closed: boolean) =>
      (workflow.data?.states ?? [])
        .filter((state) => isClosed(state.category) === closed)
        .map((state) => state.id as TaskView['stateId']);
    return [
      { filters: { assignees, states: idsOf(false) }, sort: 'updated', limit: 200 },
      { filters: { assignees, states: idsOf(true) }, sort: 'updated', limit: 50 },
    ];
  }, [agentId, workflow.data]);
  const lists = useTaskLists(inputs);
  const byAgent: Partial<Record<string, number>> | undefined = useTaskCounts().data?.openByAgent;
  const [open, closed] = lists;
  useEffect(() => {
    if (open?.status === 'ready' && open.hasMore && !open.fetching && !open.error)
      void open.fetchNext();
  }, [open]);
  const refetch = () => [workflow, ...lists].forEach((query) => void query.refetch());
  const statuses = [workflow.status, ...lists.map((list) => list.status)];
  const status = (['unavailable', 'error', 'loading'] as const).find((item) =>
    statuses.includes(item),
  );
  const loaded = workflow.data && open && closed && !statuses.includes('loading');
  return {
    status: status === 'error' && loaded && open.items.length > 0 ? 'ready' : (status ?? 'ready'),
    open: open?.items ?? [],
    openCount: byAgent && (byAgent[coreAssignee(agentId)] ?? 0),
    closed: closed?.items ?? [],
    ...(closed ? { closedList: closed } : {}),
    refetch,
  };
}

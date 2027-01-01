import { useMemo } from 'react';
import type { TaskEvent, TaskWorkflow } from '@/domain';
import { usePagedQuery, useQuery, type PagedQueryResult, type QueryResult } from './data/hooks';
import { usePagedQueries, type PagedPart } from './data/paged-queries';
import { legacyEntityId } from './legacy/fixture-ids';
import { useAgentViews } from './agents';
import type { AgentView } from './views/agents';
import {
  coreTaskId,
  toTaskEventView,
  toTaskView,
  type TaskListInput,
  type TaskView,
} from './views/tasks';

/** Tasks and their workflow for every screen (L30 §5.3, §5.9 rows 25 and 27; L17 §3.1). */

export function useTaskList(input: TaskListInput): PagedQueryResult<TaskView> {
  const list = usePagedQuery('tasks.list', input);
  const items = useMemo(() => list.items.map(toTaskView), [list.items]);
  return { ...list, items };
}

/** One list per input, each with its own pages: a board column reads one. */
export function useTaskLists(inputs: readonly TaskListInput[]): PagedPart<TaskView>[] {
  const lists = usePagedQueries('tasks.list', inputs);
  return useMemo(
    () => lists.map((list) => ({ ...list, items: list.items.map(toTaskView) })),
    [lists],
  );
}

/** One task with its history, suggestions and held values. No id: nothing is read. */
export function useTask(id: string | undefined): QueryResult<TaskView> {
  return useQuery(
    'tasks.get',
    { id: coreTaskId(id ?? '') },
    { enabled: id !== undefined, select: toTaskView },
  );
}

/** History older than the entries `tasks.get` carries, newest first. */
export function useTaskEvents(taskId: string): PagedQueryResult<TaskEvent> {
  const list = usePagedQuery('tasks.events', { taskId: coreTaskId(taskId) });
  const items = useMemo(() => list.items.map(toTaskEventView), [list.items]);
  return { ...list, items };
}

export const useTaskCounts = () => useQuery('tasks.counts', {});

export const useWorkflow = (): QueryResult<TaskWorkflow> => useQuery('workflow.get', {});

/** The team's lead, while it is an agent that still works (`workspace.leadAgentId`). */
export function useLeadAgent(): AgentView | undefined {
  const settings = useQuery('settings.all', {});
  const agents = useAgentViews();
  const id = settings.data?.workspace['workspace.leadAgentId'];
  const slug = typeof id === 'string' ? legacyEntityId(id) : undefined;
  return agents.data?.find((agent) => agent.id === slug && agent.state !== 'archived');
}

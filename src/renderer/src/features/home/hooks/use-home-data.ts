import { useEffect, useMemo, useState } from 'react';
import type { Agent, Provider, Repo, SourceControlState, Task, TaskWorkflow, User } from '@/domain';
import {
  useAgentViews,
  useProfile,
  useProviderViews,
  useQuery,
  useTaskCounts,
  useTaskLists,
  useWorkflow,
  type PagedPart,
  type StatusSnapshotEntity,
  type TaskListInput,
  type TaskView,
} from '@/services';
import { useProjectActivity, useProjects } from '@/services/code';
import {
  countKinds,
  currentWorktree,
  isActive,
  type CurrentWorktree,
  type HomePipeline,
  type HomePull,
  type TaskKindCounts,
} from '../lib/summary';

export interface HomeData {
  user: User;
  status: StatusSnapshotEntity;
  /** Tasks in motion: they need the user, are in review or in progress. */
  tasks: Task[];
  /** Tasks per kind of state, of the whole board. */
  counts: TaskKindCounts;
  /** The team's workflow states, for each task's glyph and state name. */
  workflow?: TaskWorkflow;
  agents: Agent[];
  providers: Provider[];
  /** Where the user is working, if a repository is open. */
  current?: CurrentWorktree;
  sourceControl?: Pick<SourceControlState, 'branch' | 'changes'> & { truncated?: boolean };
  pipelines: HomePipeline[];
  partialActivity?: boolean;
  /** Pull requests across every repository. */
  pulls: HomePull[];
  repos: Repo[];
}

export type HomeQuery =
  | { status: 'loading' | 'error' | 'unavailable'; data?: undefined; retry: () => void }
  | { status: 'ready'; data: HomeData; retry: () => void };

/** A workspace with nothing in it yet: the same user and team, no work, no spend, no repository. */
export function freshWorkspace(data: HomeData): HomeData {
  return {
    ...data,
    status: { ...data.status, todayCostUsd: 0, todayTokens: 0, branch: undefined, ci: undefined },
    tasks: [],
    counts: countKinds({}, []),
    agents: data.agents.map((agent) => ({ ...agent, mood: 'idle', activity: undefined })),
    providers: data.providers.map((provider) => ({ ...provider, usage: [] })),
    current: undefined,
    sourceControl: undefined,
    partialActivity: false,
    pipelines: [],
    pulls: [],
    repos: [],
  };
}

const NO_PROJECTS: never[] = [];

/** The tasks in motion, every page of them, so a "+N more" is a true number. */
function useActiveTasks(workflow: TaskWorkflow | undefined): PagedPart<TaskView> | undefined {
  const inputs = useMemo((): TaskListInput[] => {
    const states = workflow?.states.filter((state) => isActive(state.category)) ?? [];
    if (states.length === 0) return [];
    const ids = states.map((state) => state.id as TaskView['stateId']);
    return [{ filters: { states: ids }, limit: 200 }];
  }, [workflow]);
  const [list] = useTaskLists(inputs);
  useEffect(() => {
    if (list?.status === 'ready' && list.hasMore && !list.fetching && !list.error)
      void list.fetchNext();
  }, [list]);
  return list;
}

/**
 * Everything the home screen reads. It paints once all of it is there, then follows the change
 * feed. Code activity and usage windows never hold the page back for good: what fails is said
 * beside the rest.
 */
export function useHomeData(): HomeQuery {
  const user = useProfile();
  const status = useQuery('status.snapshot', {});
  const workflow = useWorkflow();
  const tasks = useActiveTasks(workflow.data);
  const counts = useTaskCounts();
  const agents = useAgentViews();
  const providers = useProviderViews();
  const repos = useProjects();
  const projects = repos.data ?? NO_PROJECTS;
  const branch = status.data?.branch;
  const current = useMemo(() => currentWorktree(projects, branch), [projects, branch]);
  const { waiting, ...activity } = useProjectActivity(projects, current);
  // Only the first paint waits for code: a project added later must not bring the skeleton back.
  const [painted, setPainted] = useState(false);

  const read = [status, workflow, counts];
  const retry = () => [...read, ...(tasks ? [tasks] : [])].forEach((query) => void query.refetch());
  const states = [...read.map((query) => query.status), tasks?.status];
  if (states.includes('unavailable')) return { status: 'unavailable', retry };
  if (
    user.status === 'error' ||
    agents.status === 'error' ||
    read.some((query) => query.status === 'error' && query.data === undefined) ||
    (tasks?.status === 'error' && tasks.items.length === 0)
  )
    return { status: 'error', retry };
  if (
    !user.data ||
    !status.data ||
    !agents.data ||
    !workflow.data ||
    !counts.data ||
    !tasks ||
    tasks.status === 'loading' ||
    (!painted && (providers.status === 'loading' || repos.status === 'loading' || waiting))
  )
    return { status: 'loading', retry };
  if (!painted) setPainted(true);
  return {
    status: 'ready',
    retry,
    data: {
      user: user.data,
      status: status.data,
      tasks: tasks.items,
      counts: countKinds(counts.data.byState, workflow.data.states),
      workflow: workflow.data,
      agents: agents.data,
      providers: providers.data ?? [],
      current,
      ...activity,
      repos: projects,
    },
  };
}

import type { TaskSourcePreview, TaskStateMap } from '@koda/contracts/entities/task-sync';
import type { TaskStatus } from '@koda/contracts/entities/workflow';
import type { MockWork } from './rows';

/** The one Linear team of the demo account, as `taskSources.preview` reads it. */
export const linearTeam = { id: 'linear-team-acm', key: 'ACM', name: 'Acme web' };

const upstream: { id: string; name: string; type: string; kind: TaskStatus }[] = [
  { id: 'ls-backlog', name: 'Backlog', type: 'backlog', kind: 'backlog' },
  { id: 'ls-todo', name: 'Todo', type: 'unstarted', kind: 'planned' },
  { id: 'ls-progress', name: 'In Progress', type: 'started', kind: 'in-progress' },
  { id: 'ls-review', name: 'In Review', type: 'started', kind: 'in-review' },
  { id: 'ls-done', name: 'Done', type: 'completed', kind: 'done' },
  { id: 'ls-canceled', name: 'Canceled', type: 'canceled', kind: 'cancelled' },
];

export function defaultStateMap(work: MockWork): TaskStateMap {
  return {
    in: Object.fromEntries(upstream.map(({ id, kind }) => [id, work.firstOf(kind).id])),
    out: Object.fromEntries(
      work
        .states()
        .map((state) => [
          state.id,
          upstream.find(({ kind }) => kind === state.category)?.id ?? null,
        ]),
    ),
  };
}

export const teamPreview = (work: MockWork, api: boolean): TaskSourcePreview => ({
  scopeName: linearTeam.name,
  upstreamStates: upstream.map(({ kind: _, ...state }) => state),
  users: [
    { id: 'lu-maya', name: 'Maya Costa' },
    { id: 'lu-tomas', name: 'Tomás Reis' },
    { id: 'lu-ines', name: 'Inês Prado' },
  ],
  defaultStateMap: defaultStateMap(work),
  transport: api ? 'api' : 'mcp',
  ...(api ? {} : { needs: 'api-credential' as const }),
});

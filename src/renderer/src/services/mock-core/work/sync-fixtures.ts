import type { TaskPush } from '@koda/contracts/entities/task-sync';
import type { TaskExternal, TaskLinkSuggestion } from '@koda/contracts/entities/tasks';
import { ago, HOUR, DAY } from '../../../mocks/time';

/** What the demo tasks share with GitHub and Linear, by fixture id of the task. */
type Upstream = TaskExternal & { repo?: string; issue?: number };

const github = (issue: number): Upstream => ({
  key: `#${issue}`,
  url: `https://github.com/acme/web/issues/${issue}`,
  sync: 'synced',
  repo: 'acme-web',
  issue,
});

const linear = (number: number, sync: Upstream['sync'], assignee?: string): Upstream => ({
  key: `ACM-${number}`,
  url: `https://linear.app/acme/issue/ACM-${number}`,
  sync,
  ...(assignee ? { assignee } : {}),
});

export const taskUpstream: Record<string, Upstream | undefined> = {
  'task-1': github(1287),
  'task-3': linear(131, 'held', 'Maya'),
  'task-6': github(1290),
  'task-7': github(1293),
  'task-10': linear(127, 'conflict'),
  'task-14': linear(96, 'disconnected'),
  'task-16': github(1286),
  'task-20': linear(118, 'synced'),
};

export const taskPushes: Record<string, (Omit<TaskPush, 'id'> & { id: string })[] | undefined> = {
  'task-3': [
    {
      id: 'task-3-p1',
      field: 'description',
      value:
        'With pricing read from config (#412), checkout needs a fallback if `plans.json` cannot be ' +
        'fetched.',
      state: 'awaiting-user',
      reason: 'held_text',
      sources: ['https://staging.acme.dev/pricing', 'acme/web #412'],
      since: ago(50),
    },
    {
      id: 'task-3-p2',
      field: 'comment',
      value: 'Wrote up two options with trade-offs.',
      state: 'awaiting-user',
      reason: 'agent_comment',
      since: ago(30 * HOUR),
    },
  ],
  'task-10': [
    {
      id: 'task-10-p1',
      field: 'title',
      value: 'Reduced VAT rates for Portugal and Spain',
      state: 'conflict',
      since: ago(7 * HOUR),
    },
  ],
};

export const taskSuggestions: Record<
  string,
  (Omit<TaskLinkSuggestion, 'id' | 'repoId'> & { repoId: string })[] | undefined
> = {
  'task-4': [
    {
      repoId: 'acme-web',
      kind: 'branch',
      ref: 'sage/koda-46-changelog-post',
      foundIn: 'branch',
      createdAt: ago(DAY),
    },
  ],
};

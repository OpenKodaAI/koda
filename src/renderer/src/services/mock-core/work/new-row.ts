import type { Task } from '@koda/contracts/entities/tasks';
import type { MockContext } from '../handlers/types';
import { fail } from '../kernel';
import type { MockWork, TaskRow } from './rows';

export function newRow(work: MockWork, fields: Partial<Task> & Pick<Task, 'title'>): TaskRow {
  const at = work.kernel.iso();
  const state = work.firstOf('planned');
  return {
    task: {
      id: work.kernel.newId('tsk'),
      key: work.nextKey(),
      description: '',
      status: state.category,
      stateId: state.id,
      priority: 'none',
      labels: [],
      subtasks: [],
      links: [],
      events: [],
      source: 'koda',
      version: 1,
      createdAt: at,
      updatedAt: at,
      ...fields,
    },
    history: [],
    suggestions: [],
    pushes: [],
    preWait: null,
    routing: false,
    closedAt: null,
    chats: new Map(),
    runId: null,
  };
}

export function checkAgent(ctx: MockContext, id: string | null, current?: string): string | null {
  if (id === null || id === current) return id;
  const agent = ctx.state.agents.find((row) => row.id === id) ?? fail('tasks.agent_not_found', id);
  if (agent.state === 'archived') fail('agent.archived', id);
  return id;
}

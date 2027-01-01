import { describe, expect, it } from 'vitest';
import type { Task, WorkflowState } from '@/domain';
import { boardColumns } from './board';

const states: WorkflowState[] = [
  { id: 'backlog', category: 'backlog', hue: null },
  { id: 'needs-you', category: 'needs-you', hue: 75 },
  { id: 'planned', category: 'planned', hue: null },
  { id: 'in-progress', category: 'in-progress', hue: 85 },
  { id: 'in-review', category: 'in-review', hue: 245 },
  { id: 'staging', name: 'Staging', category: 'in-review', hue: 300 },
  { id: 'done', category: 'done', hue: 155 },
  { id: 'cancelled', category: 'cancelled', hue: null },
  { id: 'duplicate', name: 'Duplicate', category: 'cancelled', hue: null },
];
const task = (status: Task['status'], stateId?: string) => ({ status, stateId }) as Task;
const summary = (columns: ReturnType<typeof boardColumns>) =>
  columns.map((column) => `${column.state.id}${column.slim ? '*' : ''}`);

describe('boardColumns', () => {
  it('shows one column per state, slim when an off-flow column is empty', () => {
    expect(summary(boardColumns(states, [task('planned')], false))).toEqual([
      'backlog*',
      'planned',
      'in-progress',
      'in-review',
      'staging*',
      'done',
    ]);
  });

  it('adds needs-you only with cards and closed states only when asked', () => {
    const tasks = [task('needs-you'), task('backlog'), task('in-review', 'staging')];
    expect(summary(boardColumns(states, tasks, true))).toEqual([
      'backlog*',
      'needs-you',
      'planned',
      'in-progress',
      'in-review',
      'staging',
      'done',
      'cancelled*',
      'duplicate*',
    ]);
  });

  it('lets the user expand or collapse any column', () => {
    const tasks = [task('backlog')];
    const columns = boardColumns(states, tasks, false, { backlog: false, planned: true });
    expect(summary(columns).slice(0, 2)).toEqual(['backlog', 'planned*']);
    expect(columns[0]?.count).toBe(1);
  });
});

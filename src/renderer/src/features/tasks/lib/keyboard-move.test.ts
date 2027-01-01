import { describe, expect, it } from 'vitest';
import type { Task, TaskStatus } from '@/domain';
import { keyboardMove } from './keyboard-move';
import { moveTask } from './move';

const task = (id: string, status: TaskStatus) => ({ id, status }) as Task;
const board = [
  task('a', 'planned'),
  task('b', 'planned'),
  task('c', 'planned'),
  task('d', 'in-progress'),
];
const columns: TaskStatus[] = ['planned', 'in-progress', 'in-review'];
const ids = (tasks: Task[], status: TaskStatus) =>
  tasks.filter((item) => item.status === status).map((item) => item.id);

describe('keyboardMove', () => {
  it('sends a card to the end of the next column', () => {
    const move = keyboardMove(board, columns, 'a', 'ArrowRight')!;
    expect(move).toEqual({ stateId: 'in-progress', beforeId: null, position: 2, total: 2 });
    expect(ids(moveTask(board, 'a', move.stateId, move.beforeId), 'in-progress')).toEqual([
      'd',
      'a',
    ]);
  });

  it('stops at the first and last visible column', () => {
    expect(keyboardMove(board, columns, 'a', 'ArrowLeft')).toBeNull();
    expect(keyboardMove(board, ['planned', 'in-progress'], 'd', 'ArrowRight')).toBeNull();
  });

  it('reorders within a column', () => {
    const down = keyboardMove(board, columns, 'a', 'ArrowDown')!;
    expect(ids(moveTask(board, 'a', down.stateId, down.beforeId), 'planned')).toEqual([
      'b',
      'a',
      'c',
    ]);
    expect(down.position).toBe(2);

    const toEnd = keyboardMove(board, columns, 'b', 'ArrowDown')!;
    expect(ids(moveTask(board, 'b', toEnd.stateId, toEnd.beforeId), 'planned')).toEqual([
      'a',
      'c',
      'b',
    ]);

    const up = keyboardMove(board, columns, 'c', 'ArrowUp')!;
    expect(ids(moveTask(board, 'c', up.stateId, up.beforeId), 'planned')).toEqual(['a', 'c', 'b']);
    expect(up.position).toBe(2);
  });

  it('does nothing past the top or bottom of a column', () => {
    expect(keyboardMove(board, columns, 'a', 'ArrowUp')).toBeNull();
    expect(keyboardMove(board, columns, 'c', 'ArrowDown')).toBeNull();
  });
});

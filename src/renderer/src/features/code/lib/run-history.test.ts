import { expect, it } from 'vitest';
import type { PipelineView } from '@/services/code';
import { runHistory } from './run-history';

const run = (id: string, status: PipelineView['status'], durationSeconds?: number) =>
  ({ id, status, durationSeconds }) as PipelineView;

it('reads oldest to newest and keeps the newest when there are more than fit', () => {
  const { marks } = runHistory(
    [run('c', 'running'), run('b', 'failure', 50), run('a', 'success', 100)],
    2,
  );
  expect(marks.map((mark) => mark.id)).toEqual(['b', 'c']);
});

it('counts a verdict only for runs that passed or failed', () => {
  const history = runHistory(
    [run('d', 'running'), run('c', 'cancelled', 10), run('b', 'failure', 50), run('a', 'success')],
    10,
  );
  expect(history).toMatchObject({ passed: 1, judged: 2 });
});

it('scales a bar to the longest run and draws an unknown duration as a stub', () => {
  const { marks } = runHistory([run('b', 'running'), run('a', 'success', 100)], 10);
  expect(marks.map((mark) => mark.height)).toEqual([1, 0.35]);
  expect(runHistory([], 10)).toEqual({ marks: [], passed: 0, judged: 0 });
});

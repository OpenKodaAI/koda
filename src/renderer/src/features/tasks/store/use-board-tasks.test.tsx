import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  createMockCore,
  mockUlid,
  type Harness,
} from '@/services/data/test-harness';
import { emptyFilters } from '../lib/filters';
import { editTask, moveTask } from './task-commands';
import { COLUMN_PAGE, useBoardTasks } from './use-board-tasks';
import { usePendingTasks } from './pending-store';
import { useStates } from './use-team-workflow';

let harness: Harness;
let core: ReturnType<typeof createMockCore>;

beforeEach(() => {
  core = createMockCore({ params: new URLSearchParams('live=off&seed=empty') });
  harness = createHarness({ target: 'web', core });
  setDataLayerForTests(harness.layer);
});
afterEach(() => setDataLayerForTests(undefined));

const wrapper = ({ children }: { children: ReactNode }) => (
  <DataLayerProvider layer={harness.layer}>{children}</DataLayerProvider>
);
const query = { filters: emptyFilters, query: '', showClosed: false };
const board = () =>
  renderHook(
    () => {
      const states = useStates();
      return { states, ...useBoardTasks(states, query) };
    },
    { wrapper },
  );

let keys = 0;
const make = async (title: string) =>
  (await core.client.tasks.create({ title, idempotencyKey: mockUlid(++keys) })).value;

describe('useBoardTasks (L17 §8, §9)', () => {
  it('reads a column of 1,000 cards one page at a time', async () => {
    for (let n = 0; n < 1_000; n += 1) await make(`Card ${n}`);
    const { result } = board();
    await waitFor(() => expect(result.current.tasks).toHaveLength(COLUMN_PAGE));
    const stateId = result.current.tasks[0]!.stateId;
    expect(result.current.lists.get(stateId)?.hasMore).toBe(true);
    await act(async () => {
      await result.current.lists.get(stateId)?.fetchNext();
    });
    await waitFor(() => expect(result.current.tasks).toHaveLength(2 * COLUMN_PAGE));
    expect(new Set(result.current.tasks.map((task) => task.id)).size).toBe(2 * COLUMN_PAGE);
  }, 60_000);

  it('shows a move at once and keeps it when the Core confirms', async () => {
    const task = await make('Move me');
    const { result } = board();
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    const target = result.current.states.find((state) => state.category === 'in-review')!;
    let done: Promise<boolean>;
    act(() => {
      done = moveTask(task.id, target.id, null);
    });
    expect(result.current.tasks[0]).toMatchObject({ stateId: target.id, status: 'in-review' });
    await act(async () => expect(await done).toBe(true));
    expect(usePendingTasks.getState().changes).toEqual([]);
    expect(result.current.tasks[0]?.stateId).toBe(target.id);
  });

  it('puts a refused edit back', async () => {
    const task = await make('First title');
    const { result } = board();
    await waitFor(() => expect(result.current.tasks).toHaveLength(1));
    await core.client.tasks.update({
      id: task.id,
      patch: { title: 'Changed elsewhere' },
      idempotencyKey: mockUlid(9_000),
    });
    await act(async () =>
      expect(await editTask(task.id, { title: 'Mine' }, task.version)).toBe(false),
    );
    await waitFor(() => expect(result.current.tasks[0]?.title).toBe('Changed elsewhere'));
  });
});

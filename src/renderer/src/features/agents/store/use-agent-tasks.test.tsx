import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, createMockCore, mockUlid } from '@/services/data/test-harness';
import { useAgentTasks } from './use-agent-tasks';

afterEach(() => setDataLayerForTests(undefined));

describe('useAgentTasks (L17 §5.8)', () => {
  it('splits the tasks of one agent into open and closed ones, and follows a change', async () => {
    const core = createMockCore({ params: new URLSearchParams('live=off') });
    const { layer } = createHarness({ target: 'web', core });
    setDataLayerForTests(layer);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <DataLayerProvider layer={layer}>{children}</DataLayerProvider>
    );
    const sage = (await core.client.agents.list({})).items.find((agent) => agent.name === 'Sage');
    if (!sage) throw new Error('the demo team has Sage');
    const { value: task } = await core.client.tasks.create({
      title: 'Mine',
      assigneeAgentId: sage.id,
      idempotencyKey: mockUlid(1),
    });
    const { result } = renderHook(() => useAgentTasks(sage.id), { wrapper });
    await waitFor(() => expect(result.current.open.map((item) => item.id)).toContain(task.id));
    expect(result.current.open.every((item) => !['done', 'cancelled'].includes(item.status))).toBe(
      true,
    );
    expect(result.current.openCount).toBe(result.current.open.length);
    await act(async () => {
      await core.client.tasks.move({ id: task.id, stateId: 'done', beforeId: null });
    });
    await waitFor(() => expect(result.current.closed.map((item) => item.id)).toContain(task.id));
    expect(result.current.open.map((item) => item.id)).not.toContain(task.id);
  });
});

import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useMcpServers, useIntegrationViews } from './integrations';
import { usePagedQuery, useQuery } from './data/hooks';

vi.mock('./data/hooks', () => ({ usePagedQuery: vi.fn(), useQuery: vi.fn() }));

it('L30 AC 15: does not replace a missing integration capability with fixture data', () => {
  vi.mocked(useQuery).mockReturnValue({
    status: 'unavailable',
    data: undefined,
    error: undefined,
    refetching: false,
    refetch: vi.fn(),
  });
  const { result } = renderHook(() => useIntegrationViews());
  expect(result.current.status).toBe('unavailable');
  expect(result.current.data).toBeUndefined();
  expect(useQuery).toHaveBeenCalledWith(
    'integrations.list',
    {},
    expect.objectContaining({ select: expect.any(Function) }),
  );
});

it('L30 AC 20: consumes the MCP cursor and preserves enabled, starting and masked inventory', () => {
  const fetchNext = vi.fn();
  const page = {
    status: 'ready' as const,
    refetching: false,
    error: undefined,
    refetch: vi.fn(),
    fetchNext,
    hasMore: true,
    items: [
      {
        id: 'mcp_a',
        accountId: 'acc_owner',
        enabled: true,
        status: 'starting',
        env: [{ key: 'TOKEN', set: true }],
        toolCount: 0,
        tools: [],
      },
    ],
  };
  vi.mocked(usePagedQuery).mockReturnValue(page);
  const { result, rerender } = renderHook(() => useMcpServers());
  expect(fetchNext).toHaveBeenCalledOnce();
  vi.mocked(usePagedQuery).mockReturnValue({
    ...page,
    hasMore: false,
    items: [...page.items, { ...page.items[0], id: 'mcp_b' }],
  });
  rerender();
  expect(result.current.data?.map((x) => x.id)).toEqual(['mcp_a', 'mcp_b']);
  expect(result.current.data?.[0]).toMatchObject({
    accountId: 'acc_owner',
    enabled: true,
    starting: true,
    toolCount: 0,
  });
  expect(result.current.data?.[0]).not.toHaveProperty('env');
  expect(fetchNext).toHaveBeenCalledOnce();
});

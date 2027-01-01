import { renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { usePagedQuery, useQuery } from './data/hooks';
import { fixtureId } from './mock-core';
import { projectInput, treeInput, useGitProfiles, useProjects, useProject } from './code';

vi.mock('./data/hooks', () => ({ usePagedQuery: vi.fn(), useQuery: vi.fn() }));
const base = { refetching: false, refetch: vi.fn(), error: undefined };
const repoId = fixtureId('rep', 'acme-web');
const worktreeId = fixtureId('wtr', 'wt-checkout');
const repo = { id: repoId, worktrees: [{ id: worktreeId, repoId }], trust: 'trusted' };
beforeEach(() => vi.clearAllMocks());

it('L30 AC 20: maps project links at the mock boundary and keeps typed identities intact', () => {
  expect(projectInput('acme-web')).toEqual({ repoId });
  expect(treeInput('wt-checkout')).toEqual({ worktreeId });
  expect(projectInput(repoId)).toEqual({ repoId });
  expect(treeInput(worktreeId)).toEqual({ worktreeId });
  vi.mocked(useQuery).mockReturnValue({ ...base, status: 'ready', data: repo });
  const { result } = renderHook(() => useProject('acme-web'));
  expect(useQuery).toHaveBeenCalledWith('code.getRepo', { repoId }, expect.anything());
  expect(result.current.data).toMatchObject({
    id: 'acme-web',
    worktrees: [{ id: 'wt-checkout', repoId: 'acme-web' }],
  });
});

it('L30 AC 20: project pages load in order and stop on failure or the last cursor', () => {
  const fetchNext = vi.fn();
  const page = { ...base, status: 'ready' as const, fetchNext, items: [repo], hasMore: true };
  vi.mocked(usePagedQuery).mockReturnValue(page);
  const { result, rerender } = renderHook(() => useProjects());
  expect(fetchNext).toHaveBeenCalledOnce();
  vi.mocked(usePagedQuery).mockReturnValue({ ...page, refetching: true });
  rerender();
  expect(fetchNext).toHaveBeenCalledOnce();
  vi.mocked(usePagedQuery).mockReturnValue({
    ...page,
    items: [repo, { id: 'two', worktrees: [] }],
    hasMore: false,
  });
  rerender();
  expect(fetchNext).toHaveBeenCalledOnce();
  expect(result.current.data?.map((r) => r.id)).toEqual(['acme-web', 'two']);
});

it('L30 AC 15: unavailable profile inventory stays unavailable even with a previous reply', () => {
  vi.mocked(useQuery).mockReturnValue({
    ...base,
    status: 'unavailable',
    data: { profiles: [{ id: 'stale' }] },
  });
  const { result } = renderHook(useGitProfiles);
  expect(useQuery).toHaveBeenCalledWith('code.listGitProfiles', {});
  expect(result.current.status).toBe('unavailable');
  expect(result.current.profiles).toEqual([]);
});

it('L20 AC 10: profile account problems and usage come from the Core', () => {
  const data = { profiles: [{ id: 'one', accountState: 'expired' }], usage: { one: 23 } };
  vi.mocked(useQuery).mockReturnValue({ ...base, status: 'ready', data });
  const { result } = renderHook(useGitProfiles);
  expect(result.current.profiles).toEqual(data.profiles);
  expect(result.current.usage).toEqual(data.usage);
});

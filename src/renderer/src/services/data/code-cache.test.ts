import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { realTimers } from '../transport/types';
import { invalidateCode } from './code-invalidation';
import { QueryCache } from './query-cache';
import { fixtureId } from './test-harness';

const repoId = fixtureId('rep', 'one');
const input = { repoId, preview: true };
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('L30 AC 25: a Code summary response cannot overwrite a detailed trust preview', () => {
  const cache = new QueryCache({ call: vi.fn(), timers: realTimers, isAvailable: () => true });
  const detail = { id: repoId, preview: { reviewHash: 'old' }, forgeStatus: { state: 'expired' } };
  cache.seed('code.getRepo', input, detail);
  cache.replaceEntity({ id: repoId, name: 'new' });
  expect(cache.entry('code.getRepo', input).data).toEqual(detail);
  expect(cache.entry('code.getRepo', input).stale).toBe(true);
});

it('L30 AC 6: supersedes a Code read when its project changes while in flight', async () => {
  let release: (value: unknown) => void = () => {};
  const prior = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  const call = vi
    .fn()
    .mockReturnValueOnce(prior)
    .mockResolvedValue({ id: repoId, name: 'current' });
  const cache = new QueryCache({ call, timers: realTimers, isAvailable: () => true });
  const off = cache.subscribe('code.getRepo', input, () => {});
  cache.applyFeedItem({ topic: 'repos', entityId: repoId, op: 'upsert', seq: 3 });
  await vi.advanceTimersByTimeAsync(80);
  release({ id: repoId, name: 'obsolete' });
  await vi.advanceTimersByTimeAsync(100);
  expect(cache.entry('code.getRepo', input).data).toMatchObject({ name: 'current' });
  expect(call).toHaveBeenCalledTimes(2);
  off();
});

it('L30 AC 20: recovers a failed cursor request without hiding the loaded pages', async () => {
  const call = vi
    .fn()
    .mockRejectedValueOnce(new Error('page'))
    .mockResolvedValue({ items: [2], nextCursor: null });
  const cache = new QueryCache({ call, timers: realTimers, isAvailable: () => true });
  cache.seed('code.listRepos', {}, { items: [1], nextCursor: 'a' });
  const entry = cache.entry('code.listRepos', {});
  await cache.fetchNext(entry.key);
  expect(entry.error).toBeDefined();
  await cache.fetchNext(entry.key);
  expect(entry.error).toBeUndefined();
  expect(entry.pages.flatMap((p) => p.items)).toEqual([1, 2]);
});

it('L30 AC 25: refreshes every affected detail but leaves unrelated repositories alone', () => {
  const cache = new QueryCache({ call: vi.fn(), timers: realTimers, isAvailable: () => true });
  const mine = cache.entry('code.getPull', { repoId, number: 7 });
  const other = cache.entry('code.getPull', { repoId: fixtureId('rep', 'two'), number: 7 });
  const files = cache.entry('code.pullFiles', { repoId, number: 7 });
  const repos = cache.entry('code.listRepos', {});
  invalidateCode(cache, 'code.submitReview', { repoId, number: 7 });
  expect([mine.stale, other.stale, files.stale, repos.stale]).toEqual([true, false, true, true]);
});

it('L30 AC 25: terminal input never invalidates unrelated reads or overwrites another resource', () => {
  const cache = new QueryCache({ call: vi.fn(), timers: realTimers, isAvailable: () => true });
  const entries = [cache.entry('code.listTerminals', {}), cache.entry('code.getRepo', input)];
  invalidateCode(cache, 'code.writeTerminal', { id: 'terminal' });
  expect(entries.every((row) => !row.stale)).toBe(true);
});

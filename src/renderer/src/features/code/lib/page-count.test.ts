import { expect, it } from 'vitest';
import { pageCount } from './page-count';

it('L20 §9.6: distinguishes a known count from a lower bound, zero, and a missing page', () => {
  const loaded = { status: 'ready' as const, hasMore: false };
  expect(pageCount('Issues', 0, loaded)).toEqual({ label: 'Issues', count: 0 });
  expect(pageCount('PRs', 13, loaded, { ...loaded, hasMore: true })).toEqual({ label: 'PRs 13+' });
  expect(pageCount('PRs', 13, loaded, { ...loaded, status: 'unavailable' })).toEqual({
    label: 'PRs —',
  });
});

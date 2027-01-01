import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { setup, caller, pull } from './fixture';
const fixture = setup(migratedTestDb, seedToolRun);

it('L20 AC 36: an empty or cross-state palette never opens a connection and a cursor stays bound to the signed account', async () => {
  const items = Array.from({ length: 33 }, (_, i) => ({
    ...pull,
    number: i + 1,
    state: i % 2 ? 'open' : 'merged',
  }));
  const f = fixture(() => Response.json(items));
  const i = { repoId: f.repoId, state: 'all' as const, cacheOnly: true as const };
  const cache = (cursor?: string) =>
    f.service.listPulls({ ...i, ...(cursor ? { cursor } : {}) }, caller);
  expect(await cache()).toEqual({ items: [], nextCursor: null });
  expect(f.send).not.toHaveBeenCalled();
  await f.service.listPulls(f.list, caller);
  const first = await cache();
  expect(first.items).toHaveLength(30);
  expect(new Set(first.items.map((p) => p.state))).toEqual(new Set(['open', 'merged']));
  const cursor = first.nextCursor;
  if (!cursor) throw new Error('expected another page');
  const second = await cache(cursor);
  expect(new Set([...first.items, ...second.items].map((p) => p.number)).size).toBe(33);
  expect(second.nextCursor).toBeNull();
  expect(f.send).toHaveBeenCalledTimes(1);
  f.target.accountId = f.ids.next('acc');
  expect(await cache()).toEqual({ items: [], nextCursor: null });
  await expect(cache(cursor)).rejects.toMatchObject({ code: 'forge.unavailable' });
  f.target.expired = true;
  await expect(cache()).rejects.toMatchObject({ code: 'integrations.account_expired' });
  f.resolve.mockReturnValue(null);
  await expect(cache()).rejects.toMatchObject({ code: 'forge.unavailable' });
  expect(f.send).toHaveBeenCalledTimes(1);
});
it('L20 AC 36: project hits index only complete UTF-8 characters through byte 4096 and disappear on account change', async () => {
  const body = 'z'.repeat(4094) + '𐍈' + 'never-index';
  const f = fixture(() => Response.json([{ ...pull, body, labels: ['review'] }]));
  await f.service.listPulls(f.list, caller);
  const id = f.repoId + '#3';
  expect([...f.search.entityIds()]).toEqual([id]);
  const doc = f.search.document(id);
  expect(doc?.body).toBe('z'.repeat(4094));
  expect(doc?.keywords).toBe('#3 alice topic review');
  expect(doc?.parentId).toBe(f.repoId);
  f.target.accountId = f.ids.next('acc');
  expect(f.search.document(id)).toBeNull();
  expect([...f.search.entityIds()]).toEqual([]);
});

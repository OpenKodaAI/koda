import { expect, it } from 'vitest';
import { z } from 'zod';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, caller, setup } from './fixture';

const fixture = setup(migratedTestDb, seedToolRun);
function threads(cycle = false) {
  const cursors: unknown[] = [];
  const mutations: unknown[] = [];
  const f = fixture(async (req, path) => {
    if (path.endsWith('/graphql')) {
      const { query, variables } = z
        .object({ query: z.string(), variables: z.record(z.string(), z.unknown()) })
        .parse(await req.json());
      if (query.startsWith('mutation')) {
        mutations.push(variables);
        return Response.json({ data: { resolveReviewThread: { thread: { isResolved: true } } } });
      }
      const cursor = variables['cursor'];
      const second = query.includes('after:$cursor') && cursor === 'next';
      cursors.push(cursor);
      const nodes = Array.from({ length: second ? 1 : 100 }, (_, i) => {
        const databaseId = second ? 101 : i + 1;
        return {
          id: 'node' + databaseId,
          isResolved: false,
          comments: { nodes: [{ databaseId }] },
        };
      });
      const pageInfo = { hasNextPage: cycle || !second, endCursor: 'next' };
      return Response.json({
        data: { repository: { pullRequest: { reviewThreads: { nodes, pageInfo } } } },
      });
    }
    if (path.endsWith('/pulls/3/comments')) {
      const url = new URL(req.url);
      const comment = (id: number) => ({
        id,
        body: 'question',
        user: { login: 'alice' },
        created_at: at,
      });
      if (url.searchParams.has('page')) return Response.json([comment(101)]);
      url.searchParams.set('page', '2');
      return Response.json(
        Array.from({ length: 100 }, (_, index) => comment(index + 1)),
        { headers: { link: '<' + url.href + '>; rel="next"' } },
      );
    }
    return Response.json([]);
  });
  return { ...f, cursors, mutations };
}
it('R4026: GitHub review thread 101 has an identity, state and working resolution', async () => {
  const f = threads();
  let page = await f.service.pullTimeline(f.subject, caller);
  for (const start of [1, 51]) {
    expect(page.items[0]?.threadId).toBe('node' + start + ':' + start);
    if (!page.nextCursor) throw new Error('Missing timeline page');
    page = await f.service.pullTimeline({ ...f.subject, cursor: page.nextCursor }, caller);
  }
  const threadId = 'node101:101';
  expect(page.items).toMatchObject([{ threadId, resolved: false }]);
  const result = await f.service.resolveThread({ ...f.subject, threadId, resolved: true }, caller);
  expect(result.value.resolved).toBe(true);
  expect(f.mutations).toEqual([{ id: 'node101' }]);
  expect(f.cursors).toEqual([null, 'next', null, 'next', null, 'next', null, 'next']);
});
it('R4026: repeated GitHub thread cursors fail before a partial timeline is returned', async () => {
  const f = threads(true);
  await expect(f.service.pullTimeline(f.subject, caller)).rejects.toMatchObject({
    code: 'forge.unavailable',
  });
  expect(f.cursors).toEqual([null, 'next']);
});

import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, setup, pull, sha } from './fixture';
import { agentFixture } from './agent-fixture';

const fixture = setup(migratedTestDb, seedToolRun);

it('L20 §5.8 / R3032: PR creation binds the checked out branch, draft flag, head and requesting agent', async () => {
  const writes: unknown[] = [];
  const f = agentFixture(
    fixture(async (r) => {
      if (r.method === 'GET')
        return Response.json(
          r.url.endsWith('/git/ref/heads/topic')
            ? { object: { sha }, ref: 'refs/heads/topic' }
            : { default_branch: 'main' },
        );
      writes.push(await r.json());
      return Response.json({ ...pull, draft: true, user: { login: 'bob' }, body: 'ready' });
    }),
  );
  const action = {
    kind: 'pr_create',
    head: 'topic',
    base: 'main',
    title: 'topic',
    body: 'ready',
    draft: true,
  } as const;
  await expect(f.plan({ ...action, head: 'other' })).rejects.toThrow();
  expect(f.send).not.toHaveBeenCalled();
  const out = await f.run(action);
  expect(out.blocks).toEqual([{ type: 'pull-request', repoId: f.repoId, number: 3 }]);
  expect(writes).toEqual([
    { head: 'topic', base: 'main', title: 'topic', body: 'ready', draft: true },
  ]);
  expect(f.db.conn.prepare('select agent_id from koda_pulls').pluck().get()).toBe(f.agentId);
});
it('L20 §5.8 / R3032: inline and review publication select only agent input and verify latest head', async () => {
  const writes: unknown[] = [];
  const f = agentFixture(
    fixture(async (r, path) => {
      if (r.method === 'POST') {
        writes.push(await r.json());
        const common = { id: 2, commit_id: sha, user: { login: 'bob' }, body: 'reply' };
        return Response.json(
          path.endsWith('/reviews')
            ? { ...common, state: 'COMMENTED', submitted_at: at }
            : { ...common, path: 'a', line: 1, side: 'RIGHT', created_at: at },
        );
      }
      if (path.endsWith('/files'))
        return Response.json([{ filename: 'a', patch: '@@ -1 +1 @@\n-old\n+new' }]);
      return Response.json(path.endsWith('/pulls') ? [pull] : pull);
    }),
  );
  await f.run({ kind: 'pr_list', state: 'open' });
  await f.run({ kind: 'pr_comment', number: 3, body: 'reply', path: 'a', line: 1 });
  await f.run({ kind: 'pr_review', number: 3, event: 'comment', body: 'reply' });
  expect(writes).toEqual([
    { path: 'a', line: 1, side: 'RIGHT', body: 'reply', commit_id: sha },
    { event: 'COMMENT', body: 'reply', commit_id: sha },
  ]);
});
it('L20 AC 12, 21: Bitbucket asks even on trusted projects and the accepted merge cannot delete a branch', async () => {
  const writes: unknown[] = [];
  const v = {
    id: 3,
    title: 'Test',
    state: 'OPEN',
    author: { nickname: 'alice' },
    created_on: at,
    updated_on: at,
    source: { branch: { name: 'topic' }, commit: { hash: sha } },
    destination: { branch: { name: 'main', merge_strategies: ['squash'] } },
  };
  const f = agentFixture(
    fixture(async (r, p) => {
      if (p.endsWith('/pullrequests')) return Response.json({ values: [v] });
      if (p.endsWith('/merge')) {
        writes.push(await r.json());
        return Response.json({ state: 'MERGED' });
      }
      if (p.endsWith('/pullrequests/3'))
        return Response.json({ ...v, state: writes.length ? 'MERGED' : 'OPEN' });
      return Response.json({ full_name: 'org/project' });
    }, 'bitbucket'),
  );
  expect(f.agent.access('issue_list', f.ctx)).toBeNull();
  expect(f.agent.access('ci_rerun', f.ctx)).toBeNull();
  await f.run({ kind: 'pr_list', state: 'open' });
  const p = await f.plan({ kind: 'pr_merge', number: 3, method: 'squash' });
  expect(p.grant.askFirst).toBe(true);
  expect(p.nonAtomicHead).toContain(sha);
  await p.perform(f.signal, () => {}, false);
  expect(writes).toEqual([{ merge_strategy: 'squash', close_source_branch: false }]);
});
it('L20 §5.8 / R3032: GitLab agent submits only its own review, and resolves a discussion under a unique pull', async () => {
  const writes: unknown[] = [];
  const mr = {
    iid: 3,
    sha,
    title: 'MR',
    state: 'opened',
    author: { username: 'alice' },
    source_branch: 'topic',
    target_branch: 'main',
    created_at: at,
    updated_at: at,
  };
  const root = { id: 5, body: 'question', author: { username: 'alice' }, created_at: at };
  const f = agentFixture(
    fixture(async (r, p) => {
      if (p.endsWith('/version')) return Response.json({ version: '19.7.1' });
      if (p.endsWith('/discussions')) return Response.json([{ id: 'thread', notes: [root] }]);
      if (p.endsWith('/merge_requests/3')) return Response.json(mr);
      if (p.endsWith('/approvals')) return Response.json({ approved: false });
      if (r.method === 'POST') {
        writes.push(await r.json());
        if (p.endsWith('/bulk_publish'))
          return Response.json({ reviewer_state: 'requested_changes' });
        if (p.endsWith('/discussions/thread/notes'))
          return Response.json({ ...root, id: 6, body: 'answer', author: { username: 'bob' } });
      }
      return Response.json({});
    }, 'gitlab'),
  );
  await f.run({ kind: 'pr_get', number: 3 });
  await expect(
    f.plan({ kind: 'pr_reply', thread_id: 'missing', body: 'answer' }),
  ).rejects.toMatchObject({ code: 'forge.not_found' });
  await f.run({ kind: 'pr_reply', thread_id: 'thread', body: 'answer' });
  await f.run({ kind: 'pr_review', number: 3, event: 'request-changes', body: 'my note' });
  expect(writes).toEqual([
    { body: 'answer' },
    { ids: [], reviewer_state: 'requested_changes', note: 'my note' },
  ]);
});
it('L20 §5.8 / R3032: denied branch protection and a disabled merge method never fall back to an alternate method', async () => {
  let allowed = true;
  const writes: unknown[] = [];
  const f = agentFixture(
    fixture(async (r, path) => {
      if (path.endsWith('/pulls')) return Response.json([pull]);
      if (path.endsWith('/pulls/3')) return Response.json(pull);
      if (path.endsWith('/merge')) {
        writes.push(await r.json());
        return new Response(null, { status: 405 });
      }
      return Response.json({ allow_squash_merge: allowed, allow_merge_commit: true });
    }),
  );
  await f.run({ kind: 'pr_list', state: 'open' });
  const action = { kind: 'pr_merge', number: 3, method: 'squash' } as const;
  await expect(f.run(action)).rejects.toMatchObject({ code: 'forge.not_mergeable' });
  allowed = false;
  await expect(f.run(action)).rejects.toMatchObject({ code: 'forge.method_not_allowed' });
  expect(writes).toEqual([{ sha, merge_method: 'squash' }]);
});
it('L20 §5.8 / R3032: a pull diff spans a single head and a dispatch cannot use a different pushed revision', async () => {
  let head = sha;
  const f = agentFixture(
    fixture((_r, path) => {
      if (path.endsWith('/files')) {
        head = '3'.repeat(40);
        return Response.json([{ filename: 'x', patch: '@@ -1 +1 @@\n-old\n+new' }]);
      }
      if (path.endsWith('/git/ref/heads/topic'))
        return Response.json({ ref: 'refs/heads/topic', object: { sha: head } });
      return Response.json({ ...pull, head: { ...pull.head, sha: head } });
    }),
  );
  await expect(f.run({ kind: 'pr_diff', number: 3 })).rejects.toMatchObject({
    code: 'forge.head_changed',
  });
  await expect(
    f.run({ kind: 'ci_dispatch', ref: 'topic', workflow: 'build.yml', inputs: {} }),
  ).rejects.toMatchObject({ code: 'forge.head_changed' });
  expect(f.send.mock.calls.every(([r]) => r.method === 'GET')).toBe(true);
});
it('L20 §5.7 / R3033: recover the unique matching pull after losing the create reply, with one write', async () => {
  let effects = 0;
  const f = agentFixture(
    fixture((r, path) => {
      if (r.method === 'POST') {
        effects++;
        throw new TypeError();
      }
      if (path.endsWith('/git/ref/heads/topic'))
        return Response.json({ ref: 'refs/heads/topic', object: { sha } });
      if (path.endsWith('/pulls'))
        return Response.json([
          {
            ...pull,
            user: { login: 'bob' },
            created_at: '2040-01-01T00:00:00Z',
            updated_at: '2040-01-01T00:00:00Z',
          },
        ]);
      return Response.json({ default_branch: 'main' });
    }),
  );
  const p = await f.plan({
    kind: 'pr_create',
    title: 'topic',
    head: 'topic',
    base: 'main',
    body: '',
    draft: false,
  });
  await expect(p.perform(f.signal, () => {}, false)).rejects.toMatchObject({
    code: 'run.outcome_unknown',
  });
  expect(await p.perform(f.signal, () => {}, true)).toMatchObject({
    blocks: [{ type: 'pull-request', repoId: f.repoId, number: 3 }],
  });
  expect(effects).toBe(1);
});

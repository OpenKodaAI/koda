import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, caller, setup, pull, sha } from './fixture';
import { agentFixture } from './agent-fixture';

const fixture = setup(migratedTestDb, seedToolRun);

it('L09 AC 7 / L16 AC 9: expose only the linked account, opted-in scope and active credential', async () => {
  const f = agentFixture(fixture(() => Response.json([])));
  const exposed = () => f.agent.access('pr_list', f.ctx);
  expect(exposed()?.accountId).toBe(f.target.accountId);
  f.grant.access = 'read';
  expect(f.agent.access('pr_merge', f.ctx)).toBeNull();
  expect(exposed()).toBeTruthy();
  f.enabled.delete('repo:read');
  expect(exposed()).toBeNull();
  f.enabled.add('repo:read');
  f.members.length = 0;
  expect(exposed()).toBeNull();
  f.members.push(f.agentId);
  f.db.write(({ conn }) =>
    conn.prepare('update integration_accounts set expires_at=?').run(f.clock.now()),
  );
  expect(exposed()).toBeNull();
  expect(f.send).not.toHaveBeenCalled();
});
it('L20 AC 12: planning is offline and the same pull number on a different head cannot be merged', async () => {
  let head = sha;
  const f = agentFixture(
    fixture((_r, p) =>
      p.endsWith('/pulls')
        ? Response.json([pull])
        : Response.json({ ...pull, head: { ...pull.head, sha: head } }),
    ),
  );
  await f.service.listPulls(f.list, caller);
  f.send.mockClear();
  const plan = await f.plan({ kind: 'pr_merge', number: 3, method: 'squash' });
  expect(f.send).not.toHaveBeenCalled();
  head = '2'.repeat(40);
  await expect(plan.perform(f.signal, () => {}, false)).rejects.toMatchObject({
    code: 'forge.head_changed',
  });
  expect(f.send.mock.calls.every(([r]) => r.method === 'GET')).toBe(true);
});
it('L20 AC 11: a cached list uses matching validators and stays behind current authorization', async () => {
  let count = 0;
  const f = agentFixture(
    fixture((r) =>
      ++count === 1
        ? Response.json([pull], { headers: { etag: '"once"' } })
        : new Response(null, { status: r.headers.get('if-none-match') === '"once"' ? 304 : 500 }),
    ),
  );
  const action = { kind: 'pr_list', state: 'open' } as const;
  expect((await f.run(action)).output).toMatchObject({ items: [{ number: 3 }] });
  expect((await f.run(action)).output).toMatchObject({ items: [{ number: 3 }] });
  const p = await f.plan(action);
  f.grant.access = 'off';
  await expect(p.perform(f.signal, () => {}, false)).rejects.toThrow();
  expect(f.send).toHaveBeenCalledTimes(2);
});
it('L20 §5.7 / R3031: reject a changed checkout at dispatch and revocation in flight, before returning any content', async () => {
  const f = agentFixture(
    fixture(() => {
      f.grant.access = 'off';
      return Response.json([pull]);
    }),
  );
  const action = { kind: 'pr_list', state: 'open' } as const;
  const p = await f.plan(action);
  f.current.binding = '2'.repeat(40);
  await expect(p.perform(f.signal, () => {}, false)).rejects.toMatchObject({
    code: 'code.hash_stale',
  });
  expect(f.send).not.toHaveBeenCalled();
  await expect(f.run(action)).rejects.toThrow();
  expect(f.db.conn.prepare('select count(*) from forge_objects').pluck().get()).toBe(0);
});
it('L16 §5.5 / R3031: no fallback when the selected provider changes, an account reconnects, or the disclosed scopes exclude this API', async () => {
  const f = agentFixture(fixture(() => Response.json([])));
  const p = await f.plan({ kind: 'pr_list', state: 'all' });
  f.db.write(({ conn }) => conn.prepare('update integration_accounts set connected_at=2').run());
  await expect(p.perform(f.signal, () => {}, false)).rejects.toMatchObject({
    code: 'code.hash_stale',
  });
  f.target.host = 'github.company.example';
  expect(f.agent.access('pr_list', f.ctx)).toBeNull();
  f.target.host = 'github.com';
  f.db.write(({ conn }) =>
    conn.prepare("update integration_accounts set granted_scopes='user'").run(),
  );
  expect(f.agent.access('pr_list', f.ctx)).toBeNull();
  f.db.write(({ conn }) =>
    conn.prepare("update integration_accounts set granted_scopes='repo'").run(),
  );
  expect(f.agent.access('pr_list', f.ctx)).toBeTruthy();
  f.target.accountId = f.ids.next('acc');
  expect(f.agent.access('pr_list', f.ctx)).toBeNull();
  expect(f.send).not.toHaveBeenCalled();
});
it('L20 §5.7 / R3033: stale reads stay labelled and a rejected mutation leaves no pending receipt', async () => {
  let status = 200;
  const f = agentFixture(
    fixture((r, p) => {
      if (r.method === 'POST') return new Response(null, { status: 403 });
      if (p.endsWith('/pulls'))
        return status === 200 ? Response.json([pull]) : new Response(null, { status });
      return Response.json(pull);
    }),
  );
  const a = { kind: 'pr_list', state: 'all' } as const;
  await f.run(a);
  status = 503;
  expect((await f.run(a)).output).toMatchObject({
    stale: 'forge.unavailable',
    items: [{ number: 3 }],
  });
  await expect(f.run({ kind: 'pr_comment', number: 3, body: 'text' })).rejects.toMatchObject({
    code: 'integrations.scope_missing',
  });
  expect(
    f.db.conn.prepare("select count(*) from forge_objects where state='pending'").pluck().get(),
  ).toBe(0);
});
it('L08 §5.5 / R3031: cancellation after a read request cannot expose its result or cache it', async () => {
  const controller = new AbortController();
  const f = agentFixture(
    fixture(() => {
      controller.abort();
      return Response.json([pull]);
    }),
  );
  const p = await f.plan({ kind: 'pr_list', state: 'open' });
  await expect(p.perform(controller.signal, () => {}, false)).rejects.toMatchObject({
    code: 'rpc.cancelled',
  });
  expect(f.db.conn.prepare('select count(*) from forge_objects').pluck().get()).toBe(0);
});
it.each(['github', 'gitlab'] as const)(
  'L20 §5.10 / R3032: %s issues map labels, typed results, comments and closure to the requested endpoint',
  async (provider) => {
    const gl = provider === 'gitlab';
    const labels = [{ name: 'bug', color: '#008800' }];
    const v = {
      ...(gl
        ? { iid: 7, description: 'help', author: { username: 'bob' } }
        : { number: 7, body: 'help', user: { login: 'bob' } }),
      title: 'Issue',
      state: gl ? 'opened' : 'open',
      created_at: at,
      updated_at: at,
      labels: gl ? ['bug'] : labels,
    };
    const writes: unknown[] = [];
    const f = agentFixture(
      fixture(async (r, p) => {
        if (r.method !== 'GET') writes.push([r.method, await r.json()]);
        if (p.endsWith('/labels')) return Response.json(labels);
        if (p.endsWith('/issues'))
          return Response.json(r.method === 'GET' ? [v, { ...v, number: 8, pull_request: {} }] : v);
        if (p.endsWith('/issues/7'))
          return Response.json({ ...v, state: r.method === 'GET' ? v.state : 'closed' });
        if (p.endsWith(gl ? '/notes' : '/comments'))
          return Response.json(
            r.method === 'GET'
              ? []
              : { id: 4, created_at: at, user: { login: 'bob' }, body: 'reply' },
          );
        return new Response(null, { status: 404 });
      }, provider),
    );
    const block = { type: 'issue', repoId: f.repoId, number: 7 };
    expect((await f.run({ kind: 'issue_list', state: 'open', labels: ['bug'] })).blocks).toEqual([
      block,
    ]);
    expect((await f.run({ kind: 'issue_get', number: 7 })).blocks).toEqual([block]);
    await f.run({ kind: 'issue_create', title: 'Issue', body: 'help', labels: ['bug'] });
    await f.run({ kind: 'issue_comment', number: 7, body: 'reply' });
    await f.run({ kind: 'issue_close', number: 7 });
    expect(writes).toEqual([
      [
        'POST',
        gl
          ? { title: 'Issue', description: 'help', labels: 'bug' }
          : { title: 'Issue', body: 'help', labels: ['bug'] },
      ],
      ['POST', { body: 'reply' }],
      gl ? ['PUT', { state_event: 'close' }] : ['PATCH', { state: 'closed' }],
    ]);
  },
);
it('L08 §4.1 / R3033: silently dropped issue labels remain unknown and cannot be sent twice', async () => {
  const f = agentFixture(
    fixture(() => Response.json({ ...pull, user: { login: 'bob' }, labels: [] })),
  );
  const action = { kind: 'issue_create', title: 'topic', body: '', labels: ['missing'] } as const;
  for (let i = 0; i < 2; i++)
    await expect(f.run({ ...action, labels: [...action.labels] })).rejects.toMatchObject({
      code: 'run.outcome_unknown',
    });
  expect(f.send).toHaveBeenCalledTimes(1);
});

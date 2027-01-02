import { expect, it, onTestFinished, vi } from 'vitest';
import {
  accountTarget,
  caller,
  complete,
  f,
  redirectFixture,
} from '../../../../test/fixtures/mcp-oauth/harness';
import { createEventCursors } from '../../db';
import { createInbox, createNeedsYou } from '../../inbox';
import { createDomainBus } from '../../kernel';
import { createIntegrationCatalogue, createIntegrationPolicy } from '../../integrations';
import { inboxSourcesOf } from './needs-you';
import { buildMcpAuth } from './m5-auth';

function delivery() {
  const { t } = f;
  const inbox = createInbox({ ...t, bus: { emit: vi.fn() } });
  const warn = vi.fn();
  const cursors = createEventCursors(t);
  // The workspace has started before: a missing cursor would begin at the newest event.
  t.db.write((tx) => cursors.set(tx, 'inbox', 0));
  const start = () => {
    const service = createNeedsYou({
      ...t,
      inbox,
      warn,
      cursors,
      sources: inboxSourcesOf(t.db),
      bus: { emit: vi.fn() },
      onFeedAppended: (handler) => t.bus.on('feed.appended', handler),
    });
    service.start();
    onTestFinished(() => service.stop());
    return service;
  };
  const items = () => inbox.list({ filter: 'all', showRead: false }).items;
  return { start, items, inbox, warn };
}

it('L15 AC 5, L15 AC 6, L15 AC 34 and L25 AC 17: replay failures once, without creating another tool review', () => {
  const { start, items, warn } = delivery();
  const { serverId, deps } = f;
  const code = 'mcp.not_running';
  deps.db.write((tx) => {
    for (const principal of ['system', 'local-desktop', 'system'] as const) {
      deps.events.append(tx, { name: 'mcp.server_failed', principal, payload: { serverId, code } });
    }
    deps.events.append(tx, {
      name: 'mcp.runtime_failed',
      principal: 'system',
      payload: { kind: 'node', code: 'mcp.runtime_verify_failed' },
    });
    deps.events.append(tx, {
      name: 'mcp.tools_changed',
      principal: 'system',
      payload: { serverId, added: 1, changed: 0, removed: 0 },
    });
  });
  start().stop();
  start().drain();
  expect(items()).toHaveLength(2);
  expect(items()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'failed',
        count: 2,
        href: '/integrations?mcp=' + serverId,
        title: { key: 'inbox.mcp_failed', params: { server: 'tools' } },
      }),
      expect.objectContaining({
        kind: 'failed',
        count: 1,
        href: '/integrations',
        title: { key: 'inbox.mcp_runtime_failed', params: { kind: 'node' } },
      }),
    ]),
  );
  expect(JSON.stringify(items())).not.toContain(f.as.resource);
  expect(warn).not.toHaveBeenCalled();
});

it('L15 AC 12 and L15 AC 43: a current standalone rejection reaches the inbox once', async () => {
  const { start, items } = delivery();
  start();
  await complete();
  const sent = await f.auth.headers(f.target);
  expect(f.auth.checkChallenge(f.target, sent, 401)).toBe(true);
  expect(f.auth.checkChallenge(f.target, sent, 401)).toBe(false);
  expect(items()).toMatchObject([
    {
      count: 1,
      title: { key: 'inbox.mcp_auth_required' },
      href: '/integrations?mcp=' + f.serverId,
    },
  ]);
});

it('L16 AC 9 and L16 AC 21: scope loss reaches only the affected account and rejects a mismatched actor', async () => {
  const { start, items } = delivery();
  const { deps } = f;
  const policy = createIntegrationPolicy({
    ...deps,
    bus: createDomainBus(),
    catalogue: createIntegrationCatalogue(),
    view: vi.fn(),
    secrets: deps.secrets.store,
    probeApi: vi.fn(),
    untrusted: (text) => text,
    signing: {
      unlocked: () => true,
      prepare: vi.fn(),
      effective: vi.fn(),
      macOf: vi.fn(),
      narrowLocked: vi.fn(),
      remove: vi.fn(),
    },
  });
  const accountId = deps.ids.next('acc');
  const add = deps.db.conn.prepare(
    "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at,granted_scopes) values(?,'slack',?,'Ada','private-handle','oauth-mcp',0,?)",
  );
  add.run(accountId, accountId, 'chat:write-extra');
  add.run(deps.ids.next('acc'), 'other', 'chat:write');
  const command = { id: 'slack', scopeId: 'chat:write', enabled: true };
  await policy.setScopeEnabled(command, caller);
  await policy.setScopeEnabled(command, caller);
  deps.db.write((tx) =>
    deps.events.append(tx, {
      name: 'integration.account_expired',
      principal: 'system',
      payload: {
        actor: 'local-desktop',
        integrationId: 'slack',
        accountId,
        reason: 'integrations.scope_missing',
      },
    }),
  );
  start();
  expect(items()).toMatchObject([
    {
      count: 1,
      title: { key: 'inbox.account_expired', params: { integration: 'slack', account: 'Ada' } },
      href: '/integrations?integration=slack&account=' + accountId,
    },
  ]);
  expect(JSON.stringify(items())).not.toContain('private-handle');
});

it.each(['401', 'refresh'])(
  'L15 AC 43 and L16 AC 21: re-adoption rejects an old challenge, %s failure expires grant and account before inbox catch-up',
  async (cause) => {
    const issuer = 'https://auth.test';
    redirectFixture(issuer);
    const target = accountTarget('https://tools.test/mcp', issuer);
    const { accountId } = target.owner;
    const { deps } = f;
    const binding = buildMcpAuth(
      {
        ...deps,
        domainBus: createDomainBus(),
        ports: {},
        overrides: {
          connections: {
            transport: deps.net,
            listen: deps.listen,
            openExternal: deps.openExternal,
          },
        },
      },
      {
        secrets: deps.secrets,
        catalogue: createIntegrationCatalogue(),
        launcher: vi.fn(),
        accountDraft: vi.fn(),
      },
    );
    onTestFinished(() => binding.close());
    const { auth } = binding;
    async function adopt() {
      const { flowId } = await auth.authorize(target, caller);
      for await (const frame of await auth.authFlow({ flowId }, caller)) {
        if (frame.type === 'items' && frame.items.some((e) => e.state === 'completed')) break;
      }
      await auth.adopt(flowId, accountId, caller, (tx) => {
        tx.conn
          .prepare(
            "insert or ignore into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values (?,'fixture',?,'Ada','private','oauth-mcp',0)",
          )
          .run(accountId, accountId);
      });
      return auth.headers(target);
    }
    const old = await adopt();
    const current = await adopt();
    const state = () =>
      deps.db.conn
        .prepare('select status from integration_accounts where id=?')
        .pluck()
        .get(accountId);
    expect(auth.checkChallenge(target, old, 401)).toBe(false);
    expect(auth.checkChallenge(target, current, 403)).toBe(true);
    expect(state()).toBe('connected');
    if (cause === '401') expect(auth.checkChallenge(target, current, 401)).toBe(true);
    else {
      f.as.data.outages = [{ status: 400, body: { error: 'invalid_grant' } }];
      await expect(auth.refresh(target, current)).rejects.toMatchObject({
        code: 'mcp.auth_required',
      });
    }
    expect(
      deps.db.conn
        .prepare('select status from mcp_oauth_grants where integration_account_id=?')
        .pluck()
        .get(accountId),
    ).toBe('expired');
    expect(state()).toBe('expired');
    expect(
      deps.db.conn.prepare('select action_key from integration_activity').pluck().all(),
    ).toEqual(['integration.activity.refresh_failed']);
    const { start, items } = delivery();
    start().stop();
    start();
    expect(items()).toMatchObject([
      {
        count: 1,
        title: { key: 'inbox.account_expired' },
        href: '/integrations?integration=fixture&account=' + accountId,
      },
    ]);
  },
);

it('L15 AC 12 and L15 AC 43: a late 401 cannot rotate a replacement with identical token bytes', async () => {
  await complete();
  const old = await f.auth.headers(f.target);
  await complete();
  await f.auth.refresh(f.target, old);
  expect(f.as.data.refreshes).toBe(0);
});

it.each([
  [true, false],
  [false, false],
  [true, true],
  [false, true],
])(
  'L15 AC 43 and L16 AC 21: sign-in supersedes only its own endpoint, live=%s, managed=%s',
  async (live, managed) => {
    const { start, items, inbox } = delivery();
    const service = live ? start() : undefined;
    const { db, ids, events } = f.deps;
    const runId = ids.next('run');
    const accountId = ids.next('acc');
    const prefix = '/integrations?integration=fixture&account=';
    const href = managed ? prefix + accountId : '/integrations?mcp=' + f.serverId;
    const other = managed ? prefix + ids.next('acc') : '/integrations?mcp=' + ids.next('mcp');
    if (managed) {
      db.write((tx) => {
        tx.conn
          .prepare(
            "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at,status,status_reason) values (?,'fixture',?,'Ada','private','oauth-mcp',0,'expired','refresh_failed')",
          )
          .run(accountId, accountId);
        events.append(tx, {
          name: 'integration.account_expired',
          principal: 'system',
          payload: {
            actor: 'system',
            accountId,
            integrationId: 'fixture',
            reason: 'integrations.refresh_failed',
          },
        });
        f.deps.feed.append(tx, [{ topic: 'integration', entityId: 'fixture', op: 'invalidate' }]);
      });
    } else {
      await complete();
      const sent = await f.auth.headers(f.target);
      expect(f.auth.checkChallenge(f.target, sent, 401)).toBe(true);
    }
    if (live) expect(items()).toMatchObject([{ href, kind: 'failed' }]);
    db.write((tx) => {
      const { seq } = events.append(tx, {
        name: 'run.waiting',
        principal: 'system',
        payload: { runId, sessionId: ids.next('ses'), trigger: 'user', wait: 'input', waitSeq: 1 },
      });
      inbox.add(
        {
          kind: 'failed',
          href: other,
          titleKey: managed ? 'inbox.account_expired' : 'inbox.mcp_auth_required',
          eventSeq: seq,
        },
        tx,
      );
      inbox.add(
        {
          kind: 'decision',
          titleKey: managed ? 'integrations.account_expired' : 'mcp.auth_required',
          href,
          runId,
          eventSeq: seq,
          needsYouKey: 'run:' + runId,
          coalesceKey: 'input:' + runId + ':sign',
        },
        tx,
      );
    });
    if (live) expect(items()).toHaveLength(2);
    db.write((tx) => inbox.resolve({ formsOfRun: runId }, 'answered', tx));
    service?.stop();
    start().drain();
    expect(items()).toMatchObject([{ kind: 'failed', href: other, count: 1 }]);
  },
);

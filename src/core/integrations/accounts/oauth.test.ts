import { KodaError } from '../../kernel';
import { it, expect, vi } from 'vitest';
import { caller, f, redirectFixture, count } from '../../../../test/fixtures/mcp-oauth/harness';
import { fixture, run, readFlow, who, form } from './fixture';
import { createIntegrationCatalogue } from '../catalogue';
import type { IntegrationAuthMethod } from '@koda/contracts/integration-catalogue';
import type { IntegrationAccountDeps } from './ports';
const issuer = 'https://issuer.test';
function configure(d: IntegrationAccountDeps, method: IntegrationAuthMethod) {
  const original = d.catalogue.get('github');
  original.auth = [method];
  d.catalogue = createIntegrationCatalogue({ source: { version: 1, entries: [original] } });
  redirectFixture(issuer);
}
it('L16 AC 3: bind a local OAuth draft without creating an account or accepting a token-only method', async () => {
  const { accounts, deps } = fixture();
  const entry = deps.catalogue.get('linear');
  const target = await accounts.accountDraft({ integrationId: entry.id }, caller);
  expect(target).toMatchObject({
    owner: { accountId: expect.stringMatching(/^acc_/) },
    resource: entry.mcp?.url,
    entry,
  });
  expect(accounts.view(entry.id).accounts).toEqual([]);
  await expect(accounts.accountDraft({ integrationId: 'github' }, caller)).rejects.toMatchObject({
    code: 'integrations.method_unavailable',
  });
  await expect(
    accounts.accountDraft({ integrationId: entry.id }, { ...caller, clientId: '' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
});
it.each(['oauth-pkce', 'byo-oauth'] as const)(
  'L16 AC 3 and L16 AC 12: %s adopts a replacement without remote revocation and revokes on disconnect',
  async (method) => {
    const { accounts, deps } = fixture();
    const id = 'github';
    configure(deps, {
      type: method,
      ...(method === 'oauth-pkce' ? { clientId: 'fixture-public' } : {}),
      authorizeUrl: issuer + '/authorize',
      tokenUrl: issuer + '/token',
      revokeUrl: issuer + '/revoke',
      issuer,
      guideUrl: issuer,
    });
    const input = {
      id,
      method,
      mode: { kind: 'new' },
      input: method === 'byo-oauth' ? { clientId: 'fixture-byo' } : {},
    } as const;
    const first = await run(accounts, input);
    expect(first?.state).toBe('completed');
    if (first?.state !== 'completed') return;
    expect(await run(accounts, input)).toMatchObject({
      state: 'completed',
      accountId: first.accountId,
      notice: { key: 'integrations.account_exists' },
    });
    expect(count()).toBe(1);
    expect(f.as.data.revokes).toBe(0);
    await accounts.disconnectAccount({ id, accountId: first.accountId }, caller);
    expect(count()).toBe(0);
    expect(f.as.data.revokes).toBeGreaterThan(0);
  },
);
it('L16 AC 17: a real DCR account loses registration support after its MCP preview commits', async () => {
  const { accounts, deps, stage } = fixture();
  const id = 'linear';
  const entry = deps.catalogue.get(id);
  const method = entry.auth.find((m) => m.type === 'oauth-mcp');
  if (!method?.issuer) throw new Error('missing issuer');
  redirectFixture(method.issuer);
  stage.mockResolvedValueOnce({ tools: [], identity: who, commit: vi.fn(), close: async () => {} });
  const result = await run(accounts, { id, method: 'oauth-mcp', mode: { kind: 'new' } });
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  expect(stage.mock.calls[0]?.[0].token).toBeTruthy();
  const reconnect = await accounts.accountDraft(
    { integrationId: id, accountId: result.accountId },
    caller,
  );
  expect(reconnect.owner).toEqual({ accountId: result.accountId });
  expect(reconnect.resource).toBe(entry.mcp?.url);
  await expect(
    accounts.accountDraft({ integrationId: 'notion', accountId: result.accountId }, caller),
  ).rejects.toMatchObject({ code: 'integrations.account_not_found' });
  accounts.review(result.accountId, {
    issuer: method.issuer,
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  });
  expect(accounts.account(id, result.accountId)).toMatchObject({
    status: 'error',
    statusReason: { key: 'integrations.vendor_auth_changed' },
  });
});
it('L16 AC 38: three integrations can wait for naming and the fourth cannot start until one is cancelled', async () => {
  const { accounts } = fixture();
  const pending = async (id: string) =>
    accounts.startConnect({ id, method: 'none', mode: { kind: 'new' } }, caller);
  const first = await pending('figma');
  await pending('docker');
  const original = accounts.startConnect(
    {
      id: 'linear',
      method: 'token',
      mode: { kind: 'new' },
      input: { secretFormId: await form('fixture-linear', 'linear') },
    },
    caller,
  );
  await expect(pending('github')).rejects.toMatchObject({ code: 'integrations.limit_reached' });
  await original;
  await accounts.cancelConnect(first.value, caller);
  expect(await readFlow(accounts, first.value.flowId)).toEqual({ state: 'cancelled' });
  await accounts.close();
});
it('L16 AC 38: cancelling a parent waiting for a BYO app cancels its child flow and closes the callback', async () => {
  const { accounts, deps } = fixture();
  configure(deps, {
    type: 'byo-oauth',
    guideUrl: issuer,
    issuer,
    authorizeUrl: issuer + '/authorize',
    tokenUrl: issuer + '/token',
  });
  const {
    value: { flowId },
  } = await accounts.startConnect(
    { id: 'github', method: 'byo-oauth', mode: { kind: 'new' } },
    caller,
  );
  const waiting = await readFlow(accounts, flowId, 'needs-client');
  expect(waiting?.state).toBe('needs-client');
  if (waiting?.state !== 'needs-client') return;
  await accounts.cancelConnect({ flowId }, caller);
  expect(await readFlow(accounts, flowId)).toEqual({ state: 'cancelled' });
  await expect(
    deps.auth.provideAuthClient({ flowId: waiting.authFlowId, clientId: 'late-client' }, caller),
  ).rejects.toBeDefined();
  expect(count()).toBe(0);
});
it('L16 AC 19: wipe delegates OAuth revocation without deleting the account, grant or vault generation', async () => {
  const { accounts, deps } = fixture();
  configure(deps, {
    type: 'oauth-pkce',
    guideUrl: issuer,
    issuer,
    clientId: 'fixture',
    authorizeUrl: issuer + '/authorize',
    tokenUrl: issuer + '/token',
  });
  const result = await run(accounts, { id: 'github', method: 'oauth-pkce', mode: { kind: 'new' } });
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  const nonDeleting = vi.fn(async () => false);
  deps.auth.revokeOnly = nonDeleting;
  const before = f.t.db.conn
    .prepare("SELECT count(*) FROM secrets WHERE owner_kind='mcp'")
    .pluck()
    .get();
  expect(await accounts.revokeAll()).toMatchObject([{ target: result.accountId, ok: false }]);
  expect(nonDeleting).toHaveBeenCalledOnce();
  expect(count()).toBe(1);
  expect(
    f.t.db.conn.prepare("SELECT count(*) FROM secrets WHERE owner_kind='mcp'").pluck().get(),
  ).toBe(before);
  expect(accounts.account('github', result.accountId).status).toBe('connected');
});
it('L16 AC 4 and L16 AC 37: on-demand token rotation cannot expose a credential with mismatched identity', async () => {
  const { accounts, deps, identity } = fixture();
  configure(deps, {
    type: 'oauth-pkce',
    guideUrl: issuer,
    issuer,
    clientId: 'fixture',
    authorizeUrl: issuer + '/authorize',
    tokenUrl: issuer + '/token',
  });
  const result = await run(accounts, { id: 'github', method: 'oauth-pkce', mode: { kind: 'new' } });
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  f.t.clock.advance(3400000);
  identity.mockResolvedValueOnce({ ...who, externalId: 'unexpected' });
  await expect(accounts.nativeContext(result.accountId)).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
  expect(f.as.data.refreshes).toBe(1);
  expect(accounts.account('github', result.accountId).status).toBe('expired');
});
it('L16 AC 37: transient identity failures after rotation block use until a successful retry', async () => {
  const { accounts, deps, identity } = fixture();
  configure(deps, {
    type: 'oauth-pkce',
    guideUrl: issuer,
    issuer,
    clientId: 'fixture',
    authorizeUrl: issuer + '/authorize',
    tokenUrl: issuer + '/token',
  });
  const result = await run(accounts, { id: 'github', method: 'oauth-pkce', mode: { kind: 'new' } });
  expect(result?.state).toBe('completed');
  if (result?.state !== 'completed') return;
  f.t.clock.advance(3400000);
  identity.mockRejectedValueOnce(new KodaError('net.unreachable'));
  await expect(accounts.nativeContext(result.accountId)).rejects.toMatchObject({
    code: 'net.unreachable',
  });
  expect((await accounts.nativeContext(result.accountId)).accountId).toEqual(result.accountId);
  await accounts.nativeContext(result.accountId);
  expect(identity).toHaveBeenCalledTimes(3);
});

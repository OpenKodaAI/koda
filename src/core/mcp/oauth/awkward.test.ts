import { expect, it, vi } from 'vitest';
import {
  accountTarget,
  caller,
  count,
  f,
  read,
  redirectFixture,
} from '../../../../test/fixtures/mcp-oauth/harness';
import { createMcpAuthorization } from '.';
import { KodaError } from '../../kernel';
import type { OAuthMethod } from './ports';

const issuer = 'https://issuer.test';
type Target = ReturnType<typeof accountTarget>;
function adopt(flowId: string, { owner, entry }: Target) {
  return f.auth.adopt(flowId, owner.accountId, caller, (tx, grant) => {
    tx.conn
      .prepare(
        "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) values (?,?,?,'n','h','oauth-mcp',0) on conflict do nothing",
      )
      .run(owner.accountId, entry.id, owner.accountId);
    return grant;
  });
}
async function connect(target: Target, method = target.entry.auth[0] as OAuthMethod) {
  const { flowId } = await f.auth.authorizeAccount(target, method, caller);
  expect(await read(flowId)).toMatchObject({ state: 'completed' });
  return { flowId, ...(await adopt(flowId, target)) };
}
const clients = () => f.t.db.conn.prepare('SELECT count(*) FROM mcp_oauth_clients').pluck().get();
const secrets = () => f.t.db.conn.prepare('SELECT count(*) FROM secrets').pluck().get();
const asked = () => new URL(f.browser.mock.calls.at(-1)?.[0] ?? '').searchParams;

it.each([
  [['client_secret_basic', 'client_secret_post'], 'basic'],
  [['client_secret_post'], 'post'],
])('L15 AC 8: a vendor that lists %j gives Koda a secret, shown in %s', async (methods, where) => {
  redirectFixture(issuer);
  f.as.data.methods = methods;
  const target = accountTarget('https://tools.test/mcp', issuer);
  await connect(target);
  f.t.clock.advance(3300000);
  await f.auth.headers(target);
  expect(f.as.data.refreshes).toBe(1);
  expect(f.as.data.secretIn).toEqual([where, where]);
  expect(f.as.data.registered).toMatchObject({
    token_endpoint_auth_method: 'client_secret_' + where,
  });
  const dump = JSON.stringify(f.t.db.conn.prepare('SELECT * FROM mcp_oauth_clients').all());
  expect(dump).not.toContain('synthetic-secret');
  // Another account of the same server shares the registration and its secret.
  await connect(accountTarget('https://tools.test/mcp', issuer));
  expect(f.as.data.registers).toBe(1);
  await f.auth.revokeAll();
  for (const id of f.t.db.conn
    .prepare('SELECT integration_account_id FROM mcp_oauth_grants')
    .pluck()
    .all())
    await f.auth.revoke({ accountId: String(id) });
  expect(clients()).toBe(0);
  expect(secrets()).toBe(0);
  expect(f.as.data.deletes).toBe(1);
});
it('L15 AC 45: connects with the tokens of the servers on Cloudflare and of Airtable', async () => {
  redirectFixture(issuer);
  const target = accountTarget('https://tools.test/mcp', issuer);
  f.as.data.token = {
    access_token: 'usr_1:grant_2:s3cret',
    token_type: 'Bearer ',
    refresh_token: null,
    scope: null,
    expires_in: null,
  };
  const { expiresAt, scope } = await connect(target);
  expect({ expiresAt, scope }).toEqual({ expiresAt: null, scope: '' });
  expect((await f.auth.headers(target)).get('authorization')).toBe('Bearer usr_1:grant_2:s3cret');
});
it('L15 AC 42: names the server as the vendor does, at every step', async () => {
  redirectFixture(issuer);
  const target = accountTarget('https://tools.test/mcp?tools=all', issuer);
  await connect(target);
  f.t.clock.advance(3300000);
  await f.auth.headers(target);
  expect(asked().get('resource')).toBe('https://tools.test/mcp');
  expect(f.as.data.resources).toEqual(['https://tools.test/mcp', 'https://tools.test/mcp']);
});
it('L15 AC 42: an API that is no MCP server gets no resource, which Microsoft refuses', async () => {
  redirectFixture(issuer);
  const target = accountTarget('https://tools.test/mcp', issuer);
  const method = {
    type: 'oauth-pkce' as const,
    clientId: 'fixture-app',
    issuer,
    authorizeUrl: issuer + '/authorize',
    tokenUrl: issuer + '/token',
    scopes: ['Files.Read.All', 'offline_access'],
  };
  target.entry.native = { apiHosts: ['tools.test'], tools: [] };
  target.entry.auth = [method];
  f.as.data.token = { scope: 'https://graph.microsoft.com/Files.Read.All' };
  const { scope } = await connect(target);
  f.t.clock.advance(3300000);
  await f.auth.headers(target);
  expect(asked().has('resource')).toBe(false);
  expect(f.as.data.resources).toEqual(['', '']);
  // The names that Koda checks its tools against, whatever the vendor calls them.
  expect(scope.split(' ')).toEqual(expect.arrayContaining(method.scopes));
});
it.each([
  [['client_secret_post'], 'post'],
  [['client_secret_post', 'client_secret_basic'], 'basic'],
])(
  'L16 AC 3: an own app of a vendor that lists %j shows its secret in %s',
  async (methods, where) => {
    redirectFixture(issuer);
    f.as.data.methods = methods;
    const target = accountTarget('https://tools.test/mcp', issuer);
    const method = {
      type: 'byo-oauth' as const,
      confidential: true,
      guideUrl: 'https://docs.test/setup',
      issuer,
      authorizeUrl: issuer + '/authorize',
      tokenUrl: issuer + '/token',
    };
    target.entry.auth = [method];
    const { api } = f.deps.secrets;
    const field = { name: 'clientSecret', kind: 'secret' as const, required: true, label: 'OAuth' };
    const form = await api.createForm(
      {
        purposeKey: 'mcp.auth_required',
        target: { kind: 'mcp' },
        fields: [{ ...field, secretKind: 'generic' }],
      },
      caller.principal,
    );
    const secretFormId = form.value.requestId;
    await api.submitForm(
      { requestId: secretFormId, values: { clientSecret: 'synthetic-secret-0' } },
      caller.principal,
    );
    const { flowId } = await f.auth.authorizeAccount(target, method, caller);
    await read(flowId, 'needs-client');
    await f.auth.provideAuthClient({ flowId, clientId: 'client-0', secretFormId }, caller);
    expect(await read(flowId)).toMatchObject({ state: 'completed' });
    expect(f.as.data.secretIn).toEqual([where]);
  },
);
it('L15 AC 12 and L15 AC 46: a vendor or a network that is away for a moment does not end the grant', async () => {
  redirectFixture(issuer);
  const target = accountTarget('https://tools.test/mcp', issuer);
  await connect(target);
  f.t.clock.advance(3300000);
  f.as.data.outages = [{ status: 503, body: null }];
  await expect(f.auth.headers(target)).rejects.toMatchObject({ code: 'net.unreachable' });
  vi.spyOn(f.deps.net, 'send').mockRejectedValueOnce(new KodaError('net.timeout'));
  await expect(f.auth.headers(target)).rejects.toMatchObject({ code: 'net.unreachable' });
  expect((await f.auth.headers(target)).get('authorization')).toBe('Bearer synthetic-access-1');
  f.t.clock.advance(3300000);
  f.as.data.outages = [{ status: 400, body: { error: 'invalid_grant' } }];
  await expect(f.auth.headers(target)).rejects.toMatchObject({ code: 'mcp.auth_required' });
  await expect(f.auth.headers(target)).rejects.toMatchObject({ code: 'mcp.auth_required' });
  expect(f.as.data.refreshes).toBe(1);
});
it('L15 AC 46: a registration for a free port lives as long as its grant', async () => {
  const { listen } = f.deps;
  f.auth = createMcpAuthorization({
    ...f.deps,
    listen: async (input) => ({ ...(await listen(input)), ephemeral: true }),
  });
  redirectFixture(issuer);
  const target = accountTarget('https://tools.test/mcp', issuer);
  await connect(target);
  expect(f.as.data.deletes).toBe(0);
  f.t.clock.advance(3300000);
  await f.auth.headers(target);
  expect(f.as.data.refreshes).toBe(1);
  await connect(accountTarget('https://tools.test/mcp', issuer));
  expect(f.as.data.registers).toBe(2);
  await f.auth.revoke(target.owner);
  expect(f.as.data.deletes).toBe(1);
});
it('L15 AC 8: an expired grant registers again, because the vendor may have dropped the client', async () => {
  redirectFixture(issuer);
  const target = accountTarget('https://tools.test/mcp', issuer);
  await connect(target);
  await connect(target);
  expect(f.as.data.registers).toBe(1);
  const sent = await f.auth.headers(target);
  expect(f.auth.checkChallenge(target, sent, 401)).toBe(true);
  await connect(target);
  expect(f.as.data.registers).toBe(2);
  expect(f.as.data.deletes).toBe(1);
  expect(clients()).toBe(1);
  expect(count()).toBe(1);
});
it('L15 AC 46: a flow says which step failed, and nothing of the vendor’s own words', async () => {
  const spy = redirectFixture(issuer);
  const send = spy.getMockImplementation();
  if (!send) throw new Error('fixture unavailable');
  const target = accountTarget('https://tools.test/mcp', issuer);
  async function last() {
    const { flowId } = await f.auth.authorize(target, caller);
    return read(flowId);
  }
  const failed = (code: string, reason: string) => ({
    state: 'failed',
    error: { code, message: { key: code, params: { reason } } },
  });
  f.as.data.outages = [
    { status: 400, body: { error: 'invalid_grant', error_description: 'private-fixture' } },
  ];
  const exchange = await last();
  expect(exchange).toMatchObject(failed('mcp.oauth_exchange_failed', 'invalid_grant'));
  expect(JSON.stringify(exchange)).not.toContain('private-fixture');
  spy.mockImplementation(async (request, policy) => {
    if (!request.url.endsWith('/register')) return send(request, policy);
    return Response.json({ error: 'invalid_client_metadata' }, { status: 400 });
  });
  expect(await last()).toMatchObject(
    failed('mcp.oauth_registration_failed', 'invalid_client_metadata'),
  );
  spy.mockImplementation(async (request, policy) => {
    if (request.url.endsWith('/token')) throw new KodaError('net.timeout');
    return send(request, policy);
  });
  expect(await last()).toMatchObject(failed('mcp.oauth_exchange_failed', 'timeout'));
  expect(secrets()).toBe(0);
});

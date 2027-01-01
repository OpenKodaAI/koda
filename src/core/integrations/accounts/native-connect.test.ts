import { it, expect } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { createIntegrationCatalogue } from '../catalogue';
import { READY_CONNECTORS } from '../catalogue/ready';
import { fixture as peer } from '../native/fixture';
import { fixture, run } from './fixture';
async function submit(id: string, values: Record<string, string>) {
  const api = f.deps.secrets.api;
  const {
    value: { requestId },
  } = await api.createForm(
    {
      purposeKey: 'integrations.connect',
      target: { kind: 'integration-connect', id },
      fields: Object.keys(values).map((name) => ({
        name,
        label: name,
        kind: 'secret',
        required: true,
        secretKind: 'api-key',
      })),
    },
    caller.principal,
  );
  await api.submitForm({ requestId, values }, caller.principal);
  return requestId;
}
it('L16 AC 32: a WhatsApp account keeps its number and app secret, and asks for them when they are missing', async () => {
  const { accounts, deps } = fixture();
  deps.catalogue = createIntegrationCatalogue({ ready: READY_CONNECTORS });
  const number = { id: '4915123', verified_name: 'Shop', display_phone_number: '+49 151 23' };
  const { native, requests } = peer(Array.from({ length: 6 }, () => Response.json(number)));
  deps.native = native;
  const fields = { token: 'synthetic-token', phoneNumberId: '4915123', appSecret: 'synthetic-app' };
  const start = async (mode: { kind: 'new' } | { kind: 'reconnect'; accountId: string }) =>
    run(accounts, {
      id: 'whatsapp',
      method: 'token',
      mode,
      input: { secretFormId: await submit('whatsapp', fields) },
    });
  const result = await start({ kind: 'new' });
  expect(result).toMatchObject({ state: 'completed' });
  if (result?.state !== 'completed') return;
  const { accountId } = result;
  expect((await accounts.nativeContext(accountId)).fields).toEqual(fields);

  f.t.db.write(({ conn }) =>
    conn
      .prepare(
        "update integration_connection_details set fields_json = json_remove(fields_json, '$.phoneNumberId', '$.appSecret')",
      )
      .run(),
  );
  const sent = requests.length;
  await expect(accounts.nativeContext(accountId)).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
  await accounts.checkAccount({ id: 'whatsapp', accountId }, caller);
  expect(accounts.account('whatsapp', accountId)).toMatchObject({
    status: 'expired',
    statusReason: { key: 'integrations.refresh_failed' },
  });
  expect(requests).toHaveLength(sent);

  expect(await start({ kind: 'reconnect', accountId })).toMatchObject({
    state: 'completed',
    accountId,
  });
  expect((await accounts.nativeContext(accountId)).fields).toEqual(fields);
  expect(accounts.account('whatsapp', accountId)).toMatchObject({ status: 'connected' });
});
const token = 'synthetic-token';
const secret = { clientId: 'fixture-app', clientSecret: 'synthetic-password' };
const shop = {
  shop: { id: 'gid://shopify/Shop/2', name: 'Example', myshopifyDomain: 'example.myshopify.com' },
  currentAppInstallation: { accessScopes: [{ handle: 'read_products' }] },
};
const grant = { access_token: 'temporary-grant', expires_in: 3600 };
const cases: [
  string,
  'token' | 'client-credentials' | 'authorize-token',
  Record<string, string>,
  unknown[],
][] = [
  ['shopify', 'token', { token }, [{ data: shop }]],
  ['shopify', 'client-credentials', secret, [grant, { data: shop }]],
  [
    'zoom',
    'client-credentials',
    { ...secret, accountId: 'fake-tenant' },
    [grant, { users: [{ id: 'user' }] }],
  ],
  [
    'bitbucket',
    'token',
    { token, email: 'a@example.invalid' },
    [{ uuid: 'bb', display_name: 'User' }],
  ],
  [
    'trello',
    'authorize-token',
    { token, apiKey: 'app-key' },
    [{ id: 'member', fullName: 'Trello', username: 'user' }],
  ],
];
it.each(cases)(
  'L16 AC 4, 27 persists %s %s through account storage and rejects shop drift',
  async (id, method, fields, replies) => {
    const { accounts, deps } = fixture();
    deps.catalogue = createIntegrationCatalogue({ delivery: 'm6' });
    const { native, requests } = peer([...replies, ...replies].map((v) => Response.json(v)));
    deps.native = native;
    const secretFormId = await submit(id, fields);
    const result = await run(accounts, {
      id,
      method,
      mode: { kind: 'new' },
      input: { secretFormId, ...(id === 'shopify' ? { account: 'example' } : {}) },
    });
    expect(result).toMatchObject({ state: 'completed' });
    if (result?.state !== 'completed') return;
    const ctx = await accounts.nativeContext(result.accountId);
    await native.test(ctx);
    expect(requests).toHaveLength(replies.length * 2);
    if (id === 'shopify') {
      expect(ctx.configuredOrigin).toEqual('https://example.myshopify.com');
      const changed = await run(accounts, {
        id,
        method,
        mode: { kind: 'reconnect', accountId: result.accountId },
        input: { secretFormId: await submit(id, fields), account: 'other' },
      });
      expect(changed).toMatchObject({
        state: 'failed',
        error: { code: 'integrations.account_mismatch' },
      });
      expect(requests).toHaveLength(replies.length * 2);
    }
  },
);

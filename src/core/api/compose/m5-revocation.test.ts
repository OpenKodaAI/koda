import { expect, it, onTestFinished, vi } from 'vitest';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { tempDir } from '../../kernel/testing';
import {
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import { notionDesktop } from './m5-notion-client';

it.each([true, false])(
  'L16 AC 12: failed OAuth removal retains only a vendor warning (reject=%s)',
  async (reject) => {
    const { account, vendor, client, db } = await notionDesktop();
    vendor.oauth.rejectRevoke = reject;
    await client.integrations.disconnectAccount(account);
    expect(vendor.oauth.revokes).toBe(2);
    for (const table of ['integration_accounts', 'mcp_oauth_grants', 'integration_activity'])
      expect(
        db
          .prepare('select count(*) from ' + table)
          .pluck()
          .get(),
      ).toBe(0);
    const { items } = await client.inbox.list({ filter: 'all', showRead: false });
    const warnings = items.filter(
      (item) => 'key' in item.title && item.title.key === 'inbox.revoke_failed',
    );
    expect(warnings).toHaveLength(reject ? 1 : 0);
    if (!reject) return;
    expect(warnings[0]).toMatchObject({
      kind: 'failed',
      href: '/integrations?integration=notion',
      title: { params: { integration: 'notion' } },
      body: { params: { url: 'https://developers.notion.com/guides/mcp/get-started-with-mcp' } },
    });
    for (const marker of [account.accountId, 'Archive', 'Reader'])
      expect(JSON.stringify(warnings)).not.toContain(marker);
  },
);

it('L16 AC 19 and L02 AC 14: a GitHub PAT leaves public manual instructions on a fresh boot', async () => {
  const data = tempDir();
  const home = tempDir();
  onTestFinished(data.cleanup);
  onTestFinished(home.cleanup);
  const token = makeCanary();
  function boot() {
    return openTestCore({}, data.path, {
      connections: {
        transport: {
          async checkOAuth() {
            throw new Error('unexpected OAuth');
          },
          async send(request) {
            if (
              request.url !== 'https://api.github.com/user' ||
              request.headers.get('authorization') !== 'Bearer ' + token
            )
              throw new Error('unexpected destination');
            return Response.json({ id: 1, login: 'private-handle' });
          },
        },
      },
      ports: {
        hostBridge: fakeHostBridge({
          'os.confirm': () => ({ confirmed: true }),
          'vault.anchorRead': () => ({ unsupported: true }),
        }),
        keyWrapper: testKeyWrapper(),
        osUser: fakeOsUser({ homeDir: home.path }),
      },
      storage: { osTmpDir: home.path, restart: { request() {} } },
    });
  }
  let t = boot();
  onTestFinished(() => t.close());
  t.core.markReady();
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  const id = 'github';
  const {
    value: { requestId },
  } = await client.secrets.createForm({
    purposeKey: 'integrations.connect',
    target: { kind: 'integration-connect', id },
    fields: [
      { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
    ],
  });
  await client.secrets.submitRequested({ requestId, value: token });
  const { value: flow } = await client.integrations.startConnect({
    id,
    method: 'token',
    mode: { kind: 'new' },
    input: { secretFormId: requestId },
  });
  let accountId: string | undefined;
  for await (const frame of await client.integrations.connectFlow(flow)) {
    if (frame.type === 'items')
      for (const event of frame.items) if (event.state === 'completed') accountId = event.accountId;
  }
  expect(accountId).toBeTypeOf('string');
  const { value } = await client.storage.wipe({ confirm: 'delete-all' });
  t.close();
  t = boot();
  const audit = t.core.db.conn
    .prepare("SELECT payload FROM events WHERE name='storage.wiped'")
    .pluck()
    .get();
  assertCanaryFreeSync({ markers: [token, 'private-handle'], payloads: [value, audit] });
  expect(JSON.parse(String(audit))).toEqual(value);
  expect(value.results).toContainEqual({
    step: 'integrations',
    target: accountId,
    ok: false,
    integrationId: id,
    errorKey: 'integrations.revoke_manually',
    revokeUrl: 'https://github.com/settings/tokens',
  });
});

it('L15 AC 13 and L16 AC 12: disconnect warns while a refreshed grant remains unconfirmed', async () => {
  const { client, vendor, account, clock, db } = await notionDesktop();
  const transport = vendor.connections.transport;
  const send = transport.send.bind(transport);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let refreshing = false;
  vi.spyOn(transport, 'send').mockImplementation(async (request, policy) => {
    if (new URL(request.url).pathname === '/token') {
      refreshing = true;
      await pending;
    }
    return send(request, policy);
  });
  const expiresAt = db
    .prepare('select expires_at from integration_accounts where id=?')
    .pluck()
    .get(account.accountId);
  try {
    clock.advance(Number(expiresAt) - clock.now() - 300000);
    await expect.poll(() => refreshing).toBe(true);
    await client.integrations.disconnectAccount(account);
    expect(vendor.oauth.revokes).toBe(2);
    vendor.oauth.rejectRevoke = true;
  } finally {
    release();
  }
  await expect.poll(() => vendor.oauth.revokes).toBe(4);
  const { items } = await client.inbox.list({ filter: 'all', showRead: false });
  const warnings = items.filter(
    (item) => 'key' in item.title && item.title.key === 'inbox.revoke_failed',
  );
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.href).toBe('/integrations?integration=notion');
  expect(JSON.stringify(warnings)).not.toContain(account.accountId);
});

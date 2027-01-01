import { expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { checked, identity, page } from '../../../../test/fixtures/mcp-oauth/notion';
import { POLL } from './m4-fixture';
import { brand as id, notionDesktop } from './m5-notion-client';

it('L16 AC 3, L16 AC 8 and L16 AC 16: a reviewed Notion workspace keeps one account and grant when added twice', async () => {
  const { integrations, account, agentId, vendor, db, connect } = await notionDesktop();
  const { accountId } = account;
  const grant = db
    .prepare('SELECT id FROM mcp_oauth_grants WHERE integration_account_id=?')
    .pluck();
  expect(
    db.prepare('SELECT external_id FROM integration_accounts WHERE id=?').pluck().get(accountId),
  ).toBe(identity.workspace.id);
  const first = grant.get(accountId);
  expect(first).toBeTypeOf('string');
  const drawer = async () => checked(await integrations.get({ id })).accounts;
  expect(await drawer()).toMatchObject([
    {
      id: accountId,
      name: identity.workspace.name,
      handle: identity.user.name,
      status: 'connected',
      isDefault: true,
      agentIds: [],
    },
  ]);
  const access = async (access: 'read' | 'off') =>
    checked(await integrations.setAgentAccess({ id, agentId, access, askFirst: true }));
  await access('read');
  expect(await drawer()).toMatchObject([{ agentIds: [agentId] }]);
  expect(await connect('add')).toMatchObject({
    accountId,
    notice: { key: 'integrations.account_exists' },
  });
  expect(await drawer()).toMatchObject([{ id: accountId, agentIds: [agentId] }]);
  expect(grant.all(accountId)).toEqual([expect.any(String)]);
  expect(grant.get(accountId)).not.toBe(first);
  expect(vendor.data.probes).toBe(2);
  expect(vendor.oauth.revokes).toBe(0);
  const activity = checked(await integrations.listActivity({ integrationId: id, accountId }));
  const connections = activity.items.filter(
    (item) => item.action.key === 'integration.activity.connected',
  );
  expect(connections).toMatchObject([
    { accountId, result: 'success' },
    { accountId, result: 'success' },
  ]);
  await access('off');
  expect(await drawer()).toMatchObject([{ agentIds: [] }]);
});

it('L13 AC 16: Notion without a fetch tool requires the separate API credential', async () => {
  const { knowledge, agentId, account, vendor, source, denied } = await notionDesktop({
    fetchAvailable: false,
  });
  expect(await source()).toMatchObject({ mode: 'api', needs: 'api-credential', accountIds: [] });
  await denied();
  const result = await knowledge
    .connect({
      agentId,
      brand: id,
      accountId: account.accountId,
      selection: [{ externalId: page.id, name: page.title }],
    })
    .catch(toKodaError);
  expect(checked(result)).toMatchObject({ code: 'knowledge.source_unavailable' });
  expect(vendor.data.fetches).toHaveLength(0);
});

it('L13 AC 16, L13 AC 17 and L16 AC 16: only enabled reviewed reads reach Notion, and incomplete updates retain the last good page', async () => {
  const { integrations, account, source, denied, index, vendor } = await notionDesktop();
  const scope = (enabled: boolean) =>
    integrations.setScopeEnabled({ id, scopeId: 'read_content', enabled });
  const available = { mode: 'mcp', connected: true, accountIds: [account.accountId] };
  expect(await source()).toMatchObject(available);
  await scope(false);
  await denied();
  await scope(true);
  expect(await source()).toMatchObject(available);
  const item = await index();
  const before = item.chunks();
  expect((await item.sync()).status).toBe('indexed');
  expect(item.chunks()).toEqual(before);
  const original = vendor.data.body;
  vendor.data.body = 'Revised coastal map';
  vendor.data.truncated = true;
  expect((await item.sync()).warnings).toContainEqual(
    expect.objectContaining({ key: 'knowledge.sync_failed' }),
  );
  expect(await item.text()).toContain(original);
  vendor.data.truncated = false;
  expect((await item.sync()).status).toBe('indexed');
  expect(await item.text()).toContain(vendor.data.body);
  expect(vendor.data.fetches).toEqual(Array(4).fill(page.id));
  expect(vendor.data.searches).toBe(1);
});

it('L13 AC 18: repeated 401 on a page sync expires one account and creates one inbox item', async () => {
  const { client, integrations, account, db, index, vendor, denied } = await notionDesktop();
  const item = await index();
  const before = item.chunks();
  const inbox = async () =>
    checked(await client.inbox.list({ filter: 'all', showRead: false })).items;
  const prior = new Set((await inbox()).map((i) => i.id));
  vendor.data.reject = true;
  expect(await item.sync()).toMatchObject({
    status: 'failed',
    error: { key: 'integrations.account_expired' },
    nextSyncAt: null,
  });
  expect(vendor.oauth.refreshes).toBe(1);
  expect(checked(await integrations.get({ id })).accounts).toMatchObject([
    { id: account.accountId, status: 'expired' },
  ]);
  expect(
    db.prepare("SELECT seq FROM events WHERE name='knowledge.index_failed'").all(),
  ).toHaveLength(1);
  expect((await inbox()).filter((i) => !prior.has(i.id))).toHaveLength(1);
  expect(item.chunks()).toEqual(before);
  await denied();
});

it('L13 AC 16 and L13 AC 29: disconnect during a read detaches the item until the same selection is restored', async () => {
  const { integrations, knowledge, account, agentId, connect, clock, index, vendor, denied } =
    await notionDesktop();
  const item = await index();
  const original = await item.text();
  let release!: () => void;
  vendor.data.pause = new Promise<void>((resolve) => {
    release = resolve;
  });
  vendor.data.body = 'Discard this response';
  try {
    clock.advance(500);
    await knowledge.syncNow({ id: item.id });
    await expect
      .poll(() => {
        clock.advance(0);
        return vendor.data.fetches.length;
      }, POLL)
      .toBe(2);
    await integrations.disconnectAccount(account);
  } finally {
    release();
  }
  expect(checked(await knowledge.get({ id: item.id }))).toMatchObject({
    needs: 'connect',
    nextSyncAt: null,
  });
  expect(vendor.oauth.revokes).toBe(2);
  expect(await item.text()).toBe(original);
  await denied();
  const replacement = await connect('new');
  expect(replacement.accountId).not.toBe(account.accountId);
  vendor.data.body = 'Reconnected map';
  const restored = checked(
    await knowledge.connect({
      agentId,
      brand: id,
      accountId: replacement.accountId,
      selection: [{ externalId: page.id, name: page.title }],
    }),
  );
  expect(restored.value.id).toBe(item.id);
  expect((await item.settled()).status).toBe('indexed');
  expect(await item.text()).toContain(vendor.data.body);
  expect(vendor.data.fetches).toEqual(Array(3).fill(page.id));
});

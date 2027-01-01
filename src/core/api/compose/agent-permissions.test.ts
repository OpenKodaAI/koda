import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import * as secrets from './secrets';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

let home: ReturnType<typeof tempDir>;
let data: ReturnType<typeof tempDir>;
let t: ReturnType<typeof openTestCore>;
beforeEach(() => {
  home = tempDir();
  data = tempDir();
});
afterEach(() => {
  vi.restoreAllMocks();
  t.close();
  data.cleanup();
  home.cleanup();
});

async function open(locked = false) {
  const builder = vi.spyOn(secrets, 'buildSecrets');
  t = openTestCore({}, data.path, {
    clockStart: Date.UTC(2026, 0, locked ? 2 : 1),
    ports: {
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  const vault = builder.mock.results[0]?.value?.vault;
  builder.mockRestore();
  if (!vault) throw new Error('Missing composed vault');
  const client = createInProcessClient(t.core);
  if (!locked) {
    await client.vault.setup({ method: 'passphrase', passphrase: 'agent test pass phrase' });
  }
  await vault.ready();
  expect(vault.state()).toBe(locked ? 'locked' : 'unlocked');
  return { client, vault, db: t.core.db };
}

it('L10 AC 30: a locked vault blocks wider permissions on duplicate and create but accepts defaults', async () => {
  const { client } = await open();
  const { providerId, modelId } = await connectFakeOllama(client, server.url);
  const form = tableForm(providerId, { modelId });
  const permissions = {
    mode: 'full-access' as const,
    canSendMessages: false,
    canSpendMoney: false,
    canDeleteFiles: false,
    canPublish: false,
    audience: 'only-me' as const,
  };
  const original = (await client.agents.create({ form: { ...form, permissions } })).value;
  expect(original.permissions.mode).toBe('full-access');
  t.close();
  const { client: locked, db } = await open(true);
  // Local provider health is per boot. Probe the fake again before validating the creation form.
  const connection = (await locked.providers.list({})).find((p) => p.id === providerId);
  const credentialId = connection?.credentials[0]?.id;
  if (!credentialId) throw new Error('Missing local credential');
  expect((await locked.providers.test({ credentialId })).value.ok).toBe(true);
  const ids = () => db.conn.prepare('select id from agents order by id').pluck().all();
  const before = ids();
  await expect(locked.agents.duplicate({ id: original.id })).rejects.toMatchObject({
    code: 'vault.locked',
  });
  expect(ids()).toEqual(before);
  const defaults = { ...form, name: 'Nova' };
  const send = { ...permissions, mode: 'ask' as const, canSendMessages: true };
  await expect(
    locked.agents.create({ form: { ...defaults, permissions: send } }),
  ).rejects.toMatchObject({ code: 'vault.locked' });
  expect(ids()).toEqual(before);
  const { id } = (await locked.agents.create({ form: defaults })).value;
  expect(
    db.conn.prepare('select perm_mode, perm_send, perm_mac from agents where id=?').get(id),
  ).toEqual({ perm_mode: 'ask', perm_send: 0, perm_mac: 'unsigned' });
});

it('L10 AC 30: a competing covered write invalidates the first permission update and a retry signs it', async () => {
  const { client, vault, db } = await open();
  const { providerId, modelId } = await connectFakeOllama(client, server.url);
  const agent = (await client.agents.create({ form: tableForm(providerId, { modelId }) })).value;
  const read = () =>
    db.conn
      .prepare<[string], { rev: number; perm_mode: string; perm_mac: string }>(
        'select rev, perm_mode, perm_mac from agents where id=?',
      )
      .get(agent.id);
  const before = read();
  expect(before?.perm_mac).toMatch(/^vk_/);
  const prepare = vault.prepareCovered.bind(vault);
  const prepared = vi.spyOn(vault, 'prepareCovered').mockImplementationOnce(async (changes) => {
    const ticket = await prepare(changes);
    // L03 §5.14 releases an unused ticket after five seconds. The other owner can now commit.
    const competing = client.settings.set({ key: 'guardrails.auditRetentionDays', value: 30 });
    t.clock.advance(5_000);
    await competing;
    return ticket;
  });
  const sign = vi.spyOn(vault, 'rowMac');
  const promote = () =>
    client.agents.update({
      id: agent.id,
      rev: agent.rev,
      patch: { permissions: { mode: 'full-access' } },
    });
  await expect(promote()).rejects.toMatchObject({ code: 'db.conflict' });
  expect(read()).toEqual(before);
  expect((await client.settings.all({})).workspace['guardrails.auditRetentionDays']).toBe(30);
  sign.mockClear();
  expect((await promote()).value.permissions.mode).toBe('full-access');
  expect(prepared).toHaveBeenLastCalledWith([{ table: 'agents', key: agent.id, op: 'update' }]);
  expect(sign.mock.calls.some(([table, key]) => table === 'agents' && key === agent.id)).toBe(true);
  expect(read()).toMatchObject({ rev: agent.rev + 1, perm_mode: 'full-access' });
  expect(read()?.perm_mac).toMatch(/^vk_/);
  expect(read()?.perm_mac).not.toEqual(before?.perm_mac);
});

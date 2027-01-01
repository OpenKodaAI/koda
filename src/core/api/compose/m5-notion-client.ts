import { expect, onTestFinished } from 'vitest';
import type { IntegrationConnectEvent } from '@koda/contracts/entities/connection-flows';
import { toKodaError } from '@koda/contracts/errors';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { checked, notionVendor, page, resource } from '../../../../test/fixtures/mcp-oauth/notion';
import { tempDir } from '../../kernel/testing';
import { KodaError } from '../../kernel';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import { POLL } from './m4-fixture';

export const brand = 'notion';
export async function notionDesktop({ fetchAvailable = true } = {}) {
  const vendor = await notionVendor(fetchAvailable);
  onTestFinished(() => vendor.close());
  const provider = await startVisionProvider();
  onTestFinished(() => provider.close());
  const home = tempDir('notion-home-');
  const data = tempDir('notion-data-');
  onTestFinished(home.cleanup);
  onTestFinished(data.cleanup);
  const t = openTestCore({ flavour: 'desktop' }, data.path, {
    connections: vendor.connections,
    storage: { osTmpDir: home.path },
    ports: {
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: provider.url },
    },
  });
  const { core, clock } = t;
  const db = core.db.conn;
  onTestFinished(async () => {
    try {
      await core.drain('quit', POLL.timeout);
    } finally {
      t.close();
      checked([t.sink.records, provider.requests], [data.path, home.path]);
    }
  });
  core.markReady();
  core.recordClient('connected', {
    clientId: 'in-process',
    kind: 'desktop',
    principal: 'local-desktop',
  });
  const client = createInProcessClient(core);
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  const { integrations, knowledge } = client;
  async function connect(kind: 'new' | 'add') {
    const { value } = checked(
      await integrations.startConnect({ id: brand, method: 'oauth-mcp', mode: { kind } }),
    );
    const events: IntegrationConnectEvent[] = [];
    for await (const frame of await integrations.connectFlow(value)) {
      checked(frame);
      if (frame.type !== 'items') continue;
      events.push(...frame.items);
      if (events.some((e) => e.state === 'needs-name' || e.state === 'needs-client')) {
        await integrations.cancelConnect(value);
        break;
      }
    }
    const last = events.at(-1);
    expect(last).toMatchObject({ state: 'completed' });
    if (last?.state !== 'completed') throw new KodaError('integrations.method_unavailable');
    expect(events).toContainEqual({ state: 'probing-identity' });
    expect(vendor.oauth.resources.at(-1)).toBe(resource);
    return last;
  }
  const { accountId, tools } = await connect('new');
  expect(vendor.data.probes).toBe(1);
  expect(tools).toContainEqual(
    expect.objectContaining({ name: 'notion-search', state: 'approved' }),
  );
  expect(tools?.find((tool) => tool.name === 'notion-fetch')?.state).toBe(
    fetchAvailable ? 'approved' : undefined,
  );
  const account = { id: brand, accountId };
  const model = await connectFakeOllama(client, provider.url);
  const form = tableForm(model.providerId, { modelId: model.modelId });
  const { value: agent } = await client.agents.create({ form });
  const agentId = agent.id;
  const source = async () =>
    checked(await knowledge.sources({})).find((row) => row.brand === brand);
  const browse = () => knowledge.sourceBrowse({ brand, accountId });
  async function denied() {
    const before = vendor.data.searches;
    expect((await source())?.accountIds).not.toContain(accountId);
    expect(checked(await browse().catch(toKodaError))).toMatchObject({
      code: 'knowledge.source_unavailable',
    });
    expect(vendor.data.searches).toBe(before);
  }
  async function settled(id: string) {
    await expect
      .poll(async () => {
        clock.advance(0);
        const item = await knowledge.get({ id });
        return !item.syncing && item.status !== 'indexing';
      }, POLL)
      .toBe(true);
    return checked(await knowledge.get({ id }));
  }
  async function index() {
    const { entries } = checked(await browse());
    expect(entries).toEqual([{ externalId: page.id, name: page.title, kind: 'page' }]);
    const {
      value: { id },
    } = checked(
      await knowledge.connect({
        brand,
        accountId,
        agentId,
        selection: entries.map(({ name, externalId }) => ({ name, externalId })),
      }),
    );
    expect((await settled(id)).status).toBe('indexed');
    expect(vendor.data.fetches).toEqual([page.id]);
    const chunks = () =>
      db.prepare('SELECT id FROM knowledge_chunks WHERE item_id=? ORDER BY id').pluck().all(id);
    const text = async () => {
      const ids = chunks();
      expect(ids).toHaveLength(1);
      return checked(await knowledge.chunk({ itemId: id, chunk: Number(ids[0]) })).text;
    };
    expect(await text()).toContain(vendor.data.body);
    async function sync() {
      clock.advance(500);
      await knowledge.syncNow({ id });
      return settled(id);
    }
    return { id, chunks, text, sync, settled: () => settled(id) };
  }
  return {
    client,
    integrations,
    knowledge,
    db,
    clock,
    account,
    agentId,
    vendor,
    source,
    denied,
    connect,
    index,
  };
}

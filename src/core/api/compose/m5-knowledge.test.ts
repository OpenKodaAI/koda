import { PassThrough } from 'node:stream';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';
import { expect, it, vi, onTestFinished } from 'vitest';
import { createMcpDialer } from '../../mcp';
import { realClock } from '../../kernel';
import { knowledgeDesktop, local } from './m5-knowledge-fixture';
import { chunks, settled } from './m4-knowledge-fixture';

const brand = 'notion';
const page = { id: 'first', title: 'Postal atlas' };
const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});
async function notion() {
  let body = 'Atlas of the western coast';
  const stdin = new PassThrough(),
    stdout = new PassThrough();
  const service = new McpServer({ name: 'fixture', version: '1' });
  service.registerTool(
    'notion-search',
    {
      inputSchema: z.strictObject({
        query: z.string(),
        filters: z.strictObject({ created_time: z.strictObject({ start_date: z.iso.date() }) }),
      }),
    },
    async () => text({ results: [page] }),
  );
  service.registerTool(
    'notion-fetch',
    { inputSchema: z.strictObject({ id: z.string() }) },
    async ({ id }) => text({ id, text: body }),
  );
  await service.connect(new StdioServerTransport(stdin, stdout));
  onTestFinished(() => service.close());
  const peer = await createMcpDialer({
    clock: realClock,
    version: 'test',
    transport: { send: vi.fn() },
    headers: vi.fn(),
    refresh: vi.fn(),
    checkChallenge: vi.fn(),
    stepUp: vi.fn(),
  }).connect(
    {
      serverId: 'mcp_fixture',
      name: 'fixture',
      scope: { kind: 'workspace' },
      configHash: 'a'.repeat(64),
      callTimeoutMs: 5000,
      concurrency: 1,
    },
    {
      transport: 'stdio',
      child: {
        processId: 'prc_test',
        pid: 1,
        stdin,
        stdout,
        stderr: null,
        exited: new Promise(() => {}),
        kill: vi.fn(),
        stop: vi.fn(),
      },
    },
    new AbortController().signal,
  );
  onTestFinished(() => peer.close());
  return {
    peer,
    edit() {
      body = 'Edited atlas';
    },
  };
}

it('L13 AC 16, L13 AC 17 and L13 AC 29: the selected MCP account browses, indexes, refreshes and detaches through the desktop service', async () => {
  const { t, agentId, k, add, state, callInternal } = await knowledgeDesktop();
  const { peer, edit } = await notion();
  const missing = add(brand, ['notion-search']);
  const listing = (await peer.client.listTools()).tools;
  const accountId = add(
    brand,
    listing.map((tool) => tool.name),
  );
  const schema = JSON.stringify(listing.find((tool) => tool.name === 'notion-search')?.inputSchema);
  t.db.prepare("update mcp_tools set input_schema_json=? where name='notion-search'").run(schema);
  callInternal.mockImplementation(({ tool, args }) =>
    peer.client.callTool({ name: tool, arguments: args }),
  );
  expect((await k.sources({})).find((x) => x.brand === brand)).toMatchObject({
    mode: 'mcp',
    accountIds: [accountId],
  });
  await expect(k.sourceBrowse({ brand, accountId: missing })).rejects.toMatchObject({
    code: 'knowledge.source_unavailable',
  });
  const { entries } = await k.sourceBrowse({ brand, accountId });
  expect(entries).toEqual([{ externalId: page.id, name: page.title, kind: 'page' }]);
  const {
    value: { id },
  } = await k.connect({
    agentId,
    brand,
    accountId,
    selection: entries.map(({ name, externalId }) => ({ name, externalId })),
  });
  expect((await settled(t, id)).status).toBe('indexed');
  const original = chunks(t, id);
  expect(original).toHaveLength(1);
  t.clock.advance(500);
  await k.syncNow({ id });
  await settled(t, id);
  expect(chunks(t, id)).toEqual(original);
  edit();
  t.clock.advance(500);
  await k.syncNow({ id });
  await settled(t, id);
  const current = chunks(t, id);
  expect((await k.chunk({ itemId: id, chunk: Number(current[0]) })).text).toContain('Edited');
  expect(callInternal).toHaveBeenCalledTimes(4);
  for (const [request] of callInternal.mock.calls)
    expect(request).toEqual({
      integrationAccountId: accountId,
      purpose: 'knowledge',
      tool: expect.any(String),
      args: expect.any(Object),
      signal: expect.any(AbortSignal),
    });
  await state.accounts.disconnectAccount({ id: brand, accountId }, local);
  expect(await k.get({ id })).toMatchObject({ needs: 'connect', nextSyncAt: null });
  expect(chunks(t, id)).toEqual(current);
  const replacement = add();
  const restored = await k.connect({
    agentId,
    brand,
    accountId: replacement,
    selection: [{ externalId: page.id, name: page.title }],
  });
  expect(restored.value.id).toBe(id);
  expect((await settled(t, id)).status).toBe('indexed');
  expect(callInternal.mock.calls.at(-1)?.[0]).toMatchObject({ integrationAccountId: replacement });
});
it('L13 AC 16: disabled, stale and raised definitions cannot dispatch even through an existing account', async () => {
  const { k, t, add, callInternal } = await knowledgeDesktop();
  const accountId = add();
  for (const patch of [
    'user_enabled=0',
    "user_enabled=1,state='changed'",
    "state='approved',risk_json='[\"write\"]'",
    "risk_json='[]',annotations_json='{}'",
  ]) {
    t.db.exec('update mcp_tools set ' + patch);
    expect((await k.sources({})).find((x) => x.brand === brand)).toMatchObject({
      mode: 'api',
      needs: 'api-credential',
    });
  }
  expect(callInternal).not.toHaveBeenCalled();
  t.db.exec("update integration_accounts set status='expired'");
  expect((await k.sources({})).find((x) => x.brand === brand)?.accountIds).not.toContain(accountId);
});

it('L13 AC 18: a rejected account interrupts the selected page fetch and notifies once', async () => {
  const { t, k, state, add, callInternal, agentId, notify } = await knowledgeDesktop();
  const accountId = add();
  const other = add();
  callInternal.mockImplementation(
    async ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('fixture cancelled')), {
          once: true,
        });
      }),
  );
  const {
    value: { id },
  } = await k.connect({
    agentId,
    brand,
    accountId,
    selection: [{ externalId: page.id, name: page.title }],
  });
  await expect
    .poll(() => {
      t.clock.advance(0);
      return callInternal.mock.calls.length;
    })
    .toBe(1);
  for (let n = 0; n < 2; n++) await state.accounts.checkAccount({ id: brand, accountId }, local);
  expect(callInternal.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  expect(await k.get({ id })).toMatchObject({
    status: 'failed',
    error: { key: 'integrations.account_expired' },
    nextSyncAt: null,
  });
  expect(notify).toHaveBeenCalledTimes(1);
  expect((await k.sources({})).find((x) => x.brand === brand)?.accountIds).toEqual([other]);
});
it('L13 AC 16: Confluence accepts only the approved CQL and content pair and rejects unsafe page identifiers', async () => {
  const { t, k, agentId, add, callInternal } = await knowledgeDesktop();
  const brand = 'confluence';
  const accountId = add(brand, ['searchConfluence', 'getConfluenceContent']);
  callInternal.mockResolvedValueOnce(text({ results: [page] })).mockResolvedValueOnce({
    content: [],
    structuredContent: {
      id: page.id,
      body: { storage: { value: '<p>History of the first railway</p>' } },
    },
  });
  await expect(
    k.sourceBrowse({ brand, accountId, parentId: 'https://elsewhere.invalid' }),
  ).rejects.toMatchObject({ code: 'knowledge.source_unavailable' });
  expect((await k.sourceBrowse({ brand, accountId })).entries).toHaveLength(1);
  const {
    value: { id },
  } = await k.connect({
    agentId,
    brand,
    accountId,
    selection: [{ externalId: page.id, name: page.title }],
  });
  expect((await settled(t, id)).status).toBe('indexed');
  expect(callInternal.mock.calls.map(([c]) => [c.tool, c.args])).toEqual([
    ['searchConfluence', { cql: 'type = page' }],
    ['getConfluenceContent', { contentId: page.id }],
  ]);
});
it('L13 AC 16: a tool error, reflected vault value or unrecognized result cannot enter browse output', async () => {
  const { k, state, add, callInternal } = await knowledgeDesktop();
  const accountId = add();
  const marker = state.k.ids.ulid();
  state.secrets.redactor.prime('fixture', [marker]);
  await expect(k.sourceBrowse({ brand, accountId, parentId: marker })).rejects.toBeDefined();
  expect(callInternal).not.toHaveBeenCalled();
  for (const response of [
    { isError: true, ...text({ results: [page] }) },
    text({ results: [{ ...page, title: marker }] }),
    text({ data: [page] }),
  ]) {
    callInternal.mockResolvedValueOnce(response);
    await expect(k.sourceBrowse({ brand, accountId })).rejects.toMatchObject({
      code: 'knowledge.source_unavailable',
    });
  }
});

it('L13 AC 16: a server warning or continuation cannot masquerade as a complete page list', async () => {
  const { k, add, callInternal } = await knowledgeDesktop();
  const accountId = add();
  for (const report of [{ notices: ['ignored filter'] }, { has_more: true }, { truncated: true }]) {
    callInternal.mockResolvedValueOnce(text({ results: [], ...report }));
    await expect(k.sourceBrowse({ brand, accountId })).rejects.toMatchObject({
      code: 'knowledge.truncated',
    });
  }
});

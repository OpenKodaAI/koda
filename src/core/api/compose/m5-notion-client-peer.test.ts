import { expect, it, onTestFinished } from 'vitest';
import { f, caller, read } from '../../../../test/fixtures/mcp-oauth/harness';
import {
  checked,
  identity,
  notionVendor,
  page,
  resource,
} from '../../../../test/fixtures/mcp-oauth/notion';
import { createIntegrationCatalogue } from '../../integrations';
import { createMcpAuthorization, createMcpDialer } from '../../mcp';
import { KodaError } from '../../kernel';

it('L16 AC 16 and L13 AC 16: an offline catalogue grant opens the identity, search and fetch peer before adoption', async () => {
  const vendor = await notionVendor();
  onTestFinished(() => vendor.close());
  const { transport, listen, openExternal } = vendor.connections;
  const entry = createIntegrationCatalogue().get('notion');
  const method = entry.auth.find((item) => item.type === 'oauth-mcp');
  if (!method || method.type !== 'oauth-mcp')
    throw new KodaError('integrations.method_unavailable');
  const accountId = f.t.ids.next('acc');
  await f.auth.close();
  f.auth = createMcpAuthorization({ ...f.deps, net: transport, listen, openExternal });
  const { flowId } = await f.auth.authorizeAccount(
    { resource, entry, owner: { accountId } },
    method,
    caller,
  );
  expect(checked(await read(flowId))).toMatchObject({ state: 'completed' });
  expect(vendor.oauth.resources).toEqual([resource]);
  const headers = f.auth.pendingHeaders(flowId, resource, caller);
  const denied = () => {
    throw new KodaError('mcp.auth_required');
  };
  const peer = await createMcpDialer({
    transport,
    clock: f.t.clock,
    version: 'test',
    headers: denied,
    refresh: denied,
    checkChallenge: f.auth.checkChallenge,
    stepUp: denied,
  }).connect(
    {
      serverId: f.serverId,
      name: 'notion',
      accountId,
      scope: { kind: 'workspace' },
      configHash: 'a'.repeat(64),
      callTimeoutMs: 5000,
      concurrency: 1,
    },
    { transport: 'http', url: resource, headers, oauth: false },
    new AbortController().signal,
  );
  try {
    const { tools } = checked(await peer.client.listTools());
    expect(tools.map((t) => t.name).sort()).toEqual([
      'notion-fetch',
      'notion-get-self',
      'notion-search',
    ]);
    async function call(name: string, args: Record<string, string>, value: object) {
      const response = checked(await peer.client.callTool({ name, arguments: args }));
      expect(response.content).toEqual([{ type: 'text', text: JSON.stringify(value) }]);
    }
    await call('notion-get-self', {}, identity);
    await call('notion-search', { query: '' }, { results: [page] });
    await call(
      'notion-fetch',
      { id: page.id },
      { id: page.id, text: vendor.data.body, truncated: false },
    );
  } finally {
    await peer.close();
    await f.auth.discard(flowId, caller);
  }
});

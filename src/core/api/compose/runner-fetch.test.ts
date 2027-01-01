import { terminalRun } from './testing-run';
import { it, expect } from 'vitest';
import {
  defaultRoutes,
  startFakeProviderServer,
  startConnectProxy,
  startTlsUpstream,
  TEST_TLS,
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

it('L08 §5.10: web_fetch gives only guarded article bytes to the isolated converter', async ({
  onTestFinished,
  signal,
}) => {
  const requests: string[] = [];
  const page = await startTlsUpstream((req, res) => {
    requests.push(req.url ?? '');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    const prose =
      '<p>People read this article about a quiet river and the landscape that surrounds it.</p>'.repeat(
        20,
      );
    res.end(
      '<html><body><nav><a href="/other">Navigation menu</a></nav><main><article>' +
        prose +
        '</article></main><script src="/script"></script></body></html>',
    );
  });
  const proxy = await startConnectProxy('tunnel', page.port);
  const server = await startFakeProviderServer([...defaultRoutes]);
  const home = tempDir('fetch-home-');
  const t = openTestCore({}, undefined, {
    ports: {
      network: {
        testProviderBase: server.url,
        testPreviewCa: TEST_TLS.cert,
        resolver: () => Promise.resolve(['93.184.216.34']),
        proxy: { httpsProxy: proxy.url },
      },
      osUser: fakeOsUser({ homeDir: home.path }),
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
    },
  });
  onTestFinished(async () => {
    t.close();
    home.cleanup();
    await server.close();
    await proxy.close();
    await page.close();
  });
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  const { providerId, modelId } = await connectFakeOllama(client, server.url);
  const url = 'https://' + TEST_TLS.host + '/story';
  await client.test.fakeModel.load({
    connectionId: providerId,
    script: {
      turns: [
        { stream: [{ toolCall: { name: 'web_fetch', args: { url } } }] },
        { stream: [{ text: 'Read' }] },
      ],
    },
  });
  const agent = (await client.agents.create({ form: tableForm(providerId, { modelId }) })).value;
  const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  const { runId } = (
    await client.sessions.send({
      conversationId: dm.id,
      text: 'Read ' + url,
      uploadIds: [],
      delivery: 'queue',
    })
  ).value;
  t.clock.advance(0);
  const db = t.core.db.conn;
  expect(await terminalRun(t.core, runId, signal)).toBe('completed');
  expect(requests).toEqual(['/story']);
  expect(proxy.connects).toContain('93.184.216.34:443');
  const result = db
    .prepare(
      "select result_preview from tool_calls where run_id=? and tool_name='web_fetch' and status='done'",
    )
    .pluck()
    .get(runId);
  expect(result).toContain('quiet river');
  expect(result).not.toContain('Navigation menu');
  expect(db.prepare('select state from session_taint').pluck().get()).toBe('tainted');
});

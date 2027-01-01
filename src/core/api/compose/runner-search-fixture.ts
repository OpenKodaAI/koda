import { terminalRun } from './testing-run';
import { randomUUID } from 'node:crypto';
import { expect, onTestFinished } from 'vitest';
import {
  anthropicSearchReply,
  searchFrames,
  searchServer,
} from '../../../../test/fixtures/anthropic-search';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { tempDir } from '../../kernel/testing';
import {
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  withoutComputerUse,
  testKeyWrapper,
} from '../testing';
import { BOOT_STABLE_AFTER_MS } from './types';

const { slug, reply } = searchFrames;
export const fallback = 'claude-sonnet-4-6';
export interface RequestBody {
  stream?: boolean;
  model?: string;
  tools?: { name: string }[];
  messages?: unknown[];
}
export async function searchFixture(
  signal: AbortSignal,
  supported = true,
  route?: Parameters<typeof searchServer>[2],
) {
  const server = await searchServer(fallback, supported, route);
  const home = tempDir('search-home-');
  const data = tempDir('search-data-');
  const boot = (clockStart?: number) =>
    openTestCore({}, data.path, {
      ...(clockStart === undefined ? {} : { clockStart }),
      ports: {
        network: { testProviderBase: server.url },
        osUser: fakeOsUser({ homeDir: home.path }),
        hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
        keyWrapper: testKeyWrapper(),
      },
    });
  let t = boot();
  const { passphrase } = t;
  onTestFinished(async () => {
    t.close();
    data.cleanup();
    home.cleanup();
    await server.close();
  });
  let client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase });
  await withoutComputerUse(client);
  const conn = (await client.providers.list({})).find((p) => p.brand === 'anthropic');
  if (!conn) throw new Error('missing catalogue connection');
  const request = (
    await client.secrets.createForm({
      purposeKey: 'providers.connection.title',
      fields: [
        { name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
      target: { kind: 'provider-credential' },
    })
  ).value.requestId;
  await client.secrets.submitRequested({ requestId: request, value: randomUUID() });
  const cred = (
    await client.providers.addCredential({
      connectionId: conn.id,
      kind: 'api-key',
      label: 'Loopback',
      secretFormId: request,
    })
  ).value;
  expect((await client.providers.test({ credentialId: cred.id })).value.ok).toBe(true);
  await client.providers.syncModels({ connectionId: conn.id });
  await client.settings.set({ key: 'providers.maxRetries', value: 0 });
  const modelId = conn.id + ':' + slug;
  const fallbackModelId = conn.id + ':' + fallback;
  const agent = (await client.agents.create({ form: tableForm(conn.id, { modelId }) })).value;
  const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  let db = t.core.db.conn;
  async function restart() {
    t.clock.advance(BOOT_STABLE_AFTER_MS + 1_000);
    const next = t.clock.now() + 1_000;
    await t.core.drain('quit', 15_000);
    t.close();
    t = boot(next);
    client = createInProcessClient(t.core);
    db = t.core.db.conn;
    await client.vault.unlock({ passphrase });
  }
  async function send(search = false, text = 'Find a paper') {
    const before = server.requests.length;
    if (!route)
      server.script('POST', '/v1/messages', search ? anthropicSearchReply() : reply([], 0));
    const { runId } = (
      await client.sessions.send({
        conversationId: dm.id,
        text,
        uploadIds: [],
        delivery: 'queue',
      })
    ).value;
    t.clock.advance(0);
    expect(await terminalRun(t.core, runId, signal)).toBe('completed');
    const body = server.requests
      .slice(before)
      .filter((r) => r.path === '/v1/messages')
      .map((r) => JSON.parse(r.body) as RequestBody)
      .findLast((body) => body.stream);
    if (!body) throw new Error('Missing streamed model request');
    return { runId, body };
  }
  async function useFallback() {
    await client.providers.setModelEnabled({ modelId: fallbackModelId, enabled: true });
    await client.agents.update({
      id: agent.id,
      rev: agent.rev,
      patch: { fallbackModelId, fallbackAllowCrossing: true },
    });
    server.script('POST', '/v1/messages', {
      status: 402,
      json: { error: { message: 'Insufficient credits' } },
    });
  }
  function window(id: string, limit = 16384) {
    t.core.db.write(({ conn }) => {
      conn
        .prepare(
          "update models set profile_json=json_set(profile_json,'$.contextWindow',?,'$.maxInput',?) where id=?",
        )
        .run(limit, limit, id);
    });
  }
  return {
    get db() {
      return db;
    },
    send,
    restart,
    get client() {
      return client;
    },
    agent,
    useFallback,
    server,
    dm,
    fallbackModelId,
    modelId,
    get clock() {
      return t.clock;
    },
    providerConnectionId: conn.id,
    window,
  };
}

import { agentForm } from './real-core';
import { expect } from 'vitest';
import type { ContractBackend } from './transport';
import { toKodaError, type KodaErrorCode } from '@koda/contracts/errors';

const suffix = '01JM0CK00000000000000000ZZ';
const draft = {
  name: 'local-review',
  transport: 'http',
  url: 'https://server.invalid/mcp',
  scope: { kind: 'workspace' },
} as const;

export async function refusal(action: Promise<unknown>, ...codes: KodaErrorCode[]) {
  const code = await action.then(
    () => undefined,
    (error: unknown) => toKodaError(error).code,
  );
  expect(codes).toContain(code);
}

export async function first<T>(stream: Promise<AsyncIterable<T>>) {
  const iterator = (await stream)[Symbol.asyncIterator]();
  try {
    const item = await iterator.next();
    if (item.done) throw new Error('Stream ended without a frame');
    return item.value;
  } finally {
    await iterator.return?.();
  }
}

export async function serverCases({ client: { mcp, feed } }: ContractBackend) {
  expect((await mcp.listServers({})).items).toHaveLength(0);
  const preflight = await mcp.testDraft({
    draft: {
      name: 'local-process',
      transport: 'stdio',
      scope: { kind: 'workspace' },
      launch: { kind: 'binary', command: process.execPath },
    },
  });
  expect(preflight.value).toMatchObject({ needsConsent: true });
  const stale = await mcp.testDraft({ draft, confirmedHash: '0'.repeat(64) });
  expect(stale.value).toMatchObject({ ok: false, error: { code: 'mcp.hash_stale' }, logTail: [] });
  const created = await mcp.createServer(draft);
  const { id, configHash } = created.value;
  expect(created.value).toMatchObject({ enabled: false, attention: 'consent' });
  expect(await mcp.getServer({ id })).toMatchObject({ id, name: draft.name });
  expect((await mcp.listServers({ limit: 1 })).items.map((row) => row.id)).toEqual([id]);
  await refusal(mcp.start({ id }), 'mcp.consent_required');
  await refusal(mcp.consent({ id, configHash: '0'.repeat(64) }), 'mcp.hash_stale');
  const receipt = await mcp.consent({ id, configHash });
  expect(receipt.changeSeq).toBeGreaterThan(created.changeSeq);
  const item = await first(feed.changes({ after: created.changeSeq, topics: ['mcp'] }));
  expect(item).toMatchObject({
    type: 'items',
    items: expect.arrayContaining([expect.objectContaining({ topic: 'mcp', entityId: id })]),
  });
  expect((await mcp.listTools({ serverId: id })).tools).toEqual([]);
  expect((await mcp.setEnabled({ id, enabled: false })).value.enabled).toBe(false);
  expect((await mcp.stop({ id })).value.status).toBe('stopped');
  const changed = await mcp.updateServer({ id, patch: { url: 'https://other.invalid/mcp' } });
  expect(changed.value.configHash).not.toEqual(configHash);
  expect(changed.value.attention).toBe('consent');
  await refusal(mcp.consent({ id, configHash }), 'mcp.hash_stale');
  const local = await mcp
    .updateServer({
      id,
      patch: {
        transport: 'stdio',
        launch: { kind: 'binary', command: process.execPath },
        cwd: process.cwd(),
        args: [{ secret: true }],
      },
    })
    .catch(() => null);
  expect(local?.value).toMatchObject({ transport: 'stdio', attention: 'consent', enabled: false });
  const missing = await mcp.getServer({ id });
  expect(missing.config.url).toBeUndefined();
  expect(missing.config).toMatchObject({ missingArgs: [0], secretArgs: [0] });
  await refusal(mcp.consent({ id, configHash: missing.configHash }), 'secret.not_found');
  await mcp.updateServer({ id, expectedConfigHash: missing.configHash, patch: { cwd: null } });
  await refusal(
    mcp.updateServer({ id, expectedConfigHash: missing.configHash, patch: draft }),
    'mcp.hash_stale',
  );
  const reset = await mcp.getServer({ id });
  expect(reset.config.cwd).toBeUndefined();
  expect(reset.config.missingArgs).toEqual([0]);
  await mcp.updateServer({ id, patch: draft });
  const remote = await mcp.getServer({ id });
  expect(remote.config.launch).toBeUndefined();
  expect(remote.config).toMatchObject({ transport: 'http', url: draft.url, args: [] });
  await mcp.removeServer({ id });
  await refusal(mcp.getServer({ id }), 'mcp.not_found');
}

export async function unavailableServer({ client: { mcp }, name }: ContractBackend) {
  const id = 'mcp_' + suffix,
    serverId = id,
    flowId = 'unknown-flow';
  expect(await mcp.scanImports({})).toBeInstanceOf(Array);
  expect(await mcp.listRuntimes({})).toBeInstanceOf(Array);
  await refusal(mcp.previewTools({ id }), 'mcp.not_found');
  await refusal(mcp.setEnabled({ id, enabled: true }), 'mcp.not_found');
  await refusal(mcp.stop({ id }), 'mcp.not_found');
  await refusal(mcp.restart({ id }), 'mcp.not_found');
  await refusal(mcp.listTools({ serverId }), 'mcp.not_found');
  await refusal(mcp.listResources({ serverId }), 'mcp.not_found');
  await refusal(mcp.listPrompts({ serverId }), 'mcp.not_found');
  await refusal(mcp.readResource({ serverId, uri: 'fixture://readme' }), 'mcp.not_found');
  await refusal(mcp.getPrompt({ serverId, name: 'summary', args: {} }), 'mcp.not_found');
  await refusal(
    mcp.reviewTools({ serverId, toolsHash: '0'.repeat(64), approve: [], reject: [] }),
    'mcp.not_found',
  );
  await refusal(mcp.setToolEnabled({ serverId, name: 'echo', enabled: false }), 'mcp.not_found');
  await refusal(mcp.startAuth({ serverId }), 'mcp.not_found');
  await refusal(mcp.cancelAuth({ flowId }), 'mcp.oauth_flow_not_found');
  await refusal(mcp.confirmAuthIssuer({ flowId }), 'mcp.oauth_flow_not_found');
  await refusal(mcp.provideAuthClient({ flowId, clientId: 'public' }), 'mcp.oauth_flow_not_found');
  await refusal(first(mcp.authFlow({ flowId })), 'mcp.oauth_flow_not_found');
  await refusal(first(mcp.logs({ serverId })), 'mcp.not_found');
  await refusal(
    mcp.respondElicitation({ id: 'eli_' + suffix, action: 'decline' }),
    'mcp.elicitation_expired',
  );
  expect(await mcp.appAvailable({ frameToken: 'unknown' })).toEqual({ available: false });
  await refusal(
    mcp.appToolCall({ frameToken: 'unknown', tool: 'echo', args: {} }),
    'mcp.app_disabled',
  );
  if (name === 'real') {
    await refusal(
      mcp.applyImport({ candidates: [{ id: 'missing', include: true, importSecrets: false }] }),
      'mcp.import_parse_failed',
    );

    await refusal(mcp.searchRegistry({ query: 'fixture' }), 'mcp.registry_unreachable');
    const { value } = await mcp.installRuntime({ kind: 'uv' });
    const stream = await mcp.runtimeJob(value);
    const frames = [];
    for await (const frame of stream) frames.push(frame);
    expect(frames).toContainEqual(
      expect.objectContaining({
        type: 'items',
        items: expect.arrayContaining([
          expect.objectContaining({
            done: true,
            error: expect.objectContaining({ code: 'mcp.runtime_download_failed' }),
          }),
        ]),
      }),
    );
    expect(frames.at(-1)).toMatchObject({ type: 'end' });
    await mcp.removeRuntime({ kind: 'uv' });
  }
}

export async function stagedResource(
  { client, model }: ContractBackend,
  serverId: string,
  uri: string,
  text: string,
) {
  if (!model) throw new Error('Expected team model');
  const { value: agent } = await client.agents.create({ form: agentForm(model, 'ask') });
  const {
    value: { id: conversationId },
  } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const before = await client.messages.list({ conversationId });
  const { sessionId } = before.asOf;
  const { value } = await client.mcp.readResource({ serverId, uri, sessionId });
  expect(value.upload).toMatchObject({ mime: 'text/plain', sizeBytes: Buffer.byteLength(text) });
  const upload = value.upload;
  if (!upload) throw new Error('Missing pending upload');
  expect(value).toEqual({ upload, blobId: upload.blobId, mimeType: upload.mime });
  const blob = await client.blobs.read({
    blobId: upload.blobId,
    offset: 0,
    length: upload.sizeBytes,
  });
  expect(Buffer.from(blob.bytes, 'base64').toString()).toBe(text);
  await client.uploads.cancel({ uploadId: upload.uploadId });
  await refusal(
    client.mcp.readResource({ serverId, uri, sessionId: `ses_${suffix}` }),
    'rpc.forbidden',
  );
  expect((await client.messages.list({ conversationId })).items).toEqual(before.items);
}
export async function mockServer(backend: ContractBackend) {
  const { mcp } = backend.client;
  const {
    value: { id },
  } = await mcp.createServer(draft);
  const serverId = id;
  await mcp.consent({ id, configHash: (await mcp.getServer({ id })).configHash });
  const {
    value: { toolsHash, tools },
  } = await mcp.previewTools({ id });
  await refusal(mcp.setEnabled({ id, enabled: true }), 'mcp.hash_stale');
  await mcp.setEnabled({ id, enabled: true, toolsHash });
  await mcp.start({ id });
  const list = await mcp.listTools({ serverId });
  expect(list.tools.map((t) => t.name)).toEqual(tools.map((t) => t.name));
  expect(list.tools.every((t) => t.state === 'approved')).toBe(true);
  const tool = list.tools[0];
  if (!tool) throw new Error('No fixture tool');
  await mcp.setToolEnabled({ serverId, name: tool.name, enabled: false });
  const current = await mcp.listTools({ serverId });
  await mcp.reviewTools({
    serverId,
    toolsHash: current.toolsHash,
    approve: [],
    reject: [tool.name],
  });
  const [resource] = (await mcp.listResources({ serverId })).items;
  const [prompt] = await mcp.listPrompts({ serverId });
  if (!resource || !prompt) throw new Error('No fixture resource or prompt');
  await stagedResource(backend, serverId, resource.uri, 'Fixture document');
  expect((await mcp.readResource({ serverId, uri: resource.uri })).value.mimeType).toBe(
    resource.mimeType,
  );
  expect(
    (await mcp.getPrompt({ serverId, name: prompt.name, args: {} })).value.messages.length,
  ).toBeGreaterThan(0);
  await mcp.restart({ id });
  expect(await first(mcp.logs({ serverId }))).toMatchObject({ type: 'items' });
  await mcp.stop({ id });
  const [candidate] = await mcp.scanImports({});
  if (!candidate) throw new Error('Missing import fixture');
  expect(
    (
      await mcp.applyImport({
        candidates: [{ id: candidate.id, include: true, importSecrets: false }],
      })
    ).value[0]?.enabled,
  ).toBe(false);
  expect((await mcp.searchRegistry({ query: '' })).items.length).toBeGreaterThan(0);
  const {
    value: { jobId },
  } = await mcp.installRuntime({ kind: 'uv' });
  expect(await first(mcp.runtimeJob({ jobId }))).toMatchObject({ type: 'items' });
  await mcp.removeRuntime({ kind: 'uv' });
  const oauth = (await mcp.createServer({ ...draft, name: 'oauth', authKind: 'oauth' })).value;
  await mcp.consent({ id: oauth.id, configHash: oauth.configHash });
  const {
    value: { flowId },
  } = await mcp.startAuth({ serverId: oauth.id });
  expect(await first(mcp.authFlow({ flowId }))).toMatchObject({ type: 'items' });
  await mcp.confirmAuthIssuer({ flowId });
  await mcp.provideAuthClient({ flowId, clientId: 'public' });
  const second = await mcp.startAuth({ serverId: oauth.id });
  await mcp.cancelAuth(second.value);
}

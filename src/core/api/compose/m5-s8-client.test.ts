import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { tableForm } from '../../../../test/fixtures/agent-validation-table';
import { marker, writeS8Import } from '../../../../test/fixtures/mcp-launch/s8';
import { assertLedger, programsOf } from '../../../../test/invariants';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import { POLL, turn } from './m4-fixture';
import { mcpStoragePaths } from './m5-storage-paths';
import { terminalRun } from './testing-run';

const name = 'mcp__sample__inspect';

async function open(hasConfig = true) {
  const server = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => server.close());
  const home = tempDir('s8-');
  onTestFinished(home.cleanup);
  const storage = { osTmpDir: home.path };
  const t = openTestCore({}, undefined, {
    storage,
    guards: { scopes: { scopesOf: () => ['read', 'manage', 'chat'] } },
    ports: {
      runtime: { platform: process.platform, node: process.versions.node },
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  const { core } = t;
  const client = createInProcessClient(core);
  const gone = programsOf([home.path, t.dataDir]);
  onTestFinished(async () => {
    // I1 and I8 of L28 §5.7. The Core of the test scans for canaries when it closes.
    try {
      await assertLedger(client, core.db.conn);
      await core.drain('quit', 15_000);
    } finally {
      t.close();
    }
    await gone();
  });
  core.markReady();
  core.recordClient('connected', {
    clientId: 'in-process',
    kind: 'desktop',
    principal: 'local-desktop',
  });
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  const model = await connectFakeOllama(client, server.url);
  const form = tableForm(model.providerId, {
    modelId: model.modelId,
    permissions: {
      mode: 'ask',
      canSendMessages: true,
      canSpendMoney: false,
      canDeleteFiles: true,
      canPublish: false,
      audience: 'only-me',
    },
  });
  const { value: agent } = await client.agents.create({ form });
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const { root } = mcpStoragePaths({
    config: core.config,
    ports: core.ports,
    overrides: { storage },
  });
  if (hasConfig) await writeS8Import(join(root, 'test-home'));
  const children = () =>
    core.db.conn.prepare("SELECT ended_at FROM processes WHERE owner='mcp'").all();
  async function run(text: string, expected?: string, toolName = name) {
    const connectionId = model.providerId;
    const final = turn([{ text: 'Done.' }]);
    const turns = expected ? [turn([{ toolCall: { name: toolName, args: {} } }]), final] : [final];
    await client.test.fakeModel.load({ connectionId, script: { turns } });
    const {
      value: { runId },
    } = await client.sessions.send({
      conversationId: dm.id,
      text,
      uploadIds: [],
      delivery: 'queue',
    });
    if (expected) {
      const pending = async () =>
        (await client.approvals.list({ state: 'pending' })).items.find((a) => a.runId === runId);
      await expect.poll(pending, POLL).toBeDefined();
      const approval = await pending();
      if (!approval) throw new Error('Missing MCP approval');
      await client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    }
    expect(await terminalRun(core, runId, AbortSignal.timeout(POLL.timeout))).toBe('completed');
    const { calls } = await client.test.fakeModel.calls({ connectionId });
    const first = calls[0] as { tools?: { name: string }[] } | undefined;
    const offered = first?.tools?.map((t) => t.name);
    expect(offered).toContain('read_file');
    expect(offered?.includes(toolName)).toBe(!!expected);
    expect(JSON.stringify(calls)).not.toContain(marker);
    if (expected) expect(JSON.stringify(calls.at(-1))).toContain(expected);
  }
  return { client, children, run, core, home: join(root, 'test-home') };
}

type Fixture = Awaited<ReturnType<typeof open>>;

async function enableImport({ client: { mcp }, children }: Fixture) {
  const scan = await mcp.scanImports({});
  expect(scan).toMatchObject([{ name: 'sample', flags: ['has-secrets'] }]);
  expect(JSON.stringify(scan)).not.toContain(marker);
  const {
    value: [s],
  } = await mcp.applyImport({
    candidates: scan.map(({ id }) => ({ id, include: true, importSecrets: true })),
  });
  if (!s) throw new Error('Missing imported server');
  expect(s).toMatchObject({ enabled: false, origin: 'import', attention: 'consent' });
  const { id, configHash } = s;
  expect(await mcp.previewTools({ id }).catch(toKodaError)).toMatchObject({
    code: 'mcp.consent_required',
  });
  await mcp.consent({ id, configHash });
  expect(children()).toEqual([]);
  const { value: preview } = await mcp.previewTools({ id });
  expect(preview.tools).toMatchObject([
    { name: 'inspect', exposedName: name, description: 'First revision' },
  ]);
  const enable = (toolsHash: string) => mcp.setEnabled({ id, enabled: true, toolsHash });
  expect(await enable('0'.repeat(64)).catch(toKodaError)).toMatchObject({ code: 'mcp.hash_stale' });
  expect((await enable(preview.toolsHash)).value.enabled).toBe(true);
  return { id, preview };
}

it('L28 S8, L15 AC 5: withdraws a live stdio tool from model requests until reapproval', async () => {
  const fixture = await open();
  const { client, children, run, core } = fixture;
  const { mcp } = client;
  expect(children()).toEqual([]);
  const remote = createInProcessClient(core, 'device:dev_01JF0000000000000000000000');
  expect(await remote.mcp.scanImports({}).catch(toKodaError)).toMatchObject({
    code: 'rpc.forbidden',
  });
  const { id, preview } = await enableImport(fixture);
  const description = async () => (await client.tools.get({ name })).description;
  const first = await description();
  const next = await description();
  for (const value of [first, next]) {
    expect(value).toMatch(
      /^<untrusted_content id="([a-f0-9]{16})" [^>]+>\nFirst revision\n<\/untrusted_content id="\1">$/,
    );
  }
  expect(first).not.toEqual(next);
  await run('Check the sample', 'observed first');
  for (const hasConfig of [false, true]) {
    // Even an identical import candidate in another profile carries no desktop consent.
    const separate = await open(hasConfig);
    const servers = separate.client.mcp;
    expect(await servers.scanImports({})).toHaveLength(hasConfig ? 1 : 0);
    expect((await servers.listServers({})).items).toEqual([]);
    await expect(servers.getServer({ id })).rejects.toMatchObject({ code: 'mcp.not_found' });
    await expect(separate.client.tools.get({ name })).rejects.toMatchObject({
      code: 'tool.not_found',
    });
    await separate.run('List available tools');
    expect(separate.children()).toEqual([]);
  }
  const list = () => mcp.listTools({ serverId: id });
  await expect.poll(async () => (await list()).tools[0]?.state, POLL).toBe('changed');
  const changed = await list();
  expect(changed.tools).toMatchObject([
    { description: 'Second revision', changedFields: ['description'] },
  ]);
  expect(
    core.db.conn
      .prepare("SELECT seq FROM events WHERE name='mcp.tools_changed' AND entity_id=?")
      .all(id),
  ).toHaveLength(1);
  expect(
    core.db.conn
      .prepare('SELECT id FROM inbox_items WHERE needs_you_key=? AND read_at IS NULL')
      .all('mcp-review:' + id),
  ).toHaveLength(1);
  const approve = (toolsHash: string) =>
    mcp.reviewTools({ serverId: id, toolsHash, approve: ['inspect'], reject: [] });
  expect(await approve(preview.toolsHash).catch(toKodaError)).toMatchObject({
    code: 'mcp.hash_stale',
  });
  await run('Wait for review');
  expect((await approve(changed.toolsHash)).value.tools).toMatchObject([{ state: 'approved' }]);
  await run('Check again', 'observed second');
  expect(children()).toMatchObject([{ ended_at: null }]);
  await mcp.stop({ id });
  expect(children()).toMatchObject([{ ended_at: expect.any(Number) }]);
  const stream = await mcp.logs({ serverId: id, after: 0 });
  try {
    const frame = await stream.next();
    expect(JSON.stringify(frame.value)).toContain('s8-ready');
    expect(JSON.stringify(frame.value)).not.toContain(marker);
  } finally {
    await stream.return?.();
  }
});

it('L15 §5.5: renaming a reviewed SDK server moves its active tool and releases the alias on removal', async () => {
  const fixture = await open();
  const { client, run } = fixture;
  const { mcp, tools } = client;
  const { id } = await enableImport(fixture);
  const first = await tools.get({ name });
  const { value } = await mcp.updateServer({ id, patch: { name: 'alternate' } });
  expect(value.enabled).toBe(true);
  const renamed = 'mcp__alternate__inspect';
  const absent = { code: 'tool.not_found' };
  await expect(tools.get({ name })).rejects.toMatchObject(absent);
  const active = await tools.get({ name: renamed });
  expect(active.originRef).toEqual(first.originRef);
  expect(active.enabled).toEqual(first.enabled);
  await run('Read with revised server name', 'observed first', renamed);
  await mcp.removeServer({ id });
  await expect(tools.get({ name: renamed })).rejects.toMatchObject(absent);
  const refs = fixture.core.db.conn.prepare(
    "SELECT name FROM tool_definitions WHERE origin='mcp' AND origin_ref=?",
  );
  expect(refs.all(id)).toEqual([]);
});

it('L15 AC 37: a dropped private field is identifiable without exposing its value', async () => {
  const t = await open(false);
  await mkdir(t.home, { recursive: true });
  const m = t.client.mcp;
  const config = {
    mcpServers: {
      sample: { command: process.execPath, args: ['first', 'second'] },
      endpoint: { url: 'https://example.test/?key=fixture' },
    },
  };
  await writeFile(join(t.home, '.claude.json'), JSON.stringify(config));
  const candidates = (await m.scanImports({})).map((row) => ({
    id: row.id,
    include: true,
    importSecrets: false,
    ...(row.name === 'sample' ? { secretArgs: [1] } : {}),
  }));
  const { value } = await m.applyImport({ candidates });
  expect(value).toHaveLength(2);
  const details = await Promise.all(value.map(({ id }) => m.getServer({ id })));
  expect(details.find((s) => s.name === 'sample')?.config).toMatchObject({
    missingArgs: [1],
    secretArgs: [1],
  });
  expect(details.find((s) => s.name === 'endpoint')?.config).toMatchObject({
    missingUrl: true,
    secretUrl: true,
  });
});

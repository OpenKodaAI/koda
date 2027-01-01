import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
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
import { POLL, turn } from './m4-fixture';
import { terminalRun } from './testing-run';

const inspect = 'mcp__widget__inspect';
const save = 'mcp__widget__save';
const approved = 'https://allowed.test';
const resourceUri = 'ui://widget/panel';
const html = Buffer.from('<main>SDK widget</main>').toString('base64');

async function open() {
  const provider = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => provider.close());
  const home = tempDir('s8-app-');
  onTestFinished(home.cleanup);
  const t = openTestCore({ flavour: 'desktop' }, undefined, {
    storage: { osTmpDir: home.path },
    guards: { scopes: { scopesOf: () => ['read', 'chat'] } },
    ports: {
      runtime: { platform: process.platform, node: process.versions.node },
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: provider.url },
    },
  });
  const { core, clock } = t;
  onTestFinished(async () => {
    try {
      await core.drain('quit', POLL.timeout);
    } finally {
      t.close();
    }
  });
  core.markReady();
  for (const clientId of ['in-process', 'other']) {
    core.recordClient('connected', { clientId, kind: 'desktop', principal: 'local-desktop' });
  }
  const client = createInProcessClient(core);
  const device = createInProcessClient(core, 'device:dev_01JF0000000000000000000000', 'paired');
  await client.vault.setup({ method: 'passphrase', passphrase: t.passphrase });
  // The isolated Core must still evaluate execute approvals on hosts without a sandbox.
  await client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  const model = await connectFakeOllama(client, provider.url);
  const form = tableForm(model.providerId, {
    modelId: model.modelId,
    permissions: {
      mode: 'ask',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
    },
  });
  const { value: agent } = await client.agents.create({ form });
  const { value: dm } = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const { mcp, approvals } = client;
  const {
    value: { id, configHash },
  } = await mcp.createServer({
    name: 'widget',
    transport: 'stdio',
    scope: { kind: 'workspace' },
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/s8-app.mjs')],
    cwd: home.path,
    appOrigins: [approved, 'https://undeclared.test'],
  });
  await mcp.consent({ id, configHash });
  const { value: preview } = await mcp.previewTools({ id });
  expect(preview.tools).toMatchObject([
    { name: 'inspect', exposedName: inspect },
    { name: 'save', exposedName: save },
  ]);
  await mcp.setEnabled({ id, enabled: true, toolsHash: preview.toolsHash });

  async function pending(runId: string, toolName: string) {
    const find = async () =>
      (await approvals.list({ state: 'pending', kind: 'tool' })).items.find(
        (a) => a.runId === runId && a.toolName === toolName,
      );
    await expect.poll(find, POLL).toBeDefined();
    const approval = await find();
    if (!approval) throw new Error('Missing widget approval');
    expect(approval.agentId).toBe(agent.id);
    return approval;
  }

  const allow = (approvalId: string) => approvals.answer({ approvalId, answer: 'allow-once' });
  const trace = () => readFile(join(home.path, 'widget.trace'), 'utf8');
  async function run() {
    const connectionId = model.providerId;
    const conversationId = dm.id;
    const turns = [turn([{ toolCall: { name: inspect, args: {} } }]), turn([{ text: 'Done.' }])];
    await client.test.fakeModel.load({ connectionId, script: { turns } });
    const {
      value: { runId },
    } = await client.sessions.send({
      conversationId,
      text: 'Show the widget',
      uploadIds: [],
      delivery: 'queue',
    });
    const prompt = await pending(runId, inspect);
    await allow(prompt.id);
    expect(await terminalRun(core, runId, AbortSignal.timeout(POLL.timeout))).toBe('completed');
    const { calls } = await client.test.fakeModel.calls({ connectionId });
    expect(calls[0]?.['tools']).toContainEqual(expect.objectContaining({ name: inspect }));
    expect(calls[0]?.['tools']).not.toContainEqual(expect.objectContaining({ name: save }));
    expect(JSON.stringify(calls.at(-1))).toContain('Widget fallback');
    expect(JSON.stringify(calls)).not.toContain('SDK widget');
    const { items } = await client.messages.list({ conversationId });
    const blocks = items.flatMap((item) => item.blocks);
    return { runId, blocks, stepId: prompt.stepId };
  }
  return { core, clock, client, device, id, run, trace, pending, allow };
}

it('L15 AC 18: default Labs returns tool text and a notice without reading the SDK resource', async () => {
  const t = await open();
  const { blocks } = await t.run();
  expect(blocks).toContainEqual({ type: 'text', markdown: 'mcp.app_available_off' });
  expect(blocks.some((b) => b.type === 'mcp-app')).toBe(false);
  expect(await t.trace()).toBe('inspect\n');
});

it('L15 AC 17 / L15 AC 18: binds a live SDK widget to its window, device and tainted approvals', async () => {
  const t = await open();
  const { client, device, core, id, clock } = t;
  await client.settings.set({ key: 'labs.mcpApps', value: true });
  const { blocks, runId, stepId } = await t.run();
  const app = blocks.find((b) => b.type === 'mcp-app');
  if (!app?.toolCallId) throw new Error('Missing widget binding');
  expect(app).toMatchObject({
    serverId: id,
    resourceUri,
    toolCallId: stepId,
    connectDomains: [approved],
  });
  expect(await t.trace()).toBe('inspect\nread\n');
  const frameToken = app.toolCallId + ':' + app.frameBlobId;
  const available = () => client.mcp.appAvailable({ frameToken });
  expect(await available()).toEqual({ available: true });
  expect(await device.mcp.appAvailable({ frameToken })).toEqual({ available: true });
  expect(await client.mcp.appAvailable({ frameToken: 'other:' + app.frameBlobId })).toEqual({
    available: false,
  });
  const register = (mcpResource: string) =>
    client.frames.register({ kind: 'mcp-app', mcpResource });
  expect(await register(resourceUri).catch(toKodaError)).toMatchObject({ code: 'rpc.forbidden' });
  const registerWindow = async () => new URL((await register(frameToken)).value.url).hostname;
  const first = await registerWindow();
  const second = await registerWindow();
  expect(first).not.toBe(second);
  const resolve = (clientId: string, action = 'mount') =>
    core.hostCall('frames.resolve', { id: first, clientId, action });
  expect(await resolve('other')).toBeNull();
  expect(await resolve('in-process')).toEqual({
    kind: 'mcp-app',
    connectDomains: [approved],
    data: html,
  });
  const read = () => device.blobs.read({ blobId: app.frameBlobId, offset: 0, length: 1024 });
  expect((await read()).bytes).toBe(html);

  const gesture = (digit: string) => clock.now() + ':' + digit.repeat(32);
  const call = { frameToken, tool: 'save', args: {} };
  const invoke = (input: typeof call & { gestureToken?: string }) =>
    device.mcp.appToolCall(input).catch(toKodaError);
  expect(await invoke(call)).toMatchObject({ code: 'mcp.app_gesture_required' });
  expect(
    await invoke({
      ...call,
      frameToken: runId + ':' + app.frameBlobId,
      gestureToken: gesture('a'),
    }),
  ).toMatchObject({ code: 'mcp.app_disabled' });
  expect(await invoke({ ...call, tool: 'inspect', gestureToken: gesture('b') })).toMatchObject({
    code: 'mcp.app_tool_foreign',
  });
  const expired = { ...call, gestureToken: gesture('f') };
  clock.advance(5001);
  expect(await invoke(expired)).toMatchObject({ code: 'mcp.app_gesture_required' });
  const valid = { ...call, gestureToken: gesture('c') };
  const saving = invoke(valid);
  const pending = await t.pending(runId, save);
  expect(pending.blocking).toBe(false);
  expect(pending.reasonCodes).toContain('tainted_sensitive');
  expect(await t.trace()).toBe('inspect\nread\n');
  await t.allow(pending.id);
  expect(await saving).toMatchObject({
    value: { content: [{ type: 'text', text: expect.stringContaining('Saved widget') }] },
  });
  expect(await invoke(valid)).toMatchObject({ code: 'mcp.app_gesture_required' });

  const waiting = client.mcp
    .appToolCall({ ...call, gestureToken: gesture('d') })
    .catch(toKodaError);
  const stale = await t.pending(runId, save);
  await client.mcp.stop({ id });
  expect(await available()).toEqual({ available: false });
  expect(await device.mcp.appAvailable({ frameToken })).toEqual({ available: false });
  expect(await waiting).toMatchObject({ code: 'mcp.app_disabled' });
  expect(await client.approvals.get({ approvalId: stale.id })).toMatchObject({
    state: 'cancelled',
  });
  expect(await t.allow(stale.id).catch(toKodaError)).toMatchObject({
    code: 'approval.already_resolved',
  });
  expect(await invoke({ ...call, gestureToken: gesture('e') })).toMatchObject({
    code: 'mcp.app_disabled',
  });
  expect(await resolve('in-process', 'touch')).toBeNull();
  expect(await core.hostCall('frames.resolve', { id: second, clientId: 'in-process' })).toBeNull();
  expect(await read().catch(toKodaError)).toMatchObject({ code: 'blob.forbidden' });
  expect(await t.trace()).toBe('inspect\nread\nsave\n');
});

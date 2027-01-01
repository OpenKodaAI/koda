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

const name = 'mcp__booking__ask';
const values = { 'shipping address': 'Ferry Wharf', 'passenger name': 'River Guest' };

async function ask(scenario: 'form' | 'sensitive' | 'blocked' | 'url', chat = false) {
  const provider = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => provider.close());
  const home = tempDir('s8-elicit-');
  onTestFinished(home.cleanup);
  const hostBridge = fakeHostBridge({
    'vault.anchorRead': () => ({ unsupported: true }),
    'os.openExternal': () => ({ ok: true }),
  });
  const t = openTestCore({ flavour: 'desktop' }, undefined, {
    storage: { osTmpDir: home.path },
    guards: { scopes: { scopesOf: () => (chat ? ['read', 'chat'] : ['read']) } },
    ports: {
      runtime: { platform: process.platform, node: process.versions.node },
      hostBridge,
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
  core.recordClient('connected', {
    clientId: 'in-process',
    kind: 'desktop',
    principal: 'local-desktop',
  });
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
  const { value: server } = await mcp.createServer({
    name: 'booking',
    transport: 'stdio',
    scope: { kind: 'agent', id: agent.id },
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/s8-elicitation.mjs'), scenario],
    cwd: home.path,
    // Exercise the elicitation deadline before the independent tool deadline.
    callTimeoutMs: 11 * 60_000,
  });
  const id = server.id;
  await mcp.consent({ id, configHash: server.configHash });
  const { value: preview } = await mcp.previewTools({ id });
  await mcp.setEnabled({ id, enabled: true, toolsHash: preview.toolsHash });
  const connectionId = model.providerId;
  const conversationId = dm.id;
  const turns = [turn([{ toolCall: { name, args: {} } }]), turn([{ text: 'Done.' }])];
  await client.test.fakeModel.load({ connectionId, script: { turns } });
  const {
    value: { runId },
  } = await client.sessions.send({
    conversationId,
    text: 'Review booking',
    uploadIds: [],
    delivery: 'queue',
  });
  const pending = async () =>
    (await approvals.list({ state: 'pending', kind: 'tool' })).items.find((a) => a.runId === runId);
  await expect.poll(pending, POLL).toBeDefined();
  const approval = await pending();
  if (!approval) throw new Error('Missing booking approval');
  expect(approval).toMatchObject({ agentId: agent.id, toolName: name });
  await approvals.answer({ approvalId: approval.id, answer: 'allow-once' });

  const state = async () => (await client.runs.get({ id: runId })).state;
  const messages = () => client.messages.list({ conversationId });
  const questions = async () =>
    (await messages()).items
      .flatMap((item) => item.blocks)
      .filter((b) => b.type === 'form' || b.type === 'decision')
      .filter((b) => b.id !== approval.id);
  const opened = () => hostBridge.calls.filter((c) => c.method === 'os.openExternal');
  const audit = () =>
    core.db.conn
      .prepare('select * from mcp_elicitations where run_id=? and server_id=?')
      .all(runId, id);
  async function waiting() {
    await expect.poll(state, POLL).toBe('waiting_input');
    const blocks = await questions();
    expect(blocks).toHaveLength(1);
    const block = blocks[0];
    if (!block) throw new Error('Missing elicitation block');
    expect(audit()).toMatchObject([{ id: block.id, state: 'pending' }]);
    return block;
  }
  async function finish(action: string, result = 'Booking acknowledged') {
    expect(await terminalRun(core, runId, AbortSignal.timeout(POLL.timeout))).toBe('completed');
    // Expiry can finish the run before the peer records the SDK response.
    await expect
      .poll(() => readFile(join(home.path, 'booking.trace'), 'utf8'), POLL)
      .toBe(action + '\n');
    const { calls } = await client.test.fakeModel.calls({ connectionId });
    expect(calls[0]?.['tools']).toContainEqual(expect.objectContaining({ name }));
    expect(JSON.stringify(calls.at(-1))).toContain(result);
    const events = core.db.conn.prepare('select payload from session_events').all();
    const observed = JSON.stringify([calls, events, audit(), await messages()]);
    for (const marker of [...Object.values(values), 'Untrusted booking question', '/verify-trip'])
      expect(observed).not.toContain(marker);
  }
  async function otherAgent() {
    const { value: other } = await client.agents.create({ form: { ...form, name: 'Other agent' } });
    const { value: conversation } = await client.conversations.create({
      kind: 'dm',
      agentIds: [other.id],
    });
    await client.test.fakeModel.load({
      connectionId,
      script: { turns: [turn([{ text: 'Ready.' }])] },
    });
    const { value } = await client.sessions.send({
      conversationId: conversation.id,
      text: 'Check available tools',
      uploadIds: [],
      delivery: 'queue',
    });
    expect(await terminalRun(core, value.runId, AbortSignal.timeout(POLL.timeout))).toBe(
      'completed',
    );
    const { calls } = await client.test.fakeModel.calls({ connectionId });
    const tools = calls.at(-1)?.['tools'];
    expect(tools).toContainEqual(expect.objectContaining({ name: 'read_file' }));
    expect(tools).not.toContainEqual(expect.objectContaining({ name }));
  }
  return { core, mcp, clock, device, state, waiting, finish, questions, opened, audit, otherAgent };
}

it('L15 AC 16: a scoped SDK form accepts one validated answer and resumes without retaining it', async () => {
  const t = await ask('form');
  const block = await t.waiting();
  expect(block).toMatchObject({
    type: 'form',
    fields: [
      { id: 'shipping address', required: true },
      { id: 'passenger name', required: true },
    ],
  });
  const input = { id: block.id, action: 'accept' as const, values };
  expect(await t.device.mcp.respondElicitation(input).catch(toKodaError)).toMatchObject({
    code: 'rpc.forbidden',
  });
  const foreign = createInProcessClient(t.core, 'agent:agt_01JF0000000000000000000000', 'foreign');
  expect(await foreign.mcp.respondElicitation(input).catch(toKodaError)).toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(await t.mcp.respondElicitation({ ...input, values: {} }).catch(toKodaError)).toMatchObject(
    { code: 'rpc.invalid_input' },
  );
  expect(await t.state()).toBe('waiting_input');
  expect(await t.mcp.respondElicitation(input)).toMatchObject({ value: { ok: true } });
  expect(await t.mcp.respondElicitation(input).catch(toKodaError)).toMatchObject({
    code: 'mcp.elicitation_expired',
  });
  await t.finish('accept');
  expect(t.audit()).toMatchObject([{ state: 'accepted' }]);
  expect(await t.questions()).toMatchObject([{ submitted: true }]);
  await t.otherAgent();
});

it.each(['cancel', 'expire'])(
  'L15 AC 16: %s sends cancel and rejects a late SDK answer',
  async (mode) => {
    const t = await ask('form');
    const { id } = await t.waiting();
    if (mode === 'cancel') await t.mcp.respondElicitation({ id, action: 'cancel' });
    else t.clock.advance(10 * 60_000);
    expect(
      await t.mcp.respondElicitation({ id, action: 'accept', values }).catch(toKodaError),
    ).toMatchObject({ code: 'mcp.elicitation_expired' });
    await t.finish('cancel', mode === 'expire' ? 'mcp.elicitation_expired' : undefined);
    const reason = mode === 'expire' ? 'expired' : 'cancelled';
    expect(t.audit()).toMatchObject([{ state: reason }]);
    const closed = await t.questions();
    expect(closed).toMatchObject([{ id, closedReason: reason }]);
    expect(closed[0]).not.toHaveProperty('submitted');
  },
);

it.each([
  ['16', 'sensitive', 'mcp.elicitation_sensitive'],
  ['38', 'blocked', 'net.blocked_scheme'],
] as const)('L15 AC %s: declines %s before publishing a question', async (_ac, scenario, error) => {
  const t = await ask(scenario);
  await t.finish('decline', error);
  expect(await t.questions()).toEqual([]);
  expect(t.opened()).toEqual([]);
});

it.each([false, true])(
  'L15 AC 38: only a local decision opens the peer URL once, chat scope %s',
  async (chat) => {
    const t = await ask('url', chat);
    const block = await t.waiting();
    expect(block).toMatchObject({ type: 'decision', description: 'https://booking.test' });
    const input = { id: block.id, action: 'accept' as const };
    const remote = await t.device.mcp.respondElicitation(input).catch(toKodaError);
    expect(remote).toMatchObject({
      code: 'rpc.forbidden',
    });
    expect(t.opened()).toEqual([]);
    await t.mcp.respondElicitation(input);
    expect(await t.mcp.respondElicitation(input).catch(toKodaError)).toMatchObject({
      code: 'mcp.elicitation_expired',
    });
    await t.finish('accept');
    expect(t.opened()).toMatchObject([
      { params: { url: 'https://booking.test/verify-trip', source: 'server' } },
    ]);
    expect(await t.questions()).toMatchObject([{ resolvedOptionId: 'accept' }]);
  },
);

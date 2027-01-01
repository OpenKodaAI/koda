import { copyFile, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { makeCanary } from '../../../../test/canaries';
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

async function desktop() {
  const server = await startFakeProviderServer([...defaultRoutes]);
  onTestFinished(() => server.close());
  const data = tempDir('m5-restart-data-');
  const home = tempDir('m5-restart-home-');
  onTestFinished(data.cleanup);
  onTestFinished(home.cleanup);
  function open(clockStart?: number) {
    const t = openTestCore({ flavour: 'desktop' }, data.path, {
      ...(clockStart === undefined ? {} : { clockStart }),
      storage: { osTmpDir: home.path },
      ports: {
        runtime: { platform: process.platform, node: process.versions.node },
        hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
        keyWrapper: testKeyWrapper(),
        osUser: fakeOsUser({ homeDir: home.path }),
        network: { testProviderBase: server.url },
      },
    });
    t.core.markReady();
    t.core.recordClient('connected', {
      clientId: 'in-process',
      kind: 'desktop',
      principal: 'local-desktop',
    });
    return { ...t, client: createInProcessClient(t.core) };
  }
  let current = open();
  const { passphrase } = current;
  async function close() {
    try {
      await current.core.drain('quit', POLL.timeout);
    } finally {
      current.close();
    }
  }
  onTestFinished(close);
  await current.client.vault.setup({ method: 'passphrase', passphrase });
  const model = await connectFakeOllama(current.client, server.url);
  const connectionId = model.providerId;
  async function restart(shutdown: 'crash' | 'clean') {
    // Capture the durable in-flight state before draining, so an SDK subprocess
    // cannot deliver a late shutdown callback to a closed in-process test DB.
    const path = join(home.path, 'pending.db');
    const next = current.clock.now() + 1_000;
    if (shutdown === 'crash') await current.core.db.conn.backup(path);
    await close();
    if (shutdown === 'crash') await copyFile(path, join(data.path, 'koda.db'));
    current = open(next);
    await current.client.vault.unlock({ passphrase });
    current.clock.advance(1);
  }
  return {
    get client() {
      return current.client;
    },
    get clock() {
      return current.clock;
    },
    get db() {
      return current.core.db.conn;
    },
    home: home.path,
    restart,
    model,
    load: (turns: object[]) =>
      current.client.test.fakeModel.load({ connectionId, script: { turns } }),
    calls: () => current.client.test.fakeModel.calls({ connectionId }),
    async waitForRun(id: string, state = 'completed') {
      await expect
        .poll(async () => {
          current.clock.advance(0);
          return (await current.client.runs.get({ id })).state;
        }, POLL)
        .toBe(state);
    },
  };
}
type Desktop = Awaited<ReturnType<typeof desktop>>;
const name = 'mcp__booking__ask';

async function booking(t: Desktop, mode: 'form' | 'url') {
  await t.client.settings.set({ key: 'runs.autoResume', value: 'off' });
  await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  const form = tableForm(t.model.providerId, {
    modelId: t.model.modelId,
    permissions: {
      mode: 'ask',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: false,
      canPublish: false,
      audience: 'only-me',
    },
  });
  const { value: agent } = await t.client.agents.create({ form });
  const {
    value: { id: conversationId },
  } = await t.client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  const { mcp } = t.client;
  const {
    value: { id, configHash },
  } = await mcp.createServer({
    name: 'booking',
    transport: 'stdio',
    scope: { kind: 'agent', id: agent.id },
    launch: { kind: 'binary', command: process.execPath },
    args: [await realpath('test/fixtures/mcp-launch/s8-elicitation.mjs'), mode],
    cwd: t.home,
  });
  await mcp.consent({ id, configHash });
  const { value: preview } = await mcp.previewTools({ id });
  await mcp.setEnabled({ id, enabled: true, toolsHash: preview.toolsHash });
  return conversationId;
}

async function request(t: Desktop, conversationId: string) {
  await t.load([turn([{ toolCall: { name, args: {} } }]), turn([{ text: 'Done.' }])]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'Review booking',
    uploadIds: [],
    delivery: 'queue',
  });
  const pending = async () =>
    (await t.client.approvals.list({ state: 'pending', kind: 'tool' })).items.find(
      (a) => a.runId === runId && a.toolName === name,
    );
  await expect
    .poll(() => {
      t.clock.advance(0);
      return pending();
    }, POLL)
    .toBeDefined();
  const approval = await pending();
  if (!approval) throw new Error('Missing booking approval');
  await t.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
  await t.waitForRun(runId, 'waiting_input');
  const id = t.db
    .prepare("select id from mcp_elicitations where run_id=? and state='pending'")
    .pluck()
    .get(runId);
  if (typeof id !== 'string') throw new Error('Missing live elicitation');
  const page = await t.client.messages.list({ conversationId });
  const block = page.items
    .flatMap((m) => m.blocks)
    .find((b) => (b.type === 'form' || b.type === 'decision') && b.id === id);
  if (block?.type !== 'form' && block?.type !== 'decision') throw new Error('Missing question');
  expect(Date.parse(block.expiresAt ?? '')).toBeGreaterThan(t.clock.now());
  return { runId, id, block };
}

it.each([
  ['16', 'form', 'crash'],
  ['38', 'url', 'crash'],
  ['16', 'form', 'clean'],
] as const)(
  'L15 AC %s: restart expires the SDK %s after %s shutdown and isolates a new question',
  async (_ac, mode, shutdown) => {
    const t = await desktop();
    const conversationId = await booking(t, mode);
    const old = await request(t, conversationId);
    await t.restart(shutdown);
    expect((await t.client.vault.status({})).state).toBe('unlocked');
    const state = (run: typeof old) =>
      t.db
        .prepare('select state from mcp_elicitations where id=? and run_id=?')
        .pluck()
        .get(run.id, run.runId);
    expect(state(old)).toBe('expired');
    expect((await t.client.runs.get({ id: old.runId })).state).toBe('interrupted');
    const page = await t.client.messages.list({ conversationId });
    const expired = page.items
      .flatMap((m) => m.blocks)
      .find((b) => (b.type === 'form' || b.type === 'decision') && b.id === old.id);
    if (expired?.type !== 'form' && expired?.type !== 'decision')
      throw new Error('Lost question history');
    expect(Date.parse(expired.expiresAt ?? '')).toBeLessThanOrEqual(t.clock.now());
    expect(expired).toEqual({
      ...old.block,
      expiresAt: expired.expiresAt,
      closedReason: 'expired',
    });
    const marker = makeCanary();
    const late = () =>
      t.client.mcp
        .respondElicitation({
          id: old.id,
          action: 'accept',
          ...(mode === 'form'
            ? { values: { 'shipping address': 'Ferry Wharf', 'passenger name': marker } }
            : {}),
        })
        .catch(toKodaError);
    expect(await late()).toMatchObject({ code: 'mcp.elicitation_expired' });
    // An interrupted run holds the head of the chat queue until explicitly stopped.
    await t.client.runs.stop({ runId: old.runId });
    const fresh = await request(t, conversationId);
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.runId).not.toBe(old.runId);
    expect(await late()).toMatchObject({ code: 'mcp.elicitation_expired' });
    expect(state(fresh)).toBe('pending');
    expect((await t.client.runs.get({ id: fresh.runId })).state).toBe('waiting_input');
    if (mode === 'form')
      await t.client.mcp.respondElicitation({
        id: fresh.id,
        action: 'accept',
        values: { 'shipping address': 'Ferry Wharf', 'passenger name': 'River Guest' },
      });
    else await t.client.mcp.respondElicitation({ id: fresh.id, action: 'decline' });
    await t.waitForRun(fresh.runId);
    expect(state(fresh)).toBe(mode === 'form' ? 'accepted' : 'declined');
    expect(state(old)).toBe('expired');
    expect((await t.client.runs.get({ id: old.runId })).state).toBe('cancelled');
    const trace = await readFile(join(t.home, 'booking.trace'), 'utf8');
    expect(
      trace
        .trim()
        .split('\n')
        .filter((action) => action !== 'cancel'),
    ).toEqual([mode === 'form' ? 'accept' : 'decline']);
    expect(t.db.serialize().includes(Buffer.from(marker))).toBe(false);
    expect(JSON.stringify(await t.calls())).not.toContain(marker);
  },
);

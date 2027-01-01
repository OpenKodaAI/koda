import { terminalRun } from './testing-run';
import { join } from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as secrets from './secrets';
import * as toolsComposer from './tools';
import * as guardrailsComposer from './guardrails';
import * as covered from './covered';
import type { CreationForm } from '@koda/contracts/entities/agent';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
  type FakeHostBridge,
} from '../testing';

/**
 * The M3 wave-1 integration (breakdown §2.5) over a composed Core: every owner of a covered row
 * signs through M's registry, so a lock and unlock (the load-time verification of L03 §5.14)
 * resets nothing; A's safety procedures, P's sandbox switch and the kill switch's host messages
 * are served by the real modules.
 */

const PASS = 'integration pass phrase one';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

let t: ReturnType<typeof openTestCore> | undefined;
let home: ReturnType<typeof tempDir> | undefined;
let data: ReturnType<typeof tempDir> | undefined;
let bridge: FakeHostBridge;
let boots = 0;
/** Another app holds these keys. */
const TAKEN = 'Control+Alt+T';
afterEach(() => {
  t?.close();
  home?.cleanup();
  data?.cleanup();
  t = undefined;
  home = undefined;
  data = undefined;
});

/** A Core on a kept data dir; the first open sets the vault up, a reopen unlocks it. */
async function open(unlock = true) {
  home ??= tempDir('koda-m3-home-');
  const first = data === undefined;
  data ??= tempDir('koda-m3-data-');
  bridge = fakeHostBridge({
    'os.confirm': () => ({ confirmed: true }),
    'os.globalShortcut.register': ({ accelerator }) => ({ ok: accelerator !== TAKEN }),
    'os.globalShortcut.unregister': () => ({ ok: true }),
    'vault.anchorRead': () => ({ unsupported: true }),
  });
  // Each boot starts its fake clock a day later, so ULIDs of a reopened Core never repeat.
  boots += 1;
  t = openTestCore({}, data.path, {
    clockStart: Date.UTC(2026, 0, boots),
    guards: { scopes: { scopesOf: () => ['read'] } },
    ports: {
      hostBridge: bridge,
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  const client = createInProcessClient(t.core);
  if (first) await client.vault.setup({ method: 'passphrase', passphrase: PASS });
  else if (unlock) await client.vault.unlock({ passphrase: PASS });
  return client;
}

function form(model: { providerId: string; modelId: string }): CreationForm {
  return {
    templateId: null,
    name: 'Rune',
    role: 'Engineer',
    description: '',
    mascot: { seed: 'rune', shape: 'circle', hue: 'moss', accessory: 'none' },
    providerId: model.providerId,
    modelId: model.modelId,
    effort: 'medium',
    instructions: 'You write small, well-tested changes.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    permissions: {
      mode: 'auto-edit',
      canSendMessages: false,
      canSpendMoney: false,
      canDeleteFiles: true,
      canPublish: false,
      audience: 'only-me',
    },
  } as CreationForm;
}

type Client = Awaited<ReturnType<typeof open>>;

/** Restart and unlock: M's load verifies every covered row (L03 §5.14 "Verification at load"). */
async function reload(): Promise<Client> {
  t?.core.close();
  const client = await open();
  await expect
    .poll(async () => (await client.guardrails.state({})).integrity.reviewPending, {
      timeout: 5_000,
    })
    .toBe(false);
  return client;
}

describe('M3 wave-1 wiring (composed Core)', () => {
  it('L10 AC 14: measures signed outputs, clears only agent caches and starts a durable recount', async () => {
    const client = await open();
    const model = await connectFakeOllama(client, server.url);
    const agent = (await client.agents.create({ form: form(model) })).value;
    if (!data || !t) throw new Error('missing core');
    const cache = join(data.path, 'cache', 'agents', agent.id);
    mkdirSync(cache, { recursive: true });
    const output = join(agent.storage.outputDir, 'report');
    writeFileSync(output, 'report');
    writeFileSync(join(cache, 'preview'), 'image');
    expect((await client.storage.stats({})).workspaceBytes).toBeGreaterThanOrEqual(6);
    const {
      value: { freedBytes },
    } = await client.storage.clearCache({ agentId: agent.id });
    expect(freedBytes).toBe(5);
    expect(existsSync(output)).toBe(true);
    expect(existsSync(join(cache, 'preview'))).toBe(false);
    const {
      value: { jobId },
    } = await client.storage.recount({ agentId: agent.id });
    expect(t.core.db.conn.prepare('select kind from jobs where id=?').pluck().get(jobId)).toBe(
      'storage.recount',
    );
  });

  it('L10 AC 26 / N8: sign the changed write root and reject a move while locked', async () => {
    let client = await open();
    const model = await connectFakeOllama(client, server.url);
    const agent = (await client.agents.create({ form: form(model) })).value;
    if (!home || !t) throw new Error('missing core');
    const outputDir = join(home.path, 'Koda', 'moved');
    const other = join(home.path, 'Koda', 'other');
    mkdirSync(outputDir, { recursive: true });
    mkdirSync(other, { recursive: true });
    const mac = () =>
      t?.core.db.conn.prepare('select perm_mac from agents where id=?').pluck().get(agent.id);
    const first = mac();
    const moved = (
      await client.agents.update({
        id: agent.id,
        rev: agent.rev,
        patch: { storage: { outputDir } },
      })
    ).value;
    expect(mac()).not.toBe(first);
    expect(moved.storage.outputDir).toBe(outputDir);
    t.close();
    client = await open(false);
    await expect(
      client.agents.update({
        id: agent.id,
        rev: moved.rev,
        patch: { storage: { outputDir: other } },
      }),
    ).rejects.toMatchObject({ code: 'vault.locked' });
    await client.vault.unlock({ passphrase: PASS });
    await expect
      .poll(async () => (await client.agents.get({ id: agent.id })).storage.outputDir)
      .toBe(outputDir);
  });

  it('L10 AC 26 / N8: a permission edit cannot bless a foreign output folder', async () => {
    const client = await open();
    const model = await connectFakeOllama(client, server.url);
    const agent = (await client.agents.create({ form: form(model) })).value;
    if (!home || !t) throw new Error('missing core');
    t.core.db.conn.prepare('update agents set output_dir=? where id=?').run(home.path, agent.id);
    await expect(
      client.agents.update({
        id: agent.id,
        rev: agent.rev,
        patch: { permissions: { mode: 'full-access' } },
      }),
    ).rejects.toMatchObject({ code: 'db.conflict' });
    expect((await client.agents.get({ id: agent.id })).storage.outputDir).not.toBe(home.path);
  });

  it('L03 AC 42 / N8: a locked removal survives unlock and a new folder is refused', async () => {
    let client = await open();
    const model = await connectFakeOllama(client, server.url);
    const agent = (await client.agents.create({ form: form(model) })).value;
    if (!home || !t) throw new Error('missing core');
    const path = join(home.path, 'Koda', 'grant');
    mkdirSync(path, { recursive: true });
    const extraDirs = [{ path, access: 'write' as const }];
    const id = agent.id;
    const changed = await client.agents.update({
      id,
      rev: agent.rev,
      patch: { storage: { extraDirs } },
    });
    expect(changed.value.storage.extraDirs).toEqual(extraDirs);
    t.close();
    client = await open(false);
    const dropped = await client.agents.update({
      id,
      rev: changed.value.rev,
      patch: { storage: { extraDirs: [] } },
    });
    expect(dropped.value.storage.extraDirs).toEqual([]);
    await expect(
      client.agents.update({ id, rev: dropped.value.rev, patch: { storage: { extraDirs } } }),
    ).rejects.toMatchObject({ code: 'vault.locked' });
    await client.vault.unlock({ passphrase: PASS });
    await expect
      .poll(() =>
        t?.core.db.conn
          .prepare('select count(*) from agent_extra_dirs where agent_id=?')
          .pluck()
          .get(id),
      )
      .toBe(0);
    expect((await client.agents.get({ id })).storage.extraDirs).toEqual([]);
  });

  it.each(['agents', 'provider_credentials'])(
    '%s: a deleted row is reported on the first integrity read and no grant is recreated',
    async (table) => {
      let client = await open();
      const model = await connectFakeOllama(client, server.url);
      await client.agents.create({ form: form(model) });
      client = await reload();
      const db = t?.core.db;
      if (!db) throw new Error('no core');
      const mac = table === 'agents' ? 'perm_mac' : 'mac';
      await expect
        .poll(() => db.conn.prepare(`select ${mac} from ${table} limit 1`).pluck().get())
        .toMatch(/^vk_/);
      const id = String(db.conn.prepare(`select id from ${table} limit 1`).pluck().get());
      db.conn.prepare(`delete from ${table} where id = ?`).run(id);
      expect((await client.guardrails.state({})).integrity.reviewPending).toBe(true);
      await expect
        .poll(async () => (await client.guardrails.state({})).integrity.resets)
        .toContainEqual({ table, id, cause: 'deleted' });
      expect(db.conn.prepare(`select id from ${table} where id = ?`).get(id)).toBeUndefined();
    },
  );

  it('L03 AC 38: agents, settings, rules, egress hosts and consents written by their owners verify at load', async () => {
    let client = await open();
    const model = await connectFakeOllama(client, server.url);
    const agent = (await client.agents.create({ form: form(model) })).value;
    const db = t?.core.db;
    if (!db) throw new Error('no core');
    const dbOf = () => {
      const current = t?.core.db;
      if (!current) throw new Error('no core');
      return current;
    };
    await expect
      .poll(() => db.conn.prepare('select perm_mac from agents where id = ?').pluck().get(agent.id))
      .not.toBe('unsigned');
    await client.agents.update({
      id: agent.id,
      rev: (await client.agents.get({ id: agent.id })).rev,
      patch: { permissions: { mode: 'full-access' } },
    });
    await client.settings.set({ key: 'guardrails.auditRetentionDays', value: 30 });
    expect(
      db.conn
        .prepare("select mac from settings where key = 'guardrails.auditRetentionDays'")
        .pluck()
        .get(),
    ).not.toBe('unsigned');
    await client.guardrails.createRule({
      rule: {
        effect: 'allow',
        matcher: { kind: 'host', host: 'api.example.org' },
        toolName: null,
        agentId: agent.id,
        appliesUnattended: false,
      },
    });
    await client.guardrails.addEgressHost({
      host: 'example.org',
      class: 'fetch-only',
      scope: 'global',
    });
    client = await reload();
    const state = await client.guardrails.state({});
    expect(state.integrity.resets).toEqual([]);
    expect((await client.agents.get({ id: agent.id })).permissions.mode).toBe('full-access');
    expect((await client.guardrails.rules({})).items).toHaveLength(1);
    expect((await client.guardrails.egress({})).items.map((h) => h.host)).toContain('example.org');
    // Removing narrows through the protocol: still nothing to reset at the next load.
    await client.guardrails.removeEgressHost({
      host: 'example.org',
      class: 'fetch-only',
      scope: 'global',
    });
    client = await reload();
    expect((await client.guardrails.state({})).integrity.resets).toEqual([]);
    expect(dbOf().conn.prepare('select count(*) from guardrail_narrowings').pluck().get()).toBe(0);
  });

  it('L09 AC 65 / §5.16: the kill switch is served, signed and engaged from the global shortcut', async () => {
    let client = await open();
    expect(bridge.calls.map((c) => c.method)).toContain('os.globalShortcut.register');
    const core = t?.core;
    if (!core) throw new Error('no core');
    expect(core.hostMessage({ type: 'shortcut.fired', id: 'kill-switch' })).toBe(true);
    await expect
      .poll(async () => (await client.guardrails.state({})).killSwitch.engaged)
      .toBe(true);
    await client.guardrails.releaseKillSwitch({ confirm: true });
    expect((await client.guardrails.state({})).killSwitch.engaged).toBe(false);
    client = await reload();
    expect((await client.guardrails.state({})).integrity.resets).toEqual([]);
  });

  it('R4732: the kill switch holds the key of this computer, at the start and after a change', async () => {
    const keys = () =>
      bridge.calls
        .filter((c) => c.method.startsWith('os.globalShortcut.'))
        .map((c) => [
          c.method.split('.').at(-1),
          (c.params as { accelerator: string }).accelerator,
        ]);
    const start = ['register', 'Control+Alt+Shift+K'];
    const mine = 'Control+Alt+J';
    let client = await open();
    expect(keys()).toEqual([start]);
    const core = t?.core;
    if (!core) throw new Error('no core');
    // A paired phone keeps its own shortcuts.
    const phone = createInProcessClient(core, 'device:dev_00000000000000000000000001');
    await phone.settings.setShortcut({ id: 'kill-switch', keys: ['ctrl', 'alt', 'P'] });
    await client.settings.setShortcut({ id: 'kill-switch', keys: ['ctrl', 'alt', 'J'] });
    const changed = [
      ['unregister', start[1]],
      ['register', mine],
    ];
    await expect.poll(keys).toEqual([start, ...changed]);

    client = await reload();
    expect(keys()).toEqual([['register', mine]]);
    await client.settings.reset({ keys: ['shortcuts.overrides'] });
    await expect.poll(keys).toEqual([['register', mine], ['unregister', mine], start]);
    await client.settings.setShortcut({ id: 'kill-switch', keys: [] });
    await expect.poll(() => keys().at(-1)).toEqual(['unregister', start[1]]);

    // The row says that another app holds the keys, on this computer only.
    const row = async (from = client) =>
      (await from.settings.shortcuts({})).find((shortcut) => shortcut.id === 'kill-switch');
    await client.settings.setShortcut({ id: 'kill-switch', keys: ['ctrl', 'alt', 'T'] });
    await expect.poll(async () => (await row())?.problem).toBe('taken');
    if (!t) throw new Error('no core');
    const other = createInProcessClient(t.core, 'device:dev_00000000000000000000000001');
    expect(await row(other)).not.toHaveProperty('problem');
    const next = await client.settings.setShortcut({ id: 'kill-switch', keys: null });
    expect(next.value.shortcut).not.toHaveProperty('problem');
  });

  it('L09 §5.10: guardrails.state lists the sandbox rows and setAllowUnsandboxed is served', async () => {
    const client = await open();
    const state = await client.guardrails.state({});
    expect(state.sandbox.map((row) => row.target)).toContain('local');
    const hello = await client.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    });
    for (const path of [
      'guardrails.setAllowUnsandboxed',
      'guardrails.engageKillSwitch',
      'approvals.list',
      'guardrails.reviewIntegrity',
      'sessions.send',
      'tools.list',
      'toolInputs.answer',
    ]) {
      expect(hello.capabilities).toContain(`${path}@0.4`);
    }
  });
});

function signed(table: string, id: string): boolean {
  return (
    t?.core.db.conn
      .prepare('select 1 from guardrail_state g, json_each(g.row_versions, ?) r where r.key = ?')
      .get(`$.${table}`, id) !== undefined
  );
}

it('L10 AC 24: the Limits budget command updates the agent-day row and never the agent', async () => {
  const client = await open();
  const model = await connectFakeOllama(client, server.url);
  const { id, rev } = (await client.agents.create({ form: form(model) })).value;
  if (!t) throw new Error('missing Core');
  const { conn } = t.core.db;
  const agent = conn.prepare('select * from agents where id = ?');
  const before = agent.get(id);
  const budgets = conn.prepare('select id, scope, limit_micro_usd from budgets where agent_id = ?');

  // Neither a top-level field nor a nested limit may smuggle a budget into an edit.
  for (const patch of [
    { name: 'Other', budget: 12 },
    { limits: { taskLimit: 4, dailyBudget: 12 } },
  ]) {
    await expect(client.agents.update({ id, rev, patch })).rejects.toMatchObject({
      code: 'rpc.invalid_input',
    });
  }
  expect(budgets.all(id)).toEqual([]);
  const set = (limitMicroUsd: number) =>
    client.guardrails.setBudget({ scope: 'agent-day', agentId: id, limitMicroUsd });
  const budget = (await set(12_000_000)).value;
  expect(budget).toMatchObject({ scope: 'agent-day', agentId: id, limitMicroUsd: 12_000_000 });
  expect((await set(9_000_000)).value.id).toBe(budget.id);
  expect(budgets.all(id)).toEqual([
    { id: budget.id, scope: 'agent-day', limit_micro_usd: 9_000_000 },
  ]);
  expect(signed('budgets', budget.id)).toBe(true);
  expect(agent.get(id)).toEqual(before);
  expect(await client.guardrails.budgets({ agentId: id })).toContainEqual(
    expect.objectContaining({ id: budget.id, limitMicroUsd: 9_000_000 }),
  );
});

describe('L10 §5.3: duplicate with an agent-day budget', () => {
  const own = async (client: Client, agentId: string) =>
    (await client.guardrails.budgets({ agentId })).filter((row) => row.agentId === agentId);

  async function create(client: Client) {
    const model = await connectFakeOllama(client, server.url);
    const source = form(model);
    delete source.permissions;
    return (await client.agents.create({ form: source })).value;
  }

  it('L09 AC 43: the copy gets a fresh, independently signed daily limit and no run override', async () => {
    const client = await open();
    const { id } = await create(client);
    const defaultCopy = (await client.agents.duplicate({ id })).value;
    expect(await own(client, defaultCopy.id)).toEqual([]);
    const policy = {
      scope: 'agent-day' as const,
      limitMicroUsd: 11_000_000,
      warnRatio: 0.66,
      basis: 'equivalent' as const,
    };
    const source = (await client.guardrails.setBudget({ agentId: id, ...policy })).value;
    if (!t) throw new Error('missing Core');
    const { conn } = t.core.db;
    conn.prepare("insert into budget_state values (?, '2026-01-01', 'exceeded', 1)").run(source.id);
    await client.guardrails.setBudget({ scope: 'run', agentId: id, limitMicroUsd: 1_000_000 });
    const copy = (await client.agents.duplicate({ id })).value;
    const rows = await own(client, copy.id);
    expect(rows).toMatchObject([{ ...policy, enabled: true }]);
    const budget = rows[0];
    if (!budget) throw new Error('missing copied daily limit');
    expect(budget.id).not.toBe(source.id);
    expect(signed('budgets', budget.id)).toBe(true);
    expect(
      conn.prepare('select 1 from budget_state where budget_id=?').get(budget.id),
    ).toBeUndefined();
    await client.guardrails.removeBudget({ budgetId: source.id });
    const reopened = await reload();
    expect(await own(reopened, copy.id)).toMatchObject([{ ...policy, id: budget.id }]);
  });

  it('L09 AC 43: a failed daily limit insert rolls back the whole duplicate', async () => {
    const client = await open();
    const { id } = await create(client);
    await client.guardrails.setBudget({
      scope: 'agent-day',
      agentId: id,
      limitMicroUsd: 1_000_000,
    });
    if (!t) throw new Error('missing Core');
    const { conn } = t.core.db;
    const agents = conn.prepare('select id from agents').pluck();
    conn.exec(`create temp trigger fail_copy before insert on budgets begin
      select raise(abort, 'simulated budget write failure'); end;`);
    await expect(client.agents.duplicate({ id })).rejects.toThrow();
    expect(agents.all()).toEqual([id]);
    expect(await own(client, id)).toMatchObject([{ limitMicroUsd: 1_000_000 }]);
    conn.exec('drop trigger fail_copy');
    const copy = (await client.agents.duplicate({ id })).value;
    expect(await own(client, copy.id)).toMatchObject([{ limitMicroUsd: 1_000_000 }]);
  });

  it.each([
    { limitMicroUsd: 3_000_000, enabled: true, expected: 3_000_000 },
    { limitMicroUsd: 40_000_000, enabled: false, expected: 25_000_000 },
  ])(
    'L10 AC 30: a locked ask duplicate keeps the safe $expected daily limit until unlock signs it',
    async ({ limitMicroUsd, enabled, expected }) => {
      let client = await open();
      const { id } = await create(client);
      await client.guardrails.setBudget({
        scope: 'agent-day',
        agentId: id,
        limitMicroUsd,
        enabled,
      });
      t?.close();
      client = await open(false);
      const copy = (await client.agents.duplicate({ id })).value;
      expect(copy.permissions.mode).toBe('ask');
      const [row] = await own(client, copy.id);
      expect(row).toMatchObject({ scope: 'agent-day', limitMicroUsd: expected, enabled: true });
      if (!row) throw new Error('missing locked daily limit');
      expect(signed('budgets', row.id)).toBe(false);
      await client.vault.unlock({ passphrase: PASS });
      await expect.poll(() => signed('budgets', row.id)).toBe(true);
      expect(await own(client, copy.id)).toMatchObject([
        { id: row.id, limitMicroUsd: expected, enabled: true },
      ]);
      expect((await client.guardrails.state({})).integrity.reviewPending).toBe(false);
    },
  );
});

describe('L10 §4.1: lifecycle with real DM runs', () => {
  async function chat() {
    const client = await open();
    if (!t) throw new Error('missing Core');
    const { core, clock } = t;
    const model = await connectFakeOllama(client, server.url);
    const source = form(model);
    delete source.permissions;
    const agent = (await client.agents.create({ form: source })).value;
    const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
    const byAgent = { id: agent.id };
    const load = (script: typeof RUN_FIXTURES.writeNeedsApproval | typeof RUN_FIXTURES.textReply) =>
      client.test.fakeModel.load({ connectionId: model.providerId, script });
    const send = async () =>
      (
        await client.sessions.send({
          conversationId: dm.id,
          text: 'Hi',
          uploadIds: [],
          delivery: 'queue',
        })
      ).value.runId;
    const run = (id: string) =>
      core.db.conn.prepare('select status, hold_reason from runs where id = ?').get(id);
    const calls = async () =>
      (await client.test.fakeModel.calls({ connectionId: model.providerId })).calls;
    return { client, core, clock, agent, dm, byAgent, model, load, send, run, calls };
  }

  it('holds a new DM while paused and dispatches the same run once on resume', async () => {
    const h = await chat();
    await h.load(RUN_FIXTURES.textReply);
    await h.client.agents.pause(h.byAgent);
    const id = await h.send();
    h.clock.advance(5_000);
    expect(h.run(id)).toEqual({ status: 'held', hold_reason: 'agent-paused' });
    expect(await h.calls()).toHaveLength(0);
    await h.client.agents.resume(h.byAgent);
    h.clock.advance(5_000);
    await expect.poll(() => h.run(id)).toEqual({ status: 'completed', hold_reason: null });
    expect(await h.calls()).toHaveLength(1);
  });

  async function awaitingWrite() {
    const h = await chat();
    await h.load(RUN_FIXTURES.writeNeedsApproval);
    const id = await h.send();
    await expect.poll(() => h.run(id)).toMatchObject({ status: 'waiting_approval' });
    const [approval] = (await h.client.approvals.list({ state: 'pending' })).items;
    if (!approval) throw new Error('missing write approval');
    expect(approval.runId).toBe(id);
    return { h, id, approval };
  }

  it('L07 AC 19: stopping a waiting tool settles its scheduled compaction and releases the next turn', async () => {
    const h = await chat();
    await h.load(RUN_FIXTURES.textReply);
    const first = await h.send();
    await expect.poll(() => h.run(first)).toMatchObject({ status: 'completed' });
    await h.load(RUN_FIXTURES.writeNeedsApproval);
    const id = await h.send();
    await expect.poll(() => h.run(id)).toMatchObject({ status: 'waiting_approval' });
    const { value } = await h.client.context.compact({ conversationId: h.dm.id });
    expect(value.status).toBe('scheduled');
    const job = () =>
      h.core.db.conn
        .prepare('select run_id,status from compactions where id=?')
        .get(value.compactionId);
    await h.client.runs.stop({ runId: id });
    await h.load(RUN_FIXTURES.textReply);
    const next = await h.send();
    h.clock.advance(5000);
    await expect.poll(() => h.run(next)).toMatchObject({ status: 'completed' });
    expect(job()).toMatchObject({ run_id: id, status: 'failed' });
  });

  it('refuses a busy archive, cancels the pending write on request and denies DM sends until unarchive', async () => {
    const { h, id } = await awaitingWrite();
    const queued = await h.send();
    expect(h.run(queued)).toMatchObject({ status: 'queued' });
    await expect(h.client.agents.archive(h.byAgent)).rejects.toMatchObject({ code: 'agent.busy' });
    expect(h.run(id)).toMatchObject({ status: 'waiting_approval' });
    expect((await h.client.approvals.list({ state: 'pending' })).items).toHaveLength(1);
    await h.client.agents.archive({ ...h.byAgent, cancelRuns: true });
    expect(h.run(id)).toMatchObject({ status: 'cancelled' });
    expect(h.run(queued)).toMatchObject({ status: 'cancelled' });
    expect(h.core.db.conn.prepare('select error_code from runs').pluck().all()).toEqual([
      null,
      null,
    ]);
    expect((await h.client.approvals.list({ state: 'pending' })).items).toHaveLength(0);
    await expect(h.send()).rejects.toMatchObject({ code: 'agent.archived' });
    expect(h.core.db.conn.prepare('select count(*) from runs').pluck().get()).toBe(2);
    await h.client.agents.unarchive(h.byAgent);
    await h.load(RUN_FIXTURES.textReply);
    const next = await h.send();
    await expect.poll(() => h.run(next)).toMatchObject({ status: 'completed' });
    expect(existsSync(join(h.agent.storage.outputDir, 'notes.md'))).toBe(false);
  });

  it('leaves the lead’s approval and run pending if archive is refused', async () => {
    const { h, id, approval } = await awaitingWrite();
    await h.client.agents.create({ form: { ...form(h.model), name: 'Other' } });
    await expect(h.client.agents.archive(h.byAgent)).rejects.toMatchObject({ code: 'agent.busy' });
    await expect(h.client.agents.archive({ ...h.byAgent, cancelRuns: true })).rejects.toMatchObject(
      { code: 'agent.is_lead' },
    );
    expect(h.run(id)).toMatchObject({ status: 'waiting_approval' });
    expect((await h.client.approvals.list({ state: 'pending' })).items).toEqual([approval]);
  });

  it('rolls back cancellation and keeps the pending tool usable if the archive write fails', async ({
    signal,
  }) => {
    const { h, id, approval } = await awaitingWrite();
    h.core.db.conn.exec(`create temp trigger fail_archive before update of state on agents
      when new.state = 'archived' begin select raise(abort, 'archive failed'); end`);
    await expect(h.client.agents.archive({ ...h.byAgent, cancelRuns: true })).rejects.toThrow();
    expect((await h.client.agents.get(h.byAgent)).state).toBe('active');
    expect((await h.client.settings.all({})).workspace['workspace.leadAgentId']).toBe(h.agent.id);
    expect(h.run(id)).toMatchObject({ status: 'waiting_approval' });
    expect((await h.client.approvals.list({ state: 'pending' })).items).toEqual([approval]);
    await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    expect(await terminalRun(h.core, id, signal)).toBe('completed');
    expect(existsSync(join(h.agent.storage.outputDir, 'notes.md'))).toBe(true);
  });

  it('L10 §5.4: reboot resumes the delete cascade after DM removal and preserves ledger identity', async () => {
    const h = await chat();
    await h.load(RUN_FIXTURES.textReply);
    const id = await h.send();
    await expect.poll(() => h.run(id)).toMatchObject({ status: 'completed' });
    const ledger = () =>
      t?.core.db.conn
        .prepare(
          'select id, agent_id, run_id, purpose, status, input_tokens, output_tokens from usage_events where run_id = ?',
        )
        .all(id);
    const before = ledger();
    expect(before).toMatchObject([
      { agent_id: h.agent.id, run_id: id, purpose: 'chat', status: 'ok' },
    ]);
    const { conn } = h.core.db;
    conn.exec(`create temp trigger fail_tombstone before insert on agent_tombstones
      begin select raise(abort, 'interrupted delete'); end`);
    await expect(
      h.client.agents.delete({ id: h.agent.id, confirmName: h.agent.name }),
    ).rejects.toThrow();
    expect(conn.prepare('select state from agents where id = ?').pluck().get(h.agent.id)).toBe(
      'deleting',
    );
    expect(
      conn.prepare('select deleted_at from conversations where id = ?').pluck().get(h.dm.id),
    ).toEqual(expect.any(Number));
    expect(conn.prepare('select id from agent_tombstones').get()).toBeUndefined();
    const tombstone = () =>
      t?.core.db.conn
        .prepare('select name, mascot from agent_tombstones where id = ?')
        .get(h.agent.id);
    for (let boot = 0; boot < 2; boot++) {
      const reopened = await reload();
      await expect
        .poll(tombstone)
        .toMatchObject({ name: h.agent.name, mascot: JSON.stringify(h.agent.mascot) });
      expect(t?.core.db.conn.prepare('select id from agents').get()).toBeUndefined();
      expect((await reopened.conversations.list({ limit: 10 })).items).toEqual([]);
      expect(ledger()).toEqual(before);
      expect(
        t?.core.db.conn
          .prepare("select count(*) from events where name = 'agent.deleted'")
          .pluck()
          .get(),
      ).toBe(1);
    }
  });

  it('never dispatches held work when a paused agent is archived', async () => {
    const h = await chat();
    await h.load(RUN_FIXTURES.textReply);
    await h.client.agents.pause(h.byAgent);
    const id = await h.send();
    h.clock.advance(5_000);
    expect(h.run(id)).toEqual({ status: 'held', hold_reason: 'agent-paused' });
    await expect(h.client.agents.archive(h.byAgent)).rejects.toMatchObject({ code: 'agent.busy' });
    await h.client.agents.archive({ ...h.byAgent, cancelRuns: true });
    h.clock.advance(5_000);
    expect(h.run(id)).toMatchObject({ status: 'cancelled' });
    expect(await h.calls()).toHaveLength(0);
    expect((await h.client.agents.unarchive(h.byAgent)).value.state).toBe('paused');
  });
});

describe('covered owner deletions', () => {
  it.each([false, true])(
    'L10 AC 30: revokes an agent and removes signed versions of its cascade (locked = %s)',
    async (locked) => {
      const signer = vi.spyOn(covered, 'createCoveredSigning');
      let client = await open();
      const result = signer.mock.results[0];
      const signing = result?.type === 'return' ? result.value : undefined;
      signer.mockRestore();
      if (!signing) throw new Error('Missing composed signer');
      const model = await connectFakeOllama(client, server.url);
      const agent = (await client.agents.create({ form: form(model) })).value;
      const budget = (
        await client.guardrails.setBudget({
          scope: 'run',
          agentId: agent.id,
          limitMicroUsd: 1_000_000,
        })
      ).value;
      const rule = (
        await client.guardrails.createRule({
          rule: {
            effect: 'ask',
            matcher: { kind: 'host', host: 'api.example.org' },
            toolName: null,
            agentId: agent.id,
            appliesUnattended: false,
          },
        })
      ).value;
      const grant = JSON.stringify(['github', agent.id]);
      await signing.write(
        [{ table: 'integration_grants', key: grant, op: 'insert' }],
        (tx, ticket) => {
          tx.conn
            .prepare(
              "insert into integration_grants(integration_id,agent_id,access,updated_at) values ('github',?,'read',0)",
            )
            .run(agent.id);
          signing.signStored(tx, 'integration_grants', grant, ticket);
        },
      );
      client = await reload();
      await expect.poll(() => signed('agents', agent.id)).toBe(true);
      expect(signed('integration_grants', grant)).toBe(true);
      expect(signed('budgets', budget.id)).toBe(true);
      expect(signed('guardrail_rules', rule.id)).toBe(true);
      if (locked) {
        t?.close();
        const builder = vi.spyOn(secrets, 'buildSecrets');
        client = await open(false);
        const vault = builder.mock.results[0]?.value?.vault;
        builder.mockRestore();
        if (!vault || !t) throw new Error('Missing composed vault');
        const conn = t.core.db.conn;
        const row = conn
          .prepare<[string], Record<string, string | number | null>>(
            "select *, '[]' as extra_dirs from agents where id=?",
          )
          .get(agent.id);
        if (!row) throw new Error('Missing agent');
        const overlay = () =>
          conn
            .prepare("select col, value from guardrail_narrowings where tbl='agents' and row_key=?")
            .all(agent.id);
        expect(vault.effectiveCovered('agents', row)).not.toBeNull();
        await client.agents.delete({ id: agent.id, confirmName: agent.name });
        expect(overlay()).toEqual([{ col: '*', value: JSON.stringify('revoked') }]);
        // A cached copy of the pre-delete row must immediately lose all authority.
        expect(vault.effectiveCovered('agents', row)).toBeNull();
        await client.vault.unlock({ passphrase: PASS });
        await expect.poll(overlay).toEqual([]);
      } else {
        await client.agents.delete({ id: agent.id, confirmName: agent.name });
      }
      await expect.poll(() => signed('agents', agent.id)).toBe(false);
      expect(signed('budgets', budget.id)).toBe(false);
      expect(signed('guardrail_rules', rule.id)).toBe(false);
      expect(signed('integration_grants', grant)).toBe(false);
      expect((await client.guardrails.state({})).integrity.resets).toEqual([]);
      expect((await client.guardrails.state({})).integrity.reviewPending).toBe(false);
    },
  );

  it.each(['credential', 'connection'])(
    'deleting a %s retires its credential version without an integrity reset',
    async (target) => {
      let client = await open();
      const model = await connectFakeOllama(client, server.url);
      client = await reload();
      const id = String(
        t?.core.db.conn
          .prepare('select id from provider_credentials where connection_id = ?')
          .pluck()
          .get(model.providerId),
      );
      await expect.poll(() => signed('provider_credentials', id)).toBe(true);
      if (target === 'credential') await client.providers.removeCredential({ id });
      else await client.providers.removeConnection({ id: model.providerId, force: true });
      await expect.poll(() => signed('provider_credentials', id)).toBe(false);
      expect((await client.guardrails.state({})).integrity.resets).toEqual([]);
      expect((await client.guardrails.state({})).integrity.reviewPending).toBe(false);
    },
  );
});

it('L09 §5.6 / R3035: a native definition retains its signed integration lookup in the assembled policy', async () => {
  const tools = vi.spyOn(toolsComposer, 'createTools');
  const guards = vi.spyOn(guardrailsComposer, 'buildGuardrails');
  try {
    await open();
    const registry = tools.mock.results.at(-1)?.value?.registry;
    const source = guards.mock.calls.at(-1)?.[1].tools;
    const definition = registry?.spec('read_file');
    if (!registry || !source || !definition) throw new Error('missing composed services');
    const integration = () => null;
    registry.register({
      ...definition,
      name: 'test_native_forge_lookup',
      group: 'forge',
      integration,
    });
    expect(source.lookup('test_native_forge_lookup')?.integration).toBe(integration);
    expect(source.lookup('read_file')?.integration).toBeUndefined();
  } finally {
    guards.mockRestore();
    tools.mockRestore();
  }
});

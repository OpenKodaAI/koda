import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { KodaClient } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { head, feedSince } from './behaviour-feed';
import { contextScenarios } from './context-behaviour';
import { registerProject, changeProjectRoles } from './m6-local';
import { drivenAgent, MOCK_MODEL, type ContractModel } from './seed';
import { LEGS, mockWithout, type ContractBackend } from './transport';

const list = JSON.parse(
  readFileSync(resolve(import.meta.dirname, 'behaviour.list.json'), 'utf8'),
) as { commands: string[] };

const KEY = '01JM0CK0000000000000000099';

/** The identity step of a creation form (L10 §3.1); only `name` matters to the scenario. */
const identityForm = {
  templateId: null,
  name: '',
  role: 'Reviewer',
  description: '',
  mascot: { seed: 'behaviour', shape: 'cloud', hue: 'iris', accessory: 'none' },
  providerId: '',
  modelId: '',
  effort: 'medium',
  instructions: '',
  tools: [],
  skills: [],
  disabledSkills: [],
  knowledge: [],
} satisfies CreationForm;

async function dmOf(client: KodaClient) {
  const agent = await drivenAgent(client);
  const result = await client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
  return result.value;
}

/** One scripted state-machine path per command (L28 §5.4 behaviour cases). */
const SCENARIOS: Record<
  string,
  (client: KodaClient, model: ContractModel, leg: 'mock' | 'real') => Promise<void>
> = {
  ...contextScenarios,
  'code.updateProject': changeProjectRoles,
  'settings.set': async (client) => {
    const before = await head(client);
    await client.settings.set({ key: 'density', value: 'compact' });
    expect((await client.settings.all({})).device['density']).toBe('compact');
    expect(await feedSince(client, before)).toEqual([['settings', 'density']]);
  },
  'automations.update': async (client) => {
    const agent = await drivenAgent(client);
    const { value: row } = await client.automations.create({
      name: 'Digest',
      agentId: agent.id,
      prompt: 'Write the digest',
      trigger: { kind: 'schedule', cron: '0 7 * * *', tz: 'UTC' },
    });
    const before = await head(client);
    const { value } = await client.automations.update({ id: row.id, patch: { name: 'News' } });
    expect([value.name, value.prompt]).toEqual(['News', 'Write the digest']);
    expect(await feedSince(client, before)).toContainEqual(['automations', row.id]);
    await expect(
      client.automations.update({ id: 'aut_01JM0CK0000000000000000099', patch: { name: 'x' } }),
    ).rejects.toMatchObject({ code: 'rpc.not_found' });
  },
  'guardrails.setBudget': async (client) => {
    const run = async () => {
      const rows = await client.guardrails.budgets({});
      const row = rows.find(({ scope }) => scope === 'run');
      if (!row) throw new Error('every workspace has a budget of a run');
      return row;
    };
    const set = (limitMicroUsd: number) =>
      client.guardrails.setBudget({ scope: 'run', limitMicroUsd });
    // A smaller limit takes no password, also where the vault is closed.
    const { id, limitMicroUsd: held } = await run();
    const less = Math.round(held / 2);
    const before = await head(client);
    expect((await set(less)).value).toMatchObject({ id, limitMicroUsd: less });
    expect(await run()).toMatchObject({ id, limitMicroUsd: less });
    expect(await feedSince(client, before)).toEqual([
      ['guardrails', id],
      ['usage', null],
    ]);
    await expect(set(1)).rejects.toMatchObject({ code: 'budget.out_of_range' });
    expect(await run()).toMatchObject({ id, limitMicroUsd: less });
  },
  'app.revealPath': async (client) => {
    // Only a desktop can open a folder. A Core without one says so, and changes nothing.
    const before = await head(client);
    for (const which of ['logs', 'workspace'] as const)
      await expect(client.app.revealPath({ which })).rejects.toMatchObject({
        code: 'core.no_host',
      });
    expect(await feedSince(client, before)).toEqual([]);
  },
  'bridge.setSettings': async (client) => {
    // No account of a chat service is connected in this seed, so the entry of the state machine is
    // the refusal. `m7-bridge.contract.ts` has the settings of a connected one.
    const accountId = 'acc_01JM0CK0000000000000000099';
    await expect(
      client.bridge.setSettings({ accountId, senderHourlyLimit: 10 }),
    ).rejects.toMatchObject({ code: 'bridge.not_a_bridge' });
  },
  'agents.update': async (client) => {
    const agent = await drivenAgent(client);
    const before = await head(client);
    const { value } = await client.agents.update({
      id: agent.id,
      rev: agent.rev,
      patch: { description: 'Behaviour' },
    });
    expect(value.rev).toBe(agent.rev + 1);
    expect(value.description).toBe('Behaviour');
    expect(await feedSince(client, before)).toEqual([['agents', agent.id]]);
  },
  'conversations.update': async (client) => {
    const dm = await dmOf(client);
    const { value } = await client.conversations.update({ id: dm.id, pinned: true, muted: true });
    expect([value.pinned, value.muted]).toEqual([true, true]);
    expect(value.rev).toBeGreaterThan(dm.rev);
  },
  'conversations.markRead': async (client) => {
    const dm = await dmOf(client);
    expect((await client.conversations.markUnread({ id: dm.id })).value.unread).toBeGreaterThan(0);
    expect((await client.conversations.markRead({ id: dm.id })).value.unread).toBe(0);
  },
  'agents.pause': async (client) => {
    const agent = await drivenAgent(client);
    expect((await client.agents.pause({ id: agent.id })).value.state).toBe('paused');
    await expect(client.agents.pause({ id: agent.id })).rejects.toMatchObject({
      code: 'agent.invalid_transition',
    });
  },
  'agents.resume': async (client) => {
    const agent = await drivenAgent(client);
    await client.agents.pause({ id: agent.id });
    expect((await client.agents.resume({ id: agent.id })).value.state).toBe('active');
  },
  'agents.archive': async (client) => {
    const agent = await drivenAgent(client);
    expect((await client.agents.archive({ id: agent.id })).value.state).toBe('archived');
    const archived = await client.agents.list({ state: 'archived' });
    expect(archived.items.map((row) => row.id)).toContain(agent.id);
    // An archived agent still holds its name, case- and accent-insensitively (L10 §5.1).
    const { errors } = await client.agents.validate({
      step: 'identity',
      form: { ...identityForm, name: agent.name.toUpperCase() },
    });
    expect(errors.name).toBe('nameTaken');
    expect((await client.agents.unarchive({ id: agent.id })).value.state).toBe('active');
  },
  'conversations.archive': async (client) => {
    const dm = await dmOf(client);
    const archived = (await client.conversations.archive({ id: dm.id })).value;
    expect(archived.status).toBe('archived');
    expect(archived.archivedAt).not.toBeNull();
    const reopened = (await client.conversations.reopen({ id: dm.id })).value;
    expect([reopened.status, reopened.archivedAt]).toEqual(['active', null]);
  },
  'profile.update': async (client) => {
    const { value } = await client.profile.update({ name: 'Ana Lima' });
    expect([value.name, value.initials]).toEqual(['Ana Lima', 'AL']);
    await expect(client.profile.update({ name: '  ' })).rejects.toMatchObject({
      code: 'profile.invalid_name',
    });
  },
  'settings.reset': async (client) => {
    const initial = (await client.settings.all({})).device['density'];
    await client.settings.set({ key: 'density', value: 'compact' });
    const before = await head(client);
    const { value } = await client.settings.reset({ keys: ['density'] });
    expect(value.reset).toEqual(['density']);
    expect((await client.settings.all({})).device['density']).toEqual(initial);
    expect(await feedSince(client, before)).toEqual([['settings', 'density']]);
  },
  'secrets.createForm': async (client) => {
    const open = () =>
      client.secrets.createForm({
        purposeKey: 'integrations.mcpManage.secret',
        target: { kind: 'mcp' },
        fields: [
          { name: 'value', label: 'MCP', kind: 'secret', secretKind: 'generic', required: true },
        ],
      });
    const first = await open();
    const second = await open();
    expect(first.value.requestId).not.toEqual(second.value.requestId);
    for (const {
      value: { requestId },
    } of [second, first])
      expect((await client.secrets.cancelRequested({ requestId })).value.ok).toBe(true);
  },
  'secrets.cancelRequested': async (client) => {
    // pending → cancelled is final (L03 §4.2): a second cancel is refused. A late submit is not
    // scripted: submitRequested needs the local-desktop principal, which dev attach is not.
    const form = await client.secrets.createForm({
      purposeKey: 'providers.add_key',
      fields: [
        {
          name: 'key',
          label: 'API key',
          kind: 'secret',
          required: true,
          secretKind: 'api-key',
        },
      ],
      target: { kind: 'provider-credential' },
    });
    const { requestId } = form.value;
    expect(await client.secrets.cancelRequested({ requestId })).toMatchObject({
      value: { ok: true },
    });
    await expect(client.secrets.cancelRequested({ requestId })).rejects.toMatchObject({
      code: 'secure_form.answered',
    });
  },
  'secrets.submitRequested': async (client) => {
    // A Secure Form takes its value once and only from the local desktop (L03 §5.4): dev attach is
    // not that principal, so a real Core refuses (`rpc.forbidden`, or `vault.unavailable`) and the mock, which has no
    // principals, accepts. Either way the form leaves `pending` exactly once.
    const form = await client.secrets.createForm({
      purposeKey: 'providers.add_key',
      fields: [
        { name: 'key', label: 'API key', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
      target: { kind: 'provider-credential' },
    });
    const { requestId } = form.value;
    const outcome = await client.secrets
      .submitRequested({ requestId, value: 'sk-behaviour-0123456789' })
      .then(
        () => 'accepted',
        (error: { code?: string }) => error.code,
      );
    if (outcome === 'accepted') {
      await expect(
        client.secrets.submitRequested({ requestId, value: 'sk-behaviour-0123456789' }),
      ).rejects.toMatchObject({ code: 'secure_form.answered' });
    } else {
      // The test Core holds no vault and dev attach is not the desktop: either refusal stands.
      expect(['rpc.forbidden', 'vault.unavailable']).toContain(outcome);
      expect(await client.secrets.cancelRequested({ requestId })).toMatchObject({
        value: { ok: true },
      });
    }
  },
  'approvals.answer': async (client) => {
    // No run asks in a model-less seed, so the state machine's entry is the refusal: an approval
    // that does not exist cannot be answered, and the pending list holds none (L09 §5.8).
    await expect(
      client.approvals.answer({ approvalId: 'apr_01JM0CK0000000000000000099', answer: 'deny' }),
    ).rejects.toMatchObject({ code: 'approval.not_found' });
    expect((await client.approvals.list({ state: 'pending' })).items).toEqual([]);
  },
  'toolInputs.answer': async (client) => {
    // Nothing asked: the request is not pending, for a decision and for a form (L08 §3).
    await expect(
      client.toolInputs.answer({ requestId: 'dec_01JM0CK0000000000000000099', optionId: 'yes' }),
    ).rejects.toMatchObject({ code: 'tool.input_not_pending' });
    await expect(
      client.toolInputs.answer({ requestId: 'frm_01JM0CK0000000000000000099', values: { a: 'b' } }),
    ).rejects.toMatchObject({ code: 'tool.input_not_pending' });
  },
  'runs.stop': async (client) => {
    // A run that does not exist is refused; stopping a conversation that runs nothing is a no-op.
    await expect(
      client.runs.stop({ runId: 'run_01JM0CK0000000000000000099' }),
    ).rejects.toMatchObject({ code: 'run.not_found' });
    const dm = await dmOf(client);
    expect((await client.runs.stop({ conversationId: dm.id })).value).toEqual({ ok: true });
  },
  'runs.retry': async (client) => {
    // No run has answered in a model-less seed, so the state machine's entry is the refusal: a
    // run or a message that does not exist cannot be answered again (L06 §5.7).
    await expect(
      client.runs.retry({ runId: 'run_01JM0CK0000000000000000099' }),
    ).rejects.toMatchObject({ code: 'run.not_found' });
    await expect(
      client.runs.retry({ messageId: 'msg_01JM0CK0000000000000000099' }),
    ).rejects.toMatchObject({ code: 'message.not_found' });
  },
  'runtimes.detect': async (client) => {
    // A look at one program answers that one alone, and the list keeps what it found.
    const { value } = await client.runtimes.detect({ kind: 'codex' });
    expect(value.map(({ kind }) => kind)).toEqual(['codex']);
    const [{ installed, version } = { installed: null, version: null }] = value;
    const rows = await client.runtimes.list({});
    expect(rows.find(({ kind }) => kind === 'codex')).toMatchObject({ installed, version });
  },
  'vault.setup': async (client) => {
    await expect(
      client.vault.setup({ method: 'passphrase', passphrase: 'too short' }),
    ).rejects.toMatchObject({ code: 'vault.weak_passphrase' });
    expect(
      await client.vault.setup({
        method: 'passphrase',
        passphrase: 'correct horse battery staple',
      }),
    ).toMatchObject({ value: { ok: true } });
    expect(await client.vault.status({})).toMatchObject({
      state: 'unlocked',
      method: 'passphrase',
    });
  },
  'agents.create': async (client, model) => {
    const form = {
      ...identityForm,
      name: 'Behaviour bot',
      providerId: model.providerId,
      modelId: model.modelId,
      instructions: 'Review every change for behaviour drift.',
    };
    const { value } = await client.agents.create({ form });
    expect([value.name, value.state]).toEqual(['Behaviour bot', 'active']);
    expect((await client.agents.list({})).items.map((row) => row.id)).toContain(value.id);
    await expect(
      client.agents.create({ form: { ...form, name: 'BEHAVIOUR BOT' } }),
    ).rejects.toMatchObject({ code: 'agent.name_taken' });
  },
  'agents.delete': async (client) => {
    const agent = await drivenAgent(client);
    await expect(
      client.agents.delete({ id: agent.id, confirmName: `${agent.name}?` }),
    ).rejects.toMatchObject({ code: 'agent.confirm_mismatch' });
    await client.agents.delete({ id: agent.id, confirmName: ` ${agent.name} ` });
    await expect(client.agents.get({ id: agent.id })).rejects.toMatchObject({
      code: 'agent.not_found',
    });
  },
  'agents.duplicate': async (client) => {
    const agent = await drivenAgent(client);
    const { value } = await client.agents.duplicate({ id: agent.id });
    expect(value.id).not.toBe(agent.id);
    expect(value.name).not.toBe(agent.name);
    expect(value.role).toBe(agent.role);
    const named = await client.agents.duplicate({ id: agent.id, name: 'Behaviour copy' });
    expect(named.value.name).toBe('Behaviour copy');
  },
  'agents.renameTemplate': async (client) => {
    const agent = await drivenAgent(client);
    const first = await client.agents.saveTemplate({ source: { agentId: agent.id }, name: 'One' });
    const second = await client.agents.saveTemplate({ source: { agentId: agent.id }, name: 'Two' });
    const renamed = await client.agents.renameTemplate({ id: first.value.id, name: 'Uno' });
    expect(renamed.value.name).toBe('Uno');
    await expect(
      client.agents.renameTemplate({ id: second.value.id, name: 'Uno' }),
    ).rejects.toMatchObject({ code: 'template.name_taken' });
    const names = (await client.agents.templates({})).map((template) => template.name);
    expect(names).toEqual(expect.arrayContaining(['Uno', 'Two']));
  },
  'agents.deleteTemplate': async (client) => {
    const agent = await drivenAgent(client);
    const { value } = await client.agents.saveTemplate({
      source: { agentId: agent.id },
      name: 'Bin',
    });
    await client.agents.deleteTemplate({ id: value.id });
    const ids = async () => (await client.agents.templates({})).map((template) => template.id);
    expect(await ids()).not.toContain(value.id);
    await expect(client.agents.deleteTemplate({ id: value.id })).rejects.toMatchObject({
      code: 'template.not_found',
    });
    await client.agents.restoreTemplate({ id: value.id });
    expect(await ids()).toContain(value.id);
  },
  'onboarding.complete': async (client) => {
    const first = await client.onboarding.complete({ skipped: true, idempotencyKey: KEY });
    const again = await client.onboarding.complete({ skipped: true, idempotencyKey: KEY });
    expect(again).toEqual(first);
    expect((await client.onboarding.status({})).firstRun).toBe(false);
  },
};

describe('behaviour list (L28 §5.4)', () => {
  it('names ten commands, each with a scripted scenario', () => {
    expect(list.commands).toHaveLength(10);
    for (const command of list.commands) expect(SCENARIOS[command], command).toBeDefined();
  });
});

describe('a mock that leaves a state out (R4574)', () => {
  it.each([
    ['secrets.cancelRequested', 'secure-form.cancelled'],
    ['secrets.submitRequested', 'secure-form.submitted'],
    ['vault.setup', 'vault.unlocked'],
  ])(
    'L28 AC 3: %s fails without the state %s, although every shape is right',
    async (command, skip) => {
      const scenario = SCENARIOS[command];
      expect(scenario).toBeDefined();
      for (const left of ['', skip]) {
        const backend = await mockWithout(left, 'team');
        try {
          const work = scenario?.(backend.client, MOCK_MODEL, 'mock');
          if (left === '') await work;
          // A wrong shape would be a `ContractViolation`, and this is an expectation of the case.
          else await expect(work).rejects.toMatchObject({ name: 'AssertionError' });
        } finally {
          await backend.close();
        }
      }
    },
  );
});

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`behaviour cases on the ${leg.name} Core`, () => {
    let backend: ContractBackend | undefined;
    const start = async (project = false) => {
      backend = await leg.factory('team', { project });
      if (project) await registerProject(backend);
      return backend;
    };
    afterEach(async () => {
      // A factory that failed has already stopped its Core.
      await backend?.close();
      backend = undefined;
    });

    it('a first start reports coreEpoch 1 (L01 §3.1), as the desktop Core does', async () => {
      const { client } = await start();
      const hello = await client.system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      });
      expect(hello.coreEpoch).toBe(1);
    });

    const regressions = [
      'app.chooseFolder',
      'code.updateProject',
      'skills.export',
      'conversations.create',
      'memory.create',
      'memory.clear',
      'knowledge.addRepo',
      'secrets.cancelRequested',
      'secrets.submitRequested',
    ];
    for (const command of new Set([...list.commands, ...regressions])) {
      it(`L30 AC 2: ${command}`, async () => {
        const scenario = SCENARIOS[command];
        if (!scenario) throw new Error(`no scenario for ${command}`);
        const { client, model } = await start(command === 'code.updateProject');
        if (!model) throw new Error('a team backend names a model');
        await scenario(client, model, leg.name);
      });
    }
  });
}

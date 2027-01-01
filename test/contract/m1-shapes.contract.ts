import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { KodaClient } from '@koda/contracts/rpc';
import { meta } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { validatingClient } from './validating-client';
import { checkStorage } from './m1-storage';
import { checkSupport } from './m1-support';
import { checkVault } from './m1-vault';
import type { ContractModel } from './seed';
import { LEGS, loadMockCore, type ContractBackend } from './transport';

const KEY = '01JM0CK0000000000000000077';
const RUN_KEY = '01JM0CK0000000000000000078';
const UNKNOWN_AGENT = 'agt_01JM0CK00000000000000000ZZ';
const DRAFT_KEY = '01JM0CK0000000000000000079';

interface Outcome {
  path: string;
  ok: boolean;
  code?: string;
}

/**
 * A representative sequence over every M1 procedure the mock implements (L28 §5.4 shape cases),
 * on a backend seeded with the starter team (`seed.ts`; `onboarding.starterTeam` and
 * `onboarding.createTeam` run there).
 * Each call goes through the validating client, so its input and output are parsed with the real
 * schemas; the outcomes (ok or error code) and the feed topics are compared across legs.
 */
async function script(
  client: KodaClient,
  model: ContractModel,
): Promise<{ outcomes: Outcome[]; topics: string[]; folder: string }> {
  const outcomes: Outcome[] = [];
  const step = async <T>(path: string, run: () => Promise<T>): Promise<T | undefined> => {
    try {
      const value = await run();
      outcomes.push({ path, ok: true });
      return value;
    } catch (error) {
      outcomes.push({ path, ok: false, code: (error as { code?: string }).code ?? 'unknown' });
      return undefined;
    }
  };

  await step('system.ping', () => client.system.ping({ nonce: 'n' }));
  const hello = await step('system.hello', () =>
    client.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    }),
  );
  await step('system.boot', () => client.system.boot({}));
  await step('system.health', () => client.system.health({}));
  await step('system.activity', () => client.system.activity({}));
  await step('system.v1.version', () => client.system.v1.version({}));
  await step('system.v1.metrics', () => client.system.v1.metrics({}));
  await step('vault.status', () => client.vault.status({}));
  // A passphrase works on both legs whatever the host's key store (a headless Linux real Core has
  // none, so `safe-storage` would answer `vault.unavailable` there and succeed on the mock).
  await step('vault.setup', () =>
    client.vault.setup({ method: 'passphrase', passphrase: 'correct horse battery staple' }),
  );
  const head = hello?.changeSeqHead ?? 0;

  const all = await step('settings.all', () => client.settings.all({}));
  await step('settings.set', () => client.settings.set({ key: 'theme', value: 'light' }));
  await step('settings.set', () => client.settings.set({ key: 'no.such.key', value: 1 }));
  await step('settings.reset', () => client.settings.reset({ keys: ['theme'] }));
  await step('settings.importLegacy', () =>
    client.settings.importLegacy({ preferences: { theme: 'dark', density: 'compact' } }),
  );
  await step('settings.legacyReview', () => client.settings.legacyReview({}));
  await step('settings.dismissLegacyReview', () => client.settings.dismissLegacyReview({}));
  await step('settings.shortcuts', () => client.settings.shortcuts({}));
  await step('settings.setShortcut', () =>
    client.settings.setShortcut({ id: 'new-tab', keys: ['mod', 'J'] }),
  );
  // Needs main's folder dialog: a headless real Core answers `core.no_host`, the mock (the web
  // build's stand-in for the dialog) a path. Checked per leg, outside the cross-leg comparison.
  const folder = await client.app.chooseFolder({ purpose: 'workspace' }).then(
    (answer) => ('path' in answer.value ? 'path' : 'cancelled'),
    (error: unknown) => (error as { code?: string }).code ?? 'unknown',
  );
  await step('profile.get', () => client.profile.get({}));
  await step('profile.update', () => client.profile.update({ name: 'Ana Lima' }));
  await step('onboarding.status', () => client.onboarding.status({}));
  await step('onboarding.starterTeam', () => client.onboarding.starterTeam({}));
  await step('onboarding.createTeam', () =>
    client.onboarding.createTeam({
      starters: [{ id: 'lead', name: 'Starter lead', role: 'Coordinator' }],
      idempotencyKey: RUN_KEY,
    }),
  );
  await step('onboarding.complete', () =>
    client.onboarding.complete({ skipped: true, idempotencyKey: KEY }),
  );

  const agents = await step('agents.list', () => client.agents.list({}));
  await step('agents.get', () => client.agents.get({ id: UNKNOWN_AGENT }));
  // Drive an agent that is not the workspace lead (L10 §5.11), as `seed.ts` explains.
  const lead = all?.workspace['workspace.leadAgentId'];
  const first = agents?.items.find((row) => row.id !== lead);
  if (first) {
    const agent = await step('agents.get', () => client.agents.get({ id: first.id }));
    await step('agents.update', () =>
      client.agents.update({
        id: first.id,
        rev: agent?.rev ?? 1,
        patch: { description: 'Edited' },
      }),
    );
    await step('agents.update', () =>
      client.agents.update({ id: first.id, rev: 1, patch: { description: 'Stale' } }),
    );
    await agentExtras(client, step, first.id, model);
    await step('agents.pause', () => client.agents.pause({ id: first.id }));
    await step('agents.resume', () => client.agents.resume({ id: first.id }));
    await step('agents.resume', () => client.agents.resume({ id: first.id }));
    const order = (agents?.items ?? []).map((row) => row.id).reverse();
    await step('agents.reorder', () => client.agents.reorder({ ids: order }));
    // Not every non-archived agent: refused (L10 §3.2).
    await step('agents.reorder', () => client.agents.reorder({ ids: [first.id] }));
    const dm = await step('conversations.create', () =>
      client.conversations.create({ kind: 'dm', agentIds: [first.id] }),
    );
    await step('conversations.create', () =>
      client.conversations.create({ kind: 'channel', agentIds: [first.id] }),
    );
    const id = dm?.value.id;
    if (id) {
      await step('conversations.get', () => client.conversations.get({ id }));
      await step('conversations.update', () => client.conversations.update({ id, pinned: true }));
      await step('conversations.markUnread', () => client.conversations.markUnread({ id }));
      await step('conversations.markRead', () => client.conversations.markRead({ id }));
      await step('conversations.finish', () => client.conversations.finish({ id }));
      await step('conversations.archive', () => client.conversations.archive({ id }));
      await step('conversations.reopen', () => client.conversations.reopen({ id }));
      await step('conversations.delete', () => client.conversations.delete({ id }));
    }
    await step('agents.archive', () => client.agents.archive({ id: first.id }));
    await step('agents.unarchive', () => client.agents.unarchive({ id: first.id }));
    await step('agents.delete', () => client.agents.delete({ id: first.id, confirmName: 'nope' }));
    await step('agents.delete', () =>
      client.agents.delete({ id: first.id, confirmName: agent?.name ?? '' }),
    );
  }
  await step('conversations.list', () => client.conversations.list({}));
  await step('search.query', () => client.search.query({ q: 'a' }));
  // The bell's rows (L25 §3.1): an empty workspace has none on either leg.
  await step('inbox.latest', () => client.inbox.latest({}));

  const topics: string[] = [];
  const feed = await step('feed.changes', () =>
    client.feed.changes({ after: head, streamId: 'contract-feed-01' }),
  );
  if (feed) {
    const end = (
      await client.system.hello({
        contractVersion: CONTRACT_VERSION,
        client: { kind: 'dev', version: '1' },
      })
    ).changeSeqHead;
    for (let cursor = head; cursor < end;) {
      const next = await feed.next();
      if (next.done) break;
      if (next.value.type !== 'items') break;
      for (const item of next.value.items) topics.push(item.topic);
      cursor = next.value.cursor;
    }
    await step('streams.ack', () =>
      client.streams.ack({ streamId: 'contract-feed-01', cursor: end }),
    );
    await step('streams.cancel', () => client.streams.cancel({ streamId: 'contract-feed-01' }));
    await feed.return(undefined);
  }
  return { outcomes, topics: [...new Set(topics)].sort(), folder };
}

type Step = <T>(path: string, run: () => Promise<T>) => Promise<T | undefined>;

/** A creation form (L10 §3.1) with a chosen connection id, so both legs can create from it. */
function form(
  name: string,
  model: ContractModel,
  instructions = 'You review pull requests carefully.',
): CreationForm {
  return {
    templateId: null,
    name,
    role: 'Reviewer',
    description: '',
    mascot: { seed: 'contract-seed', shape: 'cloud', hue: 'iris', accessory: 'none' },
    providerId: model.providerId,
    modelId: model.modelId,
    effort: 'medium',
    instructions,
    tools: [{ integrationId: 'github', access: 'read', requiresApproval: true }],
    skills: [],
    disabledSkills: [],
    knowledge: [],
  };
}

/** Templates, drafts, create, duplicate and instruction history (L10 §3, §5.1–§5.3, §5.8). */
async function agentExtras(
  client: KodaClient,
  step: Step,
  id: string,
  model: ContractModel,
): Promise<void> {
  await step('agents.activity', () => client.agents.activity({ id }));
  await step('agents.update', () =>
    client.agents.get({ id }).then((agent) =>
      client.agents.update({
        id,
        rev: agent.rev,
        patch: { instructions: 'A second version of the instructions.' },
      }),
    ),
  );
  const versions = await step('agents.instructionVersions', () =>
    client.agents.instructionVersions({ id }),
  );
  const oldest = versions?.at(-1)?.version ?? 1;
  await step('agents.restoreInstructions', () =>
    client.agents.restoreInstructions({ id, version: oldest }),
  );
  await step('agents.restoreInstructions', () =>
    client.agents.restoreInstructions({ id, version: 999 }),
  );
  await step('agents.validate', () =>
    client.agents.validate({ step: 'all', form: { ...form('', model), instructions: 'short' } }),
  );
  await step('agents.draft', () => client.agents.draft({}));
  const draft = await step('agents.saveDraft', () =>
    client.agents.saveDraft({ step: 'identity', form: form('Drafted', model) }),
  );
  await step('agents.draft', () => client.agents.draft({}));
  await step('agents.create', () =>
    client.agents.create({ form: { ...form('No model', model), providerId: '' } }),
  );
  const created = await step('agents.create', () =>
    client.agents.create({
      form: form('Contract reviewer', model),
      saveAsTemplate: { name: 'Contract template' },
      ...(draft ? { draftId: draft.value.id } : {}),
    }),
  );
  await step('agents.draft', () => client.agents.draft({}));
  const discard = await step('agents.saveDraft', () =>
    client.agents.saveDraft({
      step: 'start',
      form: form('Again', model),
      idempotencyKey: DRAFT_KEY,
    }),
  );
  if (discard)
    await step('agents.discardDraft', () => client.agents.discardDraft({ id: discard.value.id }));
  if (created) {
    const copy = await step('agents.duplicate', () =>
      client.agents.duplicate({ id: created.value.id }),
    );
    await step('agents.duplicate', () =>
      client.agents.duplicate({ id: created.value.id, name: 'Contract reviewer' }),
    );
    const saved = await step('agents.saveTemplate', () =>
      client.agents.saveTemplate({ source: { agentId: created.value.id }, name: 'From agent' }),
    );
    await step('agents.saveTemplate', () =>
      client.agents.saveTemplate({ source: { form: form('Form', model) }, name: 'From agent' }),
    );
    await step('agents.templates', () => client.agents.templates({}));
    if (saved) {
      const tpl = saved.value.id;
      await step('agents.renameTemplate', () =>
        client.agents.renameTemplate({ id: tpl, name: 'Contract template' }),
      );
      await step('agents.renameTemplate', () =>
        client.agents.renameTemplate({ id: tpl, name: 'Renamed' }),
      );
      await step('agents.deleteTemplate', () => client.agents.deleteTemplate({ id: tpl }));
      await step('agents.deleteTemplate', () => client.agents.deleteTemplate({ id: tpl }));
      await step('agents.restoreTemplate', () => client.agents.restoreTemplate({ id: tpl }));
    }
    const grants = async () => (await client.integrations.get({ id: 'github' })).grants;
    const current = await grants();
    for (const extra of [created.value, copy?.value]) {
      expect(current.find((g) => g.agentId === extra?.id)).toEqual({
        agentId: extra?.id,
        access: 'read',
        askFirst: true,
        replyInPlace: false,
      });
    }
    const limited = await client.agents.update({
      id: created.value.id,
      rev: created.value.rev,
      patch: { tools: [{ integrationId: 'github', access: 'off', requiresApproval: false }] },
    });
    expect(limited.value.rev).toBe(created.value.rev + 1);
    const changed = await grants();
    expect(changed.find((g) => g.agentId === created.value.id)).toMatchObject({
      access: 'off',
      askFirst: true,
      replyInPlace: false,
    });
    expect(changed.find((g) => g.agentId === copy?.value.id)).toMatchObject({ access: 'read' });
    // Leave the agent set as the seed made it, so the scenario below sees the same rows.
    for (const extra of [copy?.value, created.value]) {
      if (!extra) continue;
      await client.agents.delete({ id: extra.id, confirmName: extra.name });
      expect((await grants()).some((g) => g.agentId === extra.id)).toBe(false);
    }
  }
}

const results = new Map<string, Awaited<ReturnType<typeof script>>>();

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`M1 shapes on the ${leg.name} Core (L28 §5.4)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    beforeAll(async () => {
      backend = await leg.factory('team');
    }, 30_000);
    afterAll(async () => {
      // A factory that failed has already stopped its Core.
      await backend?.close();
      backend = undefined;
    });

    it('L30 AC 2: every implemented procedure answers in the contract shapes', async () => {
      const { model } = ready();
      if (!model) throw new Error('a team backend names a model');
      const result = await script(ready().client, model);
      results.set(leg.name, result);
      await checkSupport(ready().client);
      await checkVault(ready());
      await checkStorage(ready().client);
      const called = new Set(ready().calls.map((call) => call.path));
      {
        const mock = await loadMockCore();
        for (const [path, since] of Object.entries(mock.MOCK_IMPLEMENTED)) {
          // M2 providers and the Secure Form have their own pass (`providers-canary.contract.ts`).
          if (
            path.startsWith('providers.') ||
            ['secrets.createForm', 'secrets.submitRequested', 'secrets.cancelRequested'].includes(
              path,
            )
          )
            continue;
          // Dedicated suites cover capabilities introduced from M3 onwards.
          if (['0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '0.10', '0.11', '0.12'].includes(since))
            continue;
          expect(called.has(path), `${path} not exercised`).toBe(true);
        }
      }
      expect(result.outcomes.filter((o) => !o.ok).map((o) => `${o.path} ${o.code}`)).toEqual([
        'settings.set settings.unknown_key',
        'agents.get agent.not_found',
        'agents.update db.conflict',
        'agents.restoreInstructions agent.version_not_found',
        'agents.create agent.invalid',
        'agents.duplicate agent.name_taken',
        'agents.renameTemplate template.name_taken',
        'agents.deleteTemplate template.not_found',
        'agents.resume agent.invalid_transition',
        'agents.reorder agent.invalid',
        'conversations.create conversation.kind_unsupported',
        'conversations.finish conversation.kind_unsupported',
        'agents.delete agent.confirm_mismatch',
      ]);
      expect(result.topics).toEqual([
        'agents',
        'conversations',
        'integrations',
        'memory',
        'profile',
        'settings',
        'templates',
        'tools',
        'vault',
      ]);
      // L26 §3 `app.chooseFolder`: answered by the mock; a Core without main has no dialog.
      expect(result.folder).toBe(leg.name === 'mock' ? 'path' : 'core.no_host');
    }, 30_000);
  });
}

describe.skipIf(!LEGS.every((leg) => leg.enabled))('mock and real agree (L28 §5.4)', () => {
  it('L30 AC 2: same outcomes and feed topics on both legs', () => {
    const shared = (leg: string) => {
      const { folder: _folder, ...rest } = results.get(leg) ?? { folder: '' };
      return rest;
    };
    expect(shared('mock')).toEqual(shared('real'));
  });
});

describe('mock coverage (L30 §5.2)', () => {
  it('L30 AC 2: capabilities list exactly the implemented procedures, with the contract since', async () => {
    const mock = await loadMockCore();
    const core = mock.createMockCore({ params: new URLSearchParams('live=off') });
    const { client } = validatingClient(core.client, 'mock');
    const hello = await client.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    });
    const expected = Object.entries(mock.MOCK_IMPLEMENTED).map(([path, since]) => {
      expect(path in meta, `${path} is not a contract procedure`).toBe(true);
      expect(since).toBe(meta[path as keyof typeof meta].since);
      return `${path}@${since}`;
    });
    expect([...hello.capabilities].sort()).toEqual(expected.sort());
  });
});

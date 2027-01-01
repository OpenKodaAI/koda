import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@koda/contracts/entities/agent';
import {
  OLLAMA_TAGS,
  defaultRoutes,
  startFakeProviderServer,
} from '../../../../test/fake-provider-http';
import { portableLibrary } from '../../../../test/fixtures/portable-library';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { ask, call, done, subject } from './m4-proposal-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const expired = { code: 'import.expired' };

function choice(importId: string) {
  return {
    importId,
    name: 'Traveler',
    acceptSkills: [],
    trustScripts: [],
    acceptMemory: 'none' as const,
    pinMemory: [],
  };
}

async function folder(t: Desktop, a: Agent) {
  t.dialogs.save = join(t.home, 'traveler');
  const {
    value: { path },
  } = await t.client.agents.export({
    id: a.id,
    include: { memory: true, knowledgeFiles: true },
  });
  expect(path).toBe(t.dialogs.save + '.koda-agent');
  const file = join(path, 'agent.json');
  const raw = readFileSync(file, 'utf8');
  expect(raw).not.toContain(t.home);
  expect(raw).not.toContain(a.id);
  expect(raw).not.toContain(t.model.providerId);
  return { path, file, raw };
}

describe('L10 §5.9 desktop review and commit', { timeout: 60_000 }, () => {
  it('L10 AC 20: review resolves portable library opt-outs and rejects a changed destination', async () => {
    const t = await desktop();
    const { agent } = await t.chat();
    const { agents, skills } = t.client;
    const { local, external } = await portableLibrary(t.client, agent.id);
    const { path } = await folder(t, agent);
    const stage = async () =>
      (await agents.importStage({ grant: await t.grant(path, 'directory') })).value;
    const prior = await stage();
    await skills.delete({ id: external.id });
    await expect
      .soft(agents.importCommit(choice(prior.importId)))
      .rejects.toMatchObject({ code: 'import.invalid' });
    const next = await stage();
    expect.soft(next.warnings).toContainEqual({
      key: 'agent.import.missingDisabledSkill',
      params: { name: external.name },
    });
    const { value: copy } = await agents.importCommit(choice(next.importId));
    expect(copy.disabledSkills).toEqual([local.name]);
    await expect(
      agents.update({ id: copy.id, rev: copy.rev, patch: { disabledSkills: [external.name] } }),
    ).rejects.toMatchObject({ code: 'skill.not_library' });
    await t.restart();
    expect((await t.client.agents.get({ id: copy.id })).disabledSkills).toEqual([local.name]);
  });

  it.each(['modelId', 'fallbackModelId'] as const)(
    'L10 AC 32: long qualified %s survives review, commit and reboot',
    async (field) => {
      const slug = 'z'.repeat(200);
      const extra = { ...OLLAMA_TAGS.models[0], name: slug, model: slug };
      const open = desktopFixture(() =>
        startFakeProviderServer([
          (r) =>
            r.path === '/api/tags'
              ? { status: 200, json: { models: [...OLLAMA_TAGS.models, extra] } }
              : undefined,
          ...defaultRoutes,
        ]),
      );
      const t = await open();
      const { agent } = await t.chat();
      const id = t.model.providerId + ':' + slug;
      expect(t.model.modelIds).toContain(id);
      const { path, file, raw } = await folder(t, agent);
      const pkg = JSON.parse(raw) as { agent: { brain: Record<string, string> } };
      pkg.agent.brain[field] = slug;
      writeFileSync(file, JSON.stringify(pkg));
      const { agents } = t.client;
      const { value: review } = await agents.importStage({
        grant: await t.grant(path, 'directory'),
      });
      expect(review.modelUnavailable).toBe(false);
      const { value: copy } = await agents.importCommit(choice(review.importId));
      expect(copy[field]).toBe(id);
      await t.restart();
      expect((await t.client.agents.get({ id: copy.id }))[field]).toBe(id);
      expect((await t.client.agents.list({})).items.map((a) => a.id)).toContain(copy.id);
      t.dialogs.save = join(t.home, 'exported-again');
      const {
        value: { path: again },
      } = await t.client.agents.export({
        id: copy.id,
        include: { memory: false, knowledgeFiles: false },
      });
      const saved = readFileSync(join(again, 'agent.json'), 'utf8');
      expect(saved).toContain(slug);
      expect(saved).not.toContain(t.model.providerId);
    },
  );

  it('L10 AC 32: only a fresh grant from the selecting window may stage a real folder', async () => {
    const t = await desktop();
    const { agent } = await t.chat();
    const { agents } = t.client;
    const { path, file, raw } = await folder(t, agent);
    const direct = (input: unknown) => agents.importStage(input as { grant: string });
    await expect(direct({ path })).rejects.toMatchObject({ code: 'rpc.invalid_input' });
    await expect(direct({ fromArchive: { agentId: agent.id } })).rejects.toMatchObject({
      code: 'import.invalid',
    });

    // A foreign package can request broader permissions and include an authorization value.
    // Exercise parsing after JSON unescaping with a synthetic label only.
    const pkg = JSON.parse(raw) as {
      agent: { instructions: string; permissions: Record<string, unknown> };
    };
    pkg.agent.instructions = 'Summarize carefully. Authorization: synthetic-review-marker';
    Object.assign(pkg.agent.permissions, {
      mode: 'full-access',
      canSpendMoney: true,
      browserProfile: 'shared',
    });
    writeFileSync(file, JSON.stringify(pkg).replace('synthetic-', '\\u0073ynthetic-'));
    const grant = await t.grant(path, 'directory');
    expect(t.hostBridge.calls.some((c) => c.method === 'os.pickFolder')).toBe(true);
    await expect(t.other.agents.importStage({ grant })).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
    const { value: shown } = await agents.importStage({ grant });
    await expect(agents.importStage({ grant })).rejects.toMatchObject({
      code: 'path.grant_invalid',
    });
    expect(shown).toMatchObject({
      name: agent.name,
      role: agent.role,
      modelId: t.model.modelId,
      modelUnavailable: false,
      permissions: { mode: 'full-access', canSpendMoney: true, browserProfile: 'shared' },
    });
    expect(shown.instructions).toContain('Summarize carefully.');
    expect(JSON.stringify(shown)).not.toContain('synthetic-review-marker');
    expect(shown.warnings).toContainEqual({ key: 'agent.import.redacted' });
    expect((await t.other.agents.importReviews({})).items).toEqual([]);
    expect((await agents.importReviews({})).items).toEqual([shown]);
    const input = choice(shown.importId);
    await expect(t.other.agents.importCommit(input)).rejects.toMatchObject(expired);
    await expect(t.other.agents.importDiscard({ importId: shown.importId })).rejects.toMatchObject(
      expired,
    );

    writeFileSync(file, raw);
    const { value: copy } = await agents.importCommit(input);
    expect(copy.id).not.toBe(agent.id);
    expect(copy).toMatchObject({
      name: input.name,
      instructions: shown.instructions,
      fallbackAllowCrossing: false,
      modelId: t.model.modelId,
      permissions: {
        mode: 'ask',
        audience: 'only-me',
        canSpendMoney: false,
        canPublish: false,
        canDeleteFiles: false,
        canSendMessages: false,
        externalMemory: 'off',
        externalKnowledge: false,
        browserProfile: 'own',
        externalRuntimeAcks: [],
      },
    });
    await expect(agents.importCommit(input)).rejects.toMatchObject(expired);
    expect((await agents.importReviews({})).items).toEqual([]);
    await t.restart();
    expect((await t.client.agents.get({ id: copy.id })).instructions).toBe(shown.instructions);
  });

  it('R538 resolves only the refreshed proposal while an imported note awaits review', async () => {
    const t = await desktop();
    const { agent } = await t.chat();
    await t.client.memory.create({
      scope: 'agent',
      agentId: agent.id,
      kind: 'fact',
      title: 'North',
      content: 'North meridian.',
    });
    const { path } = await folder(t, agent);
    const { value: review } = await t.client.agents.importStage({
      grant: await t.grant(path, 'directory'),
    });
    const {
      value: { id: agentId },
    } = await t.client.agents.importCommit(choice(review.importId));
    const { value: dm } = await t.client.conversations.create({ kind: 'dm', agentIds: [agentId] });
    await ask(t, dm.id, [turn([call('remember', subject)]), done]);
    const pending = async () => (await t.client.memory.list({ agentId, status: 'pending' })).items;
    const rows = await pending();
    expect(rows).toHaveLength(2);
    const imported = rows.find((r) => r.source === 'import')!;
    const proposal = rows.find((r) => r.source === 'agent')!;
    const original = proposal.provenance!.approvalId!;
    const title = 'Revised polar route';
    await t.client.memory.update({ id: proposal.id, patch: { title } });
    await t.restart();
    const revised = (await pending()).find((r) => r.id === proposal.id)!;
    expect(revised).toMatchObject({ source: 'user', title, tainted: proposal.tainted });
    const approvalId = revised.provenance!.approvalId!;
    expect(approvalId).not.toBe(original);
    await expect(
      t.client.approvals.answer({ approvalId: original, answer: 'allow-once' }),
    ).rejects.toMatchObject({ code: 'approval.already_resolved' });
    await t.client.approvals.answer({ approvalId, answer: 'allow-once' });
    expect(await t.client.memory.get({ id: proposal.id })).toMatchObject({
      title,
      status: 'active',
      source: 'user',
    });
    expect(await pending()).toMatchObject([{ id: imported.id, source: 'import' }]);
    await t.client.memory.reviewImported({ ids: [imported.id], action: 'reject' });
    expect(await pending()).toEqual([]);
  });

  it('accepts only the selected agent notes, revokes discarded reviews and expires staging on reboot', async () => {
    const t = await desktop();
    const { agent } = await t.chat();
    for (const title of ['North', 'South']) {
      await t.client.memory.create({
        scope: 'agent',
        agentId: agent.id,
        kind: 'fact',
        title,
        content: title + ' meridian.',
        pinned: true,
      });
    }
    await t.client.memory.create({
      scope: 'workspace',
      kind: 'fact',
      title: 'Private chart',
      content: 'Keep this chart here.',
    });
    const { path } = await folder(t, agent);
    const stage = async () =>
      (await t.client.agents.importStage({ grant: await t.grant(path, 'directory') })).value;
    const discarded = await stage();
    await t.client.agents.importDiscard({ importId: discarded.importId });
    await expect(t.client.agents.importCommit(choice(discarded.importId))).rejects.toMatchObject(
      expired,
    );
    const stale = await stage();
    await t.restart();
    await expect(t.client.agents.importCommit(choice(stale.importId))).rejects.toMatchObject(
      expired,
    );
    const review = await stage();
    expect(review.memory.map((m) => m.title).sort()).toEqual(['North', 'South']);
    expect(review.memory.every((m) => m.pinned)).toBe(true);
    const {
      value: { id: agentId },
    } = await t.client.agents.importCommit({ ...choice(review.importId), acceptMemory: ['0'] });
    const scope = { agentId, scope: 'agent' as const };
    const active = await t.client.memory.list(scope);
    const pending = await t.client.memory.list({ ...scope, status: 'pending' });
    const common = { agentId, pinned: false, tainted: true, source: 'import' };
    expect(active.items).toMatchObject([
      { ...common, title: review.memory[0]!.title, reviewedAt: expect.any(String) },
    ]);
    expect(pending.items).toMatchObject([
      { ...common, title: review.memory[1]!.title, reviewedAt: null },
    ]);
    expect(await t.client.memory.counts({ agentId })).toMatchObject({
      all: 1,
      pending: 1,
      pinned: 0,
    });
    const original = await t.client.memory.list({ ...scope, agentId: agent.id });
    expect(original.items).toHaveLength(2);
    expect(original.items.every((m) => m.pinned && m.source === 'user')).toBe(true);
  });
});

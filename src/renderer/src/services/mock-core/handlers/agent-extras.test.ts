import { describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import { KodaError } from '@koda/contracts/errors';
import { createMockCore, fixtureId } from '..';

import { fileUpload, installCrypto } from '../context/test-files';
installCrypto();
const PROVIDER = fixtureId('prv', 'anthropic');
const core = (seed = 'default') =>
  createMockCore({ params: new URLSearchParams(`live=off&seed=${seed}`) });

async function code(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  if (!(error instanceof KodaError)) throw new Error('expected a KodaError');
  return error.code;
}

function form(name: string): CreationForm {
  return {
    templateId: null,
    name,
    role: 'Reviewer',
    description: '',
    mascot: { seed: 'iris', shape: 'cloud', hue: 'iris', accessory: 'none' },
    providerId: PROVIDER,
    modelId: 'claude-sonnet-5-5',
    effort: 'medium',
    instructions: '# Role\nYou review pull requests.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
  };
}

it('L10 creates knowledge items and own skills with the agent and consumes the uploaded file once', async () => {
  const mock = core();
  const client = mock.client;
  const file = await fileUpload(mock, 'note.md', 'Real text');
  const creation = form('Iris');
  creation.knowledge = [
    {
      name: file.name,
      kind: 'file',
      location: file.name,
      sizeBytes: file.sizeBytes,
      uploadId: file.uploadId,
    },
    { kind: 'link', name: 'Example', location: 'https://example.test/guide' },
  ];
  creation.skills = [
    {
      name: 'style',
      title: 'Style',
      description: 'Check project style.',
      instructions: 'Read all docs.',
      files: [],
      tools: [],
    },
  ];
  const {
    value: { id: agentId },
  } = await client.agents.create({ form: creation });
  const files = await client.knowledge.list({ agentId });
  expect(files).toHaveLength(2);
  const itemId = files.find((row) => row.name === file.name)!.id;
  expect((await client.knowledge.chunk({ itemId, chunk: 1 })).text).toContain('Real text');
  expect((await client.skills.list({ scope: 'agent', agentId })).items[0]?.name).toBe('style');
  await expect(
    client.agents.create({ form: { ...creation, name: 'Second' } }),
  ).rejects.toHaveProperty('code');
  expect((await client.agents.list({})).items.map((row) => row.name)).not.toContain('Second');
  mock.dispose();
});
describe('mock agents.* creation, templates and history (L10 §5.1–§5.3, §5.8)', () => {
  it('serves the fixture templates newest first under tpl_ ids', async () => {
    const templates = await core().client.agents.templates({});
    expect(templates.map((row) => row.name)).toEqual(['PR reviewer', 'Release notes']);
    expect(templates[0]?.id).toMatch(/^tpl_/);
    expect(templates[0]?.providerId).toBe(fixtureId('prv', 'openai'));
  });

  it('creates an agent, saves the form as a template and clears the draft it came from', async () => {
    const mock = core();
    const draft = await mock.client.agents.saveDraft({ step: 'review', form: form('Iris') });
    const created = await mock.client.agents.create({
      form: form('Iris'),
      draftId: draft.value.id,
      saveAsTemplate: { name: 'PR reviewer' },
    });
    expect(created.value).toMatchObject({ name: 'Iris', providerId: PROVIDER, rev: 1 });
    expect(created.value.storage.outputDir).toBe('/home/you/Koda/agents/iris');
    expect(await mock.client.agents.draft({})).toBeNull();
    const names = (await mock.client.agents.templates({})).map((row) => row.name);
    expect(names[0]).toBe('PR reviewer 2');
  });

  it('refuses a taken name alone with agent.name_taken and a missing model with agent.invalid', async () => {
    const mock = core();
    expect(await code(mock.client.agents.create({ form: form('Nova') }))).toBe('agent.name_taken');
    expect(
      await code(mock.client.agents.create({ form: { ...form('Iris'), providerId: '' } })),
    ).toBe('agent.invalid');
    const { errors } = await mock.client.agents.validate({ step: 'identity', form: form('nová') });
    expect(errors).toEqual({ name: 'nameTaken' });
  });

  it('duplicates with " copy" and a fresh seed; renames, deletes and restores a template', async () => {
    const mock = core();
    const nova = fixtureId('agt', 'nova');
    const copy = await mock.client.agents.duplicate({ id: nova });
    expect(copy.value.name).toBe('Nova copy');
    expect(copy.value.mascot.seed).not.toBe(mock.state.agent(nova).mascot.seed);
    const [first] = await mock.client.agents.templates({});
    if (!first) throw new Error('no template');
    expect(
      await code(mock.client.agents.renameTemplate({ id: first.id, name: 'release NOTES' })),
    ).toBe('template.name_taken');
    await mock.client.agents.deleteTemplate({ id: first.id });
    expect(await mock.client.agents.templates({})).toHaveLength(1);
    await mock.client.agents.restoreTemplate({ id: first.id });
    expect(await mock.client.agents.templates({})).toHaveLength(2);
  });

  it('versions instructions on update and restores an older one as the newest', async () => {
    const mock = core();
    const nova = fixtureId('agt', 'nova');
    const before = mock.state.agent(nova);
    await mock.client.agents.update({
      id: nova,
      rev: before.rev,
      patch: { instructions: 'A second version of the instructions.' },
    });
    const versions = await mock.client.agents.instructionVersions({ id: nova });
    expect(versions.map((row) => row.version)).toEqual([2, 1]);
    const restored = await mock.client.agents.restoreInstructions({ id: nova, version: 1 });
    expect(restored.value.instructionsVersion).toBe(3);
    expect(restored.value.instructions).toBe(before.instructions);
  });

  it('app.chooseFolder answers the next demo folder after the current one', async () => {
    const mock = core();
    const answer = await mock.client.app.chooseFolder({ purpose: 'workspace' });
    expect(answer.value).toEqual({ path: '/home/you/Projects/acme' });
  });
});

it('L30 AC 2: agent commands publish and retire grants in both read models', async ({
  onTestFinished,
}) => {
  const mock = core();
  onTestFinished(mock.dispose);
  const { agents, integrations } = mock.client;
  const id = 'github';
  const read = { integrationId: id, access: 'read' as const, requiresApproval: true };
  const { value: a } = await agents.create({ form: { ...form('Atlas'), tools: [read] } });
  const get = () => integrations.get({ id });
  const original = await get();
  expect(original.grants).toContainEqual({
    agentId: a.id,
    access: 'read',
    askFirst: true,
    replyInPlace: false,
  });
  expect(original.accounts.find((row) => row.isDefault)?.agentIds).toContain(a.id);
  const { value: copy } = await agents.duplicate({ id: a.id });
  const duplicated = await get();
  expect(duplicated.grants.find((g) => g.agentId === copy.id)).toMatchObject({ access: 'read' });
  expect(duplicated.accounts.map((item) => item.agentIds.includes(copy.id))).toEqual(
    duplicated.accounts.map((item) => item.agentIds.includes(a.id)),
  );
  const { value: changed } = await agents.update({
    id: a.id,
    rev: a.rev,
    patch: { tools: [{ ...read, access: 'off' }] },
  });
  expect(changed.rev).toBe(a.rev + 1);
  const limited = await get();
  expect(limited.agentIds).not.toContain(a.id);
  expect(limited.grants.find((g) => g.agentId === a.id)).toMatchObject({ access: 'off' });
  expect(limited.agentIds).toContain(copy.id);
  for (const row of [a, copy]) await agents.delete({ id: row.id, confirmName: row.name });
  const end = await get();
  for (const row of [a, copy]) {
    expect(end.agentIds).not.toContain(row.id);
    expect(end.grants.some((g) => g.agentId === row.id)).toBe(false);
  }
});

it('L16 §2.2: copying retains explicit GitHub links and never borrows a bridge', async ({
  onTestFinished,
}) => {
  const mock = core();
  onTestFinished(mock.dispose);
  const { agents, integrations } = mock.client;
  const read = { integrationId: 'github', access: 'read' as const, requiresApproval: true };
  const bridge = { ...read, integrationId: 'telegram' };
  const created = await agents.create({ form: { ...form('Delta'), tools: [bridge, read] } });
  const { id, rev } = created.value;
  const unchanged = await agents.update({ id, rev, patch: { tools: [read] } });
  expect(unchanged.changeSeq).toBe(created.changeSeq + 1);
  const github = await integrations.get({ id: read.integrationId });
  const other = github.accounts.find((row) => !row.isDefault);
  if (!other) throw new Error('Expected two GitHub accounts');
  await integrations.setDefaultAccount({ id: read.integrationId, accountId: other.id });
  const { value: copy } = await agents.duplicate({ id });
  const next = await integrations.get({ id: read.integrationId });
  expect(next.accounts.filter((a) => a.agentIds.includes(copy.id)).map((a) => a.id)).toEqual(
    github.accounts.filter((a) => a.agentIds.includes(id)).map((a) => a.id),
  );
  expect(next.accounts.find((a) => a.id === other.id)?.agentIds).not.toContain(copy.id);
  const telegram = await integrations.get({ id: bridge.integrationId });
  expect(telegram.grants.some((row) => row.agentId === id)).toBe(true);
  expect(telegram.grants.some((row) => row.agentId === copy.id)).toBe(false);
  expect(copy.tools).toEqual([read]);
});

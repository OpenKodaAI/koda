import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureGit } from '../../../../test/fixtures/git';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, POLL } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L11 AC 9: keeps scoped pins across restart before the first embedding download', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { agent: other } = await t.chat('Navigator');
  const note = {
    kind: 'fact',
    title: 'Ithaca',
    content: 'Take the west passage.',
    pinned: true,
  } as const;
  await t.client.memory.create({ ...note, scope: 'agent', agentId: agent.id });
  await t.restart();
  expect(await t.client.memory.embeddingStatus({})).toMatchObject({
    active: null,
    building: null,
    mode: 'text-only',
  });
  expect((await t.client.memory.list({ scope: 'agent', agentId: agent.id })).items).toMatchObject([
    note,
  ]);
  expect((await t.client.memory.list({ scope: 'agent', agentId: other.id })).items).toEqual([]);
});

it('L11 AC 8: includes a text-only recall hit from the reader in the actual provider request', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const content = 'The western archipelago lies beyond Ithaca.';
  await t.client.memory.create({
    scope: 'agent',
    agentId: agent.id,
    title: 'Ithaca',
    content,
    kind: 'fact',
  });
  await t.load([turn([{ text: 'Noted.' }])]);
  const { value } = await t.client.sessions.send({
    conversationId,
    text: 'Ithaca',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(value.runId);
  expect(JSON.stringify((await t.calls())[0]?.['prompt'])).toContain(content);
});

it('L13 §5.2: reads only the granted repository commit through the Core process registry', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const root = join(t.home, 'reference');
  await mkdir(root);
  const git = await fixtureGit(root);
  await git('init', '-b', 'main');
  const path = join(root, 'notes.md');
  await writeFile(path, 'Arcturus is a bright star.');
  await git('add', '--', 'notes.md');
  await git(
    '-c',
    'user.name=Reference',
    '-c',
    'user.email=reference@example.test',
    'commit',
    '-m',
    'First',
  );
  await writeFile(path, 'Do not import an uncommitted note.');
  const grant = await t.grant(root, 'directory');
  const {
    value: { id },
  } = await t.client.knowledge.addRepo({ agentId: agent.id, source: { grant }, ref: 'main' });
  await expect
    .poll(async () => {
      t.clock.advance(0);
      const item = await t.client.knowledge.get({ id });
      return ['indexed', 'failed'].includes(item.status) ? item.status : undefined;
    }, POLL)
    .toBeDefined();
  expect(await t.client.knowledge.get({ id })).toMatchObject({ status: 'indexed' });
  const key = t.db.prepare('SELECT id FROM knowledge_chunks WHERE item_id=?').pluck().get(id);
  const { text } = await t.client.knowledge.chunk({ itemId: id, chunk: Number(key) });
  expect(text).toContain('Arcturus');
  expect(text).not.toContain('uncommitted');
});

it('L13 §5.2: only the selecting window can index a folder and its citation survives restart', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const path = join(t.home, 'reading');
  await mkdir(path);
  const text = 'Bilingual study of the Southern Cross.';
  await writeFile(join(path, 'atlas.md'), text);
  const input = { agentId: agent.id, grant: await t.grant(path, 'directory') };
  const invalid = { code: 'path.grant_invalid' };
  await expect(t.other.knowledge.addFolder(input)).rejects.toMatchObject(invalid);
  const {
    value: { id },
  } = await t.client.knowledge.addFolder(input);
  await expect(t.client.knowledge.addFolder(input)).rejects.toMatchObject(invalid);
  await expect
    .poll(async () => {
      t.clock.advance(0);
      return (await t.client.knowledge.get({ id })).status;
    }, POLL)
    .toBe('indexed');
  const chunk = Number(
    t.db.prepare('SELECT id FROM knowledge_chunks WHERE item_id=?').pluck().get(id),
  );
  expect(chunk).toBeGreaterThan(0);
  const read = () => t.client.knowledge.chunk({ itemId: id, chunk });
  expect((await read()).text).toContain(text);
  await t.restart();
  expect((await read()).text).toContain(text);
});
it('L12 AC 14: the desktop round-trips a real skill archive and binds its review to one window', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const form = {
    scope: 'global' as const,
    name: 'review-atlas',
    title: 'Review atlas',
    description: 'Verify map references.',
    instructions: 'Compare the atlas with the source.',
    files: [],
    tools: [],
  };
  const {
    value: { id },
  } = await t.client.skills.create({ form });
  t.dialogs.save = join(t.home, 'review.zip');
  const {
    value: { path },
  } = await t.client.skills.export({ ids: [id] });
  expect(path).toBe(t.dialogs.save);
  const grant = await t.grant(path);
  const invalid = { code: 'path.grant_invalid' };
  await expect(t.other.skills.importStage({ grant })).rejects.toMatchObject(invalid);
  const {
    value: { importId, skills },
  } = await t.client.skills.importStage({ grant });
  expect(skills).toMatchObject([{ name: form.name }]);
  await expect(t.client.skills.importStage({ grant })).rejects.toMatchObject(invalid);
  const pick = {
    name: form.name,
    placement: { scope: 'agent' as const, agentId: agent.id },
    rename: 'review-sky',
    trustScripts: false,
  };
  const command = { importId, picks: [pick] };
  const expired = { code: 'import.expired' };
  await expect(t.other.skills.importCommit(command)).rejects.toMatchObject(expired);
  const {
    value: [copy],
  } = await t.client.skills.importCommit(command);
  expect(copy).toMatchObject({
    ...pick.placement,
    name: pick.rename,
    scriptsTrusted: false,
    source: 'imported',
  });
  await expect(t.client.skills.importCommit(command)).rejects.toMatchObject(expired);
  await t.restart();
  expect(await t.client.skills.get({ id: copy!.id })).toMatchObject({
    instructions: form.instructions,
    scriptsTrusted: false,
    source: 'imported',
    name: pick.rename,
  });
  expect(await t.client.skills.get({ id })).toMatchObject({ name: form.name, scope: 'global' });
});

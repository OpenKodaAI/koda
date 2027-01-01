import { expect, it } from 'vitest';
import { createMockCore, fixtureId, type MockCore } from '.';
import { portableLibrary } from '../../../../../test/fixtures/portable-library';
import { fileUpload, installCrypto } from './context/test-files';
installCrypto();
const id = fixtureId('agt', 'nova');
const data = {
  scope: 'agent' as const,
  agentId: id,
  kind: 'fact' as const,
  title: 'Colour',
  content: 'Açaí.',
};
const pick = async (core: MockCore) =>
  (await core.client.app.pickGrants({ kind: 'file' })).value.grants[0]!;
const fixture = () => createMockCore({ params: new URLSearchParams('live=off') });
const options = (importId: string) => ({
  importId,
  name: 'Local copy',
  acceptSkills: [],
  trustScripts: [],
  acceptMemory: 'all' as const,
  pinMemory: ['0'],
});
it('L10 AC 20: importing a package with a missing library entry preserves other opt-outs', async () => {
  const core = fixture(),
    c = core.client;
  try {
    const { local, external } = await portableLibrary(c, id);
    await c.agents.export({ id, include: { memory: false, knowledgeFiles: false } });
    await c.skills.delete({ id: external.id });
    const review = (await c.agents.importStage({ grant: await pick(core) })).value;
    expect.soft(review.warnings).toContainEqual({
      key: 'agent.import.missingDisabledSkill',
      params: { name: external.name },
    });
    const { value } = await c.agents.importCommit({ ...options(review.importId), pinMemory: [] });
    expect(value.disabledSkills).toContain(local.name);
    expect(value.disabledSkills).not.toContain(external.name);
  } finally {
    core.dispose();
  }
});

it('L10 binds review to one window, validates the entire selection and copies only selected local data', async () => {
  const core = fixture(),
    c = core.client,
    other = core.connect();
  const note = await c.memory.create({ ...data, pinned: true });
  const upload = await fileUpload(core, 'reference.txt', 'Local reference');
  await c.knowledge.addFiles({ agentId: id, uploads: [upload] });
  await c.agents.export({ id, include: { memory: true, knowledgeFiles: true } });
  const grant = await pick(core);
  await expect(other.agents.importStage({ grant })).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  const review = (await c.agents.importStage({ grant })).value;
  expect(review.memory).toMatchObject([{ content: data.content }]);
  expect(review.knowledge).toHaveLength(1);
  expect((await other.agents.importReviews({})).items).toEqual([]);
  const input = options(review.importId);
  await expect(other.agents.importCommit(input)).rejects.toMatchObject({ code: 'import.expired' });
  const count = core.state.agents.length;
  await expect(c.agents.importCommit({ ...input, pinMemory: ['1'] })).rejects.toMatchObject({
    code: 'import.invalid',
  });
  expect(core.state.agents).toHaveLength(count);
  await c.memory.delete({ ids: [note.value.id] });
  const added = (await c.agents.importCommit(input)).value;
  expect(added).toMatchObject({
    name: input.name,
    credentialId: null,
    permissions: { mode: 'ask', externalKnowledge: false },
    storage: { extraDirs: [], restrictToOutputDir: true },
  });
  expect(added.id).not.toBe(id);
  expect((await c.memory.list({ agentId: added.id })).items).toMatchObject([
    { pinned: true, content: data.content, tainted: true },
  ]);
  expect(await c.knowledge.list({ agentId: added.id })).toMatchObject([
    { untrusted: true, taintedFiles: 0 },
  ]);
  await expect(c.agents.importCommit(input)).rejects.toMatchObject({ code: 'import.expired' });
  core.dispose();
});
it('L02 imports an inspected workspace into client-bound reviews with searchable read-only history', async () => {
  const core = fixture(),
    c = core.client,
    other = core.connect();
  const log = core.sim.sessions.log(fixtureId('cnv', 'dm-nova'));
  log.messages = [];
  core.state.conversation(log.conversationId).title = 'Notes for the review';
  core.sim.sessions.addMessage(log, { kind: 'user' }, [
    { type: 'text', markdown: 'outside '.repeat(16) + 'needle' },
  ]);
  await c.memory.create(data);
  core.state.files.offer({ name: 'example.koda', bytes: new Uint8Array() });
  await c.storage.export({ destination: await pick(core), includeWorkspaceFiles: false });
  const archive = (await c.storage.inspectImport({ archive: await pick(core) })).value;
  expect(archive.agents.map((a) => a.id)).toContain(id);
  const command = {
    archiveId: archive.archiveId,
    agentIds: [id],
    include: { conversations: true, memory: true, knowledgeFiles: false },
  };
  await expect(other.storage.importAgents(command)).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  const {
    value: { jobId },
  } = await c.storage.importAgents(command);
  const reviews = (await c.agents.importReviews({ jobId })).items;
  expect(reviews).toHaveLength(1);
  const { importId, conversationCount } = reviews[0]!;
  expect(conversationCount).toBeGreaterThan(0);
  await expect(other.agents.importDiscard({ importId })).rejects.toMatchObject({
    code: 'import.expired',
  });
  const { value: agent } = await c.agents.importCommit({
    ...options(importId),
    acceptMemory: 'none',
    pinMemory: [],
  });
  const history = [...core.state.conversations.values()].find(
    (row) =>
      row.leadAgentId === agent.id &&
      row.origin === 'import' &&
      row.title === 'Notes for the review',
  );
  expect(history).toMatchObject({ status: 'archived', permissionMode: 'ask' });
  await expect(
    c.sessions.send({
      conversationId: history!.id,
      text: 'do not run',
      delivery: 'queue',
      uploadIds: [],
    }),
  ).rejects.toMatchObject({ code: 'conversation.read_only' });
  expect(await c.memory.counts({ agentId: agent.id })).toMatchObject({ pending: 1, all: 0 });
  expect(
    (await c.messages.search({ conversationId: history!.id, q: 'needle' })).items[0]?.snippet,
  ).toContain('needle');
  expect((await c.agents.importReviews({ jobId })).items).toEqual([]);
  const imported = history!.id;
  const rows = await c.sessions.list({ conversationId: imported });
  expect(rows).toMatchObject([{ reason: 'import', status: 'closed' }]);
  const importedLog = core.sim.sessions.log(imported);
  const sourceId = log.messages[0]!.message.id;
  expect(importedLog.events.map((e) => e.type)).toEqual([
    'session.opened',
    'message.created',
    'session.closed',
  ]);
  expect(importedLog.events[1]!.payload).toMatchObject({ copiedFromId: sourceId, imported: true });
  const point = importedLog.messages[0]!.message.id;
  expect(point).not.toBe(sourceId);
  await expect(c.conversations.reopen({ id: imported })).rejects.toMatchObject({
    code: 'conversation.read_only',
  });
  await expect(c.sessions.clear({ conversationId: imported })).rejects.toMatchObject({
    code: 'conversation.read_only',
  });
  await expect(
    c.sessions.rewind({ conversationId: imported, toMessageId: point, files: 'keep' }),
  ).rejects.toMatchObject({ code: 'conversation.read_only' });
  await expect(c.runs.retry({ messageId: point })).rejects.toMatchObject({
    code: 'conversation.read_only',
  });
  const fork = (await c.conversations.fork({ fromMessageId: point })).value;
  expect(fork).toMatchObject({ origin: 'fork', status: 'active' });
  core.state.conversation(fork.id).modelId = core.state.providers.models[0]!.id;
  const {
    value: { runId },
  } = await c.sessions.send({
    conversationId: fork.id,
    text: 'Read',
    delivery: 'queue',
    uploadIds: [],
  });
  expect((await c.runs.get({ id: runId })).sessionTaint).toBe('tainted');
  core.dispose();
});
it('L10 recount measures live output, version bytes, active notes, and pending import data again after mutation', async () => {
  const core = fixture(),
    c = core.client;
  await c.memory.create(data);
  const agent = core.state.agent(id);
  const path = agent.storage.outputDir + '/guide.txt';
  const bytes = new TextEncoder().encode('guide');
  core.state.files.output(id, path, bytes);
  await c.artifacts.track({ agentId: id, path });
  const first = await c.agents.storage({ id, recount: true });
  expect(first.breakdown.artifacts).toBe(bytes.length * 2);
  expect(first.breakdown.memory).toBe(new TextEncoder().encode(data.title + data.content).length);
  expect(first.recountedAt).not.toBeNull();
  await c.memory.create({ ...data, content: 'Another.' });
  await c.storage.recount({ agentId: id });
  const after = await c.agents.storage({ id });
  expect(after.usedBytes!).toBeGreaterThan(first.usedBytes!);
  expect(core.state.agent(id).storage.usedBytes).toBe(after.usedBytes);
  core.dispose();
});

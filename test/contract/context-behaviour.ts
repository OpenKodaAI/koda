import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { drivenAgent, type ContractModel } from './seed';
import { head, feedSince } from './behaviour-feed';

async function withNote(client: KodaClient) {
  const agent = await drivenAgent(client);
  const form = {
    scope: 'agent',
    agentId: agent.id,
    kind: 'fact',
    title: 'Storage',
    content: 'On the first shelf.',
  } as const;
  const before = await head(client);
  const { value: note } = await client.memory.create(form);
  return { agent, note, before, form };
}

type Case = (client: KodaClient, model: ContractModel, leg: 'mock' | 'real') => Promise<void>;
export const contextScenarios = {
  'uploads.cancel': async (client) => {
    const before = await head(client);
    const { uploads } = client;
    const {
      value: { uploadId },
    } = await uploads.begin({ name: 'draft.txt', size: 2 });
    const part = { uploadId, offset: 0, bytes: 'YQ==' };
    expect((await uploads.append(part)).value.received).toBe(1);
    for (let i = 0; i < 2; i++) {
      expect((await uploads.cancel({ uploadId })).value).toEqual({ ok: true });
    }
    await expect(uploads.append({ ...part, offset: 1 })).rejects.toMatchObject({
      code: 'upload.not_found',
    });
    expect(await feedSince(client, before)).toEqual([]);
  },
  'memory.create': async (client) => {
    const { agent, note, form, before } = await withNote(client);
    expect(await client.memory.get({ id: note.id })).toMatchObject(form);
    expect(await feedSince(client, before)).toContainEqual(['memory', 'agent:' + agent.id]);
    const created = await head(client);
    await expect(client.memory.create(form)).rejects.toMatchObject({ code: 'memory.duplicate' });
    expect((await client.memory.counts({ agentId: agent.id })).all).toBe(1);
    expect(await feedSince(client, created)).toEqual([]);
  },
  'memory.update': async (client) => {
    const { agent, note } = await withNote(client);
    const before = await head(client);
    const id = note.id;
    const patch = { content: 'On the second shelf.', pinned: true };
    const result = await client.memory.update({ id, patch });
    expect(result.value).toMatchObject({ id, ...patch });
    const current = await client.memory.get({ id });
    expect(current).toMatchObject({ id, ...patch });
    expect(current.revisions.map((r) => r.content)).toContain(note.content);
    expect(await feedSince(client, before)).toContainEqual(['memory', 'agent:' + agent.id]);
  },
  'memory.clear': async (client) => {
    const { agent, note } = await withNote(client);
    const before = await head(client);
    const agentId = agent.id;
    await expect(client.memory.clear({ agentId, confirmName: 'Other' })).rejects.toMatchObject({
      code: 'agent.confirm_mismatch',
    });
    expect((await client.memory.get({ id: note.id })).content).toBe(note.content);
    expect((await client.memory.clear({ agentId, confirmName: agent.name })).value.deleted).toBe(1);
    expect((await client.memory.counts({ agentId })).all).toBe(0);
    expect(await feedSince(client, before)).toContainEqual(['memory', 'agent:' + agentId]);
  },
  'memory.setEmbeddingModel': async (client) => {
    const before = await head(client);
    expect((await client.memory.setEmbeddingModel({ kind: 'none' })).value).toBeNull();
    expect(await client.memory.embeddingStatus({})).toMatchObject({
      mode: 'text-only',
      active: null,
      building: null,
    });
    expect(await feedSince(client, before)).toContainEqual(['memory', null]);
  },
  'skills.export': async (client, _model, leg) => {
    const {
      value: { id },
    } = await client.skills.create({
      form: {
        name: 'inventory',
        scope: 'global',
        title: 'Inventory',
        description: 'Sort by room.',
        instructions: 'Group by room before counting.',
        tools: [],
        files: [],
      },
    });
    const record = await client.skills.get({ id });
    const before = await head(client);
    const archive = client.skills.export({ ids: [id] });
    if (leg === 'real') await expect(archive).rejects.toMatchObject({ code: 'core.no_host' });
    else expect((await archive).value.path).toMatch(/\.zip$/);
    expect(await client.skills.get({ id })).toEqual(record);
    expect(await feedSince(client, before)).toEqual([]);
  },
  'app.chooseFolder': async (client, _model, leg) => {
    const current = await client.settings.all({});
    const before = await head(client);
    const picker = client.app.chooseFolder({ purpose: 'workspace' });
    if (leg === 'real') await expect(picker).rejects.toMatchObject({ code: 'core.no_host' });
    else expect((await picker).value).toMatchObject({ path: expect.stringMatching(/\S/) });
    expect(await client.settings.all({})).toEqual(current);
    expect(await feedSince(client, before)).toEqual([]);
  },
  'conversations.create': async (client) => {
    const agent = await drivenAgent(client);
    const input = { kind: 'dm' as const, agentIds: [agent.id] };
    const before = await head(client);
    const dm = (await client.conversations.create(input)).value;
    expect(dm).toMatchObject(input);
    expect((await client.conversations.create(input)).value.id).toBe(dm.id);
    expect((await client.conversations.get({ id: dm.id })).conversation).toMatchObject(input);
    expect(await feedSince(client, before)).toEqual([]);
  },
  'knowledge.addRepo': async (client) => {
    const { id: agentId } = await drivenAgent(client);
    const before = await head(client);
    const items = await client.knowledge.list({ agentId });
    await expect(
      client.knowledge.addRepo({ agentId, source: { url: 'http://example.invalid/repo' } }),
    ).rejects.toMatchObject({ code: 'knowledge.repo_scheme' });
    expect(await client.knowledge.list({ agentId })).toEqual(items);
    expect(await feedSince(client, before)).toEqual([]);
  },
} satisfies Record<string, Case>;

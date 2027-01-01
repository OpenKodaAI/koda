import { expect, it, vi } from 'vitest';
import { createMockCore, fixtureId } from '..';

import { passLead } from './test-lead';
const agentId = fixtureId('agt', 'nova');
const draft = {
  scope: 'agent' as const,
  agentId,
  kind: 'fact' as const,
  title: 'Meeting',
  content: 'Monday',
};
const fixture = () => createMockCore({ params: new URLSearchParams('live=off') });
it('L11 §5.8 clears only the deleted agent and invalidates its memory scope even when empty', async () => {
  const core = fixture();
  const { memory, agents } = core.client;
  const agent = await agents.get({ id: agentId });
  const empty = await memory.clear({ agentId, confirmName: agent.name });
  expect(empty.value.deleted).toBe(0);
  const note = (await memory.create(draft)).value;
  const workspace = (
    await memory.create({ scope: 'workspace', kind: 'fact', title: 'Desk', content: 'Tuesday' })
  ).value;
  await passLead(core);
  await agents.delete({ id: agentId, confirmName: agent.name });
  await expect(memory.get({ id: note.id })).rejects.toMatchObject({ code: 'memory.not_found' });
  expect((await memory.get({ id: workspace.id })).title).toBe('Desk');
});
it('L11 AC 1: keeps workspace and agent notes distinct and restores a revision across windows', async () => {
  const core = fixture(),
    m = core.client.memory,
    other = core.connect().memory;
  const {
    value: { id },
  } = await m.create({ ...draft, pinned: true });
  await m.create({ scope: 'workspace', kind: 'fact', title: 'Meeting', content: 'Monday' });
  await expect(m.create({ ...draft, content: ' monday  ' })).rejects.toMatchObject({
    code: 'memory.duplicate',
  });
  expect(await other.counts({ agentId })).toMatchObject({ all: 1, pinned: 1 });
  expect((await other.list({ agentId, scope: 'both' })).items).toHaveLength(2);
  await m.update({ id, patch: { content: 'Tuesday', reviewed: true } });
  const { revisions } = await other.get({ id });
  expect(revisions).toEqual([expect.objectContaining({ rev: 1, content: 'Monday' })]);
  expect((await other.restoreRevision({ id, rev: 1 })).value.content).toBe('Monday');
  expect(core.kernel.changesAfter(0).at(-1)).toMatchObject({
    topic: 'memory',
    entityId: 'agent:' + agentId,
    op: 'invalidate',
  });
  await expect(m.delete({ ids: [id, fixtureId('mem', 'missing')] })).rejects.toMatchObject({
    code: 'memory.not_found',
  });
  await expect(m.clear({ agentId, confirmName: 'wrong' })).rejects.toMatchObject({
    code: 'agent.confirm_mismatch',
  });
  expect(
    (await m.clear({ agentId, confirmName: core.state.agent(agentId).name })).value.deleted,
  ).toBe(1);
  expect((await m.list({ agentId })).items).toHaveLength(1);
  core.dispose();
});

it('rejects an invalid scope and reviews an imported set only after validating every row', async () => {
  const core = fixture(),
    m = core.client.memory;
  await expect(m.create({ ...draft, scope: 'workspace' })).rejects.toMatchObject({
    code: 'memory.invalid',
  });
  const {
    value: { id },
  } = await m.create(draft);
  const row = core.state.memories.get(id)!;
  Object.assign(row, { status: 'pending', source: 'import', tainted: true });
  await expect(
    m.reviewImported({ ids: [id, fixtureId('mem', 'unknown')], action: 'accept', pin: [id] }),
  ).rejects.toMatchObject({ code: 'memory.not_found' });
  expect(await m.counts({ agentId })).toMatchObject({ pending: 1, all: 0 });
  expect((await m.reviewImported({ ids: [id], action: 'accept', pin: [id] })).value.accepted).toBe(
    1,
  );
  expect(await m.get({ id })).toMatchObject({ status: 'active', tainted: true, pinned: true });
  await m.delete({ ids: [id] });
  expect((await m.consolidateNow({ agentId })).value).toEqual({ merged: 0, removed: 0 });
  core.dispose();
});

it('keeps the embedding decision separate from OCR consent, with no network or invented charges', async () => {
  const core = fixture(),
    m = core.client.memory;
  expect(await m.embeddingStatus({})).toMatchObject({ mode: 'text-only', download: 'not-asked' });
  await expect(m.setEmbeddingModel({ kind: 'local' })).rejects.toMatchObject({
    code: 'model.unavailable',
  });
  const local = await m.acceptModelDownload({});
  expect(local.value.kind).toBe('local');
  expect(await m.embeddingStatus({})).toMatchObject({
    mode: 'hybrid',
    assets: { ocr: { ready: false }, e5: { ready: true } },
  });
  const pending = {
    ...local.value,
    state: 'building' as const,
    progress: 0,
    paused: { reason: 'confirm' as const, tokens: 30000, costMicro: null },
  };
  core.state.embeddings.building = pending;
  await expect(
    m.resumeEmbedding({ confirmEstimate: true, expectedSpaceId: fixtureId('ems', 'other') }),
  ).rejects.toMatchObject({ code: 'embedding.nothing_paused' });
  expect(core.state.embeddings.building).toEqual(pending);
  await m.resumeEmbedding({ confirmEstimate: true, expectedSpaceId: pending.id });
  expect(core.state.embeddings.building).toBeNull();
  await core.client.knowledge.acceptOcrDownload({});
  await m.setEmbeddingModel({ kind: 'none' });
  expect(await m.embeddingStatus({})).toMatchObject({
    mode: 'text-only',
    assets: { ocr: { ready: true } },
  });
  await expect(m.resumeEmbedding({ confirmEstimate: true })).rejects.toMatchObject({
    code: 'embedding.nothing_paused',
  });
  core.dispose();
});

it('L11 §5.3: an expired revision cannot restore a later text in another window', async () => {
  const core = fixture();
  const m = core.client.memory;
  const {
    value: { id },
  } = await m.create(draft);
  await m.update({ id, patch: { content: 'Tuesday' } });
  const { rev } = (await core.connect().memory.get({ id })).revisions[0]!;
  const now = vi.spyOn(core.kernel, 'now').mockReturnValue(core.kernel.now() + 31 * 86_400_000);
  try {
    expect((await m.get({ id })).revisions).toEqual([]);
    await m.update({ id, patch: { content: 'Wednesday' } });
    await expect(core.connect().memory.restoreRevision({ id, rev })).rejects.toMatchObject({
      code: 'memory.not_found',
    });
    expect(await m.get({ id })).toMatchObject({
      content: 'Wednesday',
      revisions: [{ rev: rev + 1, content: 'Tuesday' }],
    });
  } finally {
    now.mockRestore();
    core.dispose();
  }
});

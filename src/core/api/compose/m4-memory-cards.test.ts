import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';
import { ask, call, done, memoryBlocks, subject } from './m4-proposal-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function decision(t: Desktop, conversationId: string, id: string) {
  const { items } = await t.client.messages.list({ conversationId });
  return items
    .flatMap((m) => m.blocks.filter((b) => b.type === 'decision'))
    .find((b) => b.id === id);
}

it('L11 §5.2: an answer to an obsolete pin rejects only its own card and preserves the edited title', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const {
    value: { id },
  } = await t.client.memory.create({ ...subject, scope: 'agent', agentId: agent.id });
  const pin = async (title: string) => {
    const runId = await ask(t, conversationId, [
      turn([call('remember', { ...subject, title, pin: true })]),
      done,
    ]);
    const approvals = (await t.client.approvals.list({ kind: 'memory.write' })).items;
    return approvals.find((a) => a.runId === runId)!.id;
  };
  const original = await pin(subject.title);
  const title = 'Northern route';
  await t.client.memory.update({ id, patch: { title } });
  const replacement = await pin(title);
  const answer = { approvalId: original, answer: 'allow-once' as const };
  await t.client.approvals.answer(answer);
  await t.restart();
  await t.client.approvals.answer(answer);
  expect(await t.client.approvals.get({ approvalId: original })).toMatchObject({
    state: 'answered',
    answer: 'allow-once',
  });
  expect((await t.client.approvals.list({})).items).toMatchObject([{ id: replacement }]);
  expect(await t.client.memory.get({ id })).toMatchObject({ title, pinned: false });
  expect(await decision(t, conversationId, original)).toMatchObject({
    resolvedOptionId: 'allow-once',
  });
  const cards = await memoryBlocks(t, conversationId);
  expect(cards).toHaveLength(2);
  expect(cards.find((b) => b.approvalId === original)).toMatchObject({
    memoryId: id,
    text: subject.title,
    status: 'rejected',
  });
  expect(cards.find((b) => b.approvalId === replacement)).toMatchObject({
    memoryId: id,
    text: title,
    status: 'pending',
  });
  await t.client.approvals.answer({ approvalId: replacement, answer: 'allow-once' });
  expect(await t.client.memory.get({ id })).toMatchObject({ title, pinned: true });
  expect(
    (await memoryBlocks(t, conversationId)).find((b) => b.approvalId === replacement),
  ).toMatchObject({ status: 'saved' });
});

it('L11 §4.1: removing a pending edit closes its card and neither decision can restore it after restart', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  await ask(t, conversationId, [turn([call('remember', subject)]), done]);
  const { items } = await t.client.memory.list({ agentId: agent.id, status: 'pending' });
  const id = items[0]!.id;
  const pending = async () =>
    (await t.client.approvals.list({ kind: 'memory.write' })).items[0]!.id;
  const original = await pending();
  const title = 'Corrected route';
  await t.client.memory.update({ id, patch: { title } });
  const replacement = await pending();
  expect(replacement).not.toBe(original);
  expect(await memoryBlocks(t, conversationId)).toMatchObject([
    { memoryId: id, status: 'pending', approvalId: replacement, text: title },
  ]);
  await t.client.memory.delete({ ids: [id] });
  await t.restart();
  for (const approvalId of [original, replacement]) {
    expect(await t.client.approvals.get({ approvalId })).toMatchObject({
      state: 'cancelled',
      resolutionReason: 'superseded',
    });
    await expect(
      t.client.approvals.answer({ approvalId, answer: 'allow-once' }),
    ).rejects.toMatchObject({ code: 'approval.already_resolved' });
  }
  expect(await decision(t, conversationId, original)).toMatchObject({
    resolvedOptionId: 'superseded',
  });
  await expect(t.client.memory.get({ id })).rejects.toMatchObject({ code: 'memory.not_found' });
  expect((await t.client.approvals.list({})).items).toEqual([]);
  expect(await memoryBlocks(t, conversationId)).toMatchObject([
    { memoryId: id, status: 'rejected', approvalId: replacement, text: title },
  ]);
});

it('L11 §4.1: a deleted conversation cannot prevent removal of its pending proposal', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  await ask(t, conversationId, [turn([call('remember', subject)]), done]);
  const { items } = await t.client.memory.list({ agentId: agent.id, status: 'pending' });
  const id = items[0]!.id;
  const approvalId = (await t.client.approvals.list({ kind: 'memory.write' })).items[0]!.id;
  await t.client.conversations.delete({ id: conversationId });
  await t.client.memory.delete({ ids: [id] });
  expect(await t.client.approvals.get({ approvalId })).toMatchObject({
    state: 'cancelled',
    resolutionReason: 'superseded',
  });
  await expect(t.client.memory.get({ id })).rejects.toMatchObject({ code: 'memory.not_found' });
  expect(
    t.db.prepare('SELECT deleted_at FROM conversations WHERE id=?').pluck().get(conversationId),
  ).not.toBeNull();
});

it.each(['current', 'legacy'])(
  'L11 §5.3: expired selectors never resolve to another edit after a sweep and restart (%s)',
  async (format) => {
    const t = await desktop();
    const { agent } = await t.chat();
    const {
      value: { id },
    } = await t.client.memory.create({
      ...subject,
      scope: 'agent',
      agentId: agent.id,
    });
    await t.client.memory.update({ id, patch: { content: 'Harbor' } });
    const previous = (await t.other.memory.get({ id })).revisions[0]!;
    expect(previous.content).toBe(subject.content);
    const key = 'memory.revision.' + id;
    if (format === 'legacy') t.db.prepare('delete from kernel_meta where key=?').run(key);
    await t.restart(false, { offlineMs: 31 * 86_400_000 });
    expect(
      t.db.prepare('select count(*) from memory_revisions where memory_id=?').pluck().get(id),
    ).toBe(0);
    await t.restart();
    await t.client.memory.update({ id, patch: { content: 'Forest' } });
    await expect(t.other.memory.restoreRevision({ id, rev: previous.rev })).rejects.toMatchObject({
      code: 'memory.not_found',
    });
    const current = await t.client.memory.get({ id });
    expect(current.content).toBe('Forest');
    expect(current.revisions).toMatchObject([{ rev: previous.rev + 1, content: 'Harbor' }]);
    const restored = await t.client.memory.restoreRevision({ id, rev: previous.rev + 1 });
    expect(restored.value.content).toBe('Harbor');
    expect((await t.other.memory.get({ id })).revisions[0]?.rev).toBe(previous.rev + 2);
    await t.client.memory.delete({ ids: [id] });
    expect(t.db.prepare('select 1 from kernel_meta where key=?').get(key)).toBeUndefined();
  },
);

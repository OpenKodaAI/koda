import { realpath, rename } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { fakeHostBridge } from '../testing';
import { desktopFixture, turn, type Desktop } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

function testTrash(t: Desktop, selected: string) {
  const original = t.hostBridge.call;
  const trash = fakeHostBridge({
    'os.trashItem': async ({ path }) => {
      expect(path).toBe(selected);
      expect((await realpath(path)).startsWith((await realpath(t.home)) + sep)).toBe(true);
      await rename(path, join(t.home, 'trashed.md'));
      return { ok: true };
    },
  });
  t.hostBridge.call = (method, params) =>
    method === 'os.trashItem' ? trash.call(method, params) : original(method, params);
}

async function assertChange(
  t: Desktop,
  agentId: string,
  after: number,
  through: number,
  op: 'upsert' | 'delete',
) {
  expect(through).toBeGreaterThan(after);
  const stream = await t.other.feed.changes({ after, topics: ['artifacts'] });
  try {
    const frame = await stream.next();
    if (frame.done || frame.value.type !== 'items')
      throw new Error('Expected a committed artifact change');
    expect(frame.value.items).toMatchObject([{ topic: 'artifacts', entityId: agentId, op }]);
    const seq = frame.value.items[0]!.seq;
    expect(seq).toBeGreaterThan(after);
    expect(seq).toBeLessThanOrEqual(through);
  } finally {
    await stream.return?.();
  }
}

it('L08 AC 27, L14 §5.6: a tool-written file keeps its identity through rename, trash, restore and reboot', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat('Rune', 'auto-edit');
  const agentId = agent.id;
  const content = '# Orchard season\nOne note.';
  const args = { path: 'Atlaslog.md', content };
  const bytes = Buffer.byteLength(content);
  await t.load([turn([{ toolCall: { name: 'write_file', args } }]), turn([{ text: 'Done.' }])]);
  const sent = await t.client.sessions.send({
    conversationId,
    text: 'Write the orchard note.',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(sent.value.runId);
  const a = t.client.artifacts;
  const files = await a.list({ agentId });
  expect(files.items).toMatchObject([
    { title: args.path, type: 'markdown', state: 'present', sizeBytes: bytes },
  ]);
  const { id } = files.items[0]!;
  const viewer = () => t.other.artifacts.content({ id, purpose: 'viewer' });
  const usage = async () =>
    (await t.client.agents.storage({ id: agentId, recount: true })).breakdown.artifacts;
  const find = async (q: string) =>
    (await t.other.search.query({ q, scope: 'artifacts' })).groups
      .flatMap((group) => group.items)
      .map((hit) => hit.entityId);
  expect(await viewer()).toEqual({ type: 'markdown', markdown: content });
  expect(await usage()).toBe(bytes * 2);
  await expect.poll(() => find('Atlaslog')).toEqual([id]);
  const scan = await a.rescan({ agentId });
  expect(scan.value).toMatchObject({ added: 0, changed: 0, missing: 0 });
  await assertChange(t, agentId, sent.changeSeq, scan.changeSeq, 'upsert');
  const title = 'Orchardbrief.md';
  const changed = await a.rename({ id, title });
  expect(changed.value).toMatchObject({ id, title, currentVersion: 2 });
  expect(await usage()).toBe(bytes * 3);
  await assertChange(t, agentId, scan.changeSeq, changed.changeSeq, 'upsert');
  await expect.poll(() => find('Orchardbrief')).toEqual([id]);
  expect(await find('Atlaslog')).toEqual([]);
  testTrash(t, changed.value.path);
  const removed = await a.delete({ ids: [id] });
  await assertChange(t, agentId, changed.changeSeq, removed.changeSeq, 'delete');
  expect(removed.value.freedBytes).toBe(bytes);
  expect(await usage()).toBe(bytes * 2);
  await expect(viewer()).rejects.toMatchObject({ code: 'artifact.not_found' });
  await expect.poll(() => find('Orchardbrief')).toEqual([]);
  const restored = await a.restore({ ids: [id] });
  expect(restored.value).toMatchObject([{ id, title, state: 'present' }]);
  await assertChange(t, agentId, removed.changeSeq, restored.changeSeq, 'upsert');
  const charged = await usage();
  expect(charged).toBe(bytes * 4);
  await t.restart();
  expect(await t.client.artifacts.get({ id })).toMatchObject({
    id,
    title,
    agentId,
    currentVersion: 3,
    state: 'present',
  });
  expect(await viewer()).toEqual({ type: 'markdown', markdown: content });
  expect(await usage()).toBe(charged);
  await expect.poll(() => find('Orchardbrief')).toEqual([id]);
});

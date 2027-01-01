import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, POLL, upload, type Desktop } from './m4-fixture';
import { awaitStatus } from './m4-knowledge-fixture';
import { closedReview } from './m4-archive-checks';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const content = Buffer.from('Asterion field log.');
const file = 'notes.txt';

async function stage(t: Desktop, duplicate = false) {
  const { agent } = await t.chat();
  const ref = await upload(t.client, file, content);
  const added = await t.client.knowledge.addFiles({ agentId: agent.id, uploads: [ref] });
  await awaitStatus(t, added.value.items[0]!.id, 'indexed');
  t.dialogs.save = join(t.home, 'export');
  const {
    value: { path },
  } = await t.client.agents.export({
    id: agent.id,
    include: { memory: false, knowledgeFiles: true },
  });
  if (duplicate) copyFileSync(join(path, 'knowledge', file), join(path, 'knowledge', 'copy.txt'));
  const grant = await t.grant(path, 'directory');
  const { value } = await t.client.agents.importStage({ grant });
  expect(value.knowledge).toHaveLength(duplicate ? 2 : 1);
  return {
    importId: value.importId,
    name: 'Explorer',
    acceptSkills: [],
    trustScripts: [],
    acceptMemory: 'none' as const,
    pinMemory: [],
  };
}

function usage(t: Desktop, id: string) {
  return t.db
    .prepare('SELECT knowledge_bytes FROM agent_storage_usage WHERE agent_id=?')
    .pluck()
    .get(id);
}

function snapshot(t: Desktop) {
  return ['agents', 'knowledge_items', 'agent_storage_usage', 'blob_refs'].map((table) =>
    t.db
      .prepare('SELECT count(*) FROM ' + table)
      .pluck()
      .get(),
  );
}

it('R512 rejects a second name for the same upload and keeps the review discardable', async () => {
  const t = await desktop();
  const input = await stage(t, true);
  const before = snapshot(t);
  await expect(t.client.agents.importCommit(input)).rejects.toMatchObject({
    code: 'knowledge.duplicate',
  });
  expect(snapshot(t)).toEqual(before);
  await t.client.agents.importDiscard({ importId: input.importId });
  closedReview(t, input.importId, 'discarded');
});

it('R512 rolls back excess import bytes and permits retry on the same review', async () => {
  const t = await desktop();
  const input = await stage(t);
  const before = snapshot(t);
  // Leave one byte less than required without writing a large package.
  t.db.exec(`CREATE TEMP TRIGGER small_import AFTER INSERT ON agent_storage_usage BEGIN
      UPDATE agents SET storage_limit_bytes=104857600 WHERE id=new.agent_id;
      UPDATE agent_storage_usage SET memory_bytes=104857600-${content.length}+1 WHERE agent_id=new.agent_id;
    END`);
  await expect(t.client.agents.importCommit(input)).rejects.toMatchObject({
    code: 'storage.quota_exceeded',
  });
  expect(snapshot(t)).toEqual(before);
  t.db.exec('DROP TRIGGER small_import');
  const {
    value: { id },
  } = await t.client.agents.importCommit(input);
  closedReview(t, input.importId, 'committed');
  const [item] = await t.client.knowledge.list({ agentId: id });
  await awaitStatus(t, item!.id, 'indexed');
  const measured = usage(t, id);
  expect((await t.client.agents.storage({ id, recount: true })).breakdown.knowledge).toBe(measured);
  await t.client.knowledge.remove({ ids: [item!.id] });
  await expect
    .poll(() => {
      t.clock.advance(0);
      return usage(t, id);
    }, POLL)
    .toBe(0);
  expect((await t.client.agents.storage({ id, recount: true })).breakdown.knowledge).toBe(0);
});

it('R512 counts an upload once through replacement while deletion is pending', async () => {
  const t = await desktop();
  const {
    agent: { id },
  } = await t.chat();
  const add = async () => {
    const ref = await upload(t.client, file, content);
    const added = await t.client.knowledge.addFiles({ agentId: id, uploads: [ref] });
    return added.value.items[0]!.id;
  };
  const a = await add();
  await t.client.knowledge.remove({ ids: [a] });
  const b = await add();
  expect(usage(t, id)).toBe(content.length);
  expect((await t.client.agents.storage({ id, recount: true })).breakdown.knowledge).toBe(
    content.length,
  );
  await awaitStatus(t, b, 'indexed');
  await expect
    .poll(() => {
      t.clock.advance(0);
      return t.db.prepare('SELECT id FROM knowledge_items WHERE id=?').get(a);
    }, POLL)
    .toBeUndefined();
  const after = usage(t, id);
  expect((await t.client.agents.storage({ id, recount: true })).breakdown.knowledge).toBe(after);
});

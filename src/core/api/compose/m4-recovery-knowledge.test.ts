import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { desktopFixture, POLL, type Desktop } from './m4-fixture';
import { addScan, awaitStatus, chunks } from './m4-knowledge-fixture';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';

const desktop = desktopFixture(startVisionProvider);

async function exhaust(t: Desktop, id: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    expect(
      t.db
        .prepare(
          "UPDATE jobs SET status='leased' WHERE dedup_key=? AND status='queued' AND attempts=?",
        )
        .run('knowledge:' + id, attempt).changes,
    ).toBe(1);
    await t.restart();
  }
  expect(
    t.db.prepare("SELECT 1 FROM jobs WHERE dedup_key=? AND status='dead'").get('knowledge:' + id),
  ).toBeTruthy();
}

describe('L13 recovery', { timeout: 60_000 }, () => {
  it('rejects a stale or missing approval for a quoted scan even after restart', async () => {
    const t = await desktop();
    const { agent } = await t.chat();
    const { id } = await addScan(t, agent.id, 201);
    await awaitStatus(t, id, 'confirm');
    await t.restart();
    const { knowledge } = t.client;
    for (const estimateId of [undefined, '0'.repeat(64)])
      await expect(
        knowledge.resume({ id, confirmEstimate: true, estimateId }),
      ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
    const { paused } = await knowledge.get({ id });
    expect(paused).toMatchObject({
      purpose: 'ocr',
      modelId: t.model.modelId,
      estimateId: expect.any(String),
    });
    await knowledge.setMediaReading({ id, readImages: 'model', ocrModelId: t.model.modelId });
    expect((await knowledge.get({ id })).paused).toEqual(paused);
    await knowledge.setMediaReading({ id, reread: true });
    await awaitStatus(t, id, 'confirm');
    const replacement = (await knowledge.get({ id })).paused;
    expect(replacement?.pages).toBe(201);
    expect(replacement?.estimateId).not.toBe(paused?.estimateId);
    await expect(
      knowledge.resume({ id, confirmEstimate: true, estimateId: paused?.estimateId }),
    ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
    await knowledge.resume({ id, confirmEstimate: true, estimateId: replacement?.estimateId });
  });

  it('duplicates an interrupted scan without charging again until fresh local consent', async () => {
    let calls = 0;
    const t = await desktopFixture(() =>
      startVisionProvider((req) => {
        if (req.path.endsWith('/chat/completions') && ++calls === 2) return { hang: true };
        return undefined;
      }),
    )();
    const { agent } = await t.chat();
    const { id } = await addScan(t, agent.id, 2);
    await expect
      .poll(() => {
        t.clock.advance(0);
        return calls;
      }, POLL)
      .toBe(2);
    await t.restart(true);
    await awaitStatus(t, id, 'confirm');
    const { value: copy } = await t.client.agents.duplicate({ id: agent.id });
    const [item] = await t.client.knowledge.list({ agentId: copy.id });
    const duplicate = item!.id;
    await expect
      .poll(async () => {
        t.clock.advance(0);
        const result = await t.client.knowledge.get({ id: duplicate });
        return result.paused?.reason ?? (calls > 2 ? 'charged' : null);
      }, POLL)
      .not.toBeNull();
    expect(calls).toBe(2);
    await awaitStatus(t, duplicate, 'confirm');
    const { paused } = await t.client.knowledge.get({ id: duplicate });
    await t.client.knowledge.resume({
      id: duplicate,
      confirmEstimate: true,
      estimateId: paused?.estimateId,
    });
    await awaitStatus(t, duplicate, 'indexed');
    expect(calls).toBe(3);
    await awaitStatus(t, id, 'confirm');
  });

  it('recovers exhausted ingest and sync leases over separate boots', async () => {
    const t = await desktop();
    const { agent } = await t.chat();
    const path = join(t.home, 'notes');
    await mkdir(path);
    await writeFile(join(path, 'note.txt'), 'Distinct search phrase');
    const grant = await t.grant(path, 'directory');
    const {
      value: { id },
    } = await t.client.knowledge.addFolder({ agentId: agent.id, grant });
    await exhaust(t, id);
    expect(await t.client.knowledge.get({ id })).toMatchObject({ status: 'failed' });
    await t.client.knowledge.retry({ id });
    await awaitStatus(t, id, 'indexed');
    const before = chunks(t, id);
    expect(before.length).toBeGreaterThan(0);
    await t.client.knowledge.syncNow({ id });
    await exhaust(t, id);
    expect(await t.client.knowledge.get({ id })).toMatchObject({
      status: 'indexed',
      syncing: false,
      warnings: [{ key: 'knowledge.sync_failed' }],
      nextSyncAt: expect.any(String),
    });
    expect(chunks(t, id)).toEqual(before);
  });
});

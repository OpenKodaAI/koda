import { writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { pdf } from '../../../../test/fixtures/scanned-pdf';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { desktopFixture, POLL, turn } from './m4-fixture';
import { awaitStatus, ocrLedger, paidFolder, settled } from './m4-knowledge-fixture';
import { ask, call, done } from './m4-proposal-fixture';

it(
  'L13 AC 6, 8 and 15: cloning an interrupted sync keeps the live index and a separate retry',
  { timeout: 60_000 },
  async () => {
    let requests = 0;
    const t = await desktopFixture(() =>
      startVisionProvider((req) => {
        if (req.path.endsWith('/chat/completions') && ++requests === 3) return { hang: true };
        return undefined;
      }),
    )();
    const { id, agentId, note, image, enable } = await paidFolder(t, pdf(1, 1));
    await enable();
    expect((await settled(t, id)).status).toBe('indexed');
    expect(requests).toBe(1);
    await writeFile(note, 'The new port of Southerly.');
    await writeFile(image, pdf(2, 2));
    await t.client.knowledge.syncNow({ id });
    await expect
      .poll(() => {
        t.clock.advance(0);
        return requests;
      }, POLL)
      .toBe(3);
    await t.restart(true);
    await awaitStatus(t, id, 'confirm');
    const original = await t.client.knowledge.get({ id });
    expect(original.lastSyncedAt).toBeDefined();
    const { value: copy } = await t.client.agents.duplicate({ id: agentId });
    const [item] = await t.client.knowledge.list({ agentId: copy.id });
    const duplicate = item!.id;
    const before = await t.client.knowledge.get({ id: duplicate });
    expect(before).toMatchObject({
      warnings: [{ key: 'agents.indexing.mediaInterrupted' }],
      paused: { reason: 'confirm', tokens: 0, costMicro: null, estimateId: expect.any(String) },
      lastSyncedAt: original.lastSyncedAt,
      nextSyncAt: null,
    });
    expect(before.paused?.estimateId).not.toBe(original.paused?.estimateId);
    const { value: dm } = await t.client.conversations.create({ kind: 'dm', agentIds: [copy.id] });
    await ask(t, dm.id, [turn([call('knowledge_search', { query: 'Northwind' })]), done]);
    expect(JSON.stringify((await t.calls())[1]?.['prompt'])).toContain('The port of Northwind.');
    await t.restart('restore');
    t.clock.advance(120_000);
    const { knowledge } = t.client;
    await expect(knowledge.syncNow({ id: duplicate })).rejects.toMatchObject({
      code: 'knowledge.busy',
    });
    await expect(
      knowledge.resume({
        id: duplicate,
        confirmEstimate: true,
        estimateId: original.paused?.estimateId,
      }),
    ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
    expect(requests).toBe(3);
    await knowledge.resume({
      id: duplicate,
      confirmEstimate: true,
      estimateId: before.paused?.estimateId,
    });
    const restored = await settled(t, duplicate);
    expect(restored).toMatchObject({ status: 'indexed', warnings: [], syncing: false });
    expect(restored.paused).toBeUndefined();
    expect(requests).toBe(4);
    expect(ocrLedger(t)).toEqual([
      { agent_id: agentId, status: 'ok' },
      { agent_id: agentId, status: 'ok' },
      { agent_id: copy.id, status: 'ok' },
    ]);
    const due = Date.parse(restored.nextSyncAt!);
    const elapsed = due - Date.parse(restored.lastSyncedAt!);
    expect(elapsed).toBeGreaterThanOrEqual(86_400_000);
    expect(elapsed).toBeLessThan(90_000_000);
    expect(
      t.db
        .prepare("select next_due_at from sync_jobs where kind='knowledge' and target_id=?")
        .pluck()
        .get(duplicate),
    ).toBe(due);
    expect((await knowledge.get({ id })).paused).toEqual(original.paused);
    const next = t.db
      .prepare("select count(*) from knowledge_chunks where item_id=? and text like '%Southerly%'")
      .pluck()
      .get(duplicate);
    expect(next).toBe(1);
  },
);

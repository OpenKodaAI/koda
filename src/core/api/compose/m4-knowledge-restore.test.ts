import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { pdf } from '../../../../test/fixtures/scanned-pdf';
import { table } from '../../memory';
import { blobPath, storageLayout } from '../../storage';
import { desktopFixture, POLL, turn, upload, type Desktop } from './m4-fixture';
import {
  addScan,
  awaitStatus,
  chunks,
  authorize,
  embeddingDesktop,
  ocrLedger,
  paidFolder,
  selectEmbedding,
} from './m4-knowledge-fixture';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

async function note(t: Desktop, agentId: string, text: string) {
  const file = await upload(t.client, 'route.txt', Buffer.from(text));
  const added = await t.client.knowledge.addFiles({ agentId, uploads: [file] });
  const id = added.value.items[0]!.id;
  await awaitStatus(t, id, 'indexed');
  return { id, blobId: file.blobId };
}

async function remove(t: Desktop, id: string) {
  await t.client.knowledge.remove({ ids: [id] });
  await expect
    .poll(() => {
      t.clock.advance(0);
      return chunks(t, id);
    }, POLL)
    .toEqual([]);
}

async function search(t: Desktop, conversationId: string, query: string) {
  await t.load([
    turn([{ toolCall: { name: 'knowledge_search', args: { query } } }]),
    { when: { toolResultFor: 'knowledge_search' }, ...turn([{ text: 'See the map [k1].' }]) },
  ]);
  const { value } = await t.client.sessions.send({
    conversationId,
    text: 'Find the route.',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(value.runId);
  return JSON.stringify((await t.calls())[1]?.['prompt']);
}

async function reopen(t: Desktop, vec: boolean) {
  if (vec) {
    await t.restart('restore');
    expect(t.db.prepare('select vec_version()').pluck().get()).toBeTruthy();
    return;
  }
  const native = Database.prototype.loadExtension;
  const load = vi.spyOn(Database.prototype, 'loadExtension').mockImplementation(function (
    this: Database.Database,
    path: string,
  ) {
    if (this.readonly) return native.call(this, path);
    throw new Error('missing optional extension');
  });
  try {
    await t.restart('restore');
    expect(() => t.db.prepare('select vec_version()')).toThrow();
  } finally {
    load.mockRestore();
  }
}

/** A backup whose state has no signature is a foreign one (L02 §5.8). */
async function restore(t: Desktop, id: string, vec: boolean, foreign = true) {
  const { value } = await t.client.storage.backup({});
  await t.waitForJob(value.jobId);
  const backup = (await t.client.storage.listBackups({})).items.find((b) => b.kind === 'manual')!;
  await remove(t, id);
  t.dialogs.confirmed = true;
  if (foreign) {
    const { manual } = storageLayout(dirname(t.db.name));
    const file = new Database(join(manual, readdirSync(manual)[0] ?? ''));
    file.prepare("update guardrail_state set mac = 'unsigned'").run();
    file.close();
  }
  await t.client.storage.restore({ backupId: backup.id, confirm: 'restore' });
  await reopen(t, vec);
}

function scheduled(t: Desktop, kind: 'blobs.gc' | 'blobs.reconcile') {
  return t.db.prepare("SELECT id,run_at FROM jobs WHERE kind=? AND status='queued'").get(kind) as {
    id: string;
    run_at: number;
  };
}

describe('L13 §5.5 and L14 §5.1 knowledge recovery', { timeout: 60_000 }, () => {
  it.each([true, false])(
    'restores scoped searches and keeps the scan indexed with sqlite-vec=%s',
    async (vec) => {
      let documents = 0,
        queries = 0;
      const { t, providerId, model } = await embeddingDesktop((texts) => {
        documents += texts.filter((text) => text.includes('Asterion')).length;
        queries += texts.filter((text) => text.includes('navigation')).length;
      });
      const north = await t.chat('North');
      const south = await t.chat('South');
      await t.load([turn([{ text: 'Asterion amber tributary.' }])]);
      const scan = await addScan(t, north.agent.id, 1);
      await awaitStatus(t, scan.id, 'indexed');
      const other = await note(t, south.agent.id, 'Asterion cobalt estuary.');
      const before = chunks(t, scan.id);
      expect(before).toHaveLength(1);
      expect(documents).toBe(2);
      expect(ocrLedger(t)).toEqual([{ agent_id: north.agent.id, status: 'ok' }]);
      await restore(t, scan.id, vec);
      expect(chunks(t, scan.id)).toEqual(before);
      expect(chunks(t, other.id)).toHaveLength(1);
      expect(documents).toBe(2);
      expect((await t.client.memory.embeddingStatus({})).mode).toBe('text-only');
      // A foreign restore resets provider credentials. Only a new model selection authorizes backfill.
      if (vec) {
        await authorize(t, providerId, 'Restored loopback');
        expect(documents).toBe(2);
        await selectEmbedding(t, providerId, model);
      }
      expect((await t.client.memory.embeddingStatus({})).mode).toBe(vec ? 'hybrid' : 'text-only');
      const query = vec ? 'navigation' : 'Asterion';
      const a = await search(t, north.conversationId, query);
      expect(queries).toBe(vec ? 1 : 0);
      expect(a.includes('amber tributary')).toBe(true);
      expect(a.includes('cobalt estuary')).toBe(false);
      const b = await search(t, south.conversationId, query);
      expect(b.includes('cobalt estuary')).toBe(true);
      expect(b.includes('amber tributary')).toBe(false);
      expect(queries).toBe(vec ? 2 : 0);
      expect(documents).toBe(vec ? 4 : 2);
      expect(ocrLedger(t)).toEqual([{ agent_id: north.agent.id, status: 'ok' }]);
    },
  );

  it('keeps the keys and the vectors when the backup is verified on this computer', async () => {
    let documents = 0;
    const { t } = await embeddingDesktop((texts) => {
      documents += texts.filter((text) => text.includes('Asterion')).length;
    });
    const { agent } = await t.chat('North');
    const kept = await note(t, agent.id, 'Asterion cobalt estuary.');
    const lost = await note(t, agent.id, 'Asterion amber tributary.');
    await expect.poll(() => documents).toBe(2);
    await restore(t, lost.id, true, false);
    expect(chunks(t, kept.id)).toHaveLength(1);
    expect(chunks(t, lost.id)).toHaveLength(1);
    expect((await t.client.memory.embeddingStatus({})).mode).toBe('hybrid');
  });

  it('keeps vector search during an interrupted copy without new document requests', async () => {
    let requests = 0;
    let scans = 0;
    const { t } = await embeddingDesktop(
      (texts) => {
        requests += texts.length;
      },
      (req) => {
        if (!req.path.endsWith('/chat/completions')) return undefined;
        scans++;
        return { hang: true };
      },
    );
    const { id, agentId, enable } = await paidFolder(t, pdf(2, 1));
    const { active } = await t.client.memory.embeddingStatus({});
    const vectors = table('knowledge', active!.id);
    const count = (itemId: string) =>
      t.db
        .prepare(
          `SELECT count(*) FROM ${vectors} WHERE rowid IN (SELECT id FROM knowledge_chunks WHERE item_id=?)`,
        )
        .pluck()
        .get(itemId);
    const before = requests;
    expect(before).toBeGreaterThan(0);
    expect(count(id)).toBe(chunks(t, id).length);
    await enable();
    await expect
      .poll(() => {
        t.clock.advance(0);
        return scans;
      }, POLL)
      .toBe(1);
    await t.restart(true, { locked: true });
    await t.unlock();
    expect((await t.client.memory.embeddingStatus({})).active?.id === active?.id).toBe(true);
    await awaitStatus(t, id, 'confirm');
    const { value: agent } = await t.client.agents.duplicate({ id: agentId });
    const [copy] = await t.client.knowledge.list({ agentId: agent.id });
    const clone = copy!.id;
    await awaitStatus(t, clone, 'confirm');
    const job = t.db
      .prepare('SELECT id FROM jobs WHERE dedup_key=?')
      .pluck()
      .get('knowledge.vectors:' + clone);
    await t.waitForJob(String(job));
    expect(requests).toBe(before);
    expect(count(clone)).toBe(count(id));
    const { value: dm } = await t.client.conversations.create({ kind: 'dm', agentIds: [agent.id] });
    expect(await search(t, dm.id, 'navigation')).toContain('The port of Northwind.');
    expect(scans).toBe(1);
    expect((await t.client.knowledge.get({ id: clone })).paused).toEqual(copy!.paused);
  });

  it('repairs a live reference on the weekly schedule before GC and frees only deleted bytes', async () => {
    const t = await desktopFixture(startVisionProvider)();
    const { agent } = await t.chat();
    const live = await note(t, agent.id, 'Asterion amber tributary.');
    const old = await note(t, agent.id, 'Asterion cobalt estuary.');
    const path = (id: string) => blobPath(storageLayout(dirname(t.db.name)), id.slice(4));
    const first = scheduled(t, 'blobs.reconcile');
    t.clock.sleep(first.run_at - t.clock.now());
    await t.waitForJob(first.id);
    const weekly = scheduled(t, 'blobs.reconcile');
    expect(weekly.run_at - t.clock.now()).toBe(7 * DAY);
    const gc = scheduled(t, 'blobs.gc');
    t.clock.sleep(weekly.run_at - HOUR - t.clock.now());
    await t.waitForJob(gc.id);
    const next = scheduled(t, 'blobs.gc');
    expect(next.run_at).toBeGreaterThan(weekly.run_at);
    const filter = "FROM blob_refs WHERE blob_id=? AND owner_kind='knowledge_item' AND owner_id=?";
    const owner = t.db.prepare('SELECT 1 ' + filter);
    expect(t.db.prepare('DELETE ' + filter).run(live.blobId, live.id).changes).toBe(1);
    t.db
      .prepare('UPDATE blobs SET zero_ref_since=? WHERE id=?')
      .run(t.clock.now() - 9 * DAY, live.blobId);
    t.clock.advance(HOUR);
    await t.waitForJob(weekly.id);
    expect(scheduled(t, 'blobs.gc')).toEqual(next);
    expect(owner.get(live.blobId, live.id)).toBeTruthy();
    await remove(t, old.id);
    expect(owner.get(old.blobId, old.id)).toBeUndefined();
    await expect(t.client.blobs.url({ blobId: old.blobId })).rejects.toMatchObject({
      code: 'blob.forbidden',
    });
    t.clock.sleep(next.run_at - t.clock.now());
    await t.waitForJob(next.id);
    expect(existsSync(path(old.blobId))).toBe(true);
    const collect = scheduled(t, 'blobs.gc');
    t.clock.sleep(9 * DAY);
    await t.waitForJob(collect.id);
    expect(existsSync(path(old.blobId))).toBe(false);
    expect(t.db.prepare('SELECT 1 FROM blobs WHERE id=?').get(old.blobId)).toBeUndefined();
    expect(existsSync(path(live.blobId))).toBe(true);
    await expect(t.client.blobs.url({ blobId: live.blobId })).resolves.toBeDefined();
    expect(owner.get(live.blobId, live.id)).toBeTruthy();
  });
});

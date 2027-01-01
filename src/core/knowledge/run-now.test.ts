import { afterEach, describe, expect, it, vi } from 'vitest';
import { fullDisk, migratedTestDb, seedToolRun } from '../db/testing';
import { KnowledgeIdSchema } from '@koda/contracts/entities/knowledge';
import { KodaError } from '../kernel';
import { createSyncStatus } from '../status';
import { createKnowledge } from './index';
import { caller, harness } from './test-harness';

const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of end.splice(0).reverse()) await close();
});

it('L22 §5.6: syncs links and folders on request, never an upload or a paused item', async () => {
  const t = migratedTestDb();
  const run = seedToolRun(t);
  const h = harness(t, run, end);
  const k = createKnowledge(h.d);
  end.push(k.close);
  await h.model();
  const link = async (path: string) =>
    (await k.service.addLink({ agentId: run.agentId, url: `https://example.test/${path}` }, caller))
      .value.id;
  const page = await link('page');
  const failed = await link('failed');
  const paused = await link('paused');
  await k.service.addFiles(
    { agentId: run.agentId, uploads: [await h.upload('notes.txt', 'text/plain', 'postal')] },
    caller,
  );
  await h.drain();
  const status = (id: string) =>
    t.db.conn.prepare('select status from knowledge_items where id = ?').pluck().get(id);
  const set = t.db.conn.prepare('update knowledge_items set status = ? where id = ?');
  set.run('failed', failed);
  set.run('paused', paused);

  expect(k.sync.runNow([`knowledge:${paused}`])).toEqual({ started: 0 });
  expect(k.sync.runNow([`knowledge:${page}`])).toEqual({ started: 1 });
  expect(status(page)).toBe('syncing');
  // The page is at work already, so only the failed one starts.
  expect(k.sync.runNow()).toEqual({ started: 2 });
  expect(status(failed)).toBe('syncing');
  expect(status(paused)).toBe('paused');
  await h.drain();
  expect([status(page), status(failed)]).toEqual(['indexed', 'indexed']);
});

it('R5769: a source is synced at its time after a minute in which nothing could be written', async () => {
  const t = migratedTestDb();
  const run = seedToolRun(t);
  const h = harness(t, run, end);
  const k = createKnowledge(h.d);
  end.push(k.close);
  await h.model();
  const url = 'https://example.test/page';
  const { id } = (await k.service.addLink({ agentId: run.agentId, url }, caller)).value;
  await h.drain();
  k.start();
  t.db.conn.prepare('update knowledge_items set next_sync_at = 1 where id = ?').run(id);
  const status = t.db.conn.prepare('select status from knowledge_items where id = ?').pluck();
  const room = fullDisk(t.db);
  expect(() => t.clock.advance(120_000)).toThrow(
    expect.objectContaining({ code: 'storage.disk_full' }),
  );
  room();
  expect(status.get(id)).toBe('indexed');
  t.clock.advance(60_000);
  expect(status.get(id)).toBe('syncing');
  await h.drain();
});

describe('an uploaded file is no source that syncs (R4669)', () => {
  async function upload(setup?: (h: ReturnType<typeof harness>) => void) {
    const t = migratedTestDb();
    const run = seedToolRun(t);
    const h = harness(t, run, end);
    const k = createKnowledge(h.d);
    end.push(k.close);
    await h.model();
    setup?.(h);
    const sync = createSyncStatus({ db: t.db, clock: t.clock, owners: [k.sync] });
    sync.setOnline(true);
    const seen: string[] = [];
    h.d.domainBus.on('sync_job.changed', () => seen.push(sync.view().sync));
    const added = await k.service.addFiles(
      { agentId: run.agentId, uploads: [await h.upload('notes.txt', 'text/plain', 'postal')] },
      caller,
    );
    const id = KnowledgeIdSchema.parse(added.value.items[0]?.id);
    const drain = async () => {
      for (let i = 0; i < 5; i += 1) {
        await h.drain();
        t.clock.advance(3_600_000);
      }
    };
    return {
      t,
      k,
      id,
      sync,
      seen,
      drain,
      status: async () => (await k.service.get({ id }, caller)).status,
    };
  }

  it('L13 AC 21, L22 §5.6: its job is there while it is read, and gone when it is indexed', async () => {
    const f = await upload();
    await f.drain();
    expect(await f.status()).toBe('indexed');
    expect(f.seen).toContain('syncing');
    expect(f.seen.at(-1)).toBe('none');
    f.t.clock.advance(90 * 86_400_000);
    expect(f.sync.now()).toEqual({ started: 0 });
    expect(f.sync.view()).toEqual({
      sync: 'none',
      syncDetail: { lastSuccessAt: null, failing: 0, jobs: [] },
    });
  });

  it('a file that cannot be read fails on its item, where it can be tried again', async () => {
    const f = await upload((h) => {
      vi.spyOn(h.d.worker!, 'chunk').mockRejectedValue(new KodaError('knowledge.empty'));
    });
    await f.drain();
    expect(await f.status()).toBe('failed');
    expect(f.sync.view().sync).toBe('none');
    vi.restoreAllMocks();
    await f.k.service.retry({ id: f.id }, caller);
    expect(f.sync.view().syncDetail.jobs).toHaveLength(1);
    await f.drain();
    expect(await f.status()).toBe('indexed');
    expect(f.sync.view().sync).toBe('none');
  });

  it('the start of the Core drops the rows that earlier versions kept', async () => {
    const f = await upload();
    await f.drain();
    f.t.db.conn
      .prepare(
        `insert into sync_jobs (id, kind, target_id, state, last_success_at)
         values (?, 'knowledge', ?, 'idle', 1)`,
      )
      .run(`knowledge:${f.id}`, f.id);
    f.k.start();
    expect(f.sync.view().sync).toBe('none');
    expect(f.seen.at(-1)).toBe('none');
  });
});

import { it, expect, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { caller, embeddingFixture } from './testing';
import { consent } from './spaces';
import * as assets from './assets';

it('does not reacquire missing local assets during startup, even with stored consent', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  const end: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    for (const finish of end) await finish();
  });
  const h = embeddingFixture(t, seedToolRun(t).agentId, end, true);
  h.deps.settings.set(consent, true, 'local-desktop');
  t.db.write((tx) => h.deps.meta.set(tx, 'ocr.downloadAccepted', true));
  await h.restart();
  await vi.waitFor(async () =>
    expect(await h.status()).toMatchObject({
      mode: 'text-only',
      assets: { e5: { downloading: false }, ocr: { downloading: false } },
    }),
  );
  expect(h.download).not.toHaveBeenCalled();
});

it('never uses a replacement local extractor to search a previous revision', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  const end: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    for (const finish of end) await finish();
    vi.restoreAllMocks();
  });
  const h = embeddingFixture(t, seedToolRun(t).agentId, end, true);
  vi.spyOn(assets, 'cached').mockResolvedValue(true);
  vi.spyOn(assets, 'installAssets').mockResolvedValue(undefined);
  const local = vi.fn(async (texts: string[]) => texts.map(() => new Float32Array(384).fill(1)));
  h.deps.local.embed = local;
  h.memory();
  await h.e.start();
  await h.e.service.acceptModelDownload({}, caller);
  await h.e.idle();
  expect((await h.status()).mode).toBe('hybrid');
  t.db.write((tx) => tx.conn.prepare("UPDATE embedding_spaces SET model_revision='old'").run());
  local.mockClear();
  await h.e.retrieve(h.input);
  expect(local).not.toHaveBeenCalled();
});

it('L11 §6: text-only maintenance retries a failed transaction without marking it complete', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  const end: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    for (const finish of end) await finish();
  });
  const h = embeddingFixture(t, seedToolRun(t).agentId, end, false);
  const seq = h.memory();
  const chunk = h.chunk();
  const query = { ...h.input, corpus: 'knowledge' as const, itemIds: [chunk.item] };
  const marker = 'embedding.maintenanceAt';
  const settled = 15 * 60_000;
  await h.e.start();
  // The check holds the Core, so it is not a part of the start (R5514).
  t.clock.advance(settled - 1);
  expect(h.deps.meta.get(marker)).toBeUndefined();
  t.clock.advance(1);
  const last = h.deps.meta.get(marker);
  expect(last).toBe(t.clock.now());
  h.conn
    .prepare(
      "INSERT INTO memories_fts(memories_fts,rowid,title,content) SELECT 'delete',seq,title,content FROM memories WHERE seq=?",
    )
    .run(seq);
  h.conn
    .prepare(
      "INSERT INTO knowledge_chunks_fts(knowledge_chunks_fts,rowid,heading_path,text) SELECT 'delete',id,heading_path,text FROM knowledge_chunks WHERE id=?",
    )
    .run(chunk.seq);
  const day = 86_400_000;
  t.clock.advance(5 * day);
  await h.restart();
  t.clock.advance(2 * day - 1);
  expect(await h.e.retrieve(h.input)).toEqual([]);
  expect(await h.e.retrieve(query)).toEqual([]);
  h.conn.exec(`CREATE TEMP TRIGGER fail_maintenance BEFORE INSERT ON kernel_meta
    WHEN new.key = '${marker}' BEGIN SELECT RAISE(ABORT,'unavailable'); END`);
  t.clock.advance(1);
  expect(h.deps.meta.get(marker)).toBe(last);
  expect(await h.e.retrieve(h.input)).toEqual([]);
  expect(await h.e.retrieve(query)).toEqual([]);
  h.conn.exec('DROP TRIGGER fail_maintenance');
  t.clock.advance(10 * 60_000);
  expect(await h.e.retrieve(h.input)).toMatchObject([{ seq, vectorRank: null }]);
  expect(await h.e.retrieve(query)).toMatchObject([{ seq: chunk.seq, vectorRank: null }]);
  expect(h.deps.meta.get(marker)).toBe(t.clock.now());
  t.db.write((tx) => h.deps.meta.set(tx, marker, t.clock.now() + day));
  await h.restart();
  t.clock.advance(settled);
  expect(h.deps.meta.get(marker)).toBe(t.clock.now());
  expect(h.embed).not.toHaveBeenCalled();
});

it('blocks all vector use of a locked provider without selecting a local fallback', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  const end: (() => Promise<void>)[] = [];
  onTestFinished(async () => {
    for (const finish of end) await finish();
    vi.restoreAllMocks();
  });
  const h = embeddingFixture(t, seedToolRun(t).agentId, end, true);
  const listeners = new Set<() => void>();
  let held = false;
  h.deps.providerLock = {
    held: () => held,
    onUnlocked(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  await h.e.start();
  await h.set();
  await h.e.idle();
  const space = (await h.status()).active!.id;
  vi.spyOn(assets, 'cached').mockResolvedValue(true);
  h.deps.settings.set(consent, true, 'local-desktop');
  held = true;
  h.memory();
  h.profile.mockClear();
  await h.restart();
  expect(listeners.size).toBe(1);
  expect(await h.status()).toMatchObject({ mode: 'text-only', building: null });
  await h.e.retrieve(h.input);
  const chunk = { tokens: 2, hash: 'chunk', headingPath: 'route', text: 'north' };
  await expect(
    h.e.prepareChunks([chunk], { revision: 'test', approved: () => false }),
  ).rejects.toMatchObject({ code: 'vault.locked' });
  expect(h.profile).not.toHaveBeenCalled();
  expect(h.permit).not.toHaveBeenCalled();
  expect(h.embed).not.toHaveBeenCalled();
  expect(h.deps.local.embed).not.toHaveBeenCalled();
  expect(h.download).not.toHaveBeenCalled();
  held = false;
  for (const unlock of listeners) unlock();
  await h.e.idle();
  expect((await h.status()).active?.id).toBe(space);
  expect(h.embed).toHaveBeenCalledTimes(1);
  held = true;
  await h.e.retrieve(h.input);
  expect(h.embed).toHaveBeenCalledTimes(1);
  held = false;
  h.permit.mockResolvedValueOnce(false);
  await h.set('replacement');
  await h.e.idle();
  const build = (await h.status()).building!;
  expect(build.paused?.reason).toBe('budget');
  held = true;
  expect(() =>
    h.e.service.resumeEmbedding(
      { confirmEstimate: true, expectedSpaceId: build.id as `ems_${string}` },
      caller,
    ),
  ).toThrow(expect.objectContaining({ code: 'vault.locked' }));
  expect((await h.status()).building).toEqual(build);
  await h.e.close();
  expect(listeners.size).toBe(0);
});

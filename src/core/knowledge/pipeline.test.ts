import { it, afterEach, expect, vi } from 'vitest';
import { writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { KodaError } from '../kernel';
import { tempDir } from '../kernel/testing';
import { KnowledgeIdSchema } from '@koda/contracts/entities/knowledge';
import { knowledgeContract } from '@koda/contracts/rpc/knowledge';
import { createKnowledge } from './index';
import { observeWrites } from './workload-inference';
import { harness, caller } from './test-harness';
const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const f of end.splice(0).reverse()) await f();
});
function setup(accounting = false) {
  const t = migratedTestDb(),
    run = seedToolRun(t),
    h = harness(t, run, end, undefined, accounting ? tempDir() : undefined);
  const k = createKnowledge(h.d);
  end.push(k.close);
  const s = k.service;
  const agentId = run.agentId;
  const get = (id: string) => s.get({ id: KnowledgeIdSchema.parse(id) }, caller);
  const url = 'https://example.test/page';
  const link = async () =>
    KnowledgeIdSchema.parse((await s.addLink({ agentId, url }, caller)).value.id);
  const add = async (text = 'postal vocabulary') =>
    KnowledgeIdSchema.parse(
      (
        await s.addFiles(
          { agentId, uploads: [await h.upload('notes.txt', 'text/plain', text)] },
          caller,
        )
      ).value.items[0]?.id,
    );
  return { ...h, t, k, s, agentId, get, linkId: link, add, conn: t.db.conn };
}
it('L13 AC 4, L13 AC 26, L09 AC 74: unchanged folder bytes skip conversion and embedding but refresh taint marks by path and hash', async () => {
  const h = setup();
  await h.model();
  const root = join(h.t.dir, 'picked');
  await mkdir(root);
  const path = join(root, 'notes.md');
  await writeFile(path, 'postal vocabulary');
  await writeFile(join(root, 'other.md'), 'another file');
  h.paths.redeem.mockReturnValue({ kind: 'directory', path: root });
  const id = KnowledgeIdSchema.parse(
    (await h.s.addFolder({ agentId: h.agentId, grant: 'grant' }, caller)).value.id,
  );
  await h.drain();
  const convert = vi.spyOn(h.d.media, 'probe');
  h.embed.mockClear();
  h.d.taint.fileMarked = (file, host, sha) => file === path && host === null && sha.length === 64;
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(convert).not.toHaveBeenCalled();
  expect(h.embed).not.toHaveBeenCalled();
  expect(await h.get(id)).toMatchObject({ taintedFiles: 1, status: 'indexed' });
  // The row menu names the file and clears its mark; a phone gets the document without the path.
  const marked = { externalId: 'notes.md', tainted: true };
  const only = { id, limit: 200, tainted: true } as const;
  expect((await h.s.docs(only, caller)).items).toEqual([
    expect.objectContaining({ ...marked, markedPath: path }),
  ]);
  const away = await h.s.docs(only, { ...caller, principal: 'device:test' });
  expect(away.items).toEqual([expect.objectContaining(marked)]);
  expect(away.items[0]).not.toHaveProperty('markedPath');
  expect((await h.s.docs({ id, limit: 200 }, caller)).items).toHaveLength(2);
  await h.k.retrieve(h.query);
  expect(h.taint.raise).toHaveBeenCalledWith(
    expect.anything(),
    'tainted',
    'knowledge',
    expect.anything(),
  );
  h.d.taint.fileMarked = () => false;
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(h.embed).toHaveBeenCalledTimes(1);
  expect((await h.get(id)).taintedFiles).toBe(0);
  await h.k.retrieve(h.query);
  expect(h.taint.raise).toHaveBeenLastCalledWith(
    expect.anything(),
    'exposed',
    'knowledge',
    expect.anything(),
  );
});
async function evict(h: ReturnType<typeof setup>) {
  const day = 86_400_000;
  const count = () => h.conn.prepare('SELECT count(*) FROM embedding_cache').pluck().get();
  expect(count()).toBeGreaterThan(0);
  h.conn.prepare('UPDATE embedding_cache SET last_used_at=?').run(h.t.clock.now() - 31 * day);
  h.t.clock.advance(7 * day);
  await h.d.embeddings.idle();
  expect(count()).toBe(0);
}
it('L13 AC 5: incremental sync reuses equal chunks and embeddings in a fifty-section document', async () => {
  const h = setup();
  await h.model();
  const writes = observeWrites(h.t.db);
  const write = h.t.db.write.bind(h.t.db);
  h.t.db.write = (fn) => {
    const result = write(fn);
    writes.record(0, 0, 0);
    return result;
  };
  const parts = Array.from({ length: 50 }, (_, i) => '# Topic ' + i + '\npostal ' + i);
  h.link.mockImplementation(async ({ url }) => ({
    url,
    status: 200,
    mime: 'text/markdown',
    bytes: Buffer.from(parts.join('\n')),
  }));
  const id = await h.linkId();
  await h.drain();
  h.t.db.write = write;
  expect(h.embed.mock.calls.flatMap(([x]) => x.texts)).toHaveLength(50);
  expect(writes.stats.maxChunkBatch).toBeGreaterThan(0);
  expect(writes.stats.maxChunkBatch).toBeLessThanOrEqual(32);
  const ids = () => h.conn.prepare('SELECT id FROM knowledge_chunks ORDER BY id').pluck().all();
  const before = ids();
  h.embed.mockClear();
  await evict(h);
  parts[2] += ' revised';
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(h.embed.mock.calls.flatMap(([x]) => x.texts)).toHaveLength(1);
  expect(ids().filter((x) => before.includes(x))).toHaveLength(49);
});
it('L13 AC 6, L13 AC 12: duplicate after cache eviction, then remove FTS, vectors, docs and blob refs transactionally', async () => {
  const h = setup();
  await h.model();
  const id = await h.add();
  await h.drain();
  const blob = String(h.conn.prepare('SELECT blob_id FROM knowledge_items').pluck().get());
  expect(h.d.embeddings.vectorBytes(h.agentId).knowledge).toBe(512);
  const other = seedToolRun(h.t).agentId;
  h.embed.mockClear();
  await evict(h);
  let measured = false;
  vi.mocked(h.d.quota.ensureMeasured).mockImplementation(async () => {
    measured = true;
  });
  vi.mocked(h.d.quota.assertQuota).mockImplementation((id) => {
    if (other === id && !measured) throw new KodaError('db.busy');
  });
  h.t.db.write((tx) => h.k.copyItems(tx, h.agentId, other));
  await h.drain();
  expect(h.embed).not.toHaveBeenCalled();
  expect(h.d.embeddings.vectorBytes(other).knowledge).toBe(512);
  await h.s.remove({ ids: [id] }, caller);
  await h.drain();
  expect(h.d.embeddings.vectorBytes(h.agentId).knowledge).toBe(0);
  expect(h.app.blobs.info(blob)?.refs).toBe(1);
  h.t.db.write((tx) => h.k.deleteForAgent(tx, other));
  for (const table of ['knowledge_items', 'knowledge_chunks', 'knowledge_docs'])
    expect(
      h.conn
        .prepare('SELECT count(*) FROM ' + table)
        .pluck()
        .get(),
    ).toBe(0);
  expect(
    h.conn
      .prepare(
        "SELECT count(*) FROM knowledge_chunks_fts WHERE knowledge_chunks_fts MATCH 'postal'",
      )
      .pluck()
      .get(),
  ).toBe(0);
  expect(h.app.blobs.info(blob)?.refs).toBe(0);
});
it('L13 AC 7, L13 AC 8: 304 retains indexed rows, daily jitter never runs early, missed work waits two minutes at boot', async () => {
  const h = setup();
  h.link.mockImplementationOnce(async ({ url }) => ({
    url,
    status: 200,
    mime: 'text/plain',
    bytes: Buffer.from('postal vocabulary'),
    etag: 'test',
  }));
  h.link.mockResolvedValue({ status: 304 });
  const id = await h.linkId();
  await h.drain();
  const before = await h.get(id);
  h.t.clock.advance(26 * 3600000);
  h.k.start();
  h.t.clock.advance(119999);
  await h.drain();
  expect(h.link).toHaveBeenCalledTimes(1);
  h.t.clock.advance(1);
  await h.drain();
  expect(h.link).toHaveBeenLastCalledWith(expect.objectContaining({ etag: 'test' }));
  const after = await h.get(id);
  expect(after.docs).toEqual(before.docs);
  expect(after.lastSyncedAt).not.toBe(before.lastSyncedAt);
  h.t.clock.advance(23 * 3600000);
  await h.drain();
  expect(h.link).toHaveBeenCalledTimes(2);
});
it('L13 AC 13, L13 AC 21: the guarded link denial fails without indexing and emits sync transitions', async () => {
  const h = setup();
  const events = vi.fn();
  h.d.domainBus.on('sync_job.changed', events);
  h.link.mockRejectedValue(new KodaError('knowledge.invalid_url'));
  const id = await h.linkId();
  await h.drain();
  expect((await h.get(id)).status).toBe('failed');
  expect(
    h.conn
      .prepare('SELECT state FROM sync_jobs WHERE id=?')
      .pluck()
      .get('knowledge:' + id),
  ).toBe('failing');
  expect(events.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(h.conn.prepare('SELECT count(*) FROM knowledge_chunks').pluck().get()).toBe(0);
});
it.each([
  [new KodaError('net.unreachable', { detail: 'dns lookup failed' }), 1],
  [new KodaError('net.timeout', { detail: 'connect' }), 1],
  [new KodaError('net.timeout', { detail: 'total' }), 0],
  [new KodaError('net.unreachable', { detail: 'status 503' }), 0],
  [new KodaError('knowledge.location_missing'), 0],
])('L22 §2.1: a source that fails with %s has network_error %i', async (error, expected) => {
  const h = setup();
  h.link.mockRejectedValue(error);
  const id = await h.linkId();
  for (let i = 0; i < 5; i += 1) {
    await h.drain();
    h.t.clock.advance(3_600_000);
  }
  const row = () =>
    h.conn
      .prepare('SELECT state, last_error, network_error FROM sync_jobs WHERE id=?')
      .get('knowledge:' + id);
  expect(row()).toEqual({ state: 'failing', last_error: error.code, network_error: expected });
});
it('L13 AC 15: recovers a lease after restart and retries a worker crash without duplicating rows', async () => {
  const h = setup();
  const id = await h.add();
  expect(h.d.jobs.leaseNext()?.kind).toBe('knowledge.ingest');
  expect(h.d.jobs.recoverLeased()).toBe(1);
  vi.spyOn(h.d.worker!, 'chunk').mockRejectedValueOnce(new KodaError('knowledge.index_failed'));
  await h.drain();
  h.t.clock.advance(20000);
  await h.drain();
  expect((await h.get(id)).status).toBe('indexed');
  expect(h.conn.prepare('SELECT count(*) FROM knowledge_chunks').pluck().get()).toBe(1);
});
it.each(['main.lock', 'topic/.name', 'refs//heads/main', 'main.'])(
  'L13 AC 30: rejects invalid repository ref %s before enqueue',
  async (ref) => {
    const h = setup();
    await expect(
      h.s.addRepo(
        { agentId: h.agentId, source: { url: 'https://example.test/repo' }, ref },
        caller,
      ),
    ).rejects.toMatchObject({ code: 'git.invalid_ref' });
    expect(h.d.jobs.leaseNext()).toBeUndefined();
  },
);
it.each(['r?q=omitted', 'a/%2e%2e/r', 'a%2fr', 'r#branch'])(
  'L13 AC 30: rejects raw repository components %s before normalization',
  async (path) => {
    const h = setup();
    await expect(
      h.s.addRepo({ agentId: h.agentId, source: { url: 'https://example.test/' + path } }, caller),
    ).rejects.toMatchObject({ code: 'knowledge.repo_scheme' });
    expect(h.d.jobs.leaseNext()).toBeUndefined();
  },
);

it('L13 AC 19, L13 AC 30: local grants are bound to the picker and repo arguments cannot change protocols or inject options', async () => {
  const h = setup();
  const agentId = h.agentId;
  for (const url of ['file:///path', 'ssh://example.test/r', 'ext::sh -c test'])
    await expect(h.s.addRepo({ agentId, source: { url } }, caller)).rejects.toMatchObject({
      code: 'knowledge.repo_scheme',
    });
  await expect(
    h.s.addRepo(
      { agentId, source: { url: 'https://example.test/r' }, ref: '--upload-pack=x' },
      caller,
    ),
  ).rejects.toMatchObject({ code: 'git.invalid_ref' });
  expect(
    knowledgeContract.addFolder['~orpc'].inputSchema?.safeParse({ agentId, path: h.t.dir }).success,
  ).toBe(false);
  h.paths.redeem.mockImplementation(() => {
    throw new KodaError('path.grant_invalid');
  });
  await expect(h.s.addFolder({ agentId, grant: 'foreign' }, caller)).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  expect(h.paths.redeem).toHaveBeenCalledWith('foreign', caller.clientId);
});
it('L13 AC 23, L13 AC 31: imported files taint until locally vouched for', async () => {
  const h = setup();
  const ref = await h.upload('n.md', 'text/markdown', 'postal');
  const id = h.t.db.write((tx) => h.k.importFile(tx, h.agentId, ref.blobId, ref.name));
  await h.drain();
  await h.k.retrieve(h.query);
  expect(h.taint.raise).toHaveBeenLastCalledWith(
    expect.anything(),
    'tainted',
    'knowledge',
    expect.anything(),
  );
  await expect(
    h.s.setUntrusted({ id, untrusted: false }, { ...caller, principal: 'device:test' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await h.s.setUntrusted({ id, untrusted: false }, caller);
  await h.k.retrieve(h.query);
  expect(h.taint.raise).toHaveBeenLastCalledWith(
    expect.anything(),
    'exposed',
    'knowledge',
    expect.anything(),
  );
});
it('L13 AC 28: duplicate uploads do not suppress the rest of the batch', async () => {
  const h = setup(),
    existingId = await h.add('postal');
  const dup = await h.upload('another.txt', 'text/plain', 'postal');
  const unique = await h.upload('other.txt', 'text/plain', 'invoice');
  const result = await h.s.addFiles({ agentId: h.agentId, uploads: [dup, unique] }, caller);
  expect(result.value).toMatchObject({
    items: [{ name: 'other.txt' }],
    skipped: [{ existingId, code: 'knowledge.duplicate' }],
  });
});
it('L13 AC 5: a successful empty folder sync retires the last document while a failed scan retains its index', async () => {
  const h = setup();
  const root = join(h.t.dir, 'emptied');
  await mkdir(root);
  const path = join(root, 'sample.txt');
  await writeFile(path, 'postal');
  h.paths.redeem.mockReturnValue({ kind: 'directory', path: root });
  const id = KnowledgeIdSchema.parse(
    (await h.s.addFolder({ agentId: h.agentId, grant: 'grant' }, caller)).value.id,
  );
  await h.drain();
  expect(await h.k.retrieve(h.query)).toHaveLength(1);
  const { rename, unlink } = await import('node:fs/promises');
  await rename(root, root + '-gone');
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(await h.k.retrieve(h.query)).toHaveLength(1);
  await rename(root + '-gone', root);
  await unlink(path);
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(await h.k.retrieve(h.query)).toEqual([]);
});
it('L13 AC 26: an empty git diff still refreshes the file mark of an unchanged local repository file', async () => {
  const h = setup();
  const path = join(h.t.dir, 'repo');
  await mkdir(path);
  h.paths.redeem.mockReturnValue({ kind: 'directory', path });
  const read = vi.mocked(h.d.git.read);
  read.mockResolvedValueOnce({
    revision: 'one',
    files: (async function* () {
      yield { name: 'notes.md', bytes: Buffer.from('postal') };
    })(),
  });
  const id = KnowledgeIdSchema.parse(
    (await h.s.addRepo({ agentId: h.agentId, source: { grant: 'grant' } }, caller)).value.id,
  );
  await h.drain();
  h.d.taint.fileMarked = (file) => file === join(path, 'notes.md');
  read.mockResolvedValueOnce({ revision: 'two', files: (async function* () {})(), removed: [] });
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect((await h.get(id)).taintedFiles).toBe(1);
});
it('L13 AC 15: agent creation and upload claim roll back together before binding a durable lease', async () => {
  const h = setup();
  const ref = await h.upload('one.txt', 'text/plain', 'postal delivery');
  const prepared = await h.k.prepare(
    [{ kind: 'file', name: 'one.txt', location: 'one.txt', uploadId: ref.uploadId }],
    caller,
  );
  expect(() =>
    h.t.db.write((tx) => {
      prepared.bind(tx, h.agentId);
      throw new KodaError('db.busy');
    }),
  ).toThrow('db.busy');
  expect(h.d.jobs.leaseNext()).toBeUndefined();
  expect(await h.s.list({ agentId: h.agentId }, caller)).toEqual([]);
  h.t.db.write((tx) => prepared.bind(tx, h.agentId));
  await prepared.dispose();
  await h.drain();
  expect((await h.k.retrieve(h.query))[0]?.text).toContain('delivery');
});
it('L13 AC 12: cancels a pending source read before a late completion can resurrect its documents', async () => {
  const h = setup();
  let started!: () => void, resume!: () => void;
  const begun = new Promise<void>((resolve) => {
      started = resolve;
    }),
    waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });
  h.link.mockImplementationOnce(async ({ signal, url }) => {
    started();
    await waiting;
    expect(signal.aborted).toBe(true);
    return { status: 200, mime: 'text/plain', url, bytes: Buffer.from('postal') };
  });
  const id = await h.linkId();
  const done = h.drain();
  await begun;
  await h.s.remove({ ids: [id] }, caller);
  resume();
  await done;
  expect(h.conn.prepare('SELECT count(*) FROM knowledge_docs').pluck().get()).toBe(0);
  expect(h.conn.prepare('SELECT count(*) FROM knowledge_items').pluck().get()).toBe(0);
});
it('L13 AC 21: a quota failure during staging rolls back hidden rows and keeps the old index available', async () => {
  const h = setup();
  const id = await h.linkId();
  await h.drain();
  h.link.mockImplementationOnce(async ({ url }) => ({
    status: 200,
    mime: 'text/plain',
    url,
    bytes: Buffer.from('postal replacement'),
  }));
  vi.mocked(h.d.quota.assertQuota)
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      throw new KodaError('storage.quota_exceeded');
    });
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(h.conn.prepare('SELECT count(*) FROM knowledge_docs').pluck().get()).toBe(1);
  expect((await h.k.retrieve(h.query))[0]?.text).toContain('vocabulary');
  expect((await h.get(id)).warnings).toContainEqual({ key: 'knowledge.sync_failed' });
});
it('L13 AC 19: honours the 5000-file cap across git deltas and reports adapter truncation', async () => {
  const h = setup(),
    read = vi.mocked(h.d.git.read);
  read.mockResolvedValueOnce({
    revision: 'a',
    files: (async function* () {
      yield { name: 'one.md', bytes: Buffer.from('postal') };
    })(),
  });
  const id = KnowledgeIdSchema.parse(
    (
      await h.s.addRepo(
        { agentId: h.agentId, source: { url: 'https://example.test/tree' } },
        caller,
      )
    ).value.id,
  );
  await h.drain();
  h.conn
    .prepare(
      "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<4999) INSERT INTO knowledge_docs(item_id,external_id,title,mime,size_bytes,content_hash,markdown_hash,status) SELECT ?, 'existing'||x,'x','text/plain',1,'h','m','indexed' FROM n",
    )
    .run(id);
  read.mockResolvedValueOnce({
    revision: 'b',
    removed: [],
    files: (async function* () {
      yield { name: 'overflow.md', bytes: Buffer.from('postal') };
    })(),
  });
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(
    h.conn.prepare('SELECT count(*) FROM knowledge_docs WHERE item_id=?').pluck().get(id),
  ).toBe(5000);
  expect((await h.get(id)).warnings).toContainEqual({ key: 'knowledge.truncated' });
  read.mockResolvedValueOnce({
    revision: 'c',
    removed: ['existing1'],
    truncated: true,
    files: (async function* () {})(),
  });
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect((await h.get(id)).warnings).toContainEqual({ key: 'knowledge.truncated' });
  expect(
    h.conn.prepare('SELECT count(*) FROM knowledge_docs WHERE item_id=?').pluck().get(id),
  ).toBe(4999);
});

it('L13 AC 31, L10 AC 19: archive links use link admission, start untrusted and roll back with the agent', () => {
  const h = setup();
  const link = 'https://example.test/imported#section';
  const insert = () => h.t.db.write((tx) => h.k.importLink(tx, h.agentId, link));
  expect(() => h.t.db.write((tx) => h.k.importLink(tx, h.agentId, 'file:///outside'))).toThrow(
    expect.objectContaining({ code: 'knowledge.invalid_url' }),
  );
  expect(() =>
    h.t.db.write((tx) => {
      h.k.importLink(tx, h.agentId, link);
      throw new Error('cancel');
    }),
  ).toThrow('cancel');
  const id = insert();
  expect(
    h.conn.prepare('select origin,location,force_taint from knowledge_items where id=?').get(id),
  ).toEqual({ origin: 'url', location: 'https://example.test/imported', force_taint: 1 });
  expect(insert).toThrow(expect.objectContaining({ code: 'knowledge.duplicate' }));
});
it('L13 debits one knowledge batch at the exact storage limit and releases it on deletion', async () => {
  const h = setup(true);
  await h.model();
  const parts = Array.from({ length: 8 }, (_, i) => '# Topic ' + i + '\npostal ' + i);
  h.link.mockImplementation(async ({ url }) => ({
    url,
    status: 200,
    mime: 'text/markdown',
    bytes: Buffer.from(parts.join('\n')),
  }));
  const item = await h.linkId();
  await h.drain();
  const { agentId, conn, app, t } = h;
  const chunks = conn
    .prepare('SELECT id FROM knowledge_chunks ORDER BY id')
    .pluck()
    .all() as number[];
  expect(chunks).toHaveLength(8);
  const limit = 100 * 1024 * 1024;
  const vectors = chunks.length * 512;
  const storage = app.accounting;
  const usage = () => storage.summary(agentId);
  const before = usage().usedBytes!;
  expect(before).toBeGreaterThan(vectors);
  t.db.write((tx) => {
    conn.prepare('UPDATE agents SET storage_limit_bytes=? WHERE id=?').run(limit, agentId);
    h.d.embeddings.remove(tx, 'knowledge', chunks);
    storage.applyDelta(tx, agentId, { artifacts: limit - before });
  });
  expect(usage()).toEqual({ usedBytes: limit - vectors, status: 'near' });
  const restore = () => t.db.write((tx) => h.d.embeddings.changed(tx, 'knowledge', chunks));
  const hold = storage.reserve(agentId, 1);
  try {
    expect(restore).toThrow(expect.objectContaining({ code: 'storage.quota_exceeded' }));
    expect(usage()).toEqual({ usedBytes: limit - vectors, status: 'near' });
    expect(h.d.embeddings.vectorBytes(agentId).knowledge).toBe(0);
  } finally {
    hold.release();
  }
  const apply = vi.spyOn(storage, 'applyDelta');
  try {
    restore();
    expect(usage()).toEqual({ usedBytes: limit, status: 'full' });
    expect(h.d.embeddings.vectorBytes(agentId).knowledge).toBe(vectors);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(expect.anything(), agentId, { knowledge: vectors });
  } finally {
    apply.mockRestore();
  }
  await h.s.remove({ ids: [item] }, caller);
  await h.drain();
  expect(h.d.embeddings.vectorBytes(agentId).knowledge).toBe(0);
  expect(usage().usedBytes).toBe(limit - before);
});

it('R5499: a slow computer writes a document in short pieces, and a cut between two leaves the old index', async () => {
  const h = setup();
  const text = (word: string) =>
    Array.from({ length: 60 }, (_, i) => `# Topic ${i.toString()}\n${word} ${i.toString()}`).join(
      '\n',
    );
  let word = 'postal';
  h.link.mockImplementation(async ({ url }) => ({
    url,
    status: 200,
    mime: 'text/markdown',
    bytes: Buffer.from(text(word)),
  }));
  const id = await h.linkId();
  await h.drain();
  const visible = () =>
    h.conn
      .prepare(
        "SELECT c.text FROM knowledge_chunks c JOIN knowledge_docs d ON d.id=c.doc_id WHERE d.status='indexed'",
      )
      .pluck()
      .all() as string[];
  expect(visible()).toHaveLength(60);

  // Each look at the clock costs a millisecond, so a write ends after a few rows.
  const clock = h.d.clock as typeof h.t.clock;
  const monotonic = clock.monotonic.bind(clock);
  const ticking = vi.spyOn(clock, 'monotonic').mockImplementation(() => {
    clock.advance(1);
    return monotonic();
  });
  const total = h.conn.prepare('SELECT count(*) FROM knowledge_chunks').pluck();
  const write = h.t.db.write.bind(h.t.db);
  const steps: number[] = [];
  let cut = 3;
  h.t.db.write = (fn) => {
    const before = total.get() as number;
    const result = write(fn);
    const step = (total.get() as number) - before;
    if (step) steps.push(step);
    if (step > 0 && --cut === 0) throw new KodaError('knowledge.index_failed');
    return result;
  };
  word = 'nautical';
  await h.s.syncNow({ id }, caller);
  await h.drain();
  expect(steps.slice(0, 3)).toHaveLength(3);
  expect(visible().every((row) => row.includes('postal'))).toBe(true);
  expect(visible()).toHaveLength(60);

  // The job runs again after its delay, as after a restart.
  clock.advance(20_000);
  await h.drain();
  ticking.mockRestore();
  expect(visible().filter((row) => row.includes('nautical'))).toHaveLength(60);
  expect(total.get()).toBe(60);
  expect(Math.max(...steps)).toBeLessThanOrEqual(4);
});

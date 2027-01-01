import { afterEach, describe, expect, it, vi } from 'vitest';
import { fullDisk, migratedTestDb, seedToolRun } from '../db/testing';
import { KodaError } from '../kernel';
import { caller, embeddingFixture, respond } from './testing';
import { consent, day, spaces } from './spaces';
import { table } from './vector-tables';

const end: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of end.splice(0).reverse()) await fn();
});
function harness(extension = true) {
  const t = migratedTestDb();
  return embeddingFixture(t, seedToolRun(t).agentId, end, extension);
}

it('L11 AC 9: serves scoped text-only hits without an active space', async () => {
  const h = harness();
  const seq = h.memory();
  await h.e.start();
  expect(await h.status()).toMatchObject({
    mode: 'text-only',
    download: 'not-asked',
    active: null,
  });
  expect(await h.e.retrieve(h.input)).toMatchObject([{ seq, vectorRank: null, lexicalRank: 1 }]);
  expect(h.embed).not.toHaveBeenCalled();
});
it('L02 AC 18: boots with no extension and retains lexical recall', async () => {
  const h = harness(false);
  const seq = h.memory();
  await h.e.start();
  expect(await h.e.retrieve(h.input)).toMatchObject([{ seq, vectorRank: null }]);
  expect((await h.status()).mode).toBe('text-only');
  await expect(h.set()).rejects.toMatchObject({ code: 'embedding.unavailable' });
});
it('L26 AC 19: false consent prevents acquisition across restarts and local selection', async () => {
  const h = harness();
  h.deps.settings.set(consent, false, 'local-desktop');
  await h.e.start();
  await expect(h.e.service.setEmbeddingModel({ kind: 'local' }, caller)).rejects.toThrow();
  await h.none();
  await h.restart();
  expect((await h.status()).download).toBe('declined');
  expect(h.download).not.toHaveBeenCalled();
});
it('L11 AC 21: checks consent independently, surfaces failed verification and retries with backoff', async () => {
  const h = harness();
  await h.e.start();
  expect(() =>
    h.e.service.acceptModelDownload({}, { principal: 'system', clientId: 'bad' }),
  ).toThrow();
  expect(h.download).not.toHaveBeenCalled();
  await h.e.service.acceptModelDownload({}, caller);
  await vi.waitFor(async () =>
    expect(await h.status()).toMatchObject({
      mode: 'text-only',
      download: 'accepted',
      assets: { e5: { error: 'embedding.integrity', ready: false } },
    }),
  );
  expect(h.download).toHaveBeenCalledTimes(1);
  h.t.clock.advance(59999);
  expect(h.download).toHaveBeenCalledTimes(1);
  h.t.clock.advance(1);
  await vi.waitFor(() => expect(h.download).toHaveBeenCalledTimes(2));
  await expect(h.e.ocr(new Uint8Array(1))).rejects.toMatchObject({
    code: 'knowledge.needs_reading',
  });
  await h.e.acceptOcrDownload({}, caller);
  await vi.waitFor(() => expect(h.download).toHaveBeenCalledTimes(3));
  expect(h.download.mock.calls[2]?.[0]).toContain('tessdata_fast');
});

it('L11 AC 14: serves the old space through replacement, activates both indexes and expires the old tables after one day', async () => {
  const h = harness();
  const seq = h.memory(),
    { item } = h.chunk();
  await h.e.start();
  const first = await h.set();
  await h.e.idle();
  expect((await h.status()).active?.id).toBe(first.value?.id);
  expect(h.e.vectorBytes(h.agentId)).toEqual({ memory: 512, knowledge: 512 });
  const second = await h.set('two');
  expect(await h.status()).toMatchObject({
    active: first.value && { id: first.value.id },
    building: { id: second.value?.id },
  });
  expect(await h.e.retrieve(h.input)).toMatchObject([{ seq, vectorRank: 1 }]);
  expect(h.embed.mock.calls.at(-1)?.[0].model).toBe('one');
  await h.e.idle();
  expect((await h.status()).active?.model).toBe('two');
  const query = { ...h.input, corpus: 'knowledge' as const, itemIds: [item] };
  expect(await h.e.retrieve(query)).toMatchObject([{ vectorRank: 1, lexicalRank: 1 }]);
  expect(await h.e.retrieve({ ...query, itemIds: [] })).toEqual([]);
  expect(h.embed.mock.calls.filter(([req]) => req.mode === 'query')).toHaveLength(2);
  expect(h.e.vectorBytes(h.agentId)).toEqual({ memory: 1024, knowledge: 1024 });
  h.t.clock.advance(day - 1);
  expect(spaces(h.conn)).toHaveLength(2);
  h.t.clock.advance(1);
  expect(spaces(h.conn)).toHaveLength(1);
  expect(h.e.vectorBytes(h.agentId)).toEqual({ memory: 512, knowledge: 512 });
  expect(() => h.conn.prepare('select * from ' + table('memory', first.value!.id))).toThrow();
});
it.each(['admission', 'dispatch'])(
  'L11 AC 22: guards a 1.5M-token rebuild and resumes after a budget pause at %s',
  async (phase) => {
    const h = harness();
    let inWriter = 0;
    h.deps.estimateTokens = () => {
      if (h.conn.inTransaction) inWriter++;
      return 1500000;
    };
    h.chunk(3);
    await h.e.start();
    await expect(h.set()).rejects.toMatchObject({
      code: 'embedding.confirm_required',
      messageRef: {
        key: 'embedding.confirm_required',
        params: { tokens: 1500000, costMicro: 'unknown' },
      },
    });
    expect(spaces(h.conn)).toEqual([]);
    if (phase === 'admission') h.permit.mockResolvedValueOnce(false);
    else h.embed.mockRejectedValueOnce(new KodaError('knowledge.budget_paused'));
    await h.set('one', true);
    await h.e.idle();
    expect((await h.status()).paused).toEqual({
      reason: 'budget',
      tokens: 1500000,
      costMicro: null,
    });
    expect(h.permit).toHaveBeenCalledWith(h.providerId, 'one', 1500000);
    expect(h.embed).toHaveBeenCalledTimes(phase === 'admission' ? 0 : 1);
    const build = (await h.status()).building;
    if (!build) throw new Error('Expected a paused build');
    await expect(h.set('other')).rejects.toMatchObject({ code: 'embedding.confirm_required' });
    expect((await h.status()).building).toEqual(build);
    expect(inWriter).toBe(0);
    expect(() =>
      h.e.service.resumeEmbedding(
        { confirmEstimate: true, expectedSpaceId: 'ems_01JF0000000000000000000000' },
        caller,
      ),
    ).toThrow(expect.objectContaining({ code: 'embedding.nothing_paused' }));
    expect((await h.status()).building?.paused).toEqual(build.paused);
    await h.e.service.resumeEmbedding(
      { confirmEstimate: true, expectedSpaceId: build.id as `ems_${string}` },
      caller,
    );
    await h.e.idle();
    expect((await h.status()).mode).toBe('hybrid');
    h.profile.mockReturnValue({ ...h.profile(), revision: '2' });
    await h.restart();
    expect(await h.status()).toMatchObject({
      mode: 'hybrid',
      paused: { reason: 'confirm' },
      active: { modelRevision: '1' },
    });
  },
);
it('L11 AC 35: none discards unfinished work immediately and retires the active index for 24h', async () => {
  const h = harness();
  h.memory();
  await h.e.start();
  await h.set();
  await h.e.idle();
  await h.set('two');
  await h.none();
  await h.e.idle();
  expect(await h.status()).toMatchObject({ mode: 'text-only', active: null, building: null });
  expect(spaces(h.conn).map((s) => s.state)).toEqual(['retired']);
  h.t.clock.advance(day);
  expect(spaces(h.conn)).toEqual([]);
});
it('R5768: an index that a full disk keeps is removed when the disk has room', async () => {
  const h = harness();
  h.memory();
  await h.e.start();
  await h.set();
  await h.e.idle();
  await h.none();
  await h.e.idle();
  const room = fullDisk(h.t.db);
  h.t.clock.advance(day);
  room();
  expect(spaces(h.conn).map((s) => s.state)).toEqual(['retired']);
  h.t.clock.advance(10 * 60_000);
  expect(spaces(h.conn)).toEqual([]);
});
it('R5768: a full disk while an index is built ends no work of the Core, and the index is built', async () => {
  const h = harness();
  h.memory();
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  end.push(async () => void process.off('unhandledRejection', unhandled));
  await h.e.start();
  let room: (() => void) | undefined;
  h.embed.mockImplementation(async () => {
    room ??= fullDisk(h.t.db);
    throw new Error('offline');
  });
  await h.set();
  await h.e.idle();
  for (let n = 0; n < 4; n++) {
    h.t.clock.advance(10 * 60_000);
    await h.e.idle();
  }
  room?.();
  h.embed.mockImplementation(respond);
  h.t.clock.advance(10 * 60_000);
  await h.e.idle();
  await new Promise((resolve) => setImmediate(resolve));
  expect(unhandled).not.toHaveBeenCalled();
  expect((await h.status()).mode).toBe('hybrid');
});
it('resumes after 64 rows without repeating the first batch and rejects stale results on delete', async () => {
  const h = harness();
  const seq = h.memory('oldest');
  for (let n = 0; n < 64; n++) h.memory();
  h.embed.mockImplementationOnce(respond).mockRejectedValueOnce(new Error('offline'));
  await h.e.start();
  await h.set();
  await h.e.idle();
  expect(h.e.vectorBytes(h.agentId).memory).toBe(64 * 512);
  expect((await h.status()).building?.progress).toBeCloseTo(64 / 65);
  h.embed.mockImplementationOnce(async (req) => {
    expect(req.texts).toEqual(['title\noldest']);
    h.t.db.write((tx) => {
      h.e.remove(tx, 'memory', [seq]);
      tx.conn.prepare('DELETE FROM memories WHERE seq=?').run(seq);
    });
    return respond(req);
  });
  await h.restart();
  expect((await h.status()).mode).toBe('hybrid');
  expect(h.embed).toHaveBeenCalledTimes(3);
  expect(h.e.vectorBytes(h.agentId).memory).toBe(64 * 512);
});
it('L27 B24: measures the vectors of an agent from the blocks of the index, without the vectors', async () => {
  const h = harness();
  const seqs = Array.from({ length: 9 }, () => h.memory());
  await h.e.start();
  const first = await h.set();
  await h.e.idle();
  h.t.db.write((tx) => h.e.remove(tx, 'memory', seqs.slice(2, 5)));
  const name = table('memory', first.value!.id);
  const seen: string[] = [];
  const prepare = h.conn.prepare.bind(h.conn);
  vi.spyOn(h.conn, 'prepare').mockImplementation((sql: string) => {
    seen.push(sql);
    return prepare(sql);
  });
  const { memory } = h.e.vectorBytes(h.agentId);
  vi.restoreAllMocks();
  const counted = h.conn.prepare(`SELECT count(*) FROM ${name} WHERE agent_key=?`).pluck();
  expect(memory).toBe(6 * 512);
  expect(memory).toBe(Number(counted.get(h.agentId)) * 512);
  expect(h.e.vectorBytes('agt_other')).toEqual({ memory: 0, knowledge: 0 });
  expect(seen.some((sql) => sql.includes(name))).toBe(true);
  expect(seen.filter((sql) => new RegExp(`${name}(?!_chunks)`).test(sql))).toEqual([]);
});
it('retries vector failures without disturbing the active index and rolls back quota changes with deletion', async () => {
  const h = harness();
  const seq = h.memory();
  await h.e.start();
  await h.set();
  await h.e.idle();
  expect(h.applyDelta).toHaveBeenCalledWith(expect.anything(), h.agentId, { memory: 512 });
  expect(() =>
    h.t.db.write((tx) => {
      h.e.remove(tx, 'memory', [seq]);
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(h.e.vectorBytes(h.agentId).memory).toBe(512);
  h.embed.mockResolvedValue([new Float32Array(128)]);
  await h.set('broken');
  await h.e.idle();
  for (let n = 0; n < 2; n++) {
    h.t.clock.advance(600000);
    await h.e.idle();
  }
  expect(await h.status()).toMatchObject({ active: { model: 'one' }, building: null });
  expect(await h.e.retrieve(h.input)).toMatchObject([{ seq, vectorRank: null }]);
  h.deps.domainBus.emit('provider.disconnected', { providerId: h.providerId });
  expect((await h.status()).mode).toBe('text-only');
  expect(h.download).not.toHaveBeenCalled();
});
it('checks chunk eligibility and cost before staging and consumes only exact cached passages', async () => {
  const h = harness();
  await h.e.start();
  await h.set();
  await h.e.idle();
  const consent = (accepted: boolean) => ({ revision: 'test', approved: () => accepted });
  h.deps.estimateTokens = () => 1200000;
  const chunk = { tokens: 3, hash: 'hash', headingPath: 'title', text: 'pessoal' };
  expect((await h.e.prepareChunks([chunk], consent(false))).paused?.reason).toBe('confirm');
  h.permit.mockResolvedValueOnce(false);
  expect((await h.e.prepareChunks([chunk], consent(true))).paused?.reason).toBe('budget');
  expect(h.embed).not.toHaveBeenCalled();
  await h.e.prepareChunks([chunk, chunk], consent(true));
  expect(h.embed.mock.calls[0]?.[0].texts).toEqual(['title\npessoal']);
  const seq = h.chunk().seq;
  h.t.db.write((tx) => h.e.changed(tx, 'knowledge', [seq]));
  expect(h.e.vectorBytes(h.agentId).knowledge).toBe(512);
  await h.e.idle();
  expect(h.embed).toHaveBeenCalledTimes(1);
  h.t.db.conn.exec('DELETE FROM embedding_cache');
  expect((await h.e.prepareChunks([chunk], consent(false))).paused).toBeUndefined();
  expect(h.embed).toHaveBeenCalledTimes(1);
  expect(
    (await h.e.prepareChunks([{ ...chunk, text: 'different' }], consent(false))).paused?.reason,
  ).toBe('confirm');
  expect(
    (await h.e.prepareChunks([{ ...chunk, headingPath: 'other' }], consent(false))).paused?.reason,
  ).toBe('confirm');
  h.t.db.write((tx) => {
    h.e.remove(tx, 'knowledge', [seq]);
    tx.conn.prepare('DELETE FROM knowledge_chunks WHERE id=?').run(seq);
  });
  expect(h.e.vectorBytes(h.agentId).knowledge).toBe(0);
  expect(h.applyDelta).toHaveBeenCalledWith(expect.anything(), h.agentId, { knowledge: -512 });
});
it('invalidates stale vectors on recovery from extension loss and honors none across the outage', async () => {
  const h = harness();
  const seq = h.memory();
  await h.e.start();
  await h.set();
  await h.e.idle();
  h.deps.vectorEnabled = false;
  await h.restart();
  expect(h.e.vectorBytes(h.agentId)).toEqual({ memory: 512, knowledge: 0 });
  h.t.db.write((tx) => {
    tx.conn.prepare("UPDATE memories SET content='changed' WHERE seq=?").run(seq);
    h.e.changed(tx, 'memory', [seq]);
  });
  h.deps.vectorEnabled = true;
  await h.restart();
  expect(h.embed.mock.calls.at(-1)?.[0].texts).toEqual(['title\nchanged']);
  await h.set('new');
  h.deps.vectorEnabled = false;
  await h.restart();
  await h.none();
  h.deps.vectorEnabled = true;
  await h.restart();
  expect((await h.status()).mode).toBe('text-only');
});

it('L13 §5.5: empty knowledge scopes do not send query text to an embedding provider', async () => {
  const h = harness();
  const { item } = h.chunk();
  await h.set();
  await h.e.idle();
  h.embed.mockClear();
  const query = { ...h.input, corpus: 'knowledge' as const };
  expect(await h.e.retrieve({ ...query, itemIds: [] })).toEqual([]);
  expect(await h.e.retrieve({ ...query, agentId: h.t.ids.next('agt') })).toEqual([]);
  expect(h.embed).not.toHaveBeenCalled();
  expect(await h.e.retrieve({ ...query, itemIds: [item] })).toHaveLength(1);
  expect(h.embed).toHaveBeenCalledOnce();
});

describe('R5497: the quote of a new space', () => {
  it('counts for 4 ms at a time and lets the Core work in between', async () => {
    const h = harness();
    for (let i = 0; i < 250; i++) h.chunk(3, 'word', 'Heading', String(i));
    await h.e.start();
    let turn = 0;
    let going = true;
    const other = () => {
      turn++;
      if (going) setImmediate(other);
    };
    const inTurn = new Map<number, number>();
    h.deps.estimateTokens = () => {
      h.t.clock.advance(1);
      inTurn.set(turn, (inTurn.get(turn) ?? 0) + 1);
      return 10_000;
    };
    setImmediate(other);
    await expect(h.set()).rejects.toMatchObject({
      messageRef: { params: { tokens: 2_500_000 } },
    });
    going = false;
    expect(Math.max(...inTurn.values())).toBeLessThanOrEqual(8);
    expect(turn).toBeGreaterThan(30);
  });

  it('never replaces a choice that was made while it counted', async () => {
    const h = harness();
    for (let i = 0; i < 50; i++) h.chunk(3, 'word', 'Heading', String(i));
    await h.e.start();
    h.deps.estimateTokens = () => {
      h.t.clock.advance(1);
      return 1;
    };
    const slow = Promise.resolve(h.set('one')).then(
      () => 'applied',
      (error: unknown) => (error as KodaError).code,
    );
    await h.none();
    expect(await slow).toBe('rpc.cancelled');
    expect(spaces(h.conn)).toEqual([]);
  });
});

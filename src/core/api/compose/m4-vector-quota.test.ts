import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { vectorCorpora, vectorDefinition, vectorPartition, vectorTable } from '../../db';
import { desktopFixture, type Desktop } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

function retained(t: Desktop, agentId: string, otherId: string) {
  const id = 'ems_01JBHNY1CSTART3J29PZ4P6011';
  const unit = new Float32Array(384);
  unit[0] = 1;
  t.db
    .prepare(
      `insert into embedding_spaces(id,kind,model,model_revision,dimensions,recall_floor,
   vector_only_floor,state,created_at) values (?,'local','offline','1',384,0,0,'active',1)`,
    )
    .run(id);
  for (const corpus of vectorCorpora) {
    t.db.exec(vectorDefinition(corpus, id, 384, 'current'));
    const table = vectorTable(corpus, id);
    const insert = t.db.prepare(
      `insert into ${table}(${vectorPartition(corpus)},embedding) values (?,?)`,
    );
    insert.run(agentId, unit);
    insert.run(otherId, unit);
    insert.run(agentId, unit);
    if (corpus === 'memory') t.db.exec(`delete from ${table} where rowid=1`);
  }
  return id;
}

it('L02 §5.12 retains the exact quota in both corpora after restarting without sqlite-vec', async () => {
  const t = await desktop();
  const { agent: a } = await t.chat('North');
  const { agent: b } = await t.chat('South');
  const space = retained(t, a.id, b.id);
  const read = (id: typeof a.id) => t.client.agents.storage({ id, recount: true });
  const before = await read(a.id);
  expect(before.breakdown).toMatchObject({ memory: 384 * 4, knowledge: 2 * 384 * 4 });
  const native = Database.prototype.loadExtension;
  const load = vi.spyOn(Database.prototype, 'loadExtension').mockImplementation(function (
    this: Database.Database,
    path: string,
  ) {
    // The independent canary scan still checks every virtual table on its read connection.
    if (this.readonly) return native.call(this, path);
    throw new Error('missing optional extension');
  });
  try {
    await t.restart();
    expect(() => t.db.prepare('select vec_version()')).toThrow();
    expect((await read(a.id)).breakdown).toEqual(before.breakdown);
    expect((await read(b.id)).breakdown).toMatchObject({ memory: 384 * 4, knowledge: 384 * 4 });
    const name = vectorTable('knowledge', space);
    const previous = t.db
      .prepare(`select chunk_id from ${name}_rowids where rowid=1`)
      .pluck()
      .get();
    try {
      t.db.exec(`update ${name}_rowids set chunk_id=-1 where rowid=1`);
      await expect(read(a.id)).rejects.toMatchObject({ code: 'storage.dir_unavailable' });
      expect(
        t.db
          .prepare('select knowledge_bytes from agent_storage_usage where agent_id=?')
          .pluck()
          .get(a.id),
      ).toBe(before.breakdown.knowledge);
    } finally {
      t.db.prepare(`update ${name}_rowids set chunk_id=? where rowid=1`).run(previous);
    }
  } finally {
    load.mockRestore();
  }
});

it(
  'L11 §6: eight daily Core starts do not delay weekly FTS repair or expiry of cached vectors',
  { timeout: 60_000 },
  async () => {
    const t = await desktop();
    // The check waits this long after a start (R5514).
    const settled = 15 * 60_000;
    await t.restart('restore');
    t.clock.advance(settled);
    const { agent } = await t.chat('Beacon');
    const { agent: other } = await t.chat('Harbor');
    const space = retained(t, agent.id, other.id);
    const day = 86_400_000;
    const {
      value: { id },
    } = await t.client.memory.create({
      scope: 'agent',
      agentId: agent.id,
      kind: 'fact',
      title: 'Signal',
      content: 'Amber lighthouse',
    });
    const hits = async () =>
      (await t.client.memory.list({ agentId: agent.id, query: 'lighthouse' })).items.map(
        (row) => row.id,
      );
    const removeIndex = () =>
      t.db
        .prepare(
          "INSERT INTO memories_fts(memories_fts,rowid,title,content) SELECT 'delete',seq,title,content FROM memories WHERE id=?",
        )
        .run(id);
    const cache = () =>
      t.db.prepare('select text_hash from embedding_cache order by text_hash').pluck().all();
    const add = (label: string, age: number) =>
      t.db
        .prepare(
          'insert into embedding_cache(space_id,text_hash,vector,last_used_at) values(?,?,zeroblob(1536),?)',
        )
        .run(space, label, t.clock.now() - age * day);
    expect(await hits()).toEqual([id]);
    removeIndex();
    add('expired', 31);
    add('fresh', 1);
    for (let i = 1; i <= 8; i++) {
      await t.restart('restore', { offlineMs: day });
      t.clock.advance(settled);
      expect({ hits: await hits(), cache: cache() }, 'Day ' + i).toEqual({
        hits: i < 7 ? [] : [id],
        cache: i < 7 ? ['expired', 'fresh'] : ['fresh'],
      });
    }
    removeIndex();
    add('missed', 31);
    await t.restart('restore', { offlineMs: day });
    t.clock.advance(settled);
    expect(await hits()).toEqual([]);
    await t.restart('restore', { offlineMs: 7 * day });
    t.clock.advance(settled);
    expect(await hits()).toEqual([id]);
    expect(cache()).toEqual(['fresh']);
  },
);

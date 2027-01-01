import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore, createKernelMeta } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createSearch, type SearchService } from '../../search';
import { fakeAgentDirectory, recordingBus, recordingJobs } from '../testing';
import { createConversations } from './service';

let t: MigratedTestDb;
let directory: ReturnType<typeof fakeAgentDirectory>;
let engine: ReturnType<typeof createConversations>;
let search: SearchService;

beforeEach(() => {
  t = migratedTestDb();
  directory = fakeAgentDirectory(t.db, t.ids);
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  engine = createConversations({
    ...t,
    events,
    directory,
    jobs: recordingJobs(),
    bus: recordingBus(),
  });
  search = createSearch({
    ...t,
    meta: createKernelMeta(t),
    onFeedAppended: (handler) => t.bus.on('feed.appended', handler),
  });
  search.register(engine.searchSource);
  search.start();
});
afterEach(() => {
  search.stop();
  t.close();
});

const hits = async (q: string) =>
  (await search.query({ q }, 'local-desktop')).groups.flatMap((g) =>
    g.items.map((i) => i.entityId),
  );

describe('conversations in the search index (L06 §5.19, L25 §2.1)', async () => {
  it('indexes the title, tag and member names, and follows renames', async () => {
    const ada = directory.add('Ada Lovelace');
    const c = engine.service.openDm(ada).conversation;
    expect(await hits('lovelace')).toEqual([c.id]);
    engine.service.update({ id: c.id, title: 'Engine notes', tag: 'analytical' }, 'local-desktop');
    expect(await hits('engine')).toEqual([c.id]);
    expect(await hits('analytical')).toEqual([c.id]);
    // The member name stays a keyword after the title changed.
    expect(await hits('lovelace')).toEqual([c.id]);
  });

  it('re-reads the conversations an agent leads when that agent is renamed', async () => {
    const ada = directory.add('Ada Lovelace');
    const c = engine.service.openDm(ada).conversation;
    directory.rename(ada, 'Ada Byron');
    // What the agents module appends when it renames an agent.
    t.db.write((tx) => t.feed.append(tx, [{ topic: 'agents', entityId: ada, op: 'upsert' }]));
    expect(await hits('byron')).toEqual([c.id]);
  });

  it('L25 AC 4: hidden run and worker conversations never appear in unscoped results', async () => {
    const ada = directory.add('Ada');
    engine.service.create({
      kind: 'session',
      agentIds: [ada],
      title: 'Nightly digest run',
      hidden: true,
      origin: 'automation',
    });
    engine.service.create({
      kind: 'session',
      agentIds: [ada],
      title: 'Nightly digest worker',
      hidden: true,
      origin: 'worker',
    });
    const visible = engine.service.create({ kind: 'session', agentIds: [ada], title: 'Nightly' });
    expect(await hits('nightly')).toEqual([visible.id]);
  });

  it('L25 AC 19: after deleting a conversation, a term only it had returns nothing', async () => {
    const ada = directory.add('Ada');
    const c = engine.service.openDm(ada).conversation;
    engine.service.update({ id: c.id, title: 'Zebra migration' }, 'local-desktop');
    expect(await hits('zebra')).toEqual([c.id]);
    engine.service.remove(c.id, 'local-desktop');
    expect(await hits('zebra')).toEqual([]);
    expect(t.db.conn.prepare('select count(*) from search_docs').pluck().get()).toBe(0);
    search.rebuild();
    expect(await hits('zebra')).toEqual([]);
  });
});

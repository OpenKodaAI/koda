import { expect, it } from 'vitest';
import { SearchResultSchema } from '@koda/contracts/entities/search';
import { createEventStore, createKernelMeta, publishEvent } from '../db';
import { migratedTestDb } from '../db/testing';
import { createDomainBus } from '../kernel';
import type { SearchDocument, SearchSource } from './ports';
import { createSearch } from './service';

it('L14 AC 23: projects the changed artifact, filters its current audience and consumes deletion on restart', async () => {
  const t = migratedTestDb();
  const agentId = `agt_${t.ids.ulid()}` as const;
  const artifactId = `art_${t.ids.ulid()}` as const;
  const docs = new Map<string, SearchDocument>();
  const source: SearchSource = {
    kind: 'artifact',
    topic: null,
    document: (id) => docs.get(id) ?? null,
    entityIds: () => docs.keys(),
  };
  const bus = { events: createEventStore(t), domainBus: createDomainBus() };
  function publish(op: 'upsert' | 'delete') {
    t.db.write((tx) => {
      const entity = { entityKind: 'artifact', entityId: artifactId };
      const payload = { agentId, artifactId };
      if (op === 'delete')
        publishEvent(bus, tx, 'artifact.deleted', 'system', { ...payload, reason: 'user' }, entity);
      else publishEvent(bus, tx, 'artifact.created', 'system', payload, entity);
      t.feed.append(tx, [{ topic: 'artifacts', entityId: agentId, op }]);
    });
  }
  let allow = false;
  const open = () => {
    const search = createSearch({
      ...t,
      meta: createKernelMeta(t),
      onFeedAppended: (handler) => t.bus.on('feed.appended', handler),
      visible: (principal, kind, id) =>
        principal === 'local-desktop' || (allow && kind === 'artifact' && id === artifactId),
    });
    search.register(source);
    search.start();
    return search;
  };
  let search = open();
  const q = async () =>
    SearchResultSchema.parse(
      await search.query({ q: 'cafe', scope: 'artifacts' }, 'device:reader'),
    );
  try {
    docs.set(artifactId, {
      title: 'Report',
      body: 'Forecast in Café',
      parentId: agentId,
      keywords: 'pdf',
      updatedAt: t.clock.now(),
      hidden: false,
    });
    publish('upsert');
    expect((await q()).groups).toEqual([]);
    allow = true;
    const before = await q();
    expect(before.groups[0]).toMatchObject({
      id: 'artifacts',
      total: 1,
      items: [
        {
          kind: 'artifact',
          title: 'Report',
          entityId: artifactId,
          href: `/agents/${agentId}?artifact=${artifactId}`,
          ranges: [],
          snippet: 'Forecast in Café',
          snippetRanges: [[12, 16]],
        },
      ],
    });
    search.rebuild();
    expect(await q()).toEqual(before);
    search.stop();
    docs.delete(artifactId);
    publish('delete');
    search = open();
    expect((await q()).groups).toEqual([]);
    expect(
      t.db.conn.prepare("select count(*) from search_docs where kind='artifact'").pluck().get(),
    ).toBe(0);
  } finally {
    search.stop();
    t.close();
  }
});

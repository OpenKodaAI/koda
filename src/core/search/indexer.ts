import { isId } from '@koda/contracts/ids';
import type { Clock, Logger } from '../kernel';
import type { ChangeFeed, ChangeRow, Db, KernelMeta, WriteTx } from '../db';
import {
  clearSome,
  indexedTimes,
  indexedTitle,
  rebuildFts,
  removeDocument,
  upsertDocument,
} from './documents';
import type { SearchSource } from './ports';
import { createWriteQueue, type Step } from './queue';

/**
 * Keeps `search_docs` in step with its sources (L25 §2.1). M1 follows the change feed: every
 * `(topic, entityId)` row of a registered source's collection re-reads that entity's document
 * (a delete row finds `null` and removes it), and so does every entity a source names as its
 * `dependents` of that row, in writes right after the command's commit (`queue.ts`). The
 * position is `kernel_meta` `search.cursor`; a cursor the feed no longer holds, or a change in the
 * registered kinds or projections (`search.kinds`), rebuilds the index from the sources.
 */

const ARTIFACT_CURSOR = 'search.artifactCursor';
const CURSOR_KEY = 'search.cursor';
const KINDS_KEY = 'search.kinds';

export interface IndexerDeps {
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  clock: Pick<Clock, 'monotonic'>;
  logger: Logger;
  sources: () => readonly SearchSource[];
}

export interface Indexer {
  /** Applies the feed rows after the cursor; rebuilds when the cursor is not usable. */
  sync(): void;
  /** Drops every document and reads the sources again, also into fresh FTS tables. */
  rebuild(): void;
  /** Resolves when the changes that were committed are in the index, or a rebuild too, which can fail. */
  settled(everything?: boolean): Promise<void>;
  stop(): void;
}

export function createIndexer(deps: IndexerDeps): Indexer {
  const { db, feed, meta, logger } = deps;
  let cursor: number | undefined;
  const queue = createWriteQueue({
    db,
    clock: deps.clock,
    failed(error) {
      // The next change reads the feed again from the stored position.
      cursor = undefined;
      logger.warn('search index write failed', { error });
    },
  });

  const kindsKey = () =>
    deps
      .sources()
      .map(({ kind, projectionVersion }) =>
        projectionVersion === undefined ? kind : `${kind}@${projectionVersion}`,
      )
      .sort()
      .join(',');

  const reindex = (tx: WriteTx, source: SearchSource, entityId: string) => {
    try {
      const doc = source.document(entityId);
      if (doc) upsertDocument(tx, source.kind, entityId, doc);
      else removeDocument(tx, source.kind, entityId);
    } catch (error) {
      // One bad entity must not stall the index; the next change to it retries.
      logger.warn('search document failed', { kind: source.kind, error });
    }
  };

  // The feed names the owning agent. The durable event names the individual file, even after
  // its last database row vanished. Catch up in the same transaction as each page of changes.
  const indexArtifacts = (tx: WriteTx, source: SearchSource) => {
    const head = eventHead(tx);
    const start = meta.get(ARTIFACT_CURSOR);
    const rows = tx.conn
      .prepare(
        "select distinct entity_id from events where seq>? and name glob 'artifact.*' and entity_kind='artifact'",
      )
      .all(typeof start === 'number' ? start : 0) as { entity_id: string }[];
    for (const row of rows) if (isId('art', row.entity_id)) reindex(tx, source, row.entity_id);
    meta.set(tx, ARTIFACT_CURSOR, head);
  };

  const eventHead = (tx: WriteTx) =>
    tx.conn.prepare('select coalesce(max(seq),0) from events').pluck().get() as number;

  function* rebuilt(head: number, repair: boolean): Generator<Step, void, void> {
    // Until the end the kinds are not the stored ones, so a cut starts all over.
    yield (tx) => meta.set(tx, KINDS_KEY, '');
    // First, because the triggers below read what they take out of an index, and a broken one fails
    // them. This command reads nothing of it (R5718).
    if (repair) yield rebuildFts;
    let left = true;
    while (left)
      yield (tx) => {
        left = clearSome(tx);
      };
    for (const source of deps.sources())
      for (const id of source.entityIds()) yield (tx) => reindex(tx, source, id);
    yield (tx) => {
      meta.set(tx, ARTIFACT_CURSOR, eventHead(tx));
      meta.set(tx, CURSOR_KEY, head);
      meta.set(tx, KINDS_KEY, kindsKey());
    };
  }

  const rebuild = (repair: boolean) => {
    const head = feed.head();
    queue.clear({ steps: rebuilt(head, repair), background: true });
    cursor = head;
  };

  function* applied(
    work: readonly { source: SearchSource; entityId: string }[],
    artifacts: SearchSource | undefined,
    pulls: SearchSource | undefined,
    to: number,
  ): Generator<Step, void, void> {
    if (artifacts) yield (tx) => indexArtifacts(tx, artifacts);
    if (pulls)
      yield (tx) => {
        tx.conn.prepare("delete from search_docs where kind='pull'").run();
        for (const key of pulls.entityIds()) reindex(tx, pulls, key);
      };
    for (const { source, entityId } of work) yield (tx) => reindex(tx, source, entityId);
    yield (tx) => meta.set(tx, CURSOR_KEY, to);
  }

  /**
   * The documents of others hold the name of an agent and nothing else of it. Each run of an agent
   * writes its row too, and must not read all of its conversations again (R5515).
   */
  const sameName = (agents: SearchSource | undefined, id: string) => {
    const name = agents?.document(id)?.title;
    return name !== undefined && name === indexedTitle(db, 'agent', id);
  };

  const apply = (rows: readonly ChangeRow[], to: number) => {
    const byTopic = new Map(
      deps
        .sources()
        .flatMap((source): [string, SearchSource][] =>
          source.topic === null ? [] : [[source.topic, source]],
        ),
    );
    const work = new Map<string, { source: SearchSource; entityId: string }>();
    // A later row of the same entity reads the same document, so it is one write.
    const add = (source: SearchSource, entityId: string) =>
      work.set(`${source.kind} ${entityId}`, { source, entityId });
    for (const { topic, entityId } of rows) {
      if (entityId === null) continue;
      const own = byTopic.get(topic);
      if (own) add(own, entityId);
      if (topic === 'agents' && sameName(own, entityId)) continue;
      for (const source of deps.sources())
        for (const id of source.dependents?.(topic, entityId, (parent) =>
          indexedTimes(db, source.kind, parent),
        ) ?? [])
          add(source, id);
    }
    // Rows of other collections only move the in-memory position; persisting it is not needed:
    // after a restart those rows are read again and still match nothing.
    const artifacts = rows.some((row) => row.topic === 'artifacts')
      ? deps.sources().find((s) => s.kind === 'artifact')
      : undefined;
    const refreshPulls = rows.some((row) => row.topic === 'pulls' && row.entityId === null)
      ? byTopic.get('pulls')
      : undefined;
    if (work.size > 0 || artifacts || refreshPulls)
      queue.add({ steps: applied([...work.values()], artifacts, refreshPulls, to) });
    cursor = to;
  };

  const read = () => {
    if (cursor === undefined) {
      const stored = meta.get(CURSOR_KEY);
      if (typeof stored !== 'number' || meta.get(KINDS_KEY) !== kindsKey()) return rebuild(false);
      cursor = stored;
    }
    for (;;) {
      const page = feed.read(cursor);
      if (page.type === 'resync') return rebuild(false);
      if (page.items.length === 0) return;
      apply(page.items, page.cursor);
    }
  };

  return {
    sync() {
      read();
      queue.run();
    },
    rebuild() {
      rebuild(true);
      queue.run();
    },
    settled: (everything) => queue.settled(everything),
    stop: () => queue.clear(),
  };
}

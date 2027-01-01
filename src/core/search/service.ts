import type { Principal } from '@koda/contracts/principal';
import type { SearchHitKind } from '@koda/contracts/entities/search';
import type { Clock, Logger } from '../kernel';
import { KodaError } from '../kernel';
import type { ChangeFeed, Db, KernelMeta, ReaderPool } from '../db';
import { currentDocument } from './documents';
import { createIndexer } from './indexer';
import type { IndexReader, SearchService, SearchSource } from './ports';
import { messageMatches, messagePage } from './messages';
import { runQuery } from './ranking';

export interface SearchDeps {
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  clock: Clock;
  logger: Logger;
  /** Without a pool, as in the tests of a module, a read runs on the connection of the Core. */
  readers?: Pick<ReaderPool, 'read'>;
  visible?(principal: Principal, kind: SearchHitKind, entityId: string): boolean;
  /** Subscribes to the kernel bus `feed.appended`; returns the unsubscribe. */
  onFeedAppended(handler: () => void): () => void;
}

/**
 * The search module (L25 M1): a registry of owners' sources, the feed-following indexer and
 * `search.query`. The index is read in a reader thread (L02 §5.3). It follows the feed in the call
 * that wrote, so a search that starts after a write finds it.
 */
export function createSearch(deps: SearchDeps): SearchService {
  const sources: SearchSource[] = [];
  const indexer = createIndexer({ ...deps, sources: () => sources });
  let unsubscribe: (() => void) | undefined;

  const canRead = (principal: Principal, kind: SearchHitKind, id: string) =>
    deps.visible?.(principal, kind, id) ??
    (principal === 'local-desktop' || principal === 'system');

  const read: IndexReader = async (definition, input, signal) => {
    await indexer.settled();
    return deps.readers
      ? deps.readers.read(definition, input, signal ? { signal } : {})
      : definition.run({ conn: deps.db.conn, check: () => undefined }, input);
  };

  return {
    register(source) {
      if (unsubscribe) {
        throw new KodaError('core.internal', { detail: 'search source registered after start' });
      }
      const sameTopic = (s: SearchSource) => source.topic !== null && s.topic === source.topic;
      if (sources.some((s) => s.kind === source.kind || sameTopic(s))) {
        throw new KodaError('core.internal', { detail: `search source ${source.kind} twice` });
      }
      sources.push(source);
    },
    start() {
      if (unsubscribe) return;
      indexer.sync();
      unsubscribe = deps.onFeedAppended(() => indexer.sync());
    },
    query: (input, principal, signal) =>
      runQuery({ db: deps.db, read, now: deps.clock.now(), signal }, input, (kind, id) => {
        const readable = canRead(principal, kind, id);
        if (!readable || kind !== 'pull') return readable;
        // A number is stable across account changes. A stale index must not return another account's text.
        const source = sources.find((s) => s.kind === 'pull');
        try {
          return !!source && currentDocument(deps.db, source, id);
        } catch {
          return false;
        }
      }),
    messageMatches: (conversationId, q, limit) => messageMatches(read, conversationId, q, limit),
    async inConversation(input, principal) {
      if (!canRead(principal, 'conversation', input.conversationId))
        throw new KodaError('conversation.not_found', { params: { id: input.conversationId } });
      return messagePage(read, input);
    },
    rebuild() {
      indexer.rebuild();
      return { value: { ok: true }, changeSeq: deps.feed.head() };
    },
    rebuilt: () => indexer.settled(true),
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      indexer.stop();
    },
  };
}

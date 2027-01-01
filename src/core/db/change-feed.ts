import type { Clock, EventBus, KernelEvents } from '../kernel';
import { KodaError } from '../kernel';
import type { ChangeEntry, ChangeFeed, ChangeRow, Db, FeedRead } from './ports';

const TOPIC = /^[a-z][a-zA-Z0-9-]*$/;
const MAX_FRAME_ITEMS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const KEEP_NEWEST = 50_000;

interface Row {
  seq: number;
  topic: string;
  entity_id: string | null;
  op: ChangeRow['op'];
}

export interface ChangeFeedOptions {
  db: Db;
  clock: Clock;
  bus: EventBus<KernelEvents>;
  /** Topics that a test leaves out, to see that a flow of the app needs them (R5527). */
  drops?: ((topic: string) => boolean) | undefined;
}

/**
 * The global change feed (L01 §5.8): one row per changed `(topic, entityId)`, written in the same
 * transaction as the change, so `seq` is gap-free in commit order. Subscribers resume with
 * `after`; a position that was pruned answers `resync`.
 */
export function createChangeFeed({ db, clock, bus, drops }: ChangeFeedOptions): ChangeFeed {
  const insert = db.conn.prepare(
    'insert into change_feed (topic, entity_id, op, at) values (?, ?, ?, ?)',
  );
  const headStmt = db.conn
    .prepare("select seq from sqlite_sequence where name = 'change_feed'")
    .pluck();
  const oldestStmt = db.conn.prepare('select min(change_seq) from change_feed').pluck();
  const readStmt = db.conn.prepare(
    'select change_seq as seq, topic, entity_id, op from change_feed where change_seq > ? order by change_seq limit ?',
  );
  const pruneStmt = db.conn.prepare(
    'delete from change_feed where at < ? and change_seq <= (select coalesce(max(change_seq), 0) from change_feed) - ?',
  );

  const head = (): number => (headStmt.get() as number | undefined) ?? 0;
  /** Everybody who follows the feed reads from its own position, so one call for a commit is enough. */
  const tell = () => bus.emit('feed.appended', { head: head() });

  return {
    head,
    append(tx, entries: readonly ChangeEntry[]) {
      if (!tx.conn.inTransaction) {
        throw new KodaError('core.internal', { detail: 'changeFeed.append outside a transaction' });
      }
      let last = __KODA_TEST_HOOKS__ && drops ? head() : 0;
      const at = clock.now();
      for (const entry of entries) {
        if (!TOPIC.test(entry.topic)) {
          throw new KodaError('core.internal', { detail: `bad change-feed topic ${entry.topic}` });
        }
        if (__KODA_TEST_HOOKS__ && drops?.(entry.topic)) continue;
        last = Number(insert.run(entry.topic, entry.entityId, entry.op, at).lastInsertRowid);
      }
      tx.afterCommit(tell, true);
      return last;
    },
    read(after, limit = MAX_FRAME_ITEMS): FeedRead {
      const current = head();
      if (after > current) return { type: 'resync', head: current };
      const oldest = oldestStmt.get() as number | null;
      const pruned = oldest === null ? current > after : oldest > after + 1;
      if (pruned) return { type: 'resync', head: current };
      const rows = readStmt.all(after, Math.min(limit, MAX_FRAME_ITEMS)) as Row[];
      const items = rows.map((r) => ({
        seq: r.seq,
        topic: r.topic,
        entityId: r.entity_id,
        op: r.op,
      }));
      return { type: 'items', items, cursor: items.at(-1)?.seq ?? after };
    },
    prune({ maxAgeMs = DAY_MS, keepNewest = KEEP_NEWEST } = {}) {
      return db.write(() => pruneStmt.run(clock.now() - maxAgeMs, keepNewest).changes);
    },
  };
}

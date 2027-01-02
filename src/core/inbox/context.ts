import type { Clock, IdGenerator, Logger } from '../kernel';
import type { ChangeFeed, Db, WriteTx } from '../db';
import type { InboxEvents, InboxNotices, NoticeSource } from './ports';
import { countItems, type Moment } from './queries';

export interface InboxDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  bus: InboxEvents;
  /** L01 §5.3 safe mode: the wake timer is not armed (lists filter by time alone). */
  safeMode?: boolean;
}

export interface InboxContext extends InboxDeps {
  inTx<T>(tx: WriteTx | undefined, fn: (tx: WriteTx) => T): T;
  /**
   * Records that `ids` changed in `tx`: `inbox` feed rows (one per item, or one `invalidate` row
   * for a bulk change or a time-based wake with no ids) and, after the commit, `inbox.changed { unread }` (L25 §3.4). Returns the
   * last feed seq.
   */
  changed(tx: WriteTx, ids: readonly string[]): number;
  /**
   * Runs a command: `fn` returns the ids it changed; with none, nothing is recorded and the
   * result carries the current feed head.
   */
  mutate<T>(fn: (tx: WriteTx) => readonly string[], result: (changeSeq: number) => T): T;
  /** Re-arms the wake-up timer after a snooze change. */
  rearm(): void;
  /** True once the needs-you projection is attached (M3): filters and counts read it. */
  projection(): boolean;
  notices(): InboxNotices | undefined;
  notice: NoticeSource['notice'];
}

/** Feed rows per item up to this many changed items; beyond, one `invalidate` row. */
const ROWS_PER_ITEM_MAX = 50;

export function createInboxContext(
  deps: InboxDeps,
  rearm: () => void,
  projection: () => boolean,
  notices: () => InboxNotices | undefined,
  notice: NoticeSource['notice'],
  moment: () => Moment,
): InboxContext {
  const changed = (tx: WriteTx, ids: readonly string[]) => {
    const entries =
      ids.length > 0 && ids.length <= ROWS_PER_ITEM_MAX
        ? ids.map((id) => ({ topic: 'inbox', entityId: id, op: 'upsert' as const }))
        : [{ topic: 'inbox', entityId: null, op: 'invalidate' as const }];
    tx.afterCommit(() => {
      deps.bus.emit('inbox.changed', {
        unread: countItems(deps.db, moment(), projection()).all,
      });
      notices()?.changed(ids);
    });
    return deps.feed.append(tx, entries);
  };
  return {
    ...deps,
    inTx: (tx, fn) => (tx ? fn(tx) : deps.db.write(fn)),
    changed,
    mutate(fn, result) {
      return deps.db.write((tx) => {
        const ids = fn(tx);
        return result(ids.length > 0 ? changed(tx, ids) : deps.feed.head());
      });
    },
    rearm,
    projection,
    notices,
    notice,
  };
}

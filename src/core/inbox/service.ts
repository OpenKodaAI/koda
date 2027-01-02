import type { Principal } from '@koda/contracts/principal';
import { inBackground, type CancelTimer } from '../kernel';
import { addItem, restateItem } from './add';
import { clearRead, markAllRead, markRead, snooze, unsnooze } from './commands';
import { createInboxContext, type InboxDeps } from './context';
import { createNoticeReader } from './notices';
import type { InboxNotices, InboxService } from './ports';
import { countItems, latestItems, listItems, type Moment } from './queries';
import { resolveItems } from './resolve';
import { pruneInbox } from './retention';
import { LIVE, type Lookups } from './rows';
import { createScreen } from './screen';

/**
 * The inbox shell (L25 M1). Snoozed items wake by time alone; so that clients refetch, a timer at
 * the earliest wake appends an `inbox` feed row and emits `inbox.changed` (no notification and no
 * `inbox.item_created`: waking is not a new item, L25 §4.1). In safe mode (L01 §5.3) no timer is
 * armed: lists and counts still filter by time, so a woken item shows at the next read.
 */
export function createInbox(deps: InboxDeps): InboxService {
  let cancel: CancelTimer | undefined;
  let started = false;
  let projection = false;
  let lookups: Lookups = { approval: () => undefined, deferred: () => undefined };
  let notices: InboxNotices | undefined;
  const reader = createNoticeReader(deps.db, () => deps.clock.now());
  const screen = createScreen(
    deps.db,
    () => deps.clock.now(),
    () => notices,
  );
  const moment = (viewer?: Principal): Moment => ({
    now: deps.clock.now(),
    hidden: screen.hidden(viewer),
  });

  const nextWake = deps.db.conn
    .prepare(`select min(snoozed_until) from inbox_items where snoozed_until > ? and ${LIVE}`)
    .pluck();

  const rearm = () => {
    cancel?.();
    cancel = undefined;
    if (!started || deps.safeMode === true) return;
    const now = deps.clock.now();
    const at = nextWake.get(now) as number | null;
    if (at === null) return;
    cancel = deps.clock.setTimer(at - now, () => {
      cancel = undefined;
      // A list filters by the time alone, so only the news of the item is late.
      inBackground(deps.logger, 'items that come back', () =>
        deps.db.write((tx) => ctx.changed(tx, [])),
      );
      rearm();
    });
  };
  const ctx = createInboxContext(
    deps,
    rearm,
    () => projection,
    () => notices,
    reader.notice,
    moment,
  );

  return {
    list: (input, viewer) => listItems(deps.db, moment(viewer), input, lookups, projection, viewer),
    counts: (viewer) => countItems(deps.db, moment(viewer), projection),
    latest: (count, viewer) => latestItems(deps.db, moment(viewer), lookups, count, viewer),
    markRead: (ids, read) => markRead(ctx, ids, read),
    markAllRead: (filter) => markAllRead(ctx, filter),
    clear: (filter) => clearRead(ctx, filter),
    snooze: (id, until) => snooze(ctx, id, until),
    unsnooze: (id) => unsnooze(ctx, id),
    add: (item, tx) => addItem(ctx, item, tx),
    restate: (item, tx) => restateItem(ctx, item, tx),
    resolve: (match, resolution, tx) => resolveItems(ctx, match, resolution, tx),
    openKeys: (prefix, tx) =>
      tx.conn
        .prepare(
          `select coalesce_key from inbox_items
           where substr(coalesce_key, 1, length(@prefix)) = @prefix and read_at is null`,
        )
        .pluck()
        .all({ prefix }) as string[],
    seen: (coalesceKey, since, tx) =>
      tx.conn
        .prepare('select 1 from inbox_items where coalesce_key = ? and at >= ? limit 1')
        .get(coalesceKey, since) !== undefined,
    ...reader,
    looked: () =>
      inBackground(deps.logger, 'what is on screen', () =>
        deps.db.write((tx) => {
          const changed = screen.look(tx);
          if (changed) ctx.changed(tx, changed);
        }),
      ),
    attachNotices(next) {
      notices = next;
    },
    attachNeedsYou(approval, deferred) {
      projection = true;
      lookups = {
        // One row that cannot be read costs its item the buttons, and not the person the list.
        approval: approval
          ? (id, viewer) => {
              try {
                return approval(id, viewer);
              } catch (error) {
                deps.logger.warn('an approval cannot be read', { approvalId: id, error });
                return undefined;
              }
            }
          : lookups.approval,
        deferred: deferred ?? lookups.deferred,
      };
    },
    prune: () =>
      deps.db.write((tx) => {
        const gone = pruneInbox(tx, deps.clock.now());
        if (gone > 0) ctx.changed(tx, []);
        return gone;
      }),
    start() {
      started = true;
      rearm();
    },
    stop() {
      started = false;
      rearm();
    },
  };
}

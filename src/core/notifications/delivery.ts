import type { WriteTx } from '../db';
import type { NoticeItem } from '../inbox';
import { inBackground, asKodaError } from '../kernel';
import type { NotificationLog } from './log';
import type { NotificationHost, NotificationsDeps, SystemNotification } from './ports';
import { createRate } from './rate';

/** The id of the summary of everything over the limit. No item id looks like it. */
export const SUMMARY_ID = 'many';
export const BODY_MAX = 140;

const cut = (text: string) =>
  [...text].length > BODY_MAX ? `${[...text].slice(0, BODY_MAX - 1).join('')}…` : text;

function drawn(item: NoticeItem, silent: boolean): SystemNotification {
  return {
    id: item.id,
    titleKey: item.titleKey,
    titleParams: item.titleParams,
    ...(item.bodyKey === undefined ? {} : { bodyKey: item.bodyKey, bodyParams: item.bodyParams }),
    ...(item.bodyText === undefined ? {} : { bodyText: cut(item.bodyText) }),
    href: item.href,
    silent,
  };
}

/** Did the system refuse, or did main not answer? Only the first is worth remembering (R4263). */
export function isDenied(error: unknown): boolean {
  const { code, detail } = asKodaError(error);
  return code === 'core.no_host' && detail === 'os-denied';
}

/** Hands notifications to the desktop and records what became of each (L25 §4.2, §5.9). */
export function createDelivery(
  deps: NotificationsDeps & { host: NotificationHost },
  log: NotificationLog,
) {
  const { host, db, clock, inbox } = deps;
  const rate = createRate();
  const sending = new Set<string>();

  function withdraw(id: string): void {
    host.withdraw(id).catch((error: unknown) => {
      deps.logger.debug('notification not withdrawn', { error });
    });
  }

  /** Settings show whether the system lets notifications through (R5664). */
  let blocked = log.blocked();
  function heard(tx: WriteTx, denied: boolean): void {
    if (blocked === denied) return;
    tx.afterCommit(() => (blocked = denied));
    deps.feed.append(tx, [{ topic: 'inbox', entityId: null, op: 'invalidate' }]);
  }

  async function send(item: NoticeItem): Promise<void> {
    const alone = rate.take(item.id, clock.now());
    const silent = !deps.settings().sounds;
    sending.add(item.id);
    try {
      await host.show(
        alone
          ? drawn(item, silent)
          : {
              id: SUMMARY_ID,
              titleKey: 'notify.many',
              titleParams: { count: rate.grouped.size },
              href: '/inbox',
              // The first one was heard; the next ones only change its number.
              silent: silent || rate.grouped.size > 1,
            },
      );
      db.write((tx) => {
        log.put(tx, item.id, 'shown', null, clock.now());
        heard(tx, false);
      });
      // Read while main was drawing it.
      if (!inbox.notice(item.id)?.unread) close(item.id);
    } catch (error) {
      rate.drop(item.id);
      if (isDenied(error))
        db.write((tx) => {
          log.put(tx, item.id, 'failed', 'os-denied', clock.now());
          heard(tx, true);
        });
      else deps.logger.warn('notification not shown', { itemId: item.id, error });
    } finally {
      sending.delete(item.id);
    }
  }

  /** The item was read, answered or put off: its notification has nothing left to say. */
  function close(id: string): void {
    if (rate.drop(id)) {
      if (rate.grouped.size === 0) withdraw(SUMMARY_ID);
    } else withdraw(id);
  }

  return {
    send: (item: NoticeItem) => void inBackground(deps.logger, 'a notification', () => send(item)),
    /** The preview of Settings. What the system says to it counts like any other. */
    async preview(notification: SystemNotification): Promise<void> {
      try {
        await host.show(notification);
        db.write((tx) => heard(tx, false));
      } catch (error) {
        if (isDenied(error)) db.write((tx) => heard(tx, true));
        throw error;
      }
    },
    blocked: () => blocked,
    sending: (id: string) => sending.has(id),
    close,
  };
}

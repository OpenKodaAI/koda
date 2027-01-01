import type { InboxKind, NotificationKind } from '@koda/contracts/entities/inbox';
import type { NoticeSubject, NotificationSettings } from './ports';
import type { PresenceBook } from './presence';
import { isQuiet } from './quiet-hours';

/** `notification_log.reason` of a notification nobody saw outside Koda (L25 §2.3). */
export type SuppressReason = 'active' | 'dnd' | 'visible' | 'preference';

export interface Decision {
  /**
   * `system`: an OS notification. `toast`: Koda is in use, so the window shows the item. `badge`:
   * the item waits in the inbox. `none`: the user already sees it, or it asks for no attention.
   */
  show: 'system' | 'toast' | 'badge' | 'none';
  reason: SuppressReason | null;
  /** The item is created read: the user is looking at what it opens (L25 §5.10). */
  read: boolean;
}

/** The setting that covers each kind (L25 §5.8). A `notice` never leaves the inbox. */
const PREFERENCE: Record<Exclude<InboxKind, 'notice'>, NotificationKind> = {
  decision: 'needsYou',
  review: 'needsYou',
  finished: 'finished',
  automation: 'finished',
  failed: 'failed',
  mention: 'mentions',
};

/** The one place that decides whether an item is announced, and how (L25 §4.2). */
export function decide(
  item: NoticeSubject,
  settings: NotificationSettings,
  presence: Pick<PresenceBook, 'active' | 'visible'>,
  now: number,
): Decision {
  const visible = presence.visible(item.href);
  const read = visible && item.kind !== 'decision';
  if (item.kind === 'notice') return { show: 'none', reason: null, read };
  if (visible) return { show: 'none', reason: 'visible', read };
  if (!settings[PREFERENCE[item.kind]]) return { show: 'badge', reason: 'preference', read };
  if (presence.active(settings.idleSeconds)) return { show: 'toast', reason: 'active', read };
  if (isQuiet(settings.doNotDisturb, now, settings.timezone))
    return { show: 'badge', reason: 'dnd', read };
  return { show: 'system', reason: null, read };
}

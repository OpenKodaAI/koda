import type { NotificationKind } from '@koda/contracts/entities/inbox';
import type { MainToCoreMessage } from '@koda/contracts/host-bridge';
import type { TeamServices } from '@koda/contracts/rpc/connection-service';
import type { WriteTx } from '../db';
import type { InboxNotices, NoticeItem } from '../inbox';
import { KodaError } from '../kernel';
import { createBadge } from './badge';
import { decide } from './decide';
import { createDelivery } from './delivery';
import { createEscalation } from './escalation';
import { createNotificationLog } from './log';
import type { NotificationsDeps } from './ports';
import { createPresence, MAIN_CLIENT } from './presence';

/** Presence, the decision to announce an item, OS notifications and the badge (L25 §5.8–§5.12). */
export type * from './ports';
export type { Decision } from './decide';

/** News older than this is no news: it waits in the inbox (L25 §6). */
export const FRESH_MS = 10 * 60_000;
/** One item raises a new notification at most this often, however often it happens (L25 §5.5). */
export const REPEAT_MS = 10 * 60_000;

/** Literals, so the check of message keys finds them. */
const PREVIEW: Record<NotificationKind, { titleKey: string }> = {
  needsYou: { titleKey: 'notify.test.needs_you' },
  finished: { titleKey: 'notify.test.finished' },
  failed: { titleKey: 'notify.test.failed' },
  mentions: { titleKey: 'notify.test.mentions' },
};

export interface Notifications {
  service: NonNullable<TeamServices['notifications']>;
  /** Whether a focused window shows this route now (L25 §5.2, `run.completed`). */
  viewing(href: string): boolean;
  /** The system refused the last one. */
  blocked(): boolean;
  /** `presence` and `notify.clicked` from main; false for any other message. */
  handle(message: MainToCoreMessage): boolean;
  /** A client disconnected: its windows are gone. */
  release(clientId: string): void;
  /** The number of things that need the user, or the badge setting, changed. */
  refreshBadge(): void;
  /** What needs the user, or when a device hears of it, changed (L25 §5.11). */
  escalate(): void;
  /** Announces what came up while nobody could, and sets the badge. */
  start(): void;
  stop(): void;
}

export function createNotifications(deps: NotificationsDeps): Notifications {
  const { db, clock, inbox, feed } = deps;
  const presence = createPresence(clock);
  const log = createNotificationLog(db);
  const badge = createBadge(deps);
  const delivery = deps.host ? createDelivery({ ...deps, host: deps.host }, log) : undefined;
  const escalation = deps.escalation && createEscalation(deps, deps.escalation, presence, log);
  let running = false;

  function added(item: NoticeItem, tx: WriteTx): boolean {
    // Before `start` nobody knows which window is open; `start` looks at these items again.
    if (!running) return false;
    if (!item.unread) return false;
    const now = clock.now();
    const before = log.get(item.id);
    if (delivery?.sending(item.id)) return false;
    if (before?.state === 'shown' && now - before.at < REPEAT_MS) return false;
    const found = decide(item, deps.settings(), presence, now);
    if (found.show === 'system') {
      if (now - item.at < FRESH_MS) tx.afterCommit(() => delivery?.send(item));
      else log.put(tx, item.id, 'suppressed', null, now);
      return found.read;
    }
    log.put(tx, item.id, 'suppressed', found.reason, now);
    if (before?.state === 'shown') tx.afterCommit(() => delivery?.close(item.id));
    return found.read;
  }

  /** Changes who looks at what, and lets the inbox follow when that is something else (§5.10). */
  function watch(change: () => void): void {
    const before = presence.screen();
    change();
    if (running && presence.screen() !== before) inbox.looked();
  }

  const notices: InboxNotices = {
    added,
    visible: presence.visible,
    changed(ids) {
      for (const id of ids)
        if (log.get(id)?.state === 'shown' && !inbox.notice(id)?.unread) delivery?.close(id);
    },
  };
  inbox.attachNotices(notices);

  function refreshBadge(): void {
    if (running) badge.set(deps.settings().badge ? deps.needsYou() : 0);
  }

  const blocked = () => delivery?.blocked() ?? false;

  return {
    service: {
      async test({ kind }) {
        if (!delivery) throw new KodaError('core.no_host');
        await delivery.preview({
          id: `test-${kind}`,
          ...PREVIEW[kind],
          href: '/settings/notifications',
          silent: !deps.settings().sounds,
        });
        return { value: { ok: true }, changeSeq: feed.head() };
      },
      status: () => ({ blocked: blocked() }),
      setPresence({ windowId, focused, visibleRoute, lastInputAt }, caller) {
        watch(() =>
          presence.report(caller.clientId, { windowId, focused, visibleRoute, lastInputAt }),
        );
        return { value: { ok: true }, changeSeq: feed.head() };
      },
    },
    viewing: presence.visible,
    blocked,
    handle(message) {
      if (message.type === 'presence') {
        const { windowId, focused, visibleRoute, lastInputAt } = message;
        watch(() => presence.report(MAIN_CLIENT, { windowId, focused, visibleRoute, lastInputAt }));
        return true;
      }
      if (message.type !== 'notify.clicked') return false;
      // Main opened the item's route (L25 §5.6). An open decision stays unread.
      if (inbox.notice(message.id)) inbox.markRead([message.id], true);
      return true;
    },
    release: (clientId) => watch(() => presence.release(clientId)),
    refreshBadge,
    escalate() {
      if (running) escalation?.check();
    },
    start() {
      running = true;
      refreshBadge();
      for (const item of inbox.unreadSince(clock.now() - FRESH_MS))
        if (!log.get(item.id) && db.write((tx) => added(item, tx))) inbox.markRead([item.id], true);
      inbox.looked();
      escalation?.check();
    },
    stop() {
      running = false;
      escalation?.stop();
    },
  };
}

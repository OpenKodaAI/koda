import type { InboxKind } from '@koda/contracts/entities/inbox';
import { createInbox, type NewInboxItem } from '../inbox';
import { createNotifications } from './index';
import type { NotificationsDeps, NotificationSettings, SystemNotification } from './ports';

/** Test-only: a desktop that keeps what it was asked to draw. Reached only from `*.test.ts`. */
export function fakeDesktop() {
  const shown: SystemNotification[] = [];
  const withdrawn: string[] = [];
  const badges: number[] = [];
  const state: { refusal: Error | undefined } = { refusal: undefined };
  return {
    shown,
    withdrawn,
    badges,
    state,
    show(notification: SystemNotification) {
      if (state.refusal) return Promise.reject(state.refusal);
      shown.push(notification);
      return Promise.resolve();
    },
    withdraw: (id: string) => Promise.resolve(withdrawn.push(id)),
    badge: (count: number) => Promise.resolve(badges.push(count)),
  };
}

export const DEFAULTS: NotificationSettings = {
  needsYou: true,
  finished: true,
  failed: true,
  mentions: true,
  sounds: false,
  badge: true,
  doNotDisturb: { enabled: false, from: '22:00', to: '08:00' },
  idleSeconds: 60,
  escalateAfterMinutes: null,
  timezone: 'UTC',
};

/** A migrated database with fake IDs and a clock the test can set. */
type KitDeps = Omit<Parameters<typeof createInbox>[0], 'bus'> &
  Omit<NotificationsDeps, 'host' | 'inbox' | 'settings' | 'needsYou'> & {
    clock: { set(ms: number): unknown };
  };

/** The notifications over the real inbox and a database. */
export function notificationsKit(
  t: KitDeps,
  options: { attached?: boolean; escalation?: NotificationsDeps['escalation'] } = {},
) {
  const events: string[] = [];
  const inbox = createInbox({ ...t, bus: { emit: (name) => void events.push(name) } });
  const desktop = fakeDesktop();
  const settings: NotificationSettings = { ...DEFAULTS };
  const waiting = { count: 0 };
  const build = () =>
    createNotifications({
      ...t,
      host: options.attached === false ? undefined : desktop,
      inbox,
      settings: () => settings,
      ...(options.escalation ? { escalation: options.escalation } : {}),
      needsYou: () => waiting.count,
    });
  let n = 0;
  return {
    inbox,
    desktop,
    settings,
    waiting,
    events,
    notifications: build(),
    /** The same database after the Core started again. */
    reopen: build,
    add(kind: InboxKind, item: Partial<NewInboxItem> = {}) {
      n += 1;
      return inbox.add({
        kind,
        titleKey: 'inbox.run_failed',
        titleParams: { agent: 'Ada' },
        href: `/tasks/tsk_${n.toString()}`,
        eventSeq: n,
        ...item,
      }).id;
    },
    log: (id: string) =>
      t.db.conn
        .prepare("select state, reason from notification_log where inbox_item_id=? and target='os'")
        .get(id) as { state: string; reason: string | null } | undefined,
    at: (iso: string) => t.clock.set(Date.parse(iso)),
    window(visibleRoute: string | null, idleMs = 0, focused = true) {
      return {
        windowId: 'w1',
        focused,
        visibleRoute,
        lastInputAt: new Date(t.clock.now() - idleMs).toISOString(),
      };
    },
  };
}

/** Lets the promises of a fake desktop settle. */
export const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

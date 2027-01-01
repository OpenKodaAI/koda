import * as z from 'zod';
import { DoNotDisturbSchema } from '@koda/contracts/entities/settings';
import type { InboxService } from '../../inbox';
import {
  createNotifications,
  type NotificationHost,
  type NotificationSettings,
  type Notifications,
  type NotificationsDeps,
} from '../../notifications';
import { resolveZone } from '../../usage';
import type { HostBridge } from '../ports';
import type { Kernel } from './types';

/** Main draws the notifications and the badge (L25 §5.9, §5.12). */
function desktop(bridge: HostBridge): NotificationHost {
  return {
    show: (notification) => bridge.call('notify.show', notification),
    withdraw: (id) => bridge.call('notify.withdraw', { id }),
    badge: (count) => bridge.call('os.setBadge', { count }),
  };
}

const Flag = z.boolean();
/** The defaults of the registry (L26 §5.1): a value that cannot be read is as if never set. */
const SettingsSchema = z.object({
  needsYou: Flag.catch(true),
  finished: Flag.catch(true),
  failed: Flag.catch(true),
  mentions: Flag.catch(true),
  sounds: Flag.catch(false),
  badge: Flag.catch(true),
  doNotDisturb: DoNotDisturbSchema.catch({ enabled: false, from: '22:00', to: '08:00' }),
  idleSeconds: z.number().catch(60),
  escalateAfterMinutes: z.number().nullable().catch(3),
});

function settingsOf(k: Kernel): NotificationSettings {
  const zone = k.settings.get('timezone');
  const stored = Object.keys(SettingsSchema.shape).map((name) => [
    name,
    k.settings.get(`notifications.${name}`),
  ]);
  return {
    ...SettingsSchema.parse(Object.fromEntries(stored)),
    timezone: resolveZone(typeof zone === 'string' ? zone : 'auto', k.clock.zone()),
  };
}

/**
 * Notifications over the inbox (L25 §5.8–§5.12). Built before the producers, which ask what is on
 * screen; started with the Core, so nothing is announced while the boot catches up.
 */
export function buildNotifications(
  k: Kernel,
  deps: {
    inbox: InboxService;
    needsYou(): number;
    escalation: NonNullable<NotificationsDeps['escalation']>;
  },
): Notifications {
  const notifications = createNotifications({
    db: k.db,
    feed: k.feed,
    clock: k.clock,
    logger: k.logger,
    host: k.ports.hostBridge ? desktop(k.ports.hostBridge) : undefined,
    inbox: deps.inbox,
    needsYou: deps.needsYou,
    escalation: deps.escalation,
    settings: () => settingsOf(k),
  });
  k.domainBus.on('needs_you.changed', () => {
    notifications.refreshBadge();
    notifications.escalate();
  });
  k.bus.on('settings.changed', (change) => {
    const { key } = change as { key?: unknown };
    if (key === 'notifications.badge') notifications.refreshBadge();
    if (key === 'notifications.escalateAfterMinutes') notifications.escalate();
  });
  k.bus.on('core.stopping', () => notifications.stop());
  return notifications;
}
